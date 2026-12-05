// Tests for lib/youtubeGrowth — parseChannelInput, demo fixtures,
// setup-pending handling, snapshot trend math. Pure + injectable, so
// these run against a fake Supabase client (no network, no keys).
import { describe, expect, it } from "vitest";
import {
  addTrackedChannel,
  computeStuckVideos,
  demoGrowthFixtures,
  isMissingTableError,
  loadLatestSnapshots,
  loadTrackedChannels,
  parseChannelInput,
  previewChannel,
  removeTrackedChannel,
  stuckVideosForSnapshot,
  topVideo,
  trendDelta,
  type GrowthSnapshot,
  type GrowthVideo,
  type YouTubeGrowthDb,
} from "./youtubeGrowth";

function video(
  videoId: string,
  views: number,
  publishedAt = "2026-12-01T10:00:00Z",
  subsGained28d: number | null = null,
): GrowthVideo {
  return {
    videoId,
    title: videoId,
    publishedAt,
    thumbnailUrl: "",
    url: `https://www.youtube.com/watch?v=${videoId}`,
    views,
    views28d: null,
    subsGained28d,
    promoDraftPostId: null,
  };
}

function snapshot(overrides: Partial<GrowthSnapshot> = {}): GrowthSnapshot {
  return {
    id: "snap-1",
    trackedChannelId: "ch-1",
    snapshotDate: "2026-12-05",
    subscribers: 100,
    totalViews: 1000,
    videoCount: 5,
    watchHours12m: null,
    subsGained28d: null,
    videos: [],
    topVideoId: null,
    stuckVideoIds: [],
    promoDrafts: [],
    ...overrides,
  };
}

/** Fake Supabase client: rows per table, optional error per table. */
function fakeDb(
  tables: Record<string, Record<string, unknown>[]>,
  errors: Record<string, { message: string; code?: string }> = {},
): YouTubeGrowthDb & { inserts: { table: string; row: Record<string, unknown> }[] } {
  const inserts: { table: string; row: Record<string, unknown> }[] = [];
  const db: YouTubeGrowthDb & {
    inserts: { table: string; row: Record<string, unknown> }[];
  } = {
    inserts,
    from(table: string) {
      return {
        select() {
          const terminal = Promise.resolve({
            data: tables[table] ?? null,
            error: errors[table] ?? null,
          });
          return {
            eq: () => terminal,
            in: () => terminal,
          };
        },
        insert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ data: null, error: errors[table] ?? null });
        },
        delete() {
          return {
            eq: () =>
              Promise.resolve({ error: errors[table] ?? null }),
          };
        },
      };
    },
  };
  return db;
}

describe("parseChannelInput", () => {
  it("accepts @handle and bare handle", () => {
    expect(parseChannelInput("@mojar_dhamaka")).toEqual({
      kind: "handle",
      value: "mojar_dhamaka",
    });
    expect(parseChannelInput("mojar_dhamaka")).toEqual({
      kind: "handle",
      value: "mojar_dhamaka",
    });
  });

  it("accepts youtube.com/@handle URLs (with query string)", () => {
    expect(parseChannelInput("https://www.youtube.com/@mojar_dhamaka?si=abc")).toEqual({
      kind: "handle",
      value: "mojar_dhamaka",
    });
  });

  it("accepts youtube.com/channel/UC... and raw UC... ids", () => {
    const id = "UCGkuJE7TbPfMEsiwfAQOTuQ";
    expect(parseChannelInput(id)).toEqual({ kind: "channelId", value: id });
    expect(parseChannelInput(`https://youtube.com/channel/${id}`)).toEqual({
      kind: "channelId",
      value: id,
    });
  });

  it("rejects empty text, other sites, and /c/ paths", () => {
    expect(parseChannelInput("")).toBeNull();
    expect(parseChannelInput("   ")).toBeNull();
    expect(parseChannelInput("https://example.com/@mojar_dhamaka")).toBeNull();
    expect(parseChannelInput("https://youtube.com/c/mojar_dhamaka")).toBeNull();
    expect(parseChannelInput("two words")).toBeNull();
    expect(parseChannelInput("UC")).toBeNull();
  });
});

