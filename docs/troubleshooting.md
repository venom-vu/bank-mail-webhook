# Troubleshooting

Start with the logs (`docker compose logs -f`) and the CLI ([cli.md](cli.md)). Logs contain ids and reason codes only, never mail content.

## The service does not start

| Symptom | Cause |
|---|---|
| `fatal: ...` naming an environment variable | `${NAME}` in `config.yml` has no value in `.env`/environment |
| `fatal:` about config validation | A key is missing or invalid (e.g. secret shorter than 16 characters, unknown bank) |
| Exits right after start with an IMAP authentication error | Wrong user or password. Use an **app password**; check IMAP is enabled |
| Database errors | The data volume is not writable, or two instances share one SQLite file |

## Nothing arrives

1. Is the bank's mail in the monitored mailbox and folder (`imap.mailbox`)? The service only downloads mail from the bank's sender address.
2. Did the mail arrive **before** the first start? Only later mail is processed unless `imap.backfillDays` was set before the first start.
3. Check `mails --status rejected`, `mails --status ignored` and `unparsed`.
4. Is the bank enabled in `banks`?

## A mail was rejected

`mails --status rejected` shows the reason:

| Reason | Meaning |
|---|---|
| `sender-not-allowed` | `From` is not on the bank's allowlist |
| `from-missing-or-multiple` | The mail has no single `From` address |
| `dkim-no-signature-from-bank` | No DKIM signature from the bank's own domain (a forged mail, or a forward/gateway that stripped it) |
| `dkim-failed` | The signature does not verify (altered mail) or the bank's DKIM key does not exist in DNS |
| `dkim-dns-unavailable` | The DKIM key could not be fetched because DNS kept failing for the whole retry window (6 hours from the mail's arrival) |
| `dkim-not-aligned` | The signing domain does not match the `From` domain |
| `dkim-from-not-signed` / `dkim-message-id-not-signed` | The signature does not cover `From` / `Message-ID` |
| `dkim-body-length-limited` | The signature uses an `l=` body-length limit, which is not accepted |
| `no-message-id` | The mail has no `Message-ID` |

**Temporary DNS problems do not lose mail.** If the bank's DKIM key cannot be fetched because of a transient failure (timeout, SERVFAIL, connection refused), the mail is *deferred*: nothing is recorded, the mailbox position stays before it, and it is tried again on every poll (`imap.pollIntervalSeconds`). You will see `mail deferred` in the log. Later mail waits behind it so order is kept. If DNS is still failing 6 hours after the mail arrived, it is rejected as `dkim-dns-unavailable` so it cannot block the mailbox forever.

If genuine bank mail ends up `rejected` for a DNS reason, fix the host's resolver first. A rejected mail is not read again; reconcile that transfer manually or ask the bank to re-send the notification.

## A mail is "unparsed"

`unparsed` lists mails from the bank that looked like transaction notices but could not be read (the bank may have changed its template). Open an issue with a **redacted** sample; see [CONTRIBUTING](../CONTRIBUTING.md#redacting-fixtures). Never post a real mail.

## The transaction exists but no webhook was sent

- `emitDirections` may exclude the direction (default is incoming only).
- The webhook has a `pattern` that the description did not match and `deliverUnmatched` is `false`. Compare with `txn <id> --raw`.
- The bank may have changed or truncated the text the payer typed.

## Webhook deliveries fail

`deliveries --status dead` and `deliveries --status pending` show the last error.

| Last error | What to do |
|---|---|
| `http 401` / `http 403` | The receiver rejects the signature: wrong secret, or it verifies parsed JSON instead of the raw body |
| `http 4xx` (other) | Dead immediately: fix the receiver, then `replay --dead` |
| `http 3xx` | Redirects are never followed. Use the final URL |
| `timeout` / `network error` | Receiver slow or unreachable from the container. Inside Docker, `localhost` is the container itself |
| `http 5xx` | Retried automatically with backoff |

Signature rejected with a valid secret? Check that the receiver's clock is correct; timestamps more than about 5 minutes off are rejected.

## Duplicate events

Delivery is at-least-once, and a bank that re-sends a notification as a new mail yields a second event. Deduplicate on `txn_id` in the receiver.
