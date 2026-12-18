// Platform OAuth — connect callbacks + token verify + stored-token
// loading for the scheduler Worker (10 Phase 10 platforms + X +
// TikTok, wired 2026-12-04). Mirrors youtubeOAuth.ts exactly (same JWT
// verify, workspace membership check, service-role-only token
// storage, loader/connector shape). Reddit is deliberately absent:
// Reddit stopped accepting new public Data API requests on
// 2026-10-31, so no new app can get a key and no connect flow is
// built for it.
//
// Flow (OAuth platforms — tumblr, pinterest, vk, vimeo,
// google_business, threads, x, tiktok, blogger, linkedin):
//  1. The web app opens the platform's authorize URL (provider
//     beginOAuth) with redirect_uri =
//     https://social-hub-murex-psi.vercel.app/auth/<platform>/callback
//     and state = workspace id.
//  2. The platform redirects back to the web app, which POSTs the
//     ?code= here with the signed-in user's Supabase JWT.
//  3. This endpoint verifies the JWT, checks workspace membership,
//     exchanges the code for tokens, verifies the account, and stores
//     the tokens in platform_oauth_tokens (migration 0009 — RLS on, no
//     policies: service role only). The token is NEVER returned to the
//     browser.
//  4. At publish time buildRegistry loads the stored tokens and
//     registers a real provider per connected account.
//
// Flow (token platforms — telegram, bluesky, mastodon, woocommerce,
// and vimeo via a personal access token): the user types the
// credential in Settings; the web app POSTs it here with the JWT;
// this endpoint verifies the credential against the platform's live
// profile endpoint, then stores it the same way. The credential is
// NEVER returned to the browser and is never logged.
//
// Endpoints below are each platform's CURRENT official ones, verified
// 2026-12-02 (see the per-platform comments — never guessed):
//   Tumblr    token POST https://api.tumblr.com/v2/oauth2/token (form)
//             profile GET https://api.tumblr.com/v2/user/info
//             (tumblr/docs api.md — github.com/tumblr/docs)
//   Pinterest token POST https://api.pinterest.com/v5/oauth/token
//             (HTTP Basic app id:secret, form-encoded)
//             profile GET https://api.pinterest.com/v5/user_account
//             boards GET https://api.pinterest.com/v5/boards
//             (developers.pinterest.com/docs/api/v5/)
//   VK        token GET https://oauth.vk.com/access_token
//             profile POST https://api.vk.com/method/users.get
//             (form access_token + v=5.199; vk.com/dev, API v5.199)
//   Vimeo     token POST https://api.vimeo.com/oauth/access_token
//             (HTTP Basic client_id:client_secret, form-encoded)
//             profile GET https://api.vimeo.com/me
//             (Accept: application/vnd.vimeo.*+json;version=3.4)
//             (developer.vimeo.com; personal access tokens are
//             generated on the developer dashboard instead of OAuth)
//   Google Business
//             token POST https://oauth2.googleapis.com/token (form)
//             scope https://www.googleapis.com/auth/business.manage
//             accounts GET https://mybusinessaccountmanagement.googleapis.com/v1/accounts
//             locations GET https://mybusinessbusinessinformation.googleapis.com/v1/accounts/{id}/locations?readMask=name,title
//             (Google Business Profile APIs, developers.google.com)
//   Threads   code exchange POST https://graph.threads.com/oauth/access_token
//             (form, client_secret = the THREADS app secret)
//             long-lived GET https://graph.threads.com/access_token?grant_type=th_exchange_token
//             profile GET https://graph.threads.net/v1.0/me?fields=id,username
//             (Meta Threads API docs, "Get Access Tokens", updated
//             2026-08-12, fetched 2026-12-02: authorize host
//             https://threads.com/oauth/authorize, token endpoints on
//             graph.threads.com. The API host graph.threads.net also
//             works per the official overview, so the v1.0 profile
//             call keeps it; the OAuth token calls use the .com host
//             the current docs show.)
//   X         token POST https://api.x.com/2/oauth2/token (form,
//             HTTP Basic client_id:client_secret for this
//             confidential Web App client, code_verifier = the
//             PKCE verifier generated in the web app)
//             profile GET https://api.x.com/2/users/me
//             (X API v2 OAuth 2.0 Authorization Code + PKCE —
//             PKCE required even for confidential clients;
//             access tokens last 2h, refresh rotates both tokens)
//   TikTok    authorize GET https://www.tiktok.com/v2/auth/authorize/
//             (client_key, response_type=code, scope, redirect_uri,
//             state, code_challenge + code_challenge_method=S256)
//             token POST https://open.tiktokapis.com/v2/oauth/token/
//             (form: client_key, client_secret — in the BODY, not
//             Basic auth — grant_type, code, redirect_uri,
//             code_verifier = the PKCE verifier generated in the
//             web app)
//             profile GET https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name
//             (fields as a query param, Bearer access token — same
//             call the adapter uses; the v2 user-info endpoint is
//             GET-only — POSTing there returns 404, fixed 2026-12-04)
//             (TikTok Login Kit + Content Posting API; access
//             tokens last 24h, refresh rotates both tokens)
//   Blogger     token POST https://oauth2.googleapis.com/token (form)
//             blogs GET https://www.googleapis.com/blogger/v3/users/self/blogs
//             (Blogger API v3, developers.google.com/blogger/docs/3.0/;
//             reuses the shared Google OAuth client — YOUTUBE_CLIENT_ID /
//             YOUTUBE_CLIENT_SECRET — with scope
//             https://www.googleapis.com/auth/blogger)
//   Telegram  profile GET https://api.telegram.org/bot<token>/getMe
//             (core.telegram.org/bots/api, Bot API 10.5)
//   Bluesky   session POST https://bsky.social/xrpc/com.atproto.server.createSession
//             profile GET https://bsky.social/xrpc/app.bsky.actor.getProfile
//             refresh POST https://bsky.social/xrpc/com.atproto.server.refreshSession
//             (AT Protocol; official docs say the access JWT lasts
//             only "a few minutes" — the adapter assumed ~2h, so the
//             scheduler ALWAYS refreshes before connect, see below)
//   Mastodon  profile GET https://{instance}/api/v1/accounts/verify_credentials
//             (docs.joinmastodon.org; tokens never expire, no refresh)
//   LinkedIn  token POST https://www.linkedin.com/oauth/v2/accessToken
//             (form: grant_type, code, redirect_uri, client_id,
//             client_secret — LinkedIn OAuth 2.0 docs; access tokens
//             last ~60 days and a refresh token is issued only to
//             approved partners, so it is stored when present but
//             never required — reconnect after expiry)
//             profile GET https://api.linkedin.com/v2/userinfo
//             (OpenID Connect; sub -> author urn:li:person:{sub})
//   WooCommerce check GET {store}/wp-json/wc/v3/system_status
//             (Basic base64(consumer_key:consumer_secret))
//             (developer.woocommerce.com/docs/apis/rest-api)
//
// Secrets come ONLY from Worker env; no value is ever hardcoded or
// logged. The Pinterest and VK client ids are PUBLIC (they appear in
// the authorize URL) — the web app ships them as VITE_ vars — so the
// Worker accepts PINTEREST_CLIENT_ID / VK_CLIENT_ID as Worker secrets
// when set, and otherwise takes the public client id from the callback
// request body (field `clientId`); the secret itself is Worker-only.
import {
  BlueskyProvider,
  BloggerSocialProvider,
  GoogleBusinessProvider,
  LinkedInProvider,
  MastodonProvider,
  PinterestProvider,
  TelegramProvider,
  TikTokProvider,
  TumblrProvider,
  ThreadsProvider,
  VimeoProvider,
  VkProvider,
  WooCommerceProvider,
  XProvider,
  type BaseProvider,
} from "@social-hub/providers";
import type { PlatformId } from "@social-hub/providers";

