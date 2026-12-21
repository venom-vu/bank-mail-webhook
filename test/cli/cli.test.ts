import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/index.js';
import { databasePathFromYaml, extractGlobals, readDatabasePath } from '../../src/cli/globals.js';
import { SqliteStore } from '../../src/store/sqlite.js';

let store: SqliteStore;
let out: string[];
let err: string[];
const at = new Date('2026-12-20T05:00:00Z');

const run = async (...args: string[]) => {
  out = [];
  err = [];
  const code = await runCli(args, { store, out: (l) => out.push(l), err: (l) => err.push(l), now: () => at });
  return { code, text: out.join('\n'), errText: err.join('\n') };
};

async function seed(over: { messageId?: string; rawContent?: string; content?: string; direction?: 'in' | 'out'; amount?: number; deliveries?: Array<{ webhook: string; matchedCode: string | null }> } = {}) {
  await store.ingest({
    bank: 'sacombank', messageId: over.messageId ?? '<m1@ses>', from: 'info@sacombank.com.vn', receivedAt: at, sourceRef: 'uid-1', now: at,
    txn: {
      direction: over.direction ?? 'in', amount: over.amount ?? 3000, currency: 'VND', content: over.content ?? 'FLX123456',
      rawContent: over.rawContent ?? 'FLX123456 CKN 1 A - NGUYEN VAN A - Ngan hang Y', accountSuffix: '2004',
      occurredAt: new Date('2026-12-20T04:50:00Z'),
    },
    deliveries: over.deliveries ?? [{ webhook: 'flowxis', matchedCode: 'FLX123456' }],
  });
}

beforeEach(() => {
  store = new SqliteStore(':memory:');
});

describe('txns / txn', () => {
  it('lists recent transactions, newest first, without the raw description', async () => {
    await seed();
    await seed({ messageId: '<m2@ses>', direction: 'out', amount: 1500000, content: 'tra tien' });
    const { code, text } = await run('txns');
    expect(code).toBe(0);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^ID\s+TIME \(\+07:00\)\s+DIR\s+AMOUNT\s+BANK\s+CONTENT$/);
    expect(lines[1]).toMatch(/^2\s+2026-12-20T11:50:00\+07:00\s+OUT\s+-1,500,000 VND\s+sacombank\s+tra tien$/);
    expect(lines[2]).toMatch(/^1\s+.*IN\s+\+3,000 VND\s+sacombank\s+FLX123456$/);
    expect(text).not.toContain('NGUYEN');
  });

  it('shows the raw description only with --raw', async () => {
    await seed();
    expect((await run('txns', '--raw')).text).toContain('NGUYEN VAN A');
    expect((await run('txns', '--json')).text).not.toContain('NGUYEN');
    expect((await run('txns', '--json', '--raw')).text).toContain('NGUYEN VAN A');
  });

  it('emits valid JSON and respects --limit', async () => {
    await seed();
    await seed({ messageId: '<m2@ses>' });
    const { text } = await run('txns', '--json', '-n', '1');
    const parsed = JSON.parse(text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 2, amount: 3000, direction: 'in' });
  });

  it('says so when empty', async () => {
    expect((await run('txns')).text).toBe('No transactions yet.');
  });

  it('shows one transaction with its deliveries', async () => {
    await seed({ deliveries: [{ webhook: 'flowxis', matchedCode: 'FLX123456' }, { webhook: 'audit', matchedCode: null }] });
    const { code, text } = await run('txn', '1');
    expect(code).toBe(0);
    expect(text).toContain('amount:   +3,000 VND');
    expect(text).toContain('account:  ****2004');
    expect(text).toMatch(/flowxis\s+pending/);
    expect(text).toMatch(/audit\s+pending/);
    expect(text).not.toContain('raw:');
  });

  it('reports a missing transaction and bad ids', async () => {
    expect(await run('txn', '99')).toMatchObject({ code: 1, errText: 'Transaction 99 not found' });
    expect((await run('txn', 'abc')).code).toBe(2);
  });
});

describe('terminal safety', () => {
  it('strips control characters from attacker-controlled text in every table', async () => {
    const evil = 'FLX123456\u001b[2J\u001b]0;pwned\u0007 hello\r\nFAKE ROW';
    await seed({ content: evil, rawContent: evil });
    await store.recordMail({ messageId: '<x@y>', from: 'a\u001b[31m@b.c', status: 'rejected', reason: 'r\u001b[0m', receivedAt: at });
    for (const args of [['txns'], ['txns', '--raw'], ['txn', '1', '--raw'], ['mails']]) {
      const { text } = await run(...args);
      expect(text, args.join(' ')).not.toMatch(/[\u001b\u0007\r]/);
    }
    expect((await run('txns')).text.split('\n')).toHaveLength(2);
  });
});

