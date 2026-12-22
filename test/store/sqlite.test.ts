import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BankTransaction } from '../../src/plugins/types.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { IngestInput } from '../../src/store/types.js';

const txn = (over: Partial<BankTransaction> = {}): BankTransaction => ({
  direction: 'in',
  amount: 3000,
  currency: 'VND',
  content: 'FLX123456',
  rawContent: 'FLX123456 CKN 1 A - X - Ngan hang Y',
  accountSuffix: '2004',
  occurredAt: new Date('2026-12-20T04:50:00Z'),
  ...over,
});

const input = (over: Partial<IngestInput> = {}): IngestInput => ({
  bank: 'sacombank',
  messageId: '<m1@ses>',
  from: 'info@sacombank.com.vn',
  receivedAt: new Date('2026-12-20T04:51:00Z'),
  sourceRef: 'uid-1',
  txn: txn(),
  deliveries: [{ webhook: 'flowxis', matchedCode: 'FLX123456' }],
  ...over,
});

let store: SqliteStore;
beforeEach(() => {
  store = new SqliteStore(':memory:');
});

describe('deliveryStats', () => {
  it('is empty on a new database', async () => {
    expect(await store.deliveryStats()).toEqual({ pending: 0, dead: 0, oldestPendingDueAt: null });
  });

  it('counts pending and dead and reports the earliest pending due time', async () => {
    const t = new Date('2026-12-20T05:00:00Z');
    await store.ingest(input({ now: t }));
    await store.ingest(input({ messageId: '<m2@ses>', now: new Date(t.getTime() + 60_000) }));
    await store.ingest(input({ messageId: '<m3@ses>', now: new Date(t.getTime() + 120_000) }));
    const [first] = await store.claimDue(new Date(t.getTime() + 600_000), 1);
    await store.markDead(first!.id, 1, 'http 404');
    const stats = await store.deliveryStats();
    expect(stats.pending).toBe(2);
    expect(stats.dead).toBe(1);
    expect(stats.oldestPendingDueAt).toBeTruthy();
  });
});

describe('ingest', () => {
  it('stores the transaction with a pending delivery', async () => {
    const r = await store.ingest(input());
    expect(r).toMatchObject({ status: 'created', deliveries: 1 });
    const [t] = await store.listTransactions();
    expect(t).toMatchObject({ txnId: 'm1@ses', amount: 3000, direction: 'in', bank: 'sacombank', accountSuffix: '2004' });
    expect(await store.isMailHandled('<m1@ses>')).toBe(true);
  });

  it('is idempotent: the same mail again creates nothing new', async () => {
    const first = await store.ingest(input());
    const again = await store.ingest(input());
    expect(again).toEqual({ status: 'duplicate', transactionId: (first as { transactionId: number }).transactionId });
    expect(await store.listTransactions()).toHaveLength(1);
  });

  it('dedupes by the bank txn id across different Message-IDs', async () => {
    await store.ingest(input({ txn: txn({ txnId: 'T1' }) }));
    const r = await store.ingest(input({ messageId: '<m2@ses>', txn: txn({ txnId: 'T1' }) }));
    expect(r.status).toBe('duplicate');
    expect(await store.listTransactions()).toHaveLength(1);
    const mails = await store.listMails({ status: 'duplicate' });
    expect(mails.map((m) => m.messageId)).toEqual(['<m2@ses>']);
  });

  it('does not treat the same txn id from another bank as a duplicate', async () => {
    await store.ingest(input({ txn: txn({ txnId: 'T1' }) }));
    const r = await store.ingest(input({ bank: 'vietcombank', messageId: '<m2@ses>', txn: txn({ txnId: 'T1' }) }));
    expect(r.status).toBe('created');
  });

  it('treats different Message-IDs without a bank txn id as separate transactions', async () => {
    await store.ingest(input());
    const r = await store.ingest(input({ messageId: '<m2@ses>' }));
    expect(r.status).toBe('created');
    expect(await store.listTransactions()).toHaveLength(2);
  });

  it('exposes the bank txn id as txnId when available', async () => {
    await store.ingest(input({ txn: txn({ txnId: 'T9' }) }));
    expect((await store.listTransactions())[0]?.txnId).toBe('T9');
  });

  it('stores a transaction without deliveries (direction not emitted)', async () => {
    const r = await store.ingest(input({ deliveries: [] }));
    expect(r).toMatchObject({ status: 'created', deliveries: 0 });
  });

  it('rolls back everything if a delivery fails to insert', async () => {
    const bad = input({
      deliveries: [
        { webhook: 'a', matchedCode: null },
        { webhook: 'a', matchedCode: null },
      ],
    });
    await expect(store.ingest(bad)).rejects.toThrow();
    expect(await store.listTransactions()).toHaveLength(0);
    expect(await store.isMailHandled('<m1@ses>')).toBe(false);
    expect((await store.ingest(input())).status).toBe('created');
  });

  it('keeps newest transactions first and supports paging', async () => {
    for (const n of [1, 2, 3]) await store.ingest(input({ messageId: `<m${n}@ses>` }));
    const page = await store.listTransactions({ limit: 2, offset: 1 });
    expect(page.map((t) => t.messageId)).toEqual(['<m2@ses>', '<m1@ses>']);
  });
});

