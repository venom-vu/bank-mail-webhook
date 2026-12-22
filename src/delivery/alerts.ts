import type { AlertsConfig } from '../core/config.js';
import { SIGNATURE_HEADER, sign } from '../sinks/webhook/signature.js';

export interface DeadAlert {
  type: 'bank.delivery_dead';
  delivery_id: number;
  webhook: string;
  /** Short reason code (e.g. "http 401", "max attempts reached: timeout"), never transaction content. */
  reason: string;
  attempts: number;
  occurred_at: string;
}

export type AlertSender = (alert: DeadAlert) => Promise<void>;

/**
 * Posts a signed alert (same X-BMW-Signature scheme as events) when a delivery dies.
 * Best effort and never throws: an unreachable alert endpoint must not disturb delivery.
 * The body carries ids, the webhook name and a reason code only.
 */
export function createAlertSender(
  cfg: AlertsConfig,
  opts: { fetch?: typeof fetch; now?: () => Date; log?: (message: string, fields: Record<string, unknown>) => void } = {},
): AlertSender {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  return async (alert) => {
    try {
      const body = JSON.stringify(alert);
      const res = await doFetch(cfg.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'bank-mail-webhook/0.1',
          'x-bmw-event': alert.type,
          [SIGNATURE_HEADER]: sign(cfg.secret, body, Math.floor(now().getTime() / 1000)),
        },
        body,
      });
      await res.body?.cancel().catch(() => undefined);
      if (res.status < 200 || res.status >= 300) opts.log?.('alert not accepted', { status: res.status });
    } catch (err) {
      opts.log?.('alert failed', { error: err instanceof Error ? err.name : 'unknown' });
    }
  };
}
