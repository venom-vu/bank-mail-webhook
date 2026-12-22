import { beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/core/config.js';
import { createPipeline } from '../../src/core/pipeline.js';
import { processDue } from '../../src/delivery/worker.js';
import { acbParser } from '../../src/parsers/acb/index.js';
import { sacombankParser } from '../../src/parsers/sacombank/index.js';
import { createWebhookSink } from '../../src/sinks/webhook/index.js';
import { verifySignature } from '../../src/sinks/webhook/signature.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import { buildMail, dnsCalls, fixture, RECEIVED_AT, resolver } from '../helpers/mail.js';

const SECRET = '0123456789abcdef';
const config = (extra: object = {}) =>
  parseConfig({
    imap: { host: 'h', user: 'u', password: 'p' },
    banks: ['sacombank'],
    webhooks: [
      { name: 'flowxis', url: 'https://example.com/flx', secret: SECRET, pattern: 'FLX\\d{6}' },
      { name: 'audit', url: 'https://example.com/audit', secret: SECRET },
    ],
    ...extra,
  });

let store: SqliteStore;
const logs: Array<[string, Record<string, unknown>]> = [];
const make = (cfg = config()) =>
  createPipeline({
    store,
    config: cfg,
    parsers: [sacombankParser],
    verify: { resolver },
    now: () => RECEIVED_AT,
    log: (m, f) => logs.push([m, f]),
  });

beforeEach(() => {
  store = new SqliteStore(':memory:');
  logs.length = 0;
  dnsCalls.length = 0;
});

describe('createPipeline', () => {
  it('stores a verified transaction and plans deliveries per webhook', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code') }));
    expect(r).toEqual({ outcome: 'processed', detail: 'created' });

    const [t] = await store.listTransactions();
    expect(t).toMatchObject({ bank: 'sacombank', direction: 'in', amount: 3000, content: 'FLX123456', accountSuffix: '2004' });
    const due = await store.claimDue(RECEIVED_AT, 10);
    expect(due.map((d) => [d.webhook, d.matchedCode])).toEqual([['flowxis', 'FLX123456'], ['audit', null]]);
  });

  it('is idempotent: the same mail again changes nothing and does no DNS work', async () => {
    const pipeline = make();
    const mail = await buildMail({ html: fixture('in-order-code') });
    await pipeline(mail);
    dnsCalls.length = 0;
    expect(await pipeline(mail)).toEqual({ outcome: 'processed', detail: 'already handled' });
    expect(await store.listTransactions()).toHaveLength(1);
    expect(await store.listDeliveries()).toHaveLength(2);
    expect(dnsCalls).toEqual([]);
  });

  it('rejects a forged unsigned mail and keeps only metadata', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code'), signWith: null }));
    expect(r).toEqual({ outcome: 'rejected', detail: 'dkim-no-signature-from-bank' });
    expect(await store.listTransactions()).toHaveLength(0);
    expect(await store.listMails({ status: 'rejected' })).toMatchObject([{ messageId: '<m1@ses>', reason: 'dkim-no-signature-from-bank' }]);
  });

  it('rejects a forged mail signed with the attacker key', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code'), signWith: 'evil' }));
    expect(r).toEqual({ outcome: 'rejected', detail: 'dkim-failed' });
  });

  describe('transient DNS failure', () => {
    const down = async () => {
      throw Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' });
    };
    const withResolver = (r: (n: string, rr: string) => Promise<unknown>, nowAt = RECEIVED_AT, extra: object = {}) =>
      createPipeline({
        store,
        config: config(),
        parsers: [sacombankParser],
        verify: { resolver: r },
        now: () => nowAt,
        log: (m, f) => logs.push([m, f]),
        ...extra,
      });

    it('defers the mail without recording it, then processes it once DNS recovers', async () => {
      const mail = await buildMail({ html: fixture('in-order-code') });
      expect(await withResolver(down)(mail)).toEqual({ outcome: 'retry', detail: 'dkim-dns-temperror' });
      expect(await store.listMails()).toEqual([]);
      expect(await store.isMailHandled('<m1@ses>')).toBe(false);
      expect(await store.listTransactions()).toHaveLength(0);

      expect(await make()(mail)).toEqual({ outcome: 'processed', detail: 'created' });
      expect(await store.listTransactions()).toHaveLength(1);
    });

    it('gives up after the retry window so one unresolvable mail cannot block the mailbox', async () => {
      const mail = await buildMail({ html: fixture('in-order-code') });
      const late = new Date(RECEIVED_AT.getTime() + 7 * 60 * 60 * 1000);
      expect(await withResolver(down, late)(mail)).toEqual({ outcome: 'rejected', detail: 'dkim-dns-unavailable' });
      expect(await store.listMails({ status: 'rejected' })).toMatchObject([{ messageId: '<m1@ses>', reason: 'dkim-dns-unavailable' }]);
    });

    it('honours a custom retry window', async () => {
      const mail = await buildMail({ html: fixture('in-order-code') });
      const later = new Date(RECEIVED_AT.getTime() + 60_000);
      expect((await withResolver(down, later, { dnsRetryWindowMs: 30_000 })(mail)).outcome).toBe('rejected');
    });

    it('never defers a forged mail, even while DNS is down', async () => {
      const mail = await buildMail({ html: fixture('in-order-code'), signWith: null });
      expect(await withResolver(down)(mail)).toEqual({ outcome: 'rejected', detail: 'dkim-no-signature-from-bank' });
    });
  });

  it('rejects an unknown sender before any DNS lookup', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code'), from: 'attacker@gmail.com' }));
    expect(r).toEqual({ outcome: 'rejected', detail: 'sender-not-allowed' });
    expect(dnsCalls).toEqual([]);
  });

  it('rejects a mail whose Message-ID is not covered by the signature', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code'), headerList: 'from:subject:date' }));
    expect(r).toEqual({ outcome: 'rejected', detail: 'dkim-message-id-not-signed' });
  });

  it('rejects a mail without Message-ID (cannot be deduplicated)', async () => {
    const r = await make()(await buildMail({ html: fixture('in-order-code'), messageId: null }));
    expect(r).toEqual({ outcome: 'rejected', detail: 'no-message-id' });
  });

  it('ignores other mails from the bank and does not reprocess them', async () => {
    const pipeline = make();
    const promo = await buildMail({ html: '<p>Khuyen mai</p>', subject: 'Uu dai thang 12', messageId: '<promo@ses>' });
    expect(await pipeline(promo)).toEqual({ outcome: 'processed', detail: 'not a transaction notice' });
    expect(await store.listMails({ status: 'ignored' })).toHaveLength(1);
    expect(await store.listMails({ status: 'unparsed' })).toHaveLength(0);
    expect(await pipeline(promo)).toEqual({ outcome: 'processed', detail: 'already handled' });
  });

  it('marks an authentic mail the parser cannot read as unparsed, and allows a retry later', async () => {
    const pipeline = make();
    const broken = fixture('in-order-code').replace('+ 3,000 VND', 'three thousand');
    const r = await pipeline(await buildMail({ html: broken }));
    expect(r.outcome).toBe('unparsed');
    expect(await store.listMails({ status: 'unparsed' })).toMatchObject([{ messageId: '<m1@ses>' }]);
    expect(await store.isMailHandled('<m1@ses>')).toBe(false);

    expect(await pipeline(await buildMail({ html: fixture('in-order-code') }))).toEqual({ outcome: 'processed', detail: 'created' });
    expect(await store.listMails({ status: 'unparsed' })).toHaveLength(0);
  });

  it('stores outgoing transfers but creates no deliveries unless "out" is enabled', async () => {
    await make()(await buildMail({ html: fixture('out-ibft') }));
    expect(await store.listTransactions()).toMatchObject([{ direction: 'out' }]);
    expect(await store.listDeliveries()).toHaveLength(0);

    const s2 = new SqliteStore(':memory:');
    const both = createPipeline({ store: s2, config: config({ emitDirections: ['in', 'out'] }), parsers: [sacombankParser], verify: { resolver }, now: () => RECEIVED_AT });
    await both(await buildMail({ html: fixture('out-ibft') }));
    expect(await s2.listDeliveries()).toHaveLength(1);
  });

  it('fails fast when a configured bank has no parser', () => {
    expect(() => createPipeline({ store, config: config({ banks: ['vietcombank'] }), parsers: [sacombankParser] })).toThrow(/vietcombank/);
  });

  it('never logs transaction content', async () => {
    await make()(await buildMail({ html: fixture('in-order-code') }));
    const text = JSON.stringify(logs);
    expect(text).not.toContain('FLX123456');
    expect(text).not.toContain('NGUYEN');
  });
});

