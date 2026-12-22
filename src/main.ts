import { loadServiceConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { evaluateHealth, startHealthServer } from './core/health.js';
import { createPipeline } from './core/pipeline.js';
import { createAlertSender } from './delivery/alerts.js';
import { startWorker } from './delivery/worker.js';
import { builtinParsers } from './parsers/index.js';
import { createWebhookSink } from './sinks/webhook/index.js';
import { createImapConnect } from './sources/imap/client.js';
import { ImapSource } from './sources/imap/index.js';
import { SqliteStore } from './store/sqlite.js';

async function main(): Promise<void> {
  const configPath = process.argv[2] ?? process.env.BMW_CONFIG ?? './config.yml';
  const config = loadServiceConfig(configPath);
  const log = createLogger();

  const store = new SqliteStore(config.database.path);
  const pipeline = createPipeline({ store, config, parsers: builtinParsers, log });
  const sinks = new Map(config.webhooks.map((w) => [w.name, createWebhookSink(w)]));
  const sendAlert = config.alerts ? createAlertSender(config.alerts, { log }) : null;
  const worker = startWorker({
    store,
    sinks,
    webhooks: config.webhooks,
    log,
    ...(sendAlert
      ? {
          onDead: (d) =>
            sendAlert({
              type: 'bank.delivery_dead',
              delivery_id: d.id,
              webhook: d.webhook,
              reason: d.reason,
              attempts: d.attempts,
              occurred_at: new Date().toISOString(),
            }),
        }
      : {}),
  });

  const senders = builtinParsers.filter((p) => config.banks.includes(p.bank)).flatMap((p) => p.senders);
  const source = new ImapSource({
    connect: createImapConnect(config.imap, log),
    state: store,
    stateKey: `imap:${config.imap.user}@${config.imap.host}:${config.imap.mailbox}`,
    senders,
    pollIntervalMs: config.imap.pollIntervalSeconds * 1000,
    backfillDays: config.imap.backfillDays,
    maxMessageBytes: config.imap.maxMessageBytes,
    log,
  });

  const startedAt = new Date();
  const health = config.health
    ? await startHealthServer({
        port: config.health.port,
        host: config.health.host,
        log,
        report: async () => {
          const imapStaleMs = (config.health?.imapStaleSeconds ?? Math.max(180, config.imap.pollIntervalSeconds * 3)) * 1000;
          return evaluateHealth({
            imap: source.status(),
            deliveries: await store.deliveryStats(),
            startedAt,
            now: new Date(),
            imapStaleMs,
            workerStuckMs: 5 * 60 * 1000,
          });
        },
      })
    : null;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('shutting down', { signal });
    await health?.stop();
    await source.stop();
    await worker.stop();
    await store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await source.start(async (mail) => {
    const result = await pipeline(mail);
    await source.ack(mail, result.outcome);
    return result.outcome;
  });
  log('started', { banks: config.banks, webhooks: config.webhooks.map((w) => w.name) });
}

main().catch((err: unknown) => {
  // Message only: stack traces and error objects could carry configuration values.
  console.error(`fatal: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exit(1);
});
