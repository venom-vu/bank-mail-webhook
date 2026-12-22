# Getting started

This guide takes you from nothing to a working, verified setup. Plan about 20 minutes.

## 0. What you need

- Docker with Compose (or Node 26.15.1 + pnpm 12).
- A bank account at a [supported bank](../README.md#supported-banks-and-status) with **balance-change e-mail alerts** switched on.
- A mailbox that receives those alerts and can be read over IMAP.
- A system that will receive the webhook (for the first test, a local script is enough).

## 1. Prepare the mailbox

The service logs in over IMAP, opens the mailbox **read-only** and downloads only mail from the bank's addresses.

**Gmail**

1. Turn on 2-step verification for the Google account.
2. Settings → *Forwarding and POP/IMAP* → enable IMAP.
3. Create an **app password** (Google Account → Security → App passwords). Use it as `IMAP_PASSWORD`. Never use your normal password.

**Another provider.** Use its IMAP host, port 993 and an app-specific password if it offers one. Set `imap.host` accordingly.

**Bank mail in a different mailbox?** Forward it to the mailbox you configure. A plain forward keeps the DKIM signature, so verification still works.

## 2. Configure

```sh
cp config.example.yml config.yml
cp .env.example .env
openssl rand -hex 32        # generate a webhook secret
```

Edit `.env`:

```
IMAP_PASSWORD=<your app password>
FLOWXIS_WEBHOOK_SECRET=<the generated secret>
```

Edit `config.yml` and change at least:

| Key | Set it to |
|---|---|
| `imap.user` | Your mailbox address |
| `banks` | The banks you use, e.g. `[sacombank]` |
| `webhooks[].name` | Any unique name |
| `webhooks[].url` | Your receiver's URL |
| `webhooks[].secret` | `${...}` of the variable you put in `.env` |
| `webhooks[].pattern` | Regex for your order codes, e.g. `FLX\d{6}` |

All keys are explained in [configuration.md](configuration.md). `config.yml` and `.env` are git-ignored; never commit them.

## 3. Try it with a local receiver

Before pointing at your real system, check the signature handling with the bundled receiver.

```sh
TEST_SECRET=<the same secret> node examples/dev-receiver.mjs
```

It listens on `http://127.0.0.1:8787` and prints every event and whether the signature is valid. If the service runs in Docker, `127.0.0.1` inside the container is not your machine: use a URL the container can reach (on Docker Desktop, `http://host.docker.internal:8787`; the receiver binds to `127.0.0.1` only, so for Docker you may need to run it on another interface or put it behind a tunnel).

## 4. Start the service

```sh
docker compose up -d
docker compose logs -f
```

Expected log lines: `imap connected`, `imap position initialised`, `started`. If it exits at once, see [troubleshooting](troubleshooting.md#the-service-does-not-start).

The first start records the newest mail as the starting point, so **only mail arriving afterwards** is processed. To also process the last N days of bank mail, set `imap.backfillDays` (max 30) *before* the first start. It only applies once.

## 5. Make a real test transfer

1. Transfer a small amount to the monitored account, with your order code in the description (e.g. `FLX123456`).
2. Wait for the bank's e-mail (can take from seconds to a few minutes).
3. Check what happened:

```sh
docker compose exec bmw node dist/cli.js txns
docker compose exec bmw node dist/cli.js deliveries
docker compose exec bmw node dist/cli.js mails --status rejected
```

What to look for:

- The transaction appears in `txns` → the mail was verified and parsed.
- `deliveries` shows `delivered` → your receiver answered `2xx`.
- `matched_code` equals your order code. **Check that the code survives the bank's processing**: banks can truncate or rewrite the payer's text.

## 6. Go live

- Use the real `https://` receiver URL and verify the signature and timestamp ([webhook.md](webhook.md#verify-the-signature)).
- Make the receiver idempotent on `txn_id`; delivery is at-least-once.
- Decide how to treat under/over-payments and late mail; a balance e-mail is not a settlement guarantee.
- Run **exactly one instance** and keep the data volume (it holds the mailbox position and the database). See [deployment](../deploy/README.md).
- Read the [hardening checklist](../SECURITY.md#hardening-checklist).
