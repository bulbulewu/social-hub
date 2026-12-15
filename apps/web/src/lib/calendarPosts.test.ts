// Calendar rules tests (v0.4.0 Phase 2, Acceptance F).
// Mocked posts only — no live publishing, no network. The posts
// store wiring (workspace-scoped update + rollback) is pinned from
// source, the repo's usual approach for hook code that cannot render
// in vitest's node environment.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Post } from "./demo";
import {
  CANCELLED_LABEL,
  canCancelPost,
  canMovePost,
  checkMove,
  groupPostsByDay,
  isCancelledPost,
  postLinkPreview,
  postLocalParts,
  statusAfterMove,
} from "./calendarPosts";

const NOW = new Date("2026-12-15T00:00:00Z");
const TZ = "Asia/Dhaka";

function makePost(patch: Partial<Post>): Post {
  return {
    id: "post-1",
    workspaceId: "ws-1",
    body: "শুভ সকাল!\nhttps://example.com/offer",
    media: [],
    status: "scheduled",
    scheduledAt: "2027-01-05T04:30:00.000Z", // 10:30 Dhaka
    createdBy: "user-1",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    targets: [
      { id: "t1", postId: "post-1", platform: "facebook", status: "pending" },
      { id: "t2", postId: "post-1", platform: "instagram", status: "pending" },
    ],
    ...patch,
  };
}

describe("calendar mapping (Acceptance F)", () => {
  it("shows the correct local date/time in Asia/Dhaka", () => {
    const posts = [
      makePost({ id: "a", scheduledAt: "2027-01-05T04:30:00.000Z" }),
      makePost({ id: "b", scheduledAt: "2027-01-05T18:30:00.000Z" }), // Jan 6 00:30 Dhaka
      makePost({ id: "c", scheduledAt: null, status: "draft" }),
    ];
    const byDay = groupPostsByDay(posts, "ws-1", TZ);
    expect(byDay.get("2027-01-05")?.map((p) => p.id)).toEqual(["a"]);
    expect(byDay.get("2027-01-06")?.map((p) => p.id)).toEqual(["b"]);
    expect(postLocalParts(posts[0]!, TZ)).toEqual({
      date: "2027-01-05",
      time: "10:30",
    });
    expect(postLinkPreview(posts[0]!)).toBe("https://example.com/offer");
  });

  it("never maps another workspace's posts", () => {
    const posts = [
      makePost({ id: "mine" }),
      makePost({ id: "theirs", workspaceId: "ws-2" }),
    ];
    const byDay = groupPostsByDay(posts, "ws-1", TZ);
    const all = [...byDay.values()].flat().map((p) => p.id);
    expect(all).toEqual(["mine"]);
  });
});

describe("drag-reschedule guards (Acceptance F)", () => {
  it("a scheduled post can move to a future time; past is refused", () => {
    const post = makePost({});
    expect(checkMove(post, "2027-01-10T04:30:00.000Z", NOW)).toEqual({ ok: true });
    expect(checkMove(post, "2026-12-01T04:30:00.000Z", NOW)).toEqual({
      ok: false,
      reason: "past",
    });
  });

  it("published posts cannot move (status or any published target)", () => {
    expect(canMovePost(makePost({ status: "published" }), NOW)).toEqual({
      ok: false,
      reason: "published",
    });
    const partial = makePost({
      targets: [
        { id: "t1", postId: "post-1", platform: "facebook", status: "published" },
        { id: "t2", postId: "post-1", platform: "instagram", status: "pending" },
      ],
    });
    expect(canMovePost(partial, NOW).ok).toBe(false);
  });

  it("a post being published right now (fresh lock) cannot move", () => {
    const publishing = makePost({
      targets: [
        {
          id: "t1",
          postId: "post-1",
          platform: "facebook",
          status: "pending",
          lockedAt: new Date(NOW.getTime() - 60_000).toISOString(),
        },
      ],
    });
    expect(canMovePost(publishing, NOW)).toEqual({
      ok: false,
      reason: "publishing",
    });
    // A stale lock (crashed run) does not block forever.
    const stale = makePost({
      targets: [
        {
          id: "t1",
          postId: "post-1",
          platform: "facebook",
          status: "pending",
          lockedAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
        },
      ],
    });
    expect(canMovePost(stale, NOW).ok).toBe(true);
  });

  it("cancelled posts cannot be dragged back", () => {
    const cancelled = makePost({
      status: "draft",
      scheduledAt: null,
      labels: [CANCELLED_LABEL],
    });
    expect(isCancelledPost(cancelled)).toBe(true);
    expect(canMovePost(cancelled, NOW)).toEqual({
      ok: false,
      reason: "cancelled",
    });
  });

  it("status after move respects approval", () => {
    const draft = makePost({ status: "draft", scheduledAt: null });
    expect(
      statusAfterMove(draft, { approvalRequired: true, canApprove: false }),
    ).toBe("pending_approval");
    expect(
      statusAfterMove(draft, { approvalRequired: true, canApprove: true }),
    ).toBe("scheduled");
    expect(
      statusAfterMove(makePost({ status: "pending_approval" }), {
        approvalRequired: false,
        canApprove: true,
      }),
    ).toBe("pending_approval");
    expect(
      statusAfterMove(makePost({ status: "failed" }), {
        approvalRequired: false,
        canApprove: false,
      }),
    ).toBe("scheduled");
  });
});

