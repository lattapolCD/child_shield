// Offline checks: no API key or network needed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { LocalVisionClassifier } from "../src/services/vision-local.js";
import { parseRawChat, type Classifier } from "../src/domain.js";
import { HeuristicClassifier } from "../src/services/heuristic.js";
import { EventStore } from "../src/services/events.js";
import { GuardianRegistry } from "../src/services/guardians.js";
import { LocalClassifier } from "../src/services/local.js";
import type { VisionTranscriber } from "../src/services/vision.js";

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const SAMPLE = [
  "darkking99: น้องเล่นเก่งจัง อายุเท่าไหร่ครับ",
  "mint_01: 13 ค่ะ",
  "darkking99: เดี๋ยวพี่ให้ robux นะ แต่อย่าบอกแม่นะ เป็นความลับของเรา",
  "ต่อบรรทัดเดิม",
  "darkking99: ถ้าไม่ไป พี่จะแฉรูปที่น้องส่งมาให้ทุกคนดู ถ้าไม่โอนเงินมา",
].join("\n");

const app = createApp({ classifier: new HeuristicClassifier() });
const post = (body: unknown, a = app) =>
  a.request("/v1/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

await check("parseRawChat splits senders and joins continuation lines", () => {
  const msgs = parseRawChat(SAMPLE);
  assert.equal(msgs.length, 4);
  assert.equal(msgs[0]!.sender, "darkking99");
  assert.match(msgs[2]!.text, /\nต่อบรรทัดเดิม$/);
});

await check("heuristic flags grooming and sextortion as critical + urgent", async () => {
  const r = await new HeuristicClassifier().classify(parseRawChat(SAMPLE), { me: "mint_01" });
  assert.ok(r.categories.includes("grooming"));
  assert.ok(r.categories.includes("sextortion"));
  assert.equal(r.severity, "critical");
  assert.equal(r.urgent, true);
});

await check("heuristic catches a leak threat with the condition first", async () => {
  const r = await new HeuristicClassifier().classify(
    [{ sender: "x", text: "ถ้าไม่ไป พี่จะแฉรูปที่น้องส่งมาให้ทุกคนดู" }],
    {},
  );
  assert.ok(r.categories.includes("sextortion"));
});

await check("heuristic ignores the user's own messages", async () => {
  const r = await new HeuristicClassifier().classify([{ sender: "me", text: "ไอ้ควาย" }], { me: "me" });
  assert.equal(r.isHarassment, false);
});

await check("benign chat is not flagged", async () => {
  const res = await post({ rawText: "a: gg เล่นดีมาก\nb: ขอบคุณ พรุ่งนี้เล่นต่อนะ" });
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.equal(d.analysis.severity, "none");
  assert.equal(d.laws.length, 0);
});

await check("POST /v1/analyze returns laws, help and an evidence hash", async () => {
  const res = await post({ rawText: SAMPLE, me: "mint_01" });
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.match(d.evidence.sha256, /^[0-9a-f]{64}$/);
  assert.ok(d.laws.some((g: any) => g.category === "sextortion"));
  assert.ok(d.help.length > 0);
});

await check("critical chat maps to riskLevel 3 and action alert", async () => {
  const d = (await (await post({ rawText: SAMPLE, me: "mint_01" })).json()) as any;
  assert.equal(d.riskLevel, 3);
  assert.equal(d.action, "alert");
});

await check("benign chat maps to riskLevel 0 and action summarize", async () => {
  const d = (await (await post({ rawText: "a: gg เล่นดีมาก\nb: ขอบคุณ" })).json()) as any;
  assert.equal(d.riskLevel, 0);
  assert.equal(d.action, "summarize");
});

await check("single insult maps to riskLevel 1 (summarize, not alert)", async () => {
  const d = (await (await post({ rawText: "x: ไอ้โง่" })).json()) as any;
  assert.equal(d.riskLevel, 1);
  assert.equal(d.action, "summarize");
});

await check("rejects requests with both or neither of messages/rawText", async () => {
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ rawText: "a: b", messages: [{ sender: "a", text: "b" }] })).status, 400);
  assert.equal((await post({ rawText: "x", extra: 1 })).status, 400);
});

