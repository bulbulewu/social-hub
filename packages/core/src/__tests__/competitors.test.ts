// Competitor benchmarking — core tests (mocked API shapes only;
// no network, no key, no scraping).
import { describe, expect, it } from "vitest";
import {
  buildComparisonRows,
  buildCompetitor,
  competitorStatsAvailability,
  effectiveStats,
  parseYouTubeChannelListResponse,
  removeCompetitor,
  validateCompetitor,
  type Competitor,
} from "../competitors";

// A real YouTube Data API channels.list response shape (mocked
// values): counts are strings; snippet carries the channel title.
const YT_CHANNEL_RESPONSE = {
  kind: "youtube#channelListResponse",
  items: [
    {
      kind: "youtube#channel",
      id: "UCdemoCompetitor123",
      snippet: { title: "Demo Rival Channel" },
      statistics: {
        viewCount: "1250000",
        subscriberCount: "48200",
        hiddenSubscriberCount: false,
        videoCount: "312",
      },
    },
  ],
};

const baseInput = {
  name: "Rival Channel",
  platform: "youtube",
  handle: "UCdemoCompetitor123",
};

describe("validateCompetitor", () => {
  it("accepts a valid YouTube competitor", () => {
    expect(validateCompetitor(baseInput)).toEqual({ ok: true });
  });

  it("accepts a manual-entry competitor with hand-entered counts", () => {
    expect(
      validateCompetitor({
        name: "Rival Page",
        platform: "facebook",
        handle: "rivalpage",
        manualFollowers: 12000,
        manualPosts: 45,
      }),
    ).toEqual({ ok: true });
  });

  it("rejects a blank name", () => {
    expect(validateCompetitor({ ...baseInput, name: "   " })).toEqual({
      ok: false,
      error: "name_required",
    });
  });

  it("rejects an unknown platform", () => {
    expect(validateCompetitor({ ...baseInput, platform: "myspace" })).toEqual({
      ok: false,
      error: "platform_required",
    });
  });

  it("rejects a blank handle", () => {
    expect(validateCompetitor({ ...baseInput, handle: "" })).toEqual({
      ok: false,
      error: "handle_required",
    });
  });

  it("rejects negative or fractional manual counts", () => {
    expect(validateCompetitor({ ...baseInput, manualFollowers: -5 })).toEqual({
      ok: false,
      error: "followers_invalid",
    });
    expect(validateCompetitor({ ...baseInput, manualFollowers: 1.5 })).toEqual({
      ok: false,
      error: "followers_invalid",
    });
    expect(validateCompetitor({ ...baseInput, manualPosts: -1 })).toEqual({
      ok: false,
      error: "posts_invalid",
    });
  });
});

describe("buildCompetitor / removeCompetitor", () => {
  it("builds a stored competitor, trimming name/handle/notes", () => {
    const c = buildCompetitor(
      { ...baseInput, name: "  Rival Channel ", notes: "  Posts daily. " },
      "ws_1",
      "comp_1",
      { followers: 48200, posts: 312, views: 1250000 },
      "demo",
    );
    expect(c.id).toBe("comp_1");
    expect(c.workspaceId).toBe("ws_1");
    expect(c.name).toBe("Rival Channel");
    expect(c.notes).toBe("Posts daily.");
    expect(c.statsSource).toBe("demo");
    expect(c.stats).toEqual({ followers: 48200, posts: 312, views: 1250000 });
    expect(c.statsFetchedAt).toBeTruthy();
  });

  it("defaults to statsSource 'none' with no stats", () => {
    const c = buildCompetitor(baseInput, "ws_1", "comp_2");
    expect(c.statsSource).toBe("none");
    expect(c.stats).toBeUndefined();
  });

  it("removes one competitor by id and leaves the rest", () => {
    const list: Competitor[] = [
      buildCompetitor(baseInput, "ws_1", "a"),
      buildCompetitor({ ...baseInput, name: "Second" }, "ws_1", "b"),
    ];
    const next = removeCompetitor(list, "a");
    expect(next.map((c) => c.id)).toEqual(["b"]);
    expect(removeCompetitor(list, "missing")).toHaveLength(2);
  });
});

