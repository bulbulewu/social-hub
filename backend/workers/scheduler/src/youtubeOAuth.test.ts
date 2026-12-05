// YouTube OAuth callback tests (scheduler Worker).
// All network calls are mocked — no Google or Supabase is touched.
// The refresh token must never appear in a response body.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  connectYouTubeProvider,
  handleYouTubeOAuthCallback,
  loadYouTubeTokens,
  type YouTubeOAuthEnv,
} from "./youtubeOAuth";

const SUPABASE_URL = "https://test.supabase.co";
const ENV: YouTubeOAuthEnv = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  YOUTUBE_CLIENT_ID: "google-client-id",
  YOUTUBE_CLIENT_SECRET: "google-client-secret",
};

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  };
}

interface StubOptions {
  /** JWT the stub accepts; anything else gets 401 from /auth/v1/user. */
  goodJwt?: string;
  /** Workspace membership rows returned (user ids). */
  members?: string[];
  /** What the Google token endpoint returns for the code exchange. */
  tokenExchange?: Record<string, unknown> | null;
  tokenExchangeStatus?: number;
  /** Channel lookup result. */
  channels?: { items: { id: string; snippet?: { title?: string } }[] } | null;
  /** Non-200 status for the channels.list call (e.g. 401 youtubeSignupRequired). */
  channelsStatus?: number;
  /** Error body returned with channelsStatus. */
  channelsError?: unknown;
  /** Existing social_accounts rows for provider=youtube. */
  accounts?: { id: string }[];
  /** Existing youtube_oauth_tokens rows. */
  tokenRows?: { id: string }[];
  /** Existing youtube_oauth_tokens rows keyed by channel_id — what
   *  the callback's channel lookup returns. */
  tokenRowsByChannel?: Record<string, { id: string; social_account_id: string }[]>;
  /** Owning workspace per social_accounts row id — what the
   *  callback's channel-reuse ownership check returns. A token row
   *  is only reused when its account lives in the callback's
   *  workspace; unknown ids return no row. */
  accountWorkspaceById?: Record<string, string>;
  /** Existing tracked_youtube_channels rows for the callback's
   *  (workspace_id, channel_id) lookup. */
  trackedChannels?: { id: string; owner_account_email: string | null }[];
  /** Non-200 status for the tracked_youtube_channels GET (e.g. 404
   *  when migration 0020 has not been applied yet). */
  trackedChannelsStatus?: number;
}

