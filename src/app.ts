import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  AnalyzeRequest,
  parseRawChat,
  riskAction,
  riskLevel,
  ScreenRequest,
  type ChatMessage,
  type Classification,
  type Classifier,
} from "./domain.js";
import { HELP_CHANNELS, LEGAL_DISCLAIMER, lawsFor } from "./legal.js";
import type { EmbeddingScreener } from "./services/embedding.js";
import { EventStore, SafetyEvent } from "./services/events.js";
import { HeuristicClassifier } from "./services/heuristic.js";
import type { VisionTranscriber } from "./services/vision.js";
import type { VisionClassifier } from "./services/vision-local.js";
import { UI_HTML } from "./ui.js";

/** SHA-256 over the exact messages analyzed, so a saved copy can later be shown to be unchanged. */
export async function evidenceHash(messages: ChatMessage[], analyzedAt: string): Promise<string> {
  const canonical = JSON.stringify({
    analyzedAt,
    messages: messages.map((m) => [m.time ?? null, m.sender, m.text]),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function createApp(deps: {
  classifier: Classifier;
  fallback?: Classifier;
  transcriber?: VisionTranscriber;
  /** One-step image analysis (VLM). Tried first for /v1/analyze-image; transcriber is the fallback. */
  vision?: VisionClassifier;
  screener?: EmbeddingScreener;
  events?: EventStore;
}) {
  const fallback = deps.fallback ?? new HeuristicClassifier();
  const events = deps.events ?? new EventStore();
  const app = new Hono();

  /** Shared pipeline: classify (with fallback), then build the full response body. */
  async function respond(
    c: Context,
    messages: ChatMessage[],
    ctx: { me?: string; platform?: string },
    extra: object = {},
    precomputed?: { analysis: Classification; used: string },
  ) {
    let used: { name: string } = deps.classifier;
    let degraded = false;
    let analysis: Classification;
    if (precomputed) {
      analysis = precomputed.analysis;
      used = { name: precomputed.used };
    } else try {
      analysis = await deps.classifier.classify(messages, ctx);
    } catch (err) {
      // Never fail the user: fall back to the offline rules. Log the error, never the chat text.
      console.error(`[analyze] ${deps.classifier.name} failed, using ${fallback.name}:`, (err as Error).message);
      used = fallback;
      degraded = deps.classifier !== fallback;
      analysis = await fallback.classify(messages, ctx);
    }

    const analyzedAt = new Date().toISOString();
    const level = riskLevel(analysis.severity, analysis.urgent);
    return c.json({
      classifier: used.name,
      degraded,
      riskLevel: level,
      action: riskAction(level),
      analysis,
      laws: lawsFor(analysis.categories),
      help: HELP_CHANNELS,
      disclaimer: LEGAL_DISCLAIMER,
      evidence: { analyzedAt, sha256: await evidenceHash(messages, analyzedAt), messageCount: messages.length },
      messages,
      ...extra,
    });
  }

  app.get("/", (c) => c.html(UI_HTML));
  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      classifier: deps.classifier.name,
      imageAnalysis: Boolean(deps.vision || deps.transcriber),
      vision: deps.vision?.name ?? null,
      screener: deps.screener?.name ?? null,
    }),
  );

  app.post(
    "/v1/analyze",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "body too large" }, 413) }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "invalid JSON" }, 400);
      }
      const parsed = AnalyzeRequest.safeParse(body);
      if (!parsed.success) return c.json({ error: "invalid request", issues: parsed.error.issues }, 400);
      const req = parsed.data;

      const messages = req.messages ?? parseRawChat(req.rawText!);
      if (messages.length === 0) return c.json({ error: "no messages found" }, 400);
      return respond(c, messages, { me: req.me, platform: req.platform });
    },
  );

  // Analyze a screenshot of a chat. Send multipart/form-data with a file field "image"
  // (png/jpeg/webp/gif) and optional text fields "me" and "platform".
  app.post(
    "/v1/analyze-image",
    bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: "image too large (max 8MB)" }, 413) }),
    async (c) => {
      if (!deps.vision && !deps.transcriber) {
        return c.json({ error: "image analysis is off; set IMAGE_OCR (tesseract, claude or qwen-vl)" }, 501);
      }
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: "expected multipart/form-data with an 'image' file" }, 400);
      }
      const file = form.get("image");
      if (!(file instanceof File)) return c.json({ error: "missing 'image' file field" }, 400);
      if (!IMAGE_TYPES.has(file.type)) {
        return c.json({ error: `unsupported image type: ${file.type || "unknown"}` }, 415);
      }
      const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
      const me = (form.get("me") as string) || undefined;
      const platform = (form.get("platform") as string) || undefined;

      // One step: the vision model reads the screenshot and judges it in a single call.
      if (deps.vision) {
        const t0 = Date.now();
        try {
          const { messages, analysis } = await deps.vision.analyzeImage(base64, file.type, { me, platform });
          if (messages.length === 0) return c.json({ error: "no chat text found in the image" }, 422);
          return respond(c, messages, { me, platform }, { source: "image", latencyMs: Date.now() - t0 }, {
            analysis,
            used: deps.vision.name,
          });
        } catch (err) {
          console.error(`[analyze-image] ${deps.vision.name} failed:`, (err as Error).message);
          if (!deps.transcriber) return c.json({ error: "could not analyze the image" }, 502);
        }
      }

      let messages: ChatMessage[];
      try {
        messages = await deps.transcriber!.transcribe(base64, file.type);
      } catch (err) {
        console.error(`[analyze-image] transcription failed:`, (err as Error).message);
        return c.json({ error: "could not read the image" }, 502);
      }
      if (messages.length === 0) return c.json({ error: "no chat text found in the image" }, 422);
      return respond(c, messages, { me, platform }, { source: "image" });
    },
  );

  // The on-device screener stand-in (tier 1b): embed text/image/audio and return ONLY a verdict.
  // Nothing is stored, no LLM is called, and the media is held in memory for the model call only.
  app.post(
    "/v1/screen",
    bodyLimit({ maxSize: 16 * 1024 * 1024, onError: (c) => c.json({ error: "body too large (max 16MB)" }, 413) }),
    async (c) => {
      if (!deps.screener) {
        return c.json({ error: "screening is off; start the server with the embedding model available" }, 501);
      }
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "invalid JSON" }, 400);
      }
      const parsed = ScreenRequest.safeParse(body);
      if (!parsed.success) return c.json({ error: "invalid request", issues: parsed.error.issues }, 400);
      const req = parsed.data;

      const t0 = Date.now();
      const modalities: Record<string, unknown> = {};
      let level = 0;
      try {
        if (req.messages?.length || req.rawText) {
          const messages = req.messages ?? parseRawChat(req.rawText!);
          const r = await deps.screener.screenText(messages, { me: req.me });
          modalities.text = {
            riskLevel: r.riskLevel,
            risky: r.risky,
            categories: r.categories,
            urgent: r.urgent,
            findings: r.findings,
          };
          level = Math.max(level, r.riskLevel);
        }
        if (req.image) {
          const v = await deps.screener.screenImage(req.image);
          modalities.image = v;
          if (!v.safe) level = 3;
        }
        if (req.audio) {
          const v = await deps.screener.screenAudio(req.audio);
          modalities.audio = v;
          if (!v.safe) level = Math.max(level, 3);
        }
      } catch (err) {
        console.error("[screen] embedding failed:", (err as Error).message);
        return c.json({ error: "screening model unavailable" }, 502);
      }

      return c.json({
        riskLevel: level,
        risky: level >= 2,
        action: riskAction(level as 0 | 1 | 2 | 3),
        platform: req.platform,
        modalities,
        ms: Date.now() - t0,
      });
    },
  );

  // The metadata-only event store (the "server" box). It accepts and returns NO chat text or media.
  app.post("/v1/events", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const parsed = SafetyEvent.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid event", issues: parsed.error.issues }, 400);
    return c.json({ ok: true, event: events.add(parsed.data) }, 201);
  });

  app.get("/v1/events", (c) => {
    const limit = Math.min(Number(c.req.query("limit") ?? 100) || 100, 500);
    return c.json({ events: events.list(limit) });
  });

  return app;
}
