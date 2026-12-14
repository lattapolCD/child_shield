// Offline checks: no API key or network needed.
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { parseRawChat, type Classifier } from "../src/domain.js";
import { HeuristicClassifier } from "../src/services/heuristic.js";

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

console.log(`\n${passed} checks passed`);