/** Production web app origin — must match the redirect URIs
 *  registered on each platform's OAuth app (same pattern as
 *  YOUTUBE_CALLBACK_URL in youtubeOAuth.ts). */
export const PLATFORM_APP_URL = "https://social-hub-murex-psi.vercel.app";

/** Redirect URI the platform sends the user back to after consent. */
export function platformCallbackUrl(platform: OAuthPlatformId): string {
  return `${PLATFORM_APP_URL}/auth/${platform}/callback`;
}

/** Platforms with an OAuth authorize flow (authorize URL + callback). */
export const OAUTH_PLATFORMS = [
  "tumblr",
  "pinterest",
  "vk",
  "vimeo",
  "google_business",
  "threads",
  "x",
  "tiktok",
  "blogger",
  "linkedin",
] as const;
export type OAuthPlatformId = (typeof OAUTH_PLATFORMS)[number];

/** Platforms with a typed-credential verify flow (no OAuth). Vimeo
 *  appears in both lists: OAuth is one path, a personal access token
 *  is the other. */
export const VERIFY_PLATFORMS = [
  "telegram",
  "bluesky",
  "mastodon",
  "vimeo",
  "woocommerce",
] as const;
export type TokenPlatformId = (typeof VERIFY_PLATFORMS)[number];

/** All platforms this module covers (Reddit excluded — see above). */
export const CONNECT_PLATFORMS: PlatformId[] = [
  "telegram",
  "bluesky",
  "tumblr",
  "pinterest",
  "mastodon",
  "vk",
  "vimeo",
  "google_business",
  "threads",
  "woocommerce",
  "x",
  "tiktok",
  "blogger",
  "linkedin",
];
export type ConnectPlatformId = (typeof CONNECT_PLATFORMS)[number];

export function isOAuthPlatform(p: string): p is OAuthPlatformId {
  return (OAUTH_PLATFORMS as readonly string[]).includes(p);
}

export function isVerifyPlatform(p: string): p is TokenPlatformId {
  return (VERIFY_PLATFORMS as readonly string[]).includes(p);
}

export interface PlatformOAuthEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Shared Google OAuth client (YouTube + Blogger): the client id is
   *  public (VITE_YOUTUBE_CLIENT_ID in the web app); the secret is
   *  Worker-only. Blogger reuses this client — no separate
   *  BLOGGER_CLIENT_ID/SECRET exists. */
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  TUMBLR_CLIENT_ID?: string;
  TUMBLR_CLIENT_SECRET?: string;
  PINTEREST_CLIENT_ID?: string;
  PINTEREST_CLIENT_SECRET?: string;
  VK_CLIENT_ID?: string;
  VK_CLIENT_SECRET?: string;
  VIMEO_CLIENT_ID?: string;
  VIMEO_CLIENT_SECRET?: string;
  GOOGLE_BUSINESS_CLIENT_ID?: string;
  GOOGLE_BUSINESS_CLIENT_SECRET?: string;
  THREADS_CLIENT_ID?: string;
  THREADS_APP_SECRET?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
}

/** One stored connection, as loadPlatformTokens reads it back. */
export interface PlatformStoredToken {
  /** social_accounts row id (what post_targets point at). */
  accountId: string;
  provider: ConnectPlatformId;
  /** The credential: access token — or the bot token (Telegram) /
   *  the consumer key (WooCommerce). Null when nothing is stored. */
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: string | null;
  /** Platform-side account id (bot id, DID, blog name, …). */
  accountExternalId: string | null;
  accountName: string | null;
  /** Per-platform extras: blogId, boardId, ownerId, locationName,
   *  chatId, instance, storeUrl, consumerSecret, productId, handle. */
  extra: Record<string, unknown>;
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

class CallbackError extends Error {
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
    throw new CallbackError(500, `Supabase REST ${res.status} on ${path}`);
  }
  return (await res.json()) as T;
}

function requireSupabase(env: PlatformOAuthEnv): {
  supabaseUrl: string;
  serviceKey: string;
} {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new CallbackError(
      500,
      "Platform connect is not configured on the server (missing Worker secrets)",
    );
  }
  return { supabaseUrl, serviceKey };
}

/** Steps 1–2 of every handler (mirrors youtubeOAuth.ts): verify the
 *  Supabase JWT and check workspace membership. Returns the user id. */
async function verifySession(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  workspaceId: string,
  authHeader: string | null,
): Promise<string> {
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new CallbackError(401, "invalid session — sign in again");
  }
  const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authHeader },
  });
  if (!userRes.ok) {
    throw new CallbackError(401, "invalid session — sign in again");
  }
  const user = (await userRes.json()) as { id?: string };
  if (!user.id) {
    throw new CallbackError(401, "invalid session — sign in again");
  }
  const members = await sbRest<{ user_id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (members.length === 0) {
    throw new CallbackError(403, "not a member of this workspace");
  }
  return user.id;
}

interface StoredConnection {
  accessToken: string | null;
  refreshToken?: string | null;
  expiresAt?: string | null;
  accountExternalId: string;
  accountName: string;
  extra?: Record<string, unknown>;
}

/** Store server-side: social_accounts row + the tokens in
 *  platform_oauth_tokens (migration 0009). The accounts row keeps
 *  only the reference `platform_oauth_tokens:<row id>`. Existing rows
 *  are updated, never duplicated (mirrors youtubeOAuth.ts step 5). */
async function storeConnection(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  workspaceId: string,
  platform: ConnectPlatformId,
  data: StoredConnection,
): Promise<{ accountId: string; tokenRowId: string }> {
  const existing = await sbRest<{ id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `social_accounts?select=id&workspace_id=eq.${encodeURIComponent(workspaceId)}&provider=eq.${platform}`,
  );
  let accountId: string;
  if (existing.length > 0) {
    accountId = existing[0]!.id;
    await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${accountId}`, {
      method: "PATCH",
      body: JSON.stringify({
        display_name: data.accountName,
        external_account_id: data.accountExternalId,
        status: "active",
      }),
    });
  } else {
    const created = await sbRest<{ id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      "social_accounts",
      {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId,
          provider: platform,
          display_name: data.accountName,
          external_account_id: data.accountExternalId,
          status: "active",
        }),
      },
    );
    if (created.length === 0) {
      throw new CallbackError(500, `could not create the ${platform} account row`);
    }
    accountId = created[0]!.id;
  }

  const tokenBody: Record<string, unknown> = {
    social_account_id: accountId,
    provider: platform,
    access_token: data.accessToken,
    refresh_token: data.refreshToken ?? null,
    expires_at: data.expiresAt ?? null,
    account_id: data.accountExternalId,
    account_name: data.accountName,
    extra: data.extra ?? {},
  };
  const existingTokens = await sbRest<{ id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `platform_oauth_tokens?select=id&social_account_id=eq.${accountId}&provider=eq.${platform}`,
  );
  let tokenRowId: string;
  if (existingTokens.length > 0) {
    tokenRowId = existingTokens[0]!.id;
    const { social_account_id: _omitAccount, provider: _omitProvider, ...patch } = tokenBody;
    void _omitAccount;
    void _omitProvider;
    await sbRest(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `platform_oauth_tokens?id=eq.${tokenRowId}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
  } else {
    const created = await sbRest<{ id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      "platform_oauth_tokens",
      { method: "POST", body: JSON.stringify(tokenBody) },
    );
    if (created.length === 0) {
      throw new CallbackError(500, `could not store the ${platform} token`);
    }
    tokenRowId = created[0]!.id;
  }
  await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${accountId}`, {
    method: "PATCH",
    body: JSON.stringify({ encrypted_token_ref: `platform_oauth_tokens:${tokenRowId}` }),
  });
  // Phase C connection-health metadata (migration 0025): non-secret
  // expiry + verified stamp the browser may read. Fail soft
  // pre-migration — connecting must never fail over health metadata.
  try {
    await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${accountId}`, {
      method: "PATCH",
      body: JSON.stringify({
        token_expires_at: data.expiresAt ?? null,
        last_verified_at: new Date().toISOString(),
      }),
    });
  } catch {
    // Pre-migration 0025.
  }
  return { accountId, tokenRowId };
}

