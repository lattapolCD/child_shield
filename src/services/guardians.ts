import { existsSync, readFileSync } from "node:fs";
import * as z from "zod/v4";
import { verifyIngestToken } from "./roblox.js";

/**
 * Who may read which child's events.
 *
 * Without this, one token is one key to every child in the system: a parent with an account could
 * poll /v1/events and read another family's alerts. A guardian here resolves to an explicit list of
 * childIds, and reads are filtered to that list.
 *
 * A childId is opaque on purpose — a random id handed out at enrollment, never a name, a UserId or
 * anything derived from one. It appears in events and in the experience's config, so treating it as
 * a label would put a child's identity in both.
 *
 * This is a prototype registry: entries are static config, there is no rotation, revocation list or
 * audit of who read what. The README's `src/auth.ts` (HMAC tokens with a tenantId) is where this is
 * meant to end up.
 */

const GuardianEntry = z
  .object({
    guardianId: z.string().trim().min(1).max(100),
    /** Plaintext in config, compared by hash. Generate with: openssl rand -hex 32 */
    token: z.string().trim().min(16).max(200),
    /** Children this guardian may read. An empty list means they can read nothing. */
    childIds: z.array(z.string().trim().min(1).max(100)).max(64),
  })
  .strict();

const GuardianConfig = z.array(GuardianEntry).max(10_000);
export type GuardianEntry = z.infer<typeof GuardianEntry>;

export interface Guardian {
  guardianId: string;
  childIds: Set<string>;
}

export class GuardianRegistry {
  private readonly entries: GuardianEntry[];

  constructor(entries: GuardianEntry[] = []) {
    this.entries = entries;
  }

  /**
   * Reads GUARDIANS (inline JSON) or GUARDIANS_FILE (a JSON array). Bad config throws at startup
   * rather than quietly leaving the endpoint unscoped — a silent fallback here is the whole bug.
   */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): GuardianRegistry {
    const raw = env.GUARDIANS ?? (env.GUARDIANS_FILE && existsSync(env.GUARDIANS_FILE)
      ? readFileSync(env.GUARDIANS_FILE, "utf8")
      : undefined);
    if (!raw) return new GuardianRegistry();

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`GUARDIANS config is not valid JSON: ${(err as Error).message}`);
    }
    const result = GuardianConfig.safeParse(parsed);
    if (!result.success) {
      throw new Error(`GUARDIANS config is invalid: ${JSON.stringify(result.error.issues)}`);
    }

    const ids = new Set<string>();
    for (const e of result.data) {
      if (ids.has(e.guardianId)) throw new Error(`duplicate guardianId in GUARDIANS: ${e.guardianId}`);
      ids.add(e.guardianId);
    }
    return new GuardianRegistry(result.data);
  }

  get configured(): boolean {
    return this.entries.length > 0;
  }

  /**
   * Resolves a token. Every entry is compared even after a match so the time taken doesn't reveal
   * how far down the list a token sits.
   */
  resolve(token: string | undefined): Guardian | undefined {
    if (!token) return undefined;
    let found: GuardianEntry | undefined;
    for (const e of this.entries) {
      if (verifyIngestToken(token, e.token)) found = found ?? e;
    }
    return found ? { guardianId: found.guardianId, childIds: new Set(found.childIds) } : undefined;
  }
}
