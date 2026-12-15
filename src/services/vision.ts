import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";
import type { ChatMessage } from "../domain.js";

/** Reads chat text out of a screenshot. The image never leaves the server beyond the model call. */
export interface VisionTranscriber {
  /** base64 image data (no data: prefix) + its media type, e.g. "image/png". */
  transcribe(base64: string, mediaType: string): Promise<ChatMessage[]>;
}

const TranscriptSchema = z.object({
  messages: z.array(
    z.object({
      sender: z.string(),
      text: z.string(),
    }),
  ),
});

const SYSTEM = `คุณถอดข้อความแชทจากภาพหน้าจอ ให้ถอดเฉพาะข้อความสนทนาตามลำดับบนลงล่าง
- ใส่ชื่อผู้ส่งถ้าเห็น ถ้าไม่เห็นชื่อให้ใช้ "ไม่ทราบ"
- ข้ามปุ่ม เมนู เวลา ตัวเลขคะแนน หรือ UI ที่ไม่ใช่ข้อความสนทนา
- ถอดตามที่เห็นจริง ไม่ต้องแก้ ไม่ต้องตีความ ไม่ต้องเซ็นเซอร์
- ถ้าไม่มีข้อความแชทในภาพ ให้คืน messages เป็นลิสต์ว่าง`;

export class ClaudeVisionTranscriber implements VisionTranscriber {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: { client?: Anthropic; model?: string } = {}) {
    this.client = opts.client ?? new Anthropic();
    this.model = opts.model ?? process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
  }

  async transcribe(base64: string, mediaType: string): Promise<ChatMessage[]> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 8000,
      output_config: { effort: "low", format: zodOutputFormat(TranscriptSchema) },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: mediaType as "image/png", data: base64 },
            },
            { type: "text", text: "ถอดข้อความแชทจากภาพนี้" },
          ],
        },
      ],
    });

    const out = response.parsed_output;
    if (!out) throw new Error(`no structured output (stop_reason=${response.stop_reason})`);
    return out.messages
      .map((m) => ({ sender: m.sender.trim() || "ไม่ทราบ", text: m.text.trim() }))
      .filter((m) => m.text.length > 0)
      .slice(0, 200);
  }
}
