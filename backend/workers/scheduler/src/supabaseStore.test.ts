// SupabaseStore tests: media URL resolution + youtube_privacy
// passthrough (bugs 2026-12-01). The store talks to Supabase REST
// with the service key; all network is mocked with a global fetch stub.
import { describe, expect, it, vi, afterEach } from "vitest";
import { SupabaseStore, publicMediaUrl, resolveMediaItem } from "./supabaseStore";

const SUPABASE_URL = "https://test.supabase.co";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/** Stub fetch to answer the REST calls listDue / listPausedWorkspaceIds make. */
function stubRest(posts: unknown[], targets: unknown[], paused: unknown[] = []) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string) => {
      calls.push(url);
      if (url.includes("/rest/v1/posts?")) return jsonResponse(200, posts);
      if (url.includes("/rest/v1/post_targets?")) return jsonResponse(200, targets);
      if (url.includes("/rest/v1/workspaces?")) return jsonResponse(200, paused);
      return jsonResponse(404, { message: "not mocked" });
    },
  );
  return calls;
}

const TARGET = {
  id: "target_1",
  post_id: "post_1",
  social_account_id: "acc_1",
  status: "pending",
  locked_at: null,
  social_accounts: { provider: "youtube" },
};

describe("publicMediaUrl / resolveMediaItem", () => {
  it("builds the public storage URL from a storage path", () => {
    expect(publicMediaUrl(SUPABASE_URL, "media_1_clip.mp4")).toBe(
      "https://test.supabase.co/storage/v1/object/public/media/media_1_clip.mp4",
    );
  });

  it("keeps an explicit url and drops items with neither url nor storagePath", () => {
    expect(
      resolveMediaItem(SUPABASE_URL, { url: "https://cdn.example/v.mp4", kind: "video" }),
    ).toEqual({ url: "https://cdn.example/v.mp4", kind: "video", altText: undefined });
    expect(
      resolveMediaItem(SUPABASE_URL, { kind: "video", storagePath: "media_1_clip.mp4" }),
    ).toEqual({
      url: "https://test.supabase.co/storage/v1/object/public/media/media_1_clip.mp4",
      kind: "video",
      altText: undefined,
    });
    expect(resolveMediaItem(SUPABASE_URL, { kind: "video" })).toBeNull();
  });
});

