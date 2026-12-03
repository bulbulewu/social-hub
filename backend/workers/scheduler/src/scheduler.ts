// Social Hub scheduler — core logic (Phase 2, Prompt 2.3).
//
// Environment-agnostic: it runs against any PostStore (Supabase REST in
// production, an in-memory store in tests). The Cloudflare Worker entry
// point (index.ts) wires the real store; the exactly-once harness
// (scheduler.test.ts) wires the in-memory one.
//
// Idempotency — a post is never published twice:
//  1. Before publishing, the scheduler CLAIMS the target row
//     (locked_at + attempt_id) with a conditional update that only
//     succeeds while the row is pending and unlocked (or the lock is
//     stale, > STALE_LOCK_MS old). A second cron fire loses the claim
//     and skips the row.
//  2. The provider publish itself is keyed on the target id
//     (PostInput.id); MockProvider dedupes on it, and real adapters
//     must do the same with the platform idempotency key.
//  3. Only after a successful publish is the row marked published;
//     a crash between publish and mark leaves a stale lock, which the
//     next run reclaims — and the provider-side dedupe prevents a
//     second live post.
//
// Retries: transient + rate-limited errors retry with exponential
// backoff (baseDelayMs * 2^attempt, rate-limit prefers the platform's
// retryAfterMs). Permanent errors (validation/auth/not_supported) fail
// immediately without retry.
import type { PostInput, ProviderErrorKind, SocialProvider, YouTubePrivacy } from "@social-hub/providers";
import { validateForProvider } from "@social-hub/providers";
import type { PlatformId } from "@social-hub/providers";
import type { WebhookNotifier } from "@social-hub/core";

/** A lock older than this is treated as stale (crashed run) and reclaimable. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

export interface DueTarget {
  targetId: string;
  postId: string;
  /** Workspace the post belongs to — webhooks are dispatched per workspace. */
  workspaceId: string;
  platform: PlatformId;
  accountId: string;
  body: string;
  media?: PostInput["media"];
  scheduledAt: string;
  /** Per-post YouTube privacy choice (posts.youtube_privacy); absent
   *  means no choice — the provider falls back to its legacy rule. */
  youtubePrivacy?: YouTubePrivacy;
}

export interface TargetStatus {
  targetId: string;
  platform: PlatformId;
  status: "pending" | "published" | "failed";
}

export interface PostStore {
  /** Due targets: post status=scheduled, scheduled_at <= now, target pending. */
  listDue(now: string): Promise<DueTarget[]>;
  /** Atomically claim a target. False = another run already claimed it. */
  claimTarget(targetId: string, attemptId: string): Promise<boolean>;
  markPublished(targetId: string, externalId: string, publishedAt: string): Promise<void>;
  markFailed(targetId: string, error: string): Promise<void>;
  listTargetsForPost(postId: string): Promise<TargetStatus[]>;
  markPostPublished(postId: string): Promise<void>;
  markPostFailed(postId: string): Promise<void>;
}

export interface SchedulerOptions {
  /** When true, log what would happen and change nothing. */
  dryRun?: boolean;
  /** Max publish attempts per target (default 3). */
  maxAttempts?: number;
  /** Base backoff delay in ms (default 1000). Doubled per attempt. */
  baseDelayMs?: number;
  /** Injectable sleep (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock (tests pass a fixed time). */
  now?: () => Date;
  /**
   * Outbound webhooks (Phase 11): notified once per post when it
   * rolls up to published / failed. The notifier never throws into
   * the run — a failed webhook cannot fail a publish (see
   * notifyPostEvent below) — and it is skipped entirely when absent.
   */
  webhooks?: WebhookNotifier;
}

export interface TargetReport {
  targetId: string;
  postId: string;
  platform: PlatformId;
  outcome: "published" | "failed" | "skipped" | "dry-run";
  attempts: number;
  error?: string;
}

export interface SchedulerReport {
  ranAt: string;
  dryRun: boolean;
  due: number;
  published: number;
  failed: number;
  skipped: number;
  targets: TargetReport[];
}

export interface ProviderLookup {
  get(platform: PlatformId): SocialProvider | undefined;
}

const defaultSleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