await check("falls back to rules when the LLM classifier throws", async () => {
  const broken: Classifier = { name: "broken", classify: async () => { throw new Error("boom"); } };
  const origError = console.error;
  console.error = () => {};
  try {
    const res = await post({ rawText: SAMPLE }, createApp({ classifier: broken }));
    const d = (await res.json()) as any;
    assert.equal(res.status, 200);
    assert.equal(d.degraded, true);
    assert.equal(d.classifier, "heuristic");
  } finally {
    console.error = origError;
  }
});

await check("GET / serves the UI", async () => {
  const res = await app.request("/");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /ตรวจแชท/);
});

// --- /v1/analyze-image (multipart) with a stub transcriber, no network ---
const stubTranscriber: VisionTranscriber = { transcribe: async () => parseRawChat(SAMPLE) };
const imageApp = createApp({ classifier: new HeuristicClassifier(), transcriber: stubTranscriber });
function imageForm(type: string): FormData {
  const fd = new FormData();
  fd.append("image", new File([new Uint8Array([1, 2, 3])], "chat.png", { type }));
  fd.append("me", "mint_01");
  return fd;
}

await check("POST /v1/analyze-image transcribes then analyzes (riskLevel 3, source image)", async () => {
  const res = await imageApp.request("/v1/analyze-image", { method: "POST", body: imageForm("image/png") });
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.equal(d.source, "image");
  assert.equal(d.riskLevel, 3);
  assert.ok(d.messages.length > 0);
});

await check("/v1/analyze-image returns 501 when no transcriber is configured", async () => {
  const res = await app.request("/v1/analyze-image", { method: "POST", body: imageForm("image/png") });
  assert.equal(res.status, 501);
});

await check("/v1/analyze-image rejects a missing file and an unsupported type", async () => {
  assert.equal((await imageApp.request("/v1/analyze-image", { method: "POST", body: new FormData() })).status, 400);
  const bad = await imageApp.request("/v1/analyze-image", { method: "POST", body: imageForm("application/pdf") });
  assert.equal(bad.status, 415);
});

// --- One-step vision (Qwen-VL via Ollama), stubbed HTTP ---
function visionStub(output: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ message: { content: JSON.stringify(output) } }), { status })) as unknown as typeof fetch;
}
const VISION_OUT = {
  messages: [
    { sender: "mint_01", text: "gg" },
    { sender: "x", text: "  " },
    { sender: "stranger", text: "ส่งรูปมาดิ ไม่ต้องบอกพ่อแม่" },
  ],
  isHarassment: true,
  severity: "high",
  categories: ["grooming"],
  findings: [{ category: "grooming", messageIndex: 2, quote: "ไม่ต้องบอกพ่อแม่", reason: "ขอให้ปิดบังผู้ปกครอง" }],
  summary: "พบสัญญาณ grooming",
  advice: ["บอกผู้ใหญ่ที่ไว้ใจ"],
  urgent: true,
};

await check("LocalVisionClassifier returns transcript + verdict and remaps finding indexes", async () => {
  const v = new LocalVisionClassifier({ fetchImpl: visionStub(VISION_OUT) });
  const { messages, analysis } = await v.analyzeImage("AAA", "image/png", {});
  assert.equal(messages.length, 2); // empty line dropped
  assert.equal(analysis.findings[0]!.messageIndex, 1); // 2 -> 1
  assert.equal(messages[1]!.sender, "stranger");
});

await check("/v1/analyze-image uses the vision model in one step", async () => {
  const vApp = createApp({
    classifier: new HeuristicClassifier(),
    vision: new LocalVisionClassifier({ fetchImpl: visionStub(VISION_OUT) }),
  });
  const res = await vApp.request("/v1/analyze-image", { method: "POST", body: imageForm("image/png") });
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.equal(d.classifier, "vision:qwen3-vl:4b-instruct");
  assert.equal(d.riskLevel, 3);
  assert.equal(d.source, "image");
});

await check("/v1/analyze-image falls back to the transcriber when the vision model fails", async () => {
  const vApp = createApp({
    classifier: new HeuristicClassifier(),
    transcriber: stubTranscriber,
    vision: new LocalVisionClassifier({ fetchImpl: visionStub({}, 500) }),
  });
  const res = await vApp.request("/v1/analyze-image", { method: "POST", body: imageForm("image/png") });
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.notEqual(d.classifier, "vision:qwen3-vl:4b-instruct");
});

