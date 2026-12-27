import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as z from "zod/v4";
import { CATEGORIES, SEVERITIES } from "../domain.js";

/**
 * Metadata-only event store (the "server" box in the architecture).
 *
 * This deliberately stores NO message text and NO media — only *what kind* of risk was seen,
 * *how severe*, *when*, and a content hash for evidence integrity. The raw conversation and any
 * image/audio stay on the device. This is what keeps the server side PDPA-friendly and avoids
 * ever holding sensitive media (incl. anything that could be CSAM).
 */
export const SafetyEvent = z
  .object({
    platform: z.string().max(50).optional(),
    // An opaque id for the conversation (e.g. a hash) — NOT the chat content.
    conversationId: z.string().max(200).optional(),
    // Opaque id of the enrolled child this event belongs to. Reads are filtered by it, so an event
    // without one is visible to no scoped guardian (see services/guardians.ts). Never a name or UserId.
    childId: z.string().max(100).optional(),
    categories: z.array(z.enum(CATEGORIES)).max(16),
    severity: z.enum(SEVERITIES),
    riskLevel: z.number().int().min(0).max(3),
    urgent: z.boolean(),
    // SHA-256 of the evidence kept on the device, so it can later be shown unchanged.
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    source: z.enum(["text", "image", "audio"]).default("text"),
  })
  .strict();
export type SafetyEvent = z.infer<typeof SafetyEvent>;

export interface StoredEvent extends SafetyEvent {
  id: string;
  at: string; // ISO timestamp, set by the server
}

export class EventStore {
  private readonly file?: string;
  private events: StoredEvent[] = [];

  constructor(opts: { file?: string } = {}) {
    this.file = opts.file ?? process.env.EVENTS_FILE;
    if (this.file && existsSync(this.file)) {
      try {
        this.events = JSON.parse(readFileSync(this.file, "utf8"));
      } catch {
        this.events = [];
      }
    }
  }

  add(ev: SafetyEvent): StoredEvent {
    const stored: StoredEvent = { ...ev, id: randomUUID(), at: new Date().toISOString() };
    this.events.push(stored);
    this.persist();
    return stored;
  }

  /** Newest first. */
  list(limit = 100): StoredEvent[] {
    return this.events.slice(-limit).reverse();
  }

  private persist() {
    if (!this.file) return; // in-memory only unless EVENTS_FILE is set
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.events, null, 2));
    } catch (err) {
      console.error("[events] could not persist:", (err as Error).message);
    }
  }
}
