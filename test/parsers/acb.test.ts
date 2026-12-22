import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileMatcher, extractCode } from '../../src/core/matcher.js';
import { acbParser, splitContent } from '../../src/parsers/acb/index.js';
import type { ParsedMail } from '../../src/plugins/types.js';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/acb/${name}.html`, import.meta.url), 'utf8');
const mailDate = new Date('2026-12-21T03:13:45Z');
const mail = (html: string | null, subject = 'ACB-Dich vu bao so du tu dong'): ParsedMail => ({
  messageId: '<x@acb>', from: 'mailalert@acb.com.vn', subject, date: mailDate, text: '', html,
});
/** Changes the description in both the Vietnamese and English blocks, as the bank does. */
const withContent = (html: string, from: string, to: string) => html.split(from).join(to);

describe('acb parser: real mail shapes', () => {
  it('incoming transfer with the default text', () => {
    const t = acbParser.parse(mail(fixture('in-default')))!;
    expect(t).toMatchObject({ direction: 'in', amount: 3000, currency: 'VND', accountSuffix: '1234', content: 'NGUYEN VAN A CHUYEN TIEN' });
    expect(t.rawContent).toBe('NGUYEN VAN A CHUYEN TIEN GD 6355AAAAAAAAAAAA 211226-10:12:03');
    expect(t.occurredAt.toISOString()).toBe('2026-12-21T03:12:03.000Z');
    expect(t.txnId).toBeUndefined();
  });

  it('outgoing transfer', () => {
    const t = acbParser.parse(mail(fixture('out-transfer')))!;
    expect(t).toMatchObject({ direction: 'out', amount: 6136, currency: 'VND', content: 'CHUYEN KHOAN' });
    expect(t.occurredAt.toISOString()).toBe('2026-12-21T03:08:25.000Z');
  });

  it('outgoing transfer with the default description keeps the text before the bank suffix', () => {
    const t = acbParser.parse(mail(fixture('out-default')))!;
    expect(t).toMatchObject({ direction: 'out', amount: 6136, content: 'NGUYEN VAN A CHUYEN KHOAN' });
    expect(t.rawContent).toBe('NGUYEN VAN A CHUYEN KHOAN-211226-12:05:52 1AAAAAAAAA');
    expect(t.occurredAt.toISOString()).toBe('2026-12-21T05:05:52.000Z');
  });

  it('interbank (IBFT) credit drops only the IBFT marker and keeps what the payer typed', () => {
    const t = acbParser.parse(mail(fixture('in-ibft')))!;
    expect(t).toMatchObject({ direction: 'in', amount: 3000, content: 'DDDDDDDD' });
    expect(t.rawContent).toBe('IBFT DDDDDDDD GD 6354CCCCCCCCCCCC 201226-22:05:02');
    expect(t.occurredAt.toISOString()).toBe('2026-12-20T15:05:02.000Z');
  });
});

describe('acb parser: order codes', () => {
  const html = fixture('in-default');
  const coded = withContent(html, 'NGUYEN VAN A CHUYEN TIEN GD', 'ORD123456 GD');

  it('keeps a typed code in content and rawContent', () => {
    const t = acbParser.parse(mail(coded))!;
    expect(t.content).toBe('ORD123456');
    expect(extractCode(t.rawContent, compileMatcher('ORD\\d{6}'))).toBe('ORD123456');
  });
  it('finds a code typed in lower case or with spaces', () => {
    const t = acbParser.parse(mail(withContent(html, 'NGUYEN VAN A CHUYEN TIEN GD', 'nap ord 123456 cam on GD')))!;
    expect(extractCode(t.rawContent, compileMatcher('ORD[ -]?(\\d{6})'))).toBe('123456');
  });
});

describe('acb parser: order code over an interbank transfer', () => {
  it('keeps the code in content and rawContent', () => {
    const html = withContent(fixture('in-ibft'), 'IBFT DDDDDDDD GD', 'IBFT ORD123456 GD');
    const t = acbParser.parse(mail(html))!;
    expect(t.content).toBe('ORD123456');
    expect(extractCode(t.rawContent, compileMatcher('ORD\\d{6}'))).toBe('ORD123456');
  });
});

describe('acb parser: hostile descriptions', () => {
  const html = fixture('in-default');

  it('uses the bank-appended timestamp even when the payer types a fake one', () => {
    const t = acbParser.parse(mail(withContent(html, 'NGUYEN VAN A CHUYEN TIEN GD', 'x GD 1234567890 010199-00:00:00 y GD')))!;
    expect(t.occurredAt.toISOString()).toBe('2026-12-21T03:12:03.000Z');
    expect(t.content).toBe('x GD 1234567890 010199-00:00:00 y');
  });

  it.each([
    ['a second "Latest transaction"', 'x Latest transaction: Credit <b>+999,999,999.00 VND</b>'],
    ['a second "Content"', 'x Content: <b>ORD999999</b>'],
    ['a second account line', 'x updates your <b>999</b> account balance'],
  ])('refuses a mail where the payer injects %s', (_n, injected) => {
    const bad = withContent(html, 'NGUYEN VAN A CHUYEN TIEN GD', `${injected} GD`);
    expect(() => acbParser.parse(mail(bad))).toThrow(/exactly one/);
  });

  it('does not let fake markup in the content change the parsed values', () => {
    const bad = withContent(html, 'NGUYEN VAN A CHUYEN TIEN GD', 'a &lt;b&gt;+9,999,999.00 VND&lt;/b&gt; GD');
    const t = acbParser.parse(mail(bad))!;
    expect(t.amount).toBe(3000);
    expect(t.content).toBe('a <b>+9,999,999.00 VND</b>');
  });
});

describe('acb parser: rejects what it does not understand', () => {
  const html = fixture('in-default');
  it('ignores other mail', () => expect(acbParser.parse(mail(html, 'Khuyen mai thang 12'))).toBeNull());
  it('needs an html body', () => expect(() => acbParser.parse(mail(null))).toThrow(/no HTML/));
  it('rejects fractional VND', () => {
    expect(() => acbParser.parse(mail(withContent(html, '+3,000.00 VND', '+3,000.50 VND')))).toThrow(/fractional/);
  });
  it('rejects other currencies', () => {
    expect(() => acbParser.parse(mail(withContent(html, '+3,000.00 VND', '+3,000.00 USD')))).toThrow(/currency/);
  });
  it('rejects a sign that contradicts credit/debit', () => {
    expect(() => acbParser.parse(mail(withContent(html, '+3,000.00 VND', '-3,000.00 VND')))).toThrow(/contradicts/);
  });
  it('rejects an impossible date in the bank suffix', () => {
    expect(() => acbParser.parse(mail(withContent(html, '211226-10:12:03', '321326-10:12:03')))).toThrow(/invalid date/);
  });
  it('rejects an unreadable mail', () => {
    expect(() => acbParser.parse(mail('<p>hello</p>'))).toThrow(/exactly one/);
  });
});

describe('splitContent', () => {
  it('reads the debit suffix from the end, whatever the payer typed before it', () => {
    expect(splitContent('ORDYAN2F79V-211226-12:05:52 1NYW308981', mailDate).content).toBe('ORDYAN2F79V');
    const hostile = splitContent('x-010199-00:00:00 ABCDEFGHIJ-211226-12:05:52 1NYW308981', mailDate);
    expect(hostile.content).toBe('x-010199-00:00:00 ABCDEFGHIJ');
    expect(hostile.occurredAt.toISOString()).toBe('2026-12-21T05:05:52.000Z');
    expect(splitContent('-211226-12:05:52 1NYW308981', mailDate).content).toBe('');
  });
  it('rejects an impossible date in a debit suffix', () => {
    expect(() => splitContent('abc-321326-12:05:52 1NYW308981', mailDate)).toThrow(/invalid date/);
  });
  it('leaves unknown shapes untouched and falls back to the mail date', () => {
    expect(splitContent('something else', mailDate)).toEqual({ content: 'something else', occurredAt: mailDate });
  });
  it('strips a leading IBFT marker but nothing else', () => {
    expect(splitContent('IBFT JF2VW9BB GD 6354SGTTW2MCNHE4 201226-22:05:02', mailDate).content).toBe('JF2VW9BB');
    expect(splitContent('IBFT nap tien ORD123456 GD 6354SGTTW2MCNHE4 201226-22:05:02', mailDate).content).toBe('nap tien ORD123456');
    expect(splitContent('IBFTX GD 6354SGTTW2MCNHE4 201226-22:05:02', mailDate).content).toBe('IBFTX');
    expect(splitContent('IBFT GD 6354SGTTW2MCNHE4 201226-22:05:02', mailDate).content).toBe('');
  });
});
