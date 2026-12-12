// Growth job tests (v0.2.7, Workstream B) — mocked, no keys.
// The nightly job fetches public stats via the Data API key, adds
// Analytics (owner token only, nulls stay null), writes a weekly
// snapshot, and drafts ONE promo post per unseen video — never twice.
import { describe, expect, it, vi } from "vitest";
import {
  computeStuckVideoIds,
  MAX_PROMO_DRAFTS_PER_RUN,
  runGrowthJob,
  type GrowthStore,
  type GrowthVideo,
  type LatestSnapshot,
  type NewSnapshot,
  type PromoDraft,
  type TrackedChannel,
} from "./growth";

const NOW = new Date("2026-12-05T02:00:00Z");
const API_KEY = "yt-api-key";

function isoDaysAgo(days: number): string {
  const d = new Date(NOW);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

function video(overrides: Partial<GrowthVideo> & { videoId: string }): GrowthVideo {
  return {
    title: `Video ${overrides.videoId}`,
    publishedAt: isoDaysAgo(10),
    thumbnailUrl: `https://i.ytimg.com/vi/${overrides.videoId}/maxresdefault.jpg`,
    url: `https://www.youtube.com/watch?v=${overrides.videoId}`,
    views: 1000,
    views28d: null,
    subsGained28d: null,
    promoDraftPostId: null,
    ...overrides,
  };
}

class MemoryStore implements GrowthStore {
  channels: TrackedChannel[] = [
    {
      id: "tc_1",
      workspaceId: "ws_1",
      channelId: "UCAAAA",
      handle: "@TestChannel",
      title: "Test Channel",
      thumbnailUrl: null,
      ownerAccountEmail: "owner@example.com",
      socialAccountId: "acc_yt",
      source: "connected",
    },
  ];
  snapshots: (NewSnapshot & { id: string })[] = [];
  seen = new Map<string, Set<string>>();
  /** When true, listTrackedChannels throws the PostgREST missing-table error. */
  tablesMissing = false;
  refreshToken: string | null = "refresh-token-1";
  ownerId: string | null = "user_owner";
  accounts: { id: string; provider: string }[] = [
    { id: "acc_fb", provider: "facebook" },
    { id: "acc_ig", provider: "instagram" },
    { id: "acc_tg", provider: "telegram" },
    { id: "acc_x", provider: "x" },
    { id: "acc_yt2", provider: "youtube" },
    { id: "acc_pin", provider: "pinterest" },
  ];
  posts: { id: string; workspaceId: string; createdBy: string; body: string; media: unknown; status: string; scheduledAt: unknown }[] = [];
  targets: { postId: string; socialAccountId: string }[] = [];
  failDraftFor = new Set<string>();

  async listTrackedChannels(): Promise<TrackedChannel[]> {
    if (this.tablesMissing) {
      throw new Error(
        'Supabase REST 404 on tracked_youtube_channels: {"code":"PGRST205","message":"Could not find the table \'public.tracked_youtube_channels\' in the schema cache"}',
      );
    }
    return this.channels;
  }
  async getLatestSnapshot(trackedChannelId: string): Promise<LatestSnapshot | null> {
    const rows = this.snapshots
      .filter((s) => s.trackedChannelId === trackedChannelId)
      .sort((a, b) => (a.snapshotDate < b.snapshotDate ? 1 : -1));
    const latest = rows[0];
    if (!latest) return null;
    return { id: latest.id, snapshotDate: latest.snapshotDate, promoDrafts: latest.promoDrafts };
  }
  async listSeenVideoIds(trackedChannelId: string): Promise<Set<string>> {
    return new Set(this.seen.get(trackedChannelId) ?? []);
  }
  async markSeen(trackedChannelId: string, videoIds: string[]): Promise<void> {
    const set = this.seen.get(trackedChannelId) ?? new Set<string>();
    for (const id of videoIds) set.add(id);
    this.seen.set(trackedChannelId, set);
  }
  async insertSnapshot(snapshot: NewSnapshot): Promise<string> {
    const id = `snap_${this.snapshots.length + 1}`;
    this.snapshots.push({ ...snapshot, id });
    return id;
  }
  async updateSnapshotPromoDrafts(snapshotId: string, promoDrafts: PromoDraft[]): Promise<void> {
    const snap = this.snapshots.find((s) => s.id === snapshotId);
    if (snap) snap.promoDrafts = promoDrafts;
  }
  async getOwnerRefreshToken(socialAccountId: string): Promise<string | null> {
    return socialAccountId === "acc_yt" ? this.refreshToken : null;
  }
  async listActiveAccounts(workspaceId: string): Promise<{ id: string; provider: string }[]> {
    return workspaceId === "ws_1" ? this.accounts : [];
  }
  async getWorkspaceOwnerId(workspaceId: string): Promise<string | null> {
    return workspaceId === "ws_1" ? this.ownerId : null;
  }
  async createDraftPost(input: {
    workspaceId: string;
    createdBy: string;
    body: string;
    media: { id: string; name: string; kind: string; size: number; url: string }[];
  }): Promise<string> {
    const videoId = input.body.match(/v=(\S+)/)?.[1] ?? "?";
    if (this.failDraftFor.has(videoId)) throw new Error("draft insert failed");
    const id = `post_${this.posts.length + 1}`;
    this.posts.push({
      id,
      workspaceId: input.workspaceId,
      createdBy: input.createdBy,
      body: input.body,
      media: input.media,
      status: "draft",
      scheduledAt: null,
    });
    return id;
  }
  async createPostTargets(postId: string, socialAccountIds: string[]): Promise<void> {
    for (const socialAccountId of socialAccountIds) {
      this.targets.push({ postId, socialAccountId });
    }
  }
}

/** Stub the YouTube Data API: channels.list + playlistItems + videos.list. */
function stubDataApi(videos: GrowthVideo[], channelOverrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string) => {
    calls.push(input);
    const url = new URL(input);
    if (url.pathname.endsWith("/channels")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              id: "UCAAAA",
              snippet: { title: "Test Channel", thumbnails: { high: { url: "https://example.com/thumb.jpg" } } },
              statistics: { subscriberCount: "1500", viewCount: "123456", videoCount: String(videos.length) },
              contentDetails: { relatedPlaylists: { uploads: "UUAAAA" } },
              ...channelOverrides,
            },
          ],
        }),
        text: async () => "",
      };
    }
    if (url.pathname.endsWith("/playlistItems")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: videos.map((v) => ({ snippet: { resourceId: { videoId: v.videoId } } })),
        }),
        text: async () => "",
      };
    }
    if (url.pathname.endsWith("/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: videos.map((v) => ({
            id: v.videoId,
            snippet: {
              title: v.title,
              publishedAt: v.publishedAt,
              thumbnails: { maxres: { url: v.thumbnailUrl } },
            },
            statistics: { viewCount: String(v.views) },
          })),
        }),
        text: async () => "",
      };
    }
    throw new Error(`unexpected Data API call: ${input}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function stubAnalytics(stats: Record<string, { views28d: number; subsGained28d: number }>, watchHours: number | null = 4000) {
  return {
    getWatchHours12m: async () => watchHours,
    getVideoStats28d: async (_token: string, ids: string[]) => {
      const map = new Map<string, { views28d: number; subsGained28d: number }>();
      for (const id of ids) {
        const s = stats[id];
        if (s) map.set(id, s);
      }
      return map;
    },
  };
}

describe("computeStuckVideoIds", () => {
  it("flags recent videos under 50% of the median views", () => {
    const videos = [
      video({ videoId: "v1", views: 1000 }),
      video({ videoId: "v2", views: 1200 }),
      video({ videoId: "v3", views: 900 }),
      video({ videoId: "v4", views: 100 }),
    ];
    expect(computeStuckVideoIds(videos, NOW)).toEqual(["v4"]);
  });
  it("needs at least 3 recent videos", () => {
    const videos = [video({ videoId: "v1", views: 1000 }), video({ videoId: "v2", views: 10 })];
    expect(computeStuckVideoIds(videos, NOW)).toEqual([]);
  });
  it("ignores videos older than 90 days", () => {
    const videos = [
      video({ videoId: "v1", views: 1000 }),
      video({ videoId: "v2", views: 1200 }),
      video({ videoId: "v3", views: 900 }),
      video({ videoId: "v_old", views: 5, publishedAt: isoDaysAgo(120) }),
    ];
    expect(computeStuckVideoIds(videos, NOW)).toEqual([]);
  });
});

describe("runGrowthJob", () => {
  it("first run: snapshot + one promo draft per unseen video, analytics filled", async () => {
    const store = new MemoryStore();
    const videos = [
      video({ videoId: "v1", views: 5000 }),
      video({ videoId: "v2", views: 3000 }),
      video({ videoId: "v3", views: 200 }),
    ];
    const { fetchImpl } = stubDataApi(videos);
    const analytics = stubAnalytics({
      v1: { views28d: 400, subsGained28d: 12 },
      v2: { views28d: 300, subsGained28d: 5 },
      v3: { views28d: 10, subsGained28d: 0 },
    });
    const report = await runGrowthJob({
      store,
      apiKey: API_KEY,
      clientId: "cid",
      clientSecret: "csecret",
      now: () => NOW,
      fetchImpl,
      analyticsFor: () => analytics,
      refreshAccessToken: async () => "access-token-1",
    });
    expect(report.failed).toBe(0);
    expect(report.snapshots).toBe(1);
    expect(report.drafts).toBe(3);
    expect(store.snapshots).toHaveLength(1);
    const snap = store.snapshots[0]!;
    expect(snap.snapshotDate).toBe("2026-12-05");
    expect(snap.subscribers).toBe(1500);
    expect(snap.totalViews).toBe(123456);
    expect(snap.watchHours12m).toBe(4000);
    expect(snap.subsGained28d).toBe(17);
    // Top video = most subs gained in 28d (v1), not most lifetime views.
    expect(snap.topVideoId).toBe("v1");
    // Median of [5000, 3000, 200] is 3000; v3 (200) < 1500 => stuck.
    expect(snap.stuckVideoIds).toEqual(["v3"]);
    expect(snap.videos).toHaveLength(3);
    expect(snap.videos[0]?.views28d).toBe(400);
    expect(snap.videos[0]?.subsGained28d).toBe(12);
    expect(snap.promoDrafts).toHaveLength(3);
    expect(snap.promoDrafts[0]?.targets).toEqual(["facebook", "instagram", "telegram", "x"]);
    // Draft posts: draft only, never scheduled, created_by = workspace owner.
    expect(store.posts).toHaveLength(3);
    expect(store.posts[0]?.status).toBe("draft");
    expect(store.posts[0]?.scheduledAt).toBeNull();
    expect(store.posts[0]?.createdBy).toBe("user_owner");
    expect(store.posts[0]?.body).toBe("Video v1\nhttps://www.youtube.com/watch?v=v1");
    expect(store.posts[0]?.media).toEqual([
      { id: "thumb-v1", name: "thumbnail.jpg", kind: "image", size: 0, url: videos[0]!.thumbnailUrl },
    ]);
    // Targets: only fb/ig/tg/x accounts (not youtube/pinterest).
    expect(store.targets).toHaveLength(3 * 4);
    // All videos marked seen.
    expect(store.seen.get("tc_1")).toEqual(new Set(["v1", "v2", "v3"]));
    expect(report.details[0]?.analytics).toBe(true);
  });

  it("second run within 6 days: no new snapshot, still drafts new videos into the latest snapshot", async () => {
    const store = new MemoryStore();
    const first = [video({ videoId: "v1", views: 5000 }), video({ videoId: "v2", views: 3000 })];
    const { fetchImpl: fetch1 } = stubDataApi(first);
    await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => NOW, fetchImpl: fetch1,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => "access-token-1",
    });
    expect(store.snapshots).toHaveLength(1);
    // One day later, one new video appears (v1/v2 already seen).
    const later = new Date("2026-12-06T02:00:00Z");
    const second = [...first, video({ videoId: "v3", views: 100 })];
    const { fetchImpl: fetch2 } = stubDataApi(second);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => later, fetchImpl: fetch2,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => "access-token-1",
    });
    expect(report.snapshots).toBe(0);
    expect(store.snapshots).toHaveLength(1);
    expect(report.drafts).toBe(1);
    expect(store.posts).toHaveLength(3);
    // The new draft is upserted into the latest snapshot's promo_drafts.
    expect(store.snapshots[0]?.promoDrafts.map((d) => d.videoId).sort()).toEqual(["v1", "v2", "v3"]);
    expect(store.seen.get("tc_1")).toEqual(new Set(["v1", "v2", "v3"]));
  });

  it("a video already seen never creates a second draft", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const run = () =>
      runGrowthJob({
        store, apiKey: API_KEY, now: () => NOW, fetchImpl,
        analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
      });
    await run();
    const report = await run();
    expect(report.drafts).toBe(0);
    expect(store.posts).toHaveLength(1);
  });

  it("snapshot is due again after 6 days", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const run = (now: Date) =>
      runGrowthJob({
        store, apiKey: API_KEY, now: () => now, fetchImpl,
        analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
      });
    await run(NOW);
    const report = await run(new Date("2026-12-12T02:00:00Z"));
    expect(report.snapshots).toBe(1);
    expect(store.snapshots).toHaveLength(2);
  });

  it("failed refresh degrades to public stats only — analytics null, run continues", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const analytics = stubAnalytics({ v1: { views28d: 10, subsGained28d: 1 } });
    const analyticsSpy = vi.fn(() => analytics);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => NOW, fetchImpl,
      analyticsFor: analyticsSpy,
      refreshAccessToken: async () => null,
    });
    expect(report.failed).toBe(0);
    expect(report.snapshots).toBe(1);
    expect(analyticsSpy).not.toHaveBeenCalled();
    const snap = store.snapshots[0]!;
    expect(snap.watchHours12m).toBeNull();
    expect(snap.subsGained28d).toBeNull();
    expect(snap.videos[0]?.views28d).toBeNull();
    // Top video falls back to most lifetime views.
    expect(snap.topVideoId).toBe("v1");
    expect(report.details[0]?.analytics).toBe(false);
  });

  it("tracked channel (no owner token): no analytics call, snapshot still written", async () => {
    const store = new MemoryStore();
    store.channels[0]!.socialAccountId = null;
    store.channels[0]!.source = "tracked";
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const analyticsSpy = vi.fn(() => stubAnalytics({}));
    const report = await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => NOW, fetchImpl,
      analyticsFor: analyticsSpy,
      refreshAccessToken: async () => "access-token-1",
    });
    expect(report.failed).toBe(0);
    expect(report.snapshots).toBe(1);
    expect(analyticsSpy).not.toHaveBeenCalled();
    expect(store.snapshots[0]?.watchHours12m).toBeNull();
  });

  it("marks videos seen even when draft creation fails, and never fails the run", async () => {
    const store = new MemoryStore();
    store.failDraftFor.add("v2");
    const videos = [video({ videoId: "v1", views: 5000 }), video({ videoId: "v2", views: 3000 })];
    const { fetchImpl } = stubDataApi(videos);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(report.failed).toBe(0);
    expect(report.drafts).toBe(1);
    expect(store.posts).toHaveLength(1);
    // v2 is still marked seen — it will not be retried forever.
    expect(store.seen.get("tc_1")).toEqual(new Set(["v1", "v2"]));
    // A rerun drafts nothing (both seen now).
    const again = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(again.drafts).toBe(0);
  });

  it("one channel failing never fails the other channel or the run", async () => {
    const store = new MemoryStore();
    store.channels.push({
      id: "tc_2",
      workspaceId: "ws_1",
      channelId: "UCBAD!",
      handle: null,
      title: null,
      thumbnailUrl: null,
      ownerAccountEmail: null,
      socialAccountId: null,
      source: "tracked",
    });
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    // The bad channel id makes channels.list throw (invalid id) —
    // simulate by rejecting any channels call for UCBAD!.
    const throwingFetch = (async (input: string, init?: RequestInit) => {
      if (input.includes("UCBAD")) {
        throw new Error("YouTube Data API 400");
      }
      return fetchImpl(input, init);
    }) as unknown as typeof fetch;
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl: throwingFetch,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(report.failed).toBe(1);
    expect(report.snapshots).toBe(1);
    expect(report.details).toHaveLength(2);
  });

  it("missing 0020 tables skips the job without failing", async () => {
    const store = new MemoryStore();
    store.tablesMissing = true;
    const { fetchImpl } = stubDataApi([]);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(report.skipped).toBe("tables_missing");
    expect(report.failed).toBe(0);
    expect(report.channels).toBe(0);
  });

  it("missing YOUTUBE_API_KEY skips the job without calling the store", async () => {
    const store = new MemoryStore();
    const listSpy = vi.spyOn(store, "listTrackedChannels");
    const report = await runGrowthJob({ store, now: () => NOW });
    expect(report.skipped).toBe("no_api_key");
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("dry run reads but writes nothing", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl, calls } = stubDataApi(videos);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl, dryRun: true,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(report.drafts).toBe(0);
    expect(store.posts).toHaveLength(0);
    expect(store.snapshots).toHaveLength(0);
    expect(store.seen.get("tc_1")).toBeUndefined();
  });
});

describe("runGrowthJob — subrequest budget (Dec 2026 fix)", () => {
  // Dec 6–11 2026 the nightly job hit Cloudflare's 50-subrequest
  // limit every night: ~31 subrequests on Data API + token refresh +
  // Analytics (11 per channel, all 403s while the Analytics API was
  // disabled) and then 2 per unseen video. Voice of Deen Dastaan got
  // ~9 orphan promo drafts a night, no snapshot and no seen rows.
  // These tests pin the bounds that keep a run inside the budget.

  function channel(id: string, channelId: string): TrackedChannel {
    return {
      id,
      workspaceId: "ws_1",
      channelId,
      handle: null,
      title: `Channel ${channelId}`,
      thumbnailUrl: null,
      ownerAccountEmail: "owner@example.com",
      socialAccountId: "acc_yt",
      source: "connected",
    };
  }

  it("processes a channel tracked twice only once per run", async () => {
    const store = new MemoryStore();
    // Same channel id as the default tc_1 row, in another workspace
    // (the shape the scheduler's auto-link created live).
    store.channels.push({ ...store.channels[0]!, id: "tc_2", workspaceId: "ws_2" });
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(report.failed).toBe(0);
    expect(report.snapshots).toBe(1);
    expect(report.drafts).toBe(1);
    expect(store.posts).toHaveLength(1);
    expect(report.details).toHaveLength(2);
    expect(report.details[1]?.skipped).toMatch(/duplicate/);
    expect(report.details[1]?.snapshotWritten).toBe(false);
    expect(report.details[1]?.draftsCreated).toBe(0);
  });

  it("skips Analytics on nights when no snapshot is due", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const refreshSpy = vi.fn(async () => "access-token-1");
    const analyticsSpy = vi.fn(() => stubAnalytics({ v1: { views28d: 10, subsGained28d: 1 } }));
    const run = (now: Date, impl: typeof fetchImpl) =>
      runGrowthJob({
        store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
        now: () => now, fetchImpl: impl, analyticsFor: analyticsSpy, refreshAccessToken: refreshSpy,
      });
    await run(NOW, fetchImpl);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(analyticsSpy).toHaveBeenCalledTimes(1);
    // One day later, one new video, no snapshot due: no Analytics at all.
    const later = new Date("2026-12-06T02:00:00Z");
    const second = [video({ videoId: "v1", views: 5000 }), video({ videoId: "v2", views: 100 })];
    const { fetchImpl: fetch2 } = stubDataApi(second);
    const report2 = await run(later, fetch2);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(analyticsSpy).toHaveBeenCalledTimes(1);
    expect(report2.drafts).toBe(1);
    expect(report2.snapshots).toBe(0);
    expect(store.snapshots).toHaveLength(1);
  });

  it("skips per-video Analytics when watch hours come back null (API disabled)", async () => {
    const store = new MemoryStore();
    const videos = [video({ videoId: "v1", views: 5000 }), video({ videoId: "v2", views: 3000 })];
    const { fetchImpl } = stubDataApi(videos);
    const statsSpy = vi.fn(async (_token: string, _ids: string[]) => new Map());
    const analytics = { getWatchHours12m: async () => null, getVideoStats28d: statsSpy };
    const report = await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => NOW, fetchImpl,
      analyticsFor: () => analytics,
      refreshAccessToken: async () => "access-token-1",
    });
    expect(statsSpy).not.toHaveBeenCalled();
    expect(report.snapshots).toBe(1);
    expect(store.snapshots[0]?.watchHours12m).toBeNull();
    expect(store.snapshots[0]?.subsGained28d).toBeNull();
    expect(report.details[0]?.analytics).toBe(false);
  });

  it("caps promo drafts per channel per run and retries the rest next night", async () => {
    const store = new MemoryStore();
    const videos = Array.from({ length: 8 }, (_, i) => video({ videoId: `v${i + 1}`, views: 1000 }));
    const { fetchImpl } = stubDataApi(videos);
    const run = () =>
      runGrowthJob({
        store, apiKey: API_KEY, now: () => NOW, fetchImpl,
        analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
      });
    const first = await run();
    expect(first.drafts).toBe(MAX_PROMO_DRAFTS_PER_RUN);
    expect(store.posts).toHaveLength(MAX_PROMO_DRAFTS_PER_RUN);
    // Only the drafted videos are marked seen; the rest stay unseen.
    expect(store.seen.get("tc_1")).toEqual(new Set(["v1", "v2", "v3", "v4", "v5"]));
    const second = await run();
    expect(second.drafts).toBe(3);
    expect(store.posts).toHaveLength(8);
    expect(store.seen.get("tc_1")).toEqual(new Set(videos.map((v) => v.videoId)));
  });

  it("stays inside the subrequest budget across channels: duplicate skipped, later channel deferred, snapshots survive", async () => {
    const store = new MemoryStore();
    store.channels = [
      channel("tc_1", "UCAAAA"),
      channel("tc_2", "UCBBBB"),
      channel("tc_3", "UCCCCC"),
      // Duplicate of the first channel in another workspace.
      { ...channel("tc_4", "UCAAAA"), workspaceId: "ws_2" },
    ];
    const videos = Array.from({ length: 8 }, (_, i) => video({ videoId: `v${i + 1}`, views: 1000 + i }));
    const { fetchImpl } = stubDataApi(videos);
    const stats: Record<string, { views28d: number; subsGained28d: number }> = {};
    for (const v of videos) stats[v.videoId] = { views28d: 10, subsGained28d: 1 };
    const report = await runGrowthJob({
      store, apiKey: API_KEY, clientId: "cid", clientSecret: "csecret",
      now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics(stats),
      refreshAccessToken: async () => "access-token-1",
    });
    expect(report.failed).toBe(0);
    expect(report.channels).toBe(4);
    expect(report.snapshots).toBe(2);
    expect(report.drafts).toBe(8);
    expect(store.snapshots).toHaveLength(2);
    expect(store.posts).toHaveLength(8);
    // First channel: full run, Analytics filled, 5 drafts (the cap).
    expect(report.details[0]?.snapshotWritten).toBe(true);
    expect(report.details[0]?.analytics).toBe(true);
    expect(report.details[0]?.draftsCreated).toBe(5);
    // Second channel: snapshot written, Analytics skipped by the
    // budget guard (public stats only), 3 drafts before the reserve.
    expect(report.details[1]?.snapshotWritten).toBe(true);
    expect(report.details[1]?.analytics).toBe(false);
    expect(report.details[1]?.draftsCreated).toBe(3);
    // Third channel: deferred, not failed — retries next night.
    expect(report.details[2]?.skipped).toMatch(/deferred/);
    expect(report.details[2]?.snapshotWritten).toBe(false);
    expect(report.details[2]?.draftsCreated).toBe(0);
    // Duplicate row: skipped, not failed, no double drafts.
    expect(report.details[3]?.skipped).toMatch(/duplicate/);
    expect(report.details[3]?.snapshotWritten).toBe(false);
    expect(store.seen.get("tc_1")).toEqual(new Set(["v1", "v2", "v3", "v4", "v5"]));
    expect(store.seen.get("tc_2")).toEqual(new Set(["v1", "v2", "v3"]));
    expect(store.seen.get("tc_3")).toBeUndefined();
  });

  it("snapshot insert failure records its cause", async () => {
    const store = new MemoryStore();
    vi.spyOn(store, "insertSnapshot").mockRejectedValue(
      new Error("Too many subrequests by single Worker invocation"),
    );
    const videos = [video({ videoId: "v1", views: 5000 })];
    const { fetchImpl } = stubDataApi(videos);
    const report = await runGrowthJob({
      store, apiKey: API_KEY, now: () => NOW, fetchImpl,
      analyticsFor: () => stubAnalytics({}), refreshAccessToken: async () => null,
    });
    expect(report.failed).toBe(1);
    expect(report.snapshots).toBe(0);
    expect(report.details[0]?.error).toContain("Too many subrequests");
  });
});