describe("loadTrackedChannels / loadLatestSnapshots", () => {
  it("maps rows and picks latest + previous snapshot per channel", async () => {
    const db = fakeDb({
      tracked_youtube_channels: [
        {
          id: "ch-1",
          workspace_id: "ws-1",
          channel_id: "UCGkuJE7TbPfMEsiwfAQOTuQ",
          handle: "mojar_dhamaka",
          title: "মজার ধামাকা",
          thumbnail_url: null,
          owner_account_email: "vo3bulbul03@gmail.com",
          social_account_id: null,
          source: "connected",
        },
      ],
      youtube_growth_snapshots: [
        {
          id: "s1",
          tracked_channel_id: "ch-1",
          snapshot_date: "2026-11-28",
          subscribers: 270,
          total_views: 4300,
          video_count: 11,
          watch_hours_12m: 2100,
          subs_gained_28d: 30,
          videos: [],
          top_video_id: null,
          stuck_video_ids: [],
          promo_drafts: [],
        },
        {
          id: "s2",
          tracked_channel_id: "ch-1",
          snapshot_date: "2026-12-05",
          subscribers: 312,
          total_views: 5400,
          video_count: 12,
          watch_hours_12m: 2350,
          subs_gained_28d: 42,
          videos: [],
          top_video_id: null,
          stuck_video_ids: [],
          promo_drafts: [],
        },
      ],
    });
    const channels = await loadTrackedChannels(db, "ws-1");
    expect(channels).toEqual({
      setupPending: false,
      channels: [
        {
          id: "ch-1",
          workspaceId: "ws-1",
          channelId: "UCGkuJE7TbPfMEsiwfAQOTuQ",
          handle: "mojar_dhamaka",
          title: "মজার ধামাকা",
          thumbnailUrl: null,
          ownerAccountEmail: "vo3bulbul03@gmail.com",
          socialAccountId: null,
          source: "connected",
        },
      ],
    });
    const snaps = await loadLatestSnapshots(db, ["ch-1"]);
    expect(snaps.setupPending).toBe(false);
    if (!snaps.setupPending) {
      expect(snaps.byChannel["ch-1"].latest.snapshotDate).toBe("2026-12-05");
      expect(snaps.byChannel["ch-1"].previous?.snapshotDate).toBe("2026-11-28");
    }
  });

  it("returns setupPending instead of throwing when tables are missing", async () => {
    const missing = {
      message:
        'relation "public.tracked_youtube_channels" does not exist',
      code: "42P01",
    };
    const db = fakeDb({}, { tracked_youtube_channels: missing, youtube_growth_snapshots: missing });
    expect(await loadTrackedChannels(db, "ws-1")).toEqual({
      setupPending: true,
      channels: [],
    });
    expect(await loadLatestSnapshots(db, ["ch-1"])).toEqual({
      setupPending: true,
      byChannel: {},
    });
    // PostgREST phrasing is recognised too.
    expect(
      isMissingTableError({
        message: "Could not find the table 'public.youtube_growth_snapshots' in the schema cache",
        code: "PGRST205",
      }),
    ).toBe(true);
    expect(isMissingTableError({ message: "row-level security" })).toBe(false);
  });

  it("throws on non-missing-table errors", async () => {
    const db = fakeDb(
      {},
      { tracked_youtube_channels: { message: "permission denied" } },
    );
    await expect(loadTrackedChannels(db, "ws-1")).rejects.toThrow("permission denied");
  });

  it("returns an empty map when there are no channels", async () => {
    const db = fakeDb({});
    expect(await loadLatestSnapshots(db, [])).toEqual({
      setupPending: false,
      byChannel: {},
    });
  });
});

