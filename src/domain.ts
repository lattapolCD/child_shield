import { z } from "zod";

/** Threat categories the analyzer can report. Keep in sync with legal.ts. */
export const CATEGORIES = [
  "none",
  "insult_bullying", // ด่าทอ เหยียด กลั่นแกล้ง
  "threat_violence", // ข่มขู่จะทำร้าย
  "sexual_harassment", // คุกคามทางเพศ
  "grooming", // ผู้ใหญ่ตีสนิทเด็กเพื่อหวังผลทางเพศ
  "sextortion", // แบล็กเมล์ด้วยภาพ/คลิป
  "doxxing", // ขู่หรือเปิดเผยข้อมูลส่วนตัว
  "scam", // หลอกลวง ขอเงิน ขอรหัส
  "self_harm", // ผู้ใช้หรือคู่สนทนาเสี่ยงทำร้ายตัวเอง
] as const;
export type Category = (typeof CATEGORIES)[number];

export const SEVERITIES = ["none", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const ChatMessage = z
  .object({
    sender: z.string().trim().min(1).max(100),
    text: z.string().trim().min(1).max(4000),
    time: z.string().max(64).optional(),
  })
  .strict();
export type ChatMessage = z.infer<typeof ChatMessage>;

/**
 * Either structured messages, or raw pasted chat text ("ชื่อ: ข้อความ" per line).
 * `me` is the name the user goes by in the chat, so the analyzer knows who is the possible victim.
 */
export const AnalyzeRequest = z
  .object({
    me: z.string().trim().max(100).optional(),
    platform: z.string().trim().max(50).optional(),
    messages: z.array(ChatMessage).min(1).max(200).optional(),
    rawText: z.string().trim().min(1).max(20000).optional(),
  })
  .strict()
  .refine((r) => Boolean(r.messages) !== Boolean(r.rawText), {
    message: "send exactly one of messages or rawText",
  });
export type AnalyzeRequest = z.infer<typeof AnalyzeRequest>;

/**
 * Request for the on-device *screener* stand-in (/v1/screen): any mix of chat text, one image,
 * and one audio clip (both base64, no `data:` prefix). Returns only a verdict — nothing is stored.
 */
export const ScreenRequest = z
  .object({
    me: z.string().trim().max(100).optional(),
    platform: z.string().trim().max(50).optional(),
    messages: z.array(ChatMessage).max(200).optional(),
    rawText: z.string().trim().max(20000).optional(),
    image: z.string().max(12_000_000).optional(),
    audio: z.string().max(12_000_000).optional(),
  })
  .strict()
  .refine((r) => Boolean(r.messages?.length || r.rawText || r.image || r.audio), {
    message: "send at least one of messages, rawText, image or audio",
  });
export type ScreenRequest = z.infer<typeof ScreenRequest>;

export interface Finding {
  category: Category;
  /** Index into the normalized messages array. */
  messageIndex: number;
  quote: string;
  reason: string;
}

export interface Classification {
  isHarassment: boolean;
  severity: Severity;
  categories: Category[];
  findings: Finding[];
  /** Short explanation for the user, in Thai. */
  summary: string;
  /** Concrete next steps, in Thai. */
  advice: string[];
  /** True when there is immediate danger (violence, self-harm, a child at risk). */
  urgent: boolean;
}

export interface Classifier {
  readonly name: string;
  classify(messages: ChatMessage[], ctx: { me?: string; platform?: string }): Promise<Classification>;
}

/** Parse "name: text" lines; a line without a name continues the previous message. */
export function parseRawChat(raw: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(?:\[?([0-9:./ -]{4,20})\]?\s+)?([^:：]{1,40})[:：]\s*(.+)$/);
    if (m) {
      out.push({ time: m[1]?.trim(), sender: m[2]!.trim(), text: m[3]!.trim() });
    } else if (out.length > 0) {
      out[out.length - 1]!.text += "\n" + trimmed;
    } else {
      out.push({ sender: "ไม่ทราบ", text: trimmed });
    }
  }
  return out.slice(0, 200);
}

export const SEVERITY_RANK: Record<Severity, number> = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** Risk level 0-3 the device app acts on. 0-1 -> aggregate into a digest; 2-3 -> alert the child now. */
export type RiskLevel = 0 | 1 | 2 | 3;

export function riskLevel(severity: Severity, urgent: boolean): RiskLevel {
  if (urgent || severity === "critical" || severity === "high") return 3;
  if (severity === "medium") return 2;
  if (severity === "low") return 1;
  return 0;
}

export function riskAction(level: RiskLevel): "summarize" | "alert" {
  return level <= 1 ? "summarize" : "alert";
}
