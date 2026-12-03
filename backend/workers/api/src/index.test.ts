// REST API Worker endpoint tests — Phase 11.
//
// Every endpoint incl. auth failures (401), scope enforcement (403),
// validation (400), not-found (404) and rate limiting (429).
// The Supabase store is replaced by an in-memory fake; the key
// lookup is a hash map built with the real hashApiKey. No network,
// no Supabase project, nothing is published.
import { describe, expect, it, beforeEach } from "vitest";
import { createHandler, type ApiDeps } from "./index";
import { hashApiKey, type ApiKeyRow } from "./auth";
import { KeyRateLimiter } from "./ratelimit";
import type { ApiAccount, ApiMetricRow, ApiPost, ApiStore } from "./supabaseStore";

const BASE = "https://social-hub-api.test.workers.dev";
const NOW = new Date("2026-12-03T10:00:00.000Z");
const FUTURE = "2026-12-04T10:00:00.000Z";
const PAST = "2026-12-02T10:00:00.000Z";

const FULL_KEY = `shub_${"k".repeat(43)}`;
const READ_KEY = `shub_${"r".repeat(43)}`;
const WRITE_KEY = `shub_${"w".repeat(43)}`;
const REVOKED_KEY = `shub_${"x".repeat(43)}`;
const UNKNOWN_KEY = `shub_${"u".repeat(43)}`;

class FakeStore implements ApiStore {
  posts = new Map<string, ApiPost>();
  accounts: ApiAccount[] = [
    { id: "acc-yt", provider: "youtube", display_name: "Channel", status: "active" },
    { id: "acc-fb", provider: "facebook", display_name: "Page", status: "active" },
  ];
  metrics: ApiMetricRow[] = [
    { post_id: "post-1", provider: "youtube", reach: 10, impressions: 20, likes: 2, comments: 1, shares: 0, fetched_at: "2026-12-02T02:00:00.000Z" },
    { post_id: "post-1", provider: "youtube", reach: 15, impressions: 30, likes: 3, comments: 1, shares: 1, fetched_at: "2026-12-03T02:00:00.000Z" },
  ];
  private n = 0;

  async listAccounts(workspaceId: string): Promise<ApiAccount[]> {
    void workspaceId;
    return this.accounts.map((a) => ({ ...a }));
  }

  async createDraft(workspaceId: string, body: string, platforms: string[]): Promise<ApiPost> {
    void workspaceId;
    this.n += 1;
    const post: ApiPost = {
      id: `post-${this.n}`,
      body,
      platforms: [...platforms],
      status: "draft",
      scheduled_at: null,
      created_at: NOW.toISOString(),
    };
    this.posts.set(post.id, post);
    return { ...post };
  }

  async getPost(workspaceId: string, postId: string): Promise<ApiPost | null> {
    void workspaceId;
    const p = this.posts.get(postId);
    return p ? { ...p } : null;
  }

  async schedulePost(workspaceId: string, postId: string, scheduledAt: string): Promise<ApiPost> {
    void workspaceId;
    const p = this.posts.get(postId);
    if (!p) throw new Error("no such post");
    const updated: ApiPost = { ...p, status: "scheduled", scheduled_at: scheduledAt };
    this.posts.set(postId, updated);
    return { ...updated };
  }

  async listScheduled(workspaceId: string): Promise<ApiPost[]> {
    void workspaceId;
    return [...this.posts.values()]
      .filter((p) => p.status === "scheduled")
      .map((p) => ({ ...p }));
  }

  async listMetrics(workspaceId: string, postId?: string): Promise<ApiMetricRow[]> {
    void workspaceId;
    return this.metrics
      .filter((m) => !postId || m.post_id === postId)
      .map((m) => ({ ...m }));
  }

  async publishNow(workspaceId: string, postId: string, nowIso: string): Promise<ApiPost> {
    void workspaceId;
    const p = this.posts.get(postId);
    if (!p) throw new Error("no such post");
    const updated: ApiPost = { ...p, status: "scheduled", scheduled_at: nowIso };
    this.posts.set(postId, updated);
    return { ...updated };
  }
}

