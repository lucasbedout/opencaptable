# Webhooks

Open Cap Table sends a signed HTTPS `POST` to your URL when something changes in your company:
a change is drafted, applied or rejected, a grant is created, updated or terminated, a document is
uploaded or archived, a member is added or removed. Use it to sync payroll, an HRIS, a data
warehouse or a Slack channel without polling.

Set it up in **/admin → Webhooks** (owners and admins, with a verified authenticator when the
company requires one). Agents can read the list with the `list_webhooks` MCP tool. They cannot
add or change webhooks.

## Set up

1. `/admin` → **Webhooks** → **Add a webhook**: the URL, the events you want, an optional description.
2. Copy the signing secret (`whsec_...`). It is shown once. Lost it? **Rotate secret** makes a new
   one and the old one stops working at once.
3. **Send test event** posts a `webhook.test` event and shows the answer.
4. Check every request's signature (below) before you trust its body.

A company can have 10 webhooks.

## Events

| Type | When |
|---|---|
| `change.drafted` | An agent or an import drafted a change. It waits in Drafted changes |
| `change.applied` | An admin applied a drafted change |
| `change.rejected` | An admin rejected a drafted change |
| `grant.created` | A grant was recorded (admin page, an applied draft, or a live agent) |
| `grant.updated` | A grant changed: shares, dates, vesting, exercise, status... `data.changed_fields` lists the columns |
| `grant.terminated` | A grant was cancelled (`data.reason: "cancelled"`) or its holder's departure was recorded (`"departure"`) |
| `document.uploaded` | A document was stored. Metadata only, never the file or its text |
| `document.archived` | A document was archived (hidden from holders, kept) |
| `member.added` | Someone joined the company |
| `member.removed` | Someone was removed from the company |

Events come from the database itself, in the same transaction as the change. Every path emits the
same events: the admin page, agents in live mode, drafts applied by an admin, imports. A change
that rolls back sends nothing. An emit error never blocks the change: it is logged and skipped.

## Payload

```json
{
  "id": "evt_6f1c2b9e-1a7d-4a51-9a0f-1b7e3d2c4f10",
  "type": "grant.created",
  "created_at": "2026-12-08T10:15:02.120Z",
  "company_id": "aaaa0000-0000-4000-8000-00000000000a",
  "data": {
    "summary": "Grant of 2000 BSPCE created",
    "grant_id": "2c0f5a9e-8f6b-4e8e-9d0a-5b1b2f7c3a11",
    "holder_id": "7d3e1b20-4c55-4d2a-b7f1-0e9a8c6d5b42",
    "equity_type": "BSPCE",
    "shares": 2000,
    "status": "signed",
    "grant_date": "2026-11-02",
    "termination_date": null,
    "cancelled_at": null
  }
}
```

Payloads are stored encrypted where they carry a figure or a title ([encryption.md](encryption.md)):
the outbox keeps the share count, title or draft summary as ciphertext and the app writes the
summary right before sending. What your endpoint receives is unchanged.

`data` holds ids and a one-line summary. Fetch the details you need through the REST API or MCP with
an agent token. Other shapes:

```json
{ "type": "change.applied", "data": { "summary": "Grant 2,000 BSPCE to Alice Martin", "change_id": "...", "tool": "create_grant", "status": "applied", "proposed_by": "agent:legal-bot", "decided_by": "admin:owner@acme.test", "batch_id": null, "target_entity": "allocations", "target_id": null } }
{ "type": "document.archived", "data": { "summary": "Document \"Board minutes 2025\" archived", "document_id": "...", "title": "Board minutes 2025", "folder": "meetings", "mime_type": "application/pdf", "size_bytes": 182311, "replaces_id": null } }
{ "type": "member.added", "data": { "summary": "Member added as holder", "member_id": "...", "membership_id": "...", "role": "holder" } }
```

A payload only ever holds data of the company that owns the webhook. It never holds a secret,
a token, a storage path or the content of a document.

## Headers

| Header | Value |
|---|---|
| `OpenCaptable-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` |
| `OpenCaptable-Event` | The event type, e.g. `grant.created` |
| `OpenCaptable-Delivery` | The delivery id. Same value on every retry of one delivery: use it to deduplicate |
| `Content-Type` | `application/json` |
| `User-Agent` | `OpenCaptable-Webhooks/1` |

