// Meta Graph API — Facebook Page + Instagram professional account
// (Workstream B).
//
// The Meta app exists ("Mojar Dhamaka Social Hub") and the Page
// long-lived token + the Instagram Unified Login system-user token
// (Business Integration SUAT, never expires) live in Worker
// secrets. Meta no longer offers "API setup with Instagram login"
// for newer apps, so the IG token is a Facebook-Login-family token:
// every IG call goes to graph.facebook.com with the explicit IG
// professional account id, under instagram_basic /
// instagram_content_publish (adapted 2026-12-12; the previous
// Instagram Login design called graph.instagram.com with
// instagram_business_* scopes, which this token does not carry).
//
// Config comes ONLY from Worker env (never the browser, repo, or
// localStorage). The tokens live ONLY in Worker env — no
// platform_oauth_tokens row is ever created for Meta; the
// social_accounts row is the only link between a workspace and its
// Page / IG account.
//
// Auth follows the EXACT pattern of POST /oauth/youtube/callback
// (youtubeOAuth.ts) and POST /growth/youtube/preview
// (growthPreview.ts): the caller's Supabase JWT in the Authorization
// header is verified via /auth/v1/user, then workspace membership is
// checked via workspace_members. No JWT or non-member -> 401/403.
//
// Endpoints used (Meta Graph API v26.0 on graph.facebook.com — same
// version the providers use, see packages/providers/src/facebook.ts):
//   GET  /{page-id}?fields=id,name                     Page token
//   GET  /{ig-user-id}?fields=id,username              IG token
//   GET  /{page-id}?fields=instagram_business_account,
//        connected_instagram_account                   Page token,
//        retried with the IG token (see checkIgPageLink: Graph
//        omits the linkage fields for a token without
//        instagram_basic, which the Page token does not carry)
// Publishing itself reuses FacebookProvider / InstagramProvider —
// this module never re-implements a Graph publish call.
//
// Secrets are NEVER returned and NEVER logged. Status responses
// carry booleans only.
import {
  FacebookProvider,
  InstagramProvider,
  GRAPH_HOST,
  type BaseProvider,
  type BaseProviderOptions,
} from "@social-hub/providers";

export type MetaPlatform = "facebook" | "instagram";

export function isMetaPlatform(p: string): p is MetaPlatform {
  return p === "facebook" || p === "instagram";
}

/** Worker env this module reads. The six META_* secrets are all
 *  optional: a missing one only makes its platform "not ready". */
export interface MetaEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_PAGE_ID?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_USER_ID?: string;
  META_IG_ACCESS_TOKEN?: string;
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

/**
 * Default fetch, wrapped so it is safe to call as an object method.
 * Storing the global `fetch` unbound and later calling it as
 * `deps.fetchImpl(...)` makes `this` the deps object, and Workers'
 * fetch throws "Illegal invocation: function called with incorrect
 * `this` reference" (broke Instagram connect's Page-link check,
 * 2026-12-12). The arrow wrapper always calls fetch plainly.
 */
const defaultFetch: FetchFn = (input, init) => fetch(input, init);

class MetaError extends Error {
  readonly status: number;
  /** Stable machine-readable reason, surfaced to the web app. */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Supabase REST call with the service role key (bypasses RLS on purpose). */
async function sbRest<T>(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new MetaError(500, `Supabase REST ${res.status} on ${path}`);
  }
  return (await res.json()) as T;
}

function requireSupabase(env: MetaEnv): {
  supabaseUrl: string;
  serviceKey: string;
} {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new MetaError(
      500,
      "Meta is not configured on the server (missing Worker secrets)",
    );
  }
  return { supabaseUrl, serviceKey };
}

/** Steps 1–2 of every handler (mirrors platformOAuth.ts): verify the
 *  Supabase JWT and check workspace membership. Returns the user id. */
