// Phase 9 tests — metrics aggregation, keyword listening, bio pages, QR.
// All pure; no network, no keys.
import { describe, expect, it } from "vitest";
import {
  aggregateMetrics,
  buildHeatmap,
  metricsToCsv,
  type MetricSnapshot,
} from "../metrics";
import { listeningAvailability, matchMentions, validateMonitor } from "../listening";
import {
  addBioLink,
  createBioPage,
  moveBioLink,
  recordBioClick,
  removeBioLink,
  renderBioHtml,
  totalBioClicks,
} from "../bio";
import { qrPngDataUrl, qrSvg } from "../qr";

function snap(overrides: Partial<MetricSnapshot> = {}): MetricSnapshot {
  return {
    postId: "p1",
    externalId: "ext1",
    platform: "facebook",
    date: "2026-11-27",
    hour: 20,
    reach: 1000,
    impressions: 1500,
    likes: 100,
    comments: 20,
    shares: 10,
    fetchedAt: "2026-11-28T02:00:00Z",
    ...overrides,
  };
}

describe("aggregateMetrics", () => {
  it("totals, per-platform and best hour from snapshots", () => {
    const rows = [
      snap({ postId: "p1", platform: "facebook", reach: 1000, likes: 100, comments: 20, shares: 10, hour: 20 }),
      snap({ postId: "p2", externalId: "ext2", platform: "instagram", reach: 500, likes: 200, comments: 0, shares: 0, hour: 9 }),
      snap({ postId: "p3", externalId: "ext3", platform: "facebook", reach: 200, likes: 10, comments: 0, shares: 0, hour: 20 }),
    ];
    const s = aggregateMetrics(rows);
    expect(s.posts).toBe(3);
    expect(s.reach).toBe(1700);
    expect(s.engagement).toBe(340);
    expect(s.perPlatform[0]?.platform).toBe("facebook");
    expect(s.perPlatform[0]?.posts).toBe(2);
    expect(s.bestHour).toBe(9); // 200 avg engagement beats 70 at 20:00
    expect(s.topPosts[0]?.postId).toBe("p2");
  });

  it("empty rows give zero totals and null best hour", () => {
    const s = aggregateMetrics([]);
    expect(s.posts).toBe(0);
    expect(s.bestHour).toBeNull();
    expect(s.topPosts).toEqual([]);
  });
});

describe("buildHeatmap", () => {
  it("produces 7x24 cells and puts a post in the right day/hour cell", () => {
    // 2026-11-27 is a Friday (day 5).
    const cells = buildHeatmap([snap({ date: "2026-11-27", hour: 20, likes: 10, comments: 0, shares: 0 })]);
    expect(cells).toHaveLength(168);
    const cell = cells.find((c) => c.day === 5 && c.hour === 20);
    expect(cell?.posts).toBe(1);
    expect(cell?.avgEngagement).toBe(10);
    expect(cells.find((c) => c.day === 0 && c.hour === 0)?.posts).toBe(0);
  });
});

