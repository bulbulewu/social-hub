// Scheduler Worker entry tests: the 10-platform OAuth routes and the
// buildRegistry wiring (platformOAuth.ts + index.ts). All network calls
// are mocked (global fetch stub): Supabase REST + the platform
// profile/token endpoints. The YouTube route and wiring are covered
// by index.test.ts and must keep passing unchanged.
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import worker, { buildRegistry, type Env } from "./index";
import type { SupabaseStore } from "./supabaseStore";
import { runScheduler, type DueTarget, type PostStore } from "./scheduler";
import { TelegramProvider } from "@social-hub/providers";

const SUPABASE_URL = "https://test.supabase.co";
const ENV: Env = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  YOUTUBE_CLIENT_ID: "google-client-id",
  YOUTUBE_CLIENT_SECRET: "google-client-secret",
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
};

function stubResponse(status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (_name: string) => null as string | null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
  };
}

/** Stub fetch answering Supabase REST + platform endpoints.
 *  `telegramOk` false makes Telegram getMe reject the bot token
 *  (revoked token); `connected` false means no account/token rows. */
function makeFetch(options: { telegramOk?: boolean; connected?: boolean } = {}) {
  const telegramOk = options.telegramOk ?? true;
  const connected = options.connected ?? true;
  const requests: { url: string; method: string; body?: string }[] = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : undefined;
    requests.push({ url: input, method, body });
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      const auth = (init.headers as Record<string, string> | undefined)?.Authorization ?? "";
      return auth === "Bearer good-jwt"
        ? stubResponse(200, { id: "user_1" })
        : stubResponse(401, { error: "bad jwt" });
    }
    if (input.includes("/rest/v1/workspace_members")) {
      return stubResponse(200, [{ user_id: "user_1" }]);
    }
    if (input.includes("/rest/v1/social_accounts")) {
      if (method === "GET") return stubResponse(200, connected ? [{ id: "acc_1" }] : []);
      return stubResponse(200, [{ id: "acc_1" }]);
    }
    if (input.includes("/rest/v1/platform_oauth_tokens")) {
      if (method === "GET") {
        // The real query filters by provider — honour it, so the
        // telegram row does not overwrite the tumblr row (same
        // social_account_id) in the loader's map.
        const provider = input.split("provider=eq.")[1]?.split("&")[0];
        const rows = [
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
            social_account_id: "acc_1",
            provider: "tumblr",
            access_token: "tmb-access",
            refresh_token: "tmb-refresh",
            expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            account_id: "aliceblog",
            account_name: "Alice Blog",
            extra: { blogId: "aliceblog" },
          },
        ];
        return stubResponse(
          200,
          connected ? rows.filter((r) => !provider || r.provider === provider) : [],
        );
      }
      return stubResponse(200, [{ id: "tok_1" }]);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens")) {
      if (method === "GET") {
        return stubResponse(
          200,
          connected
            ? [
                {
                  social_account_id: "acc_1",
                  refresh_token: "yt-refresh-1",
                  channel_id: "ch_1",
                  channel_title: "Test Channel",
                },
              ]
            : [],
        );
      }
      return stubResponse(200, [{ id: "tok_1" }]);
    }
    if (input.includes("oauth2.googleapis.com/token")) {
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "authorization_code") {
        return stubResponse(200, { access_token: "yt-access", refresh_token: "yt-refresh-1", expires_in: 3600 });
      }
      return stubResponse(200, { access_token: "yt-access-2", expires_in: 3600 });
    }
    if (input.includes("/youtube/v3/channels")) {
      return stubResponse(200, { items: [{ id: "ch_1", snippet: { title: "Test Channel" } }] });
    }
    if (input.includes("api.tumblr.com/v2/oauth2/token")) {
      return stubResponse(200, { access_token: "tmb-access-2", refresh_token: "tmb-refresh-2", expires_in: 2520 });
    }
    if (input.includes("api.tumblr.com/v2/user/info")) {
      return stubResponse(200, {
        response: { user: { name: "alice", blogs: [{ name: "aliceblog", title: "Alice Blog" }] } },
      });
    }
    if (input.includes("api.telegram.org/bot") && input.includes("/getMe")) {
      return telegramOk
        ? stubResponse(200, { ok: true, result: { id: 777, username: "alicebot", first_name: "Alice" } })
        : stubResponse(401, { ok: false, error_code: 401, description: "Unauthorized" });
    }
    if (input.includes("api.telegram.org/bot") && input.includes("/sendMessage")) {
      return stubResponse(200, { ok: true, result: { message_id: 1 } });
    }
    return stubResponse(404, { error: `not mocked: ${method} ${input}` });
  };
  return { fetchImpl, requests };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

