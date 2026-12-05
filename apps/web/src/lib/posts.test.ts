// Tests for the labels-on-create behaviour (Meta workstream, item 5):
// every post created after this update is inserted with labels
// ["Voice of Deen Dastaan"] (posts.labels, migration 0022). Existing
// rows are never retagged — the insert row is the only place the
// label is set. The row builder is tested directly because createPost
// itself lives in the PostsProvider (React render + Supabase) and
// cannot run in the node vitest environment.
import { describe, expect, it } from "vitest";
import { NEW_POST_LABELS, buildPostInsertRow } from "./posts";

describe("labels on create", () => {
  it("labels new posts Voice of Deen Dastaan", () => {
    expect([...NEW_POST_LABELS]).toEqual(["Voice of Deen Dastaan"]);
  });

  it("includes the label in the inserted row, with the other fields untouched", () => {
    const row = buildPostInsertRow({
      id: "post_1",
      workspaceId: "ws_1",
      body: "Hello",
      media: [],
      status: "draft",
      scheduledAt: null,
      youtubePrivacy: null,
      isEvergreen: false,
      recycleIntervalDays: null,
      evergreenPaused: false,
      createdBy: "user_1",
    });
    expect(row.labels).toEqual(["Voice of Deen Dastaan"]);
    expect(row).toMatchObject({
      id: "post_1",
      workspace_id: "ws_1",
      body: "Hello",
      status: "draft",
      created_by: "user_1",
    });
  });

  it("gives each insert its own labels array (no shared mutable state)", () => {
    const first = buildPostInsertRow({
      id: "post_1",
      workspaceId: "ws_1",
      body: "A",
      media: [],
      status: "draft",
      scheduledAt: null,
      youtubePrivacy: null,
      isEvergreen: false,
      recycleIntervalDays: null,
      evergreenPaused: false,
      createdBy: "user_1",
    });
    (first.labels as string[]).push("tampered");
    const second = buildPostInsertRow({
      id: "post_2",
      workspaceId: "ws_1",
      body: "B",
      media: [],
      status: "draft",
      scheduledAt: null,
      youtubePrivacy: null,
      isEvergreen: false,
      recycleIntervalDays: null,
      evergreenPaused: false,
      createdBy: "user_1",
    });
    expect(second.labels).toEqual(["Voice of Deen Dastaan"]);
  });
});
