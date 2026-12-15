// v0.4.0 Phase 3 — analytics refresh endpoint (mocked Supabase
// REST + mocked providers; no live platform calls, no real keys).
import { describe, expect, it } from "vitest";
import type { PlatformId, ProviderMetrics, SocialProvider } from "@social-hub/providers";
import { handleAnalyticsRefresh, type RefreshTarget } from "./analyticsRefresh";

const ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-key-for-tests",
};

interface RecordedCall {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

function fakeFetch(calls: RecordedCall[]) {
  return async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body =
      typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, method, body });
    const json = (value: unknown) => ({
      ok: true,
      status: 200,
      json: async () => value,
      text: async () => JSON.stringify(value),
    });
    if (url.includes("/auth/v1/user")) return json({ id: "user-1", email: "owner@example.com" });
    if (url.includes("workspace_members")) return json([{ user_id: "user-1", role: "owner" }]);
    if (url.includes("post_targets")) {
      return json([
        {
          id: "t-fb",
          post_id: "p1",
          social_account_id: "acc-fb",
          external_id: "123_456",
          external_url: null,
          published_at: "2026-12-14T10:00:00.000Z",
          posts: { workspace_id: "ws1" },
          social_accounts: {
            provider: "facebook",
            display_name: "মজার ধামাকা",
            external_account_id: "1550",
            status: "active",
          },
        },
        {
          id: "t-yt",
          post_id: "p2",
          social_account_id: "acc-yt",
          external_id: "vid1",
          external_url: null,
          published_at: "2026-12-14T11:00:00.000Z",
          posts: { workspace_id: "ws1" },
          social_accounts: {
            provider: "youtube",
            display_name: "মজার ধামাকা",
            external_account_id: "UC123",
            status: "active",
          },
        },
        {
          id: "t-tg",
          post_id: "p3",
          social_account_id: "acc-tg",
          external_id: "tg1",
          external_url: null,
          published_at: "2026-12-14T12:00:00.000Z",
          posts: { workspace_id: "ws1" },
          social_accounts: {
            provider: "telegram",
            display_name: "Channel",
            external_account_id: "999",
            status: "active",
          },
        },
        {
          // Another workspace's row must never be refreshed here.
          id: "t-other",
          post_id: "p9",
          social_account_id: "acc-x",
          external_id: "x1",
          external_url: null,
          published_at: "2026-12-14T12:00:00.000Z",
          posts: { workspace_id: "ws2" },
          social_accounts: {
            provider: "facebook",
            display_name: "Other",
            external_account_id: "777",
            status: "active",
          },
        },
      ]);
    }
    if (url.includes("/rest/v1/metrics") && method === "GET") return json([]);
    return json([]);
  };
}

function provider(
  platform: PlatformId,
  metrics: Partial<ProviderMetrics> | Error,
): SocialProvider {
  return {
    id: platform,
    capabilities: { text: true, image: true, video: true, carousel: false, schedulingNative: false },
    connect: async () => ({ ok: true }),
    refreshToken: async () => ({ ok: true }),
    publish: async () => ({ ok: true }),
    getMetrics: async (externalId: string) => {
      if (metrics instanceof Error) throw metrics;
      return {
        externalId,
        reach: 0,
        impressions: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        fetchedAt: "2026-12-15T10:00:00.000Z",
        ...metrics,
      };
    },
  } as SocialProvider;
}

describe("handleAnalyticsRefresh", () => {
  it("refreshes FB+YT with normalized fields, Telegram unavailable, other workspace ignored", async () => {
    const calls: RecordedCall[] = [];
    const resolved: RefreshTarget[] = [];
    const result = await handleAnalyticsRefresh(
      ENV,
      { workspaceId: "ws1", authHeader: "Bearer user-jwt" },
      {
        fetchImpl: fakeFetch(calls),
        now: () => new Date("2026-12-15T10:00:00.000Z"),
        resolveProvider: async (target) => {
          resolved.push(target);
          if (target.platform === "facebook") {
            return provider("facebook", { impressions: 17, likes: 10, comments: 5, shares: 2 });
          }
          if (target.platform === "youtube") {
            return provider("youtube", { reach: 900, impressions: 900, likes: 30, comments: 4 });
          }
          return null;
        },
      },
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ refreshed: 2, failed: 0, unavailable: 1 });
    const results = result.body.results as Record<string, unknown>[];
    expect(results.map((r) => r.targetId)).toEqual(["t-fb", "t-yt", "t-tg"]);
    const fb = results[0].metrics as Record<string, unknown>;
    expect(fb).toMatchObject({ reach: null, views: null, likes: 10, comments: 5, shares: 2 });
    const yt = results[1].metrics as Record<string, unknown>;
    expect(yt).toMatchObject({ views: 900, likes: 30, shares: null });
    expect(results[2]).toMatchObject({ outcome: "unavailable", errorCategory: "unavailable" });
    // Workspace isolation: the ws2 target was never resolved/fetched.
    expect(resolved.map((t) => t.targetId)).not.toContain("t-other");
    // Snapshots persisted with fetched_at + unavailable fields, no tokens.
    const inserts = calls.filter((c) => c.url.includes("/rest/v1/metrics") && c.method === "POST");
    expect(inserts).toHaveLength(2);
    expect(inserts[0].body).toMatchObject({
      workspace_id: "ws1",
      likes: 10,
      views: null,
      unavailable_fields: ["reach", "views"],
      fetched_at: "2026-12-15T10:00:00.000Z",
    });
    expect(JSON.stringify(result.body)).not.toMatch(/service-key|Bearer/);
    // Audit row written for the actor.
    const audit = calls.find((c) => c.url.includes("audit_log"));
    expect(audit?.body).toMatchObject({ action: "analytics.refreshed", actor_user_id: "user-1" });
  });

  it("partial failure: one platform errors, the other still refreshes", async () => {
    const calls: RecordedCall[] = [];
    const result = await handleAnalyticsRefresh(
      ENV,
      { workspaceId: "ws1", authHeader: "Bearer user-jwt" },
      {
        fetchImpl: fakeFetch(calls),
        resolveProvider: async (target) => {
          if (target.platform === "facebook") {
            return provider("facebook", new Error("(#200) permission denied EAA12345678901234567890"));
          }
          if (target.platform === "youtube") return provider("youtube", { impressions: 5 });
          return null;
        },
      },
    );
    expect(result.body).toMatchObject({ refreshed: 1, failed: 1, unavailable: 1 });
    const results = result.body.results as Record<string, unknown>[];
    expect(results[0]).toMatchObject({ outcome: "failed", errorCategory: "permission" });
    expect(String(results[0].error)).not.toContain("EAA1234");
  });

  it("unverified/not-connected account reports not_connected, never fake numbers", async () => {
    const calls: RecordedCall[] = [];
    const result = await handleAnalyticsRefresh(
      ENV,
      { workspaceId: "ws1", authHeader: "Bearer user-jwt" },
      { fetchImpl: fakeFetch(calls), resolveProvider: async () => null },
    );
    expect(result.body).toMatchObject({ refreshed: 0, failed: 2, unavailable: 1 });
    const results = result.body.results as Record<string, unknown>[];
    expect(results[0].errorCategory).toBe("not_connected");
    expect(results[0].metrics).toBeUndefined();
  });

  it("rejects missing JWT", async () => {
    const result = await handleAnalyticsRefresh(
      ENV,
      { workspaceId: "ws1", authHeader: null },
      { fetchImpl: fakeFetch([]), resolveProvider: async () => null },
    );
    expect(result.status).toBe(401);
  });
});