function newAttemptId(): string {
  // crypto.randomUUID exists in Workers and Node 19+.
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `attempt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isRetryable(kind: ProviderErrorKind): boolean {
  return kind === "transient" || kind === "rate_limited";
}

export async function runScheduler(
  store: PostStore,
  providers: ProviderLookup,
  options: SchedulerOptions = {},
): Promise<SchedulerReport> {
  const dryRun = options.dryRun ?? false;
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ? options.now() : new Date();
  const nowIso = now.toISOString();

  const due = await store.listDue(nowIso);
  const report: SchedulerReport = {
    ranAt: nowIso,
    dryRun,
    due: due.length,
    published: 0,
    failed: 0,
    skipped: 0,
    targets: [],
  };
  // Posts already webhook-notified in this run: a multi-target post
  // rolls up once (when its last target settles), and updatePostStatus
  // would otherwise re-fire on every later target of the same post.
  const notifiedPosts = new Set<string>();

  /**
   * Roll the post status up from its targets, and — on a terminal
   * transition — fire the outbound webhook exactly once for the post.
   * A webhook failure (or a notifier that throws) is swallowed here:
   * the publish already happened, and the report must say so.
   */
  async function settlePost(
    postId: string,
    workspaceId: string,
    error?: string,
  ): Promise<void> {
    const { status, platforms } = await updatePostStatus(store, postId);
    if (!status || notifiedPosts.has(postId)) return;
    notifiedPosts.add(postId);
    if (!options.webhooks) return;
    try {
      if (status === "published") {
        await options.webhooks.notify("post.published", workspaceId, {
          postId,
          workspaceId,
          platforms,
          publishedAt: nowIso,
        });
      } else {
        await options.webhooks.notify("post.failed", workspaceId, {
          postId,
          workspaceId,
          platforms,
          error: error ?? "publish failed",
          failedAt: nowIso,
        });
      }
    } catch {
      // A webhook must never fail or block the publish flow.
    }
  }

  for (const target of due) {
    const entry: TargetReport = {
      targetId: target.targetId,
      postId: target.postId,
      platform: target.platform,
      outcome: "skipped",
      attempts: 0,
    };
    report.targets.push(entry);

    const provider = providers.get(target.platform);
    if (!provider) {
      // No adapter for this platform yet (real adapters land in Phase 3).
      // Leave the target pending — never mark it failed for our own gap.
      entry.outcome = "skipped";
      entry.error = `no provider registered for ${target.platform}`;
      report.skipped += 1;
      continue;
    }

    if (dryRun) {
      entry.outcome = "dry-run";
      entry.attempts = 0;
      continue;
    }

    // Claim first: a second cron fire loses this and skips the row.
    const attemptId = newAttemptId();
    const claimed = await store.claimTarget(target.targetId, attemptId);
    if (!claimed) {
      entry.outcome = "skipped";
      entry.error = "already claimed by another run";
      report.skipped += 1;
      continue;
    }

    const input: PostInput = {
      id: target.targetId,
      postId: target.postId,
      accountId: target.accountId,
      body: target.body,
      media: target.media,
      scheduledAt: target.scheduledAt,
      youtubePrivacy: target.youtubePrivacy,
    };

    const validation = validateForProvider(provider, input);
    if (!validation.ok) {
      await store.markFailed(target.targetId, validation.error);
      entry.outcome = "failed";
      entry.attempts = 0;
      entry.error = validation.error;
      report.failed += 1;
      await settlePost(target.postId, target.workspaceId, validation.error);
      continue;
    }

    let lastError = "";
    let published = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      entry.attempts = attempt;
      const result = await provider.publish(input);
      if (result.ok) {
        await store.markPublished(
          target.targetId,
          result.externalId ?? "",
          result.publishedAt ?? nowIso,
        );
        entry.outcome = "published";
        report.published += 1;
        published = true;
        break;
      }
      const err = result.error;
      lastError = err ? `${err.kind}: ${err.message}` : "unknown publish error";
      if (!err || !isRetryable(err.kind) || err.permanent) break;
      if (attempt < maxAttempts) {
        // A rate limit's retryAfterMs is authoritative; otherwise use
        // exponential backoff (baseDelayMs * 2^attempt).
        const backoff =
          err.kind === "rate_limited" && err.retryAfterMs
            ? err.retryAfterMs
            : baseDelayMs * 2 ** (attempt - 1);
        await sleep(backoff);
      }
    }

    if (!published) {
      await store.markFailed(target.targetId, lastError);
      entry.outcome = "failed";
      entry.error = lastError;
      report.failed += 1;
    }
    await settlePost(target.postId, target.workspaceId, published ? undefined : lastError);
  }

  return report;
}

/** After a target settles, roll the post status up from its targets.
 *  Returns the terminal status the post reached (if any) plus the
 *  platforms its targets cover, for the webhook payload. */
async function updatePostStatus(
  store: PostStore,
  postId: string,
): Promise<{ status: "published" | "failed" | null; platforms: PlatformId[] }> {
  const targets = await store.listTargetsForPost(postId);
  if (targets.length === 0) return { status: null, platforms: [] };
  const platforms = [...new Set(targets.map((t) => t.platform))];
  if (targets.every((t) => t.status === "published")) {
    await store.markPostPublished(postId);
    return { status: "published", platforms };
  }
  if (targets.every((t) => t.status !== "pending")) {
    await store.markPostFailed(postId);
    return { status: "failed", platforms };
  }
  return { status: null, platforms };
}
