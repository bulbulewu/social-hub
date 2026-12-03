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
import { STALE_LOCK_MS, type DueTarget, type PostStore, type TargetStatus } from "./scheduler";
import type { MediaInput, PlatformId, YouTubePrivacy } from "@social-hub/providers";
import { isYouTubePrivacy } from "@social-hub/providers";
import { zonedDateKey } from "@social-hub/core";
import type {
  DueQueue,
  DueQueueItem,
  QueueStore,
} from "./queues";
import type { QueueCadence } from "@social-hub/core";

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
  body: string;
  media:
    | { url?: string; kind: "image" | "video"; altText?: string; storagePath?: string }[]
    | null;
  scheduled_at: string;
  youtube_privacy: string | null;
}

interface TargetRow {
  id: string;
  post_id: string;
  social_account_id: string;
  status: "pending" | "published" | "failed";
  locked_at: string | null;
  social_accounts: { provider: string } | null;
}

export class SupabaseStore implements PostStore, QueueStore {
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

  async listDue(now: string): Promise<DueTarget[]> {
    const posts = await this.rest<PostRow[]>(
      `posts?select=id,body,media,scheduled_at,youtube_privacy&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(now)}`,
    );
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
          platform: t.social_accounts?.provider as PlatformId,
          accountId: t.social_account_id,
          body: post.body,
          media: media.length > 0 ? media : undefined,
          scheduledAt: post.scheduled_at,
          youtubePrivacy,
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

  async markPublished(targetId: string, externalId: string, publishedAt: string): Promise<void> {
    await this.rest(`post_targets?id=eq.${targetId}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "published",
        locked_at: null,
        attempt_id: null,
        external_id: externalId,
        published_at: publishedAt,
        error: null,
      }),
    });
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

  async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
    const rows = await this.rest<TargetRow[]>(
      `post_targets?select=id,status&post_id=eq.${postId}`,
    );
    return rows.map((r) => ({ targetId: r.id, status: r.status }));
  }

  async markPostPublished(postId: string): Promise<void> {
    await this.rest(`posts?id=eq.${postId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "published" }),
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