/** Read a form-encoded token endpoint's JSON body (or throw 502). */
async function readTokenResponse(
  res: { ok: boolean; status: number; json(): Promise<unknown> },
  platform: string,
  what: string,
): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; user_id?: number | string }> {
  if (!res.ok) {
    throw new CallbackError(
      502,
      `${platform}: ${what} refused (HTTP ${res.status}) — connect again`,
    );
  }
  return (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    user_id?: number | string;
  };
}

function expiresAtFrom(expiresIn: number | undefined): string | null {
  if (!expiresIn || expiresIn <= 0) return null;
  return new Date(Date.now() + expiresIn * 1000).toISOString();
}

/** "Basic base64(id:secret)" header value (Worker-safe btoa). */
function basicAuth(id: string, secret: string): string {
  // btoa exists in Workers and Node 16+; build the header without
  // ever logging the values.
  return `Basic ${btoa(`${id}:${secret}`)}`;
}

// -- OAuth code exchange + account verify, per platform --------------

/** Client id + secret for the platform's code exchange. The Pinterest,
 *  VK, X and TikTok client ids are public (VITE_ vars in the web app),
 *  so a `clientId` from the callback body is accepted when the Worker
 *  secret is not set; every other platform needs its Worker secrets. */
function requireOAuthSecrets(
  env: PlatformOAuthEnv,
  platform: OAuthPlatformId,
  bodyClientId?: string,
): { clientId: string; clientSecret: string } {
  const missing = (what: string): CallbackError =>
    new CallbackError(
      500,
      `${platform} OAuth is not configured on the server (missing Worker secret: ${what})`,
    );
  switch (platform) {
    case "tumblr":
      if (!env.TUMBLR_CLIENT_ID) throw missing("TUMBLR_CLIENT_ID");
      if (!env.TUMBLR_CLIENT_SECRET) throw missing("TUMBLR_CLIENT_SECRET");
      return { clientId: env.TUMBLR_CLIENT_ID, clientSecret: env.TUMBLR_CLIENT_SECRET };
    case "pinterest": {
      const clientId = env.PINTEREST_CLIENT_ID ?? bodyClientId;
      if (!clientId) throw missing("PINTEREST_CLIENT_ID");
      if (!env.PINTEREST_CLIENT_SECRET) throw missing("PINTEREST_CLIENT_SECRET");
      return { clientId, clientSecret: env.PINTEREST_CLIENT_SECRET };
    }
    case "vk": {
      const clientId = env.VK_CLIENT_ID ?? bodyClientId;
      if (!clientId) throw missing("VK_CLIENT_ID");
      if (!env.VK_CLIENT_SECRET) throw missing("VK_CLIENT_SECRET");
      return { clientId, clientSecret: env.VK_CLIENT_SECRET };
    }
    case "vimeo":
      if (!env.VIMEO_CLIENT_ID) throw missing("VIMEO_CLIENT_ID");
      if (!env.VIMEO_CLIENT_SECRET) throw missing("VIMEO_CLIENT_SECRET");
      return { clientId: env.VIMEO_CLIENT_ID, clientSecret: env.VIMEO_CLIENT_SECRET };
    case "google_business":
      if (!env.GOOGLE_BUSINESS_CLIENT_ID) throw missing("GOOGLE_BUSINESS_CLIENT_ID");
      if (!env.GOOGLE_BUSINESS_CLIENT_SECRET) throw missing("GOOGLE_BUSINESS_CLIENT_SECRET");
      return { clientId: env.GOOGLE_BUSINESS_CLIENT_ID, clientSecret: env.GOOGLE_BUSINESS_CLIENT_SECRET };
    case "threads":
      if (!env.THREADS_CLIENT_ID) throw missing("THREADS_CLIENT_ID");
      if (!env.THREADS_APP_SECRET) throw missing("THREADS_APP_SECRET");
      return { clientId: env.THREADS_CLIENT_ID, clientSecret: env.THREADS_APP_SECRET };
    case "x": {
      // The X client id is public (VITE_X_CLIENT_ID in the web app),
      // so a `clientId` from the callback body is accepted when the
      // Worker secret is not set; the secret itself is Worker-only.
      const clientId = env.X_CLIENT_ID ?? bodyClientId;
      if (!clientId) throw missing("X_CLIENT_ID");
      if (!env.X_CLIENT_SECRET) throw missing("X_CLIENT_SECRET");
      return { clientId, clientSecret: env.X_CLIENT_SECRET };
    }
    case "tiktok": {
      // The TikTok client key is public (VITE_TIKTOK_CLIENT_KEY in
      // the web app), so a `clientId` from the callback body is
      // accepted when the Worker secret is not set; the secret
      // itself is Worker-only.
      const clientId = env.TIKTOK_CLIENT_KEY ?? bodyClientId;
      if (!clientId) throw missing("TIKTOK_CLIENT_KEY");
      if (!env.TIKTOK_CLIENT_SECRET) throw missing("TIKTOK_CLIENT_SECRET");
      return { clientId, clientSecret: env.TIKTOK_CLIENT_SECRET };
    }
    case "linkedin": {
      // The LinkedIn client id is public (VITE_LINKEDIN_CLIENT_ID in
      // the web app), so a `clientId` from the callback body is
      // accepted when the Worker secret is not set; the secret itself
      // is Worker-only.
      const clientId = env.LINKEDIN_CLIENT_ID ?? bodyClientId;
      if (!clientId) throw missing("LINKEDIN_CLIENT_ID");
      if (!env.LINKEDIN_CLIENT_SECRET) throw missing("LINKEDIN_CLIENT_SECRET");
      return { clientId, clientSecret: env.LINKEDIN_CLIENT_SECRET };
    }
    case "blogger":
      // Blogger reuses the shared Google OAuth client (the same one
      // YouTube uses): the client id is public
      // (VITE_YOUTUBE_CLIENT_ID in the web app), the secret is
      // Worker-only. No separate BLOGGER_* secrets exist.
      if (!env.YOUTUBE_CLIENT_ID) throw missing("YOUTUBE_CLIENT_ID");
      if (!env.YOUTUBE_CLIENT_SECRET) throw missing("YOUTUBE_CLIENT_SECRET");
      return { clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET };
  }
}

const TUMBLR_TOKEN_URL = "https://api.tumblr.com/v2/oauth2/token";
const TUMBLR_USER_INFO_URL = "https://api.tumblr.com/v2/user/info";
const TUMBLR_USER_AGENT = "SocialHub/0.2.0 (https://social-hub-murex-psi.vercel.app)";

