// Composer schedule-confirm flow (B5): Confirm creates exactly one post,
// Cancel creates none, and editing confirms an UPDATE — never a duplicate.
// Pure-helper tests in the Updates.test.ts style (vitest runs in a node
// environment with no DOM harness, so the dialog's decision + summary
// logic lives in lib/scheduleConfirm.ts and is tested here).
import { describe, expect, it } from "vitest";
import {
  CONFIRM_BODY_PREVIEW_LIMIT,
  buildScheduleConfirmSummary,
  resolveScheduleAction,
  truncateConfirmBody,
} from "./scheduleConfirm";

describe("resolveScheduleAction (B5)", () => {
  it("confirm with no post being edited creates exactly one post", () => {
    expect(resolveScheduleAction(null, true)).toBe("create");
  });

  it("confirm while editing updates that post instead of creating one", () => {
    expect(resolveScheduleAction("post_1", true)).toBe("update");
  });

  it("cancel creates nothing — new post or edit alike", () => {
    expect(resolveScheduleAction(null, false)).toBe("none");
    expect(resolveScheduleAction("post_1", false)).toBe("none");
  });
});

describe("truncateConfirmBody (B5)", () => {
  it("keeps a short body whole", () => {
    expect(truncateConfirmBody("  Hello world  ")).toBe("Hello world");
  });

  it("truncates a very long body to the preview limit with an ellipsis", () => {
    const long = "x".repeat(CONFIRM_BODY_PREVIEW_LIMIT + 50);
    const preview = truncateConfirmBody(long);
    expect(preview.length).toBe(CONFIRM_BODY_PREVIEW_LIMIT + 1);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("a body exactly at the limit is not truncated", () => {
    const exact = "y".repeat(CONFIRM_BODY_PREVIEW_LIMIT);
    expect(truncateConfirmBody(exact)).toBe(exact);
  });
});

describe("buildScheduleConfirmSummary (B5)", () => {
  it("shows the body, platforms and formatted schedule time", () => {
    const summary = buildScheduleConfirmSummary({
      body: "Hello Facebook!",
      platformLabels: ["Facebook", "Telegram"],
      scheduledText: "6 Dec 2026, 10:30 (Asia/Dhaka)",
      noScheduleText: "Without a time it stays a draft.",
    });
    expect(summary.bodyPreview).toBe("Hello Facebook!");
    expect(summary.platformsText).toBe("Facebook, Telegram");
    expect(summary.scheduleText).toBe("6 Dec 2026, 10:30 (Asia/Dhaka)");
    expect(summary.hasSchedule).toBe(true);
  });

  it("shows the no-schedule text when no date/time is set (saves as draft)", () => {
    const summary = buildScheduleConfirmSummary({
      body: "Draft post",
      platformLabels: ["Facebook"],
      scheduledText: null,
      noScheduleText: "Without a time it stays a draft.",
    });
    expect(summary.scheduleText).toBe("Without a time it stays a draft.");
    expect(summary.hasSchedule).toBe(false);
  });

  it("truncates a very long body in the summary", () => {
    const summary = buildScheduleConfirmSummary({
      body: "z".repeat(500),
      platformLabels: ["Facebook"],
      scheduledText: null,
      noScheduleText: "Without a time it stays a draft.",
    });
    expect(summary.bodyPreview.endsWith("…")).toBe(true);
    expect(summary.bodyPreview.length).toBe(CONFIRM_BODY_PREVIEW_LIMIT + 1);
  });
});
