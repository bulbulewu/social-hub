// Rate limiting + call log — Phase 9, Prompt 9.3.
// Every tool call is logged (name, time, ok/error — never arguments,
// which may contain post text). The limiter caps calls per rolling
// window so a runaway client cannot flood the app; exceeded calls
// are refused with a clear error and logged as rate_limited.

export interface CallLogEntry {
  at: string;
  tool: string;
  ok: boolean;
  reason?: string;
}

export class RateLimiter {
  private readonly maxCalls: number;
  private readonly windowMs: number;
  private readonly stamps: number[] = [];

  constructor(maxCalls = 30, windowMs = 60_000) {
    this.maxCalls = maxCalls;
    this.windowMs = windowMs;
  }

  /** True when the call may proceed; false = over the limit. */
  allow(now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    while (this.stamps.length > 0 && (this.stamps[0] ?? 0) <= cutoff) {
      this.stamps.shift();
    }
    if (this.stamps.length >= this.maxCalls) return false;
    this.stamps.push(now);
    return true;
  }
}

export class CallLog {
  private readonly entries: CallLogEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  record(tool: string, ok: boolean, reason?: string): void {
    this.entries.push({ at: new Date().toISOString(), tool, ok, reason });
    if (this.entries.length > this.maxEntries) this.entries.shift();
  }

  get all(): ReadonlyArray<CallLogEntry> {
    return this.entries;
  }
}