async function buildDeps(store: FakeStore, limiter?: KeyRateLimiter): Promise<ApiDeps> {
  const byHash = new Map<string, ApiKeyRow>();
  const rows: [string, ApiKeyRow][] = [
    [FULL_KEY, { id: "key-full", workspace_id: "ws-1", scopes: ["read:posts", "write:posts", "publish", "analytics"], revoked_at: null }],
    [READ_KEY, { id: "key-read", workspace_id: "ws-1", scopes: ["read:posts"], revoked_at: null }],
    [WRITE_KEY, { id: "key-write", workspace_id: "ws-1", scopes: ["write:posts"], revoked_at: null }],
    [REVOKED_KEY, { id: "key-revoked", workspace_id: "ws-1", scopes: ["read:posts", "write:posts", "publish", "analytics"], revoked_at: "2026-12-03T00:00:00.000Z" }],
  ];
  for (const [value, row] of rows) byHash.set(await hashApiKey(value), row);
  return {
    store,
    limiter: limiter ?? new KeyRateLimiter(),
    now: () => NOW,
    lookupKey: async (hash) => byHash.get(hash) ?? null,
  };
}

function req(
  path: string,
  init: { method?: string; key?: string; body?: unknown } = {},
): Request {
  const headers: Record<string, string> = {};
  if (init.key) headers.Authorization = `Bearer ${init.key}`;
  return new Request(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function call(
  handler: (request: Request) => Promise<Response>,
  request: Request,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await handler(request);
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { _raw: text };
  }
  return { status: res.status, body };
}

describe("health", () => {
  it("GET / and /health answer without auth", async () => {
    const store = new FakeStore();
    const handler = createHandler(await buildDeps(store));
    for (const path of ["/", "/health"]) {
      const { status, body } = await call(handler, req(path));
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.service).toBe("social-hub-api");
    }
  });

  it("unknown routes are 404 JSON", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(handler, req("/nope"));
    expect(status).toBe(404);
    expect(body.code).toBe("not_found");
  });
});

describe("auth", () => {
  it("401 without a key, with a malformed key, with an unknown key, and with a revoked key", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const cases = [
      req("/v1/accounts"),
      req("/v1/accounts", { key: "not-a-key" }),
      req("/v1/accounts", { key: UNKNOWN_KEY }),
      req("/v1/accounts", { key: REVOKED_KEY }),
    ];
    for (const request of cases) {
      const { status, body } = await call(handler, request);
      expect(status).toBe(401);
      expect(body.code).toBe("unauthorized");
    }
  });

  it("403 when the key lacks the endpoint scope", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    // write-only key cannot list accounts (read:posts)
    const { status, body } = await call(handler, req("/v1/accounts", { key: WRITE_KEY }));
    expect(status).toBe(403);
    expect(body.code).toBe("forbidden");
    // read-only key cannot read metrics (analytics)
    const m = await call(handler, req("/v1/metrics", { key: READ_KEY }));
    expect(m.status).toBe(403);
    expect(m.body.code).toBe("forbidden");
  });

  it("429 when a key exceeds its per-minute limit", async () => {
    const limiter = new KeyRateLimiter(2, 60_000);
    const handler = createHandler(await buildDeps(new FakeStore(), limiter));
    expect((await call(handler, req("/v1/accounts", { key: FULL_KEY }))).status).toBe(200);
    expect((await call(handler, req("/v1/accounts", { key: FULL_KEY }))).status).toBe(200);
    const third = await handler(req("/v1/accounts", { key: FULL_KEY }));
    expect(third.status).toBe(429);
    expect(third.headers.get("Retry-After")).toBeTruthy();
    const body = (await third.json()) as Record<string, unknown>;
    expect(body.code).toBe("rate_limited");
  });
});

