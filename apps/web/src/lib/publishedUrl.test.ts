// Tests for lib/publishedUrl — live URLs built from the scheduler's
// stored external_id (post_targets.external_id).
import { describe, expect, it } from "vitest";
import { publishedUrlForTarget } from "./publishedUrl";

describe("publishedUrlForTarget", () => {
  it("builds a YouTube watch URL from the video id", () => {
    expect(publishedUrlForTarget("youtube", "CjLBvA-Vn_U")).toBe(
      "https://www.youtube.com/watch?v=CjLBvA-Vn_U",
    );
  });

  it("builds an X status URL from the tweet id", () => {
    expect(publishedUrlForTarget("x", "123456789")).toBe(
      "https://x.com/i/web/status/123456789",
    );
  });

  it("returns null for a platform with no generic URL shape (TikTok publish id)", () => {
    expect(
      publishedUrlForTarget("tiktok", "v_inbox_file~v2.7715427378462083079"),
    ).toBeNull();
  });

  it("returns null when there is no external id", () => {
    expect(publishedUrlForTarget("youtube", null)).toBeNull();
    expect(publishedUrlForTarget("youtube", undefined)).toBeNull();
    expect(publishedUrlForTarget("youtube", "")).toBeNull();
  });

  it("builds a Facebook URL from the post id", () => {
    expect(publishedUrlForTarget("facebook", "123456789012345")).toBe(
      "https://www.facebook.com/123456789012345",
    );
  });

  it("returns null for a Facebook target with no external id", () => {
    expect(publishedUrlForTarget("facebook", null)).toBeNull();
  });

  it("uses the stored external_url for Instagram, never a fabricated permalink", () => {
    expect(
      publishedUrlForTarget("instagram", "18000000000000001", "https://www.instagram.com/p/ABC123/"),
    ).toBe("https://www.instagram.com/p/ABC123/");
  });

  it("returns null for Instagram with no stored external_url, even with a media id", () => {
    expect(publishedUrlForTarget("instagram", "18000000000000001")).toBeNull();
    expect(publishedUrlForTarget("instagram", "18000000000000001", null)).toBeNull();
    expect(publishedUrlForTarget("instagram", null, null)).toBeNull();
  });
});
