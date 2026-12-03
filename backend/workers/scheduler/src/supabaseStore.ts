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

export class SupabaseStore implements PostStore, WebhookStore {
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
      `posts?select=id,workspace_id,body,media,scheduled_at,youtube_privacy&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(now)}`,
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
          workspaceId: post.workspace_id,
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
      `post_targets?select=id,status,social_accounts(provider)&post_id=eq.${postId}`,
    );
    return rows.map((r) => ({
      targetId: r.id,
      platform: r.social_accounts?.provider as PlatformId,
      status: r.status,
    }));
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

interface SubscriptionRow {
  id: string;
  workspace_id: string;
  url: string;
  events: string[] | null;
  signing_secret: string;
  enabled: boolean;
  created_at: string;
}