describe('mails / unparsed', () => {
  beforeEach(async () => {
    await store.recordMail({ messageId: '<u@x>', from: 'info@sacombank.com.vn', status: 'unparsed', reason: 'sacombank: missing field "date"', receivedAt: at });
    await store.recordMail({ messageId: '<r@x>', from: 'evil@x.com', status: 'rejected', reason: 'sender-not-allowed', receivedAt: at });
  });

  it('lists unparsed mails with the reason', async () => {
    const { text } = await run('unparsed');
    expect(text).toContain('<u@x>');
    expect(text).toContain('missing field "date"');
    expect(text).not.toContain('<r@x>');
  });
  it('filters mails by status and validates it', async () => {
    expect((await run('mails', '--status', 'rejected')).text).toContain('sender-not-allowed');
    expect((await run('mails')).text).toContain('<u@x>');
    expect(await run('mails', '--status', 'bogus')).toMatchObject({ code: 2 });
  });
  it('says so when empty', async () => {
    expect((await run('mails', '--status', 'ignored')).text).toBe('No ignored mails.');
  });
});

describe('deliveries / replay', () => {
  const kill = async (id: number) => store.markDead(id, 3, 'http 404');

  it('lists deliveries by status', async () => {
    await seed();
    await kill(1);
    expect((await run('deliveries', '--status', 'dead')).text).toMatch(/1\s+#1\s+flowxis\s+dead\s+3\s+.*http 404/);
    expect((await run('deliveries', '--status', 'pending')).text).toBe('No deliveries.');
    expect((await run('deliveries', '--status', 'x')).code).toBe(2);
  });

  it('replays a dead delivery back to pending with a fresh retry budget', async () => {
    await seed();
    await kill(1);
    const r = await run('replay', '1');
    expect(r).toMatchObject({ code: 0, text: 'Delivery 1: queued (flowxis)' });
    expect(await store.getDelivery(1)).toMatchObject({ status: 'pending', attempts: 0, nextAttemptAt: at.toISOString() });
    expect((await store.claimDue(at, 10)).map((d) => d.id)).toEqual([1]);
  });

  it('refuses to resend a delivered one without --force', async () => {
    await seed();
    await store.markDelivered(1, at, 1);
    const refused = await run('replay', '1');
    expect(refused.code).toBe(1);
    expect(refused.errText).toContain('--force');
    expect((await store.getDelivery(1))?.status).toBe('delivered');
    expect((await run('replay', '1', '--force')).code).toBe(0);
    expect((await store.getDelivery(1))?.status).toBe('pending');
  });

  it('reports pending and unknown ids without changing anything', async () => {
    await seed();
    const r = await run('replay', '1', '42');
    expect(r.code).toBe(1);
    expect(r.errText).toContain('Delivery 1: already pending');
    expect(r.errText).toContain('Delivery 42: not found');
  });

  it('replays every dead delivery with --dead', async () => {
    await seed();
    await seed({ messageId: '<m2@ses>' });
    await seed({ messageId: '<m3@ses>' });
    await kill(1);
    await kill(3);
    const r = await run('replay', '--dead');
    expect(r.code).toBe(0);
    expect(r.text).toBe('Delivery 3: queued (flowxis)\nDelivery 1: queued (flowxis)');
    expect(await store.listDeliveries({ status: 'dead' })).toHaveLength(0);
    expect((await run('replay', '--dead')).text).toBe('No dead deliveries.');
  });

  it('needs ids or --dead', async () => {
    expect((await run('replay')).code).toBe(2);
    expect((await run('replay', 'x')).code).toBe(2);
  });
});

describe('usage', () => {
  it('prints help and rejects unknown commands/options', async () => {
    expect((await run('help')).text).toContain('Usage: bmw');
    expect((await run('--help')).code).toBe(0);
    expect((await run()).code).toBe(2);
    expect(await run('frobnicate')).toMatchObject({ code: 2 });
    expect((await run('txns', '--nope')).code).toBe(2);
    expect((await run('txns', '-n', '0')).code).toBe(2);
  });
});

describe('globals', () => {
  it('extracts --db and --config and keeps the rest', () => {
    expect(extractGlobals(['--db', 'x.sqlite', 'txns', '-n', '5', '--config', 'c.yml'])).toEqual({ db: 'x.sqlite', config: 'c.yml', rest: ['txns', '-n', '5'] });
  });
  it('reads only the database path from the config, without needing env secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bmw-'));
    const f = join(dir, 'c.yml');
    writeFileSync(f, 'imap: {password: "${NOT_SET}"}\ndatabase: {path: /var/lib/bmw/db.sqlite}\n');
    expect(readDatabasePath(f)).toBe('/var/lib/bmw/db.sqlite');
    writeFileSync(f, 'imap: {}\n');
    expect(readDatabasePath(f)).toBe('./data/bmw.sqlite');
    expect(databasePathFromYaml('database: {path: /x/y.sqlite}')).toBe('/x/y.sqlite');
    expect(databasePathFromYaml('banks: [acb]')).toBe('./data/bmw.sqlite');
  });
});
