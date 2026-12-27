/**
 * In-memory rate limiting and replay rejection for the ingest endpoints.
 *
 * Both are per-process: good enough for one container, NOT shared across replicas. Behind more than
 * one instance, move these to Redis or the gateway — otherwise the effective limit is the number
 * you set times the number of instances.
 */

/** Sliding-window counter. Keys are bounded so a flood of new keys can't grow memory forever. */
export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  /** Records a hit. `ok: false` means the caller is over the limit and should get a 429. */
  take(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
    const cutoff = now - this.windowMs;
    const times = (this.hits.get(key) ?? []).filter((t) => t > cutoff);

    if (times.length >= this.limit) {
      this.hits.set(key, times);
      const oldest = times[0]!;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)) };
    }

    times.push(now);
    this.hits.set(key, times);

    if (this.hits.size > this.maxKeys) {
      // Drop keys with nothing left in the window, then the oldest insertions if still over.
      for (const [k, v] of this.hits) {
        if (v.length === 0 || v[v.length - 1]! <= cutoff) this.hits.delete(k);
      }
      while (this.hits.size > this.maxKeys) {
        const first = this.hits.keys().next();
        if (first.done) break;
        this.hits.delete(first.value);
      }
    }
    return { ok: true };
  }
}

/**
 * Remembers batch nonces so the same batch is never processed twice (a retry after a timeout, or a
 * captured request sent again). It does NOT protect against a leaked token: anyone holding the token
 * can mint fresh nonces. Rotating the token is the answer to that.
 */
export class NonceCache {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly maxEntries = 50_000,
  ) {}

  /** `false` when this nonce was already used inside the TTL. */
  check(nonce: string, now = Date.now()): boolean {
    const expires = this.seen.get(nonce);
    if (expires !== undefined && expires > now) return false;

    this.seen.set(nonce, now + this.ttlMs);
    if (this.seen.size > this.maxEntries) {
      for (const [k, exp] of this.seen) {
        if (exp <= now) this.seen.delete(k);
      }
      while (this.seen.size > this.maxEntries) {
        const first = this.seen.keys().next();
        if (first.done) break;
        this.seen.delete(first.value);
      }
    }
    return true;
  }
}

/**
 * True when `sentAt` parses and sits within `skewMs` of now, in either direction. A batch older than
 * that is refused: without it, a request captured today could be replayed next month once its nonce
 * has aged out of the cache.
 */
export function isFresh(sentAt: string, skewMs = 5 * 60_000, now = Date.now()): boolean {
  const t = Date.parse(sentAt);
  if (Number.isNaN(t)) return false;
  return Math.abs(now - t) <= skewMs;
}
