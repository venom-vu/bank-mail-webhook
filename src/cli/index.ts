import { parseArgs } from 'node:util';
import { toVietnamIso } from '../core/events.js';
import type { DeliveryEntry, DeliveryStatus, MailStatus, Store, StoredTransaction } from '../store/types.js';

export interface CliIo {
  store: Store;
  out: (line: string) => void;
  err: (line: string) => void;
  now?: () => Date;
}

export const HELP = `Usage: bmw [--db <file> | --config <file>] <command> [options]

Commands:
  txns [-n N]                 List recent transactions
  txn <id>                    Show one transaction with its webhook deliveries
  mails [--status S] [-n N]   List mails seen without a transaction (S: unparsed|rejected|ignored|duplicate|processed)
  unparsed [-n N]             Same as: mails --status unparsed
  deliveries [--status S] [-n N]
                              List webhook deliveries (S: pending|delivered|dead)
  replay <delivery-id>...     Queue deliveries to be sent again (--dead: every dead delivery)
                              A delivered one needs --force and reaches the receiver a second time.

Options:
  --json   Machine-readable output
  --raw    Also show the unmodified bank description (may contain the sender's name)

Replay only queues the delivery; the running service sends it within seconds.
`;

const DELIVERY_STATUSES = ['pending', 'delivered', 'dead'] as const;
const MAIL_STATUSES = ['processed', 'duplicate', 'rejected', 'unparsed', 'ignored'] as const;

class UsageError extends Error {}

/** Text typed by whoever sent the transfer reaches the terminal: drop control characters (escape sequences). */
export function safe(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?');
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const money = (t: StoredTransaction) => `${t.direction === 'in' ? '+' : '-'}${t.amount.toLocaleString('en-US')} ${t.currency}`;

function table(rows: string[][], header: string[]): string[] {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => (r[i] ?? '').length)));
  return all.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd());
}

function positiveInt(v: string | undefined, name: string, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new UsageError(`${name} must be a whole number between 1 and 1000`);
  return n;
}

function oneOf<T extends string>(v: string | undefined, allowed: readonly T[], name: string): T | undefined {
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v)) throw new UsageError(`${name} must be one of: ${allowed.join(', ')}`);
  return v as T;
}

