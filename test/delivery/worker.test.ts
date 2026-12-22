import { beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/core/config.js';
import { backoffSeconds, processDue } from '../../src/delivery/worker.js';
import type { BankEvent, DeliveryResult, Sink } from '../../src/plugins/types.js';
import { SqliteStore } from '../../src/store/sqlite.js';

const config = (hook: object = {}) =>
  parseConfig({
    imap: { host: 'h', user: 'u', password: 'p' },
    banks: ['sacombank'],
    webhooks: [{ name: 'flowxis', url: 'https://example.com/h', secret: '0123456789abcdef', maxAttempts: 3, baseDelaySeconds: 30, ...hook }],
  });

class FakeSink implements Sink {
  name = 'flowxis';
  calls: BankEvent[] = [];
  constructor(public results: DeliveryResult[]) {}
  async deliver(e: BankEvent): Promise<DeliveryResult> {
    this.calls.push(e);
    return this.results.shift() ?? { status: 'ok' };
  }
}

let store: SqliteStore;
let clock: number;
const now = () => new Date(clock);
const noJitter = () => 0.5;

async function seed(webhook = 'flowxis') {
  await store.ingest({
    bank: 'sacombank', messageId: '<m1@ses>', from: 'info@sacombank.com.vn', receivedAt: new Date(clock), sourceRef: 'uid-1', now: new Date(clock),
    txn: { direction: 'in', amount: 3000, currency: 'VND', content: 'FLX123456', rawContent: 'FLX123456 CKN 1 A - X - Ngan hang Y', occurredAt: new Date(clock) },
    deliveries: [{ webhook, matchedCode: 'FLX123456' }],
  });
}
const deps = (sink: FakeSink, cfg = config()) => ({
  store, now, random: noJitter, sinks: new Map([[sink.name, sink as Sink]]), webhooks: cfg.webhooks,
});
const only = async () => (await store.listDeliveries())[0]!;

beforeEach(() => {
  store = new SqliteStore(':memory:');
  clock = Date.parse('2026-12-20T05:00:00Z');
});

describe('backoffSeconds', () => {
  it('doubles per attempt and caps at 6 hours', () => {
    const at = (n: number) => backoffSeconds(n, 30, () => 0.5);
    expect([at(1), at(2), at(3), at(4)]).toEqual([30, 60, 120, 240]);
    expect(at(30)).toBe(6 * 3600);
  });
  it('stays within +/-20% jitter', () => {
    expect(backoffSeconds(1, 100, () => 0)).toBe(80);
    expect(backoffSeconds(1, 100, () => 1)).toBe(120);
  });
});

describe('processDue', () => {
  it('delivers a pending delivery with the built event', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'ok' }]);
    expect(await processDue(deps(sink))).toEqual({ delivered: 1, retried: 0, dead: 0 });
    expect(sink.calls[0]).toMatchObject({ txn_id: 'm1@ses', matched_code: 'FLX123456', amount: 3000 });
    expect(sink.calls[0]).not.toHaveProperty('raw_content');
    expect(await only()).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(await processDue(deps(sink))).toEqual({ delivered: 0, retried: 0, dead: 0 });
  });

  it('includes raw_content only for webhooks with includeRaw', async () => {
    await seed();
    const sink = new FakeSink([]);
    await processDue(deps(sink, config({ includeRaw: true })));
    expect(sink.calls[0]?.raw_content).toBe('FLX123456 CKN 1 A - X - Ngan hang Y');
  });

  it('schedules a retry with exponential backoff and does not resend before it is due', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'retry', reason: 'http 503' }, { status: 'retry', reason: 'http 503' }]);
    expect(await processDue(deps(sink))).toEqual({ delivered: 0, retried: 1, dead: 0 });
    expect(await only()).toMatchObject({ status: 'pending', attempts: 1, lastError: 'http 503', nextAttemptAt: new Date(clock + 30_000).toISOString() });

    expect(await processDue(deps(sink))).toEqual({ delivered: 0, retried: 0, dead: 0 });
    expect(sink.calls).toHaveLength(1);

    clock += 30_000;
    await processDue(deps(sink));
    expect(await only()).toMatchObject({ attempts: 2, nextAttemptAt: new Date(clock + 60_000).toISOString() });
  });

  it('moves to dead-letter after maxAttempts', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'retry', reason: 'http 500' }, { status: 'retry', reason: 'http 500' }, { status: 'retry', reason: 'http 500' }]);
    for (let i = 0; i < 3; i++) {
      await processDue(deps(sink));
      clock += 3_600_000;
    }
    expect(await only()).toMatchObject({ status: 'dead', attempts: 3, lastError: 'max attempts reached: http 500' });
    expect(await processDue(deps(sink))).toEqual({ delivered: 0, retried: 0, dead: 0 });
  });

  it('dead-letters permanent failures immediately', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'permanent', reason: 'http 404' }]);
    expect(await processDue(deps(sink))).toEqual({ delivered: 0, retried: 0, dead: 1 });
    expect(await only()).toMatchObject({ status: 'dead', attempts: 1, lastError: 'http 404' });
  });

  it('calls onDead once per dead delivery, with a reason code and no transaction content', async () => {
    await seed();
    const dead: unknown[] = [];
    const sink = new FakeSink([{ status: 'permanent', reason: 'http 401' }]);
    await processDue({ ...deps(sink), onDead: async (i) => void dead.push(i) });
    expect(dead).toEqual([{ id: 1, webhook: 'flowxis', reason: 'http 401', attempts: 1 }]);
    expect(JSON.stringify(dead)).not.toContain('FLX123456');
  });

  it('does not call onDead for a retry or a success', async () => {
    await seed();
    const dead: unknown[] = [];
    await processDue({ ...deps(new FakeSink([{ status: 'retry', reason: 'timeout' }])), onDead: async (i) => void dead.push(i) });
    clock += 3600_000;
    await processDue({ ...deps(new FakeSink([{ status: 'ok' }])), onDead: async (i) => void dead.push(i) });
    expect(dead).toEqual([]);
  });

  it('keeps bookkeeping intact when onDead throws', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'permanent', reason: 'http 404' }]);
    const summary = await processDue({ ...deps(sink), onDead: async () => Promise.reject(new Error('alert down')) });
    expect(summary.dead).toBe(1);
    expect(await only()).toMatchObject({ status: 'dead' });
  });

  it('treats a throwing sink as a retry', async () => {
    await seed();
    const sink = new FakeSink([]);
    sink.deliver = async () => {
      throw new Error('boom');
    };
    expect((await processDue(deps(sink))).retried).toBe(1);
    expect((await only()).lastError).toBe('sink error');
  });

  it('dead-letters deliveries for a webhook that is no longer configured', async () => {
    await seed('removed-hook');
    const sink = new FakeSink([]);
    expect((await processDue(deps(sink))).dead).toBe(1);
    expect((await only()).lastError).toBe('webhook not configured');
    expect(sink.calls).toHaveLength(0);
  });

  it('keeps a failing delivery from blocking the others', async () => {
    await seed();
    await store.ingest({
      bank: 'sacombank', messageId: '<m2@ses>', from: 'info@sacombank.com.vn', receivedAt: new Date(clock), sourceRef: 'uid-2', now: new Date(clock),
      txn: { direction: 'in', amount: 5000, currency: 'VND', content: 'x', rawContent: 'x', occurredAt: new Date(clock) },
      deliveries: [{ webhook: 'flowxis', matchedCode: null }],
    });
    const sink = new FakeSink([{ status: 'permanent', reason: 'http 400' }, { status: 'ok' }]);
    expect(await processDue(deps(sink))).toEqual({ delivered: 1, retried: 0, dead: 1 });
  });
});

