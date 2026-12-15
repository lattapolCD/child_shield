import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { ChatMessage, Classification, Classifier } from "../domain.js";
import { ANALYSIS_SYSTEM, buildUserPrompt, finalize, OutputSchema } from "./analysis-schema.js";

const DEFAULT_MODEL = "claude-opus-5-5";

export class ClaudeClassifier implements Classifier {
  readonly name: string;
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: { client?: Anthropic; model?: string } = {}) {
    this.client = opts.client ?? new Anthropic();
    this.model = opts.model ?? process.env.CLAUDE_MODEL ?? DEFAULT_MODEL;
    this.name = `claude:${this.model}`;
  }

  async classify(messages: ChatMessage[], ctx: { me?: string; platform?: string }): Promise<Classification> {
    const response = await this.client.beta.messages.parse({
      model: this.model,
      max_tokens: 16000,
      // A refusal on the primary model is retried server-side on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: zodOutputFormat(OutputSchema) },
      system: ANALYSIS_SYSTEM,
      messages: [{ role: "user", content: buildUserPrompt(messages, ctx) }],
    });

    if (response.stop_reason === "refusal") {
      throw new Error(`model refused: ${response.stop_details?.category ?? "unknown"}`);
    }
    const out = response.parsed_output;
    if (!out) throw new Error(`no structured output (stop_reason=${response.stop_reason})`);
    return finalize(out, messages.length);
  }
}
