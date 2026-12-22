import type { WebhookConfig } from '../core/config.js';
import { buildEvent } from '../core/events.js';
import type { DeliveryResult, Sink } from '../plugins/types.js';
import type { Store } from '../store/types.js';

const MAX_BACKOFF_SECONDS = 6 * 60 * 60;
const JITTER = 0.2;

/** Delay after the n-th failed attempt (1-based): base * 2^(n-1), capped at 6h, +/-20% jitter. */
export function backoffSeconds(failedAttempt: number, baseSeconds: number, random: () => number = Math.random): number {
  const raw = Math.min(baseSeconds * 2 ** (failedAttempt - 1), MAX_BACKOFF_SECONDS);
  return Math.round(raw * (1 + (random() * 2 - 1) * JITTER));
}

export interface WorkerDeps {
  store: Store;
  sinks: ReadonlyMap<string, Sink>;
  webhooks: readonly WebhookConfig[];
  now?: () => Date;
  random?: () => number;
  /** Called after a delivery is marked dead. Must not throw (alert senders are best effort). */
  onDead?: (info: { id: number; webhook: string; reason: string; attempts: number }) => Promise<void>;
  /** Receives ids and statuses only, never transaction content. */
  log?: (message: string, fields: Record<string, unknown>) => void;
}

export interface ProcessSummary {
  delivered: number;
  retried: number;
  dead: number;
}

/**
 * Sends every due delivery once. At-least-once: a crash between a successful
 * POST and the DB update resends later, so receivers must dedupe on txn_id.
 */
export async function processDue(deps: WorkerDeps, limit = 20): Promise<ProcessSummary> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => undefined);
  const summary: ProcessSummary = { delivered: 0, retried: 0, dead: 0 };
  const notifyDead = async (id: number, webhook: string, reason: string, attempts: number): Promise<void> => {
    try {
      await deps.onDead?.({ id, webhook, reason, attempts });
    } catch {
      // An alert problem must never affect delivery bookkeeping.
    }
  };

  for (const d of await deps.store.claimDue(now(), limit)) {
    const cfg = deps.webhooks.find((w) => w.name === d.webhook);
    const sink = deps.sinks.get(d.webhook);
    const attempts = d.attempts + 1;

    if (!cfg || !sink) {
      await deps.store.markDead(d.id, attempts, 'webhook not configured');
      summary.dead++;
      log('delivery dead', { id: d.id, webhook: d.webhook, reason: 'webhook not configured' });
      await notifyDead(d.id, d.webhook, 'webhook not configured', attempts);
      continue;
    }

    let result: DeliveryResult;
    try {
      result = await sink.deliver(buildEvent(d.transaction, d.matchedCode, cfg.includeRaw));
    } catch {
      result = { status: 'retry', reason: 'sink error' };
    }

    if (result.status === 'ok') {
      await deps.store.markDelivered(d.id, now(), attempts);
      summary.delivered++;
      log('delivery ok', { id: d.id, webhook: d.webhook, attempts });
    } else if (result.status === 'permanent') {
      await deps.store.markDead(d.id, attempts, result.reason);
      summary.dead++;
      log('delivery dead', { id: d.id, webhook: d.webhook, reason: result.reason });
      await notifyDead(d.id, d.webhook, result.reason, attempts);
    } else if (attempts >= cfg.maxAttempts) {
      await deps.store.markDead(d.id, attempts, `max attempts reached: ${result.reason}`);
      summary.dead++;
      log('delivery dead', { id: d.id, webhook: d.webhook, reason: `max attempts: ${result.reason}` });
      await notifyDead(d.id, d.webhook, `max attempts reached: ${result.reason}`, attempts);
    } else {
      const delay = backoffSeconds(attempts, cfg.baseDelaySeconds, deps.random);
      await deps.store.markRetry(d.id, attempts, new Date(now().getTime() + delay * 1000), result.reason);
      summary.retried++;
      log('delivery retry', { id: d.id, webhook: d.webhook, attempts, reason: result.reason, delaySeconds: delay });
    }
  }
  return summary;
}

/** Polls for due deliveries; ticks never overlap. */
export function startWorker(deps: WorkerDeps, intervalMs = 5000): { stop(): Promise<void> } {
  let running: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const timer = setInterval(() => {
    running = running.then(async () => {
      if (stopped) return;
      try {
        await processDue(deps);
      } catch (err) {
        deps.log?.('worker tick failed', { error: err instanceof Error ? err.name : 'unknown' });
      }
    });
  }, intervalMs);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
