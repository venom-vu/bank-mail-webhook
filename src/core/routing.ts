import type { BankTransaction } from '../plugins/types.js';
import type { Config } from './config.js';
import { compileMatcher, extractCode } from './matcher.js';
import type { PlannedDelivery } from '../store/types.js';

const compiled = new Map<string, RegExp>();
function matcherFor(pattern: string): RegExp {
  let re = compiled.get(pattern);
  if (!re) compiled.set(pattern, (re = compileMatcher(pattern)));
  return re;
}

/**
 * Decides which webhooks receive a transaction. The order-code regex runs on the
 * raw bank description. A webhook without a pattern receives everything; one with
 * a pattern receives only matches, unless deliverUnmatched is set.
 */
export function planDeliveries(
  txn: BankTransaction,
  cfg: Pick<Config, 'emitDirections' | 'webhooks'>,
): PlannedDelivery[] {
  if (!cfg.emitDirections.includes(txn.direction)) return [];
  const plan: PlannedDelivery[] = [];
  for (const w of cfg.webhooks) {
    if (!w.pattern) {
      plan.push({ webhook: w.name, matchedCode: null });
      continue;
    }
    const code = extractCode(txn.rawContent, matcherFor(w.pattern));
    if (code || w.deliverUnmatched) plan.push({ webhook: w.name, matchedCode: code });
  }
  return plan;
}
