// Platform OAuth callback + verify tests (scheduler Worker).
// All network calls are mocked — no platform or Supabase is touched.
// A credential value must never appear in a response body.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  CONNECT_PLATFORMS,
  connectPlatformProvider,
  handlePlatformOAuthCallback,
  handlePlatformVerify,
  loadPlatformTokens,
  type ConnectPlatformId,
  type PlatformOAuthEnv,
  type PlatformStoredToken,
} from "./platformOAuth";

const SUPABASE_URL = "https://test.supabase.co";
const ENV: PlatformOAuthEnv = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  YOUTUBE_CLIENT_ID: "yt-client",
  YOUTUBE_CLIENT_SECRET: "yt-secret",
  TUMBLR_CLIENT_ID: "tmb-id",
  TUMBLR_CLIENT_SECRET: "tmb-secret",
  PINTEREST_CLIENT_ID: "pin-id",
  PINTEREST_CLIENT_SECRET: "pin-secret",
  VK_CLIENT_ID: "vk-id",
  VK_CLIENT_SECRET: "vk-secret",
  VIMEO_CLIENT_ID: "vim-id",
  VIMEO_CLIENT_SECRET: "vim-secret",
  GOOGLE_BUSINESS_CLIENT_ID: "gbp-id",
  GOOGLE_BUSINESS_CLIENT_SECRET: "gbp-secret",
  THREADS_CLIENT_ID: "th-id",
  THREADS_APP_SECRET: "th-secret",
  X_CLIENT_ID: "x-id",
  X_CLIENT_SECRET: "x-secret",
  TIKTOK_CLIENT_KEY: "tt-id",
  TIKTOK_CLIENT_SECRET: "tt-secret",
  LINKEDIN_CLIENT_ID: "li-id",
  LINKEDIN_CLIENT_SECRET: "li-secret",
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
    arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
  };
}

interface StubOptions {
  /** JWT the stub accepts; anything else gets 401 from /auth/v1/user. */
  goodJwt?: string;
  /** Workspace membership rows returned (user ids). */
  members?: string[];
  /** Existing social_accounts rows. */
  accounts?: { id: string }[];
  /** Existing platform_oauth_tokens rows (callback update path). */
  tokenRows?: { id: string }[];
  /** Full platform_oauth_tokens rows (loader path). */
  tokenRowsData?: unknown[];
  /** Fail the first URL containing this substring with this status/body. */
  fail?: { match: string; status: number; body?: unknown };
  /** Token endpoints answer without a refresh_token. */
  dropRefresh?: boolean;
  /** Tumblr user/info answers with no blogs. */
  noBlog?: boolean;
  /** GBP accounts list answers empty. */
  noLocation?: boolean;
}