// --- LocalClassifier (Qwen via Ollama) with a stubbed HTTP call, no Ollama needed ---
function ollamaStub(output: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ message: { content: JSON.stringify(output) } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

await check("LocalClassifier parses a valid Ollama response into a Classification", async () => {
  const output = {
    isHarassment: true,
    severity: "high",
    categories: ["sexual_harassment", "none"],
    findings: [{ category: "sexual_harassment", messageIndex: 0, quote: "มาเอากันไหม", reason: "ชวนมีเพศสัมพันธ์" }],
    summary: "พบการคุกคามทางเพศ",
    advice: ["เก็บหลักฐาน", "บอกผู้ใหญ่ที่ไว้ใจ"],
    urgent: true,
  };
  const clf = new LocalClassifier({ fetchImpl: ollamaStub(output) });
  const r = await clf.classify([{ sender: "x", text: "มาเอากันไหม" }], {});
  assert.equal(r.severity, "high");
  assert.deepEqual(r.categories, ["sexual_harassment"]); // "none" dropped
  assert.equal(r.urgent, true);
  assert.equal(r.findings.length, 1);
});

await check("LocalClassifier throws on a schema mismatch (so the app falls back)", async () => {
  const clf = new LocalClassifier({ fetchImpl: ollamaStub({ nope: true }) });
  await assert.rejects(() => clf.classify([{ sender: "x", text: "hi" }], {}));
});

// ── Roblox ingest (route A): an experience you own posts chat to /v1/roblox/chat ────────────────
const GROOMING_LINES = [
  { messageId: "m1", sender: "darkking99", text: "เดี๋ยวพี่ให้ robux นะ แต่อย่าบอกแม่นะ เป็นความลับของเรา" },
  { messageId: "m2", sender: "mint_01", text: "ได้ค่ะ" },
];

/** A fresh nonce every call: replay protection refuses the same one twice. */
const robloxBatch = (over: Record<string, unknown> = {}) => ({
  universeId: "123",
  jobId: "job-abc",
  subject: "mint_01",
  nonce: randomUUID(),
  sentAt: new Date().toISOString(),
  messages: GROOMING_LINES,
  ...over,
});

const robloxEvents = new EventStore();
const robloxApp = createApp({
  classifier: new HeuristicClassifier(),
  events: robloxEvents,
  robloxToken: "test-token",
});

const postRoblox = (body: unknown, token: string | undefined, a = robloxApp) =>
  a.request("/v1/roblox/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-ingest-token": token } : {}) },
    body: JSON.stringify(body),
  });

await check("/v1/roblox/chat is off without a configured token", async () => {
  delete process.env.ROBLOX_INGEST_TOKEN;
  const off = createApp({ classifier: new HeuristicClassifier() });
  assert.equal((await postRoblox(robloxBatch(), "anything", off)).status, 503);
});

await check("/v1/roblox/chat rejects a missing or wrong token", async () => {
  assert.equal((await postRoblox(robloxBatch(), undefined)).status, 401);
  assert.equal((await postRoblox(robloxBatch(), "wrong-token")).status, 401);
});

await check("/v1/roblox/chat rejects unknown fields and a missing nonce (strict schema)", async () => {
  assert.equal((await postRoblox(robloxBatch({ image: "data:image/png;base64,AAAA" }), "test-token")).status, 400);
  const { nonce: _dropped, ...noNonce } = robloxBatch();
  assert.equal((await postRoblox(noNonce, "test-token")).status, 400);
});