async function verifySession(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  workspaceId: string,
  authHeader: string | null,
): Promise<string> {
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new MetaError(401, "invalid session — sign in again");
  }
  const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authHeader },
  });
  if (!userRes.ok) {
    throw new MetaError(401, "invalid session — sign in again");
  }
  const user = (await userRes.json()) as { id?: string };
  if (!user.id) {
    throw new MetaError(401, "invalid session — sign in again");
  }
  const members = await sbRest<{ user_id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (members.length === 0) {
    throw new MetaError(403, "not a member of this workspace");
  }
  return user.id;
}

// -- Store ------------------------------------------------------------
// The rows the Meta handlers read/write. The production
// implementation talks Supabase REST with the service role key
// (same conventions as platformOAuth.ts); tests inject an in-memory
// one. Nothing here ever stores a token.

export interface MetaLiveStatusRow {
  liveVerified: boolean;
  liveEnabled: boolean;
  verifiedAt: string | null;
  testPostId: string | null;
}

export interface MetaTestPostInput {
  workspaceId: string;
  body: string;
  /** Image media for the IG test post; [] for Facebook. */
  media: { kind: "image"; url: string }[];
  labels: string[];
  createdBy: string;
  platform: MetaPlatform;
  /** social_accounts row id the post_targets row points at. */
  socialAccountId: string;
  externalId: string;
  publishedAt: string;
  /** Only when the provider returned a public URL. */
  externalUrl?: string;
}

export interface MetaStore {
  getLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaLiveStatusRow | null>;
  setLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
    patch: Partial<MetaLiveStatusRow>,
  ): Promise<void>;
  /** Upsert the social_accounts row for the workspace + platform
   *  (keyed by workspace_id + provider, like platformOAuth.ts
   *  storeConnection). Returns the row id. The platform-side account
   *  id goes in external_account_id (migration 0004). */
  upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ): Promise<string>;
  /** Insert the published test post + its published target row.
   *  Returns both row ids. */
  createTestPost(input: MetaTestPostInput): Promise<{
    postId: string;
    targetId: string;
  }>;
}

interface LiveStatusDbRow {
  live_verified: boolean;
  live_enabled: boolean;
  verified_at: string | null;
  test_post_id: string | null;
}

/** Supabase REST implementation of MetaStore (service role only). */
export class SupabaseMetaStore implements MetaStore {
  private readonly supabaseUrl: string;
  private readonly serviceKey: string;
  private readonly fetchImpl: FetchFn;

  constructor(env: MetaEnv, fetchImpl: FetchFn = defaultFetch) {
    const { supabaseUrl, serviceKey } = requireSupabase(env);
    this.supabaseUrl = supabaseUrl;
    this.serviceKey = serviceKey;
    this.fetchImpl = fetchImpl;
  }

