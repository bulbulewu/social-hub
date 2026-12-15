// POST /analytics/refresh — on-demand real per-post metrics
// (v0.4.0 Phase 3, spec item 7).
//
// Auth: the caller's Supabase JWT (Authorization header) verified
// via /auth/v1/user + workspace membership — the exact pattern of
// POST /growth/youtube/preview. Body { workspaceId, targetIds? }.
//
// For each PUBLISHED target in THAT workspace (max 50, newest
// first) the provider is resolved from that workspace+account's
// own stored credentials (index.ts buildRegistryForTargets — the
// Phase 1 account-scoped loaders; never a global or another
// workspace's token), getMetrics() is called, the result is
// normalized (unavailable fields stay null, never 0), and one
// snapshot per (target, UTC day) is upserted into `metrics` with
// fetched_at. Partial failures are reported per target with a
// sanitized error category/message; one platform failing never
// blocks the others. Demo/mock/unverified connections have no
// provider here, so they report not_connected — never fake
// numbers. Tokens never appear in the response.
import {
  analyticsUnavailableReason,
  classifyAnalyticsError,
  normalizeProviderMetrics,
  sanitizeAuditMetadata,
  type NormalizedPostMetrics,
} from "@social-hub/core";
import type { PlatformId, SocialProvider } from "@social-hub/providers";

export interface AnalyticsRefreshEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface RefreshTarget {
  targetId: string;
  postId: string;
  workspaceId: string;
  platform: PlatformId;
  accountId: string;
  accountName: string | null;
  externalAccountId: string | null;
  externalId: string;
  externalUrl: string | null;
  publishedAt: string | null;
}

export interface RefreshResultEntry {
  targetId: string;
  postId: string;
  platform: PlatformId;
  accountId: string;
  accountName: string | null;
  externalAccountId: string | null;
  externalId: string;
  externalUrl: string | null;
  publishedAt: string | null;
  outcome: "ok" | "failed" | "unavailable";
  metrics?: NormalizedPostMetrics;
  errorCategory?: string;
  error?: string;
}

export interface AnalyticsRefreshDeps {
  fetchImpl?: FetchFn;
  /** Resolve the provider for ONE target from its own workspace +
   *  account credentials. Null = not connected / unverified. */
  resolveProvider: (target: RefreshTarget) => Promise<SocialProvider | null>;
  now?: () => Date;
}

export const MAX_REFRESH_TARGETS = 50;

class RefreshError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface TargetRow {
  id: string;
  post_id: string;
  social_account_id: string;
  external_id: string | null;
  external_url?: string | null;
  published_at: string | null;
  posts: { workspace_id: string } | null;
  social_accounts: {
    provider: string;
    display_name: string | null;
    external_account_id: string | null;
    status?: string;
  } | null;
}

