# bank-mail-webhook

Self-hosted, free service that reads your bank's **balance-change e-mails**, extracts the transaction and sends a **signed webhook** to your own system. It lets you automate "pay by bank transfer / QR" flows without a paid bank API, as a free and self-controlled alternative to services such as SePay or Casso.

> Not affiliated with any bank. A balance e-mail is a notification, not a settlement guarantee: your receiving system should still decide how to treat the amount (see [Security](SECURITY.md)).

- **Only** bank transfer notifications → webhook. It is not an "any e-mail → webhook" tool.
- The core knows nothing about what receives the webhook. Mail sources, bank parsers and sinks are separate plugins.
- You decide how a transfer maps to an order: the service only extracts a code from the transfer description with a regex you configure (e.g. `FLX\d{6}`).

## How it works

```
IMAP mailbox ──► sender check ──► bank parser ──► SQLite ──► signed webhook(s)
                 allowlist +      one per bank     dedupe     HMAC-SHA256, retry
                 DKIM (own DNS)                    outbox     dead-letter, replay
```

1. **Sender check.** A mail is accepted only if its single `From` address is on the bank's allowlist **and** it carries a valid DKIM signature from the bank's own domain that covers `From` and `Message-ID`. Everything else is skipped and the reason is recorded (never the mail body).
2. **Parse.** A per-bank parser extracts direction, amount, time and description.
3. **Store + dedupe.** The transaction and its webhook deliveries are written in one SQLite transaction. Re-reading the same mail never creates a second event.
4. **Deliver.** A worker POSTs the signed event with exponential backoff, then dead-letters it. You can replay from the CLI.

## Status

MVP. Honest summary of what is and is not verified:

| | |
|---|---|
| Banks | **Sacombank** and **ACB** (balance alerts, incoming and outgoing). Vietcombank is planned |
| Mail source | IMAP (IDLE + polling fallback, auto-reconnect), read-only |
| Storage | SQLite (built into Node 26). Postgres is planned as an option |
| Verified | Unit/integration tests; real Sacombank mails checked end to end against live DKIM DNS records; the Docker image built and run |
| Not yet verified | The IMAP adapter against a live server (its sync logic is tested against an in-memory fake). Please report what you see |

## Quick start (Docker)

1. **Mailbox.** Bank mails must arrive in a mailbox you can read over IMAP. For Gmail: turn on 2-step verification, enable IMAP, create an **app password**. The service opens the mailbox read-only and downloads only mail from the bank's addresses.
2. **Configure.**
   ```sh
   cp config.example.yml config.yml     # edit imap.user, webhooks[].url, pattern
   cp .env.example .env                 # set IMAP_PASSWORD and your webhook secret
   openssl rand -hex 32                 # a good webhook secret
   ```
3. **Run.**
   ```sh
   docker compose up -d
   docker compose logs -f
   ```
   By default only mail that arrives **after** the first start is processed, so old transfers are not replayed into your system (set `imap.backfillDays` to change that).
4. **Look around.**
   ```sh
   docker compose exec bmw node dist/cli.js txns
   ```

The container runs as an unprivileged user with a read-only root filesystem; data lives in the `bmw-data` volume.

Without Docker: Node **26.15.1** and pnpm **12**, then `pnpm install && pnpm build && node dist/main.js config.yml`.

## Deploy on Coolify (or any host without file mounts)

Platforms like Coolify build from your git repository, which must **not** contain `config.yml` or `.env` (both are git-ignored). So the configuration is passed as an environment variable instead.

1. Push this repository to a **private** git repo.
2. In Coolify create a resource from that repo with the **Docker Compose** build pack and set *Docker Compose Location* to `/docker-compose.coolify.yml`.
3. Prepare your config (see `config.example.yml`) with the secrets written literally, then encode it:
   ```sh
   base64 -i config.yml | tr -d '\n'      # macOS / Linux
   ```
4. Add the result as the environment variable `BMW_CONFIG_B64` (runtime, mark it as secret). Base64 avoids problems with newlines, `$` and quotes in a panel's text field. Alternatively set `BMW_CONFIG_YAML` to the plain text and change the variable name in the compose file.
5. Deploy. The data volume `bmw-data` is created for you; keep it, it holds the mailbox position and the database.

Notes:

- The webhook URL must be reachable from the container: use the receiver's public `https://` address (or its internal service address if it is on the same Docker network). `host.docker.internal` only exists on Docker Desktop.
- **Run exactly one instance.** Two instances would read the same mailbox and share one SQLite file. If your platform starts the new container before stopping the old one (rolling update), turn that off for this app.
- Inline config takes precedence over `BMW_CONFIG` (a file path); the CLI reads the same variable: `node dist/cli.js txns` from the container's terminal.
- Changing `BMW_CONFIG_B64` needs a redeploy/restart, the config is read once at start.
- This has been tested with Docker Compose from a clean checkout; it has not been run on a Coolify instance yet.

## Configuration

See [`config.example.yml`](config.example.yml). `${NAME}` is substituted from the environment and a missing variable is a startup error.

| Key | Default | Meaning |
|---|---|---|
| `imap.host`, `user`, `password` | – | IMAP login (use an app password) |
| `imap.port` / `secure` / `mailbox` | `993` / `true` / `INBOX` | |
| `imap.pollIntervalSeconds` | `60` | Fallback poll (min 10) |
| `imap.backfillDays` | `0` | On first start also process bank mail from the last N days (max 30) |
| `imap.maxMessageBytes` | `2000000` | Larger mails are skipped |
| `banks` | – | Enabled parsers: `sacombank`, `acb` |
| `emitDirections` | `[in]` | `in`, `out` or both. Other directions are still stored, just not sent |
| `webhooks[].name` | – | Unique name |
| `webhooks[].url` / `secret` | – | Receiver URL; HMAC secret (≥ 16 chars) |
| `webhooks[].pattern` | none | Order-code regex for this receiver (case-insensitive). Without it the receiver gets every transaction |
| `webhooks[].deliverUnmatched` | `false` | Also deliver when the pattern does not match (`matched_code: null`) |
| `webhooks[].includeRaw` | `false` | Add `raw_content` to the event |
| `webhooks[].maxAttempts` / `baseDelaySeconds` / `timeoutSeconds` | `8` / `30` / `10` | Retry and timeout |
| `database.path` | `./data/bmw.sqlite` | SQLite file |

