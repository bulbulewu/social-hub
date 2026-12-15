// Supabase MetricsStore — production store for the metrics Worker
// (Phase 9). REST over the service role key from Worker secrets only.
// Upsert uses on_conflict on the (post_target_id, external_id, day)
// unique index from migration 0005.
import type { KeywordAlert, KeywordMonitor, Mention } from "@social-hub/core";
import type { MetricSnapshot } from "@social-hub/core";
import type { MetricsStore, PublishedTarget } from "./metrics";

interface TargetRow {
  id: string;
  post_id: string;
  status: string;
  /** Platform-side post id, written by the scheduler (migration 0002). */
  external_id?: string | null;
  posts?: { workspace_id: string; scheduled_at: string | null } | null;
  social_accounts?: { provider: string } | null;
}

export class SupabaseMetricsStore implements MetricsStore {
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
    if (!res.ok) throw new Error(`Supabase REST ${res.status} on ${path}`);
    return (await res.json()) as T;
  }

  async listPublishedTargets(): Promise<PublishedTarget[]> {
    const rows = await this.rest<TargetRow[]>(
      `post_targets?select=id,post_id,status,external_id,social_accounts(provider),posts(workspace_id,scheduled_at)&status=eq.published`,
    );
    return rows
      .filter((r) => r.posts?.workspace_id && r.social_accounts?.provider)
      .map((r) => {
        const scheduled = r.posts?.scheduled_at ?? new Date().toISOString();
        const d = new Date(scheduled);
        return {
          targetId: r.id,
          postId: r.post_id,
          workspaceId: r.posts?.workspace_id ?? "",
          platform: r.social_accounts?.provider as PublishedTarget["platform"],
          // external_id is written by the scheduler on publish
          // (migration 0002); fall back to the target id when a
          // legacy row has none, so the pull still runs.
          externalId: r.external_id ?? r.id,
          date: scheduled.slice(0, 10),
          hour: d.getUTCHours(),
        };
      });
  }

  async upsertMetric(
    s: MetricSnapshot & { workspaceId: string; targetId: string },
  ): Promise<void> {
    const base = {
      workspace_id: s.workspaceId,
      post_id: s.postId,
      post_target_id: s.targetId,
      provider: s.platform,
      external_id: s.externalId,
      fetched_at: s.fetchedAt,
    };
    try {
      // Migration 0024 shape: unavailable fields are NULL.
      await this.rest("metrics", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          ...base,
          reach: s.reach,
          views: s.views ?? s.impressions,
          impressions: s.impressions,
          likes: s.likes,
          comments: s.comments,
          shares: s.shares,
          unavailable_fields: s.unavailableFields ?? [],
        }),
      });
    } catch {
      // Pre-0024: NOT NULL columns, no views/unavailable_fields.
      await this.rest("metrics", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          ...base,
          reach: s.reach ?? 0,
          impressions: s.impressions ?? 0,
          likes: s.likes ?? 0,
          comments: s.comments ?? 0,
          shares: s.shares ?? 0,
        }),
      });
    }
  }

  async listMonitors(): Promise<KeywordMonitor[]> {
    const rows = await this.rest<
      { id: string; workspace_id: string; keyword: string; platform: string; enabled: boolean; created_at: string }[]
    >(`keyword_monitors?select=id,workspace_id,keyword,platform,enabled,created_at`);
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      keyword: r.keyword,
      platform: r.platform as KeywordMonitor["platform"],
      enabled: r.enabled,
      createdAt: r.created_at,
    }));
  }

  async listSeenMentionIds(workspaceId: string): Promise<Set<string>> {
    const rows = await this.rest<{ external_id: string }[]>(
      `inbox_messages?select=external_id&workspace_id=eq.${workspaceId}&channel=eq.keyword_alert`,
    );
    return new Set(rows.map((r) => r.external_id));
  }

  async insertAlert(alert: KeywordAlert & { workspaceId: string }): Promise<void> {
    await this.rest("inbox_messages", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: alert.workspaceId,
        provider: alert.platform,
        external_id: alert.mentionId,
        sender_id: alert.author || "youtube",
        sender_name: alert.author,
        body: `[Keyword alert: ${alert.keyword}] ${alert.text}`,
        channel: "keyword_alert",
        status: "new",
      }),
    });
  }

  async markMonitorAlert(monitorId: string, mentionId: string): Promise<void> {
    await this.rest(`keyword_monitors?id=eq.${monitorId}`, {
      method: "PATCH",
      body: JSON.stringify({ last_alert_id: mentionId }),
    });
  }
}

// Re-exported so the test file can type its fake mentions.
export type { Mention };
