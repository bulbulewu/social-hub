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
//
// Kill switch (Phase 11): one `publishing_paused` flag per workspace
// (workspaces.publishing_paused, migration 0016). runScheduler reads the
// paused workspace ids FIRST — before listDue claims anything — and
// skips every target of a paused workspace: no claim, no provider call,
// no status rollup. Skipped targets stay pending and their posts stay
// scheduled, so turning the switch off again publishes them on the next
// run. Nothing is ever silently dropped.
import type { PostInput, ProviderErrorKind, SocialProvider, YouTubePrivacy } from "@social-hub/providers";
import { validateForProvider } from "@social-hub/providers";
import type { PlatformId } from "@social-hub/providers";
import {
  activateDueQueues,
  syncQueueItems,
  type ActivatedQueueItem,
  type QueueDrainResult,
  type QueueStore,
} from "./queues";
import type { EvergreenCandidate } from "./evergreen";
import type { WebhookNotifier } from "@social-hub/core";

/** A lock older than this is treated as stale (crashed run) and reclaimable. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

export interface DueTarget {
  targetId: string;
  postId: string;
  /** Workspace that owns the post — the kill switch is per-workspace,
   *  and webhooks are dispatched per workspace. */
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
  /** Ids of workspaces whose publishing is paused (kill switch ON). */
  listPausedWorkspaceIds(): Promise<string[]>;
  /** Due targets: post status=scheduled, scheduled_at <= now, target pending. */
  listDue(now: string): Promise<DueTarget[]>;
  /** Atomically claim a target. False = another run already claimed it. */
  claimTarget(targetId: string, attemptId: string): Promise<boolean>;
  /** Mark published. `url` (optional) is the public permalink, written
   *  to post_targets.external_url when the provider returned one
   *  (migration 0022). Existing 3-arg call sites keep working. */
  markPublished(targetId: string, externalId: string, publishedAt: string, url?: string): Promise<void>;
  markFailed(targetId: string, error: string): Promise<void>;
  listTargetsForPost(postId: string): Promise<TargetStatus[]>;
  markPostPublished(postId: string, publishedAt?: string): Promise<void>;
  markPostFailed(postId: string): Promise<void>;
  /**
   * Phase 11 evergreen — optional: stores that predate the feature
   * (e.g. an older test double) simply do not recycle. SupabaseStore
   * implements both; see evergreen.ts for the rules.
   *
   * listDueEvergreen: published evergreen posts, not paused (post or
   * workspace), whose last publish was >= interval days ago, with all
   * targets published. requeueEvergreen: reset the post to `scheduled`
   * (scheduled_at = now) and its targets to `pending`, so the normal
   * due-list below picks it up in this same run. A re-post needs no
   * re-approval — the post was approved once when it first published.
   */
  listDueEvergreen?(now: string): Promise<EvergreenCandidate[]>;
  requeueEvergreen?(postId: string, now: string): Promise<void>;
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
   * Content queues (Phase 11): when provided, due queues are drained
   * before the due-post pass, so a queue's next item publishes in the
   * same run. Omitted = queues untouched (backwards compatible).
   */
  queueStore?: QueueStore;
  /**
   * Items already activated by an earlier drain in this run (the
   * Worker entry drains before building the provider registry, so
   * the queue-activated posts are visible to the due peek). When
   * given, runScheduler skips its own drain and only syncs these
   * items after the publish pass.
   */
  preActivated?: ActivatedQueueItem[];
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
  /** Phase 11: evergreen posts re-queued for a re-post this run. */
  recycled: number;
  recycledPostIds: string[];
  /** Workspaces paused by the kill switch at the start of this run. */
  pausedWorkspaces: string[];
  targets: TargetReport[];
  /** Content-queue drain for this run (Phase 11; absent when no
   *  queueStore was provided). */
  queues?: QueueDrainResult;
}

export interface ProviderLookup {
  /** Resolve the provider for one target. `target` carries the
   *  post's workspace + social account so per-workspace credentials
   *  can never leak across workspaces (v0.4.0 Phase 1). Lookups
   *  that ignore it (mock registry in tests) keep working. */
  get(
    platform: PlatformId,
    target?: { workspaceId: string; accountId: string },
  ): SocialProvider | undefined;
}

/**
 * Account-scoped provider lookup used by the real Worker: one
 * provider per (social account, platform), built from THAT
 * account's own stored credentials. A target whose account has no
 * provider resolves to undefined and stays pending — it can never
 * publish through another workspace's account. Platform-wide
 * fallback providers exist only for ALLOW_MOCK_PUBLISH local
 * testing, where there are no real credentials at all.
 */
export class AccountProviderLookup implements ProviderLookup {
  private readonly byAccount = new Map<string, SocialProvider>();
  private readonly fallback = new Map<PlatformId, SocialProvider>();

  registerAccount(accountId: string, provider: SocialProvider): void {
    this.byAccount.set(`${accountId}:${provider.id}`, provider);
  }

  /** Mock/local-testing only — never register a real credentialed
   *  provider here, it would serve every workspace. */
  registerFallback(provider: SocialProvider): void {
    this.fallback.set(provider.id, provider);
  }

  get(
    platform: PlatformId,
    target?: { workspaceId: string; accountId: string },
  ): SocialProvider | undefined {
    if (target) {
      return (
        this.byAccount.get(`${target.accountId}:${platform}`) ??
        this.fallback.get(platform)
      );
    }
    // Inspection only (tests/diagnostics): any provider for the
    // platform. The scheduler always passes the target.
    return (
      this.fallback.get(platform) ??
      [...this.byAccount.values()].find((p) => p.id === platform)
    );
  }

