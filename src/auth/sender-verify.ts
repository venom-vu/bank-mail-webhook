import { dkimVerify } from 'mailauth/lib/dkim/verify';

export interface SenderPolicy {
  /** Exact From addresses accepted (lowercase). */
  senders: readonly string[];
  /** DKIM `d=` domains that count as the bank's own signature. */
  dkimDomains: readonly string[];
}

export type RejectReason =
  | 'from-missing-or-multiple'
  | 'sender-not-allowed'
  | 'dkim-no-signature-from-bank'
  | 'dkim-failed'
  | 'dkim-dns-temperror'
  | 'dkim-not-aligned'
  | 'dkim-from-not-signed'
  | 'dkim-message-id-not-signed'
  | 'dkim-body-length-limited';

export type VerifyResult =
  | { ok: true; from: string; signingDomain: string }
  /**
   * `retryable` is set only when the verdict could not be reached because of a transient
   * DNS failure while fetching the bank's key. The mail is not proven bad; try again later.
   */
  | { ok: false; reason: RejectReason; retryable?: true };

export interface VerifyOptions {
  /** DNS resolver override (tests). Same signature as dns.promises.resolve. */
  resolver?: (name: string, rr: string) => Promise<unknown>;
  /** Time used to check signature validity; use the mail's received time. */
  now?: Date;
}

/**
 * Accepts a mail only if its single From address is allowlisted AND it carries a
 * valid DKIM signature from one of the bank's own domains that covers From and
 * Message-ID, is aligned with the From domain and is not limited by an `l=` body length.
 * Signatures from other domains (e.g. the sending platform's amazonses.com) never count.
 */
export async function verifySender(raw: Buffer, policy: SenderPolicy, opts: VerifyOptions = {}): Promise<VerifyResult> {
  const dkim = await dkimVerify(raw, {
    ...(opts.resolver ? { resolver: opts.resolver as never } : {}),
    ...(opts.now ? { curTime: opts.now } : {}),
  });

  const fromAddrs = (dkim.headerFrom ?? []).map((a: string) => a.toLowerCase());
  const from = fromAddrs[0];
  if (fromAddrs.length !== 1 || !from) return { ok: false, reason: 'from-missing-or-multiple' };
  if (!policy.senders.includes(from)) return { ok: false, reason: 'sender-not-allowed' };

  const bankDomains = new Set(policy.dkimDomains.map((d) => d.toLowerCase()));
  const ours = dkim.results.flatMap((r) => {
    const domain = r.signingDomain?.toLowerCase();
    return domain && bankDomains.has(domain) ? [{ r, domain }] : [];
  });
  if (ours.length === 0) return { ok: false, reason: 'dkim-no-signature-from-bank' };

  const passing = ours.filter(({ r }) => r.status.result === 'pass');
  if (passing.length === 0) {
    // mailauth reports 'temperror' only when the key lookup failed for a reason that may go away
    // (timeout, SERVFAIL...). A missing or malformed key is a permanent verdict, never 'temperror'.
    if (ours.some(({ r }) => r.status.result === 'temperror')) {
      return { ok: false, reason: 'dkim-dns-temperror', retryable: true };
    }
    return { ok: false, reason: 'dkim-failed' };
  }

  let reason: RejectReason = 'dkim-not-aligned';
  for (const { r, domain } of passing) {
    if (!r.status.aligned) {
      reason = 'dkim-not-aligned';
    } else if (!signedHeaders(r.signingHeaders?.keys).includes('from')) {
      reason = 'dkim-from-not-signed';
    } else if (!signedHeaders(r.signingHeaders?.keys).includes('message-id')) {
      // Dedupe relies on Message-ID; if it is unsigned a replayed genuine mail could be re-labelled.
      reason = 'dkim-message-id-not-signed';
    } else if (r.canonBodyLengthLimited) {
      reason = 'dkim-body-length-limited';
    } else {
      return { ok: true, from, signingDomain: domain };
    }
  }
  return { ok: false, reason };
}

/** mailauth reports signed header names as a colon-separated string. */
function signedHeaders(keys: string | string[] | undefined): string[] {
  const list = Array.isArray(keys) ? keys : (keys ?? '').split(':');
  return list.map((k) => k.trim().toLowerCase());
}
