import type { BankEvent } from '../plugins/types.js';
import type { StoredTransaction } from '../store/types.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** ISO-8601 in Vietnam time (+07:00), seconds precision. */
export function toVietnamIso(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + VN_OFFSET_MS).toISOString();
  return shifted.replace(/\.\d{3}Z$/, '+07:00');
}

export function buildEvent(t: StoredTransaction, matchedCode: string | null, includeRaw: boolean): BankEvent {
  return {
    type: 'bank.transaction',
    txn_id: t.txnId,
    bank: t.bank,
    direction: t.direction,
    amount: t.amount,
    currency: t.currency,
    content: t.content,
    matched_code: matchedCode,
    account_suffix: t.accountSuffix,
    occurred_at: toVietnamIso(t.occurredAt),
    received_at: t.receivedAt,
    source_ref: t.messageId,
    ...(includeRaw ? { raw_content: t.rawContent } : {}),
  };
}
