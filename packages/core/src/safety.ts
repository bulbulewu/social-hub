// Approval + posting safety (v0.4.0 Phase 3, spec item 9).
//
// Pure rules shared by the web UI (Composer, Calendar, bulk import)
// and the scheduler Worker, so the browser warning and the server
// enforcement can never drift apart:
//
//  - Approval: when a workspace requires approval, a post may only
//    become `scheduled` through an approver (owner/approver role or
//    an explicit approve action). Everyone else lands in
//    `pending_approval`, which the scheduler never publishes.
//  - Rate guard: scheduling more than RATE_LIMIT_PER_DAY posts for
//    one platform on one local day (workspace timezone) WARNS — it
//    never hard-blocks; the user confirms the override.
//  - Duplicate guard: an identical post (normalized text + links +
//    platform/account) within 24 hours of a scheduled / published /
//    pending-approval post in the SAME workspace is blocked unless
//    the user explicitly overrides. The Phase 2 bulk link+platform
//    warning (bulkSchedule.findBulkDuplicates) stays as the earlier,
//    broader warning; this is the stricter identical-post rule.
//  - Audit metadata sanitization: secrets never reach the audit log.

import { extractLinks } from "./bulkSchedule";

/** Warn when a platform would exceed this many posts on one day. */
export const RATE_LIMIT_PER_DAY = 5;

/** Identical posts closer than this are duplicates. */
export const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export type ApprovalPostStatus =
  | "draft"
  | "pending_approval"
  | "scheduled"
  | "published"
  | "failed";

/**
 * Status a post gets when its author asks to schedule it.
 * Approval ON + author cannot approve -> pending_approval (the
 * scheduler never touches it). Approval OFF, or an approver
 * scheduling directly -> scheduled. No time -> draft either way.
 */
export function statusForSchedule(input: {
  approvalRequired: boolean;
  canApprove: boolean;
  scheduledAt: string | null;
}): ApprovalPostStatus {
  if (!input.scheduledAt) return "draft";
  if (input.approvalRequired && !input.canApprove) return "pending_approval";
  return "scheduled";
}

/**
 * May the scheduler publish this post? Fail closed: only a
 * `scheduled` post publishes, and when the workspace requires
 * approval the post must carry an approval stamp (approved_at)
 * unless approval state is unknown (pre-migration 0024 — the
 * caller passes approvalRequired=null and the legacy status-only
 * rule applies, documented in docs/PROGRESS.md).
 */
