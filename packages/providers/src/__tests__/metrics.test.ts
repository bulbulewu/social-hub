// Phase 11 tests — per-platform metrics availability.
// Every platform is classified exactly once; live-capable means the
// adapter calls a real official per-post endpoint (see the adapter's
// doGetMetrics), never a guess. Reddit is never live, ever.
import { describe, expect, it } from "vitest";
import {
  METRICS_LIVE_CAPABLE_PLATFORMS,
  METRICS_UNAVAILABLE_PLATFORMS,
  PLATFORM_IDS,
  isMetricsLiveCapable,
  metricsAvailability,
} from "../index";

describe("metricsAvailability", () => {
  it("classifies all 18 platforms, none missing, none twice", () => {
    const classified = PLATFORM_IDS.map((p) => metricsAvailability(p));
    expect(classified).toHaveLength(18);
    const statuses = new Set(classified.map((c) => c.status));
    expect(statuses.has("live_capable")).toBe(true);
    expect(statuses.has("not_available")).toBe(true);
    expect(statuses.has("never")).toBe(true);
    // The three lists partition the 18 platforms.
    const live = new Set(METRICS_LIVE_CAPABLE_PLATFORMS);
    const unavailable = new Set(METRICS_UNAVAILABLE_PLATFORMS);
    expect([...live, ...unavailable, "reddit"].sort()).toEqual(
      [...PLATFORM_IDS].sort(),
    );
    expect([...live].some((p) => unavailable.has(p))).toBe(false);
  });

  it("live-capable platforms name a real official endpoint", () => {
    for (const p of METRICS_LIVE_CAPABLE_PLATFORMS) {
      const a = metricsAvailability(p);
      expect(a.status).toBe("live_capable");
      expect(a.endpoint).toBeTruthy();
      expect(a.note).toBeTruthy();
      expect(isMetricsLiveCapable(p)).toBe(true);
    }
    // Spot-checks against the adapters' own doGetMetrics endpoints.
    expect(metricsAvailability("youtube").endpoint).toContain(
      "youtube/v3/videos?part=statistics",
    );
    expect(metricsAvailability("pinterest").endpoint).toContain(
      "pins/{pin-id}/analytics",
    );
    expect(metricsAvailability("threads").endpoint).toContain("insights");
    expect(metricsAvailability("bluesky").endpoint).toContain(
      "app.bsky.feed.getPosts",
    );
    expect(metricsAvailability("mastodon").endpoint).toContain(
      "/api/v1/statuses/",
    );
    expect(metricsAvailability("vk").endpoint).toContain("wall.getById");
    expect(metricsAvailability("vimeo").endpoint).toContain("/videos/");
    expect(metricsAvailability("tumblr").endpoint).toContain("/notes?");
  });

  it("no-endpoint platforms report not_available with no endpoint", () => {
    for (const p of METRICS_UNAVAILABLE_PLATFORMS) {
      const a = metricsAvailability(p);
      expect(a.status).toBe("not_available");
      expect(a.endpoint).toBeNull();
      expect(a.note).toMatch(/no .*endpoint|returns zeros/i);
      expect(isMetricsLiveCapable(p)).toBe(false);
    }
    expect(METRICS_UNAVAILABLE_PLATFORMS).toEqual(
      expect.arrayContaining([
        "linkedin",
        "tiktok",
        "google_business",
        "telegram",
        "woocommerce",
        "blogger",
      ]),
    );
  });

  it("Reddit is never live — no endpoint, no credential path", () => {
    const a = metricsAvailability("reddit");
    expect(a.status).toBe("never");
    expect(a.endpoint).toBeNull();
    expect(a.note).toMatch(/2026-10-31/);
    expect(isMetricsLiveCapable("reddit")).toBe(false);
    expect(METRICS_LIVE_CAPABLE_PLATFORMS).not.toContain("reddit");
    expect(METRICS_UNAVAILABLE_PLATFORMS).not.toContain("reddit");
  });
});
