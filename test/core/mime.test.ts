import { describe, expect, it } from 'vitest';
import { parseMail } from '../../src/core/mime.js';
import { buildMail, fixture } from '../helpers/mail.js';

describe('parseMail', () => {
  it('decodes a base64 HTML mail and normalises the headers', async () => {
    const mail = await buildMail({ html: fixture('in-order-code'), signWith: null, from: 'Info@Sacombank.com.vn' });
    const p = await parseMail(mail.raw, new Date(0));
    expect(p).toMatchObject({
      messageId: '<m1@ses>',
      from: 'info@sacombank.com.vn',
      subject: 'SACOMBANK THONG BAO GIAO DICH PHAT SINH',
    });
    expect(p.date.toISOString()).toBe('2026-12-20T04:50:59.000Z');
    expect(p.html).toContain('ORD123456');
    expect(p.html).toContain('Phát sinh');
  });

  it('returns an empty messageId when the header is missing and falls back for the date', async () => {
    const raw = Buffer.from('From: a@b.c\r\nSubject: x\r\n\r\nhello\r\n');
    const p = await parseMail(raw, new Date('2026-01-01T00:00:00Z'));
    expect(p.messageId).toBe('');
    expect(p.date.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(p.html).toBeNull();
    expect(p.text).toContain('hello');
  });
});
