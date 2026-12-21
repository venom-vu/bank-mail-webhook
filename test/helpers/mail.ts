import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import type { RawMail } from '../../src/plugins/types.js';

export function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const p = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { privateKey: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(), txt: `v=DKIM1; k=rsa; p=${p}` };
}

export const bankKey = keypair();
export const evilKey = keypair();

/** Fake DNS holding the "bank" key only. */
export const dnsCalls: string[] = [];
export const resolver = async (name: string) => {
  dnsCalls.push(name);
  if (name === 'emailer._domainkey.sacombank.com.vn' || name === 's1._domainkey.acb.com.vn') return [[bankKey.txt]];
  throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
};

export const fixture = (name: string, bank = 'sacombank') =>
  readFileSync(new URL(`../fixtures/${bank}/${name}.html`, import.meta.url), 'utf8');

export const RECEIVED_AT = new Date('2026-12-20T05:00:00Z');

export interface MailOpts {
  from?: string;
  subject?: string;
  messageId?: string | null;
  html: string;
  signWith?: 'bank' | 'evil' | null;
  headerList?: string;
  /** Signing identity; defaults to the Sacombank one. */
  dkim?: { domain: string; selector: string };
}

/** Builds a base64 HTML mail like Sacombank's, optionally DKIM-signed. */
export async function buildMail(o: MailOpts): Promise<RawMail> {
  const from = o.from ?? 'info@sacombank.com.vn';
  const messageId = o.messageId === undefined ? '<m1@ses>' : o.messageId;
  const b64 = Buffer.from(o.html).toString('base64').replace(/(.{76})/g, '$1\r\n');
  const msg =
    `MIME-Version: 1.0\r\nFrom: SACOMBANK <${from}>\r\nTo: me@example.com\r\n` +
    `Date: Sun, 20 Dec 2026 04:50:59 +0000\r\nSubject: ${o.subject ?? 'SACOMBANK THONG BAO GIAO DICH PHAT SINH'}\r\n` +
    (messageId ? `Message-ID: ${messageId}\r\n` : '') +
    `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}\r\n`;

  let raw = Buffer.from(msg);
  const key = o.signWith === 'evil' ? evilKey : bankKey;
  if (o.signWith !== null) {
    const r = await dkimSign(msg, {
      signTime: new Date('2026-12-20T04:50:59Z'),
      ...(o.headerList ? { headerList: o.headerList } : {}),
      signatureData: [{ signingDomain: o.dkim?.domain ?? 'sacombank.com.vn', selector: o.dkim?.selector ?? 'emailer', privateKey: key.privateKey }],
    });
    raw = Buffer.from(r.signatures + msg);
  }
  return { raw, messageId: messageId ?? '', receivedAt: RECEIVED_AT, ref: 'uid-1' };
}
