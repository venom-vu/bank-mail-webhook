# bank-mail-webhook

**English** | [Tiếng Việt](README.vi.md)

Self-hosted, free service that reads your bank's **balance-change e-mails**, extracts the transaction and sends a **signed webhook** to your own system. It lets you automate "pay by bank transfer / QR" flows without a paid bank API, as a free and self-controlled alternative to services such as SePay or Casso.

> Not affiliated with any bank. A balance e-mail is a notification, not a settlement guarantee: your receiving system should still decide how to treat the amount (see [Security](SECURITY.md)).

- **Only** bank transfer notifications → webhook. It is not an "any e-mail → webhook" tool.
- The core knows nothing about what receives the webhook. Mail sources, bank parsers and sinks are separate plugins.
- You decide how a transfer maps to an order: the service only extracts a code from the transfer description with a regex you configure (e.g. `ORD\d{6}`).

## Contents

- [How it works](#how-it-works)
- [Supported banks and status](#supported-banks-and-status)
- [Quick start](#quick-start)
- [Documentation](#documentation)
- [Limitations](#limitations)
- [Contributing, security, license](#contributing-security-license)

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

More detail: [docs/architecture.md](docs/architecture.md).

## Supported banks and status

This is an MVP. What is and is not verified:

| | |
|---|---|
| Banks | **Sacombank** and **ACB** (balance alerts, incoming and outgoing). more banks can be added as separate parsers |
| Mail source | IMAP (IDLE + polling fallback, auto-reconnect), read-only |
| Storage | SQLite (built into Node 26). Postgres is planned as an option |
| Verified | Unit/integration tests; real Sacombank mails checked end to end against live DKIM DNS records; the Docker image built and run |
| Verified in production | The IMAP source has been run by the maintainer against a real mailbox on a production deployment. Other mail providers and banks may behave differently, so please report what you see |

## Quick start

You need: Docker with Compose, a mailbox that receives your bank's alert e-mails and can be read over IMAP, and an HTTPS endpoint that will receive the webhook.

```sh
# 1. Get the code
git clone https://github.com/venom-vu/bank-mail-webhook.git
cd bank-mail-webhook

# 2. Configure
cp config.example.yml config.yml     # edit imap.user, webhooks[].url, pattern
cp .env.example .env                 # set IMAP_PASSWORD and the webhook secret
openssl rand -hex 32                 # use the output as the webhook secret

# 3. Run
docker compose up -d
docker compose logs -f               # look for "imap connected" and "started"

# 4. Check
docker compose exec bmw node dist/cli.js txns
```

By default only mail that arrives **after** the first start is processed, so old transfers are not replayed into your system (set `imap.backfillDays` to change that).

For a step-by-step walkthrough (Gmail app password, testing with a local receiver, going live) read [docs/getting-started.md](docs/getting-started.md).

Without Docker: Node **26.15.1** and pnpm **12**, then `pnpm install && pnpm build && node dist/main.js config.yml`.

## Documentation

| Guide | What it covers |
|---|---|
| [Getting started](docs/getting-started.md) | Mailbox setup, first run, testing end to end, going live |
| [Configuration](docs/configuration.md) | Every `config.yml` key, order-code patterns, several receivers |
| [Webhook reference](docs/webhook.md) | Event payload, signature verification (Node.js, Python), retries, dead-letter |
| [CLI reference](docs/cli.md) | Inspect transactions and deliveries, replay |
| [Deployment](deploy/README.md) | Docker Compose, hosts without file mounts, upgrades, backups |
| [Troubleshooting](docs/troubleshooting.md) | Mail rejected, nothing arrives, webhook failing |
| [Monitoring](docs/monitoring.md) | `/healthz`, dead-delivery alerts, uptime checks |
| [Architecture](docs/architecture.md) | Components, data model, delivery guarantees |
| [Security](SECURITY.md) | Threat model, what is stored and logged, hardening checklist |
| [Contributing](CONTRIBUTING.md) | Development setup, adding a bank, pull requests |

## Limitations

- Parsers exist for Sacombank and ACB only. Adding a bank needs real sample mails ([CONTRIBUTING](CONTRIBUTING.md)).
- One instance reads one mailbox. If two banks notify different mailboxes, forward the mails to one mailbox (the DKIM signature survives a plain forward) or run one instance per mailbox.
- Sacombank and ACB mails carry no transaction id the service relies on, so deduplication uses `Message-ID`. If a bank re-sends the same notification as a new mail, you get a second event; deduplicate on your side if that matters.
- Times are read as UTC+7. Sacombank mails give the minute; ACB mails give the second (taken from the bank-appended suffix of the description).
- The payer's typed text reaches the event only as far as the bank passes it on. Verify with a real transfer that your order code survives. ACB prefixes interbank credits with `IBFT` (removed from `content`, kept in `raw_content`).
- IMAP only. Gmail API push and Microsoft Graph are future mail sources.
- Delivery is at-least-once: your receiver must be idempotent on `txn_id`.

## Contributing, security, license

- Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Changes are tracked in [CHANGELOG.md](CHANGELOG.md).
- Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
- [MIT](LICENSE)
