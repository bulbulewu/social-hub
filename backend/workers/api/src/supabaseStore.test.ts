// SupabaseApiStore tests — Phase 11.
//
// The REST surface is stubbed (global fetch): the store must query
// the right paths, scope everything to the workspace, and never send
// a key value — only hashes. No network, no Supabase project.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { SupabaseApiStore } from "./supabaseStore";

const SUPABASE_URL = "https://test.supabase.co";

interface SeenRequest {
  url: string;
  method: string;
  body?: string;
}

function stubResponse(status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  };
}

/** Route table: substring match on the REST path -> canned rows. */
class FetchStub {
  readonly seen: SeenRequest[] = [];
  private routes: { match: string; body: unknown }[] = [];

  on(match: string, body: unknown): void {
    this.routes.push({ match, body });
  }

  handler = async (input: unknown, init?: RequestInit): Promise<unknown> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    this.seen.push({ url, method, body });
    for (const route of this.routes) {
      if (url.includes(route.match)) return stubResponse(200, route.body);
    }
    return stubResponse(404, { message: `no stub for ${url}` });
  };
}

let fetchStub: FetchStub;

beforeEach(() => {
  fetchStub = new FetchStub();
  vi.stubGlobal("fetch", fetchStub.handler);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function store(): SupabaseApiStore {
  return new SupabaseApiStore(SUPABASE_URL, "service-key");
}

describe("lookupKeyByHash", () => {
  it("returns the row for a hash and null when unknown", async () => {
    const row = { id: "key-1", workspace_id: "ws-1", scopes: ["read:posts"], revoked_at: null };
    fetchStub.on("api_keys?select=", [row]);
    const s = store();
    expect(await s.lookupKeyByHash("a".repeat(64))).toEqual(row);
    expect(fetchStub.seen[0]?.url).toContain(`key_hash=eq.${"a".repeat(64)}`);
    expect(fetchStub.seen[0]?.url).not.toContain("shub_");

    const stub2 = new FetchStub();
    stub2.on("api_keys?select=", []);
    vi.stubGlobal("fetch", stub2.handler);
    expect(await s.lookupKeyByHash("b".repeat(64))).toBeNull();
  });
});

describe("createDraft", () => {
  it("inserts the post, then targets for matching active accounts only", async () => {
    const post = { id: "post-1", body: "Hi", status: "draft", scheduled_at: null, created_at: "2026-12-03T00:00:00.000Z" };
    fetchStub.on("rest/v1/posts", [post]);
    fetchStub.on("social_accounts?select=id,provider", [
      { id: "acc-yt", provider: "youtube" },
    ]);
    fetchStub.on("post_targets?select=", [
      { id: "t-1", post_id: "post-1", social_account_id: "acc-yt" },
    ]);
    fetchStub.on("post_targets", []);
    const draft = await store().createDraft("ws-1", "Hi", ["youtube", "facebook"]);
    expect(draft.id).toBe("post-1");
    expect(draft.platforms).toEqual(["youtube"]);
    const insert = fetchStub.seen.find((r) => r.method === "POST" && r.url.endsWith("/rest/v1/posts"));
    expect(insert?.body).toContain('"workspace_id":"ws-1"');
    expect(insert?.body).toContain('"status":"draft"');
    const targets = fetchStub.seen.find((r) => r.method === "POST" && r.url.endsWith("/rest/v1/post_targets"));
    expect(targets?.body).toContain("acc-yt");
  });
});

describe("listScheduled", () => {
  it("maps targets back to platform names", async () => {
    const posts = [
      { id: "p-1", body: "a", status: "scheduled", scheduled_at: "2026-12-04T00:00:00.000Z", created_at: "2026-12-03T00:00:00.000Z" },
    ];
    fetchStub.on("posts?select=", posts);
    fetchStub.on("post_targets?select=", [
      { id: "t-1", post_id: "p-1", social_account_id: "acc-yt" },
    ]);
    fetchStub.on("social_accounts?select=id,provider", [
      { id: "acc-yt", provider: "youtube" },
    ]);
    const rows = await store().listScheduled("ws-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.platforms).toEqual(["youtube"]);
    expect(fetchStub.seen[0]?.url).toContain("workspace_id=eq.ws-1");
    expect(fetchStub.seen[0]?.url).toContain("status=eq.scheduled");
  });
});

describe("listMetrics", () => {
  it("keeps only the latest snapshot per (post, provider)", async () => {
    fetchStub.on("metrics?select=", [
      { post_id: "p-1", provider: "youtube", reach: 15, impressions: 30, likes: 3, comments: 1, shares: 1, fetched_at: "2026-12-03T02:00:00.000Z" },
      { post_id: "p-1", provider: "youtube", reach: 10, impressions: 20, likes: 2, comments: 1, shares: 0, fetched_at: "2026-12-02T02:00:00.000Z" },
      { post_id: "p-2", provider: "facebook", reach: 5, impressions: 5, likes: 0, comments: 0, shares: 0, fetched_at: "2026-12-03T02:00:00.000Z" },
    ]);
    const rows = await store().listMetrics("ws-1");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.post_id === "p-1")?.reach).toBe(15);
  });

  it("filters by post when asked", async () => {
    fetchStub.on("metrics?select=", [
      { post_id: "p-1", provider: "youtube", reach: 1, impressions: 1, likes: 0, comments: 0, shares: 0, fetched_at: "2026-12-03T02:00:00.000Z" },
    ]);
    await store().listMetrics("ws-1", "p-1");
    expect(fetchStub.seen[0]?.url).toContain("post_id=eq.p-1");
  });
});

describe("touchKey", () => {
  it("never throws when the update fails", async () => {
    const failing = async (): Promise<unknown> => stubResponse(500, { message: "boom" });
    vi.stubGlobal("fetch", failing);
    await expect(store().touchKey("key-1")).resolves.toBeUndefined();
  });
});
