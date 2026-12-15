// YouTube OAuth — connect callback + stored-token loading for the
// scheduler Worker (YouTube publishing, 2026-11-30).
//
// Flow:
//  1. The web app opens Google OAuth (YouTubeProvider.beginOAuth) with
//     redirect_uri = YOUTUBE_CALLBACK_URL and state = workspace id.
//  2. Google redirects back to the web app, which POSTs the ?code= here
//     with the signed-in user's Supabase JWT.
//  3. This endpoint verifies the JWT, checks workspace membership,
//     exchanges the code for tokens, verifies the channel, and stores
//     the refresh token in youtube_oauth_tokens (migration 0006 — RLS
//     on, no policies: service role only). The token is NEVER returned
//     to the browser.
//  4. At publish time runOnce loads the stored tokens and registers a
//     real YouTubeProvider per connected channel.
//
// Secrets come ONLY from Worker env (YOUTUBE_CLIENT_ID /
// YOUTUBE_CLIENT_SECRET); no value is ever hardcoded or logged.
import { YouTubeProvider } from "@social-hub/providers";

/** Must match the redirect URI registered on the Google OAuth client. */
export const YOUTUBE_CALLBACK_URL =
  "https://social-hub-murex-psi.vercel.app/auth/youtube/callback";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_CHANNELS_URL =
  "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";

export interface YouTubeOAuthEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
}

export interface YouTubeStoredToken {
  /** social_accounts row id (what post_targets point at). */
  accountId: string;
  channelId: string;
  channelTitle: string;
  refreshToken: string;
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
  /** Stable machine-readable reason, surfaced to the web app (e.g. "no_youtube_channel"). */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Message shown when the Google account has no YouTube channel yet. */
const NO_CHANNEL_MESSAGE =
  "This Google account has no YouTube channel. Create a channel at youtube.com first, then connect again — or connect a Google account that already has a channel.";

/** Message shown when the granted permission does not include
 *  reading the channel (the token was granted before the app asked
 *  for youtube.readonly, or the user declined that scope) — or the
 *  YouTube Analytics scope (granted before v0.2.7). The fix is a
 *  fresh connect — prompt=consent re-asks for all three scopes. */
const INSUFFICIENT_SCOPE_MESSAGE =
  "Google did not allow reading the channel — the permission granted earlier does not cover all three YouTube permissions (upload videos, read channel, view YouTube Analytics). Connect YouTube again and accept all three permissions on the consent screen.";
async function youTubeErrorReason(res: {
  json(): Promise<unknown>;
}): Promise<string | null> {
  try {
    const body = (await res.json()) as {
      error?: { errors?: { reason?: string }[] };
    };
    const reason = body.error?.errors?.[0]?.reason;
    return typeof reason === "string" && reason ? reason : null;
  } catch {
    return null;
  }
}

function requireEnv(env: YouTubeOAuthEnv): {
  supabaseUrl: string;
  serviceKey: string;
  clientId: string;
  clientSecret: string;
} {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const clientId = env.YOUTUBE_CLIENT_ID;
  const clientSecret = env.YOUTUBE_CLIENT_SECRET;
  if (!supabaseUrl || !serviceKey || !clientId || !clientSecret) {
    throw new CallbackError(
      500,
      "YouTube OAuth is not configured on the server (missing Worker secrets)",
    );
  }
  return { supabaseUrl, serviceKey, clientId, clientSecret };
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

/** POST /oauth/youtube/callback — exchange the code, verify the channel,
 *  store the refresh token. Returns {status, body}; the body never
 *  contains a token. */
export async function handleYouTubeOAuthCallback(
  env: YouTubeOAuthEnv,
  input: { code: string; workspaceId: string; authHeader: string | null },
  fetchImpl: FetchFn = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const result = await runCallback(env, input, fetchImpl);
    return { status: 200, body: result };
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
      "youtube oauth callback failed:",
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: "YouTube connect failed — try again" } };
  }
}