describe("GET /v1/accounts", () => {
  it("lists connected accounts for the key's workspace", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(handler, req("/v1/accounts", { key: READ_KEY }));
    expect(status).toBe(200);
    const accounts = body.accounts as ApiAccount[];
    expect(accounts).toHaveLength(2);
    expect(accounts.map((a) => a.provider)).toContain("youtube");
  });

  it("405 for the wrong method", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status } = await call(handler, req("/v1/accounts", { method: "DELETE", key: FULL_KEY }));
    expect(status).toBe(405);
  });
});

describe("POST /v1/drafts (mirror of MCP create_draft)", () => {
  it("creates a draft and returns 201", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "Hello", platforms: ["youtube"] } }),
    );
    expect(status).toBe(201);
    const draft = body.draft as ApiPost;
    expect(draft.status).toBe("draft");
    expect(draft.body).toBe("Hello");
    expect(draft.platforms).toEqual(["youtube"]);
  });

  it("400 without a body, with a bad platform, and with invalid JSON", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const noBody = await call(handler, req("/v1/drafts", { method: "POST", key: FULL_KEY, body: {} }));
    expect(noBody.status).toBe(400);
    const badPlatform = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "x", platforms: ["myspace"] } }),
    );
    expect(badPlatform.status).toBe(400);
    const badJson = new Request(`${BASE}/v1/drafts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${FULL_KEY}` },
      body: "{not json",
    });
    expect((await call(handler, badJson)).status).toBe(400);
  });
});

describe("POST /v1/posts (mirror of MCP schedule_post)", () => {
  it("schedules an existing draft", async () => {
    const store = new FakeStore();
    const handler = createHandler(await buildDeps(store));
    const created = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "Hi" } }),
    );
    const draft = created.body.draft as ApiPost;
    const { status, body } = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { draftId: draft.id, scheduledAt: FUTURE } }),
    );
    expect(status).toBe(200);
    expect((body.post as ApiPost).status).toBe("scheduled");
    expect((body.post as ApiPost).scheduled_at).toBe(new Date(FUTURE).toISOString());
  });

  it("schedules a new post from a body", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { body: "New", scheduledAt: FUTURE } }),
    );
    expect(status).toBe(200);
    expect((body.post as ApiPost).status).toBe("scheduled");
  });

  it("400 for a past time, an unknown draft, and neither draftId nor body", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const past = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { body: "x", scheduledAt: PAST } }),
    );
    expect(past.status).toBe(400);
    const unknown = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { draftId: "nope", scheduledAt: FUTURE } }),
    );
    expect(unknown.status).toBe(400);
    const neither = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { scheduledAt: FUTURE } }),
    );
    expect(neither.status).toBe(400);
  });
});

describe("GET /v1/posts/scheduled (mirror of MCP list_scheduled)", () => {
  it("lists only scheduled posts", async () => {
    const store = new FakeStore();
    const handler = createHandler(await buildDeps(store));
    await call(handler, req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "draft only" } }));
    const scheduled = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { body: "soon", scheduledAt: FUTURE } }),
    );
    const { status, body } = await call(handler, req("/v1/posts/scheduled", { key: READ_KEY }));
    expect(status).toBe(200);
    const posts = body.posts as ApiPost[];
    expect(posts).toHaveLength(1);
    expect(posts[0]?.id).toBe((scheduled.body.post as ApiPost).id);
  });
});

describe("GET /v1/metrics (mirror of MCP get_metrics)", () => {
  it("aggregates the latest snapshot rows", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(handler, req("/v1/metrics", { key: FULL_KEY }));
    expect(status).toBe(200);
    const metrics = body.metrics as { posts: number; reach: number; engagement: number; rows: ApiMetricRow[] };
    // FakeStore returns both snapshots; the handler sums what the
    // store returns (the real store dedupes to latest per post).
    expect(metrics.posts).toBe(1);
    expect(metrics.reach).toBe(25);
    expect(metrics.engagement).toBe(3 + 1 + 1 + 2 + 1 + 0);
    expect(metrics.rows).toHaveLength(2);
  });

  it("filters by ?postId=", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status, body } = await call(handler, req("/v1/metrics?postId=post-1", { key: FULL_KEY }));
    expect(status).toBe(200);
    expect(((body.metrics as { rows: ApiMetricRow[] }).rows)).toHaveLength(2);
    const empty = await call(handler, req("/v1/metrics?postId=other", { key: FULL_KEY }));
    expect(((empty.body.metrics as { rows: ApiMetricRow[] }).rows)).toHaveLength(0);
  });
});

