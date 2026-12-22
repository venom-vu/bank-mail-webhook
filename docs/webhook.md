# Webhook reference

## Request

`POST` to the configured URL with `Content-Type: application/json`:

```json
{
  "type": "bank.transaction",
  "txn_id": "010e01a2…@ap-southeast-1.amazonses.com",
  "bank": "sacombank",
  "direction": "in",
  "amount": 3000,
  "currency": "VND",
  "content": "ORD123456",
  "matched_code": "ORD123456",
  "account_suffix": "2004",
  "occurred_at": "2026-12-20T12:38:00+07:00",
  "received_at": "2026-12-20T05:00:00.000Z",
  "source_ref": "<010e01a2…@ap-southeast-1.amazonses.com>"
}
```

| Field | Notes |
|---|---|
| `txn_id` | The bank's transaction id when the mail has one; otherwise the mail's `Message-ID` (Sacombank mails have none). **Use it to deduplicate**: delivery is at-least-once |
| `amount` | Integer in the currency's base unit (VND has no minor unit) |
| `content` | The customer's part of the description, with codes the bank appends removed |
| `matched_code` | Result of this receiver's `pattern`, or `null` |
| `account_suffix` | Last 4 digits only |
| `occurred_at` | Time printed in the mail, taken as UTC+7 |
| `raw_content` | Only with `includeRaw`: the unmodified description (may contain the sender's name) |

Headers:

- `X-BMW-Signature: t=<unix>,v1=<hex>`
- `X-BMW-Event: bank.transaction`

Treat `content` and `raw_content` as untrusted text typed by a third party.

## Verify the signature

The signature is `HMAC-SHA256(secret, "<t>." + <raw request body>)`. Verify against the **raw bytes** you received (not re-serialised JSON), compare in constant time and reject timestamps older than a few minutes (replay protection). Every retry is signed afresh.

Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!m) return false;
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${m[1]}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[2], 'hex'));
}
```

Python:

```python
import hashlib
import hmac
import time


def verify(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t, v1 = int(parts["t"]), parts["v1"]
    except (KeyError, ValueError):
        return False
    if abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)
```

A minimal runnable receiver is in [`examples/dev-receiver.mjs`](../examples/dev-receiver.mjs).

## Receiver checklist

1. Verify signature and timestamp on the raw body.
2. Deduplicate on `txn_id` (a crash between a successful POST and the database update causes a re-send).
3. Answer `2xx` quickly; do slow work asynchronously.
4. Reconcile the amount against the order yourself (under/over-payment, late or missing mail).

## Retries, dead-letter, replay

- Respond `2xx` to acknowledge.
- `408`, `425`, `429`, `5xx`, timeouts and network errors are retried after `baseDelaySeconds × 2^(n-1)` (±20 %, capped at 6 h). With defaults: 30 s, 1 m, 2 m, 4 m, 8 m, 16 m, 32 m, then the delivery is **dead**.
- Any other `4xx` and any redirect (`3xx`, never followed) go dead immediately.
- Dead deliveries stay in the database; queue them again with `replay` ([CLI](cli.md)).
