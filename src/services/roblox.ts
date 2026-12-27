import { createHash, timingSafeEqual } from "node:crypto";
import * as z from "zod/v4";
import type { ChatMessage } from "../domain.js";

/**
 * Ingest for chat captured inside a Roblox experience *you control*.
 *
 * Why this exists: Roblox has no API that returns chat from an experience you don't own — not in
 * Open Cloud, not via HttpService, not via a proxy. The only non-screen source of exact chat text
 * is a server script in your own place, which observes messages and posts them here.
 * See roblox/README.md for the Luau side and its limits.
 *
 * Privacy stance, same as the rest of the server: the text is used for the classification call and
 * then dropped. Nothing here stores a message, a UserId, or anything else that identifies a child.
 */

export const RobloxMessage = z
  .object({
    /** TextChatMessage.MessageId — used only to drop duplicates, never stored. */
    messageId: z.string().max(100).optional(),
    sender: z.string().trim().min(1).max(100),
    text: z.string().trim().min(1).max(4000),
    time: z.string().max(64).optional(),
  })
  .strict();

export const RobloxChatBatch = z
  .object({
    universeId: z.string().regex(/^\d{1,20}$/),
    placeId: z.string().regex(/^\d{1,20}$/).optional(),
    /** DataModel.JobId: identifies the running server instance, not a person. */
    jobId: z.string().max(100).optional(),
    /** In-experience name of the enrolled child, so the analyzer knows who the possible victim is. */
    subject: z.string().trim().max(100).optional(),
    /**
     * Opaque id the child was given at enrollment, carried in the experience's config. It is what
     * routes the event to their guardian; without it the event reaches no scoped guardian.
     */
    childId: z.string().trim().min(1).max(100).optional(),
    /** Unique per batch (HttpService:GenerateGUID). Replays of the same nonce are refused. */
    nonce: z.string().trim().min(8).max(200),
    /** ISO 8601, from the game server. Batches outside the allowed clock skew are refused. */
    sentAt: z.string().trim().min(10).max(40),
    messages: z.array(RobloxMessage).min(1).max(100),
  })
  .strict();
export type RobloxChatBatch = z.infer<typeof RobloxChatBatch>;

/** Constant-time compare of two tokens of any length (both are hashed to a fixed width first). */
export function verifyIngestToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Opaque, stable id for one server instance. Hashed so the stored event cannot be traced back to a
 * place or a session by anyone reading the event store.
 */
export function conversationIdFor(batch: RobloxChatBatch): string {
  return createHash("sha256")
    .update(`roblox:${batch.universeId}:${batch.jobId ?? "-"}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Normalize a batch into the shape the classifiers take.
 *
 * Duplicates are dropped by messageId: TextChannel.ShouldDeliverCallback fires once per recipient,
 * so a message in a busy server arrives many times. The Luau side dedupes too; this is the backstop
 * for a buggy or replayed client.
 */
export function toChatMessages(batch: RobloxChatBatch): ChatMessage[] {
  const seen = new Set<string>();
  const out: ChatMessage[] = [];
  for (const m of batch.messages) {
    if (m.messageId) {
      if (seen.has(m.messageId)) continue;
      seen.add(m.messageId);
    }
    out.push(m.time ? { sender: m.sender, text: m.text, time: m.time } : { sender: m.sender, text: m.text });
  }
  return out;
}

/**
 * Rate-limit key: one Roblox game server instance. JobId is per running server, so a popular
 * universe with 200 servers gets 200 buckets rather than one shared bucket that they all exhaust.
 */
export function rateKeyFor(batch: RobloxChatBatch): string {
  return `${batch.universeId}:${batch.jobId ?? "-"}`;
}
