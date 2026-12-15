// Calendar post rules (v0.4.0 Phase 2) — pure helpers shared by the
// Calendar page and the posts store, so the drag guard the UI shows
// and the guard the data layer enforces can never drift apart.
//
// Movable: draft (drag onto a day to schedule), scheduled,
// pending_approval, failed (drag to retry at a new time).
// Never movable: published (history), currently publishing (a fresh
// scheduler lock on any target), cancelled (draft + "cancelled"
// label after a cancel), or a post with an already-published target
// (moving it would re-post to that platform).

import { extractLinks, isPublishingNow } from "@social-hub/core";
import type { Post, PostStatus } from "./demo";
import { utcToZonedParts, zonedDayKey } from "./timezone";

export const CANCELLED_LABEL = "cancelled";

export type MoveRefusal =
  | "published"
  | "publishing"
  | "cancelled"
  | "past"
  | "not_found"
  | "wrong_workspace"
  | "error";

export interface MoveCheck {
  ok: boolean;
  reason?: MoveRefusal;
}

export function isCancelledPost(post: Post): boolean {
  return post.status === "draft" && (post.labels ?? []).includes(CANCELLED_LABEL);
}

export function isPublishedPost(post: Post): boolean {
  return (
    post.status === "published" ||
    post.targets.some((t) => t.status === "published")
  );
}

/** Can this post be drag-rescheduled (or time-edited) at all? */
export function canMovePost(post: Post, now: Date = new Date()): MoveCheck {
  if (isCancelledPost(post)) return { ok: false, reason: "cancelled" };
  if (isPublishingNow(post, now)) return { ok: false, reason: "publishing" };
  if (isPublishedPost(post)) return { ok: false, reason: "published" };
  return { ok: true };
}

/** Can this post's schedule be cancelled? Published history is kept. */
export function canCancelPost(post: Post, now: Date = new Date()): MoveCheck {
  if (isCancelledPost(post)) return { ok: false, reason: "cancelled" };
  if (isPublishingNow(post, now)) return { ok: false, reason: "publishing" };
  if (isPublishedPost(post)) return { ok: false, reason: "published" };
  if (!post.scheduledAt && post.status === "draft") {
    // Nothing scheduled to cancel.
    return { ok: false, reason: "cancelled" };
  }
  return { ok: true };
}

/**
 * Status after a successful move to `scheduledAt`. Drafts and failed
 * posts become scheduled (or pending approval when approval is
 * required and the mover cannot approve); pending stays pending;
 * scheduled stays scheduled.
 */
export function statusAfterMove(
  post: Post,
  opts: { approvalRequired: boolean; canApprove: boolean },
): PostStatus {
  if (post.status === "pending_approval") return "pending_approval";
  if (post.status === "scheduled") return "scheduled";
  return opts.approvalRequired && !opts.canApprove
    ? "pending_approval"
    : "scheduled";
}

/** Validate a concrete move target (guard + not in the past). */
export function checkMove(
  post: Post,
  scheduledAtIso: string,
  now: Date = new Date(),
): MoveCheck {
  const base = canMovePost(post, now);
  if (!base.ok) return base;
  const target = new Date(scheduledAtIso).getTime();
  if (Number.isNaN(target) || target <= now.getTime()) {
    return { ok: false, reason: "past" };
  }
  return { ok: true };
}

/**
 * Group posts by calendar day in the workspace timezone. Only the
 * given workspace's posts are included — callers pass the current
 * workspace's list, and this filter is the second line of defence.
 */
export function groupPostsByDay(
  posts: Post[],
  workspaceId: string | null,
  timezone: string,
): Map<string, Post[]> {
  const map = new Map<string, Post[]>();
  for (const post of posts) {
    if (!post.scheduledAt) continue;
    if (workspaceId && post.workspaceId !== workspaceId) continue;
    const key = zonedDayKey(post.scheduledAt, timezone);
    const list = map.get(key) ?? [];
    list.push(post);
    map.set(key, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""));
  }
  return map;
}

/** First link in the body, for the chip/detail preview. */
export function postLinkPreview(post: Post): string | null {
  return extractLinks(post.body)[0] ?? null;
}

/** Local date+time parts of a post in the workspace timezone. */
export function postLocalParts(
  post: Post,
  timezone: string,
): { date: string; time: string } | null {
  if (!post.scheduledAt) return null;
  return utcToZonedParts(post.scheduledAt, timezone);
}