describe('logging', () => {
  it('logs the failure reason code (and no transaction content) on retry and dead', async () => {
    await seed();
    const logs: Array<[string, Record<string, unknown>]> = [];
    const sink = new FakeSink([{ status: 'retry', reason: 'network error' }, { status: 'permanent', reason: 'http 404' }]);
    const d = { ...deps(sink), log: (m: string, f: Record<string, unknown>) => logs.push([m, f]) };
    await processDue(d);
    clock += 3_600_000;
    await processDue(d);
    expect(logs.map(([m, f]) => [m, f.reason])).toEqual([['delivery retry', 'network error'], ['delivery dead', 'http 404']]);
    expect(JSON.stringify(logs)).not.toContain('FLX123456');
  });
});

describe('replay', () => {
  it('puts a dead delivery back with a fresh retry budget and delivers it', async () => {
    await seed();
    const sink = new FakeSink([{ status: 'permanent', reason: 'http 404' }]);
    await processDue(deps(sink));
    const id = (await only()).id;

    expect(await store.replayDelivery(id, now())).toBe(true);
    expect(await only()).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await processDue(deps(sink))).toEqual({ delivered: 1, retried: 0, dead: 0 });
    expect(await only()).toMatchObject({ status: 'delivered' });
  });

  it('can re-send an already delivered one, but not a pending or unknown one', async () => {
    await seed();
    const id = (await only()).id;
    expect(await store.replayDelivery(id, now())).toBe(false);
    await processDue(deps(new FakeSink([])));
    expect(await store.replayDelivery(id, now())).toBe(true);
    expect(await store.replayDelivery(9999, now())).toBe(false);
  });

  it('lists deliveries by status', async () => {
    await seed();
    await processDue(deps(new FakeSink([{ status: 'permanent', reason: 'http 404' }])));
    expect(await store.listDeliveries({ status: 'dead' })).toHaveLength(1);
    expect(await store.listDeliveries({ status: 'pending' })).toHaveLength(0);
  });
});
