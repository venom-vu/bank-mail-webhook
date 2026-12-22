import { describe, expect, it } from 'vitest';
import { createAlertSender, type DeadAlert } from '../../src/delivery/alerts.js';
import { verifySignature } from '../../src/sinks/webhook/signature.js';

const cfg = { url: 'https://alerts.example.com/hook', secret: '0123456789abcdef', timeoutSeconds: 5 };
const alert: DeadAlert = {
  type: 'bank.delivery_dead',
  delivery_id: 7,
  webhook: 'flowxis',
  reason: 'http 401',
  attempts: 1,
  occurred_at: '2026-12-20T05:00:00.000Z',
};
const NOW = new Date('2026-12-20T05:00:00Z');

describe('createAlertSender', () => {
  it('posts a signed alert that a receiver can verify', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const send = createAlertSender(cfg, {
      now: () => NOW,
      fetch: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(null, { status: 200 });
      }) as never,
    });
    await send(alert);

    expect(seen?.url).toBe(cfg.url);
    expect(seen?.init.redirect).toBe('manual');
    const headers = seen?.init.headers as Record<string, string>;
    expect(headers['x-bmw-event']).toBe('bank.delivery_dead');
    expect(verifySignature({ secret: cfg.secret, header: headers['X-BMW-Signature']!, body: seen!.init.body as string, now: NOW })).toEqual({ ok: true });
    expect(JSON.parse(seen!.init.body as string)).toEqual(alert);
  });

  it('never throws when the endpoint is down, and logs only the error class', async () => {
    const logs: unknown[] = [];
    const send = createAlertSender(cfg, {
      fetch: (async () => {
        throw new Error('connect ECONNREFUSED secret-host');
      }) as never,
      log: (m, f) => logs.push([m, f]),
    });
    await expect(send(alert)).resolves.toBeUndefined();
    expect(JSON.stringify(logs)).not.toContain('secret-host');
    expect(logs).toEqual([['alert failed', { error: 'Error' }]]);
  });

  it('logs a non-2xx answer without throwing', async () => {
    const logs: unknown[] = [];
    const send = createAlertSender(cfg, { fetch: (async () => new Response(null, { status: 500 })) as never, log: (m, f) => logs.push([m, f]) });
    await send(alert);
    expect(logs).toEqual([['alert not accepted', { status: 500 }]]);
  });
});
