// MockProvider — a SocialProvider that simulates a platform without
// calling any real API (Phase 2, Prompt 2.1).
//
// Behaviour is fully configurable so the scheduler and the UI can be
// tested against success, failure and rate-limit scenarios:
//
//   new MockProvider("facebook")                        // always succeeds
//   new MockProvider("x", { behavior: { mode: "flaky", failTimes: 2, kind: "transient" } })
//   new MockProvider("tiktok", { behavior: { mode: "rate-limited", failTimes: 1, retryAfterMs: 500 } })
//   new MockProvider("youtube", { behavior: { mode: "fail", kind: "validation", message: "…" } })
//
// Idempotency: publish() is keyed on PostInput.id. A second successful
// publish of the same id returns the ORIGINAL result and is recorded as
// a duplicate attempt — it does not create a second post. This mirrors
// what a real platform idempotency key does, and lets tests prove the
// scheduler never publishes twice.

import type {
  ConnectResult,
  DirectMessageInput,
  DirectMessageResult,
  MediaInput,
  PlatformId,
  PostInput,
  ProviderCapabilities,
  ProviderErrorKind,
  ProviderMetrics,
  PublishResult,
  RefreshResult,
  SocialProvider,
} from "./types";

export const DEFAULT_CAPABILITIES: Record<PlatformId, ProviderCapabilities> = {
  facebook: { text: true, image: true, video: true, carousel: true, schedulingNative: true },
  instagram: { text: false, image: true, video: true, carousel: true, schedulingNative: true },
  youtube: { text: false, image: false, video: true, carousel: false, schedulingNative: true },
  tiktok: { text: false, image: false, video: true, carousel: false, schedulingNative: false },
  x: { text: true, image: true, video: true, carousel: false, schedulingNative: true },
  linkedin: { text: true, image: true, video: true, carousel: false, schedulingNative: true },
  pinterest: { text: false, image: true, video: true, carousel: true, schedulingNative: false },
  threads: { text: true, image: true, video: true, carousel: true, schedulingNative: false },
  bluesky: { text: true, image: true, video: true, carousel: false, schedulingNative: false },
  reddit: { text: true, image: true, video: true, carousel: false, schedulingNative: false },
  google_business: { text: true, image: true, video: false, carousel: false, schedulingNative: true },
  telegram: { text: true, image: true, video: true, carousel: true, schedulingNative: false },
  tumblr: { text: true, image: true, video: true, carousel: true, schedulingNative: true },
  vk: { text: true, image: true, video: true, carousel: true, schedulingNative: true },
  mastodon: { text: true, image: true, video: true, carousel: true, schedulingNative: true },
  vimeo: { text: false, image: false, video: true, carousel: false, schedulingNative: false },
  woocommerce: { text: true, image: true, video: false, carousel: true, schedulingNative: false },
  blogger: { text: true, image: true, video: false, carousel: false, schedulingNative: false },
};

export type MockBehavior =
  | { mode: "success" }
  | { mode: "fail"; kind: ProviderErrorKind; message?: string }
  | {
      mode: "flaky";
      /** How many attempts fail before one succeeds. */
      failTimes: number;
      kind?: ProviderErrorKind;
      retryAfterMs?: number;
    }
  | {
      mode: "rate-limited";
      failTimes: number;
      retryAfterMs?: number;
    };

export interface MockProviderOptions {
  capabilities?: ProviderCapabilities;
  behavior?: MockBehavior;
  /** Simulated network latency per call (ms). 0 in tests. Default 50. */
  latencyMs?: number;
  /** Display name returned by connect(). */
  displayName?: string;
}

export interface PublishAttempt {
  post: PostInput;
  attempt: number;
  result: PublishResult;
  /** True when this call hit the idempotency cache (no new post made). */
  duplicate: boolean;
}

