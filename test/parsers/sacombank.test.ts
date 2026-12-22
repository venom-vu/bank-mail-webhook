import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ParsedMail } from '../../src/plugins/types.js';
import { cleanContent, sacombankParser } from '../../src/parsers/sacombank/index.js';
import { compileMatcher, extractCode } from '../../src/core/matcher.js';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/sacombank/${name}.html`, import.meta.url), 'utf8');

const mail = (html: string | null, subject = 'SACOMBANK THONG BAO GIAO DICH PHAT SINH'): ParsedMail => ({
  messageId: '<x@test>',
  from: 'info@sacombank.com.vn',
  subject,
  date: new Date('2026-12-20T04:50:59Z'),
  text: '',
  html,
});

describe('sacombank parser', () => {
  it('parses an incoming transfer with the default content', () => {
    const t = sacombankParser.parse(mail(fixture('in-default')))!;
    expect(t).toMatchObject({ direction: 'in', amount: 3000, currency: 'VND', accountSuffix: '2004' });
    expect(t.content).toBe('NGUYEN VAN A chuyen tien');
    expect(t.rawContent).toBe('NGUYEN VAN A chuyen tien CKN 111111 AAAAAAAA - NGUYEN VAN A - Ngan hang TMCP Quan Doi');
    expect(t.occurredAt.toISOString()).toBe('2026-12-20T04:50:00.000Z');
    expect(t.txnId).toBeUndefined();
  });

  it('parses an outgoing IBFT transfer', () => {
    const t = sacombankParser.parse(mail(fixture('out-ibft')))!;
    expect(t).toMatchObject({ direction: 'out', amount: 3000, content: 'NGUYEN VAN A chuyen tien' });
    expect(t.occurredAt.toISOString()).toBe('2026-12-20T05:16:00.000Z');
  });

  it('keeps the order code in content and rawContent', () => {
    const t = sacombankParser.parse(mail(fixture('in-order-code')))!;
    expect(t.content).toBe('ORD123456');
    expect(extractCode(t.rawContent, compileMatcher('ORD\\d{6}'))).toBe('ORD123456');
  });

  it('ignores mails that are not transaction notices', () => {
    expect(sacombankParser.parse(mail(fixture('in-default'), 'Khuyen mai'))).toBeNull();
  });

  it('throws when it looks like a notice but cannot be read', () => {
    expect(() => sacombankParser.parse(mail(null))).toThrow(/no HTML/);
    expect(() => sacombankParser.parse(mail('<table><tr><td>x</td></tr></table>'))).toThrow(/missing field/);
    const bad = fixture('in-default').replace('+ 3,000 VND', 'three thousand');
    expect(() => sacombankParser.parse(mail(bad))).toThrow(/amount/);
  });
});

describe('cleanContent', () => {
  it('leaves unknown shapes untouched', () => {
    expect(cleanContent('something else', 'in')).toBe('something else');
    expect(cleanContent('something else', 'out')).toBe('something else');
  });
  it('strips only the bank-added suffix when user text mentions CKN', () => {
    expect(cleanContent('pay CKN 12 AB - x CKN 610057 S2L73NPB - A B - Ngan hang X', 'in')).toBe('pay CKN 12 AB - x');
  });
});
