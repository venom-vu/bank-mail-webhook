import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'X-BMW-Signature';

/** Signs `${timestamp}.${body}` with HMAC-SHA256; returns the header value "t=<unix>,v1=<hex>". */
export function sign(secret: string, body: string, timestamp: number): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

export type VerifyFailure = 'malformed' | 'stale' | 'mismatch';

/**
 * Reference verifier for receivers: checks the HMAC in constant time and rejects
 * timestamps further than `toleranceSeconds` from now (replay protection).
 */
export function verifySignature(opts: {
  secret: string;
  header: string;
  body: string;
  toleranceSeconds?: number;
  now?: Date;
}): { ok: true } | { ok: false; reason: VerifyFailure } {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(opts.header.trim());
  if (!m) return { ok: false, reason: 'malformed' };
  const timestamp = Number(m[1]);
  const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSec - timestamp) > (opts.toleranceSeconds ?? 300)) return { ok: false, reason: 'stale' };

  const expected = Buffer.from(sign(opts.secret, opts.body, timestamp).split('v1=')[1]!, 'hex');
  const given = Buffer.from(m[2]!, 'hex');
  return timingSafeEqual(expected, given) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