describe('multiple banks', () => {
  const both = () =>
    createPipeline({ store, config: config({ banks: ['sacombank', 'acb'] }), parsers: [sacombankParser, acbParser], verify: { resolver }, now: () => RECEIVED_AT });
  const acbMail = (o: object = {}) =>
    buildMail({ html: fixture('in-default', 'acb'), subject: 'ACB-Dich vu bao so du tu dong', from: 'mailalert@acb.com.vn', dkim: { domain: 'acb.com.vn', selector: 's1' }, ...o });

  it('processes an ACB mail signed by acb.com.vn', async () => {
    expect(await both()(await acbMail())).toEqual({ outcome: 'processed', detail: 'created' });
    expect(await store.listTransactions()).toMatchObject([{ bank: 'acb', direction: 'in', amount: 3000, content: 'NGUYEN VAN A CHUYEN TIEN', accountSuffix: '1234' }]);
  });

  it('rejects mail claiming to be ACB but signed by another bank\'s domain', async () => {
    const forged = await acbMail({ dkim: { domain: 'sacombank.com.vn', selector: 'emailer' } });
    expect(await both()(forged)).toEqual({ outcome: 'rejected', detail: 'dkim-no-signature-from-bank' });
    expect(await store.listTransactions()).toHaveLength(0);
  });

  it('rejects an unsigned ACB mail', async () => {
    expect(await both()(await acbMail({ signWith: null }))).toEqual({ outcome: 'rejected', detail: 'dkim-no-signature-from-bank' });
  });

  it('still handles Sacombank mail alongside', async () => {
    const pipeline = both();
    await pipeline(await acbMail());
    await pipeline(await buildMail({ html: fixture('in-order-code'), messageId: '<s1@ses>' }));
    expect((await store.listTransactions()).map((t) => t.bank).sort()).toEqual(['acb', 'sacombank']);
  });
});

