// Meta Graph API — Facebook Page + Instagram professional account,
// PER WORKSPACE (v0.4.0 Phase 1).
//
// History: the Page id/token + IG user id/token used to live only
// as global Worker secrets, so Settings -> Connect linked the SAME
// Page into every workspace (the Voice of Deen Dastaan workspace
// silently got the মজার ধামাকা Page). Now each workspace owns its
// connection row in meta_workspace_connections (migration 0023):
// its own Page/IG id, display name (fetched from Graph and
// confirmed by the user before saving), and its own token encrypted
// with AES-256-GCM under the server-only META_TOKEN_ENCRYPTION_KEY
// (@social-hub/core metaCrypto). Worker secrets hold app-level values only
// (META_APP_ID / META_APP_SECRET / META_TOKEN_ENCRYPTION_KEY). The
// legacy global META_PAGE_* / META_IG_* secrets are read ONLY for
// the one-time claim seed of the workspace that already
// test-post-verified that exact account (see seedLegacyClaim), and
// for the pre-migration fallback scoped to that same verified
// workspace. Publishing resolves credentials by the post's
// workspace + social account and fails closed — never another
// workspace's token, never the global token.
//
// Connect flow (no silent anything):
//   POST /meta/preview    verify typed credentials against Graph,
//                         return the identity, SAVE NOTHING.
//   (UI shows "Connect Facebook Page: <name> (<id>) to workspace
//    <workspace>?" — Cancel saves nothing.)
//   POST /meta/connect    re-verify, require the confirmed id to
//                         match, encrypt + save for THIS workspace.
//                         Connect never publishes a test post.
//   POST /meta/disconnect remove only this workspace's row/token.
//   POST /meta/test-post  explicit, separate: publish one real test
//                         post through this workspace's connection.
//   POST /meta/claim-preview + /meta/claim
//                         manual form of the one-time legacy seed
//                         (owner only, already-verified workspace).
//   POST /meta/expected-name
//                         user-confirmed expected Page/account name;
//                         a mismatch is flagged, never auto-removed.
//   POST /meta/status     identity + honest verified/live state for
//                         THIS workspace. Tokens/ciphertext are
//                         never returned or logged.
//   POST /meta/live       live switch; turning ON needs a verified
//                         connection (successful Graph read) or a
//                         verified test post.
//
// Auth follows POST /oauth/youtube/callback: Supabase JWT verified
// via /auth/v1/user, then workspace membership via
// workspace_members. No JWT or non-member -> 401/403.
//
// Endpoints used (Meta Graph API v26.0 on graph.facebook.com):
//   GET  /{page-id}?fields=id,name                     Page token
//   GET  /{ig-user-id}?fields=id,username              IG token
//   GET  /{page-id}?fields=instagram_business_account,
//        connected_instagram_account                   Page-link check
// Publishing reuses FacebookProvider / InstagramProvider.
import {
  FacebookProvider,
  InstagramProvider,
  GRAPH_HOST,
  type BaseProvider,
  type BaseProviderOptions,
} from "@social-hub/providers";
import {
  decryptMetaToken,
  encryptMetaToken,
  parseEncryptionKey,
} from "@social-hub/core";

export type MetaPlatform = "facebook" | "instagram";

export function isMetaPlatform(p: string): p is MetaPlatform {
  return p === "facebook" || p === "instagram";
}

/** Worker env this module reads. App-level secrets only, plus the
 *  legacy global Page/IG secrets used solely for the one-time
 *  claim seed / pre-migration verified-workspace fallback. */
export interface MetaEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_TOKEN_ENCRYPTION_KEY?: string;
  /** Legacy (pre-0023) global connection — claim seed only. */
  META_PAGE_ID?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_USER_ID?: string;
  META_IG_ACCESS_TOKEN?: string;
}

/** Credentials a workspace owner types in Settings for THIS
 *  workspace. Sent to the Worker over HTTPS, verified against
 *  Graph, encrypted server-side, never stored in the browser and
 *  never returned. */
export interface MetaCredentialsInput {
  /** Facebook Page id, or Instagram professional account id. */
  accountId: string;
  /** Page long-lived token, or IG system-user token. */
  accessToken: string;
  /** Instagram only: the Facebook Page the IG account is linked to. */
  linkedPageId?: string;
  /** Instagram only, optional: Page token for the Page-link check
   *  (the IG token is tried too). Not stored. */
  pageAccessToken?: string;
}

