// Supabase PostStore — the production store for the scheduler Worker
// (Phase 2, Prompt 2.3).
//
// Talks to Supabase over its REST API with the SERVICE ROLE key, which
// comes ONLY from Worker secrets (`wrangler secret put
// SUPABASE_SERVICE_ROLE_KEY`). No key, URL or token is ever in this repo.
// The client-side anon key must never be used here: the scheduler needs
// to see every workspace's due posts, which RLS would block.
//
// Claim (idempotency): PATCH post_targets with a filter that only
// matches rows still pending and unlocked (or stale-locked). Supabase
// returns the updated rows; an empty result means another run won the
// claim. Stale locks are older than STALE_LOCK_MS.
import {
  STALE_LOCK_MS,
  type AuditLogEntry,
  type DueFirstComment,
  type DueTarget,
  type FirstCommentStatus,
  type PostStore,
  type TargetStatus,
} from "./scheduler";
import type { SafetyPostLike } from "@social-hub/core";
import type { MediaInput, PlatformId, YouTubePrivacy } from "@social-hub/providers";
import { isYouTubePrivacy } from "@social-hub/providers";
import { zonedDateKey } from "@social-hub/core";
import type {
  DueQueue,
  DueQueueItem,
  QueueStore,
} from "./queues";
import type { QueueCadence } from "@social-hub/core";
import {
  isEvergreenDue,
  nextRecycleAt,
  normalizeIntervalDays,
  type EvergreenCandidate,
} from "./evergreen";
import type {
  WebhookDeliveryInput,
  WebhookStore,
  WebhookSubscription,
} from "@social-hub/core";

/**
 * The `media` JSONB on a post holds the web client's PostMediaItem
 * shape: `{ id, name, kind, size, dataUrl?, storagePath?, url? }`.
 * Older rows (and demo rows) may carry only `storagePath` — the
 * Supabase Storage path in the public "media" bucket — with no `url`.
 * The YouTube provider can only fetch bytes from a URL, so every item
 * is normalized here: a missing `url` is rebuilt from `storagePath`.
 * Items with neither are dropped — the provider then fails the target
 * with a clear "needs a video" validation error instead of dying on
 * an undefined URL mid-upload (bug 2026-12-01).
 */
