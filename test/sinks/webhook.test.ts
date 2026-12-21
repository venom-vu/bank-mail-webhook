import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/core/config.js';
import { buildEvent } from '../../src/core/events.js';
import { createWebhookSink } from '../../src/sinks/webhook/index.js';
import { verifySignature } from '../../src/sinks/webhook/signature.js';
import type { StoredTransaction } from '../../src/store/types.js';

const cfg = parseConfig({
  imap: { host: 'h', user: 'u', password: 'p' },
  banks: ['sacombank'],
  webhooks: [{ name: 'flowxis', url: 'https://example.com/hook', secret: '0123456789abcdef', timeoutSeconds: 1 }],
}).webhooks[0]!;

const stored: StoredTransaction = {
  id: 1, txnId: 'm1@ses', messageId: '<m1@ses>', bank: 'sacombank', direction: 'in', amount: 3000, currency: 'VND',
  content: 'FLX123456', rawContent: 'FLX123456 CKN 1 A - NGUYEN VAN A - Ngan hang Y', accountSuffix: '2004',
  occurredAt: '2026-12-20T03:50:00.000Z', receivedAt: '2026-12-20T04:51:00.000Z', sourceRef: 'uid-1',
};
const event = buildEvent(stored, 'FLX123456', false);

const respond = (status: number) => async () => new Response(null, { status });

describe('webhook sink', () => {
  it('posts the JSON event with a signature the receiver can verify', async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const sink = createWebhookSink(cfg, {
      fetch: (async (url: string, init: RequestInit) => {
        captured = { url, init };
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });
    expect(await sink.deliver(event)).toEqual({ status: 'ok' });

    const { url, init } = captured!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe('https://example.com/hook');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(headers['content-type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual(event);
    expect(verifySignature({ secret: cfg.secret, header: headers['X-BMW-Signature']!, body: init.body as string })).toEqual({ ok: true });
  });

  it('signs with a fresh timestamp on every attempt', async () => {
    const headers: string[] = [];
    let clock = 1_800_000_000_000;
    const sink = createWebhookSink(cfg, {
      now: () => new Date((clock += 60_000)),
      fetch: (async (_u: string, init: RequestInit) => {
        headers.push((init.headers as Record<string, string>)['X-BMW-Signature']!);
        return new Response(null, { status: 200 });
      }) as typeof fetch,
    });
    await sink.deliver(event);
    await sink.deliver(event);
    expect(headers[0]!.split(',')[0]).not.toBe(headers[1]!.split(',')[0]);
  });

  it.each([500, 502, 503, 408, 425, 429])('retries on HTTP %i', async (status) => {
    const sink = createWebhookSink(cfg, { fetch: respond(status) as typeof fetch });
    expect(await sink.deliver(event)).toEqual({ status: 'retry', reason: `http ${status}` });
  });

  it.each([400, 401, 403, 404, 410, 422, 301, 302])('treats HTTP %i as permanent', async (status) => {
    const sink = createWebhookSink(cfg, { fetch: respond(status) as typeof fetch });
    expect(await sink.deliver(event)).toEqual({ status: 'permanent', reason: `http ${status}` });
  });

  it('retries on network errors without leaking the error text', async () => {
    const sink = createWebhookSink(cfg, {
      fetch: (async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:443 secret-token');
      }) as typeof fetch,
    });
    expect(await sink.deliver(event)).toEqual({ status: 'retry', reason: 'network error' });
  });

  it('retries on timeout', async () => {
    const sink = createWebhookSink({ ...cfg, timeoutSeconds: 1 }, {
      fetch: ((_u: string, init: RequestInit) =>
        new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)))) as typeof fetch,
    });
    expect(await sink.deliver(event)).toEqual({ status: 'retry', reason: 'timeout' });
  }, 5000);
});