function post(path: string, body: unknown, auth = "Bearer good-jwt") {
  return new Request(`https://worker.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify(body),
  });
}

describe("Worker fetch — POST /oauth/:platform/callback", () => {
  it("exchanges a Tumblr code and returns the blog (no token in the response)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const res = await worker.fetch(
      post("/oauth/tumblr/callback", { code: "good-code", workspaceId: "ws_1" }),
      ENV,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.accountName).toBe("Alice Blog");
    expect(JSON.stringify(body)).not.toContain("tmb-refresh");
  });

  it("rejects reddit (no connect flow is built for it) and unknown platforms (400)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    for (const platform of ["reddit", "facebook", "nope"]) {
      const res = await worker.fetch(
        post(`/oauth/${platform}/callback`, { code: "good-code", workspaceId: "ws_1" }),
        ENV,
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as Record<string, unknown>).code).toBe("unknown_platform");
    }
  });

  it("rejects a callback for an OAuth-only mismatch (bluesky has no callback route)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const res = await worker.fetch(
      post("/oauth/bluesky/callback", { code: "good-code", workspaceId: "ws_1" }),
      ENV,
    );
    expect(res.status).toBe(400);
  });

  it("rejects a bad body (400) and a bad session (401)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const badBody = await worker.fetch(
      post("/oauth/tumblr/callback", { workspaceId: "ws_1" }),
      ENV,
    );
    expect(badBody.status).toBe(400);
    const badJwt = await worker.fetch(
      post("/oauth/tumblr/callback", { code: "good-code", workspaceId: "ws_1" }, "Bearer bad"),
      ENV,
    );
    expect(badJwt.status).toBe(401);
  });
});

describe("Worker fetch — POST /oauth/:platform/verify", () => {
  it("verifies Telegram credentials and returns the bot name (no token in the response)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const res = await worker.fetch(
      post("/oauth/telegram/verify", {
        workspaceId: "ws_1",
        credentials: { botToken: "123:bot-token", chatId: "@alicechan" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.displayName).toBe("@alicebot");
    expect(JSON.stringify(body)).not.toContain("123:bot-token");
  });

  it("rejects an OAuth-only platform on the verify route (400)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const res = await worker.fetch(
      post("/oauth/tumblr/verify", { workspaceId: "ws_1", credentials: { accessToken: "x" } }),
      ENV,
    );
    expect(res.status).toBe(400);
  });

  it("rejects a bad body (400) and a bad session (401)", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const badBody = await worker.fetch(
      post("/oauth/telegram/verify", { workspaceId: "ws_1" }),
      ENV,
    );
    expect(badBody.status).toBe(400);
    const badJwt = await worker.fetch(
      post(
        "/oauth/telegram/verify",
        { workspaceId: "ws_1", credentials: { botToken: "t", chatId: "c" } },
        "Bearer bad",
      ),
      ENV,
    );
    expect(badJwt.status).toBe(401);
  });

  it("answers the browser preflight OPTIONS for the app origin", async () => {
    const req = new Request("https://worker.test/oauth/telegram/verify", {
      method: "OPTIONS",
      headers: {
        Origin: "https://social-hub-murex-psi.vercel.app",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type, Authorization",
      },
    });
    const res = await worker.fetch(req, ENV);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://social-hub-murex-psi.vercel.app",
    );
  });
});

/** Minimal in-memory PostStore for runScheduler (same shape as the
 *  scheduler harness — due targets only). */
function fakeStore(targets: DueTarget[]): PostStore {
  type Row = DueTarget & { status: "pending" | "published" | "failed" };
  const state = new Map<string, Row>(
    targets.map((t) => [t.targetId, { ...t, status: "pending" as const }]),
  );
  return {
    async listPausedWorkspaceIds(): Promise<string[]> {
      return [];
    },
    async listDue(): Promise<DueTarget[]> {
      return [...state.values()]
        .filter((t) => t.status === "pending")
        .map((t) => ({
          targetId: t.targetId,
          postId: t.postId,
          workspaceId: t.workspaceId,
          platform: t.platform,
          accountId: t.accountId,
          body: t.body,
          media: t.media,
          scheduledAt: t.scheduledAt,
        }));
    },
    async claimTarget(targetId: string): Promise<boolean> {
      const t = state.get(targetId);
      if (!t || t.status !== "pending") return false;
      return true;
    },
    async markPublished(targetId: string): Promise<void> {
      const t = state.get(targetId);
      if (t) t.status = "published";
    },
    async markFailed(targetId: string): Promise<void> {
      const t = state.get(targetId);
      if (t) t.status = "failed";
    },
    async listTargetsForPost(postId: string) {
      return [...state.values()]
        .filter((t) => t.postId === postId)
        .map((t) => ({ targetId: t.targetId, platform: t.platform, status: t.status as "pending" | "published" | "failed" }));
    },
    async markPostPublished(): Promise<void> {},
    async markPostFailed(): Promise<void> {},
  };
}

function dueTarget(platform: DueTarget["platform"], targetId = `target_${platform}`): DueTarget {
  return {
    targetId,
    postId: `post_${platform}`,
    workspaceId: "ws_1",
    platform,
    accountId: "acc_1",
    body: "Hello world",
    media: [],
    scheduledAt: "2026-12-02T00:00:00.000Z",
  };
}

describe("buildRegistry — 10-platform wiring", () => {
  it("registers a real provider for a due Telegram target", async () => {
    const { fetchImpl, requests } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("telegram")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("telegram")).toBe(true);
    expect(registry.get("telegram")).toBeInstanceOf(TelegramProvider);
    expect(registry.get("telegram")?.id).toBe("telegram");
    // The token load + getMe ran (real connect, not a mock).
    expect(requests.some((r) => r.url.includes("api.telegram.org/bot"))).toBe(true);
  });

  it("registers real providers for several due platforms at once", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("telegram"), dueTarget("tumblr")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("telegram")).toBe(true);
    expect(registry.has("tumblr")).toBe(true);
  });

  it("registers nothing for a platform with no due target — and makes no platform calls for it", async () => {
    const { fetchImpl, requests } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("youtube")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("telegram")).toBe(false);
    expect(registry.has("tumblr")).toBe(false);
    expect(requests.some((r) => r.url.includes("api.telegram.org"))).toBe(false);
    expect(requests.some((r) => r.url.includes("api.tumblr.com"))).toBe(false);
  });

  it("registers nothing when no account is connected (targets stay pending, never failed)", async () => {
    const { fetchImpl } = makeFetch({ connected: false });
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("telegram")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("telegram")).toBe(false);
    const report = await runScheduler(store, registry, {});
    expect(report.published).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.targets[0]?.error).toContain("no provider registered for telegram");
  });

  it("a connect failure leaves the target pending (skipped, never failed)", async () => {
    const { fetchImpl } = makeFetch({ telegramOk: false });
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("telegram")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("telegram")).toBe(false);
    const report = await runScheduler(store, registry, {});
    expect(report.published).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.skipped).toBe(1);
  });

  it("publishes a due Telegram target end to end through the real provider", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("telegram")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    const report = await runScheduler(store, registry, {});
    expect(report.published).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.skipped).toBe(0);
  });

  it("YouTube wiring still works exactly as before", async () => {
    const { fetchImpl } = makeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = fakeStore([dueTarget("youtube")]);
    const registry = await buildRegistry(ENV, store as unknown as SupabaseStore);
    expect(registry.has("youtube")).toBe(true);
    expect(registry.has("telegram")).toBe(false);
  });
});
