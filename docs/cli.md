# CLI reference

Run it inside the container:

```sh
docker compose exec bmw node dist/cli.js <command>
```

or, from a source checkout, `pnpm bmw <command>` (add `--config file` / `--db file` when not using the defaults). The CLI reads the same `BMW_CONFIG*` environment variables as the service.

| Command | Purpose |
|---|---|
| `txns [-n 20]` | Recent transactions |
| `txn <id>` | One transaction with its webhook deliveries |
| `unparsed` | Mails from the bank that could not be read, with the reason |
| `mails --status rejected\|ignored\|duplicate\|processed` | Other mail outcomes |
| `deliveries [--status pending\|delivered\|dead]` | Webhook state, attempts, last error |
| `replay <id>… \| --dead` | Queue deliveries again (`--force` to resend an already delivered one) |

Options:

- `--json` for machine-readable output.
- `--raw` to include the unmodified description (may contain the payer's name).

`replay` only queues; the running service sends within seconds.

## Common tasks

```sh
# Did my last transfer arrive?
node dist/cli.js txns -n 5

# Why was a mail not turned into a transaction?
node dist/cli.js mails --status rejected
node dist/cli.js unparsed

# Resend everything that failed
node dist/cli.js deliveries --status dead
node dist/cli.js replay --dead

# Resend one delivery that was already delivered (receiver lost it)
node dist/cli.js replay 42 --force
```
