// v0.4.0 Phase 3 — analytics normalization + 7/28-day summary.
import { describe, expect, it } from "vitest";
import {
  analyticsUnavailableReason,
  classifyAnalyticsError,
  normalizeProviderMetrics,
  summarizeAnalyticsWindow,
  type StoredPostMetric,
} from "../postAnalytics";

const fetchedAt = "2026-12-15T10:00:00.000Z";

describe("normalizeProviderMetrics", () => {
  it("Facebook: likes/comments/shares real, reach/views unavailable (not 0)", () => {
    // Adapter legacy shape: impressions = likes+comments+shares.
    const n = normalizeProviderMetrics("facebook", {
      externalId: "123_456",
      reach: 0,
      impressions: 17,
      likes: 10,
      comments: 5,
      shares: 2,
      fetchedAt,
    });
    expect(n).toMatchObject({ reach: null, views: null, likes: 10, comments: 5, shares: 2 });
    expect(n.unavailableFields).toEqual(["reach", "views"]);
  });

  it("Instagram: likes/comments only; a real zero stays zero", () => {
    const n = normalizeProviderMetrics("instagram", {
      externalId: "m1",
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 3,
      shares: 0,
      fetchedAt,
    });
    expect(n).toMatchObject({ reach: null, views: null, likes: 0, comments: 3, shares: null });
  });

  it("YouTube: views from viewCount, shares unavailable", () => {
    const n = normalizeProviderMetrics("youtube", {
      externalId: "vid1",
      reach: 1200,
      impressions: 1200,
      likes: 40,
      comments: 6,
      shares: 0,
      fetchedAt,
    });
    expect(n).toMatchObject({ reach: null, views: 1200, likes: 40, comments: 6, shares: null });
  });

  it("platforms with no endpoint: everything unavailable, reason given", () => {
    const n = normalizeProviderMetrics("telegram", {
      externalId: "t1",
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt,
    });
    expect(n.likes).toBeNull();
    expect(analyticsUnavailableReason("telegram")).toMatch(/Bot API/);
    expect(analyticsUnavailableReason("facebook")).toBeNull();
  });
});

function row(over: Partial<StoredPostMetric> = {}): StoredPostMetric {
  return {
    targetId: "t1",
    postId: "p1",
    workspaceId: "ws-1",
    platform: "facebook",
    accountId: "acc-1",
    accountName: "মজার ধামাকা",
    externalAccountId: "1550",
    externalId: "123_456",
    externalUrl: null,
    publishedAt: "2026-12-14T10:00:00.000Z",
    reach: null,
    views: null,
    likes: 10,
    comments: 2,
    shares: 1,
    fetchedAt,
    ...over,
  };
}

describe("summarizeAnalyticsWindow", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");

  it("7-day totals per platform; unavailable field total stays null", () => {
    const summary = summarizeAnalyticsWindow(
      [
        row(),
        row({ targetId: "t2", likes: 5, comments: 0, shares: 0 }),
        row({
          targetId: "t3",
          platform: "youtube",
          views: 900,
          likes: 30,
          comments: 4,
          shares: null,
        }),
      ],
      "ws-1",
      7,
      now,
    );
    expect(summary.noData).toBe(false);
    const fb = summary.perPlatform.find((p) => p.platform === "facebook");
    expect(fb).toMatchObject({
      postsWithData: 2,
      postsWithoutData: 0,
      reach: null,
      views: null,
      likes: 15,
      comments: 2,
      shares: 1,
    });
    const yt = summary.perPlatform.find((p) => p.platform === "youtube");
    expect(yt).toMatchObject({ views: 900, likes: 30, shares: null });
  });

  it("28-day window includes older posts the 7-day window excludes", () => {
    const old = row({ publishedAt: "2026-11-25T10:00:00.000Z" });
    expect(summarizeAnalyticsWindow([old], "ws-1", 7, now).noData).toBe(true);
    expect(summarizeAnalyticsWindow([old], "ws-1", 28, now).noData).toBe(false);
  });

  it("workspace isolation + no-data vs zero", () => {
    const other = row({ workspaceId: "ws-2" });
    const summary = summarizeAnalyticsWindow([other], "ws-1", 7, now);
    expect(summary.noData).toBe(true);
    expect(summary.perPlatform).toEqual([]);
    // Published but never refreshed: counted without data, totals null.
    const pending = row({ fetchedAt: null, likes: null, comments: null, shares: null });
    const s2 = summarizeAnalyticsWindow([pending], "ws-1", 7, now);
    expect(s2.noData).toBe(true);
    expect(s2.perPlatform[0]).toMatchObject({ postsWithData: 0, postsWithoutData: 1, likes: null });
    // Refreshed real zeros are data.
    const zeros = row({ likes: 0, comments: 0, shares: 0 });
    const s3 = summarizeAnalyticsWindow([zeros], "ws-1", 7, now);
    expect(s3.noData).toBe(false);
    expect(s3.perPlatform[0].likes).toBe(0);
  });
});

describe("classifyAnalyticsError", () => {
  it("classifies permission/auth/rate/not-found and sanitizes tokens", () => {
    expect(classifyAnalyticsError(new Error("(#200) permission denied")).category).toBe("permission");
    expect(classifyAnalyticsError(new Error("HTTP 401 invalid token")).category).toBe("auth");
    expect(classifyAnalyticsError(new Error("429 rate limit")).category).toBe("rate_limit");
    expect(classifyAnalyticsError(new Error("404 not found")).category).toBe("not_found");
    expect(classifyAnalyticsError(new Error("no provider registered")).category).toBe("not_connected");
    const c = classifyAnalyticsError(new Error("failed with EAA12345678901234567890"));
    expect(c.message).not.toContain("EAA1234");
    expect(c.message).toContain("[redacted]");
  });
});