describe("parseYouTubeChannelListResponse", () => {
  it("parses the real channels.list shape (string counts → numbers)", () => {
    const res = parseYouTubeChannelListResponse(YT_CHANNEL_RESPONSE);
    expect(res).toEqual({
      ok: true,
      channel: {
        channelId: "UCdemoCompetitor123",
        title: "Demo Rival Channel",
        stats: { followers: 48200, posts: 312, views: 1250000 },
      },
    });
  });

  it("returns followers null when the channel hides its subscriber count", () => {
    const hidden = {
      items: [
        {
          id: "UChidden123",
          snippet: { title: "Hidden Subs" },
          statistics: { viewCount: "100", videoCount: "3" },
        },
      ],
    };
    const res = parseYouTubeChannelListResponse(hidden);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.channel.stats.followers).toBeNull();
      expect(res.channel.stats.posts).toBe(3);
    }
  });

  it("reports channel_not_found for an empty items list", () => {
    expect(parseYouTubeChannelListResponse({ items: [] })).toEqual({
      ok: false,
      error: "channel_not_found",
    });
  });

  it("reports bad_response for garbage shapes", () => {
    expect(parseYouTubeChannelListResponse(null)).toEqual({ ok: false, error: "bad_response" });
    expect(parseYouTubeChannelListResponse({})).toEqual({ ok: false, error: "bad_response" });
    expect(parseYouTubeChannelListResponse({ items: [{ snippet: {} }] })).toEqual({
      ok: false,
      error: "bad_response",
    });
  });
});

describe("competitorStatsAvailability", () => {
  it("YouTube has an official endpoint (live via the metrics Worker key)", () => {
    const a = competitorStatsAvailability("youtube");
    expect(a.livePossible).toBe(true);
    expect(a.endpoint).toContain("youtube/v3/channels");
  });

  it("other platforms are manual-only (no free public endpoint)", () => {
    for (const p of ["facebook", "instagram", "x", "tiktok", "linkedin"] as const) {
      const a = competitorStatsAvailability(p);
      expect(a.livePossible).toBe(false);
      expect(a.endpoint).toBeNull();
    }
  });
});

describe("buildComparisonRows", () => {
  it("puts the user's own row first, then competitors, with follower gaps", () => {
    const own = { followers: 10000, posts: 12, reach: 30500, engagement: 2400 };
    const competitors: Competitor[] = [
      buildCompetitor(baseInput, "ws_1", "c1", { followers: 48200, posts: 312, views: 1250000 }, "demo"),
      buildCompetitor(
        { name: "Rival Page", platform: "facebook", handle: "rivalpage", manualFollowers: 8000, manualPosts: 45 },
        "ws_1",
        "c2",
        undefined,
        "manual",
      ),
    ];
    const rows = buildComparisonRows(own, competitors);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      isOwn: true,
      followers: 10000,
      posts: 12,
      reach: 30500,
      engagement: 2400,
      followersVsOwn: 0,
      statsSource: "own",
    });
    expect(rows[0]?.engagementRate).toBeCloseTo(2400 / 30500);
    expect(rows[1]).toMatchObject({
      name: "Rival Channel",
      followers: 48200,
      posts: 312,
      followersVsOwn: 38200,
      statsSource: "demo",
    });
    // Manual counts feed the row when no API stats exist.
    expect(rows[2]).toMatchObject({
      name: "Rival Page",
      followers: 8000,
      posts: 45,
      followersVsOwn: -2000,
      statsSource: "manual",
    });
    expect(rows[1]?.reach).toBeNull();
    expect(rows[1]?.engagementRate).toBeNull();
  });

  it("keeps gaps null when either follower count is unknown", () => {
    const rows = buildComparisonRows(
      { followers: null, posts: 12, reach: 30500, engagement: 2400 },
      [buildCompetitor(baseInput, "ws_1", "c1", { followers: 48200, posts: 312, views: 1 }, "demo")],
    );
    expect(rows[1]?.followersVsOwn).toBeNull();
    expect(rows[0]?.followers).toBeNull();
  });

  it("effectiveStats prefers API stats over manual counts", () => {
    const c = buildCompetitor(
      { ...baseInput, manualFollowers: 1, manualPosts: 1 },
      "ws_1",
      "c1",
      { followers: 48200, posts: 312, views: 1250000 },
      "demo",
    );
    expect(effectiveStats(c)).toEqual({ followers: 48200, posts: 312, views: 1250000 });
    const manual = buildCompetitor(
      { name: "Rival Page", platform: "facebook", handle: "rivalpage", manualFollowers: 8000 },
      "ws_1",
      "c2",
      undefined,
      "manual",
    );
    expect(effectiveStats(manual)).toEqual({ followers: 8000, posts: null, views: null });
  });
});
