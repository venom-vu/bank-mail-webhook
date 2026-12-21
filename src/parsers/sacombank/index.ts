import type { BankTransaction, ParsedMail, Parser } from '../../plugins/types.js';
import { leafCells } from '../util/html.js';

const SUBJECT = /GIAO DICH PHAT SINH/i;
const TZ_OFFSET = '+07:00';

/** Labels are bilingual ("Phát sinh/Transaction"); key on the English part. */
function fieldMap(html: string): Map<string, string> {
  const cells = leafCells(html);
  const fields = new Map<string, string>();
  for (let i = 0; i + 1 < cells.length; i++) {
    const label = (cells[i] ?? '').split('/').pop()?.trim().toLowerCase();
    if (label && !fields.has(label)) fields.set(label, cells[i + 1] ?? '');
  }
  return fields;
}

function required(fields: Map<string, string>, key: string): string {
  const v = fields.get(key);
  if (!v) throw new Error(`sacombank: missing field "${key}"`);
  return v;
}

function parseAmount(s: string): { direction: 'in' | 'out'; amount: number; currency: string } {
  const m = /^([+-])\s*(\d{1,3}(?:,\d{3})*|\d+)\s+([A-Z]{3})$/.exec(s);
  if (!m) throw new Error('sacombank: unrecognised amount format');
  return {
    direction: m[1] === '+' ? 'in' : 'out',
    amount: Number((m[2] ?? '').replace(/,/g, '')),
    currency: m[3] ?? '',
  };
}

function parseDate(s: string): Date {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error('sacombank: unrecognised date format');
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00${TZ_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw new Error('sacombank: invalid date');
  return d;
}

/**
 * Removes codes the bank adds around the customer's own text:
 *   incoming: "<text> CKN <digits> <ref> - <SENDER NAME> - Ngan hang <bank>"
 *   outgoing: "<id> <ref> IBFT <text>"
 * Unknown shapes are returned unchanged.
 */
export function cleanContent(raw: string, direction: 'in' | 'out'): string {
  if (direction === 'in') {
    const m = /^(.*)\s+CKN\s+\d+\s+[A-Z0-9]+\s+-\s+.+$/.exec(raw);
    return (m?.[1] ?? raw).trim();
  }
  return raw.replace(/^[A-Z0-9]+\s+[A-Z0-9]+\s+IBFT\s+/, '').trim();
}

export const sacombankParser: Parser = {
  bank: 'sacombank',
  senders: ['info@sacombank.com.vn'],
  dkimDomains: ['sacombank.com.vn'],

  parse(mail: ParsedMail): BankTransaction | null {
    if (!SUBJECT.test(mail.subject)) return null;
    if (!mail.html) throw new Error('sacombank: mail has no HTML body');

    const fields = fieldMap(mail.html);
    const { direction, amount, currency } = parseAmount(required(fields, 'transaction'));
    const rawContent = required(fields, 'description');
    const account = required(fields, 'account');

    return {
      direction,
      amount,
      currency,
      content: cleanContent(rawContent, direction),
      rawContent,
      accountSuffix: account.slice(-4),
      occurredAt: parseDate(required(fields, 'date')),
    };
  },
};
