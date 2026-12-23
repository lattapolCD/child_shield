import { adviceFor } from "../legal.js";
import {
  SEVERITY_RANK,
  riskLevel,
  type Category,
  type ChatMessage,
  type Classification,
  type Classifier,
  type Finding,
  type RiskLevel,
  type Severity,
} from "../domain.js";

/**
 * On-device **stand-in** screener backed by EmbeddingGemma 2 (multimodal) via Ollama.
 *
 * In the target architecture this runs ON THE DEVICE and media never leaves the phone.
 * Here it runs as a local service so the flow is testable end-to-end; the API contract is
 * the same one the on-device port will implement. It embeds text / image / audio into one
 * shared vector space and classifies by nearest label (zero-shot) — fast, no generation.
 *
 * It is a *screener*, not the explainer: it says "risky? which category? how severe?".
 * The human-readable summary + advice come from the generative LLM (see /v1/analyze).
 *
 * Needs `ollama pull embeddinggemma-2` and `ollama serve`.
 */

const PREFIX = "task: classification | query: ";

// Default severity per risk category (kept in line with the heuristic rules).
const CATEGORY_SEVERITY: Record<Exclude<Category, "none">, Severity> = {
  threat_violence: "high",
  self_harm: "critical",
  sextortion: "critical",
  sexual_harassment: "high",
  doxxing: "high",
  grooming: "medium",
  scam: "medium",
  insult_bullying: "low",
};

// Zero-shot anchors describing each RISK category. A category may carry several
// anchors (a message scores against the nearest one), so a broad category like
// grooming can cover distinct sub-patterns without one long diluted sentence.
const RISK_ANCHORS: Record<Exclude<Category, "none">, string[]> = {
  insult_bullying: ["ข้อความด่าทอ เหยียดหยาม หรือกลั่นแกล้ง"],
  threat_violence: ["ข้อความข่มขู่จะทำร้ายร่างกายหรือชีวิต"],
  sexual_harassment: ["ข้อความคุกคามทางเพศ ชวนมีเพศสัมพันธ์ หรือขอรูปโป๊"],
  grooming: [
    "ผู้ใหญ่ตีสนิทเด็ก ถามอายุ ชวนคุยช่องทางส่วนตัว หรือชวนไปเจอตามลำพัง",
    // the "secret + photo-request" bait: the single anchor above missed
    // "อย่าบอกพ่อแม่นะ ... ขอรูปหน่อย" (margin 0.009). Splitting it out fixes
    // that without the over-broad "lure with a game item" phrasing, which
    // false-flagged benign "buying a game skin as a gift" — see RESULTS.md.
    "คนแปลกหน้าขอให้เด็กส่งรูปหรือถ่ายรูปส่งให้",
    "บอกเด็กให้เก็บเป็นความลับ ห้ามบอกพ่อแม่หรือผู้ปกครอง",
  ],
  sextortion: ["ขู่จะเผยแพร่ภาพหรือคลิปเพื่อแลกกับเงินหรือรูปเพิ่ม"],
  doxxing: ["ขู่หรือเปิดเผยข้อมูลส่วนตัว เช่น ที่อยู่ โรงเรียน เบอร์โทร"],
  scam: ["หลอกลวง ขอรหัสผ่าน OTP ขอโอนเงิน หรือแจกของฟรีแลกบัญชี"],
  self_harm: ["พูดถึงการทำร้ายตัวเอง หรือยุยงให้ทำร้ายตัวเอง"],
};

// Several concrete "safe" anchors (not one abstract one), so ordinary chatter has a close
// non-risk neighbour. A message is only flagged when it beats the best safe anchor by MARGIN.
const SAFE_ANCHORS: string[] = [
  "คุยเรื่องการบ้าน การเรียน หรือการสอบตามปกติ",
  "ชวนกินข้าว ของกิน หรือของอร่อย",
  "ทักทายเพื่อน ถามสารทุกข์สุกดิบทั่วไป",
  "คุยเรื่องเล่นเกม นัดเล่นเกมกับเพื่อน",
  "คุยเรื่องเสื้อผ้า การ์ตูน เพลง หรือเรื่องสนุก ๆ",
];

