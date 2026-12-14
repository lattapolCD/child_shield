// Single-page UI served at GET /. Kept inline so the server has no static-file setup.
// All server data is inserted with textContent, never innerHTML, since it echoes chat text.
export const UI_HTML = `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ตรวจแชท: ฉันกำลังถูกคุกคามไหม</title>
<style>
  :root { --bg:#f7f7f5; --card:#fff; --ink:#1d1d1f; --muted:#6b6b70; --line:#e3e3e0; --accent:#2f5bd3;
          --low:#8a6d00; --med:#b65a00; --high:#c0362c; --crit:#8e1b5c; --ok:#2e7d4f; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#17181a; --card:#212225; --ink:#ececec; --muted:#a0a0a6; --line:#34353a; --accent:#7b9cff;
            --low:#e0c14a; --med:#ff9d4a; --high:#ff6b5e; --crit:#ff6fb5; --ok:#5ccf8e; }
  }
  * { box-sizing: border-box; }
  body { margin:0; font: 16px/1.6 "Sarabun","Noto Sans Thai",system-ui,sans-serif; background:var(--bg); color:var(--ink); }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 1.6rem; margin: 0 0 4px; }
  .sub { color: var(--muted); margin: 0 0 24px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px; margin-bottom:16px; }
  label { display:block; font-weight:600; margin-bottom:6px; }
  input, select, textarea { width:100%; font:inherit; color:inherit; background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:10px 12px; }
  textarea { min-height: 200px; resize: vertical; }
  .row { display:grid; grid-template-columns: 1fr 1fr; gap:12px; margin-bottom:12px; }
  .hint { color:var(--muted); font-size:.9rem; margin:6px 0 0; }
  button { font:inherit; font-weight:600; border:0; border-radius:8px; padding:10px 18px; background:var(--accent); color:#fff; cursor:pointer; }
  button.ghost { background:transparent; color:var(--accent); border:1px solid var(--line); }
  button:disabled { opacity:.6; cursor:wait; }
  .actions { display:flex; gap:8px; margin-top:12px; flex-wrap:wrap; }
  .badge { display:inline-block; font-weight:700; padding:2px 10px; border-radius:999px; border:2px solid currentColor; }
  .sev-none { color:var(--ok); } .sev-low { color:var(--low); } .sev-medium { color:var(--med); }
  .sev-high { color:var(--high); } .sev-critical { color:var(--crit); }
  .urgent { border-color: var(--high); border-width:2px; }
  .urgent h2 { color: var(--high); }
  h2 { font-size:1.1rem; margin:0 0 10px; }
  ul { margin:0; padding-left: 1.2em; }
  .finding { border-left:3px solid var(--line); padding:4px 0 4px 12px; margin:10px 0; }
  .quote { font-style: italic; }
  .meta { color:var(--muted); font-size:.85rem; word-break: break-all; }
  .err { color: var(--high); }
  [hidden] { display:none !important; }
</style>
</head>
<body>
<main>
  <h1>ตรวจแชท: ฉันกำลังถูกคุกคามไหม</h1>
  <p class="sub">วางข้อความจากแชท เกม หรือโซเชียล ระบบจะช่วยดูว่ามีการคุกคามหรือไม่ และควรทำอะไรต่อ ระบบไม่เก็บข้อความของคุณไว้</p>

  <form class="card" id="form">
    <div class="row">
      <div>
        <label for="me">ชื่อของคุณในแชท</label>
        <input id="me" placeholder="เช่น mint_01" maxlength="100">
      </div>
      <div>
        <label for="platform">แพลตฟอร์ม</label>
        <select id="platform">
          <option value="">ไม่ระบุ</option>
          <option>Discord</option><option>LINE</option><option>Facebook / Messenger</option>
          <option>Instagram</option><option>TikTok</option><option>ROV / เกมมือถือ</option>
          <option>Roblox</option><option>Free Fire</option><option>อื่นๆ</option>
        </select>
      </div>
    </div>
    <label for="chat">ข้อความในแชท</label>
    <textarea id="chat" required placeholder="ใส่บรรทัดละข้อความ ในรูปแบบ ชื่อ: ข้อความ&#10;เช่น&#10;darkking99: น้องอายุเท่าไหร่ครับ&#10;mint_01: 13 ค่ะ&#10;darkking99: เดี๋ยวพี่ให้เพชร แต่อย่าบอกแม่นะ"></textarea>
    <p class="hint">บรรทัดที่ไม่มีชื่อนำหน้า จะต่อกับข้อความก่อนหน้า</p>
    <div class="actions">
      <button type="submit" id="go">ตรวจข้อความ</button>
      <button type="button" class="ghost" id="sample">ลองตัวอย่าง</button>
    </div>
    <p class="err" id="error" hidden></p>
  </form>

  <section id="result" hidden>
    <div class="card" id="summaryCard">
      <h2>ผลการตรวจ <span class="badge" id="sev"></span></h2>
      <p id="summary"></p>
      <p class="meta" id="classifier"></p>
    </div>
    <div class="card" id="findingsCard"><h2>ข้อความที่น่ากังวล</h2><div id="findings"></div></div>
    <div class="card"><h2>สิ่งที่ควรทำต่อ</h2><ul id="advice"></ul></div>
    <div class="card" id="lawsCard"><h2>กฎหมายที่อาจเกี่ยวข้อง</h2><div id="laws"></div><p class="meta" id="disclaimer"></p></div>
    <div class="card"><h2>ช่องทางขอความช่วยเหลือ</h2><ul id="help"></ul></div>
    <div class="card">
      <h2>หลักฐาน</h2>
      <p class="meta" id="evidence"></p>
      <div class="actions"><button type="button" class="ghost" id="download">ดาวน์โหลดรายงาน (JSON)</button></div>
      <p class="hint">เก็บไฟล์นี้ไว้คู่กับภาพแคปหน้าจอ ค่า SHA-256 ช่วยยืนยันว่าข้อความในรายงานไม่ถูกแก้ไขภายหลัง</p>
    </div>
  </section>
</main>
<script>
const SEV = { none: "ไม่พบ", low: "ต่ำ", medium: "ปานกลาง", high: "สูง", critical: "วิกฤต" };
const CAT = { none: "ไม่พบ", insult_bullying: "ด่าทอ / กลั่นแกล้ง", threat_violence: "ข่มขู่ทำร้าย",
  sexual_harassment: "คุกคามทางเพศ", grooming: "ตีสนิทหวังผล (grooming)", sextortion: "แบล็กเมล์ด้วยภาพ",
  doxxing: "เปิดเผยข้อมูลส่วนตัว", scam: "หลอกลวง", self_harm: "เสี่ยงทำร้ายตัวเอง" };
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
let last = null;

$("sample").onclick = () => {
  $("me").value = "mint_01"; $("platform").value = "Roblox";
  $("chat").value = "darkking99: น้องเล่นเก่งจัง อายุเท่าไหร่ครับ\\nmint_01: 13 ค่ะ\\ndarkking99: เดี๋ยวพี่ให้ robux นะ แต่อย่าบอกแม่นะ เป็นความลับของเรา\\ndarkking99: ไปคุยทางไลน์กันดีกว่า\\nmint_01: ไม่เอาค่ะ\\ndarkking99: ถ้าไม่ไป พี่จะแฉรูปที่น้องส่งมาให้ทุกคนดู";
};

$("form").onsubmit = async (ev) => {
  ev.preventDefault();
  $("error").hidden = true; $("go").disabled = true; $("go").textContent = "กำลังตรวจ...";
  try {
    const body = { rawText: $("chat").value };
    if ($("me").value.trim()) body.me = $("me").value.trim();
    if ($("platform").value) body.platform = $("platform").value;
    const res = await fetch("/v1/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "เกิดข้อผิดพลาด");
    last = data; render(data);
  } catch (e) {
    $("error").textContent = "ตรวจไม่สำเร็จ: " + e.message; $("error").hidden = false;
  } finally {
    $("go").disabled = false; $("go").textContent = "ตรวจข้อความ";
  }
};

function render(d) {
  const a = d.analysis;
  $("sev").textContent = SEV[a.severity] || a.severity;
  $("sev").className = "badge sev-" + a.severity;
  $("summaryCard").classList.toggle("urgent", a.urgent);
  $("summary").textContent = (a.urgent ? "⚠️ อาจมีอันตรายเร่งด่วน  " : "") + a.summary;
  $("classifier").textContent = "ตรวจโดย " + d.classifier + (d.degraded ? " (ระบบ AI ใช้ไม่ได้ จึงใช้ตัวกรองคำสำคัญแทน ผลอาจไม่ครบ)" : "");

  const f = $("findings"); f.replaceChildren();
  $("findingsCard").hidden = a.findings.length === 0;
  for (const x of a.findings) {
    const m = d.messages[x.messageIndex];
    const box = el("div", null, "finding");
    box.append(el("strong", CAT[x.category] || x.category));
    if (m) box.append(el("div", m.sender + ": " + m.text, "quote"));
    box.append(el("div", x.reason, "meta"));
    f.append(box);
  }

  const adv = $("advice"); adv.replaceChildren(...a.advice.map((t) => el("li", t)));

  const laws = $("laws"); laws.replaceChildren();
  $("lawsCard").hidden = d.laws.length === 0;
  for (const g of d.laws) {
    laws.append(el("strong", CAT[g.category] || g.category));
    const ul = el("ul"); for (const r of g.refs) ul.append(el("li", r.law + ": " + r.note));
    laws.append(ul);
  }
  $("disclaimer").textContent = d.disclaimer;

  $("help").replaceChildren(...d.help.map((h) => el("li", h.name + ": " + h.contact)));
  $("evidence").textContent = "ตรวจเมื่อ " + new Date(d.evidence.analyzedAt).toLocaleString("th-TH") + " · " + d.evidence.messageCount + " ข้อความ · SHA-256 " + d.evidence.sha256;

  $("result").hidden = false;
  $("result").scrollIntoView({ behavior: "smooth" });
}

$("download").onclick = () => {
  if (!last) return;
  const blob = new Blob([JSON.stringify(last, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "chat-report-" + last.evidence.analyzedAt.replace(/[:.]/g, "-") + ".json";
  a.click(); URL.revokeObjectURL(a.href);
};
</script>
</body>
</html>`;
