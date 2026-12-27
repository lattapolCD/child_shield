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
import { GuardianRegistry } from "./services/guardians.js";
import { NonceCache, SlidingWindow, isFresh } from "./services/ratelimit.js";
import {
  RobloxChatBatch,
  conversationIdFor,
  rateKeyFor,
  toChatMessages,
  verifyIngestToken,
} from "./services/roblox.js";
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
  /** Shared secret a Roblox experience sends as x-ingest-token. Unset = /v1/roblox/chat is off. */
  robloxToken?: string;
  /** Secret the guardian app sends as x-guardian-token to read events. Unset = GET /v1/events is open. */
  guardianToken?: string;
  /** Per-guardian tokens scoped to childIds. When configured it replaces guardianToken entirely. */
  guardians?: GuardianRegistry;
  /** Secret a device sends as x-device-token to POST events. Unset = POST /v1/events is open. */
  deviceToken?: string;
  /** Batches per minute per game server instance, and across all of them. */
  robloxLimits?: { perServerPerMin?: number; globalPerMin?: number; maxSkewSec?: number };
}) {
  const fallback = deps.fallback ?? new HeuristicClassifier();
  const events = deps.events ?? new EventStore();
  const app = new Hono();

  // Ingest guards. Per-process only — see services/ratelimit.ts before running more than one replica.
  const limits = {
    perServerPerMin: deps.robloxLimits?.perServerPerMin ?? Number(process.env.ROBLOX_RATE_PER_MIN ?? 12),
    globalPerMin: deps.robloxLimits?.globalPerMin ?? Number(process.env.ROBLOX_GLOBAL_PER_MIN ?? 600),
    maxSkewSec: deps.robloxLimits?.maxSkewSec ?? Number(process.env.ROBLOX_MAX_SKEW_SEC ?? 300),
  };
  const perServerLimit = new SlidingWindow(limits.perServerPerMin);
  const globalLimit = new SlidingWindow(limits.globalPerMin);
  const nonces = new NonceCache();

  // Who may read which child's events. Throws on malformed config rather than starting up unscoped.
  const guardians = deps.guardians ?? GuardianRegistry.fromEnv();
  const legacyGuardianToken = deps.guardianToken ?? process.env.GUARDIAN_TOKEN;
  if (guardians.configured && legacyGuardianToken) {
    // Honouring both would hand one token every child again, which is the thing the registry fixes.
    console.warn("[events] GUARDIANS is configured, so GUARDIAN_TOKEN is ignored (it reads every child)");
  }
  if (!guardians.configured && !legacyGuardianToken) {
    console.warn("[events] GET /v1/events is unauthenticated: set GUARDIANS (or GUARDIAN_TOKEN) before exposing it");
  }

  /** Classify with the offline rules as a safety net. Shared by every endpoint that judges text. */
  async function classifyWithFallback(messages: ChatMessage[], ctx: { me?: string; platform?: string }) {
    try {
      return { analysis: await deps.classifier.classify(messages, ctx), used: deps.classifier, degraded: false };
    } catch (err) {
      // Never fail the caller: fall back to the offline rules. Log the error, never the chat text.
      console.error(`[analyze] ${deps.classifier.name} failed, using ${fallback.name}:`, (err as Error).message);
      return {
        analysis: await fallback.classify(messages, ctx),
        used: fallback,
        degraded: deps.classifier !== fallback,
      };
    }
  }

  /** Shared pipeline: classify (with fallback), then build the full response body. */
  async function respond(
    c: Context,
    messages: ChatMessage[],
    ctx: { me?: string; platform?: string },
    extra: object = {},
    precomputed?: { analysis: Classification; used: string },
  ) {
    let used: { name: string };
    let degraded = false;
    let analysis: Classification;
    if (precomputed) {
      analysis = precomputed.analysis;
      used = { name: precomputed.used };
    } else {
      const r = await classifyWithFallback(messages, ctx);
      analysis = r.analysis;
      used = r.used;
      degraded = r.degraded;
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

  // Chat captured by a server script in a Roblox experience you control (see roblox/README.md).
  // There is no Roblox API that returns chat from someone else's experience, so this is the only
  // non-screen source of exact chat text. Auth is a shared secret; the text is classified and dropped.
  app.post(
    "/v1/roblox/chat",
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "body too large" }, 413) }),
    async (c) => {
      const expected = deps.robloxToken ?? process.env.ROBLOX_INGEST_TOKEN;
      if (!expected) {
        return c.json({ error: "roblox ingest is off; set ROBLOX_INGEST_TOKEN" }, 503);
      }
      if (!verifyIngestToken(c.req.header("x-ingest-token"), expected)) {
        return c.json({ error: "unauthorized" }, 401);
      }

      // Cheap global cap first, before parsing a body that may be 64KB of nothing.
      const globalTake = globalLimit.take("global");
      if (!globalTake.ok) {
        c.header("Retry-After", String(globalTake.retryAfterSec));
        return c.json({ error: "ingest is over its global rate limit" }, 429);
      }

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "invalid JSON" }, 400);
      }
      const parsed = RobloxChatBatch.safeParse(body);
      if (!parsed.success) return c.json({ error: "invalid batch", issues: parsed.error.issues }, 400);
      const batch = parsed.data;

      // Per-server limit: one noisy or misconfigured place can't drown out the others.
      const take = perServerLimit.take(rateKeyFor(batch));
      if (!take.ok) {
        c.header("Retry-After", String(take.retryAfterSec));
        return c.json({ error: "this game server is over its rate limit" }, 429);
      }

      // Replay guards. Stale first: a batch from last month should never reach the nonce cache.
      if (!isFresh(batch.sentAt, limits.maxSkewSec * 1000)) {
        return c.json({ error: "stale or unparseable sentAt" }, 400);
      }
      if (!nonces.check(batch.nonce)) {
        return c.json({ error: "duplicate batch" }, 409);
      }

      const messages = toChatMessages(batch);
      if (messages.length === 0) return c.json({ error: "no messages found" }, 400);

      const ctx = { me: batch.subject, platform: "Roblox" };
      const { analysis, used, degraded } = await classifyWithFallback(messages, ctx);
      const level = riskLevel(analysis.severity, analysis.urgent);
      const action = riskAction(level);

      // Record metadata only, and only once it is worth a guardian's attention. Never the text.
      let eventId: string | undefined;
      if (level >= 2) {
        const analyzedAt = new Date().toISOString();
        eventId = events.add({
          platform: "Roblox",
          conversationId: conversationIdFor(batch),
          childId: batch.childId,
          categories: analysis.categories,
          severity: analysis.severity,
          riskLevel: level,
          urgent: analysis.urgent,
          sha256: await evidenceHash(messages, analyzedAt),
          source: "text",
        }).id;
      }

      // The game server gets a verdict it can act on, not the legal advice meant for the guardian app.
      return c.json({
        classifier: used.name,
        degraded,
        accepted: messages.length,
        riskLevel: level,
        action,
        severity: analysis.severity,
        categories: analysis.categories,
        urgent: analysis.urgent,
        eventId,
      });
    },
  );

  // The metadata-only event store (the "server" box). It accepts and returns NO chat text or media.
  app.post("/v1/events", async (c) => {
    // Without this, anyone who can reach the port can post a fake "grooming, critical" event and it
    // lands in a parent's inbox looking exactly like a real one.
    const expectedDevice = deps.deviceToken ?? process.env.DEVICE_TOKEN;
    if (expectedDevice && !verifyIngestToken(c.req.header("x-device-token"), expectedDevice)) {
      return c.json({ error: "unauthorized" }, 401);
    }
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

  // Read side for the guardian app. Metadata only — there is no chat text in an event to leak.
  // `since` is an ISO timestamp: the app passes back the newest `at` it has, to poll incrementally.
  app.get("/v1/events", (c) => {
    const token = c.req.header("x-guardian-token");

    // Scoped mode: the token names a guardian, and that guardian sees only their own children.
    // An event with no childId belongs to no one and is returned to no one — fail closed, because
    // the alternative is showing a parent another family's alert.
    let scope: Set<string> | undefined;
    if (guardians.configured) {
      const guardian = guardians.resolve(token);
      if (!guardian) return c.json({ error: "unauthorized" }, 401);
      scope = guardian.childIds;
    } else if (legacyGuardianToken) {
      if (!verifyIngestToken(token, legacyGuardianToken)) return c.json({ error: "unauthorized" }, 401);
    }

    const limit = Math.min(Number(c.req.query("limit") ?? 100) || 100, 500);
    const since = c.req.query("since");
    // Filter before limiting, or a guardian's page can come back empty because someone else's
    // events filled the window.
    let list = events.list(500);
    if (scope) list = list.filter((e) => e.childId !== undefined && scope!.has(e.childId));
    if (since) {
      const cutoff = Date.parse(since);
      if (Number.isNaN(cutoff)) return c.json({ error: "invalid since (expected an ISO timestamp)" }, 400);
      list = list.filter((e) => Date.parse(e.at) > cutoff);
    }
    return c.json({ events: list.slice(0, limit) });
  });

  return app;
}
