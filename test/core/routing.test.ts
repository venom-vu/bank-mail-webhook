import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/core/config.js';
import { planDeliveries } from '../../src/core/routing.js';
import type { BankTransaction } from '../../src/plugins/types.js';

const hook = (name: string, extra: object = {}) => ({ name, url: `https://x.io/${name}`, secret: '0123456789abcdef', ...extra });
const cfg = (webhooks: object[], emitDirections?: string[]) =>
  parseConfig({
    imap: { host: 'h', user: 'u', password: 'p' },
    banks: ['sacombank'],
    ...(emitDirections ? { emitDirections } : {}),
    webhooks,
  });

const txn = (rawContent: string, direction: 'in' | 'out' = 'in'): BankTransaction => ({
  direction,
  amount: 1,
  currency: 'VND',
  content: rawContent,
  rawContent,
  occurredAt: new Date(),
});

describe('planDeliveries', () => {
  const c = cfg([hook('ord', { pattern: 'ORD[ -]?(\\d{6})' }), hook('shop', { pattern: 'SHP\\d{4}' }), hook('all')]);

  it('routes each transaction to the receivers whose pattern matches', () => {
    expect(planDeliveries(txn('nap ord 123456 CKN 1 A - X - Ngan hang Y'), c)).toEqual([
      { webhook: 'ord', matchedCode: '123456' },
      { webhook: 'all', matchedCode: null },
    ]);
    expect(planDeliveries(txn('SHP0042'), c)).toEqual([
      { webhook: 'shop', matchedCode: 'SHP0042' },
      { webhook: 'all', matchedCode: null },
    ]);
  });

  it('skips pattern receivers when nothing matches, unless deliverUnmatched is set', () => {
    expect(planDeliveries(txn('chuyen tien'), c)).toEqual([{ webhook: 'all', matchedCode: null }]);
    const lenient = cfg([hook('ord', { pattern: 'ORD\\d{6}', deliverUnmatched: true })]);
    expect(planDeliveries(txn('chuyen tien'), lenient)).toEqual([{ webhook: 'ord', matchedCode: null }]);
  });

  it('only emits configured directions (outgoing is off by default)', () => {
    expect(planDeliveries(txn('ORD123456', 'out'), c)).toEqual([]);
    const both = cfg([hook('all')], ['in', 'out']);
    expect(planDeliveries(txn('x', 'out'), both)).toHaveLength(1);
  });
});