async function runRefresh(
  env: AnalyticsRefreshEnv,
  input: { workspaceId: string; targetIds?: string[]; authHeader: string | null },
  deps: AnalyticsRefreshDeps,
): Promise<Record<string, unknown>> {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new RefreshError(500, "Analytics refresh is not configured on the server");
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ? deps.now() : new Date();
  const { workspaceId, authHeader } = input;
  if (!workspaceId) throw new RefreshError(400, "workspaceId is required");
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new RefreshError(401, "invalid session — sign in again");
  }
  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  const rest = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
      ...init,
      headers: { ...serviceHeaders, Prefer: "return=representation", ...(init.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`Supabase REST ${res.status} on ${path.split("?")[0]}`);
    return (await res.json()) as T;
  };

  // 1. Verify the JWT, 2. workspace membership (growthPreview pattern).
  const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authHeader },
  });
  if (!userRes.ok) throw new RefreshError(401, "invalid session — sign in again");
  const user = (await userRes.json()) as { id?: string; email?: string };
  if (!user.id) throw new RefreshError(401, "invalid session — sign in again");
  const members = await rest<{ user_id: string; role: string }[]>(
    `workspace_members?select=user_id,role&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (members.length === 0) throw new RefreshError(403, "not a member of this workspace");

  // 3. Published targets of THIS workspace only.
  const wanted = (input.targetIds ?? []).filter((id) => typeof id === "string" && id);
  const rows = await rest<TargetRow[]>(
    `post_targets?select=id,post_id,social_account_id,external_id,external_url,published_at,` +
      `posts!inner(workspace_id),social_accounts(provider,display_name,external_account_id,status)` +
      `&status=eq.published&posts.workspace_id=eq.${encodeURIComponent(workspaceId)}` +
      (wanted.length > 0 ? `&id=in.(${wanted.map(encodeURIComponent).join(",")})` : "") +
      `&order=published_at.desc&limit=${MAX_REFRESH_TARGETS}`,
  ).catch(async () => {
    // Pre-migration 0022: no external_url column.
    return rest<TargetRow[]>(
      `post_targets?select=id,post_id,social_account_id,external_id,published_at,` +
        `posts!inner(workspace_id),social_accounts(provider,display_name,external_account_id,status)` +
        `&status=eq.published&posts.workspace_id=eq.${encodeURIComponent(workspaceId)}` +
        (wanted.length > 0 ? `&id=in.(${wanted.map(encodeURIComponent).join(",")})` : "") +
        `&order=published_at.desc&limit=${MAX_REFRESH_TARGETS}`,
    );
  });
  const targets: RefreshTarget[] = rows
    .filter(
      (r) =>
        r.posts?.workspace_id === workspaceId &&
        r.social_accounts?.provider &&
        r.external_id,
    )
    .map((r) => ({
      targetId: r.id,
      postId: r.post_id,
      workspaceId,
      platform: r.social_accounts?.provider as PlatformId,
      accountId: r.social_account_id,
      accountName: r.social_accounts?.display_name ?? null,
      externalAccountId: r.social_accounts?.external_account_id ?? null,
      externalId: r.external_id as string,
      externalUrl: r.external_url ?? null,
      publishedAt: r.published_at,
    }));

  // 4. Fetch + normalize + persist, per target, partial failures kept.
  const results: RefreshResultEntry[] = [];
  let refreshed = 0;
  let failed = 0;
  let unavailable = 0;
  for (const target of targets) {
    const base: RefreshResultEntry = {
      targetId: target.targetId,
      postId: target.postId,
      platform: target.platform,
      accountId: target.accountId,
      accountName: target.accountName,
      externalAccountId: target.externalAccountId,
      externalId: target.externalId,
      externalUrl: target.externalUrl,
      publishedAt: target.publishedAt,
      outcome: "failed",
    };
    const unavailableReason = analyticsUnavailableReason(target.platform);
    if (unavailableReason) {
      unavailable += 1;
      results.push({
        ...base,
        outcome: "unavailable",
        errorCategory: "unavailable",
        error: unavailableReason,
      });
      continue;
    }
    try {
      const provider = await deps.resolveProvider(target);
      if (!provider) {
        throw new Error(
          `not connected: no verified ${target.platform} connection for this workspace account`,
        );
      }
      const raw = await provider.getMetrics(target.externalId);
      const metrics = normalizeProviderMetrics(target.platform, {
        ...raw,
        fetchedAt: now.toISOString(),
      });
      await persistSnapshot(rest, workspaceId, target, metrics, now);
      refreshed += 1;
      results.push({ ...base, outcome: "ok", metrics });
    } catch (err) {
      failed += 1;
      const classified = classifyAnalyticsError(err);
      results.push({
        ...base,
        outcome: "failed",
        errorCategory: classified.category,
        error: classified.message,
      });
    }
  }

  // 5. Audit the refresh (fail soft; pre-0024 table may not exist).
  try {
    await rest("audit_log", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: workspaceId,
        actor_user_id: user.id,
        actor_display: user.email ?? null,
        action: "analytics.refreshed",
        entity_type: "workspace",
        entity_id: workspaceId,
        metadata: sanitizeAuditMetadata({ refreshed, failed, unavailable }),
      }),
    });
  } catch {
    // Audit must never fail the refresh.
  }

  return {
    ok: true,
    workspaceId,
    refreshed,
    failed,
    unavailable,
    fetchedAt: now.toISOString(),
    results,
  };
}

/** One snapshot per (target, UTC day): patch today's row or insert. */
async function persistSnapshot(
  rest: <T>(path: string, init?: RequestInit) => Promise<T>,
  workspaceId: string,
  target: RefreshTarget,
  metrics: NormalizedPostMetrics,
  now: Date,
): Promise<void> {
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const existing = await rest<{ id: string }[]>(
    `metrics?select=id&post_target_id=eq.${encodeURIComponent(target.targetId)}` +
      `&fetched_at=gte.${encodeURIComponent(dayStart)}&order=fetched_at.desc&limit=1`,
  ).catch(() => [] as { id: string }[]);
  const fullRow = {
    workspace_id: workspaceId,
    post_id: target.postId,
    post_target_id: target.targetId,
    provider: target.platform,
    external_id: target.externalId,
    reach: metrics.reach,
    views: metrics.views,
    impressions: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
    shares: metrics.shares,
    unavailable_fields: metrics.unavailableFields,
    fetched_at: metrics.fetchedAt,
  };
  // Pre-migration 0024 the old columns are NOT NULL and views /
  // unavailable_fields do not exist: store the legacy shape
  // (unavailable as 0 in the DB only — the refresh RESPONSE above
  // stays honest, and the web UI re-derives unavailable fields
  // from the platform until 0024 is applied).
  const legacyRow = {
    workspace_id: workspaceId,
    post_id: target.postId,
    post_target_id: target.targetId,
    provider: target.platform,
    external_id: target.externalId,
    reach: metrics.reach ?? 0,
    impressions: metrics.views ?? 0,
    likes: metrics.likes ?? 0,
    comments: metrics.comments ?? 0,
    shares: metrics.shares ?? 0,
    fetched_at: metrics.fetchedAt,
  };
  const write = async (row: Record<string, unknown>): Promise<void> => {
    if (existing.length > 0) {
      await rest(`metrics?id=eq.${encodeURIComponent(existing[0].id)}`, {
        method: "PATCH",
        body: JSON.stringify(row),
      });
    } else {
      await rest("metrics", { method: "POST", body: JSON.stringify(row) });
    }
  };
  try {
    await write(fullRow);
  } catch {
    await write(legacyRow);
  }
}

export async function handleAnalyticsRefresh(
  env: AnalyticsRefreshEnv,
  input: { workspaceId: string; targetIds?: string[]; authHeader: string | null },
  deps: AnalyticsRefreshDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const body = await runRefresh(env, input, deps);
    return { status: 200, body };
  } catch (err) {
    if (err instanceof RefreshError) {
      return { status: err.status, body: { error: err.message } };
    }
    console.error(
      "analytics refresh failed:",
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: "Analytics refresh failed — try again" } };
  }
}
