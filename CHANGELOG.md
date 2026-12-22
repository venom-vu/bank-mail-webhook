# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/) (until 1.0, minor versions may contain breaking changes).

## [Unreleased]

## [0.1.0] - 2026-12-22

First public release.

### Features
- IMAP mail source (IDLE with polling fallback, automatic reconnect, read-only mailbox).
- Bank parsers for Sacombank and ACB (balance alerts, incoming and outgoing), written as plugins.
- Sender verification: allowlisted `From` plus a valid DKIM signature from the bank's own domain covering `From` and `Message-ID`.
- SQLite store with deduplication; a transaction and its deliveries are written atomically.
- Signed webhooks (HMAC-SHA256 with timestamp) with exponential backoff, dead-letter and replay.
- Per-receiver order-code patterns, so one mailbox can feed several systems.
- CLI to inspect transactions, mails and deliveries, and to replay deliveries.
- A transient DNS failure while fetching the bank's DKIM key no longer rejects the mail: it is retried on every poll and the IMAP position is held. After 6 hours it is rejected as `dkim-dns-unavailable`. A missing key or bad signature is still rejected immediately.
- Optional `GET /healthz` (`health` config): 200/503 with IMAP connection and sync age, pending/dead delivery counts and a stuck-worker check. Counts and ages only.
- Optional dead-delivery alerts (`alerts` config): a signed `bank.delivery_dead` POST with ids and a reason code, never transaction content.

### Project
- Documentation in `docs/` (getting started, configuration, webhook, CLI, monitoring, troubleshooting, architecture) and `deploy/`.
- GitHub Actions CI (typecheck, tests, build, Docker build), Dependabot, issue and pull request templates, code of conduct.
- Docker image: unprivileged user, read-only root filesystem, no capabilities, health check.

### Known limitations
- Deduplication of Sacombank and ACB mails relies on `Message-ID`; a bank that re-sends a notice as a new mail produces a second event, so receivers must be idempotent on `txn_id`.
- One instance per mailbox. See the README for the full list.