async function exchangeTumblr(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });
  const res = await fetchImpl(TUMBLR_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "tumblr", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "tumblr: the token exchange returned no access token");
  }
  if (!tokens.refresh_token) {
    // The adapter requests scope offline_access, so a refresh token
    // must come back; without one the connection dies after 42 min.
    throw new CallbackError(
      400,
      "tumblr: no refresh token was granted — reconnect and accept the consent screen",
    );
  }
  const infoRes = await fetchImpl(TUMBLR_USER_INFO_URL, {
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      "User-Agent": TUMBLR_USER_AGENT,
    },
  });
  if (!infoRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Tumblr account (Tumblr API returned ${infoRes.status})`,
      "account_verify_failed",
    );
  }
  const info = (await infoRes.json()) as {
    response?: { user?: { blogs?: { name?: string; title?: string }[] } };
  };
  const blog = info.response?.user?.blogs?.[0];
  if (!blog?.name) {
    throw new CallbackError(
      400,
      "no Tumblr blog found on this account — create a blog on Tumblr first, then connect again",
      "no_tumblr_blog",
    );
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: blog.name,
    accountName: blog.title ?? blog.name,
    extra: { blogId: blog.name },
  };
}

const PINTEREST_TOKEN_URL = "https://api.pinterest.com/v5/oauth/token";
const PINTEREST_USER_URL = "https://api.pinterest.com/v5/user_account";
const PINTEREST_BOARDS_URL = "https://api.pinterest.com/v5/boards?page_size=25";

async function exchangePinterest(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  const res = await fetchImpl(PINTEREST_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "pinterest", "the authorization code was refused");
  if (!tokens.access_token || !tokens.refresh_token) {
    throw new CallbackError(
      400,
      "pinterest: the token exchange did not return access + refresh tokens — reconnect and accept the consent screen",
    );
  }
  const auth = { Authorization: `Bearer ${tokens.access_token}` };
  const meRes = await fetchImpl(PINTEREST_USER_URL, { headers: auth });
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Pinterest account (Pinterest API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as { username?: string };
  if (!me.username) {
    throw new CallbackError(502, "could not verify the Pinterest account (user_account)", "account_verify_failed");
  }
  // Resolve the default board now: every Pin needs a board_id. A
  // boards failure here is not fatal — the adapter resolves the board
  // again at connect time — so a missing board just leaves extra {}.
  let extra: Record<string, unknown> = {};
  try {
    const boardsRes = await fetchImpl(PINTEREST_BOARDS_URL, { headers: auth });
    if (boardsRes.ok) {
      const boards = (await boardsRes.json()) as { items?: { id?: string }[] };
      const first = boards.items?.[0]?.id;
      if (first) extra = { boardId: first };
    }
  } catch {
    // Non-fatal (see above).
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: me.username,
    accountName: me.username,
    extra,
  };
}

const VK_TOKEN_URL = "https://oauth.vk.com/access_token";
const VK_API_BASE = "https://api.vk.com/method";
const VK_API_VERSION = "5.199";

async function exchangeVk(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  // VK's documented code exchange is a GET with query params
  // (see packages/providers/src/vk.ts).
  const tokenUrl =
    `${VK_TOKEN_URL}?client_id=${encodeURIComponent(clientId)}` +
    `&client_secret=${encodeURIComponent(clientSecret)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&code=${encodeURIComponent(code)}`;
  const res = await fetchImpl(tokenUrl, { method: "GET" });
  const tokens = await readTokenResponse(res, "vk", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "vk: the token exchange returned no access token");
  }
  // With the `offline` scope the token does not expire (expires_in 0);
  // without it, expires_in is seconds — both are handled by expiresAtFrom.
  const form = new URLSearchParams({
    access_token: tokens.access_token,
    v: VK_API_VERSION,
  });
  const meRes = await fetchImpl(`${VK_API_BASE}/users.get`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the VK account (VK API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const envelope = (await meRes.json()) as {
    response?: { id?: number; first_name?: string; last_name?: string }[];
    error?: { error_code?: number; error_msg?: string };
  };
  if (envelope.error) {
    throw new CallbackError(
      502,
      `could not verify the VK account (VK: ${envelope.error.error_msg ?? `error ${envelope.error.error_code ?? ""}`})`,
      "account_verify_failed",
    );
  }
  const user = envelope.response?.[0];
  if (!user?.id) {
    throw new CallbackError(502, "could not verify the VK account (users.get)", "account_verify_failed");
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: null,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: String(user.id),
    accountName: [user.first_name, user.last_name].filter(Boolean).join(" ") || String(user.id),
    extra: {},
  };
}

const VIMEO_TOKEN_URL = "https://api.vimeo.com/oauth/access_token";
const VIMEO_ME_URL = "https://api.vimeo.com/me";
const VIMEO_ACCEPT = "application/vnd.vimeo.*+json;version=3.4";

async function fetchVimeoMe(
  accessToken: string,
  fetchImpl: FetchFn,
): Promise<{ id: string; name: string }> {
  const meRes = await fetchImpl(VIMEO_ME_URL, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: VIMEO_ACCEPT },
  });
  if (!meRes.ok) {
    if (meRes.status === 401 || meRes.status === 403) {
      throw new CallbackError(400, "vimeo: the access token was rejected — check the token and connect again", "invalid_credentials");
    }
    throw new CallbackError(
      502,
      `could not verify the Vimeo account (Vimeo API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as { uri?: string; name?: string };
  const id = me.uri?.split("/").filter(Boolean).pop();
  if (!id) {
    throw new CallbackError(502, "could not resolve the Vimeo account (/me)", "account_verify_failed");
  }
  return { id, name: me.name ?? id };
}

async function exchangeVimeo(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  const res = await fetchImpl(VIMEO_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "vimeo", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "vimeo: the token exchange returned no access token");
  }
  // Vimeo access tokens do not expire and there is no refresh token.
  const me = await fetchVimeoMe(tokens.access_token, fetchImpl);
  return {
    accessToken: tokens.access_token,
    refreshToken: null,
    expiresAt: null,
    accountExternalId: me.id,
    accountName: me.name,
    extra: {},
  };
}

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GBP_ACCOUNT_MGMT_BASE = "https://mybusinessaccountmanagement.googleapis.com/v1";
const GBP_BUSINESS_INFO_BASE = "https://mybusinessbusinessinformation.googleapis.com/v1";

async function exchangeGoogleBusiness(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "google_business", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "google_business: the token exchange returned no access token");
  }
  if (!tokens.refresh_token) {
    // The adapter requests access_type=offline + prompt=consent, so a
    // refresh token must come back; without one the connection dies
    // after an hour.
    throw new CallbackError(
      400,
      "google_business: no refresh token was granted — reconnect and accept the consent screen",
    );
  }
  const auth = { Authorization: `Bearer ${tokens.access_token}` };
  // Discovery (mirrors GoogleBusinessProvider.discoverFirstLocation):
  // list accounts, then that account's locations (readMask required),
  // then read the first location's title for the display name.
  const accountsRes = await fetchImpl(`${GBP_ACCOUNT_MGMT_BASE}/accounts`, { headers: auth });
  if (!accountsRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Google Business Profile account (Google API returned ${accountsRes.status})`,
      "account_verify_failed",
    );
  }
  const accounts = (await accountsRes.json()) as { accounts?: { name?: string }[] };
  const accountName = accounts.accounts?.[0]?.name;
  if (!accountName) {
    throw new CallbackError(
      400,
      "no Google Business Profile account found — create a Business Profile and manage a location first, then connect again",
      "no_business_location",
    );
  }
  const locationsRes = await fetchImpl(
    `${GBP_BUSINESS_INFO_BASE}/${accountName}/locations?readMask=name,title&pageSize=100`,
    { headers: auth },
  );
  if (!locationsRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Google Business Profile location (Google API returned ${locationsRes.status})`,
      "account_verify_failed",
    );
  }
  const locations = (await locationsRes.json()) as { locations?: { name?: string }[] };
  const locationName = locations.locations?.[0]?.name;
  if (!locationName) {
    throw new CallbackError(
      400,
      "no Google Business Profile location found — create a Business Profile location first, then connect again",
      "no_business_location",
    );
  }
  const locationRes = await fetchImpl(
    `${GBP_BUSINESS_INFO_BASE}/${locationName}?readMask=name,title`,
    { headers: auth },
  );
  if (!locationRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Google Business Profile location (Google API returned ${locationRes.status})`,
      "account_verify_failed",
    );
  }
  const location = (await locationRes.json()) as { name?: string; title?: string };
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: location.name ?? locationName,
    accountName: location.title ?? locationName,
    extra: { locationName },
  };
}

const THREADS_TOKEN_URL = "https://graph.threads.com/oauth/access_token";
const THREADS_EXCHANGE_URL = "https://graph.threads.com/access_token";
const THREADS_ME_URL = "https://graph.threads.net/v1.0/me?fields=id,username";

async function exchangeThreads(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  const shortRes = await fetchImpl(THREADS_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const short = await readTokenResponse(shortRes, "threads", "the authorization code was refused");
  if (!short.access_token) {
    throw new CallbackError(502, "threads: the token exchange returned no access token");
  }
  // Trade the 1-hour short-lived token for a 60-day long-lived one
  // (grant th_exchange_token, with the Threads app secret — NOT the
  // app's main secret). Only the long-lived token is ever stored.
  const exchangeUrl =
    `${THREADS_EXCHANGE_URL}?grant_type=th_exchange_token` +
    `&client_secret=${encodeURIComponent(clientSecret)}` +
    `&access_token=${encodeURIComponent(short.access_token)}`;
  const longRes = await fetchImpl(exchangeUrl, { method: "GET" });
  const long = await readTokenResponse(longRes, "threads", "the long-lived token exchange was refused");
  if (!long.access_token) {
    throw new CallbackError(502, "threads: the long-lived token exchange returned no access token");
  }
  const meRes = await fetchImpl(THREADS_ME_URL, {
    headers: { Authorization: `Bearer ${long.access_token}` },
  });
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Threads account (Threads API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as { id?: string; username?: string };
  if (!me.id) {
    throw new CallbackError(502, "could not verify the Threads account (/me)", "account_verify_failed");
  }
  return {
    accessToken: long.access_token,
    refreshToken: null,
    expiresAt: expiresAtFrom(long.expires_in),
    accountExternalId: me.id,
    accountName: me.username ?? me.id,
    extra: {},
  };
}

const BLOGGER_USER_BLOGS_URL =
  "https://www.googleapis.com/blogger/v3/users/self/blogs";

/** Blogger: same Google token endpoint as Google Business, then
 *  verify the user has a blog (first blog wins — the adapter posts
 *  there unless a blog id is configured). The Blogger API v3 scope
 *  is https://www.googleapis.com/auth/blogger (see
 *  packages/providers/src/blogger.ts). */
async function exchangeBlogger(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "blogger", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "blogger: the token exchange returned no access token");
  }
  if (!tokens.refresh_token) {
    // The adapter requests access_type=offline + prompt=consent, so a
    // refresh token must come back; without one the connection dies
    // after an hour.
    throw new CallbackError(
      400,
      "blogger: no refresh token was granted — reconnect and accept the consent screen",
    );
  }
  const auth = { Authorization: `Bearer ${tokens.access_token}` };
  const blogsRes = await fetchImpl(BLOGGER_USER_BLOGS_URL, { headers: auth });
  if (!blogsRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Blogger account (Blogger API returned ${blogsRes.status})`,
      "account_verify_failed",
    );
  }
  const blogs = (await blogsRes.json()) as {
    items?: { id?: string; name?: string; url?: string }[];
  };
  const blog = blogs.items?.[0];
  if (!blog?.id) {
    throw new CallbackError(
      400,
      "no Blogger blog found on this Google account — create a blog on Blogger first, then connect again",
      "no_blogger_blog",
    );
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: blog.id,
    accountName: blog.name ?? blog.id,
    extra: { blogId: blog.id },
  };
}