export function publicMediaUrl(supabaseUrl: string, storagePath: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/media/${storagePath}`;
}

export function resolveMediaItem(
  supabaseUrl: string,
  item: { url?: string; kind: "image" | "video"; altText?: string; storagePath?: string },
): MediaInput | null {
  const url = item.url ?? (item.storagePath ? publicMediaUrl(supabaseUrl, item.storagePath) : undefined);
  if (!url) return null;
  return { url, kind: item.kind, altText: item.altText };
}

interface PostRow {
  id: string;
  workspace_id: string;
  body: string;
  status?: string;
  approved_at?: string | null;
  duplicate_override?: boolean | null;
  media:
    | { url?: string; kind: "image" | "video"; altText?: string; storagePath?: string }[]
    | null;
  scheduled_at: string;
  youtube_privacy: string | null;
  first_comment?: string | null;
}

interface TargetRow {
  id: string;
  post_id: string;
  social_account_id: string;
  status: "pending" | "published" | "failed";
  locked_at: string | null;
  social_accounts: { provider: string } | null;
}

interface EvergreenPostRow {
  id: string;
  workspace_id: string;
  recycle_interval_days: number | null;
  last_published_at: string | null;
}

interface EvergreenTargetRow {
  post_id: string;
  status: "pending" | "published" | "failed";
  published_at: string | null;
}

interface WorkspaceRow {
  id: string;
  evergreen_paused: boolean | null;
}

export class SupabaseStore implements PostStore, QueueStore, WebhookStore {
  private readonly url: string;
  private readonly serviceKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    // Trailing slash would break the REST paths — strip it once.
    this.url = supabaseUrl.replace(/\/+$/, "");
    this.serviceKey = serviceRoleKey;
  }

  private async rest<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.serviceKey,
        Authorization: `Bearer ${this.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Supabase REST ${res.status} on ${path}`);
    }
    return (await res.json()) as T;
  }

  // Kill switch (Phase 11, migration 0016): ids of workspaces with
  // publishing_paused = true. runScheduler reads this first and skips
  // those workspaces entirely; the service-role key bypasses RLS here.
  async listPausedWorkspaceIds(): Promise<string[]> {
    const rows = await this.rest<{ id: string }[]>(
      `workspaces?select=id&publishing_paused=eq.true`,
    );
    return rows.map((r) => r.id);
  }

  // Phase 3 safety settings (migration 0024). Fail soft: before
  // the migration the table does not exist and every workspace is
  // "unknown" (legacy status-only rule in runScheduler).
  async listWorkspaceSafety(): Promise<
    Map<string, { approvalRequired: boolean; timezone: string }>
  > {
    const out = new Map<string, { approvalRequired: boolean; timezone: string }>();
    try {
      const rows = await this.rest<
        { workspace_id: string; approval_required: boolean; timezone: string }[]
      >(`workspace_safety_settings?select=workspace_id,approval_required,timezone`);
      for (const row of rows) {
        out.set(row.workspace_id, {
          approvalRequired: row.approval_required !== false,
          timezone: row.timezone || "Asia/Dhaka",
        });
      }
    } catch {
      return out;
    }
    return out;
  }

  // Recent scheduled/published/pending posts for the duplicate +
  // rate guards. Window: scheduled/published within the last 3
  // days or the next day — enough for the 24h duplicate window
  // around any due post plus same-day rate counting.
  async listRecentSafetyPosts(workspaceIds: string[]): Promise<SafetyPostLike[]> {
    if (workspaceIds.length === 0) return [];
    try {
      const since = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const posts = await this.rest<
        {
          id: string;
          workspace_id: string;
          body: string;
          status: string;
          scheduled_at: string | null;
          last_published_at?: string | null;
          created_at: string;
        }[]
      >(
        `posts?select=id,workspace_id,body,status,scheduled_at,last_published_at,created_at` +
          `&workspace_id=in.(${workspaceIds.join(",")})` +
          `&status=in.(scheduled,published,pending_approval)` +
          `&or=(scheduled_at.gte.${encodeURIComponent(since)},created_at.gte.${encodeURIComponent(since)})` +
          `&scheduled_at=lte.${encodeURIComponent(until)}`,
      );
      if (posts.length === 0) return [];
      const ids = posts.map((p) => p.id).join(",");
      const targets = await this.rest<
        {
          post_id: string;
          social_account_id: string;
          status: string;
          published_at: string | null;
          social_accounts: { provider: string } | null;
        }[]
      >(
        `post_targets?select=post_id,social_account_id,status,published_at,social_accounts(provider)&post_id=in.(${ids})`,
      );
      const byPost = new Map<string, SafetyPostLike["targets"]>();
      for (const t of targets) {
        if (!t.social_accounts?.provider) continue;
        const list = byPost.get(t.post_id) ?? [];
        list.push({
          platform: t.social_accounts.provider,
          socialAccountId: t.social_account_id,
          status: t.status,
          publishedAt: t.published_at,
        });
        byPost.set(t.post_id, list);
      }
      return posts.map((p) => ({
        id: p.id,
        workspaceId: p.workspace_id,
        body: p.body,
        status: p.status,
        scheduledAt: p.scheduled_at,
        lastPublishedAt: p.last_published_at ?? null,
        createdAt: p.created_at,
        targets: byPost.get(p.id) ?? [],
      }));
    } catch {
      return [];
    }
  }

  // Append one audit-log row (migration 0024). Fail soft: before
  // the migration the table does not exist; an audit failure must
  // never fail a publish.
  async insertAuditLog(entry: AuditLogEntry): Promise<void> {
    try {
      await this.rest("audit_log", {
        method: "POST",
        body: JSON.stringify({
          workspace_id: entry.workspaceId,
          actor_user_id: entry.actorUserId,
          actor_display: entry.actorDisplay,
          action: entry.action,
          entity_type: entry.entityType ?? null,
          entity_id: entry.entityId ?? null,
          platform: entry.platform ?? null,
          account_name: entry.accountName ?? null,
          account_id: entry.accountId ?? null,
          metadata: entry.metadata ?? {},
        }),
      });
    } catch {
      // Pre-migration or transient failure: publishing continues.
    }
  }

  async listDue(now: string): Promise<DueTarget[]> {
    let posts: PostRow[];
    try {
      // Phase C (migration 0025): first_comment rides along so the
      // scheduler can post it right after publishing.
      posts = await this.rest<PostRow[]>(
        `posts?select=id,workspace_id,body,media,scheduled_at,youtube_privacy,status,approved_at,duplicate_override,first_comment&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(now)}`,
      );
    } catch {
      try {
        // Phase 3 (migration 0024): approval stamp + duplicate
        // override ride along so runScheduler can fail closed.
        posts = await this.rest<PostRow[]>(
          `posts?select=id,workspace_id,body,media,scheduled_at,youtube_privacy,status,approved_at,duplicate_override&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(now)}`,
        );
      } catch {
        // Pre-migration 0024: columns do not exist yet — legacy select.
        posts = await this.rest<PostRow[]>(
          `posts?select=id,workspace_id,body,media,scheduled_at,youtube_privacy&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(now)}`,
        );
      }
    }
    if (posts.length === 0) return [];
    const ids = posts.map((p) => p.id).join(",");
    const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
    const targets = await this.rest<TargetRow[]>(
      `post_targets?select=id,post_id,social_account_id,status,locked_at,social_accounts(provider)` +
        `&post_id=in.(${ids})&status=eq.pending` +
        `&or=(locked_at.is.null,locked_at.lt.${encodeURIComponent(staleCutoff)})`,
    );
    const byId = new Map(posts.map((p) => [p.id, p]));
    return targets
      .filter((t) => t.social_accounts?.provider)
      .map((t) => {
        const post = byId.get(t.post_id) as PostRow;
        const media = (post.media ?? [])
          .map((m) => resolveMediaItem(this.url, m))
          .filter((m): m is MediaInput => m !== null);
        const youtubePrivacy: YouTubePrivacy | undefined = isYouTubePrivacy(post.youtube_privacy)
          ? post.youtube_privacy
          : undefined;
        return {
          targetId: t.id,
          postId: t.post_id,
          workspaceId: post.workspace_id,
          platform: t.social_accounts?.provider as PlatformId,
          accountId: t.social_account_id,
          body: post.body,
          media: media.length > 0 ? media : undefined,
          scheduledAt: post.scheduled_at,
          postStatus: post.status ?? "scheduled",
          approvedAt: post.approved_at ?? null,
          duplicateOverride: post.duplicate_override ?? false,
          youtubePrivacy,
          firstComment: post.first_comment ?? null,
        };
      });
  }

  async claimTarget(targetId: string, attemptId: string): Promise<boolean> {
    const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
    const rows = await this.rest<TargetRow[]>(
      `post_targets?id=eq.${targetId}&status=eq.pending` +
        `&or=(locked_at.is.null,locked_at.lt.${encodeURIComponent(staleCutoff)})`,
      {
        method: "PATCH",
        body: JSON.stringify({
          locked_at: new Date().toISOString(),
          attempt_id: attemptId,
        }),
      },
    );
    return rows.length === 1;
  }

  async markPublished(targetId: string, externalId: string, publishedAt: string, url?: string): Promise<void> {
    const base = {
      status: "published",
      locked_at: null,
      attempt_id: null,
      external_id: externalId,
      published_at: publishedAt,
      error: null,
    };
    const patch = async (withUrl: boolean): Promise<void> => {
      await this.rest(`post_targets?id=eq.${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...base,
          // The public permalink, when the provider returned one
          // (migration 0022: post_targets.external_url).
          ...(withUrl && url ? { external_url: url } : {}),
        }),
      });
    };
    try {
      await patch(true);
    } catch (err) {
      // Fail soft when migration 0022 has not been applied yet (no
      // external_url column): a successful publish must still be
      // recorded — retry once without the permalink. A real failure
      // (auth, network, RLS) fails the retry too and still throws.
      if (!url) throw err;
      await patch(false);
    }
  }

  async markFailed(targetId: string, error: string): Promise<void> {
    await this.rest(`post_targets?id=eq.${targetId}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "failed",
        locked_at: null,
        attempt_id: null,
        error,
      }),
    });
  }

  // Phase C first comment (migration 0025). Claim = conditional
  // PATCH to 'publishing' only from null/pending or a stale
  // 'publishing' claim (attempted > STALE_LOCK_MS ago): exactly one
  // run wins, mirroring claimTarget. Pre-migration the columns do
  // not exist and the PATCH throws — claim returns false so the
  // scheduler records 'skipped' instead of crashing.
  async claimFirstComment(targetId: string, nowIso: string): Promise<boolean> {
    const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
    try {
      const rows = await this.rest<{ id: string }[]>(
        `post_targets?id=eq.${targetId}&status=eq.published` +
          `&or=(first_comment_status.is.null,first_comment_status.eq.pending,` +
          `and(first_comment_status.eq.publishing,first_comment_attempted_at.lt.${encodeURIComponent(staleCutoff)}))`,
        {
          method: "PATCH",
          body: JSON.stringify({
            first_comment_status: "publishing",
            first_comment_attempted_at: nowIso,
          }),
        },
      );
      return rows.length === 1;
    } catch {
      return false;
    }
  }

  async markFirstComment(
    targetId: string,
    status: FirstCommentStatus,
    opts?: { commentId?: string | null; error?: string | null },
  ): Promise<void> {
    try {
      await this.rest(`post_targets?id=eq.${targetId}`, {
        method: "PATCH",
        body: JSON.stringify({
          first_comment_status: status,
          first_comment_id: opts?.commentId ?? null,
          first_comment_error: opts?.error ?? null,
          first_comment_attempted_at: new Date().toISOString(),
        }),
      });
    } catch {
      // Pre-migration 0025: nothing to record into yet.
    }
  }

  // Published targets whose first comment is pending (manual retry)
  // or stale-publishing (crashed run), joined with the post's
  // first_comment text + workspace. Fail soft to [] pre-migration.
  async listDueFirstComments(_nowIso: string): Promise<DueFirstComment[]> {
    try {
      const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
      const targets = await this.rest<
        {
          id: string;
          post_id: string;
          social_account_id: string;
          external_id: string | null;
          social_accounts: { provider: string } | null;
        }[]
      >(
        `post_targets?select=id,post_id,social_account_id,external_id,social_accounts(provider)` +
          `&status=eq.published` +
          `&or=(first_comment_status.eq.pending,` +
          `and(first_comment_status.eq.publishing,first_comment_attempted_at.lt.${encodeURIComponent(staleCutoff)}))`,
      );
      if (targets.length === 0) return [];
      const postIds = [...new Set(targets.map((t) => t.post_id))].join(",");
      const posts = await this.rest<
        { id: string; workspace_id: string; first_comment: string | null }[]
      >(`posts?select=id,workspace_id,first_comment&id=in.(${postIds})`);
      const byId = new Map(posts.map((p) => [p.id, p]));
      return targets
        .filter((t) => {
          const post = byId.get(t.post_id);
          return (
            t.social_accounts?.provider &&
            t.external_id &&
            post?.first_comment?.trim()
          );
        })
        .map((t) => {
          const post = byId.get(t.post_id) as {
            workspace_id: string;
            first_comment: string;
          };
          return {
            targetId: t.id,
            postId: t.post_id,
            workspaceId: post.workspace_id,
            platform: t.social_accounts?.provider as PlatformId,
            accountId: t.social_account_id,
            externalId: t.external_id as string,
            firstComment: post.first_comment,
          };
        });
    } catch {
      return [];
    }
  }

  // Connection-health stamp (migration 0025): non-secret metadata
  // only. Fail soft pre-migration.
  async markAccountVerified(accountId: string, nowIso: string): Promise<void> {
    try {
      await this.rest(`social_accounts?id=eq.${accountId}`, {
        method: "PATCH",
        body: JSON.stringify({ last_verified_at: nowIso }),
      });
    } catch {
      // Pre-migration 0025: health panel shows status only.
    }
  }

  async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
    const rows = await this.rest<TargetRow[]>(
      `post_targets?select=id,status,social_accounts(provider)&post_id=eq.${postId}`,
    );
    return rows.map((r) => ({
      targetId: r.id,
      platform: r.social_accounts?.provider as PlatformId,
      status: r.status,
    }));
  }

  async markPostPublished(postId: string, publishedAt?: string): Promise<void> {
    // Phase 11: stamp last_published_at so the recycle clock restarts
    // from this publish (migration 0011).
    await this.rest(`posts?id=eq.${postId}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "published",
        last_published_at: publishedAt ?? new Date().toISOString(),
      }),
    });
  }

  /**
   * Phase 11 evergreen — find published evergreen posts due for a
   * re-post. Selection rules (mirrored in evergreen.ts):
   *  - post is_evergreen, status=published, not per-post paused;
   *  - its workspace is not master-paused (workspaces.evergreen_paused);
   *  - it has at least one target and EVERY target is published (a
   *    partially failed post never recycles — a human must fix it);
   *  - last publish (posts.last_published_at, falling back to the
   *    newest target published_at for pre-migration rows) is at least
   *    recycle_interval_days ago.
   */
  async listDueEvergreen(now: string): Promise<EvergreenCandidate[]> {
    const posts = await this.rest<EvergreenPostRow[]>(
      `posts?select=id,workspace_id,recycle_interval_days,last_published_at` +
        `&status=eq.published&is_evergreen=eq.true&evergreen_paused=eq.false`,
    );
    if (posts.length === 0) return [];
    const nowDate = new Date(now);

    const workspaceIds = [...new Set(posts.map((p) => p.workspace_id))].join(",");
    const workspaces = await this.rest<WorkspaceRow[]>(
      `workspaces?select=id,evergreen_paused&id=in.(${workspaceIds})`,
    );
    const pausedWorkspaces = new Set(
      workspaces.filter((w) => w.evergreen_paused).map((w) => w.id),
    );

    const ids = posts.map((p) => p.id).join(",");
    const targets = await this.rest<EvergreenTargetRow[]>(
      `post_targets?select=post_id,status,published_at&post_id=in.(${ids})`,
    );
    const targetsByPost = new Map<string, EvergreenTargetRow[]>();
    for (const t of targets) {
      const list = targetsByPost.get(t.post_id) ?? [];
      list.push(t);
      targetsByPost.set(t.post_id, list);
    }

    const out: EvergreenCandidate[] = [];
    for (const post of posts) {
      if (pausedWorkspaces.has(post.workspace_id)) continue;
      const postTargets = targetsByPost.get(post.id) ?? [];
      if (postTargets.length === 0) continue;
      if (!postTargets.every((t) => t.status === "published")) continue;
      const targetLast = postTargets
        .map((t) => t.published_at)
        .filter((d): d is string => Boolean(d))
        .sort()
        .at(-1);
      const lastPublishedAt = post.last_published_at ?? targetLast ?? null;
      const intervalDays = normalizeIntervalDays(post.recycle_interval_days);
      if (
        !isEvergreenDue(lastPublishedAt, intervalDays, nowDate, {
          postPaused: false,
          workspacePaused: false,
        })
      ) {
        continue;
      }
      const next = nextRecycleAt(lastPublishedAt, intervalDays) as Date;
      out.push({
        postId: post.id,
        workspaceId: post.workspace_id,
        intervalDays,
        lastPublishedAt: lastPublishedAt as string,
        nextRecycleAt: next.toISOString(),
      });
    }
    return out;
  }

  /**
   * Phase 11 evergreen — re-queue a due evergreen post through the
   * normal publish path: its published targets go back to `pending`
   * and the post goes back to `scheduled` with scheduled_at = now, so
   * the run's listDue picks it up and publishes it (claim + provider
   * dedupe still apply). No re-approval: the post was approved once
   * when it first published. last_published_at is left untouched —
   * it is re-stamped when this re-post lands.
   */
  async requeueEvergreen(postId: string, now: string): Promise<void> {
    await this.rest(`post_targets?post_id=eq.${postId}&status=eq.published`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "pending",
        locked_at: null,
        attempt_id: null,
        error: null,
        published_at: null,
      }),
    });
    await this.rest(`posts?id=eq.${postId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "scheduled", scheduled_at: now }),
    });
  }

  async markPostFailed(postId: string): Promise<void> {
    await this.rest(`posts?id=eq.${postId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "failed" }),
    });
  }

  // -- Content queues (Phase 11, migration 0010) ------------------------
  // Same REST + claim conventions as the post store above. The Worker
  // reads queues with the service role key, so RLS (workspace members
  // only) does not apply here; the browser client never sees these
  // rows except through its own RLS policies.

  async listDueQueues(now: string): Promise<DueQueue[]> {
    const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
    const queues = await this.rest<QueueRow[]>(
      `queues?select=id,workspace_id,name,platforms,cadence_type,time_of_day,interval_days,days_of_week,timezone,status,next_run_at,created_at,locked_at` +
        `&status=eq.active` +
        `&or=(next_run_at.is.null,next_run_at.lte.${encodeURIComponent(now)})` +
        `&or=(locked_at.is.null,locked_at.lt.${encodeURIComponent(staleCutoff)})`,
    );
    if (queues.length === 0) return [];
    const queueIds = queues.map((q) => q.id).join(",");
    const items = await this.rest<QueueItemRow[]>(
      `queue_items?select=id,queue_id,post_id,position,status&queue_id=in.(${queueIds})&status=eq.queued&order=position.asc`,
    );
    // Lowest-position queued item per queue (the REST order is
    // global, so pick the first per queue in code).
    const nextByQueue = new Map<string, QueueItemRow>();
    for (const item of items) {
      if (!nextByQueue.has(item.queue_id)) nextByQueue.set(item.queue_id, item);
    }
    const postIds = [...nextByQueue.values()].map((i) => i.post_id);
    let postsById = new Map<string, QueuePostRow>();
    let existingByPost = new Map<string, PlatformId[]>();
    if (postIds.length > 0) {
      const ids = postIds.join(",");
      const posts = await this.rest<QueuePostRow[]>(
        `posts?select=id,body,media,status,scheduled_at,youtube_privacy&id=in.(${ids})`,
      );
      postsById = new Map(posts.map((p) => [p.id, p]));
      const targets = await this.rest<QueueTargetRow[]>(
        `post_targets?select=post_id,social_accounts(provider)&post_id=in.(${ids})&status=eq.pending`,
      );
      for (const t of targets) {
        const provider = t.social_accounts?.provider as PlatformId | undefined;
        if (!provider) continue;
        const list = existingByPost.get(t.post_id) ?? [];
        list.push(provider);
        existingByPost.set(t.post_id, list);
      }
    }
    return queues.map((q) => {
      const itemRow = nextByQueue.get(q.id);
      let item: DueQueueItem | null = null;
      if (itemRow) {
        const post = postsById.get(itemRow.post_id);
        if (post) {
          const media = (post.media ?? [])
            .map((m) => resolveMediaItem(this.url, m))
            .filter((m): m is MediaInput => m !== null);
          item = {
            queueItemId: itemRow.id,
            postId: post.id,
            postStatus: post.status,
            body: post.body,
            media: media.length > 0 ? media : undefined,
            youtubePrivacy: isYouTubePrivacy(post.youtube_privacy)
              ? post.youtube_privacy
              : undefined,
            existingPlatforms: existingByPost.get(post.id) ?? [],
          };
        }
      }
      const cadence: QueueCadence = {
        type: q.cadence_type,
        timeOfDay: q.time_of_day,
        ...(q.interval_days != null ? { intervalDays: q.interval_days } : {}),
        ...(q.days_of_week != null ? { daysOfWeek: q.days_of_week } : {}),
      };
      return {
        queueId: q.id,
        workspaceId: q.workspace_id,
        name: q.name,
        platforms: (q.platforms ?? []) as PlatformId[],
        cadence,
        timezone: q.timezone,
        // Day 0 for every_n_days: the queue's creation date in its timezone.
        anchorDate: zonedDateKey(new Date(q.created_at), q.timezone),
        nextRunAt: q.next_run_at,
        item,
      };
    });
  }

  async claimQueue(queueId: string, attemptId: string): Promise<boolean> {
    const staleCutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString();
    const rows = await this.rest<QueueRow[]>(
      `queues?id=eq.${queueId}&status=eq.active` +
        `&or=(locked_at.is.null,locked_at.lt.${encodeURIComponent(staleCutoff)})`,
      {
        method: "PATCH",
        body: JSON.stringify({
          locked_at: new Date().toISOString(),
          attempt_id: attemptId,
        }),
      },
    );
    return rows.length === 1;
  }

  async scheduleQueueItem(
    queueItemId: string,
    postId: string,
    platforms: PlatformId[],
    scheduledAt: string,
  ): Promise<void> {
    // Approval gate, enforced again at the write: only a post that is
    // already 'scheduled' (approved) may have its scheduled_at moved.
    // If the post was un-approved between the drain read and this
    // write, zero rows match and we throw instead of publishing it.
    const posts = await this.rest<{ id: string; workspace_id: string }[]>(
      `posts?select=id,workspace_id&id=eq.${postId}&status=eq.scheduled`,
      {
        method: "PATCH",
        body: JSON.stringify({ scheduled_at: scheduledAt }),
      },
    );
    if (posts.length !== 1) {
      throw new Error(
        `queue item ${queueItemId}: post ${postId} is not scheduled (approval changed?) — refusing to publish`,
      );
    }
    const workspaceId = posts[0]?.workspace_id;
    // Create pending targets for the queue's platforms that lack one.
    // Platforms with no connected social account are skipped here —
    // the post still goes out on the connected ones.
    const existing = await this.rest<QueueTargetRow[]>(
      `post_targets?select=post_id,social_accounts(provider)&post_id=eq.${postId}&status=eq.pending`,
    );
    const have = new Set(
      existing
        .map((t) => t.social_accounts?.provider)
        .filter((p): p is string => Boolean(p)),
    );
    const missing = platforms.filter((p) => !have.has(p));
    if (missing.length > 0 && workspaceId) {
      const accounts = await this.rest<{ id: string; provider: string }[]>(
        `social_accounts?select=id,provider&workspace_id=eq.${workspaceId}&status=eq.active`,
      );
      const byProvider = new Map(accounts.map((a) => [a.provider, a.id]));
      const rows = missing
        .map((p) => byProvider.get(p))
        .filter((id): id is string => Boolean(id))
        .map((accountId) => ({
          post_id: postId,
          social_account_id: accountId,
          status: "pending",
        }));
      if (rows.length > 0) {
        await this.rest(`post_targets`, {
          method: "POST",
          body: JSON.stringify(rows),
        });
      }
    }
    await this.rest(`queue_items?id=eq.${queueItemId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "scheduled", error: null }),
    });
  }

  async skipQueueItem(queueItemId: string, reason: string): Promise<void> {
    await this.rest(`queue_items?id=eq.${queueItemId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "skipped", error: reason }),
    });
  }

  async advanceQueue(
    queueId: string,
    nextRunAt: string | null,
    lastRunAt: string,
  ): Promise<void> {
    await this.rest(`queues?id=eq.${queueId}`, {
      method: "PATCH",
      body: JSON.stringify({
        next_run_at: nextRunAt,
        last_run_at: lastRunAt,
        locked_at: null,
        attempt_id: null,
        // The cadence can no longer fire — pause instead of spinning
        // every minute on a queue that will never be due again.
        ...(nextRunAt === null ? { status: "paused" } : {}),
      }),
    });
  }

  async markQueueItemStatus(
    queueItemId: string,
    status: "published" | "failed",
  ): Promise<void> {
    await this.rest(`queue_items?id=eq.${queueItemId}`, {
      method: "PATCH",
      body: JSON.stringify({ status, error: null }),
    });
  }

  async listScheduledQueueItems(): Promise<
    { queueId: string; queueItemId: string; postId: string }[]
  > {
    const rows = await this.rest<QueueItemRow[]>(
      `queue_items?select=id,queue_id,post_id,position,status&status=eq.scheduled`,
    );
    return rows.map((r) => ({
      queueId: r.queue_id,
      queueItemId: r.id,
      postId: r.post_id,
    }));
  }
  // -- Outbound webhooks (Phase 11, migration 0017) --------------------
  // Service role only: the browser never reads signing_secret (see the
  // migration comment), so these queries run with the service key.
  async listWebhookSubscriptions(workspaceId: string): Promise<WebhookSubscription[]> {
    const rows = await this.rest<SubscriptionRow[]>(
      `webhook_subscriptions?select=id,workspace_id,url,events,signing_secret,enabled,created_at&workspace_id=eq.${encodeURIComponent(workspaceId)}&enabled=eq.true&order=created_at.asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      url: r.url,
      events: (r.events ?? []).filter((e): e is WebhookSubscription["events"][number] =>
        e === "post.published" || e === "post.failed" || e === "inbox.message_received",
      ),
      signingSecret: r.signing_secret,
      enabled: r.enabled,
      createdAt: r.created_at,
    }));
  }

  async recordWebhookDelivery(delivery: WebhookDeliveryInput): Promise<void> {
    await this.rest("webhook_deliveries", {
      method: "POST",
      body: JSON.stringify({
        subscription_id: delivery.subscriptionId,
        workspace_id: delivery.workspaceId,
        event: delivery.event,
        payload: delivery.payload,
        http_status: delivery.httpStatus,
        attempts: delivery.attempts,
        error: delivery.error ?? null,
        delivered_at: delivery.deliveredAt,
      }),
    });
  }
}

interface QueueRow {
  id: string;
  workspace_id: string;
  name: string;
  platforms: string[];
  cadence_type: "daily" | "every_n_days" | "times_per_week";
  time_of_day: string;
  interval_days: number | null;
  days_of_week: number[] | null;
  timezone: string;
  status: "active" | "paused";
  next_run_at: string | null;
  created_at: string;
  locked_at: string | null;
}

interface QueueItemRow {
  id: string;
  queue_id: string;
  post_id: string;
  position: number;
  status: string;
}

interface QueuePostRow {
  id: string;
  body: string;
  media:
    | { url?: string; kind: "image" | "video"; altText?: string; storagePath?: string }[]
    | null;
  status: "draft" | "pending_approval" | "scheduled" | "published" | "failed";
  scheduled_at: string | null;
  youtube_privacy: string | null;
}

interface QueueTargetRow {
  post_id: string;
  social_accounts: { provider: string } | null;
}

interface SubscriptionRow {
  id: string;
  workspace_id: string;
  url: string;
  events: string[] | null;
  signing_secret: string;
  enabled: boolean;
  created_at: string;
}