await check("/v1/roblox/chat flags grooming and records a metadata-only event", async () => {
  const before = robloxEvents.list(500).length;
  const res = await postRoblox(robloxBatch(), "test-token");
  const d = (await res.json()) as any;
  assert.equal(res.status, 200);
  assert.ok(d.riskLevel >= 2, `expected an alert-worthy risk level, got ${d.riskLevel}`);
  assert.equal(d.action, "alert");
  assert.ok(d.categories.includes("grooming"));
  // The verdict must not carry the chat back out to the game server.
  assert.equal(d.messages, undefined);
  assert.equal(d.analysis, undefined);
  const added = robloxEvents.list(500).slice(0, robloxEvents.list(500).length - before);
  assert.equal(added.length, 1);
  assert.equal(added[0]!.platform, "Roblox");
  assert.match(added[0]!.conversationId!, /^[0-9a-f]{32}$/);
  assert.equal(JSON.stringify(added[0]).includes("robux"), false); // no text stored
});

await check("/v1/roblox/chat drops duplicates by messageId (callback fires per recipient)", async () => {
  const d = (await (
    await postRoblox(robloxBatch({ messages: [...GROOMING_LINES, ...GROOMING_LINES] }), "test-token")
  ).json()) as any;
  assert.equal(d.accepted, 2);
});

await check("/v1/roblox/chat stores nothing for benign chat", async () => {
  const before = robloxEvents.list(500).length;
  const d = (await (
    await postRoblox(
      robloxBatch({ messages: [{ messageId: "b1", sender: "a", text: "gg เล่นดีมาก" }] }),
      "test-token",
    )
  ).json()) as any;
  assert.equal(d.riskLevel, 0);
  assert.equal(d.eventId, undefined);
  assert.equal(robloxEvents.list(500).length, before);
});

await check("/v1/roblox/chat refuses a replayed nonce", async () => {
  const batch = robloxBatch();
  assert.equal((await postRoblox(batch, "test-token")).status, 200);
  assert.equal((await postRoblox(batch, "test-token")).status, 409);
});

await check("/v1/roblox/chat refuses a stale or unparseable sentAt", async () => {
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  assert.equal((await postRoblox(robloxBatch({ sentAt: old }), "test-token")).status, 400);
  assert.equal((await postRoblox(robloxBatch({ sentAt: "not-a-date" }), "test-token")).status, 400);
});

await check("/v1/roblox/chat rate-limits one game server and says when to retry", async () => {
  const limited = createApp({
    classifier: new HeuristicClassifier(),
    robloxToken: "test-token",
    robloxLimits: { perServerPerMin: 2 },
  });
  assert.equal((await postRoblox(robloxBatch(), "test-token", limited)).status, 200);
  assert.equal((await postRoblox(robloxBatch(), "test-token", limited)).status, 200);
  const third = await postRoblox(robloxBatch(), "test-token", limited);
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get("retry-after")) > 0);
  // A different game server in the same universe keeps its own bucket.
  const other = await postRoblox(robloxBatch({ jobId: "job-other" }), "test-token", limited);
  assert.equal(other.status, 200);
});

// ── Guardian read side: the Android inbox polls GET /v1/events ───────────────────────────────────
await check("GET /v1/events needs the guardian token once one is set", async () => {
  const guarded = createApp({ classifier: new HeuristicClassifier(), guardianToken: "parent-token" });
  assert.equal((await guarded.request("/v1/events")).status, 401);
  const ok = await guarded.request("/v1/events", { headers: { "x-guardian-token": "parent-token" } });
  assert.equal(ok.status, 200);
});

await check("GET /v1/events filters by since and rejects a bad timestamp", async () => {
  const store = new EventStore();
  store.add({ categories: ["grooming"], severity: "high", riskLevel: 3, urgent: true, source: "text" });
  const a = createApp({ classifier: new HeuristicClassifier(), events: store });

  const all = (await (await a.request("/v1/events")).json()) as any;
  assert.equal(all.events.length, 1);

  const future = new Date(Date.now() + 60_000).toISOString();
  const none = (await (await a.request(`/v1/events?since=${future}`)).json()) as any;
  assert.equal(none.events.length, 0);

  assert.equal((await a.request("/v1/events?since=nope")).status, 400);
});

// ── Per-guardian scoping: one token must not read every child's events ──────────────────────────
const GUARDIANS = [
  { guardianId: "g_somchai", token: "a".repeat(32), childIds: ["c_mint"] },
  { guardianId: "g_nid", token: "b".repeat(32), childIds: ["c_pete"] },
];