function stubFetch(options: StubOptions = {}) {
  const requests: RecordedRequest[] = [];
  const goodJwt = options.goodJwt ?? "good-jwt";
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === "string" ? init.body : undefined;
    requests.push({ url: input, method, headers, body });

    if (options.fail && input.includes(options.fail.match)) {
      return jsonResponse(
        options.fail.status,
        options.fail.body ?? { error: "mocked failure" },
      );
    }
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
    if (input.includes("/rest/v1/workspaces?")) {
      return jsonResponse(200, [{ name: "Test Workspace" }]);
    }
    if (input.includes("/rest/v1/social_accounts")) {
      if (method === "GET") return jsonResponse(200, options.accounts ?? []);
      return jsonResponse(200, [{ id: "acc_1" }]);
    }
    if (input.includes("/rest/v1/platform_oauth_tokens")) {
      if (method === "GET") {
        return jsonResponse(200, options.tokenRowsData ?? options.tokenRows ?? []);
      }
      return jsonResponse(200, [{ id: "tok_1" }]);
    }
    // --- Tumblr ---
    if (input.includes("api.tumblr.com/v2/oauth2/token")) {
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "refresh_token") {
        return jsonResponse(200, {
          access_token: "tmb-access-2",
          refresh_token: "tmb-refresh-2",
          expires_in: 2520,
        });
      }
      return jsonResponse(200, {
        access_token: "tmb-access",
        ...(options.dropRefresh ? {} : { refresh_token: "tmb-refresh" }),
        expires_in: 2520,
      });
    }
    if (input.includes("api.tumblr.com/v2/user/info")) {
      return jsonResponse(
        200,
        options.noBlog
          ? { response: { user: { name: "alice", blogs: [] } } }
          : { response: { user: { name: "alice", blogs: [{ name: "aliceblog", title: "Alice Blog" }] } } },
      );
    }
    // --- Pinterest ---
    if (input.includes("api.pinterest.com/v5/oauth/token")) {
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "refresh_token") {
        return jsonResponse(200, {
          access_token: "pin-access-2",
          refresh_token: "pin-refresh-2",
          expires_in: 2592000,
        });
      }
      return jsonResponse(200, {
        access_token: "pin-access",
        ...(options.dropRefresh ? {} : { refresh_token: "pin-refresh" }),
        expires_in: 2592000,
      });
    }
    if (input.includes("api.pinterest.com/v5/user_account")) {
      return jsonResponse(200, { username: "alice" });
    }
    if (input.includes("api.pinterest.com/v5/boards")) {
      return jsonResponse(200, { items: [{ id: "board_1", name: "Board" }] });
    }
    // --- VK ---
    if (input.includes("oauth.vk.com/access_token")) {
      return jsonResponse(200, { access_token: "vk-access", expires_in: 0, user_id: 123 });
    }
    if (input.includes("api.vk.com/method/users.get")) {
      return jsonResponse(200, {
        response: [{ id: 123, first_name: "Ivan", last_name: "Petrov" }],
      });
    }
    // --- Vimeo ---
    if (input.includes("api.vimeo.com/oauth/access_token")) {
      return jsonResponse(200, { access_token: "vim-access", scope: "public private upload" });
    }
    if (input.includes("api.vimeo.com/me")) {
      return jsonResponse(200, { uri: "/users/456", name: "Alice Vimeo" });
    }
    // --- Google Business ---
    if (input.includes("oauth2.googleapis.com/token")) {
      const form = new URLSearchParams(body ?? "");
      // Blogger and Google Business share this token endpoint — the
      // shared YouTube client id (yt-client) means Blogger, the GBP
      // client id means Google Business.
      if (form.get("grant_type") === "refresh_token") {
        if (form.get("client_id") === "yt-client") {
          return jsonResponse(200, { access_token: "blog-access-2", expires_in: 3600 });
        }
        return jsonResponse(200, { access_token: "gbp-access-2", expires_in: 3600 });
      }
      if ((form.get("redirect_uri") ?? "").includes("/auth/blogger/callback")) {
        return jsonResponse(200, {
          access_token: "blog-access",
          ...(options.dropRefresh ? {} : { refresh_token: "blog-refresh" }),
          expires_in: 3600,
        });
      }
      return jsonResponse(200, {
        access_token: "gbp-access",
        ...(options.dropRefresh ? {} : { refresh_token: "gbp-refresh" }),
        expires_in: 3600,
      });
    }
    // --- Blogger ---
    if (input.includes("www.googleapis.com/blogger/v3/users/self/blogs")) {
      return jsonResponse(
        200,
        options.noBlog
          ? { items: [] }
          : {
              items: [
                {
                  id: "1449555590143897670",
                  name: "মজার ধামাকা",
                  url: "https://mojar-dhamaka.blogspot.com/",
                },
              ],
            },
      );
    }
    if (input.includes("mybusinessaccountmanagement.googleapis.com/v1/accounts")) {
      return jsonResponse(
        200,
        options.noLocation ? { accounts: [] } : { accounts: [{ name: "accounts/111" }] },
      );
    }
    if (input.includes("mybusinessbusinessinformation.googleapis.com/v1/accounts/111/locations/222")) {
      return jsonResponse(200, { name: "accounts/111/locations/222", title: "Alice Shop" });
    }
    if (input.includes("mybusinessbusinessinformation.googleapis.com/v1/accounts/111/locations")) {
      return jsonResponse(200, { locations: [{ name: "accounts/111/locations/222" }] });
    }
    // --- LinkedIn ---
    if (input.includes("linkedin.com/oauth/v2/accessToken")) {
      // LinkedIn issues refresh tokens only to approved partners —
      // the stub never returns one, and connect must still succeed.
      return jsonResponse(200, { access_token: "li-access", expires_in: 5184000 });
    }
    if (input.includes("api.linkedin.com/v2/userinfo")) {
      return jsonResponse(200, { sub: "abc123", name: "Alice LinkedIn" });
    }
    // --- Threads ---
    if (input.includes("graph.threads.com/access_token?grant_type=th_exchange_token")) {
      return jsonResponse(200, { access_token: "th-long", expires_in: 5184000 });
    }
    if (input.includes("graph.threads.com/oauth/access_token")) {
      return jsonResponse(200, { access_token: "th-short", expires_in: 3600 });
    }
    if (input.includes("graph.threads.net/v1.0/me")) {
      return jsonResponse(200, { id: "th_1", username: "alice" });
    }
    if (input.includes("graph.threads.com/refresh_access_token")) {
      return jsonResponse(200, { access_token: "th-long-2", expires_in: 5184000 });
    }
    // --- X ---
    if (input.includes("api.x.com/2/oauth2/token")) {
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "refresh_token") {
        return jsonResponse(200, {
          access_token: "x-access-2",
          refresh_token: "x-refresh-2",
          expires_in: 7200,
        });
      }
      return jsonResponse(200, {
        access_token: "x-access",
        ...(options.dropRefresh ? {} : { refresh_token: "x-refresh" }),
        expires_in: 7200,
      });
    }
    if (input.includes("api.x.com/2/users/me")) {
      return jsonResponse(200, {
        data: { id: "123", username: "alice", name: "Alice" },
      });
    }
    // --- TikTok ---
    if (input.includes("open.tiktokapis.com/v2/oauth/token/")) {
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "refresh_token") {
        return jsonResponse(200, {
          access_token: "tt-access-2",
          refresh_token: "tt-refresh-2",
          expires_in: 86400,
        });
      }
      return jsonResponse(200, {
        access_token: "tt-access",
        ...(options.dropRefresh ? {} : { refresh_token: "tt-refresh" }),
        expires_in: 86400,
      });
    }
    if (input.includes("open.tiktokapis.com/v2/user/info/")) {
      // TikTok's v2 user-info endpoint is GET-only with fields as a
      // query param — like the real API, POST returns 404 here so a
      // method regression fails the suite instead of passing silently.
      if (method !== "GET") {
        return jsonResponse(404, { error: { code: 404, message: "not found" } });
      }
      return jsonResponse(200, {
        data: { user: { open_id: "tt_1", display_name: "Alice" } },
      });
    }
    // --- Telegram ---
    if (input.includes("api.telegram.org/bot") && input.includes("/getMe")) {
      return jsonResponse(200, {
        ok: true,
        result: { id: 777, username: "alicebot", first_name: "Alice" },
      });
    }
    if (input.includes("api.telegram.org/bot") && input.includes("/sendMessage")) {
      return jsonResponse(200, { ok: true, result: { message_id: 1 } });
    }
    // --- Bluesky ---
    if (input.includes("com.atproto.server.createSession")) {
      return jsonResponse(200, {
        accessJwt: "bsky-jwt",
        refreshJwt: "bsky-refresh",
        did: "did:plc:alice",
        handle: "alice.bsky.social",
      });
    }
    if (input.includes("com.atproto.server.refreshSession")) {
      return jsonResponse(200, {
        accessJwt: "bsky-jwt-2",
        refreshJwt: "bsky-refresh-2",
        did: "did:plc:alice",
      });
    }
    if (input.includes("app.bsky.actor.getProfile")) {
      return jsonResponse(200, {
        did: "did:plc:alice",
        handle: "alice.bsky.social",
        displayName: "Alice",
      });
    }
    // --- Mastodon ---
    if (input.includes("/api/v1/accounts/verify_credentials")) {
      return jsonResponse(200, {
        id: "999",
        username: "alice",
        acct: "alice@mastodon.social",
        display_name: "Alice",
      });
    }
    // --- WooCommerce ---
    if (input.includes("/wp-json/wc/v3/system_status")) {
      return jsonResponse(200, { environment: { version: "9.0.0" } });
    }
    if (input.includes("/wp-json/wc/v3/products?per_page=1")) {
      return jsonResponse(200, [{ id: 1, name: "Sample" }]);
    }
    return jsonResponse(404, { error: "not mocked" });
  };
  return { fetchImpl, requests };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const CALLBACK_INPUT = { code: "good-code", workspaceId: "ws_1", authHeader: "Bearer good-jwt" };

