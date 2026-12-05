// Supabase store for the RSS Worker (Phase 3, Prompt 3.4).
//
// Same REST pattern as the scheduler's SupabaseStore (Phase 2):
// service role key from Worker secrets only, never in the repo.
// Reads rss_feeds + rss_seen (migration 0003) and inserts new posts
// into posts (+ post_targets for each target platform where a
// connected social account exists — same rule as posts.tsx).
import { parseRss, processRssItems, type RssDraft, type RssFeedConfig } from "@social-hub/core";
import type { RssStore } from "./rssWorker";

export { parseRss, processRssItems };

interface FeedRow {
  id: string;
  url: string;
  template: string;
  frequency: "hourly" | "daily" | "weekly";
  platforms: string[];
  mode: "draft" | "scheduled";
  schedule_delay_minutes: number;
}

interface SeenRow {
  guid: string;
}

interface AccountRow {
  id: string;
  provider: string;
}

export class SupabaseRssStore implements RssStore {
  private readonly url: string;
  private readonly serviceKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.url = supabaseUrl.replace(/\/+$/, "");
    this.serviceKey = serviceRoleKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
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

  async listFeeds(): Promise<RssFeedConfig[]> {
    const rows = await this.rest<FeedRow[]>(
      "rss_feeds?select=id,url,template,frequency,platforms,mode,schedule_delay_minutes",
    );
    return rows.map((r) => ({
      id: r.id,
      url: r.url,
      template: r.template,
      frequency: r.frequency,
      platforms: (r.platforms ?? []) as RssFeedConfig["platforms"],
      mode: r.mode,
      scheduleDelayMinutes: r.schedule_delay_minutes ?? 60,
    }));
  }

  async listSeenGuids(feedId: string): Promise<Set<string>> {
    const rows = await this.rest<SeenRow[]>(
      `rss_seen?select=guid&feed_id=eq.${encodeURIComponent(feedId)}`,
    );
    return new Set(rows.map((r) => r.guid));
  }

  async markSeen(feedId: string, guids: string[]): Promise<void> {
    if (guids.length === 0) return;
    await this.rest("rss_seen", {
      method: "POST",
      body: JSON.stringify(guids.map((guid) => ({ feed_id: feedId, guid }))),
    });
  }

  async createPost(draft: RssDraft, feed: RssFeedConfig): Promise<string> {
    const postId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `rss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    // The workspace is the feed's owner; resolve it from the feed row.
    const feeds = await this.rest<{ workspace_id: string }[]>(
      `rss_feeds?select=workspace_id&id=eq.${encodeURIComponent(feed.id)}`,
    );
    const workspaceId = feeds[0]?.workspace_id;
    if (!workspaceId) throw new Error(`RSS feed ${feed.id} has no workspace`);
    // posts.created_by is NOT NULL — use the workspace owner
    // (workspaces.created_by), same as the metrics growth job.
    const workspaces = await this.rest<{ created_by: string | null }[]>(
      `workspaces?select=created_by&id=eq.${encodeURIComponent(workspaceId)}&limit=1`,
    );
    const createdBy = workspaces[0]?.created_by ?? null;
    if (!createdBy) {
      throw new Error(
        `RSS feed ${feed.id} has no workspace owner: workspace ${workspaceId} has no created_by, so no post can be created for it`,
      );
    }
    const status = draft.scheduledAt ? "scheduled" : "draft";
    await this.rest("posts", {
      method: "POST",
      body: JSON.stringify({
        id: postId,
        workspace_id: workspaceId,
        body: draft.body,
        media: [],
        status,
        scheduled_at: draft.scheduledAt,
        created_by: createdBy,
      }),
    });
    const accounts = await this.rest<AccountRow[]>(
      `social_accounts?select=id,provider&workspace_id=eq.${encodeURIComponent(workspaceId)}&status=eq.active`,
    );
    const targets = accounts
      .filter((a) => draft.platforms.includes(a.provider as (typeof draft.platforms)[number]))
      .map((a) => ({ post_id: postId, social_account_id: a.id, status: "pending" }));
    if (targets.length > 0) {
      await this.rest("post_targets", { method: "POST", body: JSON.stringify(targets) });
    }
    return postId;
  }

  async markFeedError(feedId: string, error: string | null): Promise<void> {
    await this.rest(`rss_feeds?id=eq.${encodeURIComponent(feedId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        last_checked_at: new Date().toISOString(),
        last_error: error,
      }),
    });
  }
}
