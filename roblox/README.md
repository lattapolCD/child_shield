# Roblox ingest (route A)

Exact chat text from a Roblox experience, with no screenshot and no OCR.

## What this can and cannot do

**Can:** read chat inside an experience you own, while the script is installed in it.

**Cannot:** read chat in anyone else's experience, Roblox DMs, or party chat. No Roblox API exposes
those — not Open Cloud, not `HttpService`, not a proxy. The supported Open Cloud endpoint list has
no chat endpoint at all, and there is no API to fetch chat history even for your own universe; it
has to be captured live. For a child playing other people's games, the screen is still the only
source, which is what `/v1/analyze-image` and the Qwen-VL path are for.

So this route is for:

- a pilot in your own or a partner's experience
- producing labelled Thai chat data for `training/`, where the text is exact instead of OCR-noisy

## Setup

1. **Backend:** set `ROBLOX_INGEST_TOKEN` to a random secret (`openssl rand -hex 32`) and start the
   server. Without it `/v1/roblox/chat` answers `503` — the endpoint is off by default.
2. **Experience:** Studio > File > Experience Settings > Security > **Allow HTTP Requests**.
3. **Secret:** Creator Hub > your experience > Secrets, add `ChildShieldIngestToken` with the same
   value. Do not paste the token into the script — anyone with a copy of the place file would have it.
4. **Script:** put `ChatGuardIngest.server.luau` in `ServerScriptService` and set `ENDPOINT` to your
   backend's public HTTPS URL.
5. **Enrolled children:** fill `WATCHED` with `[UserId] = "<childId>"` for each child you have consent
   for, using the opaque childId issued at enrollment (never a name or a UserId as the value). While
   the table is empty the script captures everyone in the server and sends no childId — fine for a
   test place, not for production, and those events reach no guardian's inbox because reads are
   scoped by childId.

Secrets only resolve in a published experience, so in Studio the script warns and drops the batch
instead of sending it.

## What crosses the wire

Sent per batch: `universeId`, `placeId`, `jobId`, `nonce`, `sentAt`, the enrolled child's
in-experience name (`subject`, needed so the analyzer knows whose messages are the possible victim's)
and opaque `childId`, and for each message a `messageId` (dedupe only), sender name, text, and
timestamp.

Stored by the backend: nothing, unless the batch scores `riskLevel >= 2`, and then only a metadata
event — category, severity, urgency, an opaque conversation id, and a SHA-256 of the messages. No
message text, no UserId. The game server gets back a verdict (`riskLevel`, `action`, `severity`,
`categories`, `urgent`), not the Thai legal advice, which belongs in the guardian app.

## Rules this script follows

- `ShouldDeliverCallback` always returns `true`. No message is blocked, hidden or rewritten.
  Roblox's chat guidelines forbid circumventing `TextChatService`, its filtering, or age-based
  limits, and a custom chat system that looks like it is doing so has gotten experiences taken down.
- It refuses to bind to a channel that already has a `ShouldDeliverCallback`, so an existing
  proximity-chat or moderation script keeps working. To use both, call `observe()` from your own
  callback and return your own decision.
- The accessibility route is a dead end for Roblox and is not used: the client draws its own UI in
  the engine, so chat never appears as an `AccessibilityNodeInfo`. That is why the Android app uses
  its accessibility service only to detect which app is in the foreground.

## Limits worth knowing

- `ShouldDeliverCallback` fires **once per recipient**, so one message arrives N times in an N-player
  server. `MessageId` is what collapses it; the endpoint dedupes again as a backstop.
- Each Roblox game server may send 500 HTTP requests per minute in total. One batch every
  `FLUSH_SECONDS` (15s) is ~4/min.
- Whether `message.Text` here is filtered or unfiltered has moved around between engine releases.
  Filtered text (`####`) hides exactly the words the classifier needs, so check what you actually
  receive in your test place before trusting a quiet result.
- Only players with chat permission produce messages at all; under-13 accounts are filtered harder by
  Roblox before this script ever sees them.

## Try it

```bash
ROBLOX_INGEST_TOKEN=dev-token npx tsx src/server.ts

curl -s localhost:8787/v1/roblox/chat \
  -H 'content-type: application/json' -H 'x-ingest-token: dev-token' \
  -d "{\"universeId\":\"123\",\"jobId\":\"abc\",\"subject\":\"mint_01\",
       \"nonce\":\"$(uuidgen)\",\"sentAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"messages\":[
        {\"messageId\":\"m1\",\"sender\":\"darkking99\",\"text\":\"เดี๋ยวพี่ให้ robux นะ แต่อย่าบอกแม่นะ\"},
        {\"messageId\":\"m2\",\"sender\":\"mint_01\",\"text\":\"ได้ค่ะ\"}]}" | jq
```

Send the same `nonce` twice and the second call answers `409 duplicate batch`. Post faster than
`ROBLOX_RATE_PER_MIN` (12/min per game server) and it answers `429` with a `Retry-After` header.

## Reading events from the guardian app

```bash
GUARDIAN_TOKEN=... ROBLOX_INGEST_TOKEN=... npx tsx src/server.ts

curl -s 'localhost:8787/v1/events?since=2026-12-27T00:00:00Z' -H 'x-guardian-token: ...' | jq
```

`since` takes the newest `at` the app already holds, so polling returns only what is new. Set
`EVENTS_FILE` as well, or the events live in memory and are gone on the next deploy.

With `GUARDIANS` configured instead of `GUARDIAN_TOKEN`, each token returns only the children listed
for that guardian, so a batch posted without a `childId` is readable by no one.
