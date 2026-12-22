import type { Config } from './config.js';
import { parseMail } from './mime.js';
import { planDeliveries } from './routing.js';
import { verifySender, type VerifyOptions } from '../auth/sender-verify.js';
import type { MailOutcome, Parser, RawMail } from '../plugins/types.js';
import type { Store } from '../store/types.js';

export interface PipelineDeps {
  store: Store;
  config: Pick<Config, 'banks' | 'emitDirections' | 'webhooks'>;
  /** All available parsers; the ones named in config.banks are enabled. */
  parsers: readonly Parser[];
  verify?: VerifyOptions;
  now?: () => Date;
  /**
   * How long a mail may be held back because DKIM keys cannot be fetched (transient DNS failure)
   * before it is rejected so later mail is not blocked. Measured from the mail's received time.
   */
  dnsRetryWindowMs?: number;
  /** Receives reason codes and ids only, never mail or transaction content. */
  log?: (message: string, fields: Record<string, unknown>) => void;
}

export interface PipelineResult {
  outcome: MailOutcome;
  detail: string;
}

const MAX_REASON = 200;
const DEFAULT_DNS_RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;

export function createPipeline(deps: PipelineDeps): (mail: RawMail) => Promise<PipelineResult> {
  const { store, config } = deps;
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => new Date());
  const dnsRetryWindowMs = deps.dnsRetryWindowMs ?? DEFAULT_DNS_RETRY_WINDOW_MS;

  const enabled = config.banks.map((name) => {
    const parser = deps.parsers.find((p) => p.bank === name);
    if (!parser) throw new Error(`No parser registered for bank "${name}"`);
    return parser;
  });

  return async function handleMail(mail: RawMail): Promise<PipelineResult> {
    const receivedAt = mail.receivedAt;
    const fail = async (
      status: 'rejected' | 'unparsed',
      messageId: string,
      from: string,
      reason: string,
    ): Promise<PipelineResult> => {
      const clipped = reason.slice(0, MAX_REASON);
      if (messageId) await store.recordMail({ messageId, from, status, reason: clipped, receivedAt });
      log(`mail ${status}`, { messageId, reason: clipped });
      return { outcome: status, detail: clipped };
    };

    let parsed;
    try {
      parsed = await parseMail(mail.raw, receivedAt);
    } catch {
      return fail('unparsed', mail.messageId, '', 'mime-parse-failed');
    }
    const { messageId, from } = parsed;
    if (!messageId) return fail('rejected', '', from, 'no-message-id');

    if (await store.isMailHandled(messageId)) return { outcome: 'processed', detail: 'already handled' };

    // Cheap allowlist check first so forged mail costs no DNS lookups.
    const parser = enabled.find((p) => p.senders.includes(from));
    if (!parser) return fail('rejected', messageId, from, 'sender-not-allowed');

    const auth = await verifySender(mail.raw, parser, { now: receivedAt, ...deps.verify });
    if (!auth.ok) {
      if (auth.retryable) {
        if (now().getTime() - receivedAt.getTime() <= dnsRetryWindowMs) {
          // Nothing is recorded: the mail stays unhandled so the next attempt runs the full pipeline.
          log('mail deferred', { messageId, reason: auth.reason });
          return { outcome: 'retry', detail: auth.reason };
        }
        return fail('rejected', messageId, from, 'dkim-dns-unavailable');
      }
      return fail('rejected', messageId, from, auth.reason);
    }

    let txn;
    try {
      txn = parser.parse(parsed);
    } catch (err) {
      return fail('unparsed', messageId, from, err instanceof Error ? err.message : 'parser error');
    }

    if (txn === null) {
      await store.recordMail({ messageId, from, status: 'ignored', reason: 'not-a-transaction-notice', receivedAt });
      log('mail ignored', { messageId, bank: parser.bank });
      return { outcome: 'processed', detail: 'not a transaction notice' };
    }
    if (!Number.isSafeInteger(txn.amount) || txn.amount <= 0) {
      return fail('unparsed', messageId, from, 'invalid-amount');
    }

    const result = await store.ingest({
      bank: parser.bank,
      messageId,
      from,
      receivedAt,
      sourceRef: mail.ref,
      txn,
      deliveries: planDeliveries(txn, config),
      now: now(),
    });
    log(result.status === 'created' ? 'transaction stored' : 'duplicate transaction', {
      messageId,
      bank: parser.bank,
      transactionId: result.transactionId,
    });
    return { outcome: 'processed', detail: result.status };
  };
}
