import type { BankTransaction } from '../plugins/types.js';

/** What happened to a mail. Only metadata is kept for it; the body is never stored. */
export type MailStatus = 'processed' | 'duplicate' | 'rejected' | 'unparsed' | 'ignored';

export interface PlannedDelivery {
  webhook: string;
  matchedCode: string | null;
}

export interface IngestInput {
  bank: string;
  messageId: string;
  from: string;
  receivedAt: Date;
  sourceRef: string;
  txn: BankTransaction;
  deliveries: PlannedDelivery[];
  /** Clock for created_at / first delivery time; defaults to the current time. */
  now?: Date;
}

export type IngestResult =
  | { status: 'created'; transactionId: number; deliveries: number }
  | { status: 'duplicate'; transactionId: number };

export interface StoredTransaction {
  id: number;
  /** Id exposed in webhook events: the bank's txn id, else the Message-ID. */
  txnId: string;
  messageId: string;
  bank: string;
  direction: 'in' | 'out';
  amount: number;
  currency: string;
  content: string;
  rawContent: string;
  accountSuffix: string | null;
  occurredAt: string;
  receivedAt: string;
  sourceRef: string;
}

export type DeliveryStatus = 'pending' | 'delivered' | 'dead';

export interface DueDelivery {
  id: number;
  webhook: string;
  matchedCode: string | null;
  /** Attempts already made before this one. */
  attempts: number;
  transaction: StoredTransaction;
}

export interface DeliveryEntry {
  id: number;
  transactionId: number;
  webhook: string;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  deliveredAt: string | null;
}

export interface DeliveryStats {
  pending: number;
  dead: number;
  /** When the earliest still-pending delivery became due; null when nothing is pending. */
  oldestPendingDueAt: string | null;
}

export interface MailLogEntry {
  messageId: string;
  from: string;
  status: MailStatus;
  reason: string | null;
  receivedAt: string;
}

export interface Store {
  /** True once a mail was processed (or recognised as a duplicate, or ignored as a non-transaction mail); rejected/unparsed mails may be retried. */
  isMailHandled(messageId: string): Promise<boolean>;
  /** Atomically stores the transaction and its deliveries; idempotent on the dedupe key. */
  ingest(input: IngestInput): Promise<IngestResult>;
  /** Records a rejected/unparsed mail (metadata only). Never downgrades a handled mail. */
  recordMail(entry: { messageId: string; from: string; status: 'rejected' | 'unparsed' | 'ignored'; reason: string; receivedAt: Date }): Promise<void>;
  /** Pending deliveries whose next_attempt_at has passed, oldest first. */
  claimDue(now: Date, limit: number): Promise<DueDelivery[]>;
  markDelivered(id: number, at: Date, attempts: number): Promise<void>;
  markRetry(id: number, attempts: number, nextAttemptAt: Date, error: string): Promise<void>;
  markDead(id: number, attempts: number, error: string): Promise<void>;
  /** Puts a dead or delivered delivery back to pending with a fresh retry budget. Returns false if not found/pending. */
  replayDelivery(id: number, now: Date): Promise<boolean>;
  listDeliveries(opts?: { status?: DeliveryStatus; transactionId?: number; limit?: number }): Promise<DeliveryEntry[]>;
  getDelivery(id: number): Promise<DeliveryEntry | null>;
  /** Counts for health checks. */
  deliveryStats(): Promise<DeliveryStats>;
  getTransaction(id: number): Promise<StoredTransaction | null>;
  listTransactions(opts?: { limit?: number; offset?: number }): Promise<StoredTransaction[]>;
  listMails(opts?: { status?: MailStatus; limit?: number }): Promise<MailLogEntry[]>;
  /** Small key/value state (e.g. the IMAP position). */
  getState(key: string): Promise<string | null>;
  setState(key: string, value: string): Promise<void>;
  close(): Promise<void>;
}

/** Bank's own id when present, otherwise the Message-ID without angle brackets. */
export function eventTxnId(txn: BankTransaction, messageId: string): string {
  return txn.txnId ?? messageId.replace(/^<|>$/g, '');
}

/** Dedupe key: scoped by bank when the bank provides an id, else by Message-ID. */
export function dedupeKey(bank: string, txn: BankTransaction, messageId: string): string {
  return txn.txnId ? `${bank}:${txn.txnId}` : `msg:${messageId}`;
}
