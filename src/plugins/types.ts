/** Contract shared by core and plugins. Plugins must import only from this file. */

export interface RawMail {
  /** Original RFC822 bytes, kept untouched so DKIM can be verified. */
  raw: Buffer;
  messageId: string;
  receivedAt: Date;
  /** Source-specific reference (e.g. IMAP UID). */
  ref: string;
}

export interface ParsedMail {
  messageId: string;
  from: string;
  subject: string;
  date: Date;
  text: string;
  html: string | null;
}

export type MailOutcome = 'processed' | 'rejected' | 'unparsed';

export interface MailSource {
  readonly name: string;
  start(onMail: (mail: RawMail) => Promise<void>): Promise<void>;
  ack(mail: RawMail, outcome: MailOutcome): Promise<void>;
  stop(): Promise<void>;
}

export interface BankTransaction {
  /** Bank-provided transaction id; core falls back to Message-ID when absent. */
  txnId?: string;
  direction: 'in' | 'out';
  /** Integer amount in the currency's base unit (VND has no minor unit). */
  amount: number;
  currency: string;
  /** Cleaned user-facing description (bank-added codes stripped). */
  content: string;
  /** Description exactly as in the mail; the order-code regex runs on this. */
  rawContent: string;
  accountSuffix?: string;
  occurredAt: Date;
}

export interface Parser {
  readonly bank: string;
  /** Exact From addresses accepted for this bank (lowercase). */
  readonly senders: readonly string[];
  /** DKIM `d=` domains that count as the bank's own signature. */
  readonly dkimDomains: readonly string[];
  /** Returns null when the mail is not a transaction notice. Throws if it looks like one but cannot be read. */
  parse(mail: ParsedMail): BankTransaction | null;
}

export interface BankEvent {
  type: 'bank.transaction';
  txn_id: string;
  bank: string;
  direction: 'in' | 'out';
  amount: number;
  currency: string;
  content: string;
  matched_code: string | null;
  /** Description exactly as in the mail; present only for webhooks with includeRaw. May contain personal data. */
  raw_content?: string;
  account_suffix: string | null;
  occurred_at: string;
  received_at: string;
  source_ref: string;
}

export type DeliveryResult =
  | { status: 'ok' }
  | { status: 'retry'; reason: string }
  | { status: 'permanent'; reason: string };

export interface Sink {
  readonly name: string;
  deliver(event: BankEvent): Promise<DeliveryResult>;
}
