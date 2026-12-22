import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RawMail } from '../../src/plugins/types.js';
import { ImapSource, type ImapSourceOptions } from '../../src/sources/imap/index.js';
import { ImapAuthError, type FetchedMessage, type ImapConnect, type ImapSession } from '../../src/sources/imap/types.js';
import { SqliteStore } from '../../src/store/sqlite.js';

interface Msg extends FetchedMessage {
  from: string;
  size: number;
}

/** In-memory IMAP mailbox standing in for a real server. */
class FakeServer {
  uidValidity = '100';
  messages = new Map<number, Msg>();
  nextUid = 1;
  connects = 0;
  fetched: number[] = [];
  failConnect: Error | null = null;
  sessions: FakeSession[] = [];

  add(from: string, opts: { size?: number; date?: Date; silent?: boolean } = {}): number {
    const uid = this.nextUid++;
    this.messages.set(uid, {
      from,
      size: opts.size ?? 100,
      raw: Buffer.from(`mail-${uid}`),
      internalDate: opts.date ?? new Date('2026-12-20T05:00:00Z'),
      messageId: `<m${uid}@x>`,
    });
    if (!opts.silent) this.sessions.forEach((s) => s.fireNew());
    return uid;
  }

  connect: ImapConnect = async () => {
    this.connects++;
    if (this.failConnect) throw this.failConnect;
    const s = new FakeSession(this);
    this.sessions.push(s);
    return s;
  };

  dropAll() {
    this.sessions.forEach((s) => s.fireClose());
    this.sessions = [];
  }
}

class FakeSession implements ImapSession {
  uidValidity: string;
  private newCb: () => void = () => undefined;
  private closeCb: () => void = () => undefined;
  closed = false;
  constructor(private readonly srv: FakeServer) {
    this.uidValidity = srv.uidValidity;
  }
  fireNew() { this.newCb(); }
  fireClose() { this.closeCb(); }
  async maxUid() { return Math.max(0, ...this.srv.messages.keys()); }
  async searchUids(q: { senders: readonly string[]; minUid?: number; since?: Date }) {
    return [...this.srv.messages.entries()]
      .filter(([uid, m]) => q.senders.includes(m.from) && uid >= (q.minUid ?? 0) && (!q.since || m.internalDate >= q.since))
      .map(([uid]) => uid)
      .sort((a, b) => a - b);
  }
  async getMessage(uid: number, maxBytes: number) {
    const m = this.srv.messages.get(uid);
    if (!m) return null;
    this.srv.fetched.push(uid);
    return m.size > maxBytes ? ('too-large' as const) : { raw: m.raw, internalDate: m.internalDate, messageId: m.messageId };
  }
  onNew(cb: () => void) { this.newCb = cb; }
  onClose(cb: () => void) { this.closeCb = cb; }
  async close() { this.closed = true; }
}

const BANK = 'info@sacombank.com.vn';
let srv: FakeServer;
let store: SqliteStore;
let received: RawMail[];
let source: ImapSource | undefined;

const make = (over: Partial<ImapSourceOptions> = {}) =>
  (source = new ImapSource({
    connect: srv.connect,
    state: store,
    stateKey: 'imap:test',
    senders: [BANK],
    pollIntervalMs: 60_000,
    backfillDays: 0,
    maxMessageBytes: 1000,
    backoffMs: { initial: 5, max: 20 },
    ...over,
  }));
const handler = async (m: RawMail) => void received.push(m);

