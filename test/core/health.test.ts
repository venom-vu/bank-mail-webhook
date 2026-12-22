import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateHealth, startHealthServer, type HealthInput } from '../../src/core/health.js';

const T0 = new Date('2026-12-20T05:00:00Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

const input = (o: Partial<HealthInput> = {}): HealthInput => ({
  imap: { connected: true, lastSyncAt: at(590), deferred: false },
  deliveries: { pending: 0, dead: 0, oldestPendingDueAt: null },
  startedAt: T0,
  now: at(600),
  imapStaleMs: 180_000,
  workerStuckMs: 300_000,
  ...o,
});

describe('evaluateHealth', () => {
  it('is ok when IMAP is syncing and nothing is overdue', () => {
    const r = evaluateHealth(input());
    expect(r.status).toBe('ok');
    expect(r.problems).toEqual([]);
    expect(r.imap.last_sync_age_seconds).toBe(10);
  });

  it('flags a disconnected IMAP session', () => {
    expect(evaluateHealth(input({ imap: { connected: false, lastSyncAt: at(590), deferred: false } })).problems).toContain('imap-disconnected');
  });

  it('flags a stale sync (connection hung without erroring)', () => {
    const r = evaluateHealth(input({ imap: { connected: true, lastSyncAt: at(100), deferred: false } }));
    expect(r.status).toBe('unhealthy');
    expect(r.problems).toEqual(['imap-sync-stale']);
  });

  it('gives the first sync time before failing, then flags it', () => {
    const never = { connected: true, lastSyncAt: null, deferred: false };
    expect(evaluateHealth(input({ imap: never, now: at(60) })).status).toBe('ok');
    expect(evaluateHealth(input({ imap: never, now: at(400) })).problems).toContain('imap-never-synced');
  });

  it('flags a stuck worker only when a pending delivery is long overdue', () => {
    const due = (s: number) => ({ pending: 1, dead: 0, oldestPendingDueAt: at(s).toISOString() });
    expect(evaluateHealth(input({ deliveries: due(590) })).status).toBe('ok');
    // A delivery waiting for its backoff is in the future, never "overdue".
    expect(evaluateHealth(input({ deliveries: due(5000) })).status).toBe('ok');
    expect(evaluateHealth(input({ deliveries: due(100) })).problems).toEqual(['delivery-worker-stuck']);
  });

  it('reports dead deliveries and deferred mail without calling the service unhealthy', () => {
    const r = evaluateHealth(input({ deliveries: { pending: 0, dead: 3, oldestPendingDueAt: null }, imap: { connected: true, lastSyncAt: at(590), deferred: true } }));
    expect(r.status).toBe('ok');
    expect(r.deliveries.dead).toBe(3);
    expect(r.imap.mail_deferred).toBe(true);
  });

  it('exposes counts and ages only', () => {
    const json = JSON.stringify(evaluateHealth(input()));
    expect(Object.keys(JSON.parse(json)).sort()).toEqual(['deliveries', 'imap', 'problems', 'status', 'uptime_seconds']);
  });
});

describe('startHealthServer', () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  async function serve(report: () => Promise<ReturnType<typeof evaluateHealth>>) {
    const s = await startHealthServer({ port: 0, host: '127.0.0.1', report });
    stop = s.stop;
    return `http://127.0.0.1:${(s.server.address() as AddressInfo).port}`;
  }

  it('answers 200 when ok, on /healthz only', async () => {
    const base = await serve(async () => evaluateHealth(input()));
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('ok');
    expect((await fetch(`${base}/other`)).status).toBe(404);
    expect((await fetch(`${base}/healthz`, { method: 'POST' })).status).toBe(405);
  });

  it('answers 503 when unhealthy', async () => {
    const base = await serve(async () => evaluateHealth(input({ imap: { connected: false, lastSyncAt: null, deferred: false } })));
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(503);
    expect((await res.json()).problems).toContain('imap-disconnected');
  });

  it('answers 503 when the report itself fails', async () => {
    const base = await serve(() => Promise.reject(new Error('db gone')));
    expect((await fetch(`${base}/healthz`)).status).toBe(503);
  });
});
