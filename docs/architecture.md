# Architecture

## Components

| Layer | Path | Role |
|---|---|---|
| Entry | `src/main.ts` | Wires the parts together and handles shutdown (SIGINT/SIGTERM) |
| Mail source | `src/sources/imap/` | IMAP IDLE with a polling fallback and automatic reconnect. Keeps its position (`uidValidity` + last UID) in the database and advances it only after the mail was handled |
| Sender check | `src/auth/sender-verify.ts` | Allowlist of `From` plus DKIM verification (see below) |
| Pipeline | `src/core/pipeline.ts` | Parse MIME → dedupe → sender check → bank parser → store |
| Parsers | `src/parsers/<bank>/` | Read the bank's HTML table by field label |
| Routing | `src/core/routing.ts`, `matcher.ts` | Decide which webhooks get a transaction, extract the order code |
| Store | `src/store/` | SQLite (`node:sqlite`, WAL), versioned migrations |
| Delivery | `src/delivery/worker.ts` | Polls due deliveries, retries with backoff, dead-letters |
| Sink | `src/sinks/webhook/` | Signed HTTP POST |
| CLI | `src/cli/` | Inspect and replay |

The contracts for pluggable parts (`MailSource`, `Parser`, `Sink`) are in `src/plugins/types.ts`.

## Sender verification

A mail is accepted only when all of these hold:

1. Exactly one `From` address, and it is on the bank parser's allowlist.
2. A DKIM signature whose `d=` domain is one of the bank's own domains verifies.
3. That signature is aligned with the `From` domain, signs `From` and `Message-ID`, and has no `l=` body-length limit.

Signatures from other domains (for example the sending platform's) never count. SPF is deliberately not used. The allowlist check runs first so forged mail costs no DNS lookups.

## Data model

SQLite tables (`src/store/sqlite.ts`):

- `transactions`: parsed transactions, unique on `dedupe_key` (the bank's transaction id if present, else `Message-ID`).
- `deliveries`: one row per (transaction, webhook), with status `pending | delivered | dead`, attempts and next attempt time. This is the outbox.
- `mail_log`: outcome per `Message-ID` (`processed`, `duplicate`, `rejected`, `unparsed`, `ignored`). Metadata only, never the body.
- `state`: small key/value (the IMAP position).

A transaction and its planned deliveries are inserted in a single SQLite transaction, so a mail either produces the full set of rows or none.

## Delivery guarantees

- **At-least-once.** A crash between a successful POST and the database update re-sends later. Receivers dedupe on `txn_id`.
- **Ordering is not guaranteed** between transactions, and balance e-mails themselves can arrive late or out of order.
- **Single instance.** The IMAP position and the SQLite file are owned by one process. Delivery claiming is not designed for several workers.
- The IMAP position advances after the pipeline handled a mail. A mail rejected by the sender check is recorded and not retried automatically.
- **Transient DNS failures are retried, not rejected.** When fetching the bank's DKIM key fails for a reason that may pass (timeout, SERVFAIL), the pipeline returns outcome `retry`: nothing is stored, the IMAP source keeps its position and offers the mail again on the next poll. After 6 hours (`dnsRetryWindowMs`, measured from the mail's arrival) it is rejected as `dkim-dns-unavailable`. A missing key (`ENOTFOUND`), a bad signature, or an unsigned/forged mail is still rejected immediately, so an attacker cannot use the retry path.