## Verify the signature

`v1` is `HMAC-SHA256(secret, t + "." + raw_body)` in hex. The key is the whole secret string,
`whsec_` prefix included. Compute it over the raw bytes you received (not re-serialized JSON),
compare in constant time, and refuse a timestamp older than 5 minutes to stop replays.

Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyOpenCaptable(secret, header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? "")) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, "hex"));
}

// Express: keep the raw body.
// app.post("/hooks/oct", express.raw({ type: "application/json" }), (req, res) => {
//   if (!verifyOpenCaptable(process.env.OCT_WEBHOOK_SECRET, req.get("OpenCaptable-Signature") ?? "", req.body.toString("utf8")))
//     return res.sendStatus(400);
//   const event = JSON.parse(req.body);
//   res.sendStatus(204);
// });
```

Python:

```python
import hashlib, hmac, time

def verify_open_cap_table(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.strip().split("=", 1) for p in header.split(",") if "=" in p)
    try:
        t = int(parts["t"])
        received = bytes.fromhex(parts["v1"])
    except (KeyError, ValueError):
        return False
    if abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).digest()
    return hmac.compare_digest(expected, received)

# Flask:
# @app.post("/hooks/oct")
# def hook():
#     if not verify_open_cap_table(SECRET, request.headers.get("OpenCaptable-Signature", ""), request.get_data()):
#         abort(400)
#     event = request.get_json()
#     return "", 204
```

Test vector: secret `whsec_test_secret`, `t=1700000000`, body
`{"id":"evt_test","type":"grant.created"}` gives
`v1=ac19003a7c40646c389037d14c6f2af91537dceda29d2bafcf2e9405800cb398`.

## Delivery and retries

- Any `2xx` answer within 10 seconds is a success. Anything else is a failure: other status codes,
  timeouts, connection errors. Redirects are not followed.
- The first attempt runs right after the change, in the background. A failure is retried
  1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours later. After the 6th failed attempt the
  delivery is marked `failed`. **Retry** in /admin sends it again with a fresh schedule.
- Delivery is at least once. Events can arrive more than once and out of order: deduplicate on
  `OpenCaptable-Delivery` (or the event `id`), and order by `created_at`.
- After 20 failed attempts in a row, the webhook is disabled and the Activity tab says so. Fix the
  receiver, then **Enable** it. Deliveries queued while it was disabled are marked `failed`: retry
  the ones you need.
- Answer fast and do the work afterwards. A slow receiver times out and gets the event again.

## Which URLs are allowed

On the hosted service (`HOSTED_MODE=true`):

- `https://` only.
- No user name or password in the URL.
- The host must not be, or resolve to, a private or internal address: `10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16` (cloud metadata),
  `100.64.0.0/10`, `0.0.0.0/8`, multicast and reserved ranges, `::1`, `fc00::/7`, `fe80::/10`,
  IPv4-mapped IPv6. Names such as `localhost`, `*.internal`, `*.local` and
  `metadata.google.internal` are refused.
- The check runs when you add the webhook and again at every send, inside the connection itself:
  the address we checked is the address we connect to. A DNS answer that changes after you register
  the URL (DNS rebinding) is refused.

Self-hosted: `https://` to any host, or `http://localhost` / `http://127.0.0.1` for local testing.
Private addresses are allowed, since a self-hosted install may post to its own network.

## Running it yourself

- `SECRETS_ENCRYPTION_KEY` must be set: signing secrets are stored AES-256-GCM encrypted, bound to
  the company and the endpoint.
- `CRON_SECRET` must be set for retries. `vercel.json` calls `GET /api/cron/webhooks` every
  5 minutes with `Authorization: Bearer <CRON_SECRET>`. Elsewhere, call it from any scheduler.
  Without the cron, first attempts still run, retries do not.
- Tables: `webhook_endpoints` (service role only) and `webhook_deliveries` (the outbox, readable by
  the company's admins). Migration `20261208000500_webhooks.sql`.
- Code: `lib/webhooks/` (signing, SSRF guard, delivery), `app/api/admin/webhooks`,
  `app/api/cron/webhooks`, `components/admin/webhooks-panel.tsx`.
