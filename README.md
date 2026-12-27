# Child Shield backend (TypeScript)

## Prototype built so far: paste-a-chat analyzer
A web page at `/` where a user pastes chat text (`name: message` per line) and gets: severity, threat
categories, the flagged messages, advice in Thai, Thai laws that may apply, help hotlines, and a SHA-256
evidence hash with a downloadable JSON report. Nothing is stored server-side.

```
npm install
npm run smoke                       # offline checks, no API key needed
USE_LLM=0 npx tsx src/server.ts     # rules only, no API calls -> http://localhost:8787
npx tsx src/server.ts               # Claude classifier (claude-opus-5-5; override with CLAUDE_MODEL)
CLASSIFIER=qwen npx tsx src/server.ts  # local Qwen via Ollama, no credits (ollama serve)
```
Credentials for the Claude classifier: `ant auth login`, or set `ANTHROPIC_API_KEY`. If the API call
fails or is refused, the endpoint falls back to the keyword rules and returns `degraded: true`.

- `POST /v1/analyze` body: `{ rawText }` or `{ messages: [{sender, text, time?}] }`, plus optional `me`, `platform`
- `POST /v1/analyze-image` multipart/form-data: file field `image` (png/jpeg/webp/gif, ≤8MB) + optional `me`, `platform`.
  Reads the chat text out of a screenshot, then runs the same pipeline. OCR engine via `IMAGE_OCR`:
  - `tesseract` (default): on-device OCR with tesseract.js — works offline and free (`TESSERACT_LANGS` default `tha+eng`;
    first call downloads the language data, or set `TESSERACT_LANG_PATH` to a local folder for fully offline use)
  - `claude`: Claude vision — best for Thai in images, needs credentials and costs per call
  - `qwen-vl`: local Qwen-VL (`ollama pull qwen3-vl:4b-instruct`) reads **and** judges the image in one call;
    falls back to tesseract on error. Model via `OLLAMA_VISION_MODEL`. Use the `-instruct` tag: the default
    `qwen3-vl:4b` tag is a thinking model that ignores `think:false` and returns empty content.
  - `qwen-vl-read`: local Qwen-VL only transcribes; the text `CLASSIFIER` (e.g. `qwen` = chatguard-qwen) judges
  - Example: `curl localhost:8787/v1/analyze-image -F image=@chat.png -F me=mint_01 -F platform=Roblox`
- `POST /v1/roblox/chat` ingest from a Roblox experience **you own** (header `x-ingest-token`, needs
  `ROBLOX_INGEST_TOKEN`; off and returns 503 without it). Exact chat text, no screenshot and no OCR — a server
  script observes chat and posts batches. Returns a verdict only; stores a metadata-only event when
  `riskLevel >= 2`. Roblox exposes **no** API for chat in experiences you don't own, so this covers pilots and
  labelled training data, not a child playing other people's games. Setup and limits: [roblox/](roblox/README.md).
  Guarded by a per-game-server rate limit (`ROBLOX_RATE_PER_MIN`, 429 + `Retry-After`), a global cap, and
  replay rejection on `nonce` + `sentAt` (409 / 400)
- `GET /v1/events` the guardian app's read side: metadata only, `?since=<iso>` for incremental polling,
  `x-guardian-token` required. With `GUARDIANS` configured each token resolves to one guardian and
  returns **only their own children's** events; an event with no `childId` reaches nobody (fails closed),
  and `GUARDIAN_TOKEN` — which reads every child — stops being accepted. The Android parent inbox renders
  these next to its local evidence, clearly marked as carrying no chat text
- `POST /v1/events` takes `x-device-token` once `DEVICE_TOKEN` is set, so a stranger can't inject a fake
  alert into a parent's inbox
- `src/services/heuristic.ts` keyword rules (Thai + English), `src/services/classifier.ts` Claude structured output
- `src/services/roblox.ts` Roblox batch schema, token check, dedupe, opaque conversation id
- `src/services/ratelimit.ts` sliding-window limiter + nonce replay cache (per process only)
- `src/services/guardians.ts` which guardian may read which child's events (static config, no rotation yet)
- `src/services/local.ts` local Qwen (Ollama) classifier — no credits; fine-tune it via [training/](training/README.md)
- `src/services/analysis-schema.ts` shared prompt + output schema used by every LLM classifier
- `src/legal.ts` category -> laws/hotlines table. **Have a lawyer review it** before showing it to real users

The sections below describe the planned full architecture (device agents, queue, alerts); not built yet.

Receives pseudonymous event metadata from devices, escalates suspicious chat snippets to an LLM
under a per-child cost cap, and routes alerts with risk-based triage. No images, no stored chat text.

```
Device (Android/Win/Mac)               API (Hono, serverless)                Queue            Worker
 on-device OCR/text + classifier  -->  POST /v1/events                  -->  SQS     -->     processClassifyJob
 (sends snippet only if suspicious)    - auth (HMAC token, role)                              - LLM budget check (per child/day)
                                       - strict schema (rejects images)                       - Claude Haiku 5.5 classify
                                       - idempotency (eventId)                                - triage -> alert (metadata only)
                                       - conversation risk score (decay)                      - notify guardian / safeguarding lead
 <-- GET /v1/config (ETag)             - enqueue when score >= threshold
School dashboard / guardian app  -->   GET /v1/admin/alerts, PATCH /v1/admin/alerts/:id, GET /v1/admin/stats
```

## Run
```
npm install
npm run typecheck
npm run smoke                                   # 8 checks, no network needed
AUTH_SECRET=$(openssl rand -hex 32) npm run dev # uses HeuristicClassifier unless ANTHROPIC_API_KEY is set
```

## Layout
- `src/domain.ts` event schema (zod, `.strict()`), types
- `src/auth.ts` HMAC tokens (Web Crypto), role middleware; tenantId always comes from the token
- `src/repos.ts` storage interface + in-memory impl. `migrations/001_init.sql` = Postgres schema with RLS
- `src/services/risk.ts` decaying per-conversation score
- `src/services/classifier.ts` Anthropic classifier (`claude-haiku-5-5`) + local stub
- `src/services/triage.ts` severity + who gets notified
- `src/services/worker.ts` queue consumer, daily LLM cap, rules fallback, cost tracking
- `src/routes/*` ingest, remote config, admin (alerts, review, stats)

## Not built yet (decide before production)
- Postgres `Repos` implementation, SQS `Queue` implementation, real notifier (FCM/APNs/email)
- Enrollment and consent flow (issuing device/guardian tokens), token rotation/revocation
- Rate limiting at the gateway, WAF, secrets manager, audit log of who viewed which alert
- Retention policy and PDPA review: what is stored (metadata only today), how long, who can see it.
  Queue messages hold chat snippets: use a short retention + SSE encryption
- Whether guardians/lead should see any excerpt of the chat (none today). Ask your lawyer
- Evaluate the classifier on real Thai data (precision/recall) before trusting the severity thresholds

## Lambda adapter sketch
```ts
import { handle } from "hono/aws-lambda";
export const handler = handle(createApp({ repos: new PgRepos(pool), queue: new SqsQueue(url), authSecret }));
// separate Lambda subscribed to SQS calls processClassifyJob(deps, JSON.parse(record.body))
```
