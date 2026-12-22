import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  dedupeKey,
  eventTxnId,
  type DeliveryEntry,
  type DeliveryStats,
  type DeliveryStatus,
  type DueDelivery,
  type IngestInput,
  type IngestResult,
  type MailLogEntry,
  type MailStatus,
  type Store,
  type StoredTransaction,
} from './types.js';

const MIGRATIONS = [
  `
  CREATE TABLE transactions (
    id             INTEGER PRIMARY KEY,
    dedupe_key     TEXT NOT NULL UNIQUE,
    txn_id         TEXT NOT NULL,
    message_id     TEXT NOT NULL,
    bank           TEXT NOT NULL,
    direction      TEXT NOT NULL CHECK (direction IN ('in','out')),
    amount         INTEGER NOT NULL,
    currency       TEXT NOT NULL,
    content        TEXT NOT NULL,
    raw_content    TEXT NOT NULL,
    account_suffix TEXT,
    occurred_at    TEXT NOT NULL,
    received_at    TEXT NOT NULL,
    source_ref     TEXT NOT NULL,
    created_at     TEXT NOT NULL
  );
  CREATE INDEX transactions_created ON transactions (id DESC);

  CREATE TABLE deliveries (
    id              INTEGER PRIMARY KEY,
    transaction_id  INTEGER NOT NULL REFERENCES transactions(id),
    webhook         TEXT NOT NULL,
    matched_code    TEXT,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','dead')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    last_error      TEXT,
    delivered_at    TEXT,
    created_at      TEXT NOT NULL,
    UNIQUE (transaction_id, webhook)
  );
  CREATE INDEX deliveries_due ON deliveries (status, next_attempt_at);

  CREATE TABLE mail_log (
    message_id  TEXT PRIMARY KEY,
    from_addr   TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('processed','duplicate','rejected','unparsed','ignored')),
    reason      TEXT,
    received_at TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX mail_log_status ON mail_log (status, received_at DESC);

  CREATE TABLE state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

const UPSERT_MAIL = `
  INSERT INTO mail_log (message_id, from_addr, status, reason, received_at, created_at, updated_at)
  VALUES (:message_id, :from_addr, :status, :reason, :received_at, :now, :now)
  ON CONFLICT (message_id) DO UPDATE SET
    status = excluded.status, reason = excluded.reason, updated_at = excluded.updated_at
  WHERE mail_log.status NOT IN ('processed','duplicate','ignored')`;

type Row = Record<string, unknown>;

function toDelivery(r: Row): DeliveryEntry {
  return {
    id: r.id as number,
    transactionId: r.transaction_id as number,
    webhook: r.webhook as string,
    status: r.status as DeliveryStatus,
    attempts: r.attempts as number,
    nextAttemptAt: r.next_attempt_at as string,
    lastError: (r.last_error as string | null) ?? null,
    deliveredAt: (r.delivered_at as string | null) ?? null,
  };
}

function toTransaction(r: Row): StoredTransaction {
  return {
    id: r.id as number,
    txnId: r.txn_id as string,
    messageId: r.message_id as string,
    bank: r.bank as string,
    direction: r.direction as 'in' | 'out',
    amount: r.amount as number,
    currency: r.currency as string,
    content: r.content as string,
    rawContent: r.raw_content as string,
    accountSuffix: (r.account_suffix as string | null) ?? null,
    occurredAt: r.occurred_at as string,
    receivedAt: r.received_at as string,
    sourceRef: r.source_ref as string,
  };
}

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = row.user_version; v < MIGRATIONS.length; v++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async isMailHandled(messageId: string): Promise<boolean> {
    const row = this.db
      .prepare("SELECT 1 AS x FROM mail_log WHERE message_id = ? AND status IN ('processed','duplicate','ignored')")
      .get(messageId);
    return row !== undefined;
  }

  async ingest(input: IngestInput): Promise<IngestResult> {
    const { bank, messageId, from, receivedAt, sourceRef, txn, deliveries } = input;
    const key = dedupeKey(bank, txn, messageId);
    const now = (input.now ?? new Date()).toISOString();
    const mail = (status: MailStatus) => ({
      message_id: messageId,
      from_addr: from,
      status,
      reason: null,
      received_at: receivedAt.toISOString(),
      now,
    });

    return this.transaction((): IngestResult => {
      const existing = this.db.prepare('SELECT id FROM transactions WHERE dedupe_key = ?').get(key) as
        | { id: number }
        | undefined;
      if (existing) {
        this.db.prepare(UPSERT_MAIL).run(mail('duplicate'));
        return { status: 'duplicate', transactionId: existing.id };
      }

      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO transactions
           (dedupe_key, txn_id, message_id, bank, direction, amount, currency, content, raw_content,
            account_suffix, occurred_at, received_at, source_ref, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          key,
          eventTxnId(txn, messageId),
          messageId,
          bank,
          txn.direction,
          txn.amount,
          txn.currency,
          txn.content,
          txn.rawContent,
          txn.accountSuffix ?? null,
          txn.occurredAt.toISOString(),
          receivedAt.toISOString(),
          sourceRef,
          now,
        );
      const transactionId = Number(lastInsertRowid);

      const insertDelivery = this.db.prepare(
        `INSERT INTO deliveries (transaction_id, webhook, matched_code, next_attempt_at, created_at)
         VALUES (?,?,?,?,?)`,
      );
      for (const d of deliveries) insertDelivery.run(transactionId, d.webhook, d.matchedCode, now, now);

      this.db.prepare(UPSERT_MAIL).run(mail('processed'));
      return { status: 'created', transactionId, deliveries: deliveries.length };
    });
  }

  async recordMail(e: { messageId: string; from: string; status: 'rejected' | 'unparsed' | 'ignored'; reason: string; receivedAt: Date }): Promise<void> {
    this.db.prepare(UPSERT_MAIL).run({
      message_id: e.messageId,
      from_addr: e.from,
      status: e.status,
      reason: e.reason,
      received_at: e.receivedAt.toISOString(),
      now: new Date().toISOString(),
    });
  }

  async listTransactions(opts: { limit?: number; offset?: number } = {}): Promise<StoredTransaction[]> {
    const rows = this.db
      .prepare('SELECT * FROM transactions ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(opts.limit ?? 50, opts.offset ?? 0) as Row[];
    return rows.map(toTransaction);
  }

  async claimDue(now: Date, limit: number): Promise<DueDelivery[]> {
    const due = this.db
      .prepare("SELECT * FROM deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT ?")
      .all(now.toISOString(), limit) as Row[];
    const byId = this.db.prepare('SELECT * FROM transactions WHERE id = ?');
    return due.map((d) => ({
      id: d.id as number,
      webhook: d.webhook as string,
      matchedCode: (d.matched_code as string | null) ?? null,
      attempts: d.attempts as number,
      transaction: toTransaction(byId.get(d.transaction_id as number) as Row),
    }));
  }

  async markDelivered(id: number, at: Date, attempts: number): Promise<void> {
    this.db
      .prepare("UPDATE deliveries SET status = 'delivered', attempts = ?, delivered_at = ?, last_error = NULL WHERE id = ?")
      .run(attempts, at.toISOString(), id);
  }

  async markRetry(id: number, attempts: number, nextAttemptAt: Date, error: string): Promise<void> {
    this.db
      .prepare("UPDATE deliveries SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?")
      .run(attempts, nextAttemptAt.toISOString(), error, id);
  }

  async markDead(id: number, attempts: number, error: string): Promise<void> {
    this.db.prepare("UPDATE deliveries SET status = 'dead', attempts = ?, last_error = ? WHERE id = ?").run(attempts, error, id);
  }

  async replayDelivery(id: number, now: Date): Promise<boolean> {
    const r = this.db
      .prepare(
        "UPDATE deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?, delivered_at = NULL WHERE id = ? AND status IN ('dead','delivered')",
      )
      .run(now.toISOString(), id);
    return Number(r.changes) > 0;
  }

  async listDeliveries(opts: { status?: DeliveryStatus; transactionId?: number; limit?: number } = {}): Promise<DeliveryEntry[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.status) {
      where.push('status = ?');
      args.push(opts.status);
    }
    if (opts.transactionId !== undefined) {
      where.push('transaction_id = ?');
      args.push(opts.transactionId);
    }
    args.push(opts.limit ?? 50);
    const sql = `SELECT * FROM deliveries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(toDelivery);
  }

  async deliveryStats(): Promise<DeliveryStats> {
    const r = this.db
      .prepare(
        `SELECT SUM(status = 'pending') AS pending,
                SUM(status = 'dead') AS dead,
                MIN(CASE WHEN status = 'pending' THEN next_attempt_at END) AS oldest
         FROM deliveries`,
      )
      .get() as { pending: number | null; dead: number | null; oldest: string | null };
    return { pending: Number(r.pending ?? 0), dead: Number(r.dead ?? 0), oldestPendingDueAt: r.oldest ?? null };
  }

  async getDelivery(id: number): Promise<DeliveryEntry | null> {
    const row = this.db.prepare('SELECT * FROM deliveries WHERE id = ?').get(id) as Row | undefined;
    return row ? toDelivery(row) : null;
  }

  async getTransaction(id: number): Promise<StoredTransaction | null> {
    const row = this.db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as Row | undefined;
    return row ? toTransaction(row) : null;
  }

  async listMails(opts: { status?: MailStatus; limit?: number } = {}): Promise<MailLogEntry[]> {
    const where = opts.status ? 'WHERE status = ?' : '';
    const args = opts.status ? [opts.status, opts.limit ?? 50] : [opts.limit ?? 50];
    const rows = this.db
      .prepare(`SELECT * FROM mail_log ${where} ORDER BY received_at DESC LIMIT ?`)
      .all(...(args as (string | number)[])) as Row[];
    return rows.map((r) => ({
      messageId: r.message_id as string,
      from: r.from_addr as string,
      status: r.status as MailStatus,
      reason: (r.reason as string | null) ?? null,
      receivedAt: r.received_at as string,
    }));
  }

  async getState(key: string): Promise<string | null> {
    const row = this.db.prepare('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  async setState(key: string, value: string): Promise<void> {
    this.db
      .prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
