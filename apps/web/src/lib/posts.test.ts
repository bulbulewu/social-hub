// Tests for the labels-on-create behaviour (Meta workstream, item 5):
// every post created after this update is inserted with labels
// ["Voice of Deen Dastaan"] (posts.labels, migration 0022). Existing
// rows are never retagged — the insert row is the only place the
// label is set. The row builder is tested directly because createPost
// itself lives in the PostsProvider (React render + Supabase) and
// cannot run in the node vitest environment.
import { describe, expect, it } from "vitest";
import {
  NEW_POST_LABELS,
  buildPostInsertRow,
  insertPostRowWithLabelsFallback,
  isMissingColumnError,
} from "./posts";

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

describe("insert without migration 0022 (no labels column)", () => {
  const missingLabelsError = {
    code: "PGRST204",
    message: "Could not find the 'labels' column of 'posts' in the schema cache",
  };

  it("inserts with labels when the column exists (single attempt)", async () => {
    const seen: Record<string, unknown>[] = [];
    const result = await insertPostRowWithLabelsFallback(async (row) => {
      seen.push(row);
      return { error: null };
    }, buildPostInsertRow({
      id: "post_1", workspaceId: "ws_1", body: "A", media: [], status: "draft",
      scheduledAt: null, youtubePrivacy: null, isEvergreen: false,
      recycleIntervalDays: null, evergreenPaused: false, createdBy: "user_1",
    }));
    expect(result.error).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.labels).toEqual(["Voice of Deen Dastaan"]);
  });

  it("retries once without labels when PostgREST reports the missing column", async () => {
    const seen: Record<string, unknown>[] = [];
    const result = await insertPostRowWithLabelsFallback(async (row) => {
      seen.push(row);
      return seen.length === 1 ? { error: missingLabelsError } : { error: null };
    }, buildPostInsertRow({
      id: "post_1", workspaceId: "ws_1", body: "A", media: [], status: "draft",
      scheduledAt: null, youtubePrivacy: null, isEvergreen: false,
      recycleIntervalDays: null, evergreenPaused: false, createdBy: "user_1",
    }));
    expect(result.error).toBeNull();
    expect(seen).toHaveLength(2);
    expect(seen[0]?.labels).toEqual(["Voice of Deen Dastaan"]);
    expect(seen[1]).not.toHaveProperty("labels");
    expect(seen[1]).toMatchObject({ id: "post_1", workspace_id: "ws_1" });
  });

  it("does NOT retry other errors (RLS, NOT NULL) — returns them as-is", async () => {
    const rlsError = { code: "42501", message: "new row violates row-level security policy" };
    const seen: Record<string, unknown>[] = [];
    const result = await insertPostRowWithLabelsFallback(async (row) => {
      seen.push(row);
      return { error: rlsError };
    }, buildPostInsertRow({
      id: "post_1", workspaceId: "ws_1", body: "A", media: [], status: "draft",
      scheduledAt: null, youtubePrivacy: null, isEvergreen: false,
      recycleIntervalDays: null, evergreenPaused: false, createdBy: "user_1",
    }));
    expect(result.error).toBe(rlsError);
    expect(seen).toHaveLength(1);
  });

  it("isMissingColumnError only matches the named column + not-found wording", () => {
    expect(isMissingColumnError(missingLabelsError, "labels")).toBe(true);
    expect(isMissingColumnError(missingLabelsError, "body")).toBe(false);
    expect(isMissingColumnError({ code: "42501", message: "denied" }, "labels")).toBe(false);
    expect(isMissingColumnError(null, "labels")).toBe(false);
    expect(
      isMissingColumnError({ message: "Could not find the 'labels' column" }, "labels"),
    ).toBe(true);
  });
});