async function exchangeOAuthCode(
  platform: OAuthPlatformId,
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
  codeVerifier?: string,
): Promise<StoredConnection> {
  switch (platform) {
    case "tumblr":
      return exchangeTumblr(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "pinterest":
      return exchangePinterest(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "vk":
      return exchangeVk(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "vimeo":
      return exchangeVimeo(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "google_business":
      return exchangeGoogleBusiness(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "threads":
      return exchangeThreads(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "x":
      return exchangeX(clientId, clientSecret, code, redirectUri, codeVerifier, fetchImpl);
    case "tiktok":
      return exchangeTikTok(clientId, clientSecret, code, redirectUri, codeVerifier, fetchImpl);
    case "blogger":
      return exchangeBlogger(clientId, clientSecret, code, redirectUri, fetchImpl);
    case "linkedin":
      return exchangeLinkedIn(clientId, clientSecret, code, redirectUri, fetchImpl);
  }
}

const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_USERINFO_URL = "https://api.linkedin.com/v2/userinfo";

async function exchangeLinkedIn(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetchImpl(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "linkedin", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "linkedin: the token exchange returned no access token");
  }
  // No refresh-token requirement: LinkedIn issues refresh tokens only
  // to approved partners. The ~60-day access token is stored with its
  // expiry; after that the account shows reconnect-needed instead of
  // failing posts. A refresh token IS stored when one is granted.
  const meRes = await fetchImpl(LINKEDIN_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the LinkedIn account (LinkedIn API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as { sub?: string; name?: string };
  if (!me.sub) {
    throw new CallbackError(502, "could not verify the LinkedIn account (GET /v2/userinfo)", "account_verify_failed");
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: `urn:li:person:${me.sub}`,
    accountName: me.name ?? me.sub,
    extra: {},
  };
}

const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/";

async function exchangeTikTok(
  clientKey: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  codeVerifier: string | undefined,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  // TikTok's Login Kit requires PKCE for the web app: the verifier
  // the web app generated at authorize time must arrive with the
  // code. Without it the exchange is refused — and a stale/empty
  // verifier means the connect flow was restarted, so say so
  // plainly.
  if (!codeVerifier) {
    throw new CallbackError(
      400,
      "tiktok: PKCE code_verifier missing — restart the connect flow from Settings",
      "missing_code_verifier",
    );
  }
  // Unlike X/Pinterest/Vimeo, TikTok takes client_key +
  // client_secret in the form body — NOT in a Basic-auth header
  // (Login Kit docs).
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  const res = await fetchImpl(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "tiktok", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "tiktok: the token exchange returned no access token");
  }
  if (!tokens.refresh_token) {
    // A refresh token is what keeps the connection alive past 24h;
    // without one the account would need a reconnect every day.
    throw new CallbackError(
      400,
      "tiktok: no refresh token was granted — reconnect and accept the consent screen",
    );
  }
  // Verify the creator with the same GET /v2/user/info/ call the
  // adapter uses (fields open_id + display_name as a query param).
  // The v2 user-info endpoint is GET-only — POST returns 404.
  const meRes = await fetchImpl(
    `${TIKTOK_USER_INFO_URL}?fields=${encodeURIComponent("open_id,display_name")}`,
    {
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
      },
    },
  );
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the TikTok account (TikTok API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as {
    data?: { user?: { open_id?: string; display_name?: string } };
  };
  const user = me.data?.user;
  if (!user?.open_id) {
    throw new CallbackError(
      502,
      "could not verify the TikTok account (GET /v2/user/info/)",
      "account_verify_failed",
    );
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: user.open_id,
    accountName: user.display_name ?? user.open_id,
    extra: {},
  };
}

const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
const X_ME_URL = "https://api.x.com/2/users/me";

async function exchangeX(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
  codeVerifier: string | undefined,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  // X requires PKCE even for confidential clients: the verifier the
  // web app generated at authorize time must arrive with the code.
  // Without it the exchange is refused — and a stale/empty verifier
  // means the connect flow was restarted, so say so plainly.
  if (!codeVerifier) {
    throw new CallbackError(
      400,
      "x: PKCE code_verifier missing — restart the connect flow from Settings",
      "missing_code_verifier",
    );
  }
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
    client_id: clientId,
  });
  const res = await fetchImpl(X_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      // Confidential (Web App) client: HTTP Basic auth,
      // client_id:client_secret (X OAuth 2.0 docs).
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: form.toString(),
  });
  const tokens = await readTokenResponse(res, "x", "the authorization code was refused");
  if (!tokens.access_token) {
    throw new CallbackError(502, "x: the token exchange returned no access token");
  }
  if (!tokens.refresh_token) {
    // The adapter requests scope offline.access, so a refresh token
    // must come back; without one the connection dies after 2 hours.
    throw new CallbackError(
      400,
      "x: no refresh token was granted — reconnect and accept the consent screen",
    );
  }
  const meRes = await fetchImpl(X_ME_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!meRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the X account (X API returned ${meRes.status})`,
      "account_verify_failed",
    );
  }
  const me = (await meRes.json()) as {
    data?: { id?: string; username?: string; name?: string };
  };
  if (!me.data?.id || !me.data.username) {
    throw new CallbackError(502, "could not verify the X account (GET /2/users/me)", "account_verify_failed");
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAtFrom(tokens.expires_in),
    accountExternalId: me.data.id,
    accountName: `@${me.data.username}`,
    extra: {},
  };
}

/** POST /oauth/:platform/callback — exchange the code, verify the
 *  account, store the tokens. Returns {status, body}; the body never
 *  contains a token. */
export async function handlePlatformOAuthCallback(
  env: PlatformOAuthEnv,
  platform: string,
  input: {
    code: string;
    workspaceId: string;
    authHeader: string | null;
    /** Public client id (Pinterest/VK/X/TikTok) when the Worker secret is not set. */
    clientId?: string;
    /** PKCE code_verifier (X and TikTok) — generated in the web app at
     *  authorize time and sent with the code. */
    codeVerifier?: string;
  },
  fetchImpl: FetchFn = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isOAuthPlatform(platform)) {
    return {
      status: 400,
      body: { error: `unknown platform: ${platform}`, code: "unknown_platform" },
    };
  }
  try {
    const { supabaseUrl, serviceKey } = requireSupabase(env);
    const { code, workspaceId, authHeader } = input;
    if (!code || !workspaceId) {
      throw new CallbackError(400, "code and workspaceId are required");
    }
    await verifySession(supabaseUrl, serviceKey, fetchImpl, workspaceId, authHeader);
    const { clientId, clientSecret } = requireOAuthSecrets(env, platform, input.clientId);
    const connection = await exchangeOAuthCode(
      platform,
      clientId,
      clientSecret,
      code,
      platformCallbackUrl(platform),
      fetchImpl,
      input.codeVerifier,
    );
    const { accountId } = await storeConnection(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      workspaceId,
      platform,
      connection,
    );
    return {
      status: 200,
      body: {
        ok: true,
        accountName: connection.accountName,
        displayName: connection.accountName,
        accountId,
      },
    };
  } catch (err) {
    if (err instanceof CallbackError) {
      return {
        status: err.status,
        body: err.code
          ? { error: err.message, code: err.code }
          : { error: err.message },
      };
    }
    console.error(
      `platform oauth callback failed (${platform}):`,
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: `${platform} connect failed — try again` } };
  }
}

// -- Token verify, per platform ----------------------------------------

/** The platform rejected the credential (bad token/key/password):
 *  a client error (400), not a platform outage (502). */
function invalidCredentials(platform: string, hint: string): CallbackError {
  return new CallbackError(
    400,
    `${platform}: ${hint} — check the credential and try again`,
    "invalid_credentials",
  );
}

function requireCredential(
  platform: string,
  credentials: Record<string, unknown>,
  field: string,
  label: string,
): string {
  const value = credentials[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new CallbackError(400, `${platform}: ${label} is required`);
  }
  return value.trim();
}

function normalizeHost(raw: string): string {
  // Strip a scheme / trailing slash so "https://shop.example/" and
  // "shop.example" build the same API base.
  return raw.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
}

async function verifyTelegram(
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const botToken = requireCredential("telegram", credentials, "botToken", "bot token");
  const chatId = requireCredential("telegram", credentials, "chatId", "chat id (channel @username or chat id)");
  // The bot token goes in the URL path (never an Authorization
  // header) — and is never logged or returned.
  const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/getMe`, {
    method: "GET",
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: { id?: number; first_name?: string; username?: string };
    description?: string;
  };
  if (!res.ok || body.ok === false || !body.result?.id) {
    if (res.status === 401 || res.status === 403) {
      throw invalidCredentials("telegram", "the bot token was rejected");
    }
    throw new CallbackError(
      502,
      `could not verify the Telegram bot (Telegram API returned ${res.status}${body.description ? `: ${body.description}` : ""})`,
      "account_verify_failed",
    );
  }
  const bot = body.result;
  return {
    accessToken: botToken,
    refreshToken: null,
    expiresAt: null,
    accountExternalId: String(bot.id),
    accountName: bot.username ? `@${bot.username}` : (bot.first_name ?? String(bot.id)),
    extra: { chatId },
  };
}

const BLUESKY_HOST = "https://bsky.social";

async function verifyBluesky(
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const handle = requireCredential("bluesky", credentials, "handle", "Bluesky handle");
  const appPassword = requireCredential("bluesky", credentials, "appPassword", "app password");
  const sessionRes = await fetchImpl(`${BLUESKY_HOST}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: handle, password: appPassword }),
  });
  if (!sessionRes.ok) {
    if (sessionRes.status === 401 || sessionRes.status === 403) {
      throw invalidCredentials("bluesky", "the handle or app password was rejected");
    }
    throw new CallbackError(
      502,
      `could not sign in to Bluesky (Bluesky returned ${sessionRes.status})`,
      "account_verify_failed",
    );
  }
  const session = (await sessionRes.json()) as {
    accessJwt?: string;
    refreshJwt?: string;
    did?: string;
    handle?: string;
  };
  if (!session.accessJwt || !session.did) {
    throw new CallbackError(502, "bluesky: the session did not return an access token", "account_verify_failed");
  }
  const profileRes = await fetchImpl(
    `${BLUESKY_HOST}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(session.did)}`,
    { headers: { Authorization: `Bearer ${session.accessJwt}` } },
  );
  if (!profileRes.ok) {
    throw new CallbackError(
      502,
      `could not verify the Bluesky account (Bluesky returned ${profileRes.status})`,
      "account_verify_failed",
    );
  }
  const profile = (await profileRes.json()) as {
    did?: string;
    handle?: string;
    displayName?: string;
  };
  if (!profile.did) {
    throw new CallbackError(502, "could not verify the Bluesky account (getProfile)", "account_verify_failed");
  }
  return {
    accessToken: session.accessJwt,
    refreshToken: session.refreshJwt ?? null,
    // Official docs say the access JWT lasts only "a few minutes"
    // and the session response carries no expiry — the adapter
    // trusts it for at most 2 minutes
    // (BLUESKY_ACCESS_JWT_MAX_AGE_MS). Store the same 2-minute
    // window; the scheduler always refreshes before connect anyway.
    expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    accountExternalId: profile.did,
    accountName: profile.displayName ?? profile.handle ?? session.handle ?? profile.did,
    extra: { handle: profile.handle ?? handle },
  };
}

async function verifyMastodon(
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const instance = normalizeHost(
    requireCredential("mastodon", credentials, "instance", "Mastodon instance domain"),
  );
  const accessToken = requireCredential("mastodon", credentials, "accessToken", "access token");
  const res = await fetchImpl(`https://${instance}/api/v1/accounts/verify_credentials`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw invalidCredentials("mastodon", "the access token was rejected by this instance");
    }
    throw new CallbackError(
      502,
      `could not verify the Mastodon account (instance returned ${res.status})`,
      "account_verify_failed",
    );
  }
  const account = (await res.json()) as {
    id?: string;
    username?: string;
    acct?: string;
    display_name?: string;
  };
  if (!account.id) {
    throw new CallbackError(502, "could not verify the Mastodon account (verify_credentials)", "account_verify_failed");
  }
  return {
    accessToken,
    refreshToken: null,
    // Mastodon user tokens do not expire and there is no refresh.
    expiresAt: null,
    accountExternalId: String(account.id),
    accountName: account.acct
      ? `@${account.acct}`
      : (account.display_name ?? account.username ?? String(account.id)),
    extra: { instance },
  };
}

async function verifyVimeoToken(
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  // The web app sends `personalAccessToken`; accept `accessToken` too.
  const raw =
    typeof credentials.personalAccessToken === "string" &&
    credentials.personalAccessToken.trim()
      ? (credentials.personalAccessToken as string).trim()
      : requireCredential("vimeo", credentials, "accessToken", "personal access token");
  const me = await fetchVimeoMe(raw, fetchImpl);
  return {
    accessToken: raw,
    refreshToken: null,
    expiresAt: null,
    accountExternalId: me.id,
    accountName: me.name,
    extra: {},
  };
}

async function verifyWooCommerce(
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  const storeUrl = normalizeHost(
    requireCredential("woocommerce", credentials, "storeUrl", "store URL"),
  );
  const consumerKey = requireCredential("woocommerce", credentials, "consumerKey", "consumer key");
  const consumerSecret = requireCredential("woocommerce", credentials, "consumerSecret", "consumer secret");
  const productId =
    typeof credentials.productId === "string" && credentials.productId.trim()
      ? credentials.productId.trim()
      : undefined;
  const res = await fetchImpl(`https://${storeUrl}/wp-json/wc/v3/system_status`, {
    headers: { Authorization: basicAuth(consumerKey, consumerSecret) },
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw invalidCredentials("woocommerce", "the store rejected the consumer key/secret");
    }
    throw new CallbackError(
      502,
      `could not verify the WooCommerce store (store returned ${res.status})`,
      "account_verify_failed",
    );
  }
  // The consumer secret is credential material: it lives in `extra`
  // (service-role-only table, never returned to the browser) next to
  // the consumer key in access_token.
  return {
    accessToken: consumerKey,
    refreshToken: null,
    expiresAt: null,
    accountExternalId: storeUrl,
    accountName: storeUrl,
    extra: { storeUrl: `https://${storeUrl}`, consumerSecret, ...(productId ? { productId } : {}) },
  };
}

async function verifyCredentials(
  platform: TokenPlatformId,
  credentials: Record<string, unknown>,
  fetchImpl: FetchFn,
): Promise<StoredConnection> {
  switch (platform) {
    case "telegram":
      return verifyTelegram(credentials, fetchImpl);
    case "bluesky":
      return verifyBluesky(credentials, fetchImpl);
    case "mastodon":
      return verifyMastodon(credentials, fetchImpl);
    case "vimeo":
      return verifyVimeoToken(credentials, fetchImpl);
    case "woocommerce":
      return verifyWooCommerce(credentials, fetchImpl);
  }
}

/** POST /oauth/:platform/verify — verify typed credentials against
 *  the platform's live endpoint, then store them server-side.
 *  Returns {status, body}; the body never contains a credential. */
export async function handlePlatformVerify(
  env: PlatformOAuthEnv,
  platform: string,
  input: {
    workspaceId: string;
    credentials: Record<string, unknown>;
    authHeader: string | null;
    /** Identity-check step (v0.4.0 Phase 1): verify against the
     *  platform and return the account name/id, saving NOTHING.
     *  The UI shows a confirmation naming account + workspace;
     *  Cancel saves nothing. */
    preview?: boolean;
    /** The external account id the user confirmed from preview.
     *  When present it must still match, or nothing is saved. */
    confirmedExternalAccountId?: string;
  },
  fetchImpl: FetchFn = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isVerifyPlatform(platform)) {
    return {
      status: 400,
      body: { error: `unknown platform: ${platform}`, code: "unknown_platform" },
    };
  }
  try {
    const { supabaseUrl, serviceKey } = requireSupabase(env);
    const { workspaceId, credentials, authHeader } = input;
    if (!workspaceId || !credentials || typeof credentials !== "object") {
      throw new CallbackError(400, "workspaceId and credentials are required");
    }
    await verifySession(supabaseUrl, serviceKey, fetchImpl, workspaceId, authHeader);
    const connection = await verifyCredentials(platform, credentials, fetchImpl);
    if (input.preview) {
      const workspaces = await sbRest<{ name: string }[]>(
        supabaseUrl,
        serviceKey,
        fetchImpl,
        `workspaces?select=name&id=eq.${encodeURIComponent(workspaceId)}`,
      );
      return {
        status: 200,
        body: {
          ok: true,
          preview: true,
          displayName: connection.accountName,
          accountName: connection.accountName,
          externalAccountId: connection.accountExternalId,
          workspaceName: workspaces[0]?.name ?? null,
        },
      };
    }
    if (
      input.confirmedExternalAccountId &&
      input.confirmedExternalAccountId !== connection.accountExternalId
    ) {
      throw new CallbackError(
        409,
        "Account changed since confirmation — nothing was saved",
        "identity_changed",
      );
    }
    const { accountId } = await storeConnection(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      workspaceId,
      platform,
      connection,
    );
    return {
      status: 200,
      body: {
        ok: true,
        displayName: connection.accountName,
        accountName: connection.accountName,
        accountId,
        externalAccountId: connection.accountExternalId,
      },
    };
  } catch (err) {
    if (err instanceof CallbackError) {
      return {
        status: err.status,
        body: err.code
          ? { error: err.message, code: err.code }
          : { error: err.message },
      };
    }
    console.error(
      `platform verify failed (${platform}):`,
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: `${platform} verify failed — try again` } };
  }
}

