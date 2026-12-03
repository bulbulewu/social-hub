// Page-id guard tests — used by the browser Back/Forward support in
// App.tsx, which restores the page from history.state on popstate.
// Anything that is not a known page id must be rejected so a stale or
// foreign history entry never switches the app to a bogus page.
import { describe, expect, it } from "vitest";
import { isPageId, PAGE_IDS } from "./pages";

describe("isPageId", () => {
  it("accepts every known page id", () => {
    for (const id of PAGE_IDS) {
      expect(isPageId(id)).toBe(true);
    }
  });

  it("rejects non-page values from history state", () => {
    expect(isPageId(null)).toBe(false);
    expect(isPageId(undefined)).toBe(false);
    expect(isPageId({})).toBe(false);
    expect(isPageId({ page: "media" })).toBe(false);
    expect(isPageId("")).toBe(false);
    expect(isPageId("media ")).toBe(false);
    expect(isPageId("Media")).toBe(false);
    expect(isPageId("home")).toBe(false);
    expect(isPageId(42)).toBe(false);
  });
});