async function runCallback(
  env: YouTubeOAuthEnv,
  input: { code: string; workspaceId: string; authHeader: string | null },
  fetchImpl: FetchFn,
): Promise<{ ok: true; channelId: string; channelTitle: string; accountId: string }> {
  const { supabaseUrl, serviceKey, clientId, clientSecret } = requireEnv(env);
  const { code, workspaceId, authHeader } = input;
  if (!code || !workspaceId) {
    throw new CallbackError(400, "code and workspaceId are required");
  }
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new CallbackError(401, "invalid session — sign in again");
  }

  // 1. Verify the Supabase JWT and get the user id.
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

  // 2. The user must be a member of the workspace in `state`.
  const members = await sbRest<{ user_id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (members.length === 0) {
    throw new CallbackError(403, "not a member of this workspace");
  }

  // 3. Exchange the authorization code for tokens (form-encoded, as
  //    Google requires). prompt=consent + access_type=offline in
  //    beginOAuth make Google return a refresh token.
  const form = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: YOUTUBE_CALLBACK_URL,
    grant_type: "authorization_code",
  });
  const tokenRes = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    throw new CallbackError(
      502,
      "Google refused the authorization code (expired or already used) — connect again",
    );
  }
  const tokens = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!tokens.access_token || !tokens.refresh_token) {
    throw new CallbackError(
      400,
      "Google did not return a refresh token — reconnect and accept the consent screen",
    );
  }

  // 4. Verify the channel behind the access token.
  // NOTE: Google answers 401 youtubeSignupRequired — NOT an empty
  // list — when the Google account has no YouTube channel yet
  // (developers.google.com/youtube/v3/docs/errors), so the error
  // body (not just the status) decides the message. The old code
  // discarded the body and showed the generic "could not verify the
  // YouTube channel" for every failure, which hid this exact case.
  //
  // A second distinct case: 403 insufficientPermissions. The
  // channels.list call needs a READ scope (youtube.readonly — see
  // packages/providers/src/youtube.ts; the authorize URL requests
  // youtube.upload + youtube.readonly + yt-analytics.readonly since
  // v0.2.7). A token granted with only youtube.upload fails here even
  // though the channel exists — the user must reconnect so Google
  // grants the new scope.
  const chRes = await fetchImpl(YOUTUBE_CHANNELS_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!chRes.ok) {
    const reason = await youTubeErrorReason(chRes);
    if (reason === "youtubeSignupRequired") {
      throw new CallbackError(400, NO_CHANNEL_MESSAGE, "no_youtube_channel");
    }
    if (chRes.status === 403 && reason === "insufficientPermissions") {
      throw new CallbackError(400, INSUFFICIENT_SCOPE_MESSAGE, "insufficient_youtube_scope");
    }
    throw new CallbackError(
      502,
      `could not verify the YouTube channel (YouTube API returned ${chRes.status}${reason ? `: ${reason}` : ""})`,
      "channel_verify_failed",
    );
  }
  const channels = (await chRes.json()) as {
    items?: { id: string; snippet?: { title?: string } }[];
  };
  const channel = channels.items?.[0];
  if (!channel) {
    throw new CallbackError(400, NO_CHANNEL_MESSAGE, "no_youtube_channel");
  }
  const channelId = channel.id;
  const channelTitle = channel.snippet?.title ?? channelId;

  // 5. Store server-side: social_accounts row + the refresh token in
  //    youtube_oauth_tokens (migration 0006). The accounts row keeps
  //    only the reference `youtube_oauth_tokens:<row id>`.
  //
  //    MATCHED BY CHANNEL *WITHIN THIS WORKSPACE*, not by workspace
  //    and not by channel alone: a workspace can hold several
  //    YouTube accounts, and the old code looked up social_accounts
  //    by (workspace_id, provider=youtube) and PATCHed the first
  //    row — so connecting a second channel OVERWROTE the মজার
  //    ধামাকা connection. The channel id is unique per Google
  //    account, so the token row for THIS channel decides: found in
  //    THIS workspace => the same channel is re-consenting (e.g. to
  //    grant the new Analytics scope), update its rows in place;
  //    not found in this workspace => a new channel (or the same
  //    channel in a DIFFERENT workspace), insert fresh rows and
  //    never touch the other workspace's rows. The channel lookup
  //    alone cannot decide this: youtube_oauth_tokens has no
  //    workspace_id, so the owning social_accounts row's
  //    workspace_id is checked before any reuse.
  const tokenByChannel = await sbRest<{ id: string; social_account_id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `youtube_oauth_tokens?select=id,social_account_id&channel_id=eq.${encodeURIComponent(channelId)}`,
  );
  let reuse: { accountId: string; tokenRowId: string } | null = null;
  if (tokenByChannel.length > 0) {
    const candidate = tokenByChannel[0]!;
    const owner = await sbRest<{ id: string; workspace_id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `social_accounts?select=id,workspace_id&id=eq.${encodeURIComponent(candidate.social_account_id)}`,
    );
    if (owner.length > 0 && owner[0]!.workspace_id === workspaceId) {
      reuse = { accountId: candidate.social_account_id, tokenRowId: candidate.id };
    }
  }
  let accountId: string;
  let tokenRowId: string;
  if (reuse) {
    // Same channel re-connecting in this workspace: update its rows in place.
    accountId = reuse.accountId;
    tokenRowId = reuse.tokenRowId;
    await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${accountId}`, {
      method: "PATCH",
      body: JSON.stringify({
        display_name: channelTitle,
        external_account_id: channelId,
        status: "active",
      }),
    });
    await sbRest(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `youtube_oauth_tokens?id=eq.${tokenRowId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          refresh_token: tokens.refresh_token,
          channel_id: channelId,
          channel_title: channelTitle,
        }),
      },
    );
  } else {
    // New channel for this workspace: fresh rows.
    const created = await sbRest<{ id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      "social_accounts",
      {
        method: "POST",
        body: JSON.stringify({
          workspace_id: workspaceId,
          provider: "youtube",
          display_name: channelTitle,
          external_account_id: channelId,
          status: "active",
        }),
      },
    );
    if (created.length === 0) {
      throw new CallbackError(500, "could not create the YouTube account row");
    }
    accountId = created[0]!.id;
    const createdTokens = await sbRest<{ id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      "youtube_oauth_tokens",
      {
        method: "POST",
        body: JSON.stringify({
          social_account_id: accountId,
          refresh_token: tokens.refresh_token,
          channel_id: channelId,
          channel_title: channelTitle,
        }),
      },
    );
    if (createdTokens.length === 0) {
      throw new CallbackError(500, "could not store the YouTube token");
    }
    tokenRowId = createdTokens[0]!.id;
  }
  await sbRest(supabaseUrl, serviceKey, fetchImpl, `social_accounts?id=eq.${accountId}`, {
    method: "PATCH",
    body: JSON.stringify({ encrypted_token_ref: `youtube_oauth_tokens:${tokenRowId}` }),
  });

  // 6. Best-effort: link the Growth tracked channel row for this
  //    channel (migration 0020). The metrics worker only loads the
  //    owner refresh token (for watch hours) when the tracked row
  //    HAS a social_account_id, so a connect that leaves the row
  //    unlinked would silently get public stats only. This step
  //    must NEVER fail the connect: if the growth tables do not
  //    exist yet (migration 0020 not applied) or the upsert fails
  //    for any reason, log and continue — the token is stored and
  //    the callback still returns 200.
  try {
    await linkTrackedYouTubeChannel(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      workspaceId,
      channelId,
      channelTitle,
      accountId,
    );
  } catch (err) {
    console.error(
      "youtube oauth: could not link tracked YouTube channel (growth stats will use public data only):",
      err instanceof Error ? err.message : err,
    );
  }

  return { ok: true, channelId, channelTitle, accountId };
}