describe("metricsToCsv", () => {
  it("emits a header + one row per snapshot, quoting commas", () => {
    const csv = metricsToCsv([
      snap({ postId: "p,1", reach: 10, likes: 1, comments: 0, shares: 0 }),
    ]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toContain("post_id,external_id,platform");
    expect(lines[1]).toContain('"p,1"');
    expect(lines[1]).toContain(",1,"); // engagement column
  });
});

describe("listening", () => {
  it("covers all 18 platforms: 6 official endpoints, 11 not_available, Reddit never", () => {
    // Official endpoints (researched against each platform's docs).
    for (const p of ["youtube", "bluesky", "mastodon", "threads", "vk", "vimeo"] as const) {
      const a = listeningAvailability(p);
      expect(a.available).toBe(true);
      expect(a.source).toBe("official");
      expect(a.endpoint).toBeTruthy();
    }
    expect(listeningAvailability("youtube").endpoint).toContain("youtube/v3/search");
    expect(listeningAvailability("bluesky").endpoint).toContain("app.bsky.feed.searchPosts");
    expect(listeningAvailability("mastodon").endpoint).toContain("/api/v2/search");
    expect(listeningAvailability("threads").note).toContain("threads_keyword_search");
    expect(listeningAvailability("vk").endpoint).toContain("newsfeed.search");
    expect(listeningAvailability("vimeo").endpoint).toContain("/videos");
    // No free official keyword search — saved but paused, never scraped.
    for (const p of ["facebook", "instagram", "x", "tiktok", "linkedin", "pinterest", "google_business", "telegram", "tumblr", "woocommerce", "blogger"] as const) {
      const a = listeningAvailability(p);
      expect(a.available).toBe(false);
      expect(a.source).toBe("not_available");
      expect(a.endpoint).toBeNull();
    }
    // Reddit is never — not even a paused monitor with an endpoint.
    const reddit = listeningAvailability("reddit");
    expect(reddit.available).toBe(false);
    expect(reddit.source).toBe("never");
    expect(reddit.endpoint).toBeNull();
    expect(reddit.note).toContain("2026-10-31");
  });

  it("matches keyword mentions case-insensitively, once per mention", () => {
    const monitors = [
      { id: "m1", workspaceId: "ws", keyword: "Winter Sale", platform: "any" as const, enabled: true, createdAt: "2026-11-28" },
      { id: "m2", workspaceId: "ws", keyword: "winter sale", platform: "youtube" as const, enabled: false, createdAt: "2026-11-28" },
    ];
    const mentions = [
      { id: "v1", platform: "youtube" as const, keyword: "", author: "A", text: "Love the WINTER SALE!", publishedAt: "2026-11-28" },
      { id: "v2", platform: "youtube" as const, keyword: "", author: "B", text: "unrelated video", publishedAt: "2026-11-28" },
    ];
    const alerts = matchMentions(monitors, mentions);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.mentionId).toBe("v1");
    // Already-seen mention never alerts twice.
    expect(matchMentions(monitors, mentions, new Set(["v1"]))).toHaveLength(0);
    expect(validateMonitor({ keyword: "  ", platform: "any" }).ok).toBe(false);
  });

  it("an 'any' monitor also matches mentions from the new live platforms", () => {
    const monitors = [
      { id: "m1", workspaceId: "ws", keyword: "winter sale", platform: "any" as const, enabled: true, createdAt: "2026-12-03" },
    ];
    const mentions = [
      { id: "bsky_1", platform: "bluesky" as const, keyword: "", author: "@shop", text: "Our winter sale is on!", publishedAt: "2026-12-03" },
      { id: "mast_1", platform: "mastodon" as const, keyword: "", author: "@shop", text: "winter sale ends soon", publishedAt: "2026-12-03" },
      { id: "fb_1", platform: "facebook" as const, keyword: "", author: "Shop", text: "winter sale!", publishedAt: "2026-12-03" },
    ];
    // Matching itself is platform-agnostic; the Worker only ever FETCHES
    // from platforms with an official endpoint, so facebook mentions
    // can never arrive — but a fetched mention matches either way.
    const alerts = matchMentions(monitors, mentions);
    expect(alerts.map((a) => a.platform).sort()).toEqual(["bluesky", "facebook", "mastodon"]);
  });
});

describe("bio pages", () => {
  it("add/move/remove links and count clicks locally", () => {
    let page = createBioPage("ws", "My links");
    const a = addBioLink(page, "Shop", "https://example.com/shop");
    expect("error" in a).toBe(false);
    if ("error" in a) return;
    page = a.page;
    const b = addBioLink(page, "Bad", "not a url");
    expect("error" in b).toBe(true);
    const c = addBioLink(page, "Blog", "https://example.com/blog");
    if ("error" in c) return;
    page = c.page;
    expect(page.links.map((l) => l.label)).toEqual(["Shop", "Blog"]);
    page = moveBioLink(page, 0, 1);
    expect(page.links.map((l) => l.label)).toEqual(["Blog", "Shop"]);
    const shopId = page.links[1]?.id ?? "";
    page = recordBioClick(recordBioClick(page, shopId), shopId);
    expect(totalBioClicks(page)).toBe(2);
    page = removeBioLink(page, shopId);
    expect(page.links).toHaveLength(1);
    expect(totalBioClicks(page)).toBe(0);
  });

  it("static HTML escapes labels/urls and includes only enabled links", () => {
    let page = createBioPage("ws", 'My <b>"links"</b>');
    page = { ...page, bio: "Hello <script>alert(1)</script>" };
    const a = addBioLink(page, "Shop", "https://example.com/shop");
    if ("error" in a) throw new Error("add failed");
    page = a.page;
    const html = renderBioHtml(page);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("https://example.com/shop");
    expect(html).not.toContain("<script");
  });
});

describe("qr", () => {
  it("generates a PNG data URL and an SVG for a URL", async () => {
    const png = await qrPngDataUrl("https://example.com/bio");
    expect(png.startsWith("data:image/png;base64,")).toBe(true);
    const svg = await qrSvg("https://example.com/bio");
    expect(svg).toContain("<svg");
    await expect(qrPngDataUrl("  ")).rejects.toThrow("text is required");
  });
});
