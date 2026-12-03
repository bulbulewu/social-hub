// Scheduler Worker entry tests: real YouTube registration in runOnce
// and the /oauth/youtube/callback route. All network calls are mocked
// (global fetch stub): Supabase REST, Google token endpoint, YouTube
// API and the resumable upload session.
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import worker, { runOnce, type Env } from "./index";
import type { PostStore, DueTarget, TargetStatus } from "./scheduler";

const SUPABASE_URL = "https://test.supabase.co";
const ENV: Env = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  YOUTUBE_CLIENT_ID: "google-client-id",
  YOUTUBE_CLIENT_SECRET: "google-client-secret",
};

function stubResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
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

interface TargetRow {
  targetId: string;
  postId: string;
  platform: "youtube";
  accountId: string;
  body: string;
  media: { url: string; kind: "video" }[];
  scheduledAt: string;
  status: "pending" | "published" | "failed";
  lockedAt: string | null;
  externalId: string | null;
  error: string | null;
}

/** Minimal in-memory PostStore + the Supabase REST surface runOnce uses. */
class Harness {
  readonly targets = new Map<string, TargetRow>();
  readonly posts = new Map<string, { status: string }>();
  /** When false, no YouTube account/token rows exist (not connected). */
  tokenConnected = true;
  /** When true, the refresh_token grant fails (revoked token). */
  revokeToken = false;
  /** When true, one due daily queue (q_1, YouTube, post_1) exists. */
  queueSeeded = false;
  readonly requests: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];

  seedDueTarget(): void {
    this.posts.set("post_1", { status: "scheduled" });
    this.targets.set("target_1", {
      targetId: "target_1",
      postId: "post_1",
      platform: "youtube",
      accountId: "acc_1",
      body: "My video\nA great description #test",
      media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
      scheduledAt: "2026-11-30T00:00:00.000Z",
      status: "pending",
      lockedAt: null,
      externalId: null,
      error: null,
    });
  }

  store(): PostStore {
    const targets = this.targets;
    const posts = this.posts;
    return {
      async listPausedWorkspaceIds(): Promise<string[]> {
        return [];
      },
      async listDue(): Promise<DueTarget[]> {
        return [...targets.values()]
          .filter((t) => t.status === "pending" && posts.get(t.postId)?.status === "scheduled")
          .map((t) => ({
            targetId: t.targetId,
            postId: t.postId,
            workspaceId: "ws_1",
            platform: t.platform,
            accountId: t.accountId,
            body: t.body,
            media: t.media,
            scheduledAt: t.scheduledAt,
          }));
      },
      async claimTarget(targetId: string): Promise<boolean> {
        const t = targets.get(targetId);
        if (!t || t.status !== "pending" || t.lockedAt) return false;
        t.lockedAt = new Date().toISOString();
        return true;
      },
      async markPublished(targetId: string, externalId: string): Promise<void> {
        const t = targets.get(targetId);
        if (t) {
          t.status = "published";
          t.lockedAt = null;
          t.externalId = externalId;
        }
      },
      async markFailed(targetId: string, error: string): Promise<void> {
        const t = targets.get(targetId);
        if (t) {
          t.status = "failed";
          t.lockedAt = null;
          t.error = error;
        }
      },
      async listTargetsForPost(postId: string): Promise<TargetStatus[]> {
        return [...targets.values()]
          .filter((t) => t.postId === postId)
          .map((t) => ({ targetId: t.targetId, platform: t.platform, status: t.status }));
      },
      async markPostPublished(postId: string): Promise<void> {
        posts.get(postId)!.status = "published";
      },
      async markPostFailed(postId: string): Promise<void> {
        posts.get(postId)!.status = "failed";
      },
    };
  }

  fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : undefined;
    const headers = (init.headers ?? {}) as Record<string, string>;
    this.requests.push({ url: input, method, headers, body });

    // Google token endpoint (code exchange + refresh grant).
    if (input.includes("oauth2.googleapis.com/token")) {
      if (this.revokeToken) {
        return stubResponse(400, { error: "invalid_grant" });
      }
      const form = new URLSearchParams(body ?? "");
      if (form.get("grant_type") === "authorization_code") {
        return stubResponse(200, {
          access_token: "yt-access",
          refresh_token: "yt-refresh-1",
          expires_in: 3600,
        });
      }
      return stubResponse(200, { access_token: "yt-access-2", expires_in: 3600 });
    }
    // YouTube channel verification.
    if (input.includes("/youtube/v3/channels")) {
      return stubResponse(200, {
        items: [{ id: "ch_1", snippet: { title: "Test Channel" } }],
      });
    }
    // Resumable upload: session start -> PUT -> video id.
    if (input.includes("uploadType=resumable")) {
      return stubResponse(200, {}, { Location: "https://upload.example.invalid/session-1" });
    }
    if (input.includes("session-1")) {
      return stubResponse(200, { id: "yt_video_9", status: { uploadStatus: "uploaded" } });
    }
    // Media bytes for the upload.
    if (input === "https://example.invalid/clip.mp4") {
      return stubResponse(200, "fake-video-bytes");
    }
    // Supabase Auth: JWT verification.
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      const auth = (init.headers as Record<string, string> | undefined)?.Authorization ?? "";
      return auth === "Bearer good-jwt"
        ? stubResponse(200, { id: "user_1" })
        : stubResponse(401, { error: "bad jwt" });
    }
    // Supabase REST.
    if (input.includes("/rest/v1/workspace_members")) {
      return stubResponse(200, [{ user_id: "user_1" }]);
    }
    if (input.includes("/rest/v1/social_accounts?select=id")) {
      return stubResponse(200, this.tokenConnected ? [{ id: "acc_1" }] : []);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens?select=")) {
      return stubResponse(
        200,
        this.tokenConnected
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
    // Content queues (Phase 11): one due daily queue when seeded.
    if (input.includes("/rest/v1/queues?select=")) {
      return stubResponse(
        200,
        this.queueSeeded
          ? [
              {
                id: "q_1",
                workspace_id: "ws_1",
                name: "Daily queue",
                platforms: ["youtube"],
                cadence_type: "daily",
                time_of_day: "09:00",
                interval_days: null,
                days_of_week: null,
                timezone: "Asia/Dhaka",
                status: "active",
                next_run_at: null,
                created_at: "2026-12-01T00:00:00.000Z",
                locked_at: null,
              },
            ]
          : [],
      );
    }
    if (input.includes("/rest/v1/queue_items?select=")) {
      // The end-of-run sync lists 'scheduled' items: the harness has
      // none (queue items are tracked in-memory, not via REST).
      if (input.includes("status=eq.scheduled")) {
        return stubResponse(200, []);
      }
      return stubResponse(
        200,
        this.queueSeeded
          ? [
              {
                id: "qi_1",
                queue_id: "q_1",
                post_id: "post_1",
                position: 0,
                status: "queued",
              },
            ]
          : [],
      );
    }
    if (input.includes("/rest/v1/queues?id=eq.") && method === "PATCH") {
      return stubResponse(200, [{ id: "q_1" }]);
    }
    if (input.includes("/rest/v1/queue_items?id=eq.") && method === "PATCH") {
      return stubResponse(200, [{ id: "qi_1" }]);
    }
    // Kill switch (Phase 11): nothing paused in this harness.
    if (input.includes("/rest/v1/workspaces?")) {
      return stubResponse(200, []);
    }
    if (input.includes("/rest/v1/posts?select=")) {
      // Phase 11 evergreen scan: this harness seeds no evergreen posts.
      if (input.includes("is_evergreen")) return stubResponse(200, []);
      return stubResponse(
        200,
        [...this.posts.entries()]
          .filter(([, p]) => p.status === "scheduled")
          .map(([id]) => {
            const t = [...this.targets.values()].find((x) => x.postId === id);
            return {
              id,
              workspace_id: "ws_1",
              body: t?.body ?? "",
              media: t?.media ?? [],
              status: "scheduled",
              scheduled_at: t?.scheduledAt ?? "2026-11-30T00:00:00.000Z",
            };
          }),
      );
    }
    if (input.includes("/rest/v1/post_targets?select=") && method === "GET") {
      if (input.includes("select=id,status")) {
        return stubResponse(
          200,
          [...this.targets.values()].map((t) => ({ id: t.targetId, status: t.status })),
        );
      }
      return stubResponse(
        200,
        [...this.targets.values()]
          .filter((t) => t.status === "pending")
          .map((t) => ({
            id: t.targetId,
            post_id: t.postId,
            social_account_id: t.accountId,
            status: t.status,
            locked_at: t.lockedAt,
            social_accounts: { provider: "youtube" },
          })),
      );
    }
    if (input.includes("/rest/v1/post_targets?id=eq.") && method === "PATCH") {
      const id = input.split("id=eq.")[1]!.split("&")[0];
      const t = this.targets.get(id);
      if (!t) return stubResponse(200, []);
      const patch = JSON.parse(body ?? "{}") as Record<string, unknown>;
      if (patch.status === "published") {
        t.status = "published";
        t.lockedAt = null;
        t.externalId = (patch.external_id as string) ?? null;
      } else if (patch.status === "failed") {
        t.status = "failed";
        t.lockedAt = null;
        t.error = (patch.error as string) ?? null;
      } else {
        // Claim: locked_at + attempt_id.
        if (t.status !== "pending" || t.lockedAt) return stubResponse(200, []);
        t.lockedAt = (patch.locked_at as string) ?? new Date().toISOString();
      }
      return stubResponse(200, [{ id }]);
    }
    if (input.includes("/rest/v1/posts?id=eq.") && method === "PATCH") {
      const id = input.split("id=eq.")[1]!;
      const patch = JSON.parse(body ?? "{}") as { status?: string };
      const post = this.posts.get(id);
      if (post && patch.status) post.status = patch.status;
      return stubResponse(200, [{ id }]);
    }
    if (input.includes("/rest/v1/social_accounts") && method === "POST") {
      return stubResponse(200, [{ id: "acc_1" }]);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens") && method === "POST") {
      return stubResponse(200, [{ id: "tok_1" }]);
    }
    if (input.includes("/rest/v1/social_accounts") && method === "PATCH") {
      return stubResponse(200, [{}]);
    }
    if (input.includes("/rest/v1/youtube_oauth_tokens") && method === "PATCH") {
      return stubResponse(200, [{}]);
    }
    return stubResponse(404, { error: `not mocked: ${method} ${input}` });
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("runOnce — real YouTube registration", () => {
  it("publishes a due YouTube target with the stored token (refreshed first)", async () => {
    const h = new Harness();
    h.seedDueTarget();
    vi.stubGlobal("fetch", h.fetchImpl);
    const report = await runOnce(ENV, false);
    expect(report.published).toBe(1);
    expect(report.skipped).toBe(0);
    expect(report.failed).toBe(0);
    const target = h.targets.get("target_1")!;
    expect(target.status).toBe("published");
    expect(target.externalId).toBe("yt_video_9");
    // The upload used the freshly refreshed access token, not the
    // stored refresh token.
    const session = h.requests.find((r) => r.url.includes("uploadType=resumable"));
    expect(session).toBeDefined();
    expect(session?.headers.Authorization).toBe("Bearer yt-access-2");
    // The refresh grant ran before the upload.
    expect(h.requests.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(true);
  });

  it("skips the YouTube target when no token is connected (stays pending)", async () => {
    const h = new Harness();
    h.tokenConnected = false;
    h.seedDueTarget();
    vi.stubGlobal("fetch", h.fetchImpl);
    const report = await runOnce(ENV, false);
    expect(report.published).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.targets[0]?.error).toContain("no provider registered for youtube");
    expect(h.targets.get("target_1")!.status).toBe("pending");
    // No Google calls at all on an empty run.
    expect(h.requests.some((r) => r.url.includes("googleapis.com"))).toBe(false);
  });

  it("skips (never fails) when the stored token is revoked", async () => {
    const h = new Harness();
    h.revokeToken = true;
    h.seedDueTarget();
    vi.stubGlobal("fetch", h.fetchImpl);
    const report = await runOnce(ENV, false);
    expect(report.published).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.skipped).toBe(1);
    expect(h.targets.get("target_1")!.status).toBe("pending");
  });

  it("mock registry is unchanged when ALLOW_MOCK_PUBLISH is set", async () => {
    const h = new Harness();
    h.tokenConnected = false;
    h.seedDueTarget();
    vi.stubGlobal("fetch", h.fetchImpl);
    const report = await runOnce({ ...ENV, ALLOW_MOCK_PUBLISH: "true" }, false);
    expect(report.published).toBe(1);
    expect(report.skipped).toBe(0);
  });

  it("drains a due queue before building the registry, so its item publishes in the same run", async () => {
    const h = new Harness();
    h.queueSeeded = true;
    h.seedDueTarget();
    vi.stubGlobal("fetch", h.fetchImpl);
    const report = await runOnce(ENV, false);
    // The queue drain ran before the due peek, so the YouTube
    // provider was registered for the queue-activated post and the
    // item published in this same run — not a minute later.
    expect(report.queues?.activated).toHaveLength(1);
    expect(report.queues?.activated[0]?.postId).toBe("post_1");
    expect(report.published).toBe(1);
    expect(h.targets.get("target_1")!.status).toBe("published");
    // The queue advanced: claim + next-run PATCH both hit the API.
    expect(
      h.requests.filter((r) => r.url.includes("/rest/v1/queues?id=eq.q_1") && r.method === "PATCH"),
    ).toHaveLength(2);
    expect(
      h.requests.some((r) => r.url.includes("/rest/v1/queue_items?id=eq.qi_1")),
    ).toBe(true);
  });
});

describe("Worker fetch — POST /oauth/youtube/callback", () => {
  it("exchanges the code and returns the channel (no token in the response)", async () => {
    const h = new Harness();
    vi.stubGlobal("fetch", h.fetchImpl);
    const req = new Request("https://worker.test/oauth/youtube/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer good-jwt",
      },
      body: JSON.stringify({ code: "good-code", workspaceId: "ws_1" }),
    });
    const res = await worker.fetch(req, ENV);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.channelId).toBe("ch_1");
    expect(body.channelTitle).toBe("Test Channel");
    expect(JSON.stringify(body)).not.toContain("yt-refresh");
  });

  it("rejects a bad session (401) and a bad body (400)", async () => {
    const h = new Harness();
    vi.stubGlobal("fetch", h.fetchImpl);
    const badJwt = new Request("https://worker.test/oauth/youtube/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer bad" },
      body: JSON.stringify({ code: "good-code", workspaceId: "ws_1" }),
    });
    expect((await worker.fetch(badJwt, ENV)).status).toBe(401);
    const badBody = new Request("https://worker.test/oauth/youtube/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: "ws_1" }),
    });
    expect((await worker.fetch(badBody, ENV)).status).toBe(400);
  });
});

