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