async function waitFor(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(() => {
  srv = new FakeServer();
  store = new SqliteStore(':memory:');
  received = [];
  source = undefined;
});
afterEach(async () => {
  await source?.stop();
});

describe('ImapSource', () => {
  it('ignores existing mail on first run and processes mail that arrives afterwards', async () => {
    srv.add(BANK);
    srv.add(BANK);
    await make().start(handler);
    expect(received).toEqual([]);

    srv.add(BANK);
    await waitFor(() => received.length === 1);
    expect(received[0]).toMatchObject({ messageId: '<m3@x>', ref: '100:3', receivedAt: new Date('2026-12-20T05:00:00Z') });
    expect(received[0]!.raw.toString()).toBe('mail-3');
  });

  it('only downloads mail from allowlisted senders', async () => {
    await make().start(handler);
    srv.add('promo@spam.example');
    srv.add(BANK);
    await waitFor(() => received.length === 1);
    expect(srv.fetched).toEqual([2]);
  });

  it('backfills recent mail on first run when configured', async () => {
    const now = new Date('2026-12-20T06:00:00Z');
    srv.add(BANK, { date: new Date('2026-12-01T00:00:00Z') });
    srv.add(BANK, { date: new Date('2026-12-19T00:00:00Z') });
    srv.add(BANK, { date: new Date('2026-12-20T01:00:00Z') });
    await make({ backfillDays: 2, now: () => now }).start(handler);
    await waitFor(() => received.length === 2);
    expect(received.map((m) => m.ref)).toEqual(['100:2', '100:3']);
  });

  it('keeps its position across restarts and picks up mail that arrived while stopped', async () => {
    await make().start(handler);
    srv.add(BANK);
    await waitFor(() => received.length === 1);
    await source!.stop();

    srv.add(BANK, { silent: true });
    received = [];
    await make().start(handler);
    await waitFor(() => received.length === 1);
    expect(received[0]!.ref).toBe('100:2');
  });

  it('does not advance past a mail whose handler failed, and retries it', async () => {
    await make().start(async () => undefined);
    let calls = 0;
    await source!.stop();
    const flaky = async (m: RawMail) => {
      calls++;
      if (calls === 1) throw new Error('db down');
      received.push(m);
    };
    srv.add(BANK, { silent: true });
    await make().start(flaky);
    await waitFor(() => received.length === 1);
    expect(calls).toBe(2);
    expect(received[0]!.ref).toBe('100:1');
  });

  it('holds its position on a "retry" outcome and offers the same mail again, in order', async () => {
    const seen: string[] = [];
    let deferFirst = true;
    await make({ pollIntervalMs: 20 }).start(async (m) => {
      seen.push(m.ref);
      if (m.ref === '100:1' && deferFirst) {
        deferFirst = false;
        return 'retry';
      }
      received.push(m);
    });
    srv.add(BANK);
    srv.add(BANK);
    await waitFor(() => received.length === 2);
    expect(seen).toEqual(['100:1', '100:1', '100:2']);
    expect(received.map((m) => m.ref)).toEqual(['100:1', '100:2']);
  });

  it('reports connection and last sync for health checks', async () => {
    const src = make({ pollIntervalMs: 20 });
    expect(src.status()).toEqual({ connected: false, lastSyncAt: null, deferred: false });
    await src.start(handler);
    await waitFor(() => src.status().lastSyncAt !== null);
    expect(src.status()).toMatchObject({ connected: true, deferred: false });
    await src.stop();
    expect(src.status().connected).toBe(false);
  });

  it('marks the source as deferred while a mail is held back, and clears it once handled', async () => {
    let hold = true;
    const src = make({ pollIntervalMs: 20 });
    await src.start(async (m) => {
      if (hold) return 'retry';
      received.push(m);
    });
    srv.add(BANK);
    await waitFor(() => src.status().deferred);
    hold = false;
    await waitFor(() => received.length === 1);
    await waitFor(() => !src.status().deferred);
  });

  it('reconnects after the connection drops and still receives mail', async () => {
    await make().start(handler);
    expect(srv.connects).toBe(1);
    srv.dropAll();
    await waitFor(() => srv.connects === 2);
    srv.add(BANK);
    await waitFor(() => received.length === 1);
  });

  it('falls back to polling when IDLE never reports new mail', async () => {
    await make({ pollIntervalMs: 30 }).start(handler);
    srv.add(BANK, { silent: true });
    await waitFor(() => received.length === 1);
  });

  it('picks up mail that arrives while it is busy handling another, without waiting for the poll', async () => {
    let added = false;
    await make({ pollIntervalMs: 60_000 }).start(async (m) => {
      received.push(m);
      if (!added) {
        added = true;
        srv.add(BANK); // arrives mid-drain
      }
    });
    srv.add(BANK);
    await waitFor(() => received.length === 2, 1000);
    expect(received.map((m) => m.ref)).toEqual(['100:1', '100:2']);
  });

  it('resets its position when UIDVALIDITY changes instead of replaying old mail', async () => {
    srv.add(BANK);
    await make().start(handler);
    await source!.stop();

    srv.uidValidity = '200';
    srv.messages.clear();
    srv.nextUid = 1;
    srv.add(BANK, { silent: true });
    srv.add(BANK, { silent: true });
    await make().start(handler);
    expect(received).toEqual([]);
    srv.add(BANK);
    await waitFor(() => received.length === 1);
    expect(received[0]!.ref).toBe('200:3');
  });

  it('skips oversized and vanished mail but keeps going', async () => {
    await make().start(handler);
    srv.add(BANK, { size: 5000 });
    srv.add(BANK);
    await waitFor(() => received.length === 1);
    expect(received[0]!.ref).toBe('100:2');
  });

  it('fails startup on bad credentials without retrying', async () => {
    srv.failConnect = new ImapAuthError();
    await expect(make().start(handler)).rejects.toThrow(/authentication failed/);
    expect(srv.connects).toBe(1);
  });

  it('keeps retrying in the background when the server is merely unreachable', async () => {
    srv.failConnect = new Error('ECONNREFUSED');
    await make().start(handler);
    await waitFor(() => srv.connects >= 3);
    srv.failConnect = null;
    await waitFor(() => srv.sessions.length === 1);
    srv.add(BANK);
    await waitFor(() => received.length === 1);
  });

  it('closes the session and stops cleanly', async () => {
    await make().start(handler);
    const session = srv.sessions[0]!;
    await source!.stop();
    expect(session.closed).toBe(true);
    const before = srv.connects;
    await new Promise((r) => setTimeout(r, 50));
    expect(srv.connects).toBe(before);
  });
});

describe('store state', () => {
  it('stores and overwrites key/value state', async () => {
    expect(await store.getState('k')).toBeNull();
    await store.setState('k', 'a');
    await store.setState('k', 'b');
    expect(await store.getState('k')).toBe('b');
  });
});