/** Deterministic pseudo-random number from a string (0 <= n < 1). */
export function hash01(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export class MockProvider implements SocialProvider {
  readonly id: PlatformId;
  readonly capabilities: ProviderCapabilities;

  private readonly behavior: MockBehavior;
  private readonly latencyMs: number;
  private readonly displayName: string;

  private connected = false;
  private accountId: string | null = null;
  private attempts = 0;
  private readonly attemptsByKey = new Map<string, number>();
  private readonly publishedByKey = new Map<string, PublishResult>();
  private readonly attemptsLog: PublishAttempt[] = [];
  private readonly dmByKey = new Map<string, DirectMessageResult>();
  private readonly dmLog: DirectMessageInput[] = [];

  constructor(id: PlatformId, options: MockProviderOptions = {}) {
    this.id = id;
    this.capabilities =
      options.capabilities ?? DEFAULT_CAPABILITIES[id];
    this.behavior = options.behavior ?? { mode: "success" };
    this.latencyMs = options.latencyMs ?? 50;
    this.displayName = options.displayName ?? `Mock ${id} account`;
  }

  async connect(): Promise<ConnectResult> {
    await sleep(this.latencyMs);
    if (this.behavior.mode === "fail" && this.behavior.kind === "auth") {
      return {
        ok: false,
        error: {
          kind: "auth",
          message: this.behavior.message ?? `Mock ${this.id}: authorisation refused`,
          permanent: true,
        },
      };
    }
    this.connected = true;
    this.accountId = `mock_${this.id}_account`;
    return { ok: true, accountId: this.accountId, displayName: this.displayName };
  }

  async refreshToken(): Promise<RefreshResult> {
    await sleep(this.latencyMs);
    if (!this.connected || !this.accountId) {
      return {
        ok: false,
        error: { kind: "auth", message: `Mock ${this.id}: not connected`, permanent: true },
      };
    }
    return {
      ok: true,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  }

  async publish(post: PostInput): Promise<PublishResult> {
    await sleep(this.latencyMs);
    this.attempts += 1;
    const keyAttempts = (this.attemptsByKey.get(post.id) ?? 0) + 1;
    this.attemptsByKey.set(post.id, keyAttempts);

    // Idempotency: an already-published key returns the original result.
    const existing = this.publishedByKey.get(post.id);
    if (existing) {
      const dup: PublishResult = { ...existing };
      this.attemptsLog.push({ post, attempt: keyAttempts, result: dup, duplicate: true });
      return dup;
    }

    if (!this.connected) {
      const result: PublishResult = {
        ok: false,
        error: { kind: "auth", message: `Mock ${this.id}: not connected`, permanent: true },
      };
      this.attemptsLog.push({ post, attempt: keyAttempts, result, duplicate: false });
      return result;
    }

    const failure = this.failureFor(keyAttempts);
    if (failure) {
      const result: PublishResult = { ok: false, error: failure };
      this.attemptsLog.push({ post, attempt: keyAttempts, result, duplicate: false });
      return result;
    }

    const result: PublishResult = {
      ok: true,
      externalId: `mock_${this.id}_${post.id}`,
      publishedAt: new Date().toISOString(),
    };
    this.publishedByKey.set(post.id, result);
    this.attemptsLog.push({ post, attempt: keyAttempts, result, duplicate: false });
    return result;
  }

  /** Comment-to-DM (Phase 8, mock): records the DM, idempotent on dm.id. */
  async sendDirectMessage(dm: DirectMessageInput): Promise<DirectMessageResult> {
    await sleep(this.latencyMs);
    const cached = this.dmByKey.get(dm.id);
    if (cached) return { ...cached };
    if (!this.connected) {
      return {
        ok: false,
        error: { kind: "auth", message: `Mock ${this.id}: not connected`, permanent: true },
      };
    }
    const result: DirectMessageResult = {
      ok: true,
      externalId: `mock_${this.id}_dm_${dm.id}`,
      sentAt: new Date().toISOString(),
    };
    this.dmByKey.set(dm.id, result);
    this.dmLog.push(dm);
    return result;
  }

  /** DMs "sent" by this mock (one entry per distinct idempotency key). */
  get sentDms(): ReadonlyArray<DirectMessageInput> {
    return this.dmLog;
  }

  async getMetrics(externalId: string): Promise<ProviderMetrics> {
    await sleep(this.latencyMs);
    const r = hash01(externalId);
    const r2 = hash01(`${externalId}:2`);
    const r3 = hash01(`${externalId}:3`);
    return {
      externalId,
      reach: 100 + Math.floor(r * 900),
      impressions: 150 + Math.floor(r2 * 1500),
      likes: Math.floor(r * 120),
      comments: Math.floor(r2 * 25),
      shares: Math.floor(r3 * 15),
      fetchedAt: new Date().toISOString(),
    };
  }

  // -- Test helpers ---------------------------------------------------------

  /** Total publish() calls (including retries and duplicate attempts). */
  get totalPublishCalls(): number {
    return this.attempts;
  }

  /** Number of distinct posts actually published (idempotent count). */
  get publishedCount(): number {
    return this.publishedByKey.size;
  }

  /** Publish attempts for one idempotency key. */
  attemptsFor(key: string): number {
    return this.attemptsByKey.get(key) ?? 0;
  }

  /** Full attempt log, in call order. */
  get log(): ReadonlyArray<PublishAttempt> {
    return this.attemptsLog;
  }

  /** True when this key was published (at least once successfully). */
  wasPublished(key: string): boolean {
    return this.publishedByKey.has(key);
  }

  reset(): void {
    this.attempts = 0;
    this.attemptsByKey.clear();
    this.publishedByKey.clear();
    this.attemptsLog.length = 0;
    this.dmByKey.clear();
    this.dmLog.length = 0;
  }

  private failureFor(keyAttempts: number): { kind: ProviderErrorKind; message: string; retryAfterMs?: number; permanent?: boolean } | null {
    const b = this.behavior;
    switch (b.mode) {
      case "success":
        return null;
      case "fail":
        return {
          kind: b.kind,
          message: b.message ?? `Mock ${this.id}: simulated ${b.kind} failure`,
          permanent: b.kind === "validation" || b.kind === "auth" || b.kind === "not_supported",
        };
      case "flaky":
        if (keyAttempts <= b.failTimes) {
          return {
            kind: b.kind ?? "transient",
            message: `Mock ${this.id}: simulated transient failure (attempt ${keyAttempts})`,
          };
        }
        return null;
      case "rate-limited":
        if (keyAttempts <= b.failTimes) {
          return {
            kind: "rate_limited",
            message: `Mock ${this.id}: rate limit hit (attempt ${keyAttempts})`,
            retryAfterMs: b.retryAfterMs ?? 1000,
          };
        }
        return null;
    }
  }
}

/** Validate a post against a provider's capabilities before publishing. */
export function validateForProvider(
  provider: SocialProvider,
  post: PostInput,
): { ok: true } | { ok: false; error: string } {
  const media = post.media ?? [];
  const hasImage = media.some((m: MediaInput) => m.kind === "image");
  const hasVideo = media.some((m: MediaInput) => m.kind === "video");
  if (hasVideo && !provider.capabilities.video) {
    return { ok: false, error: `${provider.id} does not support video posts` };
  }
  if (hasImage && media.length > 1 && !provider.capabilities.carousel) {
    return { ok: false, error: `${provider.id} does not support multi-image posts` };
  }
  if (hasImage && !provider.capabilities.image) {
    return { ok: false, error: `${provider.id} does not support image posts` };
  }
  if (media.length === 0 && !provider.capabilities.text) {
    return { ok: false, error: `${provider.id} needs media — text-only posts are not supported` };
  }
  return { ok: true };
}
