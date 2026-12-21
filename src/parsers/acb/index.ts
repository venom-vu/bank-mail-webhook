import type { BankTransaction, ParsedMail, Parser } from '../../plugins/types.js';
import { decodeEntities } from '../util/html.js';

const SUBJECT = /bao so du tu dong/i;
const TZ_OFFSET = '+07:00';

/**
 * The mail is prose with the values in <b> tags, in Vietnamese then English. The payer's own
 * text sits inside the Content tag, so every anchor must occur exactly once: a payer who types
 * "Latest transaction: Credit ..." into the description makes the mail ambiguous (unparsed)
 * instead of changing the amount.
 */
const ACCOUNT = /updates\s+your\s+<b>(\d+)<\/b>\s+account\s+balance/gi;
const LATEST = /Latest\s+transaction:\s*(Credit|Debit)\s*<b>([^<]*)<\/b>/gi;
const CONTENT = /Content:\s*<b>([^<]*)<\/b>/gi;

function only(html: string, re: RegExp, what: string): RegExpMatchArray & { index: number } {
  const all = [...html.matchAll(re)];
  if (all.length !== 1) throw new Error(`acb: expected exactly one "${what}", found ${all.length}`);
  return all[0] as RegExpMatchArray & { index: number };
}

function parseAmount(s: string, kind: string): { direction: 'in' | 'out'; amount: number; currency: string } {
  const m = /^([+-])\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d+))?\s+([A-Z]{3})$/.exec(s.trim());
  if (!m) throw new Error('acb: unrecognised amount format');
  const [, sign, whole, frac, currency] = m;
  if (currency !== 'VND') throw new Error('acb: unsupported currency');
  if (frac && /[1-9]/.test(frac)) throw new Error('acb: VND amount has a fractional part');
  const direction = sign === '+' ? 'in' : 'out';
  if ((direction === 'in') !== (kind.toLowerCase() === 'credit')) throw new Error('acb: amount sign contradicts credit/debit');
  return { direction, amount: Number((whole ?? '').replace(/,/g, '')), currency };
}

/** ddmmyy + hh:mm:ss (Vietnam time) -> Date; throws when it is not a real date. */
function parseStamp(ddmmyy: string, time: string): Date {
  const [dd, mm, yy] = [ddmmyy.slice(0, 2), ddmmyy.slice(2, 4), ddmmyy.slice(4, 6)];
  const d = new Date(`20${yy}-${mm}-${dd}T${time}${TZ_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw new Error('acb: invalid date in description');
  const back = new Date(d.getTime() + 7 * 3600_000).toISOString();
  if (!back.startsWith(`20${yy}-${mm}-${dd}T`)) throw new Error('acb: invalid date in description');
  return d;
}

/**
 * ACB wraps the description with its own markers, anchored at the end so that text typed by
 * the payer can never be mistaken for them:
 *   credit: "<text> GD <ref> <ddmmyy>-<hh:mm:ss>"   (an interbank transfer is prefixed with "IBFT ", then the payer's text)
 *   debit:  "<text>-<ddmmyy>-<hh:mm:ss> <ref>"            (the default text is "<NAME> CHUYEN KHOAN")
 * Unknown shapes are returned unchanged and the mail's own Date header is used for the time.
 */
export function splitContent(raw: string, mailDate: Date): { content: string; occurredAt: Date } {
  const credit = /^(.*)\s+GD\s+[A-Z0-9]{10,20}\s+(\d{6})-(\d{2}:\d{2}:\d{2})$/s.exec(raw);
  if (credit) {
    const text = (credit[1] ?? '').replace(/^IBFT(?:\s+|$)/, '');
    return { content: text.trim(), occurredAt: parseStamp(credit[2]!, credit[3]!) };
  }
  const debit = /^(.*)-(\d{6})-(\d{2}:\d{2}:\d{2})\s+[A-Z0-9]{8,20}$/s.exec(raw);
  if (debit) return { content: (debit[1] ?? '').trim(), occurredAt: parseStamp(debit[2]!, debit[3]!) };
  return { content: raw.trim(), occurredAt: mailDate };
}

export const acbParser: Parser = {
  bank: 'acb',
  senders: ['mailalert@acb.com.vn'],
  dkimDomains: ['acb.com.vn'],

  parse(mail: ParsedMail): BankTransaction | null {
    if (!SUBJECT.test(mail.subject)) return null;
    if (!mail.html) throw new Error('acb: mail has no HTML body');

    const account = only(mail.html, ACCOUNT, 'account');
    const latest = only(mail.html, LATEST, 'latest transaction');
    const content = only(mail.html, CONTENT, 'content');
    if (!(account.index < latest.index && latest.index < content.index)) throw new Error('acb: unexpected field order');

    const { direction, amount, currency } = parseAmount(decodeEntities(latest[2] ?? ''), latest[1] ?? '');
    const rawContent = decodeEntities(content[1] ?? '').replace(/\s+/g, ' ').trim();
    const split = splitContent(rawContent, mail.date);

    return {
      direction,
      amount,
      currency,
      content: split.content,
      rawContent,
      accountSuffix: (account[1] ?? '').slice(-4),
      occurredAt: split.occurredAt,
    };
  },
};
