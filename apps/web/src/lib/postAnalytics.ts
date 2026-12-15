// Real per-post analytics for the web app (v0.4.0 Phase 3,
// spec item 7).
//
// Live mode: published post_targets of the CURRENT workspace +
// the latest stored `metrics` snapshot per target (written by the
// scheduler Worker's POST /analytics/refresh or the nightly
// metrics Worker). A target with no snapshot yet is a placeholder
// row (fetchedAt=null) so the UI shows "no data yet", never a
// fake zero. Fields a platform does not expose are null ("—"):
// post-0024 rows store NULL + unavailable_fields; pre-0024 rows
// stored 0 for unavailable fields, so those are re-derived from
// the platform's field map here.
//
// Demo mode: published demo posts with NO metrics (labelled demo
// in the UI) — demo numbers are never presented as analytics.
import type { StoredPostMetric } from "@social-hub/core";
import {
  metricFieldsFor,
  type MetricField,
  type PlatformId,
} from "@social-hub/providers";
import { appMode, supabase } from "./supabase";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";
import type { Post } from "./demo";

export interface PostAnalyticsRow extends StoredPostMetric {
  bodyPreview: string;
  /** True when the connection is demo/unverified (no real metrics). */
  demo: boolean;
}

interface MetricRow {
  post_target_id: string | null;
  reach: number | null;
  views?: number | null;
  impressions: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  unavailable_fields?: string[] | null;
  fetched_at: string;
}

function fieldValue(
  platform: PlatformId,
  field: MetricField,
  row: MetricRow,
): number | null {
  const available = new Set(metricFieldsFor(platform));
  if (!available.has(field)) return null;
  const raw =
    field === "views" ? (row.views ?? row.impressions) : row[field];
  return typeof raw === "number" ? raw : null;
}

/** Map one stored metrics row onto display fields (pure). */
export function mapMetricRow(
  platform: PlatformId,
  row: MetricRow,
): Pick<StoredPostMetric, "reach" | "views" | "likes" | "comments" | "shares" | "fetchedAt"> {
  return {
    reach: fieldValue(platform, "reach", row),
    views: fieldValue(platform, "views", row),
    likes: fieldValue(platform, "likes", row),
    comments: fieldValue(platform, "comments", row),
    shares: fieldValue(platform, "shares", row),
    fetchedAt: row.fetched_at,
  };
}

interface TargetJoinRow {
  id: string;
  post_id: string;
  social_account_id: string;
  external_id: string | null;
  external_url?: string | null;
  published_at: string | null;
  posts: { workspace_id: string; body: string } | null;
  social_accounts: {
    provider: string;
    display_name: string | null;
    external_account_id: string | null;
    status: string;
  } | null;
}

/** Published targets + latest snapshots for one workspace. */
export async function loadPostAnalytics(
  workspaceId: string,
): Promise<PostAnalyticsRow[]> {
  if (appMode !== "live" || !supabase) return [];
  const selectWithUrl =
    "id,post_id,social_account_id,external_id,external_url,published_at," +
    "posts!inner(workspace_id,body),social_accounts(provider,display_name,external_account_id,status)";
  let { data, error } = await supabase
    .from("post_targets")
    .select(selectWithUrl)
    .eq("status", "published")
    .eq("posts.workspace_id", workspaceId)
    .order("published_at", { ascending: false })
    .limit(100);
  if (error) {
    // Pre-migration 0022: no external_url column.
    ({ data, error } = await supabase
      .from("post_targets")
      .select(selectWithUrl.replace("external_url,", ""))
      .eq("status", "published")
      .eq("posts.workspace_id", workspaceId)
      .order("published_at", { ascending: false })
      .limit(100));
  }
  if (error || !data) return [];
  const targets = (data as unknown as TargetJoinRow[]).filter(
    (t) => t.posts?.workspace_id === workspaceId && t.social_accounts?.provider,
  );
  if (targets.length === 0) return [];
  const { data: metricData } = await supabase
    .from("metrics")
    .select("*")
    .eq("workspace_id", workspaceId)
    .in(
      "post_target_id",
      targets.map((t) => t.id),
    )
    .order("fetched_at", { ascending: false });
  const latestByTarget = new Map<string, MetricRow>();
  for (const row of (metricData ?? []) as MetricRow[]) {
    if (row.post_target_id && !latestByTarget.has(row.post_target_id)) {
      latestByTarget.set(row.post_target_id, row);
    }
  }
  return targets.map((t) => {
    const platform = t.social_accounts?.provider as PlatformId;
    const snapshot = latestByTarget.get(t.id);
    const mapped = snapshot
      ? mapMetricRow(platform, snapshot)
      : {
          reach: null,
          views: null,
          likes: null,
          comments: null,
          shares: null,
          fetchedAt: null,
        };
    return {
      targetId: t.id,
      postId: t.post_id,
      workspaceId,
      platform,
      accountId: t.social_account_id,
      accountName: t.social_accounts?.display_name ?? null,
      externalAccountId: t.social_accounts?.external_account_id ?? null,
      externalId: t.external_id ?? "",
      externalUrl: t.external_url ?? null,
      publishedAt: t.published_at,
      ...mapped,
      bodyPreview: (t.posts?.body ?? "").slice(0, 120),
      demo: t.social_accounts?.status !== "active",
    };
  });
}