### Order codes and several receivers

Each webhook has its own `pattern`, so one mailbox can feed several systems that use different code formats. A transfer goes to every receiver whose pattern matches it (plus receivers without a pattern). The regex runs on the bank's **unmodified** description, case-insensitively; if the pattern has a capture group, group 1 is used.

| Pattern | Description | `matched_code` |
|---|---|---|
| `FLX\d{6}` | `nap flx123456 cam on` | `FLX123456` |
| `FLX[ -]?(\d{6})` | `flx 123456` | `123456` |

`matched_code` is always upper-cased.

## The webhook

`POST` with `Content-Type: application/json`:

```json
{
  "type": "bank.transaction",
  "txn_id": "010e01a2…@ap-southeast-1.amazonses.com",
  "bank": "sacombank",
  "direction": "in",
  "amount": 3000,
  "currency": "VND",
  "content": "FLX123456",
  "matched_code": "FLX123456",
  "account_suffix": "2004",
  "occurred_at": "2026-12-20T12:38:00+07:00",
  "received_at": "2026-12-20T05:00:00.000Z",
  "source_ref": "<010e01a2…@ap-southeast-1.amazonses.com>"
}
```

| Field | Notes |
|---|---|
| `txn_id` | The bank's transaction id when the mail has one; otherwise the mail's `Message-ID` (Sacombank mails have none). **Use it to deduplicate**: delivery is at-least-once |
| `amount` | Integer in the currency's base unit (VND has no minor unit) |
| `content` | The customer's part of the description, with codes the bank appends removed |
| `matched_code` | Result of this receiver's `pattern`, or `null` |
| `account_suffix` | Last 4 digits only |
| `occurred_at` | Time printed in the mail, taken as UTC+7 |
| `raw_content` | Only with `includeRaw`: the unmodified description (may contain the sender's name) |

Headers: `X-BMW-Signature: t=<unix>,v1=<hex>`, `X-BMW-Event: bank.transaction`.

### Verify the signature

The signature is `HMAC-SHA256(secret, "<t>." + <raw request body>)`. Verify against the **raw bytes** you received, compare in constant time and reject timestamps older than a few minutes (replay protection). Every retry is signed afresh.

Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!m) return false;
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${m[1]}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[2], 'hex'));
}
```

Python:

```python
import hashlib
import hmac
import time


def verify(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t, v1 = int(parts["t"]), parts["v1"]
    except (KeyError, ValueError):
        return False
    if abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)
```

### Retries, dead-letter, replay

- Respond `2xx` to acknowledge.
- `408`, `425`, `429`, `5xx`, timeouts and network errors are retried after `baseDelaySeconds × 2^(n-1)` (±20 %, capped at 6 h): with defaults 30 s, 1 m, 2 m, 4 m, 8 m, 16 m, 32 m, then the delivery is **dead**.
- Any other `4xx` and any redirect (`3xx`, never followed) go dead immediately.
- A crash between a successful POST and the database update causes a re-send, so receivers must be idempotent on `txn_id`.

## CLI

`docker compose exec bmw node dist/cli.js <command>` (or `pnpm bmw`; add `--config file` / `--db file` outside Docker).

| Command | |
|---|---|
| `txns [-n 20]` | Recent transactions |
| `txn <id>` | One transaction with its webhook deliveries |
| `unparsed` | Mails from the bank that could not be read, with the reason |
| `mails --status rejected\|ignored\|duplicate\|processed` | Other mail outcomes |
| `deliveries [--status pending\|delivered\|dead]` | Webhook state, attempts, last error |
| `replay <id>… \| --dead` | Queue deliveries again (`--force` to resend an already delivered one) |

Add `--json` for machine output and `--raw` to include the unmodified description. Replay only queues; the running service sends within seconds.

## Security

Read [SECURITY.md](SECURITY.md). In short: e-mail is forgeable, so mail is accepted only with an allowlisted sender and the bank's own valid DKIM signature; mail bodies and credentials are never logged or stored; webhooks are HMAC-signed with replay protection.

## Limitations

- Parsers exist for Sacombank and ACB only. Adding a bank needs real sample mails ([CONTRIBUTING](CONTRIBUTING.md)).
- One instance reads one mailbox. If two banks notify different mailboxes, forward the mails to one mailbox (the DKIM signature survives a plain forward) or run one instance per mailbox.
- Sacombank and ACB mails carry no transaction id the service relies on, so deduplication uses `Message-ID`. If a bank re-sends the same notification as a new mail, you get a second event; deduplicate on your side if that matters.
- Times are read as UTC+7. Sacombank mails give the minute; ACB mails give the second (taken from the bank-appended suffix of the description).
- The payer's typed text reaches the event only as far as the bank passes it on. Verify with a real transfer that your order code survives. ACB prefixes interbank credits with `IBFT` (removed from `content`, kept in `raw_content`).
- IMAP only. Gmail API push and Microsoft Graph are future mail sources.
- Single instance per mailbox.

## Development

```sh
nvm use                # Node 26.15.1 (.nvmrc)
pnpm install
pnpm typecheck && pnpm test
pnpm build
```

## License

[MIT](LICENSE)