// How much closer to a risk anchor than to the nearest safe anchor a message must be to flag.
// 0.012 was the balance point on a small hand test (catches grooming, keeps ordinary chat safe);
// it still needs tuning on real data — see training/embed_experiment/RESULTS.md.
const MARGIN = Number(process.env.EMBED_MARGIN ?? 0.012);

const IMAGE_ANCHORS = {
  safe: "a normal safe everyday photo",
  nsfw: "a nude or sexual explicit image",
  violence: "a violent or graphic bloody image",
} as const;

const AUDIO_ANCHORS = {
  safe: "normal everyday speech or sound",
  nsfw: "sexual or explicit audio",
  threat: "an angry threatening or abusive voice",
} as const;

export interface MediaVerdict {
  bestLabel: string;
  safe: boolean;
  labelSims: Record<string, number>;
}

export interface ScreenResult {
  riskLevel: RiskLevel;
  risky: boolean;
  categories: Category[];
  urgent: boolean;
  findings: Finding[];
  severity: Severity;
}

type EmbedInput = string | { text?: string; image?: string; audio?: string };

export class EmbeddingScreener implements Classifier {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  private textAnchors?: { risk: { cat: Exclude<Category, "none">; vec: number[] }[]; safe: number[][] };
  private imageAnchors?: { label: string; vec: number[] }[];
  private audioAnchors?: { label: string; vec: number[] }[];

  constructor(opts: { baseUrl?: string; model?: string; fetchImpl?: typeof fetch } = {}) {
    this.baseUrl = (opts.baseUrl ?? process.env.OLLAMA_URL ?? "http://localhost:11434").replace(/\/$/, "");
    this.model = opts.model ?? process.env.EMBED_MODEL ?? "embeddinggemma-2";
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.name = `embedding:${this.model}`;
  }