// -- Stored-token loading + connecting (scheduler time) ---------------

/** Load every connected account's stored tokens for one platform
 *  (service role only). Returns a map keyed by social_accounts row
 *  id. Rows without an access token are skipped — there is nothing to
 *  connect with. */
export async function loadPlatformTokens(
  env: PlatformOAuthEnv,
  platform: ConnectPlatformId,
  fetchImpl: FetchFn = fetch,
): Promise<Map<string, PlatformStoredToken>> {
  const out = new Map<string, PlatformStoredToken>();
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return out;
  const accounts = await sbRest<{ id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `social_accounts?select=id&provider=eq.${platform}&status=eq.active`,
  );
  if (accounts.length === 0) return out;
  const ids = accounts.map((a) => a.id).join(",");
  const rows = await sbRest<
    {
      social_account_id: string;
      provider: string;
      access_token: string | null;
      refresh_token: string | null;
      expires_at: string | null;
      account_id: string | null;
      account_name: string | null;
      extra: Record<string, unknown> | null;
    }[]
  >(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `platform_oauth_tokens?select=social_account_id,provider,access_token,refresh_token,expires_at,account_id,account_name,extra&provider=eq.${platform}&social_account_id=in.(${ids})`,
  );
  for (const row of rows) {
    if (!row.access_token) continue;
    out.set(row.social_account_id, {
      accountId: row.social_account_id,
      provider: platform,
      accessToken: row.access_token,
      refreshToken: row.refresh_token,
      expiresAt: row.expires_at,
      accountExternalId: row.account_id,
      accountName: row.account_name,
      extra: row.extra ?? {},
    });
  }
  return out;
}

