// Evergreen web helpers tests (Phase 11). Pure date math — mirrors
// backend/workers/scheduler/src/evergreen.test.ts.
import { describe, expect, it } from "vitest";
import {
  EVERGREEN_INTERVAL_OPTIONS,
  evergreenPosts,
  nextRecycleAt,
  nextRecycleAtForPost,
  normalizeIntervalDays,
} from "./evergreen";
import type { Post } from "./demo";

function post(over: Partial<Post>): Post {
  return {
    id: "post_1",
    workspaceId: "ws_1",
    body: "Hello",
    media: [],
    status: "published",
    scheduledAt: null,
    createdBy: "user_1",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    targets: [],
    ...over,
  };
}

describe("normalizeIntervalDays", () => {
  it("clamps into [1, 365] and defaults bad input to 30", () => {
    expect(normalizeIntervalDays(30)).toBe(30);
    expect(normalizeIntervalDays(0)).toBe(1);
    expect(normalizeIntervalDays(500)).toBe(365);
    expect(normalizeIntervalDays(undefined)).toBe(30);
    expect(normalizeIntervalDays("14")).toBe(14);
  });

  it("offers sane picker options", () => {
    expect([...EVERGREEN_INTERVAL_OPTIONS]).toEqual([7, 14, 30, 60, 90]);
  });
});

describe("nextRecycleAt", () => {
  it("adds the interval to the last publish; null when never published", () => {
    expect(nextRecycleAt("2026-11-03T10:00:00.000Z", 30)?.toISOString()).toBe(
      "2026-12-03T10:00:00.000Z",
    );
    expect(nextRecycleAt(null, 30)).toBeNull();
    expect(nextRecycleAt(undefined, 30)).toBeNull();
  });

  it("nextRecycleAtForPost returns null for non-evergreen posts", () => {
    expect(
      nextRecycleAtForPost(post({ lastPublishedAt: "2026-11-03T10:00:00.000Z" })),
    ).toBeNull();
    expect(
      nextRecycleAtForPost(
        post({ isEvergreen: true, lastPublishedAt: "2026-11-03T10:00:00.000Z" }),
      )?.toISOString(),
    ).toBe("2026-12-03T10:00:00.000Z");
  });
});

describe("evergreenPosts", () => {
  it("filters to evergreen posts, soonest recycle first", () => {
    const list = evergreenPosts([
      post({ id: "a", isEvergreen: true, lastPublishedAt: "2026-11-23T10:00:00.000Z" }),
      post({ id: "b", body: "plain" }),
      post({
        id: "c",
        isEvergreen: true,
        recycleIntervalDays: 7,
        lastPublishedAt: "2026-11-23T10:00:00.000Z",
      }),
      post({ id: "d", isEvergreen: true, lastPublishedAt: null }),
    ]);
    // c recycles 7 days after Nov 23, a after 30 days, d never published.
    expect(list.map((p) => p.id)).toEqual(["c", "a", "d"]);
  });
});