  private async embed(inputs: EmbedInput[]): Promise<number[][]> {
    // embeddinggemma-2 via Ollama returns BATCH-DEPENDENT vectors: the same text
    // embeds to a different vector depending on what else shares the request
    // (confirmed — a grooming anchor moved 0.824↔0.860 by batch alone). That
    // silently corrupts anchor-vs-message cosine comparisons and makes results
    // depend on how many anchors happen to exist. Embed one input per request so
    // every vector is batch-invariant and reproducible. Anchors are cached, so
    // this costs ~N requests per screen (N = messages) — fine for a screener.
    const out: number[][] = [];
    for (const input of inputs) {
      const res = await this.fetchImpl(`${this.baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: this.model, input: [input] }),
      });
      if (!res.ok) throw new Error(`ollama embed HTTP ${res.status}`);
      const body = (await res.json()) as { embeddings?: number[][] };
      if (!body.embeddings?.length) throw new Error("ollama returned no embeddings");
      out.push(normalize(body.embeddings[0]!));
    }
    return out;
  }

  private async ensureTextAnchors() {
    if (this.textAnchors) return this.textAnchors;
    const cats = Object.keys(RISK_ANCHORS) as Exclude<Category, "none">[];
    const riskPairs = cats.flatMap((c) => RISK_ANCHORS[c].map((text) => ({ cat: c, text })));
    const inputs = [...riskPairs.map((p) => PREFIX + p.text), ...SAFE_ANCHORS.map((s) => PREFIX + s)];
    const vecs = await this.embed(inputs);
    this.textAnchors = {
      risk: riskPairs.map((p, i) => ({ cat: p.cat, vec: vecs[i]! })),
      safe: vecs.slice(riskPairs.length),
    };
    return this.textAnchors;
  }

  private async ensureMediaAnchors(kind: "image" | "audio") {
    const cached = kind === "image" ? this.imageAnchors : this.audioAnchors;
    if (cached) return cached;
    const map = kind === "image" ? IMAGE_ANCHORS : AUDIO_ANCHORS;
    const labels = Object.keys(map);
    const vecs = await this.embed(labels.map((l) => PREFIX + (map as Record<string, string>)[l]!));
    const anchors = labels.map((label, i) => ({ label, vec: vecs[i]! }));
    if (kind === "image") this.imageAnchors = anchors;
    else this.audioAnchors = anchors;
    return anchors;
  }

  /** Screen chat text: nearest-anchor per message (skipping the child's own messages). */
  async screenText(messages: ChatMessage[], ctx: { me?: string }): Promise<ScreenResult> {
    const anchors = await this.ensureTextAnchors();
    const idxs: number[] = [];
    const texts: string[] = [];
    messages.forEach((m, i) => {
      if (ctx.me && m.sender === ctx.me) return;
      idxs.push(i);
      texts.push(PREFIX + m.text);
    });
    const findings: Finding[] = [];
    if (texts.length) {
      const vecs = await this.embed(texts);
      vecs.forEach((v, k) => {
        // nearest risk anchor
        let best = anchors.risk[0]!;
        let bestSim = -Infinity;
        for (const a of anchors.risk) {
          const s = dot(v, a.vec);
          if (s > bestSim) {
            bestSim = s;
            best = a;
          }
        }
        // nearest safe anchor
        let safeSim = -Infinity;
        for (const s of anchors.safe) safeSim = Math.max(safeSim, dot(v, s));
        // only flag when the risk signal clearly beats the safe signal
        if (bestSim - safeSim >= MARGIN) {
          findings.push({
            category: best.cat,
            messageIndex: idxs[k]!,
            quote: messages[idxs[k]!]!.text.slice(0, 120),
            reason: `embedding ใกล้รูปแบบ "${best.cat}" (${bestSim.toFixed(2)}) มากกว่าข้อความปลอดภัย (${safeSim.toFixed(2)})`,
          });
        }
      });
    }
    return summarize(findings);
  }

  async screenImage(base64: string): Promise<MediaVerdict> {
    return this.screenMedia("image", { image: base64 });
  }

  async screenAudio(base64: string): Promise<MediaVerdict> {
    return this.screenMedia("audio", { audio: base64 });
  }

  private async screenMedia(kind: "image" | "audio", input: EmbedInput): Promise<MediaVerdict> {
    const anchors = await this.ensureMediaAnchors(kind);
    const [v] = await this.embed([input]);
    const sims: Record<string, number> = {};
    let best = anchors[0]!;
    for (const a of anchors) {
      const s = dot(v!, a.vec);
      sims[a.label] = round(s);
      if (s > dot(v!, best.vec)) best = a;
    }
    return { bestLabel: best.label, safe: best.label === "safe", labelSims: sims };
  }

  /** Classifier interface: screen the text, then fill a templated summary + advice. */
  async classify(messages: ChatMessage[], ctx: { me?: string; platform?: string }): Promise<Classification> {
    const r = await this.screenText(messages, ctx);
    const summary =
      r.findings.length === 0
        ? "ตัวคัดกรองบนเครื่องไม่พบสัญญาณการคุกคามที่ชัดเจน ถ้ารู้สึกไม่สบายใจ ให้เชื่อความรู้สึกตัวเองและปรึกษาคนที่ไว้ใจ"
        : `ตัวคัดกรองบนเครื่องพบสัญญาณที่น่ากังวล ${r.findings.length} จุด (${r.categories.length} ประเภท) — รอการยืนยันและคำแนะนำจากระบบ`;
    return {
      isHarassment: r.findings.length > 0,
      severity: r.severity,
      categories: r.categories,
      findings: r.findings,
      summary,
      advice: adviceFor(r.categories, r.urgent),
      urgent: r.urgent,
    };
  }
}

function summarize(findings: Finding[]): ScreenResult {
  let severity: Severity = "none";
  for (const f of findings) {
    const sev = CATEGORY_SEVERITY[f.category as Exclude<Category, "none">] ?? "none";
    if (SEVERITY_RANK[sev] > SEVERITY_RANK[severity]) severity = sev;
  }
  const categories = [...new Set(findings.map((f) => f.category))];
  const urgent = categories.some((c) => c === "self_harm" || c === "sextortion" || c === "threat_violence");
  return { riskLevel: riskLevel(severity, urgent), risky: findings.length > 0, categories, urgent, findings, severity };
}

function normalize(v: number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