function tokenPost(requests: RecordedRequest[]) {
  return requests.find(
    (r) => r.url.includes("/rest/v1/platform_oauth_tokens") && r.method === "POST",
  );
}

describe("handlePlatformOAuthCallback", () => {
  it("tumblr: exchanges the code, verifies the blog and stores the tokens — never returning them", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      accountName: "Alice Blog",
      displayName: "Alice Blog",
      accountId: "acc_1",
    });
    expect(JSON.stringify(res.body)).not.toContain("tmb-refresh");
    const exchange = requests.find((r) => r.url.includes("api.tumblr.com/v2/oauth2/token"));
    expect(exchange?.method).toBe("POST");
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("good-code");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/tumblr/callback",
    );
    expect(form.get("client_secret")).toBe("tmb-secret");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("tumblr");
    expect(stored.access_token).toBe("tmb-access");
    expect(stored.refresh_token).toBe("tmb-refresh");
    expect(stored.account_id).toBe("aliceblog");
    expect(stored.account_name).toBe("Alice Blog");
    expect(stored.extra).toEqual({ blogId: "aliceblog" });
    const refPatch = requests.find(
      (r) =>
        r.url.includes("/rest/v1/social_accounts") &&
        r.method === "PATCH" &&
        (r.body ?? "").includes("platform_oauth_tokens:"),
    );
    expect(refPatch).toBeDefined();
  });

  it("pinterest: uses Basic auth for the code exchange and stores the board id", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "pinterest", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("alice");
    expect(JSON.stringify(res.body)).not.toContain("pin-refresh");
    const exchange = requests.find((r) => r.url.includes("api.pinterest.com/v5/oauth/token"));
    expect(exchange?.headers.Authorization).toBe(`Basic ${btoa("pin-id:pin-secret")}`);
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/pinterest/callback",
    );
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("pinterest");
    expect(stored.refresh_token).toBe("pin-refresh");
    expect(stored.extra).toEqual({ boardId: "board_1" });
  });

  it("pinterest: accepts the public client id from the callback body when the Worker secret is absent", async () => {
    const { fetchImpl, requests } = stubFetch();
    const { PINTEREST_CLIENT_ID: _omit, ...envNoPinId } = ENV;
    void _omit;
    const res = await handlePlatformOAuthCallback(
      envNoPinId,
      "pinterest",
      { ...CALLBACK_INPUT, clientId: "pin-id-from-web" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    const exchange = requests.find((r) => r.url.includes("api.pinterest.com/v5/oauth/token"));
    expect(exchange?.headers.Authorization).toBe(`Basic ${btoa("pin-id-from-web:pin-secret")}`);
  });

  it("vk: exchanges the code with a GET and verifies the user", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "vk", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("Ivan Petrov");
    expect(JSON.stringify(res.body)).not.toContain("vk-access");
    const exchange = requests.find((r) => r.url.includes("oauth.vk.com/access_token"));
    expect(exchange?.method).toBe("GET");
    expect(exchange?.url).toContain("client_id=vk-id");
    expect(exchange?.url).toContain("redirect_uri=");
    expect(exchange?.url).toContain("code=good-code");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("vk");
    expect(stored.account_id).toBe("123");
    // Offline scope: no expiry, no refresh token.
    expect(stored.refresh_token).toBeNull();
    expect(stored.expires_at).toBeNull();
  });

  it("vimeo: exchanges the code with Basic auth and verifies /me", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "vimeo", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("Alice Vimeo");
    expect(JSON.stringify(res.body)).not.toContain("vim-access");
    const exchange = requests.find((r) => r.url.includes("api.vimeo.com/oauth/access_token"));
    expect(exchange?.headers.Authorization).toBe(`Basic ${btoa("vim-id:vim-secret")}`);
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("vimeo");
    expect(stored.account_id).toBe("456");
    expect(stored.refresh_token).toBeNull();
  });

  it("google_business: exchanges the code, discovers the location and stores it", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "google_business", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("Alice Shop");
    expect(JSON.stringify(res.body)).not.toContain("gbp-refresh");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("google_business");
    expect(stored.refresh_token).toBe("gbp-refresh");
    expect(stored.account_id).toBe("accounts/111/locations/222");
    expect(stored.extra).toEqual({ locationName: "accounts/111/locations/222" });
    // Discovery called the account-management + business-info hosts.
    expect(requests.some((r) => r.url.includes("mybusinessaccountmanagement.googleapis.com"))).toBe(true);
    expect(requests.some((r) => r.url.includes("mybusinessbusinessinformation.googleapis.com"))).toBe(true);
  });

  it("blogger: exchanges the code with the shared Google client, verifies the first blog and stores it", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "blogger", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("মজার ধামাকা");
    expect(JSON.stringify(res.body)).not.toContain("blog-refresh");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("blogger");
    expect(stored.refresh_token).toBe("blog-refresh");
    expect(stored.account_id).toBe("1449555590143897670");
    expect(stored.extra).toEqual({ blogId: "1449555590143897670" });
    // The token exchange used the shared Google client (YouTube's),
    // with the Blogger callback as redirect_uri.
    const exchange = requests.find((r) => r.url.includes("oauth2.googleapis.com/token"));
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("client_id")).toBe("yt-client");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/blogger/callback",
    );
    expect(requests.some((r) => r.url.includes("www.googleapis.com/blogger/v3/users/self/blogs"))).toBe(true);
  });

  it("blogger: refuses when the Google account has no blog", async () => {
    const { fetchImpl } = stubFetch({ noBlog: true });
    const res = await handlePlatformOAuthCallback(ENV, "blogger", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("no_blogger_blog");
  });

  it("blogger: refuses when the shared Google client secret is missing", async () => {
    const { fetchImpl, requests } = stubFetch();
    const noSecrets: PlatformOAuthEnv = {
      ...ENV,
      YOUTUBE_CLIENT_ID: undefined,
      YOUTUBE_CLIENT_SECRET: undefined,
    };
    const res = await handlePlatformOAuthCallback(noSecrets, "blogger", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(500);
    // Without the env, the error is the missing-secret server error,
    // not a token leak — and nothing was exchanged.
    expect(JSON.stringify(res.body)).not.toContain("blog-refresh");
    expect(requests.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(false);
  });

  it("linkedin: exchanges the code, verifies the member and stores the author URN (no refresh token needed)", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "linkedin", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("Alice LinkedIn");
    expect(JSON.stringify(res.body)).not.toContain("li-access");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("linkedin");
    expect(stored.account_id).toBe("urn:li:person:abc123");
    expect(stored.refresh_token).toBeNull();
    const exchange = requests.find((r) => r.url.includes("linkedin.com/oauth/v2/accessToken"));
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_id")).toBe("li-id");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/linkedin/callback",
    );
  });

  it("linkedin: refuses when the client secret is missing", async () => {
    const { fetchImpl, requests } = stubFetch();
    const noSecrets: PlatformOAuthEnv = { ...ENV, LINKEDIN_CLIENT_SECRET: undefined };
    const res = await handlePlatformOAuthCallback(noSecrets, "linkedin", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(500);
    expect(requests.some((r) => r.url.includes("linkedin.com/oauth"))).toBe(false);
  });

  it("threads: exchanges the code, trades up to the long-lived token and stores only that", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "threads", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountName).toBe("alice");
    expect(JSON.stringify(res.body)).not.toContain("th-short");
    expect(JSON.stringify(res.body)).not.toContain("th-long");
    const exchange = requests.find((r) =>
      r.url.includes("graph.threads.com/access_token?grant_type=th_exchange_token"),
    );
    expect(exchange).toBeDefined();
    expect(exchange?.url).toContain("access_token=th-short");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("threads");
    expect(stored.access_token).toBe("th-long");
    expect(stored.refresh_token).toBeNull();
    expect(typeof stored.expires_at).toBe("string");
  });

  it("rejects an unknown platform (400) — including reddit", async () => {
    const { fetchImpl, requests } = stubFetch();
    for (const platform of ["reddit", "facebook", "nope"]) {
      const res = await handlePlatformOAuthCallback(ENV, platform, CALLBACK_INPUT, fetchImpl);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("unknown_platform");
    }
    expect(requests.length).toBe(0);
  });

  it("rejects a missing or invalid session (401) and never exchanges the code", async () => {
    const { fetchImpl, requests } = stubFetch();
    for (const authHeader of [null, "Bearer bad-jwt"]) {
      const res = await handlePlatformOAuthCallback(
        ENV,
        "tumblr",
        { ...CALLBACK_INPUT, authHeader },
        fetchImpl,
      );
      expect(res.status).toBe(401);
    }
    expect(requests.some((r) => r.url.includes("api.tumblr.com"))).toBe(false);
  });

  it("rejects a user who is not a member of the workspace (403)", async () => {
    const { fetchImpl, requests } = stubFetch({ members: [] });
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(403);
    expect(requests.some((r) => r.url.includes("api.tumblr.com"))).toBe(false);
  });

  it("fails when the platform refuses the code (502) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      fail: { match: "api.tumblr.com/v2/oauth2/token", status: 400, body: { error: "invalid_grant" } },
    });
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(502);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("fails when Threads refuses the long-lived exchange (502) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      fail: { match: "th_exchange_token", status: 400, body: { error: "invalid_grant" } },
    });
    const res = await handlePlatformOAuthCallback(ENV, "threads", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(502);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("fails closed when the Worker secrets are missing (500) — before any network call", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(
      {},
      "tumblr",
      CALLBACK_INPUT,
      fetchImpl,
    );
    expect(res.status).toBe(500);
    expect(requests.length).toBe(0);
  });

  it("fails when Tumblr returns no refresh token (400)", async () => {
    const { fetchImpl } = stubFetch({ dropRefresh: true });
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("refresh token");
  });

  it("fails when the Tumblr account has no blog (400, no_tumblr_blog)", async () => {
    const { fetchImpl } = stubFetch({ noBlog: true });
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("no_tumblr_blog");
  });

  it("fails when Google Business finds no location (400, no_business_location)", async () => {
    const { fetchImpl } = stubFetch({ noLocation: true });
    const res = await handlePlatformOAuthCallback(ENV, "google_business", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("no_business_location");
  });

  it("updates the existing account and token rows instead of duplicating", async () => {
    const { fetchImpl, requests } = stubFetch({
      accounts: [{ id: "acc_9" }],
      tokenRows: [{ id: "tok_9" }],
    });
    const res = await handlePlatformOAuthCallback(ENV, "tumblr", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.body.accountId).toBe("acc_9");
    expect(
      requests.some((r) => r.url.includes("/rest/v1/social_accounts") && r.method === "POST"),
    ).toBe(false);
    expect(
      requests.some(
        (r) => r.url.includes("/rest/v1/platform_oauth_tokens") && r.method === "POST",
      ),
    ).toBe(false);
    expect(
      requests.some(
        (r) =>
          r.url.includes("/rest/v1/platform_oauth_tokens?id=eq.tok_9") &&
          r.method === "PATCH",
      ),
    ).toBe(true);
  });

  it("x: exchanges the code with PKCE + Basic auth, verifies the account and stores the tokens — never returning them", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(
      ENV,
      "x",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      accountName: "@alice",
      displayName: "@alice",
      accountId: "acc_1",
    });
    expect(JSON.stringify(res.body)).not.toContain("x-refresh");
    const exchange = requests.find((r) => r.url.includes("api.x.com/2/oauth2/token"));
    expect(exchange?.method).toBe("POST");
    // Confidential Web App client: HTTP Basic auth, id:secret.
    expect(exchange?.headers.Authorization).toBe(`Basic ${btoa("x-id:x-secret")}`);
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("good-code");
    expect(form.get("code_verifier")).toBe("verifier-abc-123");
    expect(form.get("client_id")).toBe("x-id");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/x/callback",
    );
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("x");
    expect(stored.access_token).toBe("x-access");
    expect(stored.refresh_token).toBe("x-refresh");
    expect(stored.account_id).toBe("123");
    expect(stored.account_name).toBe("@alice");
  });

  it("x: fails without a PKCE code_verifier (400, missing_code_verifier) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "x", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("missing_code_verifier");
    expect(requests.some((r) => r.url.includes("api.x.com"))).toBe(false);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("x: fails when X refuses the code (502) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      fail: { match: "api.x.com/2/oauth2/token", status: 400, body: { error: "invalid_grant" } },
    });
    const res = await handlePlatformOAuthCallback(
      ENV,
      "x",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(502);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("x: fails when X returns no refresh token (400)", async () => {
    const { fetchImpl } = stubFetch({ dropRefresh: true });
    const res = await handlePlatformOAuthCallback(
      ENV,
      "x",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("refresh token");
  });

  it("tiktok: exchanges the code with PKCE + client_key/client_secret in the form body, verifies the creator and stores the tokens — never returning them", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(
      ENV,
      "tiktok",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      accountName: "Alice",
      displayName: "Alice",
      accountId: "acc_1",
    });
    expect(JSON.stringify(res.body)).not.toContain("tt-refresh");
    const exchange = requests.find((r) => r.url.includes("open.tiktokapis.com/v2/oauth/token/"));
    expect(exchange?.method).toBe("POST");
    // TikTok takes client_key + client_secret in the form body —
    // NOT HTTP Basic auth (unlike X/Pinterest/Vimeo).
    expect(exchange?.headers.Authorization).toBeUndefined();
    const form = new URLSearchParams(exchange?.body ?? "");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_key")).toBe("tt-id");
    expect(form.get("client_secret")).toBe("tt-secret");
    expect(form.get("code")).toBe("good-code");
    expect(form.get("code_verifier")).toBe("verifier-abc-123");
    expect(form.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/tiktok/callback",
    );
    const verify = requests.find((r) => r.url.includes("open.tiktokapis.com/v2/user/info/"));
    // TikTok's v2 user-info endpoint is GET-only with fields as a
    // query param — POSTing there returns 404 (fixed 2026-12-04).
    expect(verify?.method).toBe("GET");
    expect(new URL(verify?.url ?? "").searchParams.get("fields")).toBe("open_id,display_name");
    expect(verify?.body).toBeUndefined();
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("tiktok");
    expect(stored.access_token).toBe("tt-access");
    expect(stored.refresh_token).toBe("tt-refresh");
    expect(stored.account_id).toBe("tt_1");
    expect(stored.account_name).toBe("Alice");
  });

  it("tiktok: fails without a PKCE code_verifier (400, missing_code_verifier) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformOAuthCallback(ENV, "tiktok", CALLBACK_INPUT, fetchImpl);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("missing_code_verifier");
    expect(requests.some((r) => r.url.includes("open.tiktokapis.com"))).toBe(false);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("tiktok: fails when TikTok refuses the code (502) — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      fail: { match: "open.tiktokapis.com/v2/oauth/token/", status: 400, body: { error: "invalid_grant" } },
    });
    const res = await handlePlatformOAuthCallback(
      ENV,
      "tiktok",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(502);
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("tiktok: fails when TikTok returns no refresh token (400)", async () => {
    const { fetchImpl } = stubFetch({ dropRefresh: true });
    const res = await handlePlatformOAuthCallback(
      ENV,
      "tiktok",
      { ...CALLBACK_INPUT, codeVerifier: "verifier-abc-123" },
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("refresh token");
  });
});

