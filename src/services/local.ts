import * as z from "zod/v4";
import type { ChatMessage, Classification, Classifier } from "../domain.js";
import { ANALYSIS_SYSTEM, buildUserPrompt, finalize, OutputSchema } from "./analysis-schema.js";

/**
 * Classifier backed by a local model served by Ollama. No API credits.
 * Default model is `chatguard-qwen`, the fine-tuned build created from training/Modelfile
 * (`ollama create chatguard-qwen -f training/Modelfile`). Start `ollama serve`, then run the
 * backend with CLASSIFIER=qwen. Override the model with OLLAMA_MODEL (e.g. qwen2.5:3b).
 *
 * Uses Ollama's structured-output `format` (a JSON schema) so the model returns our exact shape.
 * On any error it throws, so the app falls back to the offline keyword rules.
 */
export class LocalClassifier implements Classifier {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;
  private readonly jsonSchema: unknown;

  constructor(opts: { baseUrl?: string; model?: string; fetchImpl?: typeof fetch } = {}) {
    this.baseUrl = (opts.baseUrl ?? process.env.OLLAMA_URL ?? "http://localhost:11434").replace(/\/$/, "");
    this.model = opts.model ?? process.env.OLLAMA_MODEL ?? "chatguard-qwen";
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.name = `local:${this.model}`;
    this.jsonSchema = z.toJSONSchema(OutputSchema);
  }

  async classify(messages: ChatMessage[], ctx: { me?: string; platform?: string }): Promise<Classification> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: this.jsonSchema, // structured output: forces our schema
        options: { temperature: 0 },
        messages: [
          { role: "system", content: ANALYSIS_SYSTEM },
          { role: "user", content: buildUserPrompt(messages, ctx) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);

    const body = (await res.json()) as { message?: { content?: string } };
    const content = body.message?.content;
    if (!content) throw new Error("ollama returned no content");

    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      throw new Error("ollama output was not valid JSON");
    }
    const parsed = OutputSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`ollama output did not match schema: ${parsed.error.issues[0]?.message}`);
    return finalize(parsed.data, messages.length);
  }
}