describe("previewChannel", () => {
  it("posts workspaceId + input with the JWT and maps the preview", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
          handle: "VoiceofDeenDastaan",
          title: "VoiceofDeenDastaan",
          thumbnailUrl: "https://example.test/t.jpg",
          subscribers: 148,
          totalViews: 1900,
          videoCount: 7,
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const result = await previewChannel("ws-1", "@VoiceofDeenDastaan", {
      fetchFn,
      getAccessToken: async () => "jwt-token",
    });
    expect(result).toEqual({
      ok: true,
      preview: {
        channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
        handle: "VoiceofDeenDastaan",
        title: "VoiceofDeenDastaan",
        thumbnailUrl: "https://example.test/t.jpg",
        subscribers: 148,
        totalViews: 1900,
        videoCount: 7,
      },
    });
    expect(calls[0].url).toContain("/growth/youtube/preview");
    expect(calls[0].init.headers).toMatchObject({
      Authorization: "Bearer jwt-token",
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      workspaceId: "ws-1",
      input: "@VoiceofDeenDastaan",
    });
  });

  it("never throws on network failure or endpoint errors", async () => {
    const failing = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    expect(
      await previewChannel("ws-1", "@x", {
        fetchFn: failing,
        getAccessToken: async () => "jwt",
      }),
    ).toEqual({ ok: false, error: "network" });
    const errorRes = (async () =>
      new Response(JSON.stringify({ error: "not_found" }), { status: 404 })) as typeof fetch;
    expect(
      await previewChannel("ws-1", "@x", {
        fetchFn: errorRes,
        getAccessToken: async () => "jwt",
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await previewChannel("ws-1", "@x", {
        getAccessToken: async () => null,
      }),
    ).toEqual({ ok: false, error: "signin" });
  });
});

describe("addTrackedChannel / removeTrackedChannel", () => {
  it("inserts a 'tracked' row with the preview data", async () => {
    const db = fakeDb({});
    const result = await addTrackedChannel(db, "ws-1", {
      channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
      handle: "VoiceofDeenDastaan",
      title: "VoiceofDeenDastaan",
      thumbnailUrl: "https://example.test/t.jpg",
    });
    expect(result).toEqual({ ok: true });
    expect(db.inserts).toEqual([
      {
        table: "tracked_youtube_channels",
        row: {
          workspace_id: "ws-1",
          channel_id: "UC0yNmCu6sbwCTj2LHKD_WMA",
          handle: "VoiceofDeenDastaan",
          title: "VoiceofDeenDastaan",
          thumbnail_url: "https://example.test/t.jpg",
          owner_account_email: null,
          social_account_id: null,
          source: "tracked",
        },
      },
    ]);
  });

  it("signals setupPending when the insert hits a missing table", async () => {
    const db = fakeDb(
      {},
      {
        tracked_youtube_channels: {
          message: 'relation "public.tracked_youtube_channels" does not exist',
        },
      },
    );
    const result = await addTrackedChannel(db, "ws-1", {
      channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
      handle: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.setupPending).toBe(true);
  });

  it("remove returns ok on success", async () => {
    const db = fakeDb({});
    expect(await removeTrackedChannel(db, "ch-1")).toEqual({ ok: true });
  });
});

describe("snapshot trend math", () => {
  it("trendDelta subtracts the previous snapshot", () => {
    expect(
      trendDelta(snapshot({ subscribers: 312, totalViews: 5400 }), snapshot({
        subscribers: 270,
        totalViews: 4300,
      })),
    ).toEqual({ subsDelta: 42, viewsDelta: 1100 });
    expect(
      trendDelta(snapshot(), null),
    ).toEqual({ subsDelta: null, viewsDelta: null });
  });

  it("topVideo prefers most subs gained, else most views", () => {
    const withSubs = snapshot({
      videos: [
        video("a", 5000, "2026-12-01T10:00:00Z", 3),
        video("b", 100, "2026-12-01T10:00:00Z", 18),
      ],
    });
    expect(topVideo(withSubs)?.videoId).toBe("b");
    const noSubs = snapshot({
      videos: [video("a", 5000), video("b", 100)],
    });
    expect(topVideo(noSubs)?.videoId).toBe("a");
    expect(topVideo(snapshot())).toBeNull();
  });

  it("computeStuckVideos: last-90-days, min 3, views < half the median", () => {
    const now = new Date("2026-12-05T00:00:00Z");
    const videos = [
      video("a", 1000, "2026-12-01T10:00:00Z"),
      video("b", 900, "2026-11-20T10:00:00Z"),
      video("c", 800, "2026-11-10T10:00:00Z"),
      video("d", 300, "2026-12-02T10:00:00Z"), // median 850 -> half 425 -> stuck
      video("e", 5000, "2026-08-01T10:00:00Z"), // too old, ignored
    ];
    expect(computeStuckVideos(videos, now).map((v) => v.videoId)).toEqual(["d"]);
    expect(computeStuckVideos(videos.slice(0, 2), now)).toEqual([]);
  });

  it("stuckVideosForSnapshot prefers stored ids, else computes", () => {
    const snap = snapshot({
      videos: [video("a", 100), video("b", 900)],
      stuckVideoIds: ["b"],
    });
    expect(stuckVideosForSnapshot(snap).map((v) => v.videoId)).toEqual(["b"]);
    const computed = snapshot({
      videos: [
        video("a", 1000, "2026-12-01T10:00:00Z"),
        video("b", 900, "2026-11-20T10:00:00Z"),
        video("c", 800, "2026-11-10T10:00:00Z"),
        video("d", 300, "2026-12-02T10:00:00Z"),
      ],
    });
    expect(
      stuckVideosForSnapshot(computed, new Date("2026-12-05T00:00:00Z")).map((v) => v.videoId),
    ).toEqual(["d"]);
  });
});

describe("demoGrowthFixtures", () => {
  it("seeds the two known channels with snapshots, one without watch hours", () => {
    const fixtures = demoGrowthFixtures();
    expect(fixtures.channels.map((c) => c.channelId)).toEqual([
      "UCGkuJE7TbPfMEsiwfAQOTuQ",
      "UC0yNmCu6sbwCTj2LHKD_WMA",
    ]);
    const mojar = fixtures.snapshots["demo-mojar-dhamaka"];
    expect(mojar.latest.watchHours12m).toBe(2350);
    expect(mojar.previous?.subscribers).toBe(270);
    const deen = fixtures.snapshots["demo-voiceofdeen"];
    expect(deen.latest.watchHours12m).toBeNull();
    expect(deen.latest.videos.length).toBeGreaterThan(0);
  });
});
