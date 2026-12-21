import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sign, verifySignature } from '../../src/sinks/webhook/signature.js';

const secret = '0123456789abcdef';
const body = '{"type":"bank.transaction","amount":3000}';
const t = 1797742259;
const now = new Date(t * 1000);

describe('sign', () => {
  it('is HMAC-SHA256 over "<timestamp>.<body>"', () => {
    const mac = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    expect(sign(secret, body, t)).toBe(`t=${t},v1=${mac}`);
  });
});

describe('verifySignature', () => {
  const header = sign(secret, body, t);

  it('accepts a valid signature inside the window', () => {
    expect(verifySignature({ secret, header, body, now })).toEqual({ ok: true });
    expect(verifySignature({ secret, header, body, now: new Date((t + 299) * 1000) })).toEqual({ ok: true });
  });
  it('rejects replays outside the tolerance (past and future)', () => {
    expect(verifySignature({ secret, header, body, now: new Date((t + 301) * 1000) })).toEqual({ ok: false, reason: 'stale' });
    expect(verifySignature({ secret, header, body, now: new Date((t - 301) * 1000) })).toEqual({ ok: false, reason: 'stale' });
  });
  it('rejects a changed body, a wrong secret or a re-stamped timestamp', () => {
    expect(verifySignature({ secret, header, body: body.replace('3000', '9000'), now })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignature({ secret: 'another-secret-value', header, body, now })).toEqual({ ok: false, reason: 'mismatch' });
    const restamped = header.replace(`t=${t}`, `t=${t + 10}`);
    expect(verifySignature({ secret, header: restamped, body, now })).toEqual({ ok: false, reason: 'mismatch' });
  });
  it('rejects malformed headers', () => {
    for (const h of ['', 'garbage', `t=${t}`, `t=${t},v1=zz`, `v1=${'0'.repeat(64)}`]) {
      expect(verifySignature({ secret, header: h, body, now })).toEqual({ ok: false, reason: 'malformed' });
    }
  });
});
