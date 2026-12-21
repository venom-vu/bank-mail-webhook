import { describe, expect, it } from 'vitest';
import { buildEvent, toVietnamIso } from '../../src/core/events.js';
import type { StoredTransaction } from '../../src/store/types.js';

const stored: StoredTransaction = {
  id: 1, txnId: 'T1', messageId: '<m1@ses>', bank: 'sacombank', direction: 'in', amount: 3000, currency: 'VND',
  content: 'FLX123456', rawContent: 'FLX123456 CKN 1 A - NGUYEN VAN A - Ngan hang Y', accountSuffix: null,
  occurredAt: '2026-12-20T03:50:00.000Z', receivedAt: '2026-12-20T04:51:00.000Z', sourceRef: 'uid-1',
};

describe('buildEvent', () => {
  it('maps a stored transaction to the public event shape', () => {
    expect(buildEvent(stored, 'FLX123456', false)).toEqual({
      type: 'bank.transaction', txn_id: 'T1', bank: 'sacombank', direction: 'in', amount: 3000, currency: 'VND',
      content: 'FLX123456', matched_code: 'FLX123456', account_suffix: null,
      occurred_at: '2026-12-20T10:50:00+07:00', received_at: '2026-12-20T04:51:00.000Z', source_ref: '<m1@ses>',
    });
  });
  it('adds raw_content only when asked', () => {
    expect(buildEvent(stored, null, false)).not.toHaveProperty('raw_content');
    expect(buildEvent(stored, null, true).raw_content).toBe(stored.rawContent);
  });
  it('formats Vietnam time', () => {
    expect(toVietnamIso('2026-12-20T17:30:00.000Z')).toBe('2026-12-21T00:30:00+07:00');
  });
});