/** Decrypted credentials handed to a provider at publish time. */
export interface MetaProviderCredentials {
  accessToken: string;
  accountId: string;
  pageId?: string;
  pageAccessToken?: string;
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
 * fetch throws "Illegal invocation" (broke Instagram connect's
 * Page-link check, 2026-12-12). The arrow wrapper calls fetch
 * plainly.
 */
const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export class MetaError extends Error {
  readonly status: number;
  /** Stable machine-readable reason, surfaced to the web app. */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isMigrationRequired(err: unknown): boolean {
  return err instanceof MetaError && err.code === "migration_required";
}

/** Supabase REST call with the service role key (bypasses RLS on
 *  purpose). A missing table (migration 0023 not applied yet) is a
 *  distinct, detectable error so callers can run the safe
 *  pre-migration path instead of breaking production. */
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
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      detail = "";
    }
    if (
      detail.includes("PGRST205") ||
      detail.includes("Could not find the table") ||
      detail.includes("does not exist")
    ) {
      throw new MetaError(
        503,
        "Database migration 0023 is not applied yet — apply it in the Supabase SQL editor, then try again",
        "migration_required",
      );
    }
    throw new MetaError(500, `Supabase REST ${res.status} on ${path.split("?")[0]}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : []) as T;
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

/** Verify the Supabase JWT and workspace membership. Returns the
 *  user id and their role in THIS workspace. */
async function verifySession(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  workspaceId: string,
  authHeader: string | null,
): Promise<{ userId: string; role: string }> {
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
  const members = await sbRest<{ user_id: string; role?: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `workspace_members?select=user_id,role&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (members.length === 0) {
    throw new MetaError(403, "not a member of this workspace");
  }
  return { userId: user.id, role: members[0]?.role ?? "viewer" };
}

// -- Store ------------------------------------------------------------

export interface MetaLiveStatusRow {
  liveVerified: boolean;
  liveEnabled: boolean;
  verifiedAt: string | null;
  testPostId: string | null;
}

/** One workspace's Meta connection. Ciphertext fields are
 *  server-only and must never be serialized into a response. */
export interface MetaConnectionRow {
  workspaceId: string;
  platform: MetaPlatform;
  socialAccountId: string;
  externalAccountId: string;
  displayName: string;
  tokenCiphertext: string;
  tokenNonce: string;
  tokenKeyVersion: number;
  linkedPageId: string | null;
  expectedDisplayName: string | null;
  verifiedAt: string | null;
}

export interface MetaSocialAccountRow {
  id: string;
  externalAccountId: string | null;
  displayName: string | null;
  status: string;
}

export interface MetaTestPostInput {
  workspaceId: string;
  body: string;
  media: { kind: "image"; url: string }[];
  labels: string[];
  createdBy: string;
  platform: MetaPlatform;
  socialAccountId: string;
  externalId: string;
  publishedAt: string;
  externalUrl?: string;
}

export interface MetaStore {
  getWorkspaceName(workspaceId: string): Promise<string | null>;
  getLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaLiveStatusRow | null>;
  setLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
    patch: Partial<MetaLiveStatusRow>,
  ): Promise<void>;
  /** The member-visible social_accounts row for workspace+platform
   *  (any status), or null. */
  getSocialAccount(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaSocialAccountRow | null>;
  upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ): Promise<string>;
  /** Mark the workspace's account revoked (disconnect). History
   *  (post_targets) is kept; the account simply stops counting as
   *  connected and can never publish again. */
  revokeSocialAccount(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<void>;
  /** Per-workspace connection row. Throws MetaError
   *  migration_required when migration 0023 is not applied yet. */
  getConnection(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaConnectionRow | null>;
  saveConnection(row: MetaConnectionRow, createdBy: string | null): Promise<void>;
  deleteConnection(workspaceId: string, platform: MetaPlatform): Promise<void>;
  setExpectedDisplayName(
    workspaceId: string,
    platform: MetaPlatform,
    expectedDisplayName: string | null,
  ): Promise<void>;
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

interface ConnectionDbRow {
  workspace_id: string;
  platform: MetaPlatform;
  social_account_id: string;
  external_account_id: string;
  display_name: string;
  token_ciphertext: string;
  token_nonce: string;
  token_key_version: number;
  linked_page_id: string | null;
  expected_display_name: string | null;
  verified_at: string | null;
}

const CONNECTION_COLUMNS =
  "workspace_id,platform,social_account_id,external_account_id,display_name," +
  "token_ciphertext,token_nonce,token_key_version,linked_page_id," +
  "expected_display_name,verified_at";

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

  async getWorkspaceName(workspaceId: string): Promise<string | null> {
    const rows = await this.rest<{ name: string }[]>(
      `workspaces?select=name&id=eq.${encodeURIComponent(workspaceId)}`,
    );
    return rows[0]?.name ?? null;
  }

  async getLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaLiveStatusRow | null> {
    // Fail soft when migration 0022 has not been applied yet:
    // "nothing verified", not a status-endpoint error.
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

  async getSocialAccount(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaSocialAccountRow | null> {
    const rows = await this.rest<
      {
        id: string;
        external_account_id: string | null;
        display_name: string | null;
        status: string;
      }[]
    >(
      `social_accounts?select=id,external_account_id,display_name,status` +
        `&workspace_id=eq.${encodeURIComponent(workspaceId)}&provider=eq.${platform}` +
        `&order=created_at.asc`,
    );
    const row = rows.find((r) => r.status === "active") ?? rows[0];
    if (!row) return null;
    return {
      id: row.id,
      externalAccountId: row.external_account_id,
      displayName: row.display_name,
      status: row.status,
    };
  }

  async upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ): Promise<string> {
    const existing = await this.rest<{ id: string }[]>(
      `social_accounts?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&provider=eq.${provider}&order=created_at.asc`,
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

  async revokeSocialAccount(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<void> {
    await this.rest(
      `social_accounts?workspace_id=eq.${encodeURIComponent(workspaceId)}&provider=eq.${platform}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "revoked" }),
      },
    );
  }

  async getConnection(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaConnectionRow | null> {
    const rows = await this.rest<ConnectionDbRow[]>(
      `meta_workspace_connections?select=${CONNECTION_COLUMNS}` +
        `&workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${platform}`,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      workspaceId: row.workspace_id,
      platform: row.platform,
      socialAccountId: row.social_account_id,
      externalAccountId: row.external_account_id,
      displayName: row.display_name,
      tokenCiphertext: row.token_ciphertext,
      tokenNonce: row.token_nonce,
      tokenKeyVersion: row.token_key_version,
      linkedPageId: row.linked_page_id,
      expectedDisplayName: row.expected_display_name,
      verifiedAt: row.verified_at,
    };
  }

  async saveConnection(row: MetaConnectionRow, createdBy: string | null): Promise<void> {
    const body = {
      workspace_id: row.workspaceId,
      social_account_id: row.socialAccountId,
      platform: row.platform,
      external_account_id: row.externalAccountId,
      display_name: row.displayName,
      token_ciphertext: row.tokenCiphertext,
      token_nonce: row.tokenNonce,
      token_key_version: row.tokenKeyVersion,
      linked_page_id: row.linkedPageId,
      expected_display_name: row.expectedDisplayName,
      verified_at: row.verifiedAt,
      created_by: createdBy,
    };
    const existing = await this.rest<{ id: string }[]>(
      `meta_workspace_connections?select=id&workspace_id=eq.${encodeURIComponent(row.workspaceId)}&platform=eq.${row.platform}`,
    );
    if (existing.length > 0) {
      const { workspace_id: _w, platform: _p, ...patch } = body;
      void _w;
      void _p;
      await this.rest(`meta_workspace_connections?id=eq.${existing[0]!.id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    } else {
      await this.rest("meta_workspace_connections", {
        method: "POST",
        body: JSON.stringify(body),
      });
    }
  }

  async deleteConnection(workspaceId: string, platform: MetaPlatform): Promise<void> {
    await this.rest(
      `meta_workspace_connections?workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${platform}`,
      { method: "DELETE" },
    );
  }

  async setExpectedDisplayName(
    workspaceId: string,
    platform: MetaPlatform,
    expectedDisplayName: string | null,
  ): Promise<void> {
    await this.rest(
      `meta_workspace_connections?workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${platform}`,
      {
        method: "PATCH",
        body: JSON.stringify({ expected_display_name: expectedDisplayName }),
      },
    );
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

// -- Readiness (app-level secrets only) ---------------------------------

const APP_SECRETS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
] as const;

export interface MetaReadiness {
  ready: boolean;
  missing: string[];
}

/** Which app-level secrets are present — names only, never values.
 *  Per-workspace Page/IG credentials are NOT Worker secrets any
 *  more, so both platforms share the same app-level list. */
export function metaReadiness(env: MetaEnv): Record<MetaPlatform, MetaReadiness> {
  const missing = APP_SECRETS.filter(
    (n) => !(env as Record<string, string | undefined>)[n],
  ) as unknown as string[];
  // A malformed encryption key counts as missing: connecting with
  // it would store undecryptable tokens.
  if (
    env.META_TOKEN_ENCRYPTION_KEY &&
    !parseEncryptionKey(env.META_TOKEN_ENCRYPTION_KEY) &&
    !missing.includes("META_TOKEN_ENCRYPTION_KEY")
  ) {
    missing.push("META_TOKEN_ENCRYPTION_KEY");
  }
  const entry = { ready: missing.length === 0, missing };
  return { facebook: entry, instagram: entry };
}

function requireAppReady(env: MetaEnv): void {
  const { ready, missing } = metaReadiness(env).facebook;
  if (!ready) {
    throw new MetaError(
      400,
      `Meta app setup incomplete — missing server secrets: ${missing.join(", ")}`,
      "setup_incomplete",
    );
  }
}

/** Legacy global credentials for a platform, when still present in
 *  Worker secrets. Claim-seed / pre-migration fallback ONLY. */
function legacyCredentials(
  env: MetaEnv,
  platform: MetaPlatform,
): MetaProviderCredentials | null {
  if (platform === "facebook") {
    if (!env.META_PAGE_ID || !env.META_PAGE_ACCESS_TOKEN) return null;
    return { accountId: env.META_PAGE_ID, accessToken: env.META_PAGE_ACCESS_TOKEN };
  }
  if (!env.META_IG_USER_ID || !env.META_IG_ACCESS_TOKEN) return null;
  return {
    accountId: env.META_IG_USER_ID,
    accessToken: env.META_IG_ACCESS_TOKEN,
    ...(env.META_PAGE_ID ? { pageId: env.META_PAGE_ID } : {}),
    ...(env.META_PAGE_ACCESS_TOKEN
      ? { pageAccessToken: env.META_PAGE_ACCESS_TOKEN }
      : {}),
  };
}

// -- Graph helpers ------------------------------------------------------

interface GraphErrorBody {
  error?: { code?: number; message?: string };
}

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

function isTokenExpired(status: number, graphError: GraphErrorBody["error"] | null): boolean {
  return status === 401 || graphError?.code === 190;
}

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
  const body = (await res.json()) as { id?: string; username?: string };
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
 * Tries each supplied token in turn — Graph omits the linkage
 * fields for a token without instagram_basic (the Page token),
 * while the IG system-user token sees them (verified live
 * 2026-12-12). Only when NO attempt shows the match is the account
 * not linked. Observed values (ids/statuses only) are logged.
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

/** Identity fetched from the platform API — the ONLY source of the
 *  account name/id that is ever shown or saved. */
export interface MetaIdentity {
  externalAccountId: string;
  displayName: string;
  linkedPageId: string | null;
}

function requireCredentials(
  platform: MetaPlatform,
  credentials: MetaCredentialsInput | undefined,
): MetaCredentialsInput {
  const accountId = credentials?.accountId?.trim();
  const accessToken = credentials?.accessToken?.trim();
  if (!accountId || !accessToken) {
    throw new MetaError(
      400,
      platform === "facebook"
        ? "Facebook Page ID and Page token are required"
        : "Instagram user ID and Instagram token are required",
      "credentials_required",
    );
  }
  const linkedPageId = credentials?.linkedPageId?.trim();
  if (platform === "instagram" && !linkedPageId) {
    throw new MetaError(
      400,
      "Linked Facebook Page ID is required for Instagram",
      "credentials_required",
    );
  }
  return {
    accountId,
    accessToken,
    ...(linkedPageId ? { linkedPageId } : {}),
    ...(credentials?.pageAccessToken?.trim()
      ? { pageAccessToken: credentials.pageAccessToken.trim() }
      : {}),
  };
}

/** Verify typed credentials against Graph and return the identity.
 *  Saves nothing, publishes nothing. */
async function verifyIdentity(
  fetchImpl: FetchFn,
  platform: MetaPlatform,
  credentials: MetaCredentialsInput,
): Promise<MetaIdentity> {
  if (platform === "facebook") {
    const page = await fetchPageName(fetchImpl, credentials.accountId, credentials.accessToken);
    if (page.id !== credentials.accountId) {
      throw new MetaError(
        400,
        `Token belongs to Page ${page.name} (${page.id}), not to Page ID ${credentials.accountId}`,
        "identity_mismatch",
      );
    }
    return { externalAccountId: page.id, displayName: page.name, linkedPageId: null };
  }
  const ig = await fetchIgAccount(fetchImpl, credentials.accountId, credentials.accessToken);
  if (ig.id !== credentials.accountId) {
    throw new MetaError(
      400,
      `Token belongs to Instagram account ${ig.username} (${ig.id}), not to ID ${credentials.accountId}`,
      "identity_mismatch",
    );
  }
  // Typed-credential connect requires the linked Page (see
  // requireCredentials); a stored/legacy row without one can only
  // be identity-checked, not link-checked.
  if (credentials.linkedPageId) {
    const attempts = [
      ...(credentials.pageAccessToken
        ? [{ label: "page-token", token: credentials.pageAccessToken }]
        : []),
      { label: "ig-token", token: credentials.accessToken },
    ];
    const linked = await checkIgPageLink(
      fetchImpl,
      credentials.linkedPageId,
      ig.id,
      attempts,
    );
    if (!linked) {
      throw new MetaError(
        400,
        "Instagram account is not linked to this Facebook Page",
        "not_linked",
      );
    }
  }
  return {
    externalAccountId: ig.id,
    displayName: ig.username,
    linkedPageId: credentials.linkedPageId ?? null,
  };
}

// -- Handler deps -------------------------------------------------------

export interface MetaDeps {
  fetchImpl?: FetchFn;
  store?: MetaStore;
  now?: () => Date;
  /** Build+connect a provider from decrypted per-workspace
   *  credentials. Tests inject a factory over a mocked transport. */
  createProvider?: (
    env: MetaEnv,
    platform: MetaPlatform,
    credentials: MetaProviderCredentials,
    options?: BaseProviderOptions,
  ) => Promise<BaseProvider | null>;
}

type ResolvedDeps = Required<Pick<MetaDeps, "fetchImpl" | "store" | "now" | "createProvider">>;

function resolveDeps(env: MetaEnv, deps: MetaDeps = {}): ResolvedDeps {
  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  return {
    fetchImpl,
    store: deps.store ?? new SupabaseMetaStore(env, fetchImpl),
    now: deps.now ?? (() => new Date()),
    createProvider: deps.createProvider ?? registerMetaProvider,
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

async function verifyMember(
  env: MetaEnv,
  workspaceId: string,
  authHeader: string | null,
  deps: ResolvedDeps,
): Promise<{ userId: string; role: string }> {
  const { supabaseUrl, serviceKey } = requireSupabase(env);
  return verifySession(supabaseUrl, serviceKey, deps.fetchImpl, workspaceId, authHeader);
}

// -- Legacy claim seed ----------------------------------------------------

/** Is this workspace eligible to claim the legacy global
 *  connection? Strictly: global secrets present, an ACTIVE
 *  social_accounts row in THIS workspace pointing at that exact
 *  account, and a verified test post on record for this
 *  workspace+platform. The wrongly-linked workspace (no verified
 *  test post) is never eligible. */
async function legacyClaimEligible(
  env: MetaEnv,
  store: MetaStore,
  workspaceId: string,
  platform: MetaPlatform,
): Promise<MetaProviderCredentials | null> {
  const legacy = legacyCredentials(env, platform);
  if (!legacy) return null;
  const [account, live] = await Promise.all([
    store.getSocialAccount(workspaceId, platform),
    store.getLiveStatus(workspaceId, platform),
  ]);
  if (!account || account.status !== "active") return null;
  if (account.externalAccountId !== legacy.accountId) return null;
  if (!live?.liveVerified) return null;
  return legacy;
}

/**
 * One-time server-side seed: move the legacy global connection
 * into the one workspace that already verified it, encrypted.
 * Reads the token from Worker secrets, fetches the identity from
 * Graph, stores ciphertext — the value never passes through chat,
 * logs, commits, or the UI. Returns the connection row, or null
 * when not eligible / migration not applied / key missing.
 * Idempotent: an existing row is returned unchanged.
 */
export async function seedLegacyClaim(
  env: MetaEnv,
  workspaceId: string,
  platform: MetaPlatform,
  deps: MetaDeps = {},
): Promise<MetaConnectionRow | null> {
  const d = resolveDeps(env, deps);
  let existing: MetaConnectionRow | null;
  try {
    existing = await d.store.getConnection(workspaceId, platform);
  } catch (err) {
    if (isMigrationRequired(err)) return null;
    throw err;
  }
  if (existing) return existing;
  if (!parseEncryptionKey(env.META_TOKEN_ENCRYPTION_KEY)) return null;
  const legacy = await legacyClaimEligible(env, d.store, workspaceId, platform);
  if (!legacy) return null;
  const identity = await verifyIdentity(d.fetchImpl, platform, {
    accountId: legacy.accountId,
    accessToken: legacy.accessToken,
    ...(legacy.pageId ? { linkedPageId: legacy.pageId } : {}),
    ...(legacy.pageAccessToken ? { pageAccessToken: legacy.pageAccessToken } : {}),
  });
  const socialAccountId = await d.store.upsertSocialAccount(
    workspaceId,
    platform,
    identity.externalAccountId,
    identity.displayName,
  );
  const encrypted = await encryptMetaToken(
    legacy.accessToken,
    env.META_TOKEN_ENCRYPTION_KEY,
    { workspaceId, platform, externalAccountId: identity.externalAccountId },
  );
  const row: MetaConnectionRow = {
    workspaceId,
    platform,
    socialAccountId,
    externalAccountId: identity.externalAccountId,
    displayName: identity.displayName,
    tokenCiphertext: encrypted.ciphertext,
    tokenNonce: encrypted.nonce,
    tokenKeyVersion: encrypted.keyVersion,
    linkedPageId: identity.linkedPageId,
    expectedDisplayName: null,
    verifiedAt: d.now().toISOString(),
  };
  await d.store.saveConnection(row, null);
  return row;
}

/** Decrypt a connection's token into provider credentials. For
 *  Instagram the Page-link check token comes from the SAME
 *  workspace's Facebook connection when one exists. Throws
 *  MetaError token_decrypt_failed — callers fail closed. */
async function connectionCredentials(
  env: MetaEnv,
  store: MetaStore,
  connection: MetaConnectionRow,
): Promise<MetaProviderCredentials> {
  let accessToken: string;
  try {
    accessToken = await decryptMetaToken(
      {
        ciphertext: connection.tokenCiphertext,
        nonce: connection.tokenNonce,
        keyVersion: connection.tokenKeyVersion,
      },
      env.META_TOKEN_ENCRYPTION_KEY,
      {
        workspaceId: connection.workspaceId,
        platform: connection.platform,
        externalAccountId: connection.externalAccountId,
      },
    );
  } catch {
    throw new MetaError(
      500,
      "Stored Meta token could not be decrypted — reconnect this account",
      "token_decrypt_failed",
    );
  }
  const creds: MetaProviderCredentials = {
    accessToken,
    accountId: connection.externalAccountId,
  };
  if (connection.platform === "instagram" && connection.linkedPageId) {
    creds.pageId = connection.linkedPageId;
    try {
      const fb = await store.getConnection(connection.workspaceId, "facebook");
      if (fb) {
        creds.pageAccessToken = await decryptMetaToken(
          {
            ciphertext: fb.tokenCiphertext,
            nonce: fb.tokenNonce,
            keyVersion: fb.tokenKeyVersion,
          },
          env.META_TOKEN_ENCRYPTION_KEY,
          {
            workspaceId: fb.workspaceId,
            platform: "facebook",
            externalAccountId: fb.externalAccountId,
          },
        );
      }
    } catch {
      // Best effort only: the IG token attempt may still prove the link.
    }
  }
  return creds;
}

/** Live Graph read with the stored token: the honest "verified"
 *  behind the Live badge. Returns the fresh identity or null. */
async function verifyConnectionLive(
  env: MetaEnv,
  d: ResolvedDeps,
  connection: MetaConnectionRow,
): Promise<MetaIdentity | null> {
  try {
    const creds = await connectionCredentials(env, d.store, connection);
    return await verifyIdentity(d.fetchImpl, connection.platform, {
      accountId: creds.accountId,
      accessToken: creds.accessToken,
      ...(creds.pageId ? { linkedPageId: creds.pageId } : {}),
      ...(creds.pageAccessToken ? { pageAccessToken: creds.pageAccessToken } : {}),
    });
  } catch {
    return null;
  }
}

function nameMismatch(displayName: string | null, expected: string | null): boolean {
  if (!displayName || !expected?.trim()) return false;
  return displayName.trim().toLowerCase() !== expected.trim().toLowerCase();
}

// -- POST /meta/status ----------------------------------------------------
// Identity + honest state for THIS workspace. Name/id come from a
// live Graph read with this workspace's own token when connected;
// another workspace's connection never counts here.

export interface MetaPlatformStatusBody {
  ready: boolean;
  connected: boolean;
  verified: boolean;
  displayName: string | null;
  externalAccountId: string | null;
  liveVerified: boolean;
  liveEnabled: boolean;
  claimAvailable: boolean;
  legacyConnected: boolean;
  legacyDisplayName: string | null;
  legacyExternalAccountId: string | null;
  expectedDisplayName: string | null;
  nameMismatch: boolean;
}

export interface MetaStatusBody {
  ok: true;
  workspaceName: string | null;
  migrationRequired: boolean;
  meta: {
    appId: boolean;
    appSecret: boolean;
    encryptionKey: boolean;
    pageId: boolean;
    pageToken: boolean;
    igUserId: boolean;
    igToken: boolean;
    pageTokenValid: boolean;
    igTokenValid: boolean;
  };
  facebook: MetaPlatformStatusBody;
  instagram: MetaPlatformStatusBody;
}

async function platformStatus(
  env: MetaEnv,
  d: ResolvedDeps,
  workspaceId: string,
  platform: MetaPlatform,
): Promise<{ status: MetaPlatformStatusBody; migrationRequired: boolean }> {
  const live = await d.store.getLiveStatus(workspaceId, platform);
  const account = await d.store.getSocialAccount(workspaceId, platform);
  let connection: MetaConnectionRow | null = null;
  let migrationRequired = false;
  try {
    connection = await seedLegacyClaim(env, workspaceId, platform, d);
    if (!connection) {
      connection = await d.store.getConnection(workspaceId, platform);
    }
  } catch (err) {
    if (isMigrationRequired(err)) {
      migrationRequired = true;
    } else {
      // A seed failure (e.g. Graph down) must not break status.
      console.error(
        `meta status: ${platform} connection load failed:`,
        err instanceof Error ? err.message : err,
      );
      try {
        connection = await d.store.getConnection(workspaceId, platform);
      } catch (err2) {
        if (isMigrationRequired(err2)) migrationRequired = true;
      }
    }
  }
  const legacy = legacyCredentials(env, platform);
  const legacyConnected = Boolean(
    !connection &&
      account &&
      account.status === "active" &&
      account.externalAccountId &&
      legacy &&
      account.externalAccountId === legacy.accountId,
  );
  const claimAvailable = Boolean(
    !connection &&
      !migrationRequired &&
      (await legacyClaimEligible(env, d.store, workspaceId, platform)),
  );
  let verified = false;
  let displayName: string | null = connection?.displayName ?? null;
  if (connection) {
    const identity = await verifyConnectionLive(env, d, connection);
    verified = identity !== null;
    if (identity) displayName = identity.displayName;
  }
  return {
    migrationRequired,
    status: {
      ready: Boolean(connection && verified),
      connected: Boolean(connection),
      verified,
      displayName,
      externalAccountId: connection?.externalAccountId ?? null,
      liveVerified: live?.liveVerified ?? false,
      liveEnabled: live?.liveEnabled ?? true,
      claimAvailable,
      legacyConnected,
      legacyDisplayName: legacyConnected ? account?.displayName ?? null : null,
      legacyExternalAccountId: legacyConnected
        ? account?.externalAccountId ?? null
        : null,
      expectedDisplayName: connection?.expectedDisplayName ?? null,
      nameMismatch: nameMismatch(displayName, connection?.expectedDisplayName ?? null),
    },
  };
}

export async function getMetaStatus(
  env: MetaEnv,
  input: { workspaceId: string; authHeader: string | null },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    await verifyMember(env, input.workspaceId, input.authHeader, d);
    const [workspaceName, fb, ig] = await Promise.all([
      d.store.getWorkspaceName(input.workspaceId),
      platformStatus(env, d, input.workspaceId, "facebook"),
      platformStatus(env, d, input.workspaceId, "instagram"),
    ]);
    const body: MetaStatusBody = {
      ok: true,
      workspaceName,
      migrationRequired: fb.migrationRequired || ig.migrationRequired,
      meta: {
        appId: Boolean(env.META_APP_ID),
        appSecret: Boolean(env.META_APP_SECRET),
        encryptionKey: Boolean(parseEncryptionKey(env.META_TOKEN_ENCRYPTION_KEY)),
        pageId: Boolean(env.META_PAGE_ID),
        pageToken: Boolean(env.META_PAGE_ACCESS_TOKEN),
        igUserId: Boolean(env.META_IG_USER_ID),
        igToken: Boolean(env.META_IG_ACCESS_TOKEN),
        pageTokenValid: fb.status.verified,
        igTokenValid: ig.status.verified,
      },
      facebook: fb.status,
      instagram: ig.status,
    };
    return { status: 200, body: body as unknown as Record<string, unknown> };
  } catch (err) {
    return toResult(err, "Meta status failed — try again");
  }
}

// -- POST /meta/preview ---------------------------------------------------
// Verify typed credentials, return identity + workspace name for
// the confirmation dialog. Saves NOTHING, publishes NOTHING.

export async function handleMetaPreview(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    credentials?: MetaCredentialsInput;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    await verifyMember(env, input.workspaceId, input.authHeader, d);
    const credentials = requireCredentials(input.platform, input.credentials);
    const identity = await verifyIdentity(d.fetchImpl, input.platform, credentials);
    const workspaceName = await d.store.getWorkspaceName(input.workspaceId);
    return {
      status: 200,
      body: {
        ok: true,
        platform: input.platform,
        displayName: identity.displayName,
        externalAccountId: identity.externalAccountId,
        linkedPageId: identity.linkedPageId,
        workspaceName,
      },
    };
  } catch (err) {
    return toResult(err, "Meta identity check failed — try again");
  }
}

// -- POST /meta/connect ---------------------------------------------------
// Save THIS workspace's connection after the user confirmed the
// identity from preview. Re-verifies against Graph; a changed
// identity saves nothing. Never publishes a test post.

export async function handleMetaConnect(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    credentials?: MetaCredentialsInput;
    confirmedExternalAccountId?: string;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    const { userId } = await verifyMember(env, input.workspaceId, input.authHeader, d);
    requireAppReady(env);
    if (!input.confirmedExternalAccountId) {
      throw new MetaError(
        400,
        "Confirm the account identity first — nothing was saved",
        "confirmation_required",
      );
    }
    const credentials = requireCredentials(input.platform, input.credentials);
    const identity = await verifyIdentity(d.fetchImpl, input.platform, credentials);
    if (identity.externalAccountId !== input.confirmedExternalAccountId) {
      throw new MetaError(
        409,
        `Account changed since confirmation (${identity.displayName} ${identity.externalAccountId}) — nothing was saved`,
        "identity_changed",
      );
    }
    const previous = await d.store.getConnection(input.workspaceId, input.platform);
    const socialAccountId = await d.store.upsertSocialAccount(
      input.workspaceId,
      input.platform,
      identity.externalAccountId,
      identity.displayName,
    );
    const encrypted = await encryptMetaToken(
      credentials.accessToken,
      env.META_TOKEN_ENCRYPTION_KEY,
      {
        workspaceId: input.workspaceId,
        platform: input.platform,
        externalAccountId: identity.externalAccountId,
      },
    );
    await d.store.saveConnection(
      {
        workspaceId: input.workspaceId,
        platform: input.platform,
        socialAccountId,
        externalAccountId: identity.externalAccountId,
        displayName: identity.displayName,
        tokenCiphertext: encrypted.ciphertext,
        tokenNonce: encrypted.nonce,
        tokenKeyVersion: encrypted.keyVersion,
        linkedPageId: identity.linkedPageId,
        expectedDisplayName: previous?.expectedDisplayName ?? null,
        verifiedAt: d.now().toISOString(),
      },
      userId,
    );
    // A different account than before invalidates the old test-post
    // verification; the same account keeps it.
    const live = await d.store.getLiveStatus(input.workspaceId, input.platform);
    await d.store.setLiveStatus(input.workspaceId, input.platform, {
      liveEnabled: true,
      ...(previous && previous.externalAccountId !== identity.externalAccountId
        ? { liveVerified: false, verifiedAt: null, testPostId: null }
        : {}),
      ...(live ? {} : { liveVerified: false }),
    });
    const workspaceName = await d.store.getWorkspaceName(input.workspaceId);
    return {
      status: 200,
      body: {
        ok: true,
        platform: input.platform,
        displayName: identity.displayName,
        externalAccountId: identity.externalAccountId,
        workspaceName,
      },
    };
  } catch (err) {
    return toResult(err, "Meta connect failed — try again");
  }
}

// -- POST /meta/disconnect ------------------------------------------------
// Remove ONLY this workspace's connection + token. Other
// workspaces are untouched. Also clears the legacy wrong link
// (revokes the social account) when no per-workspace row exists.

export async function handleMetaDisconnect(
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
    await verifyMember(env, input.workspaceId, input.authHeader, d);
    try {
      await d.store.deleteConnection(input.workspaceId, input.platform);
    } catch (err) {
      if (!isMigrationRequired(err)) throw err;
    }
    await d.store.revokeSocialAccount(input.workspaceId, input.platform);
    await d.store.setLiveStatus(input.workspaceId, input.platform, {
      liveVerified: false,
      liveEnabled: false,
      verifiedAt: null,
      testPostId: null,
    });
    return { status: 200, body: { ok: true, platform: input.platform } };
  } catch (err) {
    return toResult(err, "Meta disconnect failed — try again");
  }
}

// -- POST /meta/claim-preview + /meta/claim --------------------------------
// Manual form of the one-time legacy seed, for when the automatic
// seed has not run: workspace OWNER only, and only the workspace
// that already test-post-verified that exact account.

async function requireClaimIdentity(
  env: MetaEnv,
  d: ResolvedDeps,
  input: { workspaceId: string; platform: MetaPlatform; authHeader: string | null },
): Promise<{ userId: string; legacy: MetaProviderCredentials; identity: MetaIdentity; workspaceName: string | null }> {
  const { userId, role } = await verifyMember(env, input.workspaceId, input.authHeader, d);
  if (role !== "owner") {
    throw new MetaError(403, "Only the workspace owner can claim the existing connection", "owner_only");
  }
  const existing = await d.store.getConnection(input.workspaceId, input.platform);
  if (existing) {
    throw new MetaError(409, "This workspace already has its own connection", "already_connected");
  }
  const legacy = await legacyClaimEligible(env, d.store, input.workspaceId, input.platform);
  if (!legacy) {
    throw new MetaError(
      400,
      "No verified existing connection can be claimed by this workspace",
      "claim_not_available",
    );
  }
  const identity = await verifyIdentity(d.fetchImpl, input.platform, {
    accountId: legacy.accountId,
    accessToken: legacy.accessToken,
    ...(legacy.pageId ? { linkedPageId: legacy.pageId } : {}),
    ...(legacy.pageAccessToken ? { pageAccessToken: legacy.pageAccessToken } : {}),
  });
  const workspaceName = await d.store.getWorkspaceName(input.workspaceId);
  return { userId, legacy, identity, workspaceName };
}

export async function handleMetaClaimPreview(
  env: MetaEnv,
  input: { workspaceId: string; platform: MetaPlatform; authHeader: string | null },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    const { identity, workspaceName } = await requireClaimIdentity(env, d, input);
    return {
      status: 200,
      body: {
        ok: true,
        platform: input.platform,
        displayName: identity.displayName,
        externalAccountId: identity.externalAccountId,
        linkedPageId: identity.linkedPageId,
        workspaceName,
      },
    };
  } catch (err) {
    return toResult(err, "Meta claim check failed — try again");
  }
}

export async function handleMetaClaim(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    confirmedExternalAccountId?: string;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    requireAppReady(env);
    if (!input.confirmedExternalAccountId) {
      throw new MetaError(
        400,
        "Confirm the account identity first — nothing was saved",
        "confirmation_required",
      );
    }
    const { userId, legacy, identity, workspaceName } =
      await requireClaimIdentity(env, d, input);
    if (identity.externalAccountId !== input.confirmedExternalAccountId) {
      throw new MetaError(
        409,
        "Account changed since confirmation — nothing was saved",
        "identity_changed",
      );
    }
    const socialAccountId = await d.store.upsertSocialAccount(
      input.workspaceId,
      input.platform,
      identity.externalAccountId,
      identity.displayName,
    );
    const encrypted = await encryptMetaToken(
      legacy.accessToken,
      env.META_TOKEN_ENCRYPTION_KEY,
      {
        workspaceId: input.workspaceId,
        platform: input.platform,
        externalAccountId: identity.externalAccountId,
      },
    );
    await d.store.saveConnection(
      {
        workspaceId: input.workspaceId,
        platform: input.platform,
        socialAccountId,
        externalAccountId: identity.externalAccountId,
        displayName: identity.displayName,
        tokenCiphertext: encrypted.ciphertext,
        tokenNonce: encrypted.nonce,
        tokenKeyVersion: encrypted.keyVersion,
        linkedPageId: identity.linkedPageId,
        expectedDisplayName: null,
        verifiedAt: d.now().toISOString(),
      },
      userId,
    );
    return {
      status: 200,
      body: {
        ok: true,
        platform: input.platform,
        displayName: identity.displayName,
        externalAccountId: identity.externalAccountId,
        workspaceName,
      },
    };
  } catch (err) {
    return toResult(err, "Meta claim failed — try again");
  }
}

// -- POST /meta/expected-name ---------------------------------------------

export async function handleMetaExpectedName(
  env: MetaEnv,
  input: {
    workspaceId: string;
    platform: MetaPlatform;
    expectedDisplayName?: string | null;
    authHeader: string | null;
  },
  deps: MetaDeps = {},
): Promise<HandlerResult> {
  try {
    const d = resolveDeps(env, deps);
    await verifyMember(env, input.workspaceId, input.authHeader, d);
    const connection = await d.store.getConnection(input.workspaceId, input.platform);
    if (!connection) {
      throw new MetaError(400, "No connection in this workspace", "not_connected");
    }
    const expected = input.expectedDisplayName?.trim() || null;
    await d.store.setExpectedDisplayName(input.workspaceId, input.platform, expected);
    return {
      status: 200,
      body: {
        ok: true,
        platform: input.platform,
        expectedDisplayName: expected,
        nameMismatch: nameMismatch(connection.displayName, expected),
      },
    };
  } catch (err) {
    return toResult(err, "Could not save the expected name — try again");
  }
}

// -- POST /meta/test-post -------------------------------------------------
// Explicit user action only (the UI confirms destination Page +
// workspace first). Publishes through THIS workspace's connection
// and returns the real platform post id + link, or the exact
// error. No connection = no publish, ever.

export const META_TEST_ICON_URL =
  "https://social-hub-murex-psi.vercel.app/icon-1024.png";
export const META_TEST_POST_LABELS = ["test"];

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
    const { userId } = await verifyMember(env, input.workspaceId, input.authHeader, d);
    if (!env.META_APP_ID) {
      throw new MetaError(400, "Meta app setup incomplete — missing META_APP_ID", "setup_incomplete");
    }
    const connection =
      (await seedLegacyClaim(env, input.workspaceId, input.platform, d)) ??
      (await d.store.getConnection(input.workspaceId, input.platform));
    if (!connection) {
      throw new MetaError(
        400,
        `No ${input.platform} account is connected to this workspace — connect it first`,
        "not_connected",
      );
    }
    const creds = await connectionCredentials(env, d.store, connection);
    const now = d.now();
    const timestamp = now.toISOString();
    const text = `🧪 Social Hub test post — please ignore. ${timestamp}`;
    const provider = await d.createProvider(env, input.platform, creds);
    if (!provider) {
      throw new MetaError(
        502,
        `could not connect to ${input.platform} as ${connection.displayName} — check the token and try again`,
        "connect_failed",
      );
    }
    const key = `meta-test-${input.platform}-${input.workspaceId}-${now.getTime()}`;
    const result =
      input.platform === "facebook"
        ? await provider.publish({
            id: key,
            postId: key,
            accountId: connection.externalAccountId,
            body: text,
          })
        : await provider.publish({
            id: key,
            postId: key,
            accountId: connection.externalAccountId,
            body: text,
            media: [{ url: META_TEST_ICON_URL, kind: "image" }],
          });
    if (!result.ok) {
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
    const url = result.url ?? undefined;
    await d.store.setLiveStatus(input.workspaceId, input.platform, {
      liveVerified: true,
      liveEnabled: true,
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
      socialAccountId: connection.socialAccountId,
      externalId,
      publishedAt: timestamp,
      ...(url ? { externalUrl: url } : {}),
    });
    return {
      status: 200,
      body: {
        ok: true,
        externalId,
        displayName: connection.displayName,
        externalAccountId: connection.externalAccountId,
        ...(url ? { url } : {}),
      },
    };
  } catch (err) {
    return toResult(err, "Meta test post failed — try again");
  }
}

// -- POST /meta/live ------------------------------------------------------
// live=false always allowed. live=true needs this workspace's
// verified connection (live Graph read) or a verified test post.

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
    await verifyMember(env, input.workspaceId, input.authHeader, d);
    if (!input.live) {
      await d.store.setLiveStatus(input.workspaceId, input.platform, {
        liveEnabled: false,
      });
      return { status: 200, body: { ok: true, liveEnabled: false } };
    }
    const live = await d.store.getLiveStatus(input.workspaceId, input.platform);
    let verified = live?.liveVerified ?? false;
    if (!verified) {
      const connection =
        (await seedLegacyClaim(env, input.workspaceId, input.platform, d).catch(() => null)) ??
        (await d.store.getConnection(input.workspaceId, input.platform).catch(() => null));
      if (connection) {
        verified = (await verifyConnectionLive(env, d, connection)) !== null;
      }
    }
    if (!verified) {
      throw new MetaError(
        400,
        "Connect and verify this workspace's account first",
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

// -- Provider construction + scheduler resolution -------------------------

/** Build + connect a Meta provider from decrypted per-workspace
 *  credentials. Returns null (never throws, never logs a token)
 *  when the account cannot connect — its targets stay pending. */
export async function registerMetaProvider(
  env: MetaEnv,
  platform: MetaPlatform,
  credentials: MetaProviderCredentials,
  providerOptions: BaseProviderOptions = {},
): Promise<BaseProvider | null> {
  try {
    if (!env.META_APP_ID) return null;
    const provider =
      platform === "facebook"
        ? new FacebookProvider({
            credentials: {
              accessToken: credentials.accessToken,
              accountId: credentials.accountId,
              clientId: env.META_APP_ID,
            },
            ...providerOptions,
            demoMode: false,
          })
        : new InstagramProvider({
            credentials: {
              accessToken: credentials.accessToken,
              accountId: credentials.accountId,
              clientId: env.META_APP_ID,
              ...(credentials.pageId ? { pageId: credentials.pageId } : {}),
              ...(credentials.pageAccessToken
                ? { pageAccessToken: credentials.pageAccessToken }
                : {}),
            },
            ...providerOptions,
            demoMode: false,
          });
    const connected = await provider.connect();
    if (!connected.ok) {
      console.error(
        `meta: ${platform} connect failed for account ${credentials.accountId} — its targets stay pending`,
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

export interface MetaDueTarget {
  workspaceId: string;
  platform: MetaPlatform;
  /** social_accounts row id the target points at. */
  accountId: string;
}

/**
 * Resolve providers for due Meta targets, keyed by
 * `${accountId}:${platform}`. Credentials come from the post's
 * OWN workspace connection row, and the row must belong to the
 * exact social account the target points at. No row / wrong
 * account / live switch off / undecryptable token = no provider
 * (target stays pending, fails closed). The legacy global token
 * is used ONLY while migration 0023 is unapplied AND only for the
 * workspace that already test-post-verified that exact account;
 * once the table exists, the claim seed moves it per-workspace
 * and the global token is never used for publishing again.
 */
export async function loadMetaProvidersForDue(
  env: MetaEnv,
  due: MetaDueTarget[],
  deps: MetaDeps = {},
): Promise<Map<string, BaseProvider>> {
  const out = new Map<string, BaseProvider>();
  if (due.length === 0) return out;
  const d = resolveDeps(env, deps);
  const seen = new Set<string>();
  for (const target of due) {
    const key = `${target.accountId}:${target.platform}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const live = await d.store.getLiveStatus(target.workspaceId, target.platform);
      if (live && !live.liveEnabled) {
        console.error(
          `meta: ${target.platform} live switch is off for workspace ${target.workspaceId} — target stays pending`,
        );
        continue;
      }
      let connection: MetaConnectionRow | null = null;
      let migrationRequired = false;
      try {
        connection = await seedLegacyClaim(env, target.workspaceId, target.platform, d);
        if (!connection) {
          connection = await d.store.getConnection(target.workspaceId, target.platform);
        }
      } catch (err) {
        if (isMigrationRequired(err)) {
          migrationRequired = true;
        } else {
          throw err;
        }
      }
      if (migrationRequired) {
        // Pre-migration production guard: only the already
        // test-post-verified workspace may publish, only to the
        // exact account it verified. Every other workspace fails
        // closed instead of posting to the global Page.
        const legacy = await legacyClaimEligible(
          env,
          d.store,
          target.workspaceId,
          target.platform,
        );
        const account = await d.store.getSocialAccount(
          target.workspaceId,
          target.platform,
        );
        if (!legacy || !account || account.id !== target.accountId) {
          console.error(
            `meta: no verified ${target.platform} connection for workspace ${target.workspaceId} — target stays pending`,
          );
          continue;
        }
        const provider = await d.createProvider(env, target.platform, legacy);
        if (provider) out.set(key, provider);
        continue;
      }
      if (!connection) {
        console.error(
          `meta: no ${target.platform} connection for workspace ${target.workspaceId} — target stays pending`,
        );
        continue;
      }
      if (connection.socialAccountId !== target.accountId) {
        console.error(
          `meta: ${target.platform} target account does not match workspace ${target.workspaceId} connection — target stays pending`,
        );
        continue;
      }
      const creds = await connectionCredentials(env, d.store, connection);
      const provider = await d.createProvider(env, target.platform, creds);
      if (provider) out.set(key, provider);
    } catch (err) {
      console.error(
        `meta: could not resolve ${target.platform} provider for workspace ${target.workspaceId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return out;
}
