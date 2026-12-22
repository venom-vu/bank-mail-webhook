# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/) (until 1.0, minor versions may contain breaking changes).

## [Unreleased]

### Added
- Community files: code of conduct, issue and pull request templates, Dependabot.
- GitHub Actions CI: typecheck, tests, build and a Docker build check.
- Documentation split into `docs/` (getting started, configuration, webhook, CLI, troubleshooting, architecture) and `deploy/`.

### Changed
- A transient DNS failure while fetching the bank's DKIM key no longer rejects the mail. It is retried on every poll and the IMAP position is held; after 6 hours it is rejected as `dkim-dns-unavailable`. A missing key or bad signature is still rejected immediately.

### Removed
- `docker-compose.coolify.yml` (host-specific; see `deploy/README.md` for the environment-variable config).

## [0.1.0]

First MVP: IMAP source, Sacombank and ACB parsers, DKIM sender verification, SQLite store, signed webhook delivery with retries, dead-letter and replay, CLI.