export async function runCli(args: string[], io: CliIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        raw: { type: 'boolean' },
        dead: { type: 'boolean' },
        force: { type: 'boolean' },
        status: { type: 'string' },
        limit: { type: 'string', short: 'n' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const [command, ...rest] = positionals;
    if (!command || values.help || command === 'help') {
      io.out(HELP.trimEnd());
      return command || values.help ? 0 : 2;
    }

    const limit = positiveInt(values.limit, '--limit', 20);
    const print = (json: unknown, lines: () => string[]) =>
      values.json ? io.out(JSON.stringify(json, null, 2)) : lines().forEach((l) => io.out(l));
    const tx = (t: StoredTransaction) => (values.raw ? t : { ...t, rawContent: undefined });

    switch (command) {
      case 'txns': {
        const list = await io.store.listTransactions({ limit });
        print(list.map(tx), () =>
          list.length === 0
            ? ['No transactions yet.']
            : table(
                list.map((t) => [String(t.id), toVietnamIso(t.occurredAt), t.direction.toUpperCase(), money(t), t.bank, cut(safe(values.raw ? t.rawContent : t.content), 60)]),
                ['ID', 'TIME (+07:00)', 'DIR', 'AMOUNT', 'BANK', values.raw ? 'RAW DESCRIPTION' : 'CONTENT'],
              ),
        );
        return 0;
      }

      case 'txn': {
        const id = Number(rest[0]);
        if (!Number.isInteger(id)) throw new UsageError('usage: bmw txn <id>');
        const t = await io.store.getTransaction(id);
        if (!t) {
          io.err(`Transaction ${id} not found`);
          return 1;
        }
        const deliveries = await io.store.listDeliveries({ transactionId: id, limit: 100 });
        print({ transaction: tx(t), deliveries }, () => [
          `Transaction #${t.id}`,
          `  txn_id:   ${safe(t.txnId)}`,
          `  bank:     ${t.bank}`,
          `  amount:   ${money(t)}`,
          `  time:     ${toVietnamIso(t.occurredAt)}`,
          `  account:  ****${t.accountSuffix ?? '?'}`,
          `  content:  ${safe(t.content)}`,
          ...(values.raw ? [`  raw:      ${safe(t.rawContent)}`] : []),
          `  mail:     ${safe(t.messageId)}`,
          '',
          ...(deliveries.length === 0 ? ['No webhook deliveries (direction not enabled or no pattern matched).'] : deliveryTable(deliveries)),
        ]);
        return 0;
      }

      case 'mails':
      case 'unparsed': {
        const status: MailStatus | undefined =
          command === 'unparsed' ? 'unparsed' : oneOf(values.status, MAIL_STATUSES, '--status');
        const list = await io.store.listMails({ ...(status ? { status } : {}), limit });
        print(list, () =>
          list.length === 0
            ? [`No ${status ?? ''} mails.`.replace('  ', ' ')]
            : table(
                list.map((m) => [m.receivedAt, m.status, safe(m.from), cut(safe(m.reason ?? ''), 40), safe(m.messageId)]),
                ['RECEIVED (UTC)', 'STATUS', 'FROM', 'REASON', 'MESSAGE-ID'],
              ),
        );
        return 0;
      }

      case 'deliveries': {
        const status = oneOf(values.status, DELIVERY_STATUSES, '--status');
        const list = await io.store.listDeliveries({ ...(status ? { status } : {}), limit });
        print(list, () => (list.length === 0 ? ['No deliveries.'] : deliveryTable(list)));
        return 0;
      }

      case 'replay': {
        let ids: number[];
        if (values.dead) {
          ids = (await io.store.listDeliveries({ status: 'dead', limit: 1000 })).map((d) => d.id);
          if (ids.length === 0) {
            io.out('No dead deliveries.');
            return 0;
          }
        } else {
          ids = rest.map(Number);
          if (ids.length === 0 || ids.some((n) => !Number.isInteger(n) || n < 1)) throw new UsageError('usage: bmw replay <delivery-id>... | --dead');
        }
        const now = (io.now ?? (() => new Date()))();
        let queued = 0;
        for (const id of ids) {
          const d = await io.store.getDelivery(id);
          if (!d) io.err(`Delivery ${id}: not found`);
          else if (d.status === 'pending') io.err(`Delivery ${id}: already pending`);
          else if (d.status === 'delivered' && !values.force) io.err(`Delivery ${id}: already delivered; add --force to send it to the receiver again`);
          else if (await io.store.replayDelivery(id, now)) {
            queued++;
            io.out(`Delivery ${id}: queued (${d.webhook})`);
          }
        }
        return queued > 0 ? 0 : 1;
      }

      default:
        throw new UsageError(`unknown command "${safe(command)}"`);
    }
  } catch (err) {
    if (err instanceof UsageError || (err instanceof TypeError && (err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS'))) {
      io.err(`${(err as Error).message}\nRun "bmw help" for usage.`);
      return 2;
    }
    throw err;
  }
}

function deliveryTable(list: DeliveryEntry[]): string[] {
  return table(
    list.map((d) => [String(d.id), `#${d.transactionId}`, d.webhook, d.status, String(d.attempts), d.status === 'pending' ? d.nextAttemptAt : (d.deliveredAt ?? ''), cut(safe(d.lastError ?? ''), 40)]),
    ['ID', 'TXN', 'WEBHOOK', 'STATUS', 'TRIES', 'NEXT/DELIVERED (UTC)', 'LAST ERROR'],
  );
}

export type { DeliveryStatus };