describe("handlePlatformVerify", () => {
  const VERIFY_INPUT = (credentials: Record<string, unknown>) => ({
    workspaceId: "ws_1",
    credentials,
    authHeader: "Bearer good-jwt",
  });

  it("telegram: verifies the bot with getMe and stores the bot token + chat id", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "telegram",
      VERIFY_INPUT({ botToken: "123:bot-token", chatId: "@alicechan" }),
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      displayName: "@alicebot",
      accountName: "@alicebot",
      accountId: "acc_1",
      externalAccountId: "777",
    });
    expect(JSON.stringify(res.body)).not.toContain("123:bot-token");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("telegram");
    expect(stored.access_token).toBe("123:bot-token");
    expect(stored.account_id).toBe("777");
    expect(stored.extra).toEqual({ chatId: "@alicechan" });
  });

  it("preview: returns identity + workspace and stores NOTHING (cancel saves nothing)", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "telegram",
      {
        ...VERIFY_INPUT({ botToken: "123:bot-token", chatId: "@alicechan" }),
        preview: true,
      },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      preview: true,
      displayName: "@alicebot",
      externalAccountId: "777",
    });
    expect(tokenPost(requests)).toBeUndefined();
    expect(
      requests.some(
        (r) => r.url.includes("/social_accounts") && r.method === "POST",
      ),
    ).toBe(false);
  });

  it("confirmed identity mismatch -> 409, nothing stored", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "telegram",
      {
        ...VERIFY_INPUT({ botToken: "123:bot-token", chatId: "@alicechan" }),
        confirmedExternalAccountId: "999",
      },
      fetchImpl,
    );
    expect(res.status).toBe(409);
    expect(tokenPost(requests)).toBeUndefined();
  });

  it("bluesky: opens a session, resolves the profile and stores the session tokens", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "bluesky",
      VERIFY_INPUT({ handle: "alice.bsky.social", appPassword: "xxxx-xxxx" }),
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe("Alice");
    expect(JSON.stringify(res.body)).not.toContain("xxxx-xxxx");
    expect(JSON.stringify(res.body)).not.toContain("bsky-jwt");
    const session = requests.find((r) => r.url.includes("com.atproto.server.createSession"));
    expect(session).toBeDefined();
    expect(JSON.parse(session?.body ?? "{}")).toEqual({
      identifier: "alice.bsky.social",
      password: "xxxx-xxxx",
    });
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("bluesky");
    expect(stored.access_token).toBe("bsky-jwt");
    expect(stored.refresh_token).toBe("bsky-refresh");
    expect(stored.account_id).toBe("did:plc:alice");
    expect(stored.extra).toEqual({ handle: "alice.bsky.social" });
    expect(typeof stored.expires_at).toBe("string");
  });

  it("mastodon: verifies the token against the user's own instance", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "mastodon",
      VERIFY_INPUT({ instance: "https://mastodon.social/", accessToken: "mast-token" }),
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe("@alice@mastodon.social");
    expect(JSON.stringify(res.body)).not.toContain("mast-token");
    const verify = requests.find((r) => r.url.includes("/api/v1/accounts/verify_credentials"));
    expect(verify?.url).toBe("https://mastodon.social/api/v1/accounts/verify_credentials");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("mastodon");
    expect(stored.access_token).toBe("mast-token");
    expect(stored.extra).toEqual({ instance: "mastodon.social" });
  });

  it("vimeo: verifies a personal access token with /me", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "vimeo",
      VERIFY_INPUT({ personalAccessToken: "vim-pat" }),
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe("Alice Vimeo");
    expect(JSON.stringify(res.body)).not.toContain("vim-pat");
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("vimeo");
    expect(stored.access_token).toBe("vim-pat");
    expect(stored.account_id).toBe("456");
  });

  it("woocommerce: checks system_status and stores the key + secret (secret in extra)", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "woocommerce",
      VERIFY_INPUT({
        storeUrl: "https://shop.example/",
        consumerKey: "ck_x",
        consumerSecret: "cs_y",
      }),
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.body.displayName).toBe("shop.example");
    expect(JSON.stringify(res.body)).not.toContain("ck_x");
    expect(JSON.stringify(res.body)).not.toContain("cs_y");
    const check = requests.find((r) => r.url.includes("/wp-json/wc/v3/system_status"));
    expect(check?.url).toBe("https://shop.example/wp-json/wc/v3/system_status");
    expect(check?.headers.Authorization).toBe(`Basic ${btoa("ck_x:cs_y")}`);
    const stored = JSON.parse(tokenPost(requests)?.body ?? "{}") as Record<string, unknown>;
    expect(stored.provider).toBe("woocommerce");
    expect(stored.access_token).toBe("ck_x");
    expect(stored.account_id).toBe("shop.example");
    expect(stored.extra).toEqual({ storeUrl: "https://shop.example", consumerSecret: "cs_y" });
  });

  it("rejects an unknown platform (400) — including an OAuth-only platform", async () => {
    const { fetchImpl, requests } = stubFetch();
    for (const platform of ["reddit", "tumblr", "threads"]) {
      const res = await handlePlatformVerify(
        ENV,
        platform,
        VERIFY_INPUT({ accessToken: "x" }),
        fetchImpl,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("unknown_platform");
    }
    expect(requests.length).toBe(0);
  });

  it("rejects a bad session (401) and a non-member (403)", async () => {
    const { fetchImpl } = stubFetch();
    const badJwt = await handlePlatformVerify(
      ENV,
      "telegram",
      { workspaceId: "ws_1", credentials: { botToken: "t", chatId: "c" }, authHeader: "Bearer bad" },
      fetchImpl,
    );
    expect(badJwt.status).toBe(401);
    const { fetchImpl: fetch2 } = stubFetch({ members: [] });
    const nonMember = await handlePlatformVerify(
      ENV,
      "telegram",
      VERIFY_INPUT({ botToken: "t", chatId: "c" }),
      fetch2,
    );
    expect(nonMember.status).toBe(403);
  });

  it("maps a rejected credential to 400 invalid_credentials — and stores nothing", async () => {
    const { fetchImpl, requests } = stubFetch({
      fail: { match: "api.telegram.org", status: 401, body: { ok: false, description: "Unauthorized" } },
    });
    const res = await handlePlatformVerify(
      ENV,
      "telegram",
      VERIFY_INPUT({ botToken: "bad-token", chatId: "@c" }),
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_credentials");
    expect(requests.some((r) => r.url.includes("/rest/v1/platform_oauth_tokens"))).toBe(false);
  });

  it("maps a rejected Bluesky app password to 400 invalid_credentials", async () => {
    const { fetchImpl } = stubFetch({
      fail: { match: "com.atproto.server.createSession", status: 401, body: { error: "InvalidIdentifierOrPassword" } },
    });
    const res = await handlePlatformVerify(
      ENV,
      "bluesky",
      VERIFY_INPUT({ handle: "alice.bsky.social", appPassword: "wrong" }),
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_credentials");
  });

  it("fails closed when the Worker secrets are missing (500)", async () => {
    const { fetchImpl, requests } = stubFetch();
    const res = await handlePlatformVerify(
      {},
      "telegram",
      VERIFY_INPUT({ botToken: "t", chatId: "c" }),
      fetchImpl,
    );
    expect(res.status).toBe(500);
    expect(requests.length).toBe(0);
  });

  it("requires the credential fields (400) — telegram needs a chat id", async () => {
    const { fetchImpl } = stubFetch();
    const res = await handlePlatformVerify(
      ENV,
      "telegram",
      VERIFY_INPUT({ botToken: "123:bot-token" }),
      fetchImpl,
    );
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("chat id");
  });
});

describe("loadPlatformTokens", () => {
  it("maps social account ids to their stored tokens, per platform", async () => {
    const { fetchImpl } = stubFetch({
      accounts: [{ id: "acc_1" }, { id: "acc_2" }],
      tokenRowsData: [
        {
          social_account_id: "acc_1",
          provider: "telegram",
          access_token: "123:bot-token",
          refresh_token: null,
          expires_at: null,
          account_id: "777",
          account_name: "@alicebot",
          extra: { chatId: "@alicechan" },
        },
        {
          social_account_id: "acc_2",
          provider: "telegram",
          access_token: null,
          refresh_token: null,
          expires_at: null,
          account_id: null,
          account_name: null,
          extra: {},
        },
      ],
    });
    const map = await loadPlatformTokens(ENV, "telegram", fetchImpl);
    expect(map.size).toBe(1);
    expect(map.get("acc_1")?.accessToken).toBe("123:bot-token");
    expect(map.get("acc_1")?.accountExternalId).toBe("777");
    expect(map.get("acc_1")?.extra).toEqual({ chatId: "@alicechan" });
    expect(map.has("acc_2")).toBe(false);
  });

  it("returns an empty map when nothing is connected", async () => {
    const { fetchImpl } = stubFetch({ accounts: [] });
    const map = await loadPlatformTokens(ENV, "tumblr", fetchImpl);
    expect(map.size).toBe(0);
  });

  it("returns an empty map when Supabase is not configured", async () => {
    const { fetchImpl } = stubFetch();
    const map = await loadPlatformTokens({}, "tumblr", fetchImpl);
    expect(map.size).toBe(0);
  });
});

function storedToken(
  platform: ConnectPlatformId,
  overrides: Partial<PlatformStoredToken> = {},
): PlatformStoredToken {
  return {
    accountId: "acc_1",
    provider: platform,
    accessToken: "stored-access",
    refreshToken: "stored-refresh",
    expiresAt: null,
    accountExternalId: "ext_1",
    accountName: "Test",
    extra: {},
    ...overrides,
  };
}

describe("connectPlatformProvider", () => {
  it("connects a stored Telegram token (live mode, not demo)", async () => {
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "telegram",
      storedToken("telegram", {
        accessToken: "123:bot-token",
        extra: { chatId: "@alicechan" },
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.demoMode).toBe(false);
    expect(provider?.id).toBe("telegram");
  });

  it("returns null when the Telegram bot token is rejected", async () => {
    const { fetchImpl } = stubFetch({
      fail: { match: "api.telegram.org", status: 401, body: { ok: false, description: "Unauthorized" } },
    });
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "telegram",
      storedToken("telegram", { accessToken: "bad-token", extra: { chatId: "@c" } }),
    );
    expect(provider).toBeNull();
  });

  it("bluesky: refreshes the short-lived JWT before connect, and persists the rotated tokens", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "bluesky",
      storedToken("bluesky", {
        accessToken: "bsky-jwt-old",
        refreshToken: "bsky-refresh-old",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        extra: { handle: "alice.bsky.social" },
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("bluesky");
    expect(requests.some((r) => r.url.includes("com.atproto.server.refreshSession"))).toBe(true);
    // The rotated tokens are written back to server-side storage.
    const persist = requests.find(
      (r) => r.url.includes("/rest/v1/platform_oauth_tokens") && r.method === "PATCH",
    );
    expect(persist).toBeDefined();
    const patch = JSON.parse(persist?.body ?? "{}") as Record<string, unknown>;
    expect(patch.access_token).toBe("bsky-jwt-2");
    expect(patch.refresh_token).toBe("bsky-refresh-2");
  });

  it("bluesky: a failed refresh stays pending (null) — never failed", async () => {
    const { fetchImpl } = stubFetch({
      fail: { match: "com.atproto.server.refreshSession", status: 400, body: { error: "ExpiredToken" } },
    });
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "bluesky",
      storedToken("bluesky", {
        accessToken: "bsky-jwt-old",
        refreshToken: "bsky-refresh-bad",
        extra: { handle: "alice.bsky.social" },
      }),
    );
    expect(provider).toBeNull();
  });

  it("linkedin: expired token without a refresh token marks needs_reconnect (Settings warning, not false Live)", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "linkedin",
      storedToken("linkedin", {
        accessToken: "li-access-old",
        refreshToken: null,
        accountExternalId: "urn:li:person:abc123",
        expiresAt: new Date(Date.now() - 60 * 1000).toISOString(),
      }),
    );
    expect(provider).toBeNull();
    const patch = requests.find(
      (r) => r.method === "PATCH" && r.url.includes("/rest/v1/social_accounts"),
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(patch?.body ?? "{}").status).toBe("needs_reconnect");
  });

  it("tumblr: refreshes an expired token with the refresh_token grant before connect", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "tumblr",
      storedToken("tumblr", {
        accessToken: "tmb-access-old",
        refreshToken: "tmb-refresh-old",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        extra: { blogId: "aliceblog" },
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("tumblr");
    const refresh = requests.find((r) => r.url.includes("api.tumblr.com/v2/oauth2/token"));
    expect(refresh).toBeDefined();
    expect(new URLSearchParams(refresh?.body ?? "").get("grant_type")).toBe("refresh_token");
  });

  it("tumblr: does not refresh a token that is still valid", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "tumblr",
      storedToken("tumblr", {
        accessToken: "tmb-access",
        refreshToken: "tmb-refresh",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        extra: { blogId: "aliceblog" },
      }),
    );
    expect(provider).not.toBeNull();
    expect(requests.some((r) => r.url.includes("api.tumblr.com/v2/oauth2/token"))).toBe(false);
  });

  it("x: refreshes an expired token with Basic auth, rotates both tokens, and connects", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "x",
      storedToken("x", {
        accessToken: "x-access-old",
        refreshToken: "x-refresh-old",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("x");
    const refresh = requests.find((r) => r.url.includes("api.x.com/2/oauth2/token"));
    expect(refresh).toBeDefined();
    expect(refresh?.headers.Authorization).toBe(`Basic ${btoa("x-id:x-secret")}`);
    expect(new URLSearchParams(refresh?.body ?? "").get("grant_type")).toBe("refresh_token");
    // The rotated tokens are persisted (the connect path verifies the
    // new access token against /2/users/me first).
    expect(provider?.currentCredentials.accessToken).toBe("x-access-2");
    expect(provider?.currentCredentials.refreshToken).toBe("x-refresh-2");
  });

  it("tiktok: refreshes an expired token with client_key/client_secret in the form body, rotates both tokens, and connects", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "tiktok",
      storedToken("tiktok", {
        accessToken: "tt-access-old",
        refreshToken: "tt-refresh-old",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("tiktok");
    const refresh = requests.find((r) => r.url.includes("open.tiktokapis.com/v2/oauth/token/"));
    expect(refresh).toBeDefined();
    // No Basic auth — TikTok takes the key/secret in the form body.
    expect(refresh?.headers.Authorization).toBeUndefined();
    const form = new URLSearchParams(refresh?.body ?? "");
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("tt-refresh-old");
    expect(form.get("client_key")).toBe("tt-id");
    expect(form.get("client_secret")).toBe("tt-secret");
    // The rotated tokens are persisted (the connect path verifies the
    // new access token against /v2/user/info/ first).
    expect(provider?.currentCredentials.accessToken).toBe("tt-access-2");
    expect(provider?.currentCredentials.refreshToken).toBe("tt-refresh-2");
  });

  it("mastodon: connects directly with the stored token (no expiry, no refresh)", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const provider = await connectPlatformProvider(
      ENV,
      "mastodon",
      storedToken("mastodon", {
        accessToken: "mast-token",
        refreshToken: null,
        extra: { instance: "mastodon.social" },
      }),
    );
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("mastodon");
    expect(requests.some((r) => r.url.includes("/oauth/token"))).toBe(false);
  });

  it("covers every platform in CONNECT_PLATFORMS (no reddit)", async () => {
    expect(CONNECT_PLATFORMS).toHaveLength(14);
    expect(CONNECT_PLATFORMS).not.toContain("reddit");
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const cases: { platform: ConnectPlatformId; token: PlatformStoredToken }[] = [
      { platform: "pinterest", token: storedToken("pinterest", { extra: { boardId: "board_1" } }) },
      { platform: "vk", token: storedToken("vk", { accessToken: "vk-access" }) },
      {
        platform: "vimeo",
        token: storedToken("vimeo", { accessToken: "vim-access", refreshToken: null }),
      },
      {
        platform: "google_business",
        token: storedToken("google_business", {
          accessToken: "gbp-access",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          extra: { locationName: "accounts/111/locations/222" },
        }),
      },
      {
        platform: "threads",
        token: storedToken("threads", {
          accessToken: "th-long",
          refreshToken: null,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      },
      {
        platform: "woocommerce",
        token: storedToken("woocommerce", {
          accessToken: "ck_x",
          refreshToken: null,
          extra: { storeUrl: "https://shop.example", consumerSecret: "cs_y" },
        }),
      },
      {
        platform: "x",
        token: storedToken("x", {
          accessToken: "x-access",
          refreshToken: "x-refresh",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        }),
      },
      {
        platform: "tiktok",
        token: storedToken("tiktok", {
          accessToken: "tt-access",
          refreshToken: "tt-refresh",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        }),
      },
      {
        platform: "linkedin",
        token: storedToken("linkedin", {
          accessToken: "li-access",
          refreshToken: null,
          accountExternalId: "urn:li:person:abc123",
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      },
      {
        platform: "blogger",
        token: storedToken("blogger", {
          accessToken: "blog-access",
          refreshToken: "blog-refresh",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          extra: { blogId: "1449555590143897670" },
        }),
      },
    ];
    for (const { platform, token } of cases) {
      const provider = await connectPlatformProvider(ENV, platform, token);
      expect(provider, platform).not.toBeNull();
      expect(provider?.id).toBe(platform);
      expect(provider?.demoMode).toBe(false);
    }
  });
});
