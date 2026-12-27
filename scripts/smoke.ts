// Offline checks: no API key or network needed.
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { LocalVisionClassifier } from "../src/services/vision-local.js";
import { parseRawChat, type Classifier } from "../src/domain.js";
import { HeuristicClassifier } from "../src/services/heuristic.js";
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

console.log(`\n${passed} checks passed`);
