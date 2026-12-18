// UTM builder (Phase C).
import { describe, expect, it } from "vitest";
import { buildUtmUrl, campaignTags, slugifyUtmValue } from "../utm";

describe("slugifyUtmValue", () => {
  it("lowercases and hyphenates", () => {
    expect(slugifyUtmValue("Eid Offer 2026")).toBe("eid-offer-2026");
    expect(slugifyUtmValue("facebook_page")).toBe("facebook-page");
  });
  it("keeps Bangla letters", () => {
    expect(slugifyUtmValue("ঈদ অফার")).toBe("ঈদ-অফার");
  });
});

describe("buildUtmUrl", () => {
  it("appends source/medium/campaign", () => {
    const url = buildUtmUrl("https://shop.example.com/item", {
      source: "Facebook",
      medium: "social post",
      campaign: "Eid Offer",
    });
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("utm_source")).toBe("facebook");
    expect(parsed.searchParams.get("utm_medium")).toBe("social-post");
    expect(parsed.searchParams.get("utm_campaign")).toBe("eid-offer");
  });
  it("preserves other params + hash, replaces old utm values", () => {
    const url = buildUtmUrl(
      "https://example.com/p?ref=1&utm_source=old#buy",
      { source: "youtube", medium: "video" },
    );
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("ref")).toBe("1");
    expect(parsed.searchParams.get("utm_source")).toBe("youtube");
    expect(parsed.hash).toBe("#buy");
    expect(url?.match(/utm_source/g)).toHaveLength(1);
  });
  it("skips empty values and removes explicitly-cleared ones", () => {
    const url = buildUtmUrl("https://example.com/?utm_campaign=x", {
      source: "fb",
      campaign: "",
    });
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("utm_source")).toBe("fb");
    expect(parsed.searchParams.has("utm_campaign")).toBe(false);
  });
  it("rejects invalid and non-http URLs", () => {
    expect(buildUtmUrl("not a url", { source: "fb" })).toBeNull();
    expect(buildUtmUrl("ftp://example.com", { source: "fb" })).toBeNull();
    expect(buildUtmUrl("", { source: "fb" })).toBeNull();
  });
});

describe("campaignTags", () => {
  it("collects distinct sorted tags, ignoring blanks", () => {
    expect(
      campaignTags([
        { campaign: "eid" },
        { campaign: null },
        { campaign: " winter " },
        { campaign: "eid" },
        {},
      ]),
    ).toEqual(["eid", "winter"]);
  });
});
