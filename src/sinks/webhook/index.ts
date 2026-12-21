import type { WebhookConfig } from '../../core/config.js';
import type { BankEvent, DeliveryResult, Sink } from '../../plugins/types.js';
import { SIGNATURE_HEADER, sign } from './signature.js';

export interface WebhookSinkOptions {
  fetch?: typeof fetch;
  now?: () => Date;
}

const RETRYABLE_STATUS = new Set([408, 425, 429]);

/**
 * POSTs the event as JSON with a fresh signature per attempt, so retries stay
 * inside the receiver's replay window. Redirects are never followed (the signed
 * body must only go to the configured URL). Response bodies are never read or logged.
 */
export function createWebhookSink(cfg: WebhookConfig, opts: WebhookSinkOptions = {}): Sink {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());

  return {
    name: cfg.name,
    async deliver(event: BankEvent): Promise<DeliveryResult> {
      const body = JSON.stringify(event);
      const timestamp = Math.floor(now().getTime() / 1000);
      let res: Response;
      try {
        res = await doFetch(cfg.url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000),
          headers: {
            'content-type': 'application/json',
            'user-agent': 'bank-mail-webhook/0.1',
            'x-bmw-event': event.type,
            [SIGNATURE_HEADER]: sign(cfg.secret, body, timestamp),
          },
          body,
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        return { status: 'retry', reason: timedOut ? 'timeout' : 'network error' };
      }
      await res.body?.cancel().catch(() => undefined);

      if (res.status >= 200 && res.status < 300) return { status: 'ok' };
      if (res.status >= 500 || RETRYABLE_STATUS.has(res.status)) return { status: 'retry', reason: `http ${res.status}` };
      return { status: 'permanent', reason: `http ${res.status}` };
    },
  };
}