describe("Worker fetch — CORS (YouTube callback, bug 2026-11-30)", () => {
  const PROD_ORIGIN = "https://social-hub-murex-psi.vercel.app";

  it("answers the browser preflight OPTIONS for the app origin", async () => {
    const req = new Request("https://worker.test/oauth/youtube/callback", {
      method: "OPTIONS",
      headers: {
        Origin: PROD_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type, Authorization",
      },
    });
    const res = await worker.fetch(req, ENV);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(PROD_ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  });

  it("does not reflect an unknown origin in the preflight", async () => {
    const req = new Request("https://worker.test/oauth/youtube/callback", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.invalid" },
    });
    const res = await worker.fetch(req, ENV);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("attaches Access-Control-Allow-Origin to the callback POST response", async () => {
    const h = new Harness();
    vi.stubGlobal("fetch", h.fetchImpl);
    const req = new Request("https://worker.test/oauth/youtube/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer good-jwt",
        Origin: PROD_ORIGIN,
      },
      body: JSON.stringify({ code: "good-code", workspaceId: "ws_1" }),
    });
    const res = await worker.fetch(req, ENV);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(PROD_ORIGIN);
    expect(res.headers.get("Vary")).toBe("Origin");
  });

  it("sends no Access-Control-Allow-Origin to an unknown origin", async () => {
    const h = new Harness();
    vi.stubGlobal("fetch", h.fetchImpl);
    const req = new Request("https://worker.test/oauth/youtube/callback", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer good-jwt",
        Origin: "https://evil.example.invalid",
      },
      body: JSON.stringify({ code: "good-code", workspaceId: "ws_1" }),
    });
    const res = await worker.fetch(req, ENV);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
