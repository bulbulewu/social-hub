// Tests for lib/targetRebuild — the plan that keeps a published
// target's evidence when a post is edited.
//
// Regression coverage for the 2026-12-05 bug: editing the Day 2 post
// ("শাশুড়ি বনাম বউ: রিমোট যুদ্ধ") after it published to YouTube
// deleted its published post_targets row and re-inserted it as
// pending, so the UI showed "Pending" for a video that was already
// live. A kept row must never appear in deleteIds or be re-inserted.
import { describe, expect, it } from "vitest";
import { planTargetRebuild } from "./targetRebuild";

const POST_ID = "post-1";
const YT_ACCOUNT = "acc-yt";
const X_ACCOUNT = "acc-x";

describe("planTargetRebuild", () => {
  it("keeps a published YouTube row when the platform is still selected", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [
        {
          id: "target-yt",
          social_account_id: YT_ACCOUNT,
          provider: "youtube",
        },
      ],
      [
        { id: YT_ACCOUNT, provider: "youtube" },
        { id: X_ACCOUNT, provider: "x" },
      ],
      ["youtube"],
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.insertRows).toEqual([]);
  });

  it("inserts a pending row only for a newly added platform", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [
        {
          id: "target-yt",
          social_account_id: YT_ACCOUNT,
          provider: "youtube",
        },
      ],
      [
        { id: YT_ACCOUNT, provider: "youtube" },
        { id: X_ACCOUNT, provider: "x" },
      ],
      ["youtube", "x"],
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.insertRows).toEqual([
      { post_id: POST_ID, social_account_id: X_ACCOUNT, status: "pending" },
    ]);
  });

  it("deletes the row of a removed platform", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [
        {
          id: "target-yt",
          social_account_id: YT_ACCOUNT,
          provider: "youtube",
        },
        { id: "target-x", social_account_id: X_ACCOUNT, provider: "x" },
      ],
      [
        { id: YT_ACCOUNT, provider: "youtube" },
        { id: X_ACCOUNT, provider: "x" },
      ],
      ["youtube"],
    );
    expect(plan.deleteIds).toEqual(["target-x"]);
    expect(plan.insertRows).toEqual([]);
  });

  it("replaces a row whose account changed (reconnect) with a fresh pending row", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [
        {
          id: "target-yt",
          social_account_id: "acc-yt-old",
          provider: "youtube",
        },
      ],
      [{ id: YT_ACCOUNT, provider: "youtube" }],
      ["youtube"],
    );
    expect(plan.deleteIds).toEqual(["target-yt"]);
    expect(plan.insertRows).toEqual([
      { post_id: POST_ID, social_account_id: YT_ACCOUNT, status: "pending" },
    ]);
  });

  it("inserts nothing for a selected platform with no connected account", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [],
      [{ id: YT_ACCOUNT, provider: "youtube" }],
      ["youtube", "x"],
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.insertRows).toEqual([
      { post_id: POST_ID, social_account_id: YT_ACCOUNT, status: "pending" },
    ]);
  });

  it("keeps a row whose provider could not be resolved instead of deleting evidence", () => {
    const plan = planTargetRebuild(
      POST_ID,
      [{ id: "target-?", social_account_id: YT_ACCOUNT, provider: null }],
      [{ id: YT_ACCOUNT, provider: "youtube" }],
      ["youtube"],
    );
    expect(plan.deleteIds).toEqual([]);
  });
});