describe("SupabaseStore.listDueEvergreen / requeueEvergreen (Phase 11)", () => {
  type Call = { method: string; url: string; body: string };
  function stubEvergreen(posts: unknown[], workspaces: unknown[], targets: unknown[]) {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method ?? "GET",
          url,
          body: typeof init?.body === "string" ? init.body : "",
        });
        if (url.includes("/rest/v1/posts?")) return jsonResponse(200, posts);
        if (url.includes("/rest/v1/workspaces?")) return jsonResponse(200, workspaces);
        if (url.includes("/rest/v1/post_targets?") && (init?.method ?? "GET") === "GET") {
          return jsonResponse(200, targets);
        }
        // PATCH re-queue calls return the updated rows (unused).
        return jsonResponse(200, [{}]);
      },
    );
    return calls;
  }

  const DUE_POST = {
    id: "post_due",
    workspace_id: "ws_1",
    recycle_interval_days: 30,
    last_published_at: "2026-10-24T10:00:00.000Z", // 40 days before NOW
  };
  const FRESH_POST = {
    id: "post_fresh",
    workspace_id: "ws_1",
    recycle_interval_days: 30,
    last_published_at: "2026-11-23T10:00:00.000Z", // 10 days before NOW
  };
  const WS_PAUSED_POST = {
    id: "post_ws_paused",
    workspace_id: "ws_2",
    recycle_interval_days: 30,
    last_published_at: "2026-10-24T10:00:00.000Z",
  };
  const LEGACY_POST = {
    id: "post_legacy",
    workspace_id: "ws_1",
    recycle_interval_days: 7,
    last_published_at: null, // pre-migration row: fall back to targets
  };
  const NOW = "2026-12-03T10:00:00.000Z";

  it("returns only due posts: skips fresh, workspace-paused, and failed-target posts", async () => {
    stubEvergreen(
      [DUE_POST, FRESH_POST, WS_PAUSED_POST, LEGACY_POST],
      [
        { id: "ws_1", evergreen_paused: false },
        { id: "ws_2", evergreen_paused: true },
      ],
      [
        { post_id: "post_due", status: "published", published_at: "2026-10-24T10:00:00.000Z" },
        { post_id: "post_fresh", status: "published", published_at: "2026-11-23T10:00:00.000Z" },
        { post_id: "post_ws_paused", status: "published", published_at: "2026-10-24T10:00:00.000Z" },
        // Legacy post: no last_published_at on the post, but its target
        // published 10 days ago with a 7-day interval -> due.
        { post_id: "post_legacy", status: "published", published_at: "2026-11-23T10:00:00.000Z" },
      ],
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    const due = await store.listDueEvergreen(NOW);
    expect(due.map((d) => d.postId).sort()).toEqual(["post_due", "post_legacy"]);
    expect(due.find((d) => d.postId === "post_due")?.nextRecycleAt).toBe(
      "2026-11-23T10:00:00.000Z",
    );
    expect(due.find((d) => d.postId === "post_legacy")?.lastPublishedAt).toBe(
      "2026-11-23T10:00:00.000Z",
    );
  });

  it("skips a post whose targets are not all published", async () => {
    stubEvergreen(
      [DUE_POST],
      [{ id: "ws_1", evergreen_paused: false }],
      [
        { post_id: "post_due", status: "published", published_at: "2026-10-24T10:00:00.000Z" },
        { post_id: "post_due", status: "failed", published_at: null },
      ],
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    expect(await store.listDueEvergreen(NOW)).toEqual([]);
  });

  it("requeueEvergreen resets targets to pending and the post to scheduled", async () => {
    const calls = stubEvergreen([], [], []);
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await store.requeueEvergreen("post_due", NOW);
    expect(calls).toHaveLength(2);
    const [targetsCall, postCall] = calls;
    expect(targetsCall?.method).toBe("PATCH");
    expect(targetsCall?.url).toContain("post_targets?post_id=eq.post_due&status=eq.published");
    expect(JSON.parse(targetsCall?.body ?? "{}").status).toBe("pending");
    expect(postCall?.method).toBe("PATCH");
    expect(postCall?.url).toContain("posts?id=eq.post_due");
    expect(JSON.parse(postCall?.body ?? "{}")).toEqual({
      status: "scheduled",
      scheduled_at: NOW,
    });
  });

  it("markPostPublished stamps last_published_at", async () => {
    const calls = stubEvergreen([], [], []);
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await store.markPostPublished("post_due", NOW);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      status: "published",
      last_published_at: NOW,
    });
  });
});