function stubFetch(options: StubOptions = {}) {
  const requests: RecordedRequest[] = [];
  const goodJwt = options.goodJwt ?? "good-jwt";
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === "string" ? init.body : undefined;
    requests.push({ url: input, method, headers, body });

    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      const auth = headers.Authorization ?? "";
      return auth === `Bearer ${goodJwt}`
        ? jsonResponse(200, { id: "user_1" })
        : jsonResponse(401, { error: "bad jwt" });
    }
    if (input.includes("/rest/v1/workspace_members")) {
      const members = options.members ?? ["user_1"];
      return jsonResponse(200, members.map((user_id) => ({ user_id })));
    }
    if (input.includes("oauth2.googleapis.com/token")) {
      if (options.tokenExchangeStatus) {
        return jsonResponse(options.tokenExchangeStatus, options.tokenExchange ?? {});
      }
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "authorization_code") {
        return jsonResponse(200, {
          access_token: "yt-access",
          refresh_token: "yt-refresh-1",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      // refresh_token grant (connectYouTubeProvider path)
      return jsonResponse(200, { access_token: "yt-access-2", expires_in: 3600 });
    }
    if (input.includes("/youtube/v3/channels")) {
      if (options.channelsStatus) {
        return jsonResponse(
          options.channelsStatus,
          options.channelsError ?? {
            error: { code: options.channelsStatus, errors: [] },
          },
        );
      }
      return jsonResponse(200, options.channels ?? { items: [{ id: "ch_1", snippet: { title: "Test Channel" } }] });
    }
    if (input.includes("/rest/v1/social_accounts?")) {
      // The callback's channel-reuse ownership check looks one
      // account row up by id; other queries get the plain list.
      const idMatch = input.match(/id=eq\.([^&]+)/);
      if (idMatch) {
        const id = decodeURIComponent(idMatch[1]!);
        const ws = options.accountWorkspaceById?.[id];
        return jsonResponse(200, ws ? [{ id, workspace_id: ws }] : []);
      }
      return jsonResponse(200, options.accounts ?? []);
    }
    if (input.includes("/rest/v1/social_accounts")) {
      return jsonResponse(200, [{ id: "acc_1" }]);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens?")) {
      // The callback looks the token row up BY CHANNEL
      // (channel_id=eq.<id>); other queries (loadYouTubeTokens) get
      // the plain tokenRows list.
      const channelMatch = input.match(/channel_id=eq\.([^&]+)/);
      if (channelMatch) {
        const channelId = decodeURIComponent(channelMatch[1]!);
        return jsonResponse(200, options.tokenRowsByChannel?.[channelId] ?? []);
      }
      return jsonResponse(200, options.tokenRows ?? []);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens")) {
      return jsonResponse(200, [{ id: "tok_1" }]);
    }
    if (input.includes("/rest/v1/tracked_youtube_channels?")) {
      if (options.trackedChannelsStatus) {
        return jsonResponse(options.trackedChannelsStatus, { error: "not found" });
      }
      return jsonResponse(200, options.trackedChannels ?? []);
    }
    if (input.includes("/rest/v1/tracked_youtube_channels")) {
      return jsonResponse(200, [{ id: "tracked_1" }]);
    }
    return jsonResponse(404, { error: "not mocked" });
  };
  return { fetchImpl, requests };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("handleYouTubeOAuthCallback", () => {
  it("exchanges the code, verifies the channel and stores the token — never returning it", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      channelId: "ch_1",
      channelTitle: "Test Channel",
      accountId: "acc_1",
    });
    expect(JSON.stringify(res.body)).not.toContain("yt-refresh-1");

    // The code exchange is form-encoded with the registered redirect URI.
    const exchange = requests.find((r) => r.url.includes("oauth2.googleapis.com/token"));
    expect(exchange?.method).toBe("POST");
    expect(exchange?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("good-code");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/youtube/callback",
    );
    expect(form.get("client_secret")).toBe("google-client-secret");

    // Token stored server-side, account row keeps only the reference.
    const tokenPost = requests.find(
      (r) => r.url.includes("/rest/v1/youtube_oauth_tokens") && r.method === "POST",
    );
    expect(tokenPost).toBeDefined();
    const stored = JSON.parse(tokenPost?.body ?? "{}") as Record<string, unknown>;
    expect(stored.refresh_token).toBe("yt-refresh-1");
    expect(stored.channel_id).toBe("ch_1");
    expect(stored.social_account_id).toBe("acc_1");
    const refPatch = requests.find(
      (r) =>
        r.url.includes("/rest/v1/social_accounts") &&
        r.method === "PATCH" &&
        (r.body ?? "").includes("youtube_oauth_tokens:"),
    );
    expect(refPatch).toBeDefined();
  });

  it("links a NEW channel to Growth: POSTs a tracked row as 'connected'", async () => {
    // FIX 1 (2026-12-05): connecting VoiceofDeenDastaan via OAuth
    // created the token row but left tracked_youtube_channels with
    // social_account_id NULL, so the metrics worker could not load
    // the owner refresh token (no watch hours). The callback now
    // upserts the tracked row itself.
    const { fetchImpl, requests } = stubFetch();
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    const trackedPost = requests.find(
      (r) => r.url.includes("/rest/v1/tracked_youtube_channels") && r.method === "POST",
    );
    expect(trackedPost).toBeDefined();
    const row = JSON.parse(trackedPost?.body ?? "{}") as Record<string, unknown>;
    expect(row.workspace_id).toBe("ws_1");
    expect(row.channel_id).toBe("ch_1");
    expect(row.title).toBe("Test Channel");
    expect(row.social_account_id).toBe("acc_1");
    expect(row.source).toBe("connected");
    // owner_account_email is NEVER set from the callback — the JWT
    // email is the Social Hub sign-in email, not the channel
    // owner's Google account (and Google returns no owner email
    // with YouTube-only scopes). Insert leaves it NULL.
    expect("owner_account_email" in row).toBe(false);
  });

  it("re-consent PATCHes the tracked row and preserves owner_account_email", async () => {
    // Same channel (ch_1) re-consenting while already tracked: the
    // existing row is linked in place; its owner_account_email
    // (seeded by migration 0020) must survive untouched.
    const { fetchImpl, requests } = stubFetch({
      tokenRowsByChannel: { ch_1: [{ id: "tok_9", social_account_id: "acc_9" }] },
      accountWorkspaceById: { acc_9: "ws_1" },
      trackedChannels: [{ id: "tracked_9", owner_account_email: "owner@example.com" }],
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.accountId).toBe("acc_9");
    expect(
      requests.some(
        (r) => r.url.includes("/rest/v1/tracked_youtube_channels") && r.method === "POST",
      ),
    ).toBe(false);
    const trackedPatch = requests.find(
      (r) =>
        r.url.includes("/rest/v1/tracked_youtube_channels?id=eq.tracked_9") &&
        r.method === "PATCH",
    );
    expect(trackedPatch).toBeDefined();
    const patch = JSON.parse(trackedPatch?.body ?? "{}") as Record<string, unknown>;
    expect(patch.social_account_id).toBe("acc_9");
    expect(patch.source).toBe("connected");
    expect(patch.title).toBe("Test Channel");
    expect("owner_account_email" in patch).toBe(false);
  });

  it("still returns 200 with the token stored when the growth tables do not exist (404)", async () => {
    // Best-effort: migration 0020 not applied yet => the tracked
    // lookup 404s. The link step must log and continue, never fail
    // the YouTube connect.
    const { fetchImpl, requests } = stubFetch({ trackedChannelsStatus: 404 });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      channelId: "ch_1",
      channelTitle: "Test Channel",
      accountId: "acc_1",
    });
    // The token was still stored despite the failed link step.
    const tokenPost = requests.find(
      (r) => r.url.includes("/rest/v1/youtube_oauth_tokens") && r.method === "POST",
    );
    expect(tokenPost).toBeDefined();
    expect(JSON.parse(tokenPost?.body ?? "{}").refresh_token).toBe("yt-refresh-1");
  });

  it("updates the existing account and token rows instead of duplicating", async () => {
    // Same channel (ch_1) re-consenting: the token row found BY
    // CHANNEL decides — its account row is updated in place.
    const { fetchImpl, requests } = stubFetch({
      tokenRowsByChannel: { ch_1: [{ id: "tok_9", social_account_id: "acc_9" }] },
      accountWorkspaceById: { acc_9: "ws_1" },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.accountId).toBe("acc_9");
    expect(
      requests.some((r) => r.url.includes("/rest/v1/social_accounts") && r.method === "POST"),
    ).toBe(false);
    expect(
      requests.some(
        (r) => r.url.includes("/rest/v1/youtube_oauth_tokens") && r.method === "POST",
      ),
    ).toBe(false);
    expect(
      requests.some(
        (r) =>
          r.url.includes("/rest/v1/youtube_oauth_tokens?id=eq.tok_9") &&
          r.method === "PATCH",
      ),
    ).toBe(true);
    // The token row is refreshed with the new refresh token.
    const tokenPatch = requests.find(
      (r) =>
        r.url.includes("/rest/v1/youtube_oauth_tokens?id=eq.tok_9") && r.method === "PATCH",
    );
    expect(JSON.parse(tokenPatch?.body ?? "{}").refresh_token).toBe("yt-refresh-1");
    // The account row is re-activated under the same id.
    expect(
      requests.some(
        (r) =>
          r.url.includes("/rest/v1/social_accounts?id=eq.acc_9") && r.method === "PATCH",
      ),
    ).toBe(true);
  });

  it("creates a NEW account row for a second channel — never overwrites the first", async () => {
    // Regression (v0.2.7): the old code looked social_accounts up by
    // (workspace_id, provider=youtube) and PATCHed the first row, so
    // connecting a second YouTube channel OVERWROTE the first
    // channel's connection. The callback now matches BY CHANNEL: the
    // existing ch_1 token row must not be touched at all.
    const { fetchImpl, requests } = stubFetch({
      tokenRowsByChannel: { ch_1: [{ id: "tok_old", social_account_id: "acc_old" }] },
      channels: { items: [{ id: "ch_2", snippet: { title: "Second Channel" } }] },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.channelId).toBe("ch_2");
    expect(res.body.channelTitle).toBe("Second Channel");
    // A fresh social_accounts row is created for the new channel…
    const accountPost = requests.find(
      (r) => r.url.includes("/rest/v1/social_accounts") && r.method === "POST",
    );
    expect(accountPost).toBeDefined();
    const created = JSON.parse(accountPost?.body ?? "{}") as Record<string, unknown>;
    expect(created.workspace_id).toBe("ws_1");
    expect(created.provider).toBe("youtube");
    expect(created.display_name).toBe("Second Channel");
    expect(res.body.accountId).toBe("acc_1");
    // …and the first channel's rows are never PATCHed.
    expect(
      requests.some((r) => r.url.includes("id=eq.acc_old")),
    ).toBe(false);
    expect(
      requests.some((r) => r.url.includes("id=eq.tok_old")),
    ).toBe(false);
    // The new token row belongs to the new account + new channel.
    const tokenPost = requests.find(
      (r) => r.url.includes("/rest/v1/youtube_oauth_tokens") && r.method === "POST",
    );
    expect(tokenPost).toBeDefined();
    const stored = JSON.parse(tokenPost?.body ?? "{}") as Record<string, unknown>;
    expect(stored.social_account_id).toBe("acc_1");
    expect(stored.channel_id).toBe("ch_2");
    expect(stored.refresh_token).toBe("yt-refresh-1");
  });

  it("creates a NEW account row when the same channel is connected in ANOTHER workspace", async () => {
    // Isolation (Phase A, Workstream 3): the token lookup is by
    // channel_id, and youtube_oauth_tokens has no workspace_id — so
    // a channel already connected in ws_2 must NOT be reused when
    // it is connected in ws_1. Reusing it would PATCH ws_2's
    // account/token rows from ws_1's connect flow.
    const { fetchImpl, requests } = stubFetch({
      tokenRowsByChannel: { ch_1: [{ id: "tok_old", social_account_id: "acc_old" }] },
      accountWorkspaceById: { acc_old: "ws_2" },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.channelId).toBe("ch_1");
    // A fresh account row is created in ws_1…
    const accountPost = requests.find(
      (r) => r.url.includes("/rest/v1/social_accounts") && r.method === "POST",
    );
    expect(accountPost).toBeDefined();
    const created = JSON.parse(accountPost?.body ?? "{}") as Record<string, unknown>;
    expect(created.workspace_id).toBe("ws_1");
    expect(res.body.accountId).toBe("acc_1");
    // …and ws_2's rows are never PATCHed (the ownership check
    // itself is a GET on acc_old — that read is expected).
    expect(
      requests.some((r) => r.url.includes("id=eq.acc_old") && r.method === "PATCH"),
    ).toBe(false);
    expect(
      requests.some((r) => r.url.includes("id=eq.tok_old") && r.method === "PATCH"),
    ).toBe(false);
    // The tracked-channel link is for ws_1's new account.
    const trackedPost = requests.find(
      (r) => r.url.includes("/rest/v1/tracked_youtube_channels") && r.method === "POST",
    );
    expect(trackedPost).toBeDefined();
    expect(JSON.parse(trackedPost?.body ?? "{}").workspace_id).toBe("ws_1");
  });

  it("rejects a missing or invalid session (401)", async () => {
    const { fetchImpl, requests } = stubFetch();
    for (const authHeader of [null, "Bearer bad-jwt"]) {
      const res = await handleYouTubeOAuthCallback(
        ENV,
        { code: "good-code", workspaceId: "ws_1", authHeader },
        fetchImpl,
      );
      expect(res.status).toBe(401);
    }
    expect(requests.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(false);
  });

  it("rejects a user who is not a member of the workspace (403)", async () => {
    const { fetchImpl, requests } = stubFetch({ members: [] });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(403);
    expect(requests.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(false);
  });

  it("fails when Google refuses the code — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      tokenExchangeStatus: 400,
      tokenExchange: { error: "invalid_grant" },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "bad-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(502);
    expect(requests.some((r) => r.url.includes("/rest/v1/youtube_oauth_tokens"))).toBe(false);
  });

  it("fails when Google returns no refresh token", async () => {
    const { fetchImpl } = stubFetch({});
    // Override the exchange to drop the refresh token.
    const noRefreshFetch = async (input: string, init: RequestInit = {}) => {
      if (input.includes("oauth2.googleapis.com/token")) {
        return jsonResponse(200, { access_token: "yt-access", expires_in: 3600 });
      }
      return fetchImpl(input, init);
    };
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      noRefreshFetch,
    );
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("refresh token");
  });

  it("fails when the Google account has no YouTube channel", async () => {
    const { fetchImpl } = stubFetch({ channels: { items: [] } });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("no_youtube_channel");
    expect(String(res.body.error)).toContain("no YouTube channel");
  });

  it("maps Google's 401 youtubeSignupRequired to the clear no-channel error (2026-12-01)", async () => {
    // Live failure: the account had NO YouTube channel, so
    // channels.list(mine=true) answers 401 youtubeSignupRequired —
    // NOT 200 with empty items. The old code discarded the error
    // body and showed the generic "could not verify the YouTube
    // channel", hiding the real cause. Regression test for that.
    const { fetchImpl, requests } = stubFetch({
      channelsStatus: 401,
      channelsError: {
        error: {
          code: 401,
          message: "The user has an unlinked Google Account.",
          errors: [
            {
              domain: "youtube.common",
              reason: "youtubeSignupRequired",
              message: "The user has an unlinked Google Account.",
            },
          ],
        },
      },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("no_youtube_channel");
    expect(String(res.body.error)).toContain("no YouTube channel");
    expect(String(res.body.error)).toContain("youtube.com");
    // Nothing is stored for a failed verification.
    expect(requests.some((r) => r.url.includes("/rest/v1/youtube_oauth_tokens"))).toBe(false);
  });

  it("maps 403 insufficientPermissions to the reconnect error (2026-12-01)", async () => {
    // Live failure: the channel EXISTED, but the token carried only
    // the youtube.upload scope, so channels.list(mine=true) answered
    // 403 insufficientPermissions. That is a scope problem, not a
    // missing channel — the user must reconnect so Google grants
    // youtube.readonly too. Regression test for the v0.2.0 fix.
    const { fetchImpl, requests } = stubFetch({
      channelsStatus: 403,
      channelsError: {
        error: {
          code: 403,
          errors: [{ reason: "insufficientPermissions" }],
        },
      },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("insufficient_youtube_scope");
    expect(String(res.body.error)).toContain("Connect YouTube again");
    // Nothing is stored for a failed verification.
    expect(requests.some((r) => r.url.includes("/rest/v1/youtube_oauth_tokens"))).toBe(false);
  });

  it("keeps the YouTube error reason when channel verification fails for another reason", async () => {
    const { fetchImpl } = stubFetch({
      channelsStatus: 403,
      channelsError: {
        error: {
          code: 403,
          errors: [{ reason: "quotaExceeded" }],
        },
      },
    });
    const res = await handleYouTubeOAuthCallback(
      ENV,
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("channel_verify_failed");
    expect(String(res.body.error)).toContain("403");
    expect(String(res.body.error)).toContain("quotaExceeded");
  });

  it("fails closed when the Worker secrets are missing (500)", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handleYouTubeOAuthCallback(
      {},
      { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(500);
    expect(requests.length).toBe(0);
  });
});

describe("loadYouTubeTokens", () => {
  it("maps social account ids to their stored refresh tokens", async () => {
    const { fetchImpl } = stubFetch({ accounts: [{ id: "acc_1" }, { id: "acc_2" }] });
    const withRows = async (input: string, init: RequestInit = {}) => {
      if (input.includes("/rest/v1/youtube_oauth_tokens?")) {
        return jsonResponse(200, [
          {
            social_account_id: "acc_1",
            refresh_token: "yt-refresh-1",
            channel_id: "ch_1",
            channel_title: "Test Channel",
          },
        ]);
      }
      return fetchImpl(input, init);
    };
    const map = await loadYouTubeTokens(ENV, withRows);
    expect(map.size).toBe(1);
    expect(map.get("acc_1")?.refreshToken).toBe("yt-refresh-1");
    expect(map.get("acc_1")?.channelId).toBe("ch_1");
    expect(map.has("acc_2")).toBe(false);
  });

  it("returns an empty map when nothing is connected", async () => {
    const { fetchImpl } = stubFetch({ accounts: [] });
    const map = await loadYouTubeTokens(ENV, fetchImpl);
    expect(map.size).toBe(0);
  });
});

describe("connectYouTubeProvider", () => {
  it("refreshes and connects a stored token (live mode, not demo)", async () => {
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectYouTubeProvider(ENV, {
      accountId: "acc_1",
      channelId: "ch_1",
      channelTitle: "Test Channel",
      refreshToken: "yt-refresh-1",
    });
    expect(provider).not.toBeNull();
    expect(provider?.demoMode).toBe(false);
    expect(provider?.id).toBe("youtube");
  });

  it("returns null when the refresh fails (revoked token)", async () => {
    const { fetchImpl } = stubFetch({ tokenExchangeStatus: 400, tokenExchange: { error: "invalid_grant" } });
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectYouTubeProvider(ENV, {
      accountId: "acc_1",
      channelId: "ch_1",
      channelTitle: "Test Channel",
      refreshToken: "yt-refresh-bad",
    });
    expect(provider).toBeNull();
  });

  it("returns null when the client secrets are missing", async () => {
    const provider = await connectYouTubeProvider(
      {},
      { accountId: "acc_1", channelId: "ch_1", channelTitle: "T", refreshToken: "x" },
    );
    expect(provider).toBeNull();
  });
});
