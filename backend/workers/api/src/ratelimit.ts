// Per-key rate limiting — Phase 11.
//
// One rolling window per API key (identified by its hash, never the
// key value). Modest on purpose: 60 requests/minute/key. Over the
// limit the Worker answers 429 with Retry-After instead of doing
// any work. In-memory only: each Worker isolate keeps its own
// counters, so a burst spread across isolates may slip past —
// acceptable for a polite limit; the per-key cap still stops a
// runaway client on any single isolate.
export class KeyRateLimiter {
  private readonly maxCalls: number;
  private readonly windowMs: number;
  private readonly stamps = new Map<string, number[]>();

  constructor(maxCalls = 60, windowMs = 60_000) {
    this.maxCalls = maxCalls;
    this.windowMs = windowMs;
  }

  /** True when the call may proceed; false = over the limit. */
  allow(keyId: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const list = this.stamps.get(keyId) ?? [];
    const fresh = list.filter((t) => t > cutoff);
    if (fresh.length >= this.maxCalls) {
      this.stamps.set(keyId, fresh);
      return false;
    }
    fresh.push(now);
    this.stamps.set(keyId, fresh);
    return true;
  }

  /** Seconds until the oldest call in the window expires (for 429). */
  retryAfterSeconds(keyId: string, now = Date.now()): number {
    const list = this.stamps.get(keyId) ?? [];
    if (list.length === 0) return 0;
    const oldest = Math.min(...list);
    return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
  }
}
