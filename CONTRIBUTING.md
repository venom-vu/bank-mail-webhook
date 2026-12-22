# Contributing

Thanks for helping. This project moves money-adjacent data, so changes are reviewed with security and testability in mind. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Want a bank that is not supported? Open a "Support a new bank" issue first; do not attach real mails.

## Setup

```sh
nvm use            # Node 26.15.1, see .nvmrc
pnpm install       # pnpm 12
pnpm typecheck
pnpm test
```

Layout: `src/plugins/types.ts` is the contract (`MailSource`, `Parser`, `Sink`); `src/core` holds config, pipeline, routing and events; `src/auth` the sender check; `src/parsers/<bank>`, `src/sources/imap`, `src/sinks/webhook` and `src/store` are the pluggable parts.

## Adding a bank

Parsers are written from **real** mails, never guessed.

1. Get raw samples (Gmail: *Show original* → *Download original*): at least one incoming and one outgoing transfer, plus one where the payer typed a code.
2. Check headers: `From`, which `d=` domains sign, and whether `Message-ID` is signed (the service requires it). Note whether the mail contains a bank transaction id.
3. Implement `Parser` in `src/parsers/<bank>/index.ts`: read fields by their labels rather than positions, return `null` for mail that is not a transaction notice, throw (without including mail content in the message) when it looks like one but cannot be read. Register it in `src/parsers/index.ts`.
4. Add redacted fixtures under `test/fixtures/<bank>/` and tests that cover each sample.

### Redacting fixtures

**Never commit a real `.eml` or anything with personal data.** Replace names, full account numbers, phone numbers, balances and transaction/reference codes; keep the structure and wording. Redacted mails fail DKIM, so parser tests use the decoded HTML body and DKIM behaviour is tested with generated keys (`test/helpers/mail.ts`).

## Pull requests

- Keep them focused; include tests. `pnpm typecheck && pnpm test` must pass.
- Never log mail bodies, transaction content or credentials; log ids and reason codes.
- Changes to `src/auth`, signing or deduplication need tests for the failing/forged cases, not just the happy path.
- Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

By contributing you agree your work is released under the [MIT license](LICENSE).