export function schedulerMayPublish(input: {
  postStatus: string;
  approvalRequired: boolean | null;
  approvedAt: string | null | undefined;
}): { ok: boolean; reason?: "not_scheduled" | "unapproved" } {
  if (input.postStatus !== "scheduled") return { ok: false, reason: "not_scheduled" };
  if (input.approvalRequired === true && !input.approvedAt) {
    return { ok: false, reason: "unapproved" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Duplicate identical posts (24h)
// ---------------------------------------------------------------------------

/** Normalize post text for identity comparison: Unicode NFC,
 *  collapsed whitespace, trimmed, case-folded. Bangla script is
 *  preserved (NFC only composes; it never transliterates). */
export function normalizePostText(body: string): string {
  return (body ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeDuplicateLink(link: string): string {
  return link.trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * Identity fingerprint of one post target: normalized text (links
 * included in the text, plus any explicit link), sorted normalized
 * links, platform and account. Two targets with the same
 * fingerprint are "identical" for the duplicate guard. Account id
 * may be empty when the caller only knows the platform (Composer
 * platform checkboxes) — then platform alone scopes the match, and
 * an existing target with a known account still matches.
 */
export function duplicateFingerprint(input: {
  body: string;
  link?: string | null;
  platform: string;
  accountId?: string | null;
}): string {
  const links = new Set(extractLinks(input.body).map(normalizeDuplicateLink));
  if (input.link?.trim()) links.add(normalizeDuplicateLink(input.link));
  // Links inside the text are compared in normalized form too, so
  // EXAMPLE.com/a/ and example.com/a are the same post.
  let body = input.body;
  for (const link of extractLinks(input.body)) {
    body = body.split(link).join(normalizeDuplicateLink(link));
  }
  return [
    normalizePostText(body),
    [...links].sort().join(","),
    input.platform,
    input.accountId ?? "",
  ].join("|");
}

export interface SafetyPostLike {
  id: string;
  workspaceId: string;
  body: string;
  status: string;
  scheduledAt?: string | null;
  /** Target-level publish times, when known. */
  targets: {
    platform: string;
    socialAccountId?: string | null;
    status?: string;
    publishedAt?: string | null;
  }[];
  lastPublishedAt?: string | null;
  createdAt?: string | null;
}

export interface DuplicateCandidate {
  body: string;
  link?: string | null;
  platform: string;
  accountId?: string | null;
  /** When the candidate would go out (ISO). */
  at: string;
  /** Exclude this post id (editing / rescheduling itself). */
  excludePostId?: string;
}

export interface DuplicateHit {
  platform: string;
  accountId: string | null;
  existingPostId: string;
  existingStatus: string;
  /** ISO time of the existing post the candidate collides with. */
  existingAt: string;
}

const DUPLICATE_STATUSES = new Set(["scheduled", "published", "pending_approval"]);

/** The time a post counts at for duplicate purposes. */
function postTime(post: SafetyPostLike): string | null {
  if (post.status === "published") {
    const targetTimes = post.targets
      .map((t) => t.publishedAt)
      .filter((t): t is string => Boolean(t))
      .sort();
    return targetTimes[0] ?? post.lastPublishedAt ?? post.scheduledAt ?? post.createdAt ?? null;
  }
  return post.scheduledAt ?? post.createdAt ?? null;
}

function fingerprintsMatch(
  candidate: DuplicateCandidate,
  post: SafetyPostLike,
  target: SafetyPostLike["targets"][number],
): boolean {
  if (target.platform !== candidate.platform) return false;
  // Account scoping: when both sides know the account, they must be
  // the same account; when either side is platform-only, the
  // platform match is enough (never weaker than Phase 2).
  if (
    candidate.accountId &&
    target.socialAccountId &&
    candidate.accountId !== target.socialAccountId
  ) {
    return false;
  }
  const a = duplicateFingerprint({
    body: candidate.body,
    link: candidate.link,
    platform: candidate.platform,
    accountId: null,
  });
  const b = duplicateFingerprint({
    body: post.body,
    platform: target.platform,
    accountId: null,
  });
  return a === b;
}

/**
 * Identical-post duplicates for one candidate target, inside one
 * workspace only. A hit needs: same fingerprint, existing status
 * scheduled/published/pending_approval, and |candidate time −
 * existing time| <= 24h.
 */
export function findIdenticalDuplicates(
  candidate: DuplicateCandidate,
  existingPosts: SafetyPostLike[],
  workspaceId: string,
): DuplicateHit[] {
  const atMs = Date.parse(candidate.at);
  if (Number.isNaN(atMs)) return [];
  const hits: DuplicateHit[] = [];
  for (const post of existingPosts) {
    if (post.workspaceId !== workspaceId) continue;
    if (candidate.excludePostId && post.id === candidate.excludePostId) continue;
    if (!DUPLICATE_STATUSES.has(post.status)) continue;
    const existingAt = postTime(post);
    if (!existingAt) continue;
    const existingMs = Date.parse(existingAt);
    if (Number.isNaN(existingMs)) continue;
    if (Math.abs(atMs - existingMs) > DUPLICATE_WINDOW_MS) continue;
    for (const target of post.targets) {
      if (!fingerprintsMatch(candidate, post, target)) continue;
      hits.push({
        platform: target.platform,
        accountId: target.socialAccountId ?? candidate.accountId ?? null,
        existingPostId: post.id,
        existingStatus: post.status,
        existingAt,
      });
      break; // one hit per existing post is enough to block/warn
    }
  }
  return hits;
}

/**
 * Duplicate check for a whole batch (bulk import): each candidate
 * is checked against existing posts AND against earlier candidates
 * in the batch. Returns hits keyed by candidate index.
 */
export function findBatchIdenticalDuplicates(
  candidates: DuplicateCandidate[],
  existingPosts: SafetyPostLike[],
  workspaceId: string,
): Map<number, DuplicateHit[]> {
  const out = new Map<number, DuplicateHit[]>();
  const earlier: SafetyPostLike[] = [];
  candidates.forEach((candidate, index) => {
    const hits = [
      ...findIdenticalDuplicates(candidate, existingPosts, workspaceId),
      ...findIdenticalDuplicates(candidate, earlier, workspaceId),
    ];
    if (hits.length > 0) out.set(index, hits);
    earlier.push({
      id: `batch-${index}`,
      workspaceId,
      body: candidate.link && !candidate.body.includes(candidate.link)
        ? `${candidate.body} ${candidate.link}`
        : candidate.body,
      status: "scheduled",
      scheduledAt: candidate.at,
      targets: [
        {
          platform: candidate.platform,
          socialAccountId: candidate.accountId ?? null,
          status: "pending",
        },
      ],
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Rate guard (>5 posts/day/platform warns)
// ---------------------------------------------------------------------------

/** Local calendar day (YYYY-MM-DD) of an ISO instant in a timezone. */
export function localDayKey(iso: string, timezone: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const day = `${get("year")}-${get("month")}-${get("day")}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
  } catch {
    return null;
  }
}

export interface RateCandidate {
  platform: string;
  at: string;
  excludePostId?: string;
}

export interface RateWarning {
  platform: string;
  /** Local day YYYY-MM-DD in the workspace timezone. */
  day: string;
  timezone: string;
  /** Already scheduled/pending/published that day for the platform. */
  existingCount: number;
  /** New posts this action would add that day. */
  addedCount: number;
  totalCount: number;
  limit: number;
}

/**
 * Rate warnings for adding `candidates` on top of the workspace's
 * existing scheduled / pending-approval / published posts. Counts
 * are per platform per LOCAL day (workspace timezone, default
 * Asia/Dhaka). Warn-only: callers show the warning and let the
 * user confirm; nothing here blocks.
 */
export function rateLimitWarnings(
  candidates: RateCandidate[],
  existingPosts: SafetyPostLike[],
  workspaceId: string,
  timezone = "Asia/Dhaka",
  limit = RATE_LIMIT_PER_DAY,
): RateWarning[] {
  const excluded = new Set(
    candidates.map((c) => c.excludePostId).filter((id): id is string => Boolean(id)),
  );
  const existingCounts = new Map<string, number>();
  for (const post of existingPosts) {
    if (post.workspaceId !== workspaceId) continue;
    if (excluded.has(post.id)) continue;
    if (!DUPLICATE_STATUSES.has(post.status)) continue;
    const at = postTime(post);
    if (!at) continue;
    const day = localDayKey(at, timezone);
    if (!day) continue;
    const platforms = new Set(post.targets.map((t) => t.platform));
    for (const platform of platforms) {
      const key = `${platform}|${day}`;
      existingCounts.set(key, (existingCounts.get(key) ?? 0) + 1);
    }
  }
  const addedCounts = new Map<string, number>();
  for (const candidate of candidates) {
    const day = localDayKey(candidate.at, timezone);
    if (!day) continue;
    const key = `${candidate.platform}|${day}`;
    addedCounts.set(key, (addedCounts.get(key) ?? 0) + 1);
  }
  const warnings: RateWarning[] = [];
  for (const [key, addedCount] of addedCounts) {
    const [platform, day] = key.split("|");
    const existingCount = existingCounts.get(key) ?? 0;
    const totalCount = existingCount + addedCount;
    if (totalCount > limit) {
      warnings.push({
        platform,
        day,
        timezone,
        existingCount,
        addedCount,
        totalCount,
        limit,
      });
    }
  }
  return warnings.sort(
    (a, b) => a.day.localeCompare(b.day) || a.platform.localeCompare(b.platform),
  );
}

// ---------------------------------------------------------------------------
// Audit log sanitization
// ---------------------------------------------------------------------------

export const AUDIT_ACTIONS = [
  "account.connected",
  "account.disconnected",
  "account.test_post",
  "post.scheduled",
  "post.submitted_for_approval",
  "post.approved",
  "post.rejected",
  "post.rescheduled",
  "post.cancelled",
  "post.published",
  "post.failed",
  "post.duplicate_override",
  "post.rate_override",
  "workspace.approval_setting_changed",
  "analytics.refreshed",
  "youtube.channel_added",
  "youtube.channel_removed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const SECRET_KEY_RE =
  /(token|secret|password|passwd|api[_-]?key|authorization|auth|credential|cookie|session|private|bearer)/i;
const SECRET_VALUE_RE =
  /(Bearer\s+[A-Za-z0-9._~+/=-]{8,}|EAA[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9._-]+|sk-[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,})/g;

/** Strip anything that looks like a credential from a string. */
export function sanitizeAuditText(value: string, maxLength = 300): string {
  return value.replace(SECRET_VALUE_RE, "[redacted]").slice(0, maxLength);
}

/**
 * Deep-sanitize audit metadata: secret-named keys are dropped,
 * strings are credential-scrubbed and truncated, nesting and
 * array sizes are capped. Post bodies are never stored whole —
 * callers pass a short preview and it is capped here too.
 */
export function sanitizeAuditMetadata(
  input: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input).slice(0, 24)) {
    if (SECRET_KEY_RE.test(key)) continue;
    out[key] = sanitizeValue(value, 0);
  }
  return out;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return sanitizeAuditText(value, depth === 0 ? 300 : 160);
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 12).map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object" && depth < 2) {
    return sanitizeAuditMetadata(value as Record<string, unknown>);
  }
  return undefined;
}