  private rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    return sbRest<T>(this.supabaseUrl, this.serviceKey, this.fetchImpl, path, init);
  }

  async getLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaLiveStatusRow | null> {
    // Fail soft when migration 0022 has not been applied yet: the
    // platform_live_status table does not exist, so the REST call
    // fails — that means "nothing verified", not a status-endpoint
    // error. /meta/status must still return its readiness booleans.
    let rows: LiveStatusDbRow[];
    try {
      rows = await this.rest<LiveStatusDbRow[]>(
        `platform_live_status?select=live_verified,live_enabled,verified_at,test_post_id` +
          `&workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${platform}`,
      );
    } catch {
      return null;
    }
    const row = rows[0];
    if (!row) return null;
    return {
      liveVerified: row.live_verified,
      liveEnabled: row.live_enabled,
      verifiedAt: row.verified_at,
      testPostId: row.test_post_id,
    };
  }

  async setLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
    patch: Partial<MetaLiveStatusRow>,
  ): Promise<void> {
    const existing = await this.rest<{ id: string }[]>(
      `platform_live_status?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${platform}`,
    );
    const body: Record<string, unknown> = {
      ...(patch.liveVerified !== undefined ? { live_verified: patch.liveVerified } : {}),
      ...(patch.liveEnabled !== undefined ? { live_enabled: patch.liveEnabled } : {}),
      ...(patch.verifiedAt !== undefined ? { verified_at: patch.verifiedAt } : {}),
      ...(patch.testPostId !== undefined ? { test_post_id: patch.testPostId } : {}),
    };
    if (existing.length > 0) {
      await this.rest(`platform_live_status?id=eq.${existing[0]!.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    } else {
      await this.rest("platform_live_status", {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId,
          platform,
          live_verified: patch.liveVerified ?? false,
          live_enabled: patch.liveEnabled ?? true,
          verified_at: patch.verifiedAt ?? null,
          test_post_id: patch.testPostId ?? null,
          ...body,
        }),
      });
    }
  }

  async upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ): Promise<string> {
    const existing = await this.rest<{ id: string }[]>(
      `social_accounts?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&provider=eq.${provider}`,
    );
    if (existing.length > 0) {
      const accountId = existing[0]!.id;
      await this.rest(`social_accounts?id=eq.${accountId}`, {
        method: "PATCH",
        body: JSON.stringify({
          display_name: displayName,
          external_account_id: externalAccountId,
          status: "active",
        }),
      });
      return accountId;
    }
    const created = await this.rest<{ id: string }[]>("social_accounts", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: workspaceId,
        provider,
        display_name: displayName,
        external_account_id: externalAccountId,
        status: "active",
      }),
    });
    if (created.length === 0) {
      throw new MetaError(500, `could not create the ${provider} account row`);
    }
    return created[0]!.id;
  }

  async createTestPost(
    input: MetaTestPostInput,
  ): Promise<{ postId: string; targetId: string }> {
    const createdPosts = await this.rest<{ id: string }[]>("posts", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: input.workspaceId,
        body: input.body,
        media: input.media,
        status: "published",
        labels: input.labels,
        created_by: input.createdBy,
      }),
    });
    if (createdPosts.length === 0) {
      throw new MetaError(500, "could not create the test post row");
    }
    const postId = createdPosts[0]!.id;
    const createdTargets = await this.rest<{ id: string }[]>("post_targets", {
      method: "POST",
      body: JSON.stringify({
        post_id: postId,
        social_account_id: input.socialAccountId,
        status: "published",
        external_id: input.externalId,
        published_at: input.publishedAt,
        ...(input.externalUrl ? { external_url: input.externalUrl } : {}),
      }),
    });
    if (createdTargets.length === 0) {
      throw new MetaError(500, "could not create the test post target row");
    }
    return { postId, targetId: createdTargets[0]!.id };
  }
}

// -- Readiness ----------------------------------------------------------

const FACEBOOK_SECRETS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_PAGE_ID",
  "META_PAGE_ACCESS_TOKEN",
] as const;
const INSTAGRAM_SECRETS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_IG_USER_ID",
  "META_IG_ACCESS_TOKEN",
] as const;

function missingSecrets(env: MetaEnv, names: readonly string[]): string[] {
  return names.filter((n) => !(env as Record<string, string | undefined>)[n]);
}

export interface MetaReadiness {
  ready: boolean;
  missing: string[];
}

/** Which secrets are present per platform — names only, never values. */
export function metaReadiness(env: MetaEnv): Record<MetaPlatform, MetaReadiness> {
  const fbMissing = missingSecrets(env, FACEBOOK_SECRETS);
  const igMissing = missingSecrets(env, INSTAGRAM_SECRETS);
  return {
    facebook: { ready: fbMissing.length === 0, missing: fbMissing },
    instagram: { ready: igMissing.length === 0, missing: igMissing },
  };
}

function requireReady(env: MetaEnv, platform: MetaPlatform): void {
  const { ready } = metaReadiness(env)[platform];
  if (!ready) {
    throw new MetaError(400, "setup incomplete", "setup_incomplete");
  }
}

// -- Graph helpers ------------------------------------------------------

/** One cheap Graph GET. Any error -> false, never throw (a token
 *  check must not fail the whole status call). */
async function checkTokenValid(
  fetchImpl: FetchFn,
  url: string,
  token: string,
): Promise<boolean> {
  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface GraphErrorBody {
  error?: { code?: number; message?: string };
}

/** Parse a Graph error body ({error: {code, message}}) if there is one. */
async function readGraphError(
  res: { json(): Promise<unknown> },
): Promise<GraphErrorBody["error"] | null> {
  try {
    const body = (await res.json()) as GraphErrorBody;
    return body.error ?? null;
  } catch {
    return null;
  }
}

/** True when the Graph failure is an expired/invalid token
 *  (OAuth error 190, or a bare 401). */
function isTokenExpired(status: number, graphError: GraphErrorBody["error"] | null): boolean {
  return status === 401 || graphError?.code === 190;
}

// -- Handler deps -------------------------------------------------------

export interface MetaDeps {
  fetchImpl?: FetchFn;
  store?: MetaStore;
  now?: () => Date;
  /** Defaults to registerMetaPlatform. Tests inject a factory that
   *  builds the real provider over a mocked HTTP transport. */
  createProvider?: (
    env: MetaEnv,
    platform: MetaPlatform,
    options?: BaseProviderOptions,
  ) => Promise<BaseProvider | null>;
}

function resolveDeps(
  env: MetaEnv,
  deps: MetaDeps = {},
): Required<Pick<MetaDeps, "fetchImpl" | "store" | "now" | "createProvider">> {
  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  return {
    fetchImpl,
    store: deps.store ?? new SupabaseMetaStore(env, fetchImpl),
    now: deps.now ?? (() => new Date()),
    createProvider: deps.createProvider ?? registerMetaPlatform,
  };
}

type HandlerResult = { status: number; body: Record<string, unknown> };

function toResult(err: unknown, fallback: string): HandlerResult {
  if (err instanceof MetaError) {
    return {
      status: err.status,
      body: err.code
        ? { ok: false, error: err.message, code: err.code }
        : { ok: false, error: err.message },
    };
  }
  console.error("meta handler failed:", err instanceof Error ? err.message : err);
  return { status: 500, body: { ok: false, error: fallback } };
}

async function verifyAndReadiness(
  env: MetaEnv,
  workspaceId: string,
  authHeader: string | null,
  deps: Required<Pick<MetaDeps, "fetchImpl">>,
  platform?: MetaPlatform,
): Promise<{ userId: string }> {
  const { supabaseUrl, serviceKey } = requireSupabase(env);
  const userId = await verifySession(
    supabaseUrl,
    serviceKey,
    deps.fetchImpl,
    workspaceId,
    authHeader,
  );
  if (platform) requireReady(env, platform);
  return { userId };
}

// -- GET /meta/status ----------------------------------------------------
// Returns booleans only — never a secret value, never a token.

export interface MetaStatusBody {
  ok: true;
  meta: {
    appId: boolean;
    appSecret: boolean;
    pageId: boolean;
    pageToken: boolean;
    igUserId: boolean;
    igToken: boolean;
    pageTokenValid: boolean;
    igTokenValid: boolean;
  };
  facebook: { ready: boolean; liveVerified: boolean; liveEnabled: boolean };
  instagram: { ready: boolean; liveVerified: boolean; liveEnabled: boolean };
}

export async function getMetaStatus(
  env: MetaEnv,
  input: { workspaceId: string; authHeader: string | null },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    const { supabaseUrl, serviceKey } = requireSupabase(env);
    await verifySession(supabaseUrl, serviceKey, d.fetchImpl, input.workspaceId, input.authHeader);
    const readiness = metaReadiness(env);
    const [fbLive, igLive] = await Promise.all([
      d.store.getLiveStatus(input.workspaceId, "facebook"),
      d.store.getLiveStatus(input.workspaceId, "instagram"),
    ]);
    const pageTokenValid =
      env.META_PAGE_ID && env.META_PAGE_ACCESS_TOKEN
        ? await checkTokenValid(
            d.fetchImpl,
            `${GRAPH_HOST}/${encodeURIComponent(env.META_PAGE_ID)}?fields=id`,
            env.META_PAGE_ACCESS_TOKEN,
          )
        : false;
    const igTokenValid =
      env.META_IG_USER_ID && env.META_IG_ACCESS_TOKEN
        ? await checkTokenValid(
            d.fetchImpl,
            `${GRAPH_HOST}/${encodeURIComponent(env.META_IG_USER_ID)}?fields=id`,
            env.META_IG_ACCESS_TOKEN,
          )
        : false;
    const body: MetaStatusBody = {
      ok: true,
      meta: {
        appId: Boolean(env.META_APP_ID),
        appSecret: Boolean(env.META_APP_SECRET),
        pageId: Boolean(env.META_PAGE_ID),
        pageToken: Boolean(env.META_PAGE_ACCESS_TOKEN),
        igUserId: Boolean(env.META_IG_USER_ID),
        igToken: Boolean(env.META_IG_ACCESS_TOKEN),
        pageTokenValid,
        igTokenValid,
      },
      facebook: {
        ready: readiness.facebook.ready,
        liveVerified: fbLive?.liveVerified ?? false,
        liveEnabled: fbLive?.liveEnabled ?? true,
      },
      instagram: {
        ready: readiness.instagram.ready,
        liveVerified: igLive?.liveVerified ?? false,
        liveEnabled: igLive?.liveEnabled ?? true,
      },
    };
    return { status: 200, body: body as unknown as Record<string, unknown> };
  } catch (err) {
    return toResult(err, "Meta status failed — try again");
  }
}

// -- POST /meta/connect --------------------------------------------------
// Verifies the configured Page / IG account against Graph and links
// it with a social_accounts row. No token row is created — the
// tokens live only in Worker env.

async function fetchPageName(
  fetchImpl: FetchFn,
  pageId: string,
  pageToken: string,
): Promise<{ id: string; name: string }> {
  const res = await fetchImpl(
    `${GRAPH_HOST}/${encodeURIComponent(pageId)}?fields=id,name`,
    { headers: { Authorization: `Bearer ${pageToken}` } },
  );
  if (!res.ok) {
    const graphError = await readGraphError(res);
    if (isTokenExpired(res.status, graphError)) {
      throw new MetaError(
        400,
        "Page token expired — generate a new long-lived token",
        "token_expired",
      );
    }
    throw new MetaError(
      502,
      `could not verify the Facebook Page (Graph API returned ${res.status})`,
    );
  }
  const body = (await res.json()) as { id?: string; name?: string };
  if (!body.id) {
    throw new MetaError(502, "could not verify the Facebook Page (Graph API)", "account_verify_failed");
  }
  return { id: body.id, name: body.name ?? body.id };
}

async function fetchIgAccount(
  fetchImpl: FetchFn,
  igUserId: string,
  igToken: string,
): Promise<{ id: string; username: string }> {
  // Same endpoint the InstagramProvider's server-token connect uses
  // (verifyInstagramAccount): graph.facebook.com with the explicit
  // IG professional account id. No account_type field on this host
  // (Instagram Login only) — professional status is proven by the
  // Page-link check in handleMetaConnect.
  const res = await fetchImpl(
    `${GRAPH_HOST}/${encodeURIComponent(igUserId)}?fields=id,username`,
    { headers: { Authorization: `Bearer ${igToken}` } },
  );
  if (!res.ok) {
    const graphError = await readGraphError(res);
    if (isTokenExpired(res.status, graphError)) {
      throw new MetaError(
        400,
        "Instagram token expired — generate a new long-lived token",
        "token_expired",
      );
    }
    throw new MetaError(
      502,
      `could not verify the Instagram account (Graph API returned ${res.status})`,
    );
  }
  const body = (await res.json()) as {
    id?: string;
    username?: string;
  };
  if (!body.id) {
    throw new MetaError(
      502,
      "could not verify the Instagram account (Graph API)",
      "account_verify_failed",
    );
  }
  return { id: body.id, username: body.username ?? body.id };
}

interface IgLinkFields {
  instagram_business_account?: { id?: string };
  connected_instagram_account?: { id?: string };
}

/**
 * Page-link check: is this IG account the one linked to the Page?
 * Reads GET /{page-id}?fields=instagram_business_account,
 * connected_instagram_account — either field returning the IG id
 * proves the link (both name the same linked professional account).
 *
 * Tries the Page token first, then the IG token. Both attempts are
 * needed because of Graph field-level permission filtering: the
 * Page token (pages_* scopes, no instagram_basic) gets a 200 with
 * the linkage fields silently OMITTED, while the IG system-user
 * token carries instagram_basic and sees them (verified live
 * 2026-12-12: Explorer with instagram_basic returned the linked
 * id; the Page-token read in connect returned neither field and
 * connect failed not_linked). A failed or erroring attempt never
 * aborts the check while another token can still prove the link;
 * only when NO attempt shows the match is the account not linked.
 * On final mismatch the observed field values (ids/statuses only,
 * never tokens) are logged for diagnosis.
 */
async function checkIgPageLink(
  fetchImpl: FetchFn,
  pageId: string,
  igId: string,
  attempts: { label: string; token: string }[],
): Promise<boolean> {
  const observed: string[] = [];
  for (const { label, token } of attempts) {
    try {
      const res = await fetchImpl(
        `${GRAPH_HOST}/${encodeURIComponent(pageId)}?fields=instagram_business_account,connected_instagram_account`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) {
        const graphError = await readGraphError(res);
        observed.push(
          `${label}: HTTP ${res.status}${graphError?.code ? ` (Graph code ${graphError.code})` : ""}`,
        );
        continue;
      }
      const body = (await res.json()) as IgLinkFields;
      const businessId = body.instagram_business_account?.id;
      const connectedId = body.connected_instagram_account?.id;
      if (businessId === igId || connectedId === igId) return true;
      observed.push(
        `${label}: instagram_business_account=${businessId ?? "absent"}, ` +
          `connected_instagram_account=${connectedId ?? "absent"}`,
      );
    } catch (err) {
      observed.push(
        `${label}: ${err instanceof Error ? err.message : "fetch failed"}`,
      );
    }
  }
  console.error(
    `meta IG Page-link check: no match for page ${pageId}, ig ${igId} — ${observed.join("; ")}`,
  );
  return false;
}

export async function handleMetaConnect(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    // Throws setup_incomplete (with the missing list rebuilt in the
    // catch below) when the platform's secrets are not all set.
    await verifyAndReadiness(env, input.workspaceId, input.authHeader, d, input.platform);
    if (input.platform === "facebook") {
      const page = await fetchPageName(d.fetchImpl, env.META_PAGE_ID!, env.META_PAGE_ACCESS_TOKEN!);
      await d.store.upsertSocialAccount(input.workspaceId, "facebook", page.id, page.name);
      return { status: 200, body: { ok: true, displayName: page.name } };
    }
    const ig = await fetchIgAccount(d.fetchImpl, env.META_IG_USER_ID!, env.META_IG_ACCESS_TOKEN!);
    // No account_type check on graph.facebook.com: only a
    // Business/Creator account appears as the Page's
    // instagram_business_account, so the link check below is the
    // professional-account proof (a personal account fails it as
    // not_linked). Page token first, IG token as fallback — see
    // checkIgPageLink for the field-filtering reason.
    const linked = await checkIgPageLink(d.fetchImpl, env.META_PAGE_ID!, ig.id, [
      { label: "page-token", token: env.META_PAGE_ACCESS_TOKEN! },
      { label: "ig-token", token: env.META_IG_ACCESS_TOKEN! },
    ]);
    if (!linked) {
      throw new MetaError(
        400,
        "Instagram account is not linked to this Facebook Page",
        "not_linked",
      );
    }
    await d.store.upsertSocialAccount(input.workspaceId, "instagram", ig.id, ig.username);
    return { status: 200, body: { ok: true, displayName: ig.username } };
  } catch (err) {
    if (err instanceof MetaError && err.code === "setup_incomplete") {
      const missing = metaReadiness(env)[input.platform].missing;
      return {
        status: 400,
        body: { ok: false, error: "setup incomplete", code: "setup_incomplete", missing },
      };
    }
    return toResult(err, "Meta connect failed — try again");
  }
}

// -- POST /meta/test-post ------------------------------------------------
// Publishes one labelled test post through the real provider and, on
// success only, marks the platform live-verified and records the
// post + target rows. On failure NOTHING is written and no success
// is ever claimed without a real post id.

export const META_TEST_ICON_URL =
  "https://social-hub-murex-psi.vercel.app/icon-1024.png";
export const META_TEST_POST_LABELS = ["Voice of Deen Dastaan", "test"];

export async function handleMetaTestPost(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    const { userId } = await verifyAndReadiness(
      env,
      input.workspaceId,
      input.authHeader,
      d,
      input.platform,
    );
    const now = d.now();
    const timestamp = now.toISOString();
    const text = `🧪 Social Hub test post — please ignore. ${timestamp}`;
    const provider = await d.createProvider(env, input.platform);
    if (!provider) {
      throw new MetaError(
        502,
        `could not connect to ${input.platform} — check the Meta secrets and try again`,
        "connect_failed",
      );
    }
    const key = `meta-test-${input.platform}-${input.workspaceId}-${now.getTime()}`;
    const result =
      input.platform === "facebook"
        ? await provider.publish({
            id: key,
            postId: key,
            accountId: env.META_PAGE_ID!,
            body: text,
          })
        : await provider.publish({
            id: key,
            postId: key,
            accountId: env.META_IG_USER_ID!,
            body: text,
            media: [{ url: META_TEST_ICON_URL, kind: "image" }],
          });
    if (!result.ok) {
      // Exact provider/API message, nothing written.
      throw new MetaError(
        502,
        result.error?.message ?? `${input.platform} test post failed`,
      );
    }
    const externalId = result.externalId;
    if (!externalId) {
      throw new MetaError(
        502,
        `${input.platform} did not return a post id — the test post may not have published`,
      );
    }
    // PublishResult.url is the public permalink when the provider
    // returns one (Facebook: https://www.facebook.com/{post-id};
    // Instagram: the media permalink, best-effort — may be absent).
    const url = result.url ?? undefined;
    // Ensure the account row exists so the target row has a
    // social_account_id (connect normally creates it first).
    let displayName: string;
    let externalAccountId: string;
    if (input.platform === "facebook") {
      externalAccountId = env.META_PAGE_ID!;
      try {
        displayName = (await fetchPageName(d.fetchImpl, env.META_PAGE_ID!, env.META_PAGE_ACCESS_TOKEN!)).name;
      } catch {
        displayName = externalAccountId;
      }
    } else {
      externalAccountId = env.META_IG_USER_ID!;
      try {
        displayName = (await fetchIgAccount(d.fetchImpl, env.META_IG_USER_ID!, env.META_IG_ACCESS_TOKEN!)).username;
      } catch {
        displayName = externalAccountId;
      }
    }
    const socialAccountId = await d.store.upsertSocialAccount(
      input.workspaceId,
      input.platform,
      externalAccountId,
      displayName,
    );
    await d.store.setLiveStatus(input.workspaceId, input.platform, {
      liveVerified: true,
      verifiedAt: timestamp,
      testPostId: externalId,
    });
    await d.store.createTestPost({
      workspaceId: input.workspaceId,
      body: text,
      media:
        input.platform === "instagram"
          ? [{ kind: "image", url: META_TEST_ICON_URL }]
          : [],
      labels: [...META_TEST_POST_LABELS],
      createdBy: userId,
      platform: input.platform,
      socialAccountId,
      externalId,
      publishedAt: timestamp,
      ...(url ? { externalUrl: url } : {}),
    });
    return {
      status: 200,
      body: {
        ok: true,
        externalId,
        ...(url ? { url } : {}),
      },
    };
  } catch (err) {
    if (err instanceof MetaError && err.code === "setup_incomplete") {
      const missing = metaReadiness(env)[input.platform].missing;
      return {
        status: 400,
        body: { ok: false, error: "setup incomplete", code: "setup_incomplete", missing },
      };
    }
    return toResult(err, "Meta test post failed — try again");
  }
}

// -- POST /meta/live -----------------------------------------------------
// live=false: turn live publishing off (upsert the row).
// live=true: allowed ONLY when a live_verified=true row exists.

export async function handleMetaLive(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    live: boolean;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    await verifyAndReadiness(env, input.workspaceId, input.authHeader, d);
    if (!input.live) {
      await d.store.setLiveStatus(input.workspaceId, input.platform, {
        liveEnabled: false,
      });
      return { status: 200, body: { ok: true, liveEnabled: false } };
    }
    const row = await d.store.getLiveStatus(input.workspaceId, input.platform);
    if (!row?.liveVerified) {
      throw new MetaError(
        400,
        "Run a successful test post first",
        "not_verified",
      );
    }
    await d.store.setLiveStatus(input.workspaceId, input.platform, {
      liveEnabled: true,
    });
    return { status: 200, body: { ok: true, liveEnabled: true } };
  } catch (err) {
    return toResult(err, "Meta live toggle failed — try again");
  }
}

// -- Scheduler registration ---------------------------------------------
//
// Build the Meta provider from Worker env secrets ONLY and connect
// it. Returns the provider or null — never throws, and never logs a
// token. A null means "not registered": the scheduler leaves that
// platform's targets pending (never failed for our own token
// problem), exactly like the YouTube / CONNECT_PLATFORMS paths.
//
// Server-token connect works because Workstream A taught the
// providers to verify a Page / IG token directly (Facebook:
// GET /{page-id}?fields=id,name; Instagram: GET /{ig-user-id} on
// graph.facebook.com + the Page-link check) instead of calling
// GET /me/accounts, which needs a user token.

export async function registerMetaPlatform(
  env: MetaEnv,
  platform: MetaPlatform,
  providerOptions: BaseProviderOptions = {},
): Promise<BaseProvider | null> {
  try {
    if (platform === "facebook") {
      if (!env.META_APP_ID || !env.META_PAGE_ID || !env.META_PAGE_ACCESS_TOKEN) {
        return null;
      }
      const provider = new FacebookProvider({
        credentials: {
          accessToken: env.META_PAGE_ACCESS_TOKEN,
          accountId: env.META_PAGE_ID,
          clientId: env.META_APP_ID,
        },
        ...providerOptions,
        demoMode: false,
      });
      const connected = await provider.connect();
      if (!connected.ok) {
        console.error(
          "meta: facebook connect failed — its targets stay pending",
        );
        return null;
      }
      return provider;
    }
    if (!env.META_APP_ID || !env.META_IG_USER_ID || !env.META_IG_ACCESS_TOKEN || !env.META_PAGE_ID) {
      return null;
    }
    const provider = new InstagramProvider({
      credentials: {
        accessToken: env.META_IG_ACCESS_TOKEN,
        accountId: env.META_IG_USER_ID,
        clientId: env.META_APP_ID,
        pageId: env.META_PAGE_ID,
        // The Page-link check reads the Page node, which needs a
        // pages_* permission the IG system-user token does not
        // carry — hand it the Page token for that one call.
        ...(env.META_PAGE_ACCESS_TOKEN
          ? { pageAccessToken: env.META_PAGE_ACCESS_TOKEN }
          : {}),
      },
      ...providerOptions,
      demoMode: false,
    });
    const connected = await provider.connect();
    if (!connected.ok) {
      console.error(
        "meta: instagram connect failed — its targets stay pending",
      );
      return null;
    }
    return provider;
  } catch (err) {
    console.error(
      `meta: ${platform} provider failed:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}
