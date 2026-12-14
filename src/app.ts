import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AnalyzeRequest, parseRawChat, riskAction, riskLevel, type ChatMessage, type Classifier } from "./domain.js";
import { HELP_CHANNELS, LEGAL_DISCLAIMER, lawsFor } from "./legal.js";
import { HeuristicClassifier } from "./services/heuristic.js";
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

export function createApp(deps: { classifier: Classifier; fallback?: Classifier }) {
  const fallback = deps.fallback ?? new HeuristicClassifier();
  const app = new Hono();

  app.get("/", (c) => c.html(UI_HTML));
  app.get("/healthz", (c) => c.json({ ok: true, classifier: deps.classifier.name }));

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
      const ctx = { me: req.me, platform: req.platform };

      let used = deps.classifier;
      let degraded = false;
      let analysis;
      try {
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
      });
    },
  );

  return app;
}