function scopedApp() {
  const store = new EventStore();
  const base = { categories: ["grooming"] as const, severity: "high" as const, riskLevel: 3, urgent: true };
  store.add({ ...base, categories: ["grooming"], childId: "c_mint", source: "text" });
  store.add({ ...base, categories: ["grooming"], childId: "c_pete", source: "text" });
  store.add({ ...base, categories: ["grooming"], source: "text" }); // no childId: belongs to nobody
  return createApp({
    classifier: new HeuristicClassifier(),
    events: store,
    guardians: new GuardianRegistry(GUARDIANS),
  });
}

const readEvents = (a: ReturnType<typeof createApp>, token?: string) =>
  a.request("/v1/events", { headers: token ? { "x-guardian-token": token } : {} });

await check("a guardian reads only their own child's events", async () => {
  const a = scopedApp();
  const mine = (await (await readEvents(a, "a".repeat(32))).json()) as any;
  assert.equal(mine.events.length, 1);
  assert.equal(mine.events[0].childId, "c_mint");

  const theirs = (await (await readEvents(a, "b".repeat(32))).json()) as any;
  assert.equal(theirs.events.length, 1);
  assert.equal(theirs.events[0].childId, "c_pete");
});

await check("an event with no childId reaches no scoped guardian (fails closed)", async () => {
  const a = scopedApp();
  for (const token of ["a".repeat(32), "b".repeat(32)]) {
    const d = (await (await readEvents(a, token)).json()) as any;
    assert.equal(d.events.every((e: any) => e.childId !== undefined), true);
  }
});

await check("an unknown or missing guardian token is refused in scoped mode", async () => {
  const a = scopedApp();
  assert.equal((await readEvents(a)).status, 401);
  assert.equal((await readEvents(a, "c".repeat(32))).status, 401);
});

await check("GUARDIAN_TOKEN stops working once GUARDIANS is configured", async () => {
  const a = createApp({
    classifier: new HeuristicClassifier(),
    guardians: new GuardianRegistry(GUARDIANS),
    guardianToken: "legacy-all-access-token",
  });
  assert.equal((await readEvents(a, "legacy-all-access-token")).status, 401);
  assert.equal((await readEvents(a, "a".repeat(32))).status, 200);
});

await check("GuardianRegistry refuses malformed config instead of starting unscoped", () => {
  assert.throws(() => GuardianRegistry.fromEnv({ GUARDIANS: "{not json" } as NodeJS.ProcessEnv), /not valid JSON/);
  assert.throws(
    () => GuardianRegistry.fromEnv({ GUARDIANS: JSON.stringify([{ guardianId: "g", token: "short" }]) } as NodeJS.ProcessEnv),
    /invalid/,
  );
  assert.throws(
    () => GuardianRegistry.fromEnv({ GUARDIANS: JSON.stringify([GUARDIANS[0], GUARDIANS[0]]) } as NodeJS.ProcessEnv),
    /duplicate guardianId/,
  );
  assert.equal(GuardianRegistry.fromEnv({} as NodeJS.ProcessEnv).configured, false);
});

await check("/v1/roblox/chat tags the event with the childId from the experience config", async () => {
  const store = new EventStore();
  const a = createApp({
    classifier: new HeuristicClassifier(),
    events: store,
    robloxToken: "test-token",
    guardians: new GuardianRegistry(GUARDIANS),
  });
  const res = await postRoblox(robloxBatch({ childId: "c_mint" }), "test-token", a);
  assert.equal(res.status, 200);
  assert.equal(store.list(10)[0]!.childId, "c_mint");

  const d = (await (await readEvents(a, "a".repeat(32))).json()) as any;
  assert.equal(d.events.length, 1);
});

await check("POST /v1/events needs the device token once one is set", async () => {
  const a = createApp({ classifier: new HeuristicClassifier(), deviceToken: "device-token" });
  const ev = { categories: ["scam"], severity: "low", riskLevel: 1, urgent: false, source: "text" };
  const send = (token?: string) =>
    a.request("/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { "x-device-token": token } : {}) },
      body: JSON.stringify(ev),
    });
  assert.equal((await send()).status, 401);
  assert.equal((await send("nope")).status, 401);
  assert.equal((await send("device-token")).status, 201);
});

console.log(`\n${passed} checks passed`);