  has(platform: PlatformId): boolean {
    return this.get(platform) !== undefined;
  }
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

  // Kill switch (Phase 11): read the paused workspaces FIRST, before
  // any claim — a paused workspace is skipped in full below.
  const pausedWorkspaces = await store.listPausedWorkspaceIds();
  const paused = new Set(pausedWorkspaces);

  // Content queues first (Phase 11): a due queue's next item becomes
  // an ordinary scheduled post, so the due pass below picks it up in
  // this same run. In dry-run mode the drain only reports.
  let activated: ActivatedQueueItem[] = [];
  let queueDrain: QueueDrainResult | undefined;
  if (options.queueStore) {
    if (options.preActivated) {
      activated = options.preActivated;
      queueDrain = {
        due: activated.length,
        activated,
        entries: activated.map((a) => ({
          queueId: a.queueId,
          queueName: "",
          outcome: "activated" as const,
          postId: a.postId,
        })),
      };
    } else {
      queueDrain = await activateDueQueues(options.queueStore, {
        dryRun,
        now: () => now,
      });
      activated = queueDrain.activated;
    }
  }

  // Phase 11 evergreen: re-queue due evergreen posts BEFORE collecting
  // the due list, so they publish in this same run through the normal
  // path (claim, provider dedupe, exactly-once). In dry-run nothing is
  // re-queued, but `recycled` still reports what would recycle. A store
  // without evergreen support simply skips this step.
  let recycled = 0;
  const recycledPostIds: string[] = [];
  if (store.listDueEvergreen && store.requeueEvergreen) {
    const candidates = await store.listDueEvergreen(nowIso);
    for (const c of candidates) {
      recycledPostIds.push(c.postId);
      recycled += 1;
      if (!dryRun) {
        await store.requeueEvergreen(c.postId, nowIso);
      }
    }
  }

  const due = await store.listDue(nowIso);
  const report: SchedulerReport = {
    ranAt: nowIso,
    dryRun,
    due: due.length,
    published: 0,
    failed: 0,
    skipped: 0,
    recycled,
    recycledPostIds,
    pausedWorkspaces,
    targets: [],
    ...(queueDrain ? { queues: queueDrain } : {}),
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
    const { status, platforms } = await updatePostStatus(store, postId, nowIso);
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

    if (paused.has(target.workspaceId)) {
      // Kill switch ON for this workspace: skip the whole workspace.
      // No claim, no provider call, no status change — the target
      // stays pending and the post stays scheduled, so it publishes
      // on the next run after the switch is turned off.
      entry.outcome = "skipped";
      entry.error = "workspace publishing paused";
      report.skipped += 1;
      continue;
    }

    const provider = providers.get(target.platform, target);
    if (!provider) {
      // No provider for THIS target's account (not connected in
      // this workspace, token problem, or adapter missing). Leave
      // the target pending — never mark it failed for our own gap,
      // and never publish through another workspace's account.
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
    // Meta-only rate-limit rule (Workstream B): a rate-limited
    // Facebook/Instagram target is NOT retried in this run and is
    // NOT failed — it stays pending for a later run. (The claim lock
    // stays until it goes stale, STALE_LOCK_MS, then the next run
    // reclaims it.) Every other platform keeps the retry behaviour
    // below.
    let metaRateLimited = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      entry.attempts = attempt;
      const result = await provider.publish(input);
      if (result.ok) {
        await store.markPublished(
          target.targetId,
          result.externalId ?? "",
          result.publishedAt ?? nowIso,
          result.url,
        );
        entry.outcome = "published";
        report.published += 1;
        published = true;
        break;
      }
      const err = result.error;
      lastError = err ? `${err.kind}: ${err.message}` : "unknown publish error";
      if (
        err?.kind === "rate_limited" &&
        (target.platform === "facebook" || target.platform === "instagram")
      ) {
        metaRateLimited = true;
        break;
      }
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
      if (metaRateLimited) {
        entry.outcome = "skipped";
        entry.error = lastError;
        report.skipped += 1;
      } else {
        await store.markFailed(target.targetId, lastError);
        entry.outcome = "failed";
        entry.error = lastError;
        report.failed += 1;
      }
    }
    await settlePost(target.postId, target.workspaceId, published ? undefined : lastError);
  }

  // Content queues (Phase 11): roll scheduled items up to their
  // post's outcome. Never in dry-run mode — nothing was scheduled.
  // This runs even when this run activated nothing: an overlapping
  // run may have published an item this run scheduled earlier.
  if (options.queueStore && !dryRun) {
    await syncQueueItems(store, options.queueStore);
  }

  return report;
}

/** After a target settles, roll the post status up from its targets.
 *  Returns the terminal status the post reached (if any) plus the
 *  platforms its targets cover, for the webhook payload. */
async function updatePostStatus(
  store: PostStore,
  postId: string,
  nowIso: string,
): Promise<{ status: "published" | "failed" | null; platforms: PlatformId[] }> {
  const targets = await store.listTargetsForPost(postId);
  if (targets.length === 0) return { status: null, platforms: [] };
  const platforms = [...new Set(targets.map((t) => t.platform))];
  if (targets.every((t) => t.status === "published")) {
    // Phase 11: stamp last_published_at so the recycle clock restarts
    // from this publish (migration 0011).
    await store.markPostPublished(postId, nowIso);
    return { status: "published", platforms };
  }
  if (targets.every((t) => t.status !== "pending")) {
    await store.markPostFailed(postId);
    return { status: "failed", platforms };
  }
  return { status: null, platforms };
}
