# Security

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting on this repository (Security tab → *Report a vulnerability*). Include what you found, how to reproduce it and the impact. Until 1.0 only the latest `main` is supported.

## Threat model

This service turns **e-mail** into events that can move money in your system, so the main risk is a forged or replayed e-mail.

| Threat | Mitigation |
|---|---|
| Forged `From` | The sender must be on the bank's allowlist **and** the mail must carry a valid DKIM signature from the bank's own domain (`d=`), aligned with `From`, covering `From` and `Message-ID`, with no `l=` body-length limit. Signatures from the sending platform (e.g. `amazonses.com`) never count. SPF is deliberately not used: it validates the platform's envelope domain, not the bank |
| Body altered after signing | DKIM body hash fails → rejected |
| Genuine mail replayed | Deduplicated by `Message-ID` (which must be signed, so it cannot be re-labelled) or the bank's transaction id |
| Webhook forged or replayed to your receiver | HMAC-SHA256 over `timestamp.body`, fresh timestamp per attempt; receivers verify in constant time and reject old timestamps |
| Webhook sent to the wrong host | Redirects are never followed |
| Text typed by the payer (the description) | Treated as untrusted data: control characters are stripped when printed by the CLI; never executed or interpolated into queries. Your receiver should treat it the same way |
| Secrets leaking | Credentials come from the environment, are never logged, and error output carries messages only |

## What is stored and logged

- **Stored:** parsed transactions (amount, time, description, last 4 account digits, `Message-ID`), webhook delivery state, and for rejected/unparsed mails only metadata (`Message-ID`, sender, reason). **Mail bodies are never stored.** The unmodified description can include the payer's name, so protect the database volume.
- **Logged:** ids and reason codes only. No mail content, transaction content or credentials.

## Not covered

- A compromised mailbox account or app password (mail already inside the mailbox is trusted only after DKIM verification, but an attacker with mailbox access can still delete mail).
- A compromised bank sender or a bank that mis-signs mail.
- DNS availability: a transient DNS failure delays a mail (retried for up to 6 hours, then rejected as `dkim-dns-unavailable`); it never makes an unverified mail pass.
- DNS tampering: DKIM keys are fetched through the host's resolver without DNSSEC validation. Use a trusted, validating resolver.
- Your receiving system's logic. A balance e-mail can arrive late, out of order or not at all; reconcile amounts and decide how to handle under/over-payments.

## Hardening checklist

- Use an IMAP **app password**, not the account password; keep `.env` out of version control.
- Use `https://` receiver URLs, verify the signature **and** timestamp, and make handling idempotent on `txn_id`.
- Give every receiver its own secret (`openssl rand -hex 32`) and rotate it if leaked.
- Keep `includeRaw: false` unless you need the payer's text.
- Run the provided image (unprivileged user, read-only root filesystem, no capabilities) and keep the data volume private.