function extraString(extra: Record<string, unknown>, key: string): string | undefined {
  const value = extra[key];
  return typeof value === "string" && value ? value : undefined;
}

/** Build a live, connected-ready adapter from a stored token. Returns
 *  null when the platform needs a Worker secret that is not set (the
 *  account then stays unregistered, never failed). */
function buildProvider(
  env: PlatformOAuthEnv,
  platform: ConnectPlatformId,
  token: PlatformStoredToken,
): BaseProvider | null {
  const extra = token.extra;
  const live = { demoMode: false } as const;
  switch (platform) {
    case "telegram":
      return new TelegramProvider({
        ...live,
        credentials: {
          botToken: token.accessToken ?? undefined,
          chatId: extraString(extra, "chatId"),
        },
      });
    case "bluesky":
      return new BlueskyProvider({
        ...live,
        credentials: {
          handle: extraString(extra, "handle"),
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          accountId: token.accountExternalId ?? undefined,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "tumblr":
      return new TumblrProvider({
        ...live,
        blogId: extraString(extra, "blogId"),
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.TUMBLR_CLIENT_ID,
          clientSecret: env.TUMBLR_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "pinterest":
      return new PinterestProvider({
        ...live,
        boardId: extraString(extra, "boardId"),
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.PINTEREST_CLIENT_ID,
          clientSecret: env.PINTEREST_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "mastodon":
      return new MastodonProvider({
        ...live,
        instance: extraString(extra, "instance"),
        credentials: {
          instance: extraString(extra, "instance"),
          accessToken: token.accessToken ?? undefined,
        },
      });
    case "vk":
      return new VkProvider({
        ...live,
        ownerId: extraString(extra, "ownerId"),
        credentials: {
          accessToken: token.accessToken ?? undefined,
          clientId: env.VK_CLIENT_ID,
          clientSecret: env.VK_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "vimeo":
      return new VimeoProvider({
        ...live,
        credentials: {
          accessToken: token.accessToken ?? undefined,
          clientId: env.VIMEO_CLIENT_ID,
          clientSecret: env.VIMEO_CLIENT_SECRET,
        },
      });
    case "google_business":
      return new GoogleBusinessProvider({
        ...live,
        locationName: extraString(extra, "locationName"),
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.GOOGLE_BUSINESS_CLIENT_ID,
          clientSecret: env.GOOGLE_BUSINESS_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "threads":
      return new ThreadsProvider({
        ...live,
        credentials: {
          accessToken: token.accessToken ?? undefined,
          clientId: env.THREADS_CLIENT_ID,
          clientSecret: env.THREADS_APP_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "woocommerce":
      return new WooCommerceProvider({
        ...live,
        storeUrl: extraString(extra, "storeUrl"),
        consumerKey: token.accessToken ?? undefined,
        consumerSecret: extraString(extra, "consumerSecret"),
        productId: extraString(extra, "productId"),
      });
    case "x":
      return new XProvider({
        ...live,
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.X_CLIENT_ID,
          clientSecret: env.X_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "tiktok":
      // Default mode is inbox (draft) — the adapter refuses Direct
      // Post until the app passes TikTok's audit, so a connected
      // account never publishes a private surprise post.
      return new TikTokProvider({
        ...live,
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.TIKTOK_CLIENT_KEY,
          clientSecret: env.TIKTOK_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "linkedin":
      return new LinkedInProvider({
        ...live,
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.LINKEDIN_CLIENT_ID,
          clientSecret: env.LINKEDIN_CLIENT_SECRET,
          accountId: token.accountExternalId ?? undefined,
          expiresAt: token.expiresAt ?? undefined,
        },
      });
    case "blogger":
      return new BloggerSocialProvider({
        ...live,
        blogId: extraString(extra, "blogId"),
        credentials: {
          accessToken: token.accessToken ?? undefined,
          refreshToken: token.refreshToken ?? undefined,
          clientId: env.YOUTUBE_CLIENT_ID,
          clientSecret: env.YOUTUBE_CLIENT_SECRET,
          expiresAt: token.expiresAt ?? undefined,
          blogId: extraString(extra, "blogId"),
        },
      });
  }
  // Unreachable for a ConnectPlatformId, but TypeScript needs the
  // ending return (and a non-platform string must not build anything).
  return null;
}

/** Persist tokens rotated by a successful refresh (Tumblr, Pinterest,
 *  Bluesky, X and TikTok rotate the refresh token on every use; without this
 *  the NEXT run would refresh with the stale stored token and the
 *  account would need a reconnect). Best-effort: a storage failure
 *  is logged, never fatal — the in-memory tokens still publish this
 *  run. Never throws. */
async function persistRefreshedTokens(
  env: PlatformOAuthEnv,
  platform: ConnectPlatformId,
  token: PlatformStoredToken,
  provider: BaseProvider,
  fetchImpl: FetchFn,
): Promise<void> {
  try {
    const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) return;
    const current = provider.currentCredentials;
    const patch: Record<string, unknown> = {};
    if (current.accessToken && current.accessToken !== token.accessToken) {
      patch.access_token = current.accessToken;
    }
    if (
      current.refreshToken !== undefined &&
      current.refreshToken !== (token.refreshToken ?? undefined) &&
      current.refreshToken !== null
    ) {
      patch.refresh_token = current.refreshToken;
    }
    if (current.expiresAt && current.expiresAt !== token.expiresAt) {
      patch.expires_at = current.expiresAt;
    }
    if (Object.keys(patch).length === 0) return;
    await sbRest(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `platform_oauth_tokens?social_account_id=eq.${encodeURIComponent(token.accountId)}&provider=eq.${platform}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    );
  } catch (err) {
    console.error(
      `platform tokens: could not persist refreshed ${platform} tokens for ${token.accountId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Flip social_accounts.status to needs_reconnect so Settings shows
 *  "reconnect needed" instead of a false Live badge. Best-effort:
 *  a storage failure is logged, never fatal. Reconnecting through
 *  Settings sets status back to active (storeConnection). */
async function markNeedsReconnect(
  env: PlatformOAuthEnv,
  accountId: string,
  fetchImpl: FetchFn,
): Promise<void> {
  try {
    const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) return;
    await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${encodeURIComponent(accountId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "needs_reconnect" }),
    });
  } catch (err) {
    console.error(
      `platform tokens: could not mark ${accountId} needs_reconnect:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Build a live, connected provider from a stored token. Returns null
 *  when the token cannot be refreshed or the account cannot be
 *  verified — the target then stays pending (never failed for our own
 *  token problem), mirroring connectYouTubeProvider.
 *
 *  Refresh policy: Bluesky's access JWT lasts only a few minutes per
 *  the official docs (and the adapter's refresh flow is being fixed
 *  in parallel), so Bluesky ALWAYS refreshes before connect, and a
 *  failed refresh means "stays pending, reconnect needed" — never
 *  failed. Every other platform refreshes only when its stored token
 *  is expired or expires within 5 minutes; platforms with no refresh
 *  endpoint (Mastodon, Vimeo, WooCommerce, Telegram) carry no
 *  expiry, so they connect directly. X access tokens last 2 hours
 *  and the refresh rotates both tokens (persisted above). */
export async function connectPlatformProvider(
  env: PlatformOAuthEnv,
  platform: ConnectPlatformId,
  token: PlatformStoredToken,
  fetchImpl: FetchFn = fetch,
): Promise<BaseProvider | null> {
  const provider = buildProvider(env, platform, token);
  if (!provider) return null;
  const label = `${platform} account ${token.accountId}`;
  const needsRefresh =
    platform === "bluesky" ||
    (token.expiresAt !== null &&
      token.expiresAt !== undefined &&
      new Date(token.expiresAt).getTime() <= Date.now() + 5 * 60 * 1000);
  if (needsRefresh) {
    const refreshed = await provider.refreshToken();
    if (!refreshed.ok) {
      console.error(
        `${label}: refresh failed — reconnect needed (targets stay pending)`,
      );
      // Surface it in Settings instead of silently staying "Live":
      // a permanent auth failure flips the account to
      // needs_reconnect (schema status since migration 0001, never
      // set until now). Transient/network errors do not flip it.
      if (refreshed.error?.permanent) {
        await markNeedsReconnect(env, token.accountId, fetchImpl);
      }
      return null;
    }
    await persistRefreshedTokens(env, platform, token, provider, fetchImpl);
  }
  const connected = await provider.connect();
  if (!connected.ok) {
    console.error(
      `${label}: connect failed — ${connected.error?.message ?? "unknown"} (targets stay pending)`,
    );
    if (connected.error?.permanent && connected.error.kind === "auth") {
      await markNeedsReconnect(env, token.accountId, fetchImpl);
    }
    return null;
  }
  return provider;
}
