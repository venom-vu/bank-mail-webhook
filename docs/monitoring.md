# Monitoring

Two optional features tell you when something is wrong before a customer does. Neither exposes mail or transaction content.

## Health endpoint

Enable it in `config.yml`:

```yaml
health:
  port: 8080
  host: 127.0.0.1      # use 0.0.0.0 only on a private network; there is no authentication
```

`GET /healthz` answers `200` when healthy and `503` otherwise (any other path is `404`):

```json
{
  "status": "unhealthy",
  "problems": ["imap-sync-stale"],
  "imap": { "connected": true, "last_sync_age_seconds": 412, "mail_deferred": false },
  "deliveries": { "pending": 1, "dead": 0, "oldest_pending_overdue_seconds": 0 },
  "uptime_seconds": 86400
}
```

| Problem | Meaning |
|---|---|
| `imap-disconnected` | No IMAP session right now (the service is reconnecting) |
| `imap-sync-stale` | The mailbox was not checked for longer than `imapStaleSeconds` (default: 3 poll intervals, at least 180 s). A hung connection looks like this |
| `imap-never-synced` | No successful sync since start, after the same grace period |
| `delivery-worker-stuck` | A pending delivery has been due for more than 5 minutes without being attempted |

Reported but **not** counted as unhealthy:

- `deliveries.dead`: restarting would not help; the receiver or its secret is the problem. Use the alert below and `replay` ([CLI](cli.md)).
- `imap.mail_deferred`: a mail is waiting for a DNS retry ([troubleshooting](troubleshooting.md#a-mail-was-rejected)). If it lasts hours, check the host's DNS.

### Docker

The provided `docker-compose.yml` already contains a health check that calls this endpoint, so `docker compose ps` shows `healthy` or `unhealthy`. It needs the `health` block above (it is in `config.example.yml`); without it the container will be reported unhealthy.

Docker only *reports* health. To restart automatically use an orchestrator that acts on it, or a small watcher such as `willfarrell/autoheal`.

### Uptime monitors

Point Uptime Kuma, UptimeRobot or similar at `http://<host>:8080/healthz` and alert on a non-200 answer. This needs `host: 0.0.0.0` and a private network or reverse proxy in front: do not expose it to the internet.

## Dead-delivery alerts

When a delivery is given up on (retries used up, or the receiver refuses it with a permanent `4xx`), the service sends one signed POST to a URL you choose:

```yaml
alerts:
  url: https://example.com/hooks/bmw-alert
  secret: ${ALERT_WEBHOOK_SECRET}     # at least 16 characters
```

```json
{
  "type": "bank.delivery_dead",
  "delivery_id": 42,
  "webhook": "flowxis",
  "reason": "http 401",
  "attempts": 1,
  "occurred_at": "2026-12-20T05:00:00.000Z"
}
```

It uses the same `X-BMW-Signature` scheme as events ([webhook.md](webhook.md#verify-the-signature)); use a different secret from your webhooks. The body carries ids and a reason code only. After receiving it, inspect with `deliveries --status dead` and resend with `replay <id>` or `replay --dead`.

Alerts are best effort: one attempt, no retries. If the alert endpoint is down, the service logs `alert failed` and carries on, so also watch `deliveries.dead` in `/healthz` if the alert must not be missed. The alert endpoint is a normal receiver: forward it to Telegram, Slack or n8n from there.