/** Best-effort upsert of the tracked_youtube_channels row for
 *  (workspaceId, channelId): existing row => PATCH social_account_id
 *  + source + title; no row => POST a fresh "connected" row.
 *
 *  CRITICAL — owner_account_email is NEVER written here. The JWT
 *  email is the Social Hub sign-in email, NOT the channel owner's
 *  Google account, and Google does not return the owner's email
 *  with YouTube-only scopes, so there is no reliable value in the
 *  callback. PATCH preserves the existing value (handle,
 *  thumbnail_url and owner_account_email are left untouched) and
 *  insert leaves it NULL — exactly like the UI's addTrackedChannel.
 *  The seeds in migration 0020 are the only correct values.
 *
 *  Generic: no channel id, handle or email is hardcoded — this
 *  works for ANY channel, including re-consent of one that is
 *  already tracked. */
async function linkTrackedYouTubeChannel(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  workspaceId: string,
  channelId: string,
  channelTitle: string,
  accountId: string,
): Promise<void> {
  const rows = await sbRest<{ id: string; owner_account_email: string | null }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `tracked_youtube_channels?select=id,owner_account_email&workspace_id=eq.${encodeURIComponent(workspaceId)}&channel_id=eq.${encodeURIComponent(channelId)}`,
  );
  if (rows.length > 0) {
    const existing = rows[0]!;
    await sbRest(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `tracked_youtube_channels?id=eq.${existing.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          social_account_id: accountId,
          source: "connected",
          title: channelTitle,
        }),
      },
    );
  } else {
    await sbRest(supabaseUrl, serviceKey, fetchImpl, "tracked_youtube_channels", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: workspaceId,
        channel_id: channelId,
        title: channelTitle,
        social_account_id: accountId,
        source: "connected",
      }),
    });
  }
}

/** Load every connected YouTube refresh token (service role only).
 *  Returns a map keyed by social_accounts row id. */
export async function loadYouTubeTokens(
  env: YouTubeOAuthEnv,
  fetchImpl: FetchFn = fetch,
): Promise<Map<string, YouTubeStoredToken>> {
  const out = new Map<string, YouTubeStoredToken>();
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return out;
  const accounts = await sbRest<{ id: string }[]>(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    "social_accounts?select=id&provider=eq.youtube&status=eq.active",
  );
  if (accounts.length === 0) return out;
  const ids = accounts.map((a) => a.id).join(",");
  const rows = await sbRest<
    {
      social_account_id: string;
      refresh_token: string;
      channel_id: string;
      channel_title: string | null;
    }[]
  >(
    supabaseUrl,
    serviceKey,
    fetchImpl,
    `youtube_oauth_tokens?select=social_account_id,refresh_token,channel_id,channel_title&social_account_id=in.(${ids})`,
  );
  for (const row of rows) {
    if (!row.refresh_token) continue;
    out.set(row.social_account_id, {
      accountId: row.social_account_id,
      channelId: row.channel_id,
      channelTitle: row.channel_title ?? "",
      refreshToken: row.refresh_token,
    });
  }
  return out;
}

/** Build a live, connected YouTubeProvider from a stored refresh token.
 *  Returns null when the token cannot be refreshed or the channel
 *  cannot be verified — the target then stays pending (never failed
 *  for our own token problem). */
export async function connectYouTubeProvider(
  env: YouTubeOAuthEnv,
  token: YouTubeStoredToken,
): Promise<YouTubeProvider | null> {
  if (!env.YOUTUBE_CLIENT_ID || !env.YOUTUBE_CLIENT_SECRET) return null;
  const provider = new YouTubeProvider({
    credentials: {
      refreshToken: token.refreshToken,
      clientId: env.YOUTUBE_CLIENT_ID,
      clientSecret: env.YOUTUBE_CLIENT_SECRET,
      accountId: token.channelId,
    },
    // No access token yet — force live mode (the default would be demo).
    demoMode: false,
  });
  const refreshed = await provider.refreshToken();
  if (!refreshed.ok) {
    console.error(
      `youtube: refresh failed for channel ${token.channelId} — reconnect needed`,
    );
    return null;
  }
  const connected = await provider.connect();
  if (!connected.ok) {
    console.error(
      `youtube: connect failed for channel ${token.channelId} — ${connected.error?.message ?? "unknown"}`,
    );
    return null;
  }
  return provider;
}
