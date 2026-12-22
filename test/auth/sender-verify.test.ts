import { generateKeyPairSync } from 'node:crypto';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { describe, expect, it } from 'vitest';
import { verifySender } from '../../src/auth/sender-verify.js';

const policy = { senders: ['info@sacombank.com.vn'], dkimDomains: ['sacombank.com.vn'] };

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const p = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { privateKey: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(), txt: `v=DKIM1; k=rsa; p=${p}` };
}

const bank = keypair();
const ses = keypair();
const evil = keypair();

/** Fake DNS: "selector._domainkey.domain" -> TXT record. */
const dns: Record<string, string> = {
  'emailer._domainkey.sacombank.com.vn': bank.txt,
  'ses._domainkey.amazonses.com': ses.txt,
  'x._domainkey.evil.example': evil.txt,
};
const resolver = async (name: string) => {
  const rec = dns[name];
  if (!rec) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return [[rec]];
};

const body = 'Subject: THONG BAO\r\nMessage-ID: <a@b>\r\nDate: Sun, 20 Dec 2026 04:50:59 +0000\r\nTo: me@example.com\r\n';
const message = (from: string, text = '+ 3,000 VND') => `From: SACOMBANK <${from}>\r\n${body}\r\n${text}\r\n`;

async function sign(msg: string, sigs: Array<{ d: string; s: string; key: string; maxBodyLength?: number }>) {
  const r = await dkimSign(msg, {
    signTime: new Date('2026-12-20T04:50:59Z'),
    signatureData: sigs.map((x) => ({
      signingDomain: x.d,
      selector: x.s,
      privateKey: x.key,
      ...(x.maxBodyLength ? { maxBodyLength: x.maxBodyLength } : {}),
    })),
  });
  expect(r.errors).toEqual([]);
  return Buffer.from(r.signatures + msg);
}

const now = new Date('2026-12-20T05:00:00Z');
const verify = (raw: Buffer) => verifySender(raw, policy, { resolver, now });

describe('verifySender', () => {
  it('accepts a mail signed by the bank domain', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    expect(await verify(raw)).toEqual({ ok: true, from: 'info@sacombank.com.vn', signingDomain: 'sacombank.com.vn' });
  });

  it('accepts when a platform signature (amazonses.com) is also present', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [
      { d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey },
      { d: 'amazonses.com', s: 'ses', key: ses.privateKey },
    ]);
    expect((await verify(raw)).ok).toBe(true);
  });

  it('rejects an unsigned mail with a forged From', async () => {
    const raw = Buffer.from(message('info@sacombank.com.vn'));
    expect(await verify(raw)).toEqual({ ok: false, reason: 'dkim-no-signature-from-bank' });
  });

  it('rejects a forged From signed only by the attacker domain', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'evil.example', s: 'x', key: evil.privateKey }]);
    expect(await verify(raw)).toEqual({ ok: false, reason: 'dkim-no-signature-from-bank' });
  });

  it('rejects a mail signed only by amazonses.com', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'amazonses.com', s: 'ses', key: ses.privateKey }]);
    expect(await verify(raw)).toEqual({ ok: false, reason: 'dkim-no-signature-from-bank' });
  });

  it('rejects a body modified after signing', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    const tampered = Buffer.from(raw.toString().replace('3,000', '3,000,000'));
    expect(await verify(tampered)).toEqual({ ok: false, reason: 'dkim-failed' });
  });

  it('rejects a signature that does not match the DNS key', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: evil.privateKey }]);
    expect(await verify(raw)).toEqual({ ok: false, reason: 'dkim-failed' });
  });

  it('rejects a sender outside the allowlist even with a valid bank signature', async () => {
    const raw = await sign(message('promo@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    expect(await verify(raw)).toEqual({ ok: false, reason: 'sender-not-allowed' });
  });

  it('rejects a signature limited by l= (text could be appended unsigned)', async () => {
    const msg = message('info@sacombank.com.vn');
    const signed = await sign(msg, [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey, maxBodyLength: 5 }]);
    const appended = Buffer.concat([signed, Buffer.from('+ 9,999,999 VND ORD123456\r\n')]);
    expect(await verify(appended)).toEqual({ ok: false, reason: 'dkim-body-length-limited' });
  });

  it('rejects a bank signature that does not cover Message-ID', async () => {
    const msg = message('info@sacombank.com.vn');
    const r = await dkimSign(msg, {
      headerList: 'from:subject:date',
      signTime: new Date('2026-12-20T04:50:59Z'),
      signatureData: [{ signingDomain: 'sacombank.com.vn', selector: 'emailer', privateKey: bank.privateKey }],
    });
    expect(await verify(Buffer.from(r.signatures + msg))).toEqual({ ok: false, reason: 'dkim-message-id-not-signed' });
  });

  it('marks a transient DNS failure as retryable instead of a failed signature', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    for (const code of ['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED']) {
      const flaky = async () => {
        throw Object.assign(new Error(code), { code });
      };
      expect(await verifySender(raw, policy, { resolver: flaky, now })).toEqual({
        ok: false,
        reason: 'dkim-dns-temperror',
        retryable: true,
      });
    }
  });

  it('keeps a missing key (ENOTFOUND) a permanent failure, not retryable', async () => {
    const raw = await sign(message('info@sacombank.com.vn'), [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    const missing = async () => {
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    };
    expect(await verifySender(raw, policy, { resolver: missing, now })).toEqual({ ok: false, reason: 'dkim-failed' });
  });

  it('does not let a DNS outage hide a forged mail: unsigned stays a permanent rejection', async () => {
    const down = async () => {
      throw Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' });
    };
    const raw = Buffer.from(message('info@sacombank.com.vn'));
    expect(await verifySender(raw, policy, { resolver: down, now })).toEqual({ ok: false, reason: 'dkim-no-signature-from-bank' });
  });

  it('rejects a mail with two From headers', async () => {
    const msg = `From: info@sacombank.com.vn\r\nFrom: attacker@evil.example\r\n${body}\r\nx\r\n`;
    const raw = await sign(msg, [{ d: 'sacombank.com.vn', s: 'emailer', key: bank.privateKey }]);
    expect((await verify(raw)).ok).toBe(false);
  });
});