describe("SupabaseStore.listDue", () => {
  it("resolves a storagePath-only video to its public URL and passes youtube_privacy through", async () => {
    const calls = stubRest(
      [
        {
          id: "post_1",
          workspace_id: "ws_1",
          body: "My video",
          media: [{ kind: "video", storagePath: "media_1_clip.mp4" }],
          scheduled_at: "2026-12-01T00:00:00.000Z",
          youtube_privacy: "private",
        },
      ],
      [TARGET],
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    const due = await store.listDue("2026-12-01T01:00:00.000Z");
    expect(due).toHaveLength(1);
    // Kill switch (Phase 11): listDue must carry the workspace id so
    // runScheduler can skip a paused workspace.
    expect(due[0]?.workspaceId).toBe("ws_1");
    // The posts query must ask for workspace_id and youtube_privacy.
    expect(calls[0]).toContain("workspace_id");
    expect(calls[0]).toContain("youtube_privacy");
    expect(due[0]?.media).toEqual([
      {
        url: "https://test.supabase.co/storage/v1/object/public/media/media_1_clip.mp4",
        kind: "video",
        altText: undefined,
      },
    ]);
    expect(due[0]?.youtubePrivacy).toBe("private");
    // The posts query must ask for youtube_privacy.
    expect(calls[0]).toContain("youtube_privacy");
  });

  it("keeps an explicit media url and maps a null youtube_privacy to no choice", async () => {
    stubRest(
      [
        {
          id: "post_1",
          body: "My video",
          media: [{ url: "https://cdn.example/v.mp4", kind: "video" }],
          scheduled_at: "2026-12-01T00:00:00.000Z",
          youtube_privacy: null,
        },
      ],
      [TARGET],
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    const due = await store.listDue("2026-12-01T01:00:00.000Z");
    expect(due[0]?.media).toEqual([
      { url: "https://cdn.example/v.mp4", kind: "video", altText: undefined },
    ]);
    expect(due[0]?.youtubePrivacy).toBeUndefined();
  });

  it("drops media items with no url and no storagePath", async () => {
    stubRest(
      [
        {
          id: "post_1",
          body: "My video",
          media: [{ kind: "video" }],
          scheduled_at: "2026-12-01T00:00:00.000Z",
          youtube_privacy: "bogus-value",
        },
      ],
      [TARGET],
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    const due = await store.listDue("2026-12-01T01:00:00.000Z");
    expect(due[0]?.media).toBeUndefined();
    // An invalid stored value is treated as no choice, never passed on.
    expect(due[0]?.youtubePrivacy).toBeUndefined();
  });
});

describe("SupabaseStore.listPausedWorkspaceIds (Phase 11 kill switch)", () => {
  it("returns the ids of workspaces with publishing_paused = true", async () => {
    const calls = stubRest([], [], [{ id: "ws_paused" }, { id: "ws_also_paused" }]);
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    const paused = await store.listPausedWorkspaceIds();
    expect(paused).toEqual(["ws_paused", "ws_also_paused"]);
    expect(calls[0]).toContain("/rest/v1/workspaces?");
    expect(calls[0]).toContain("publishing_paused=eq.true");
  });

  it("returns an empty list when no workspace is paused", async () => {
    stubRest([], [], []);
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await expect(store.listPausedWorkspaceIds()).resolves.toEqual([]);
  });
});

describe("SupabaseStore.markPublished without migration 0022", () => {
  type Call = { method: string; url: string; body: string };
  /** PATCH to post_targets fails with 400 while the body carries
   *  external_url (PostgREST: column does not exist pre-0022) and
   *  succeeds without it. */
  function stubMissingExternalUrl() {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method ?? "GET",
          url,
          body: typeof init?.body === "string" ? init.body : "",
        });
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
          string,
          unknown
        >;
        if ("external_url" in body) {
          return jsonResponse(400, { message: "Could not find the 'external_url' column" });
        }
        return jsonResponse(200, [{}]);
      },
    );
    return calls;
  }

  it("writes external_url when the column exists", async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method ?? "GET",
          url,
          body: typeof init?.body === "string" ? init.body : "",
        });
        return jsonResponse(200, [{}]);
      },
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await store.markPublished("target_1", "ext_1", "2026-12-05T10:00:00.000Z", "https://fb.example/1");
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
      status: "published",
      external_id: "ext_1",
      external_url: "https://fb.example/1",
    });
  });

  it("retries once without external_url when the column is missing, and still marks published", async () => {
    const calls = stubMissingExternalUrl();
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await store.markPublished("target_1", "ext_1", "2026-12-05T10:00:00.000Z", "https://fb.example/1");
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toHaveProperty("external_url");
    expect(JSON.parse(calls[1]?.body ?? "{}")).toMatchObject({
      status: "published",
      external_id: "ext_1",
    });
    expect(JSON.parse(calls[1]?.body ?? "{}")).not.toHaveProperty("external_url");
  });

  it("still throws on a real failure (retry without the url fails too)", async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method ?? "GET",
          url,
          body: typeof init?.body === "string" ? init.body : "",
        });
        return jsonResponse(400, { message: "permission denied" });
      },
    );
    const store = new SupabaseStore(SUPABASE_URL, "service-key");
    await expect(
      store.markPublished("target_1", "ext_1", "2026-12-05T10:00:00.000Z", "https://fb.example/1"),
    ).rejects.toThrow("Supabase REST 400");
    // First attempt (with url) + one retry (without url), then the error surfaces.
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1]?.body ?? "{}")).not.toHaveProperty("external_url");
  });
});