describe('recordMail', () => {
  const rejected = { messageId: '<bad@x>', from: 'evil@x', status: 'rejected' as const, reason: 'sender-not-allowed', receivedAt: new Date('2026-12-20T00:00:00Z') };

  it('logs rejected and unparsed mails as metadata and lists them by status', async () => {
    await store.recordMail(rejected);
    await store.recordMail({ ...rejected, messageId: '<u@x>', status: 'unparsed', reason: 'missing field' });
    expect(await store.listMails({ status: 'rejected' })).toEqual([
      { messageId: '<bad@x>', from: 'evil@x', status: 'rejected', reason: 'sender-not-allowed', receivedAt: '2026-12-20T00:00:00.000Z' },
    ]);
    expect(await store.listMails({ status: 'unparsed' })).toHaveLength(1);
    expect(await store.isMailHandled('<bad@x>')).toBe(false);
  });

  it('lets a rejected/unparsed mail be reprocessed successfully later', async () => {
    await store.recordMail({ ...rejected, messageId: '<m1@ses>', status: 'unparsed', reason: 'parser bug' });
    await store.ingest(input());
    expect(await store.isMailHandled('<m1@ses>')).toBe(true);
    expect(await store.listMails({ status: 'unparsed' })).toHaveLength(0);
  });

  it('never downgrades a processed mail', async () => {
    await store.ingest(input());
    await store.recordMail({ ...rejected, messageId: '<m1@ses>' });
    expect(await store.isMailHandled('<m1@ses>')).toBe(true);
    expect(await store.listMails({ status: 'rejected' })).toHaveLength(0);
  });
});

describe('persistence and schema', () => {
  it('survives reopening the database file and still dedupes', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bmw-')), 'nested', 'db.sqlite');
    const a = new SqliteStore(path);
    await a.ingest(input());
    await a.close();
    const b = new SqliteStore(path);
    expect((await b.ingest(input())).status).toBe('duplicate');
    expect(await b.listTransactions()).toHaveLength(1);
    await b.close();
  });

  it('stores no mail body anywhere', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bmw-')), 'db.sqlite');
    new SqliteStore(path);
    const db = new DatabaseSync(path);
    const cols = (db.prepare("SELECT m.name AS t, p.name AS c FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type='table'").all() as { t: string; c: string }[]).map((r) => `${r.t}.${r.c}`);
    expect(cols.filter((c) => /body|html|raw_mail|eml/i.test(c))).toEqual([]);
  });
});