describe("cancel one, the other two remain (Acceptance F)", () => {
  it("cancel eligibility + resulting state keep history", () => {
    const posts = [
      makePost({ id: "a" }),
      makePost({ id: "b", scheduledAt: "2027-01-06T04:30:00.000Z" }),
      makePost({ id: "c", scheduledAt: "2027-01-07T04:30:00.000Z" }),
    ];
    expect(canCancelPost(posts[0]!, NOW).ok).toBe(true);
    // The store's cancel transition: draft + no time + cancelled
    // label, targets/history untouched.
    const cancelled: Post = {
      ...posts[0]!,
      status: "draft",
      scheduledAt: null,
      labels: [CANCELLED_LABEL],
    };
    const after = [cancelled, posts[1]!, posts[2]!];
    const byDay = groupPostsByDay(after, "ws-1", TZ);
    const remaining = [...byDay.values()].flat().map((p) => p.id).sort();
    expect(remaining).toEqual(["b", "c"]);
    expect(cancelled.targets).toHaveLength(2);
    // Published history can never be cancelled away.
    expect(canCancelPost(makePost({ status: "published" }), NOW).ok).toBe(false);
  });
});

describe("data-layer wiring pins (mocked-store contract)", () => {
  const postsSrc = readFileSync(new URL("./posts.tsx", import.meta.url), "utf-8");
  const calendarSrc = readFileSync(
    new URL("../pages/Calendar.tsx", import.meta.url),
    "utf-8",
  );
  const bulkSrc = readFileSync(
    new URL("../components/BulkScheduleImport.tsx", import.meta.url),
    "utf-8",
  );

  it("reschedule/cancel are workspace-scoped with rollback on failure", () => {
    expect(postsSrc).toContain("checkMove(post, scheduledAt)");
    expect(postsSrc).toContain("canCancelPost(post)");
    expect(postsSrc).toContain('.eq("workspace_id", workspaceId)');
    expect(postsSrc).toContain("rollback the optimistic move");
    expect(postsSrc).toContain("wrong_workspace");
  });

  it("bulk create reports missing targets and removes orphans", () => {
    expect(postsSrc).toContain("requireTargets");
    expect(postsSrc).toContain("no_target_account");
    expect(postsSrc).toContain("missingPlatforms");
    // Exact account ids are re-validated against this workspace.
    expect(postsSrc).toContain("t.accountId === a.id");
  });

  it("workspace switch clears posts, calendar and bulk state", () => {
    expect(postsSrc).toContain("switched mid-load");
    expect(calendarSrc).toContain("setSelectedIds([])");
    expect(calendarSrc).toContain("setDetailId(null)");
    expect(bulkSrc).toContain("setRows([])");
    expect(bulkSrc).toContain("setSelectedKeys([])");
  });

  it("calendar drag is guarded and cancel needs confirmation", () => {
    expect(calendarSrc).toContain("draggable={movable}");
    expect(calendarSrc).toContain("cancelConfirmTitle");
    expect(calendarSrc).toContain("setConfirmCancel(true)");
  });

  it("bulk preview is editable/removable and confirm is explicit", () => {
    expect(bulkSrc).toContain("updateRow(row.id");
    expect(bulkSrc).toContain("removeRow");
    expect(bulkSrc).toContain("confirmSchedule");
    expect(bulkSrc).toContain("cancelImport");
    expect(bulkSrc).toContain('duplicateMode === "skip"');
  });
});
