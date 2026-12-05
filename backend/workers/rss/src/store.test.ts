// SupabaseRssStore tests (FIX 2 — RSS worker latent bug).
// posts.created_by is NOT NULL with no default, so createPost must
// resolve the workspace owner (workspaces.created_by) and include it
// in the posts insert. All network calls are mocked — no Supabase
// is touched. Same stubFetch style as the scheduler's
// youtubeOAuth.test.ts.
import { describe, expect, it, vi, afterEach } from "vitest";
import { SupabaseRssStore } from "./store";
import type { RssDraft, RssFeedConfig } from "@social-hub/core";

const SUPABASE_URL = "https://test.supabase.co";

interface RecordedRequest {
  url: string;
  method: string;
  body?: string;
}

function jsonResponse(status: number, body: unknown) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  };
}

interface StubOptions {
  /** Rows returned for the workspaces created_by lookup. */
  workspaceRows?: { created_by: string | null }[];
  /** Rows returned for the rss_feeds workspace_id lookup. */
  feedRows?: { workspace_id: string }[];
  /** Rows returned for the social_accounts lookup. */
  accountRows?: { id: string; provider: string }[];
}

function stubFetch(options: StubOptions = {}) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : undefined;
    requests.push({ url: input, method, body });

    if (input.includes("/rest/v1/rss_feeds?select=workspace_id")) {
      return jsonResponse(200, options.feedRows ?? [{ workspace_id: "ws_1" }]);
    }
    if (input.includes("/rest/v1/workspaces?select=created_by")) {
      return jsonResponse(200, options.workspaceRows ?? [{ created_by: "owner_1" }]);
    }
    if (input.includes("/rest/v1/social_accounts?")) {
      return jsonResponse(200, options.accountRows ?? [{ id: "acc_1", provider: "facebook" }]);
    }
    if (input.includes("/rest/v1/posts") && method === "POST") {
      return jsonResponse(201, [{ id: "post_1" }]);
    }
    if (input.includes("/rest/v1/post_targets") && method === "POST") {
      return jsonResponse(201, []);
    }
    return jsonResponse(404, { error: "not mocked" });
  };
  return { fetchImpl, requests };
}

const FEED: RssFeedConfig = {
  id: "feed_1",
  url: "https://example.com/feed.xml",
  template: "{title} {link}",
  frequency: "daily",
  platforms: ["facebook"],
  mode: "draft",
};

const DRAFT: RssDraft = {
  guid: "g1",
  title: "First",
  body: "First https://example.com/1",
  link: "https://example.com/1",
  platforms: ["facebook"],
  scheduledAt: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SupabaseRssStore.createPost", () => {
  it("includes created_by from the workspace owner in the posts insert", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = new SupabaseRssStore(SUPABASE_URL, "service-key");

    const postId = await store.createPost(DRAFT, FEED);
    expect(typeof postId).toBe("string");
    expect(postId.length).toBeGreaterThan(0);

    const postInsert = requests.find(
      (r) => r.url.endsWith("/rest/v1/posts") && r.method === "POST",
    );
    expect(postInsert).toBeDefined();
    const body = JSON.parse(postInsert?.body ?? "{}") as Record<string, unknown>;
    // The fix: the workspace owner's id, not a missing column.
    expect(body.created_by).toBe("owner_1");
    // The rest of the insert is unchanged.
    expect(body.id).toBe(postId);
    expect(body.workspace_id).toBe("ws_1");
    expect(body.body).toBe("First https://example.com/1");
    expect(body.media).toEqual([]);
    expect(body.status).toBe("draft");
    expect(body.scheduled_at).toBeNull();
  });

  it("looks up the workspace owner for the feed's workspace", async () => {
    const { fetchImpl, requests } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const store = new SupabaseRssStore(SUPABASE_URL, "service-key");

    await store.createPost(DRAFT, FEED);

    const lookup = requests.find((r) => r.url.includes("/rest/v1/workspaces?"));
    expect(lookup).toBeDefined();
    expect(lookup?.url).toBe(
      `${SUPABASE_URL}/rest/v1/workspaces?select=created_by&id=eq.ws_1&limit=1`,
    );
    expect(lookup?.method).toBe("GET");
    // The lookup happens before the posts insert.
    const postIndex = requests.findIndex((r) => r.url.endsWith("/rest/v1/posts"));
    const lookupIndex = requests.findIndex((r) => r.url.includes("/rest/v1/workspaces?"));
    expect(lookupIndex).toBeGreaterThanOrEqual(0);
    expect(lookupIndex).toBeLessThan(postIndex);
  });

  it("throws a clear error naming the feed and workspace when the workspace has no created_by", async () => {
    const { fetchImpl, requests } = stubFetch({ workspaceRows: [{ created_by: null }] });
    vi.stubGlobal("fetch", fetchImpl);
    const store = new SupabaseRssStore(SUPABASE_URL, "service-key");

    await expect(store.createPost(DRAFT, FEED)).rejects.toThrow(
      /RSS feed feed_1.*workspace ws_1.*no created_by/,
    );
    // No posts insert was attempted.
    expect(requests.some((r) => r.url.endsWith("/rest/v1/posts"))).toBe(false);
  });

  it("throws a clear error when the workspace lookup returns no row", async () => {
    const { fetchImpl } = stubFetch({ workspaceRows: [] });
    vi.stubGlobal("fetch", fetchImpl);
    const store = new SupabaseRssStore(SUPABASE_URL, "service-key");

    await expect(store.createPost(DRAFT, FEED)).rejects.toThrow(/feed_1/);
    await expect(store.createPost(DRAFT, FEED)).rejects.toThrow(/ws_1/);
  });
});
