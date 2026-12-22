# Configuration

The service reads one YAML file (default `./config.yml`; override with the first CLI argument or `BMW_CONFIG`). See [`config.example.yml`](../config.example.yml) for a complete example.

`${NAME}` is substituted from the environment. A missing variable is a startup error, so secrets stay out of the file.

The config is read once at start: restart the service after changing it.

## Keys

| Key | Default | Meaning |
|---|---|---|
| `imap.host`, `user`, `password` | – | IMAP login (use an app password) |
| `imap.port` / `secure` / `mailbox` | `993` / `true` / `INBOX` | |
| `imap.pollIntervalSeconds` | `60` | Fallback poll in case IDLE silently dies (min 10) |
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
| `database.path` | `./data/bmw.sqlite` | SQLite file (`/app/data` in Docker, a volume) |
| `health.port` / `host` / `imapStaleSeconds` | off / `127.0.0.1` / 3 polls, min 180 | Enables `GET /healthz` ([monitoring](monitoring.md)) |
| `alerts.url` / `secret` / `timeoutSeconds` | off / – / `10` | Signed POST when a delivery dies ([monitoring](monitoring.md)) |

## Order codes and several receivers

Each webhook has its own `pattern`, so one mailbox can feed several systems that use different code formats. A transfer goes to every receiver whose pattern matches it (plus receivers without a pattern).

The regex runs on the bank's **unmodified** description, case-insensitively. If the pattern has a capture group, group 1 is used.

| Pattern | Description | `matched_code` |
|---|---|---|
| `FLX\d{6}` | `nap flx123456 cam on` | `FLX123456` |
| `FLX[ -]?(\d{6})` | `flx 123456` | `123456` |

`matched_code` is always upper-cased.

Example with two receivers:

```yaml
webhooks:
  - name: shop
    url: https://shop.example.com/hooks/bank
    secret: ${SHOP_SECRET}
    pattern: 'SHP\d{6}'
  - name: audit
    url: https://audit.example.com/hooks/bank
    secret: ${AUDIT_SECRET}          # no pattern: receives every transaction
```

## Directions

`emitDirections: [in]` sends only incoming transfers. Outgoing ones are stored (visible in the CLI) but not delivered. Add `out` to forward them too.

## Supplying the config without a file

For hosts where you cannot mount a file, pass the whole config through the environment instead. `BMW_CONFIG_B64` (base64, safest in panel text fields) or `BMW_CONFIG_YAML` (plain text). It takes precedence over `BMW_CONFIG`, and the CLI reads the same variables. Details in [deploy/README.md](../deploy/README.md#hosts-without-file-mounts).