/** Demo-mode rows: published demo posts, no metrics, labelled. */
export function demoPostAnalyticsRows(posts: Post[], workspaceId: string): PostAnalyticsRow[] {
  const rows: PostAnalyticsRow[] = [];
  for (const post of posts) {
    if (post.workspaceId !== workspaceId || post.status !== "published") continue;
    for (const target of post.targets) {
      if (target.status !== "published") continue;
      rows.push({
        targetId: target.id,
        postId: post.id,
        workspaceId,
        platform: target.platform as PlatformId,
        accountId: target.socialAccountId ?? null,
        accountName: null,
        externalAccountId: null,
        externalId: target.externalId ?? "",
        externalUrl: target.externalUrl ?? null,
        publishedAt: target.publishedAt ?? post.lastPublishedAt ?? null,
        reach: null,
        views: null,
        likes: null,
        comments: null,
        shares: null,
        fetchedAt: null,
        bodyPreview: post.body.slice(0, 120),
        demo: true,
      });
    }
  }
  return rows;
}

export interface RefreshOutcome {
  ok: boolean;
  refreshed: number;
  failed: number;
  unavailable: number;
  /** Per-target partial failures (sanitized by the Worker). */
  failures: { targetId: string; platform: string; category: string; message: string }[];
  error?: string;
}

/** POST /analytics/refresh on the scheduler Worker (JWT auth). */
export async function refreshPostAnalytics(
  workspaceId: string,
  deps: {
    fetchFn?: typeof fetch;
    getAccessToken?: () => Promise<string | null>;
  } = {},
): Promise<RefreshOutcome> {
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const getAccessToken =
    deps.getAccessToken ??
    (async () => {
      if (!supabase) return null;
      const { data } = await supabase.auth.getSession();
      return data.session?.access_token ?? null;
    });
  const accessToken = await getAccessToken();
  if (!accessToken) {
    return { ok: false, refreshed: 0, failed: 0, unavailable: 0, failures: [], error: "signin" };
  }
  let res: Response;
  try {
    res = await fetchFn(`${SCHEDULER_WORKER_URL}/analytics/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ workspaceId }),
    });
  } catch {
    return { ok: false, refreshed: 0, failed: 0, unavailable: 0, failures: [], error: "network" };
  }
  const body = (await res.json().catch(() => ({}))) as {
    refreshed?: number;
    failed?: number;
    unavailable?: number;
    error?: string;
    results?: {
      targetId: string;
      platform: string;
      outcome: string;
      errorCategory?: string;
      error?: string;
    }[];
  };
  if (!res.ok) {
    return {
      ok: false,
      refreshed: 0,
      failed: 0,
      unavailable: 0,
      failures: [],
      error: body.error ?? `http-${res.status}`,
    };
  }
  return {
    ok: true,
    refreshed: body.refreshed ?? 0,
    failed: body.failed ?? 0,
    unavailable: body.unavailable ?? 0,
    failures: (body.results ?? [])
      .filter((r) => r.outcome !== "ok")
      .map((r) => ({
        targetId: r.targetId,
        platform: r.platform,
        category: r.errorCategory ?? r.outcome,
        message: r.error ?? "",
      })),
  };
}