describe("POST /v1/posts/:id/reschedule (mirror of MCP reschedule)", () => {
  it("moves a scheduled post", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const created = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { body: "move me", scheduledAt: FUTURE } }),
    );
    const id = (created.body.post as ApiPost).id;
    const { status, body } = await call(
      handler,
      req(`/v1/posts/${id}/reschedule`, { method: "POST", key: FULL_KEY, body: { scheduledAt: "2026-12-05T10:00:00.000Z" } }),
    );
    expect(status).toBe(200);
    expect((body.post as ApiPost).scheduled_at).toBe("2026-12-05T10:00:00.000Z");
  });

  it("404 for a draft (not scheduled) or an unknown id; 400 for a past time", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const draft = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "draft" } }),
    );
    const draftId = (draft.body.draft as ApiPost).id;
    const notScheduled = await call(
      handler,
      req(`/v1/posts/${draftId}/reschedule`, { method: "POST", key: FULL_KEY, body: { scheduledAt: FUTURE } }),
    );
    expect(notScheduled.status).toBe(404);
    const unknown = await call(
      handler,
      req("/v1/posts/nope/reschedule", { method: "POST", key: FULL_KEY, body: { scheduledAt: FUTURE } }),
    );
    expect(unknown.status).toBe(404);
    const created = await call(
      handler,
      req("/v1/posts", { method: "POST", key: FULL_KEY, body: { body: "x", scheduledAt: FUTURE } }),
    );
    const id = (created.body.post as ApiPost).id;
    const past = await call(
      handler,
      req(`/v1/posts/${id}/reschedule`, { method: "POST", key: FULL_KEY, body: { scheduledAt: PAST } }),
    );
    expect(past.status).toBe(400);
  });
});

describe("POST /v1/posts/:id/publish-now (mirror of MCP publish_now)", () => {
  it("refuses without { confirm: true } and hands off with it", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const draft = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "go live" } }),
    );
    const id = (draft.body.draft as ApiPost).id;
    const refused = await call(
      handler,
      req(`/v1/posts/${id}/publish-now`, { method: "POST", key: FULL_KEY, body: {} }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("validation");
    const { status, body } = await call(
      handler,
      req(`/v1/posts/${id}/publish-now`, { method: "POST", key: FULL_KEY, body: { confirm: true } }),
    );
    expect(status).toBe(200);
    const post = body.post as ApiPost & { handedOff: boolean; note: string };
    expect(post.handedOff).toBe(true);
    expect(post.scheduled_at).toBe(NOW.toISOString());
    expect(post.note).toContain("scheduler");
  });

  it("403 when the key lacks the publish scope", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const draft = await call(
      handler,
      req("/v1/drafts", { method: "POST", key: FULL_KEY, body: { body: "x" } }),
    );
    const id = (draft.body.draft as ApiPost).id;
    const { status, body } = await call(
      handler,
      req(`/v1/posts/${id}/publish-now`, { method: "POST", key: WRITE_KEY, body: { confirm: true } }),
    );
    expect(status).toBe(403);
    expect(body.code).toBe("forbidden");
  });

  it("404 for an unknown id", async () => {
    const handler = createHandler(await buildDeps(new FakeStore()));
    const { status } = await call(
      handler,
      req("/v1/posts/nope/publish-now", { method: "POST", key: FULL_KEY, body: { confirm: true } }),
    );
    expect(status).toBe(404);
  });
});