describe('end to end: signed mail -> webhook', () => {
  it('delivers a verifiable signed event to the receiver', async () => {
    const cfg = config();
    await make(cfg)(await buildMail({ html: fixture('in-order-code') }));

    const received: Array<{ url: string; body: string; sig: string }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      received.push({ url, body: init.body as string, sig: (init.headers as Record<string, string>)['X-BMW-Signature']! });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const sinks = new Map(cfg.webhooks.map((w) => [w.name, createWebhookSink(w, { fetch: fakeFetch, now: () => RECEIVED_AT })]));

    const summary = await processDue({ store, sinks, webhooks: cfg.webhooks, now: () => RECEIVED_AT });
    expect(summary).toEqual({ delivered: 2, retried: 0, dead: 0 });

    const flx = received.find((r) => r.url.endsWith('/flx'))!;
    expect(verifySignature({ secret: SECRET, header: flx.sig, body: flx.body, now: RECEIVED_AT })).toEqual({ ok: true });
    expect(JSON.parse(flx.body)).toEqual({
      type: 'bank.transaction',
      txn_id: 'm1@ses',
      bank: 'sacombank',
      direction: 'in',
      amount: 3000,
      currency: 'VND',
      content: 'FLX123456',
      matched_code: 'FLX123456',
      account_suffix: '2004',
      occurred_at: '2026-12-20T12:38:00+07:00',
      received_at: '2026-12-20T05:00:00.000Z',
      source_ref: '<m1@ses>',
    });
    expect(JSON.parse(received.find((r) => r.url.endsWith('/audit'))!.body).matched_code).toBeNull();
  });
});
