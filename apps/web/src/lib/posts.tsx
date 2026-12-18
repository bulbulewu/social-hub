// Posts store — the posts/post_targets shape from
// backend/supabase/migrations/0001_init.sql.
//
// Demo mode (no Supabase project yet): posts live in localStorage and are
// labelled "ডেমো মোড" in the UI. Nothing is really published.
// Live mode: the same shape is read/written through the Supabase tables
// (posts + post_targets joined via social_accounts for the platform).
//
// Approval (PRD non-goal: "No publishing without approval by default"):
// approvalRequired defaults to ON. Editors submit drafts for approval;
// owners/approvers approve or reject. A post only becomes `scheduled`
// after approval (or immediately when approval is switched off).
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { appMode, supabase } from "./supabase";
import { useAuth } from "./auth";
import {
  loadDemoPosts,
  loadDemoWorkspaces,
  newId,
  saveDemoPosts,
  saveDemoWorkspaces,
  type DemoPlatform,
  type Post,
  type PostMediaItem,
  type PostStatus,
  type PostTarget,
} from "./demo";
import { DEFAULT_TIMEZONE } from "./timezone";
import { planTargetRebuild } from "./targetRebuild";
import {
  CANCELLED_LABEL,
  canCancelPost,
  checkMove,
  statusAfterMove,
  type MoveCheck,
} from "./calendarPosts";
import {
  browserDemoStorage,
  migrateLegacyDemoKey,
  readScopedRawDemo,
  writeScopedRawDemo,
  type DemoStorageLike,
} from "./demoStore";
import type { YouTubePrivacy } from "@social-hub/providers";
import { statusForSchedule } from "@social-hub/core";
import { writeAuditLog } from "./audit";
import {
  applyBulkDelete,
  applyBulkReschedule,
  isUndoExpired,
  pruneExpiredOperations,
  undoBulkOperation,
  type BulkOperation,
  type BulkRefusal,
} from "@social-hub/core";

export type Role = "owner" | "editor" | "approver" | "viewer";

const APPROVAL_KEY = "sh_approval_required_v1";
const TIMEZONE_KEY = "sh_timezone_v1";
const BULK_OPS_KEY = "sh_bulk_operations_v1";

/**
 * Demo posts created before workspaces existed carry an empty
 * `workspaceId` (the Phase 1 draft migration in lib/demo.ts). They
 * belong to the user's first (original) workspace — assign them
 * there once, so they stop showing up in EVERY workspace (the old
 * refresh filter `!p.workspaceId || ...` leaked them everywhere).
 * Returns the list with orphans stamped, and whether anything changed.
 */
export function assignOrphanDemoPosts(
  posts: Post[],
  firstWorkspaceId: string | null,
): { posts: Post[]; changed: boolean } {
  if (!firstWorkspaceId) return { posts, changed: false };
  let changed = false;
  const next = posts.map((p) => {
    if (p.workspaceId) return p;
    changed = true;
    return { ...p, workspaceId: firstWorkspaceId };
  });
  return { posts: next, changed };
}

/** Demo posts visible in one workspace — strictly that workspace's rows. */
export function filterDemoPostsForWorkspace(posts: Post[], workspaceId: string): Post[] {
  return posts.filter((p) => p.workspaceId === workspaceId);
}

/** Read the approval/timezone setting for one workspace (demo
 *  storage). The legacy global value is migrated once into the
 *  owning workspace (see lib/demoStore.ts); a workspace that never
 *  saved its own value gets the default (approval ON, default
 *  timezone) — never another workspace's value. */
export function loadApprovalRequiredFor(
  storage: DemoStorageLike,
  workspaceId: string | null,
  ownerWorkspaceId: string | null,
): boolean {
  if (workspaceId) {
    migrateLegacyDemoKey(storage, APPROVAL_KEY, ownerWorkspaceId);
    const scoped = readScopedRawDemo(storage, APPROVAL_KEY, workspaceId);
    if (scoped === "off") return false;
    if (scoped === "on") return true;
  }
  return true; // Default ON — nothing publishes without approval.
}

export function loadTimezoneFor(
  storage: DemoStorageLike,
  workspaceId: string | null,
  ownerWorkspaceId: string | null,
): string {
  if (workspaceId) {
    migrateLegacyDemoKey(storage, TIMEZONE_KEY, ownerWorkspaceId);
    const scoped = readScopedRawDemo(storage, TIMEZONE_KEY, workspaceId);
    if (scoped) return scoped;
  }
  return DEFAULT_TIMEZONE;
}

/** Labels stamped on every post created after the Meta workstream
 *  (migration 0022: posts.labels text[] NOT NULL DEFAULT '{}').
 *  New posts are labelled "Voice of Deen Dastaan"; existing rows are
 *  never retagged. */
export const NEW_POST_LABELS: readonly string[] = ["Voice of Deen Dastaan"];

/** The `posts` row inserted for a new post. Pure, so the labels-on-
 *  create behaviour is unit-testable (the provider itself needs a
 *  React render + Supabase and cannot run in the node vitest env). */
export function buildPostInsertRow(input: {
  id: string;
  workspaceId: string;
  body: string;
  media: PostMediaItem[];
  status: PostStatus;
  scheduledAt: string | null;
  youtubePrivacy: YouTubePrivacy | null;
  isEvergreen: boolean;
  recycleIntervalDays: number | null;
  evergreenPaused: boolean;
  createdBy: string;
  /** Phase 3 (migration 0024) approval stamp + duplicate override. */
  approvedBy?: string | null;
  approvedAt?: string | null;
  duplicateOverride?: boolean;
  /** Phase C (migration 0025). */
  firstComment?: string | null;
  campaign?: string | null;
}): Record<string, unknown> {
  return {
    id: input.id,
    workspace_id: input.workspaceId,
    body: input.body,
    media: input.media,
    status: input.status,
    scheduled_at: input.scheduledAt,
    youtube_privacy: input.youtubePrivacy ?? null,
    is_evergreen: input.isEvergreen ?? false,
    recycle_interval_days: input.recycleIntervalDays ?? 30,
    evergreen_paused: input.evergreenPaused ?? false,
    created_by: input.createdBy,
    labels: [...NEW_POST_LABELS],
    ...(input.approvedBy !== undefined ? { approved_by: input.approvedBy } : {}),
    ...(input.approvedAt !== undefined ? { approved_at: input.approvedAt } : {}),
    ...(input.duplicateOverride !== undefined
      ? { duplicate_override: input.duplicateOverride }
      : {}),
    ...(input.firstComment !== undefined
      ? { first_comment: input.firstComment }
      : {}),
    ...(input.campaign !== undefined ? { campaign: input.campaign } : {}),
  };
}

export interface PostInsertError {
  code?: string;
  message?: string;
}

/** PostgREST "column does not exist" (PGRST204): "Could not find the
 *  'labels' column of 'posts' in the schema cache". The message names
 *  the column; the code alone does not, so both must agree. */
export function isMissingColumnError(
  error: PostInsertError | null | undefined,
  column: string,
): boolean {
  if (!error?.message) return false;
  return (
    error.message.includes(`'${column}'`) &&
    (error.message.includes("Could not find") || error.code === "PGRST204")
  );
}

/** Insert a new `posts` row, tolerating a live DB that has NOT applied
 *  migration 0022 yet (no `labels` column): if PostgREST rejects the
 *  insert for the missing `labels` column, retry ONCE without it, so
 *  post creation keeps working until 0022 is applied. Any other error
 *  (RLS, NOT NULL, network) is returned as-is, never retried. Pure
 *  except for the injected insert — unit-testable. */
const OPTIONAL_POST_COLUMNS = [
  "labels",
  "approved_by",
  "approved_at",
  "duplicate_override",
  "first_comment",
  "campaign",
] as const;

export async function insertPostRowWithLabelsFallback(
  insert: (row: Record<string, unknown>) => Promise<{ error: PostInsertError | null }>,
  row: Record<string, unknown>,
): Promise<{ error: PostInsertError | null }> {
  let current = row;
  for (let attempt = 0; attempt <= OPTIONAL_POST_COLUMNS.length; attempt++) {
    const result = await insert(current);
    if (!result.error) return result;
    const missing = OPTIONAL_POST_COLUMNS.find(
      (column) => column in current && isMissingColumnError(result.error, column),
    );
    if (!missing) return result;
    const { [missing]: _dropped, ...rest } = current;
    current = rest;
  }
  return insert(current);
}

/** Phase 11: demo-mode bulk-operation storage (live mode uses the bulk_operations table). */
function loadDemoBulkOperations(wsId: string): BulkOperation[] {
  try {
    const raw = localStorage.getItem(BULK_OPS_KEY);
    if (!raw) return [];
    const all = JSON.parse(raw) as BulkOperation[];
    return all.filter((o) => o.workspaceId === wsId);
  } catch {
    return [];
  }
}

function persistDemoBulkOperations(wsId: string, ops: BulkOperation[]): void {
  try {
    const raw = localStorage.getItem(BULK_OPS_KEY);
    const all = raw ? (JSON.parse(raw) as BulkOperation[]) : [];
    const others = all.filter((o) => o.workspaceId !== wsId);
    localStorage.setItem(BULK_OPS_KEY, JSON.stringify([...ops, ...others]));
  } catch {
    // Ignore.
  }
}

function loadApprovalRequired(): boolean {
  try {
    const raw = localStorage.getItem(APPROVAL_KEY);
    if (raw === "off") return false;
  } catch {
    // Ignore.
  }
  return true; // Default ON — nothing publishes without approval.
}

function loadTimezone(): string {
  try {
    const raw = localStorage.getItem(TIMEZONE_KEY);
    if (raw) return raw;
  } catch {
    // Ignore.
  }
  return DEFAULT_TIMEZONE;
}

/** The workspace legacy (pre-workspace) demo settings belong to:
 *  the first demo workspace when one exists, else the workspace
 *  open at upgrade time. */
function settingsOwnerWorkspaceId(workspaceId: string | null): string | null {
  const first = loadDemoWorkspaces()[0]?.id ?? null;
  return first ?? workspaceId;
}

export interface CreatePostInput {
  body: string;
  platforms: DemoPlatform[];
  media: PostMediaItem[];
  scheduledAt: string | null;
  /** Per-post YouTube privacy choice (posts.youtube_privacy). */
  youtubePrivacy?: YouTubePrivacy | null;
  /** Phase 11 evergreen (migration 0011). */
  isEvergreen?: boolean;
  recycleIntervalDays?: number | null;
  evergreenPaused?: boolean;
  /**
   * Exact accounts to target (v0.4.0 Phase 2 bulk schedule). When
   * present, live targets are created ONLY for these account ids
   * (validated against the current workspace's active accounts) —
   * never for another workspace's or an unselected account.
   */
  targetAccounts?: { accountId: string; platform: DemoPlatform }[];
  /** User explicitly overrode the identical-post duplicate guard. */
  duplicateOverride?: boolean;
  /** User confirmed the >5/day rate warning. */
  rateOverride?: boolean;
  /** Phase C (migration 0025): first-comment text + campaign tag. */
  firstComment?: string | null;
  campaign?: string | null;
}

export interface CreatePostResult {
  post: Post | null;
  /** Platforms that really got a post_targets row. */
  createdTargetPlatforms: DemoPlatform[];
  /** Requested platforms with no usable account / failed target. */
  missingPlatforms: DemoPlatform[];
  error?: string;
}

export interface PostsState {
  posts: Post[];
  /** True while the first load for the current workspace is in
   *  flight (live mode only). Starts true in live mode so the
   *  Dashboard never flashes all-zero counts on first paint before
   *  the query has run (live bug 2026-12-05). */
  loading: boolean;
  approvalRequired: boolean;
  setApprovalRequired: (on: boolean) => void;
  timezone: string;
  setTimezone: (tz: string) => void;
  editingPostId: string | null;
  setEditingPostId: (id: string | null) => void;
  canApprove: boolean;
  canEdit: boolean;
  /** Phase 11: workspace master toggle for evergreen recycling. */
  workspaceEvergreenPaused: boolean;
  setWorkspaceEvergreenPaused: (paused: boolean) => Promise<void>;
  /** Phase 11: pause / resume recycling for one evergreen post. */
  setEvergreenPaused: (id: string, paused: boolean) => Promise<void>;
  createPost: (input: CreatePostInput, submitForApproval: boolean) => Promise<Post | null>;
  /** Like createPost, but reports target creation honestly (bulk). */
  createPostWithResult: (
    input: CreatePostInput,
    submitForApproval: boolean,
    opts?: { requireTargets?: boolean; skipRefresh?: boolean },
  ) => Promise<CreatePostResult>;
  updatePost: (id: string, patch: Partial<Pick<Post, "body" | "media" | "scheduledAt" | "status" | "labels" | "youtubePrivacy" | "isEvergreen" | "recycleIntervalDays" | "evergreenPaused" | "approvedBy" | "approvedAt" | "duplicateOverride" | "firstComment" | "campaign">>, platforms?: DemoPlatform[]) => Promise<void>;
  deletePost: (id: string) => Promise<void>;
  submitForApproval: (id: string) => Promise<void>;
  approvePost: (id: string) => Promise<void>;
  rejectPost: (id: string) => Promise<void>;
  /** Phase C reliability: re-queue one failed target for the next
   *  scheduler run (post back to scheduled/pending_approval per the
   *  approval rule). Returns false when the target is not failed. */
  retryFailedTarget: (postId: string, targetId: string) => Promise<boolean>;
  /** Phase C: reset a failed first comment to pending so the
   *  scheduler retry pass posts it. */
  retryFirstComment: (postId: string, targetId: string) => Promise<boolean>;
  /** Guarded reschedule (calendar drag / time edit) with rollback. */
  reschedulePost: (id: string, scheduledAt: string) => Promise<MoveCheck>;
  /** Cancel a schedule: back to draft + "cancelled" label, history kept. */
  cancelScheduledPost: (id: string) => Promise<MoveCheck>;
  /** Phase 11 bulk operations (snapshot + 1-hour undo). */
  bulkOperations: BulkOperation[];
  /** Latest operation whose undo is still open, or null. */
  activeBulkOperation: BulkOperation | null;
  bulkReschedule: (
    ids: string[],
    scheduledAt: string,
  ) => Promise<{ applied: string[]; refused: BulkRefusal[]; operation: BulkOperation | null }>;
  bulkDelete: (
    ids: string[],
    opts?: { allowPublished?: boolean },
  ) => Promise<{ applied: string[]; refused: BulkRefusal[]; operation: BulkOperation | null }>;
  undoBulk: (operationId: string) => Promise<boolean>;
  refresh: () => Promise<void>;
}

const PostsContext = createContext<PostsState | null>(null);

interface SupabasePostRow {
  id: string;
  workspace_id: string;
  body: string;
  media: PostMediaItem[];
  status: PostStatus;
  scheduled_at: string | null;
  youtube_privacy: string | null;
  is_evergreen: boolean | null;
  recycle_interval_days: number | null;
  evergreen_paused: boolean | null;
  last_published_at: string | null;
  labels?: string[] | null;
  approved_by?: string | null;
  approved_at?: string | null;
  duplicate_override?: boolean | null;
  first_comment?: string | null;
  campaign?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface SupabaseTargetRow {
  id: string;
  post_id: string;
  social_account_id: string;
  status: "pending" | "published" | "failed";
  error: string | null;
  published_at: string | null;
  /** Scheduler-stored platform id, e.g. the YouTube video id (migration 0002). */
  external_id: string | null;
  /** Scheduler-stored public link, e.g. the Instagram permalink
   *  (migration 0022). Only Instagram needs this: its media id has
   *  no derivable permalink. */
  external_url: string | null;
  /** Scheduler claim (migration 0002); set while publishing. */
  locked_at: string | null;
  first_comment_status?: string | null;
  first_comment_id?: string | null;
  first_comment_error?: string | null;
  social_accounts?: { provider: string } | null;
}

export function PostsProvider({ children }: { children: ReactNode }) {
  const { user, currentWorkspace } = useAuth();
  const [posts, setPosts] = useState<Post[]>([]);
  // Starts true in live mode (see the PostsState.loading doc): the
  // first refresh runs in an effect after first paint, so without
  // this the Dashboard would flash zeros + the empty state first.
  const [loading, setLoading] = useState(appMode === "live");
  const [bulkOperations, setBulkOperations] = useState<BulkOperation[]>([]);
  const [approvalRequired, setApprovalRequiredState] = useState<boolean>(loadApprovalRequired);
  const [timezone, setTimezoneState] = useState<string>(loadTimezone);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  // Phase 11: workspace evergreen master toggle (workspaces.evergreen_paused).
  const [workspaceEvergreenPaused, setWorkspaceEvergreenPausedState] = useState(false);

  const workspaceId = currentWorkspace?.id ?? null;
  // Latest workspace id for async race guards: a slow load for
  // workspace A must never overwrite workspace B after a switch.
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;
  const role: Role = currentWorkspace?.role ?? "viewer";
  const canApprove = role === "owner" || role === "approver";
  const canEdit = role === "owner" || role === "editor" || role === "approver";

  // Phase 3 audit: record who did what in this workspace. Fail
  // soft inside writeAuditLog (pre-migration 0024 included).
  const audit = useCallback(
    (
      action: Parameters<typeof writeAuditLog>[0]["action"],
      extra: Partial<Parameters<typeof writeAuditLog>[0]> = {},
    ) => {
      if (!workspaceId || !user) return;
      void writeAuditLog({
        workspaceId,
        actorUserId: user.id,
        actorDisplay: user.displayName || user.email,
        action,
        ...extra,
      });
    },
    [workspaceId, user],
  );

  // Phase 3: approval/timezone settings live server-side in
  // workspace_safety_settings (migration 0024) so the scheduler
  // can enforce approval. The browser copy stays as the
  // pre-migration fallback and the migration source: on first
  // load with no server row, an approver writes the local value
  // up, so nobody's current choice flips.
  const persistSafetySetting = useCallback(
    async (patch: { approvalRequired?: boolean; timezone?: string }) => {
      if (appMode !== "live" || !supabase || !workspaceId || !user) return;
      try {
        await supabase.from("workspace_safety_settings").upsert(
          {
            workspace_id: workspaceId,
            ...(patch.approvalRequired !== undefined
              ? { approval_required: patch.approvalRequired }
              : {}),
            ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
            updated_by: user.id,
          },
          { onConflict: "workspace_id" },
        );
      } catch {
        // Pre-migration: local setting remains authoritative.
      }
    },
    [workspaceId, user],
  );

  const setApprovalRequired = useCallback(
    (on: boolean) => {
      // Per-workspace setting: toggling it in workspace B never
      // changes workspace A.
      if (workspaceId) {
        writeScopedRawDemo(browserDemoStorage(), APPROVAL_KEY, workspaceId, on ? "on" : "off");
      } else {
        try {
          localStorage.setItem(APPROVAL_KEY, on ? "on" : "off");
        } catch {
          // Ignore.
        }
      }
      setApprovalRequiredState(on);
      void persistSafetySetting({ approvalRequired: on });
      audit("workspace.approval_setting_changed", {
        entityType: "workspace",
        entityId: workspaceId,
        metadata: { approvalRequired: on },
      });
    },
    [workspaceId, persistSafetySetting, audit],
  );

  const setTimezone = useCallback(
    (tz: string) => {
      if (workspaceId) {
        writeScopedRawDemo(browserDemoStorage(), TIMEZONE_KEY, workspaceId, tz);
      } else {
        try {
          localStorage.setItem(TIMEZONE_KEY, tz);
        } catch {
          // Ignore.
        }
      }
      setTimezoneState(tz);
      void persistSafetySetting({ timezone: tz });
    },
    [workspaceId, persistSafetySetting],
  );

  // Reload the per-workspace approval/timezone settings whenever the
  // current workspace changes (the initial state above only knows
  // the legacy global value — a switch must not keep workspace A's
  // settings visible in workspace B).
  useEffect(() => {
    if (!workspaceId) return;
    const storage = browserDemoStorage();
    const owner = settingsOwnerWorkspaceId(workspaceId);
    setApprovalRequiredState(loadApprovalRequiredFor(storage, workspaceId, owner));
    setTimezoneState(loadTimezoneFor(storage, workspaceId, owner));
  }, [workspaceId]);

  // Workspace switch: clear every per-workspace list immediately so
  // the previous workspace's posts never flash (or leak) in the new
  // one while its load is in flight (v0.4.0 Phase 2).
  useEffect(() => {
    setPosts([]);
    setBulkOperations([]);
    setEditingPostId(null);
    setWorkspaceEvergreenPausedState(false);
  }, [workspaceId]);

  // -- Live (Supabase) loaders -------------------------------------------
  const loadLivePosts = useCallback(async (wsId: string): Promise<Post[]> => {
    if (!supabase) return [];
    const { data: postRows, error } = await supabase
      .from("posts")
      .select("*")
      .eq("workspace_id", wsId)
      .order("created_at", { ascending: false });
    if (error || !postRows) return [];
    const ids = (postRows as SupabasePostRow[]).map((r) => r.id);
    let targetRows: SupabaseTargetRow[] = [];
    if (ids.length > 0) {
      const { data: t } = await supabase
        .from("post_targets")
        .select("*, social_accounts(provider)")
        .in("post_id", ids);
      targetRows = (t ?? []) as SupabaseTargetRow[];
    }
    return (postRows as SupabasePostRow[]).map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      body: r.body,
      media: Array.isArray(r.media) ? r.media : [],
      status: r.status,
      scheduledAt: r.scheduled_at,
      youtubePrivacy: (r.youtube_privacy ?? null) as YouTubePrivacy | null,
      isEvergreen: r.is_evergreen ?? false,
      recycleIntervalDays: r.recycle_interval_days ?? null,
      evergreenPaused: r.evergreen_paused ?? false,
      lastPublishedAt: r.last_published_at ?? null,
      labels: Array.isArray(r.labels) ? r.labels : [],
      approvedBy: r.approved_by ?? null,
      approvedAt: r.approved_at ?? null,
      duplicateOverride: r.duplicate_override ?? false,
      firstComment: r.first_comment ?? null,
      campaign: r.campaign ?? null,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      targets: targetRows
        .filter((t) => t.post_id === r.id)
        .map((t) => ({
          id: t.id,
          postId: t.post_id,
          platform: (t.social_accounts?.provider ?? "facebook") as DemoPlatform,
          socialAccountId: t.social_account_id,
          status: t.status,
          error: t.error,
          publishedAt: t.published_at,
          externalId: t.external_id ?? null,
          externalUrl: t.external_url ?? null,
          lockedAt: t.locked_at,
          firstCommentStatus:
            (t.first_comment_status as PostTarget["firstCommentStatus"]) ?? null,
          firstCommentId: t.first_comment_id ?? null,
          firstCommentError: t.first_comment_error ?? null,
        })),
    }));
  }, []);

  // -- Live (Supabase) bulk-operation loader (Phase 11) -------------------
  const loadLiveBulkOperations = useCallback(async (wsId: string): Promise<BulkOperation[]> => {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from("bulk_operations")
      .select("*")
      .eq("workspace_id", wsId)
      .order("created_at", { ascending: false });
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      kind: (row.kind === "delete" ? "delete" : "reschedule") as BulkOperation["kind"],
      postIds: (row.post_ids as string[] | null) ?? [],
      snapshot: (row.snapshot as BulkOperation["snapshot"]) ?? [],
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
      undoneAt: (row.undone_at as string | null) ?? null,
      appliedCount: Number(row.applied_count ?? 0),
      refusedCount: Number(row.refused_count ?? 0),
    }));
  }, []);

  const refresh = useCallback(async () => {
    // `loading` covers the first load per workspace (and any later
    // reload): the Dashboard shows a loading state instead of zeros
    // + the empty state while this is in flight.
    setLoading(true);
    try {
    if (!workspaceId) {
      setPosts([]);
      setBulkOperations([]);
      return;
    }
    if (appMode === "live") {
      const loaded = await loadLivePosts(workspaceId);
      if (workspaceRef.current !== workspaceId) return; // switched mid-load
      setPosts(loaded);
      // Phase 11: workspace evergreen master toggle.
      if (supabase) {
        const { data } = await supabase
          .from("workspaces")
          .select("evergreen_paused")
          .eq("id", workspaceId)
          .single();
        setWorkspaceEvergreenPausedState(
          Boolean((data as { evergreen_paused?: boolean | null } | null)?.evergreen_paused),
        );
      }
      // Phase 3: server safety settings win over the browser copy
      // when a row exists; with no row, an approver migrates the
      // local choice up (see persistSafetySetting).
      if (supabase) {
        const { data: safetyRow, error: safetyError } = await supabase
          .from("workspace_safety_settings")
          .select("approval_required, timezone")
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        if (!safetyError && safetyRow) {
          const row = safetyRow as { approval_required: boolean; timezone: string };
          setApprovalRequiredState(row.approval_required !== false);
          if (row.timezone) setTimezoneState(row.timezone);
        } else if (!safetyError && canApprove) {
          const storage = browserDemoStorage();
          const owner = settingsOwnerWorkspaceId(workspaceId);
          void persistSafetySetting({
            approvalRequired: loadApprovalRequiredFor(storage, workspaceId, owner),
            timezone: loadTimezoneFor(storage, workspaceId, owner),
          });
        }
      }
      const ops = pruneExpiredOperations(await loadLiveBulkOperations(workspaceId));
      if (workspaceRef.current !== workspaceId) return;
      setBulkOperations(ops);
      return;
    }
    // Persist the one-time orphan assignment so legacy posts stop
    // leaking into every workspace.
    const assigned = assignOrphanDemoPosts(loadDemoPosts(), loadDemoWorkspaces()[0]?.id ?? null);
    if (assigned.changed) saveDemoPosts(assigned.posts);
    setPosts(filterDemoPostsForWorkspace(assigned.posts, workspaceId));
    setWorkspaceEvergreenPausedState(
      Boolean(loadDemoWorkspaces().find((w) => w.id === workspaceId)?.evergreenPaused),
    );
    const ops = pruneExpiredOperations(loadDemoBulkOperations(workspaceId));
    setBulkOperations(ops);
    persistDemoBulkOperations(workspaceId, ops);
    } finally {
      if (workspaceRef.current === workspaceId) setLoading(false);
    }
  }, [workspaceId, loadLivePosts, loadLiveBulkOperations, canApprove, persistSafetySetting]);

  // Latest operation whose 1-hour undo is still open.
  const activeBulkOperation = useMemo<BulkOperation | null>(() => {
    const now = new Date();
    return (
      bulkOperations.find((op) => !op.undoneAt && !isUndoExpired(op, now)) ?? null
    );
  }, [bulkOperations]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // -- Demo-mode persistence ----------------------------------------------
  const applyLocal = useCallback(
    (mutate: (list: Post[]) => Post[]) => {
      setPosts((prev) => {
        const next = mutate(prev);
        if (appMode === "demo") {
          const others = loadDemoPosts().filter(
            (p) => p.workspaceId && p.workspaceId !== workspaceId,
          );
          saveDemoPosts([...next, ...others]);
        }
        return next;
      });
    },
    [workspaceId],
  );

  // -- Mutations ------------------------------------------------------------
  const createPostWithResult = useCallback(
    async (
      input: CreatePostInput,
      submitForApproval: boolean,
      opts?: { requireTargets?: boolean; skipRefresh?: boolean },
    ): Promise<CreatePostResult> => {
      const requested = [...new Set(input.platforms)];
      if (!workspaceId || !user) {
        return { post: null, createdTargetPlatforms: [], missingPlatforms: requested, error: "no_workspace" };
      }
      const now = new Date().toISOString();
      // Live mode must use a real UUID: posts.id is a UUID column and
      // posts.workspace_id is a UUID foreign key — local "post_..." ids
      // would fail the insert. Demo mode keeps the readable local ids.
      const id = appMode === "live" ? crypto.randomUUID() : newId("post");
      // Phase 3: shared approval rule. submitForApproval is the
      // caller's "this is a schedule request" flag; an approver
      // (or approval-off workspace) schedules directly WITH an
      // approval stamp, everyone else waits in pending_approval.
      const status: PostStatus = submitForApproval
        ? statusForSchedule({
            approvalRequired,
            canApprove,
            scheduledAt: input.scheduledAt,
          })
        : input.scheduledAt
          ? "scheduled"
          : "draft";
      const approvedAt = status === "scheduled" ? now : null;
      const approvedBy = status === "scheduled" ? user.id : null;
      const targets: PostTarget[] = (
        input.targetAccounts && input.targetAccounts.length > 0
          ? input.targetAccounts
          : requested.map((platform) => ({ accountId: "", platform }))
      ).map((t) => ({
        id: newId("target"),
        postId: id,
        platform: t.platform,
        socialAccountId: t.accountId || undefined,
        status: "pending" as const,
      }));
      const post: Post = {
        id,
        workspaceId,
        body: input.body,
        media: input.media,
        status,
        scheduledAt: input.scheduledAt,
        youtubePrivacy: input.youtubePrivacy ?? null,
        isEvergreen: input.isEvergreen ?? false,
        recycleIntervalDays: input.recycleIntervalDays ?? null,
        evergreenPaused: input.evergreenPaused ?? false,
        lastPublishedAt: null,
        labels: [...NEW_POST_LABELS],
        approvedBy,
        approvedAt,
        duplicateOverride: input.duplicateOverride ?? false,
        firstComment: input.firstComment?.trim() ? input.firstComment.trim() : null,
        campaign: input.campaign?.trim() ? input.campaign.trim() : null,
        createdBy: user.id,
        createdAt: now,
        updatedAt: now,
        targets,
      };
      if (appMode === "live" && supabase) {
        // Migration 0022 adds posts.labels; until it is applied the
        // insert falls back to a row without labels (see
        // insertPostRowWithLabelsFallback) instead of failing.
        const db = supabase;
        const { error } = await insertPostRowWithLabelsFallback(
          async (row) => db.from("posts").insert(row),
          buildPostInsertRow({
            id,
            workspaceId,
            body: input.body,
            media: input.media,
            status,
            scheduledAt: input.scheduledAt,
            youtubePrivacy: input.youtubePrivacy ?? null,
            isEvergreen: input.isEvergreen ?? false,
            recycleIntervalDays: input.recycleIntervalDays ?? null,
            evergreenPaused: input.evergreenPaused ?? false,
            createdBy: user.id,
            approvedBy,
            approvedAt,
            duplicateOverride: input.duplicateOverride ?? false,
            firstComment: input.firstComment?.trim()
              ? input.firstComment.trim()
              : null,
            campaign: input.campaign?.trim() ? input.campaign.trim() : null,
          }),
        );
        if (error) {
          return {
            post: null,
            createdTargetPlatforms: [],
            missingPlatforms: requested,
            error: error.message ?? "insert_failed",
          };
        }
        // Targets need a connected social account in THIS workspace.
        // With targetAccounts (bulk schedule) only those exact account
        // ids are used, re-validated against the workspace's active
        // rows — an account from another workspace can never slip in.
        const { data: accounts, error: accountsError } = await supabase
          .from("social_accounts")
          .select("id, provider")
          .eq("workspace_id", workspaceId)
          .eq("status", "active");
        const active = ((accounts ?? []) as { id: string; provider: string }[]);
        const wanted = input.targetAccounts && input.targetAccounts.length > 0
          ? active.filter((a) =>
              input.targetAccounts!.some(
                (t) => t.accountId === a.id && t.platform === a.provider,
              ),
            )
          : active.filter((a) => requested.includes(a.provider as DemoPlatform));
        const rows = wanted.map((a) => ({
          post_id: id,
          social_account_id: a.id,
          status: "pending",
        }));
        let targetError: string | undefined;
        if (rows.length > 0) {
          const { error: insertError } = await supabase
            .from("post_targets")
            .insert(rows);
          if (insertError) targetError = insertError.message;
        }
        const created = targetError
          ? []
          : [...new Set(wanted.map((a) => a.provider as DemoPlatform))];
        const missing = requested.filter((pl) => !created.includes(pl));
        if (opts?.requireTargets && created.length === 0 && requested.length > 0) {
          // Bulk schedule must never leave a "scheduled" post with no
          // target that silently never publishes: remove the orphan
          // and report the row as failed instead.
          await supabase.from("posts").delete().eq("id", id).eq("workspace_id", workspaceId);
          if (!opts.skipRefresh) await refresh();
          return {
            post: null,
            createdTargetPlatforms: [],
            missingPlatforms: requested,
            error: targetError ?? accountsError?.message ?? "no_target_account",
          };
        }
        if (status === "scheduled" || status === "pending_approval") {
          audit(
            status === "scheduled" ? "post.scheduled" : "post.submitted_for_approval",
            {
              entityType: "post",
              entityId: id,
              metadata: {
                platforms: created,
                scheduledAt: input.scheduledAt,
                preview: input.body.slice(0, 120),
              },
            },
          );
          if (input.duplicateOverride) {
            audit("post.duplicate_override", { entityType: "post", entityId: id });
          }
          if (input.rateOverride) {
            audit("post.rate_override", { entityType: "post", entityId: id });
          }
        }
        if (!opts?.skipRefresh) await refresh();
        return {
          post: { ...post, targets: post.targets.filter((t) => created.includes(t.platform)) },
          createdTargetPlatforms: created,
          missingPlatforms: missing,
          error: targetError ?? accountsError?.message,
        };
      }
      applyLocal((prev) => [post, ...prev]);
      if (status === "scheduled" || status === "pending_approval") {
        audit(
          status === "scheduled" ? "post.scheduled" : "post.submitted_for_approval",
          {
            entityType: "post",
            entityId: id,
            metadata: {
              platforms: requested,
              scheduledAt: input.scheduledAt,
              preview: input.body.slice(0, 120),
            },
          },
        );
        if (input.duplicateOverride) {
          audit("post.duplicate_override", { entityType: "post", entityId: id });
        }
        if (input.rateOverride) {
          audit("post.rate_override", { entityType: "post", entityId: id });
        }
      }
      return { post, createdTargetPlatforms: requested, missingPlatforms: [] };
    },
    [workspaceId, user, approvalRequired, canApprove, applyLocal, refresh, audit],
  );

  const createPost = useCallback(
    async (input: CreatePostInput, submitForApproval: boolean): Promise<Post | null> =>
      (await createPostWithResult(input, submitForApproval)).post,
    [createPostWithResult],
  );

  const updatePost = useCallback(
    async (
      id: string,
      patch: Partial<Pick<Post, "body" | "media" | "scheduledAt" | "status" | "labels" | "youtubePrivacy" | "isEvergreen" | "recycleIntervalDays" | "evergreenPaused" | "approvedBy" | "approvedAt" | "duplicateOverride" | "firstComment" | "campaign">>,
      platforms?: DemoPlatform[],
    ): Promise<void> => {
      if (appMode === "live" && supabase) {
        const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (patch.body !== undefined) row.body = patch.body;
        if (patch.media !== undefined) row.media = patch.media;
        if (patch.scheduledAt !== undefined) row.scheduled_at = patch.scheduledAt;
        if (patch.status !== undefined) row.status = patch.status;
        if (patch.labels !== undefined) row.labels = patch.labels;
        if (patch.youtubePrivacy !== undefined) row.youtube_privacy = patch.youtubePrivacy;
        if (patch.isEvergreen !== undefined) row.is_evergreen = patch.isEvergreen;
        if (patch.recycleIntervalDays !== undefined) {
          row.recycle_interval_days = patch.recycleIntervalDays ?? 30;
        }
        if (patch.evergreenPaused !== undefined) row.evergreen_paused = patch.evergreenPaused;
        if (patch.approvedBy !== undefined) row.approved_by = patch.approvedBy;
        if (patch.approvedAt !== undefined) row.approved_at = patch.approvedAt;
        if (patch.duplicateOverride !== undefined) {
          row.duplicate_override = patch.duplicateOverride;
        }
        if (patch.firstComment !== undefined) {
          row.first_comment = patch.firstComment?.trim()
            ? patch.firstComment.trim()
            : null;
        }
        if (patch.campaign !== undefined) {
          row.campaign = patch.campaign?.trim() ? patch.campaign.trim() : null;
        }
        const db = supabase;
        const runUpdate = (r: Record<string, unknown>) =>
          db.from("posts").update(r).eq("id", id).eq("workspace_id", workspaceId ?? "");
        let { error: updateError } = await runUpdate(row);
        let currentRow = row;
        while (updateError) {
          const missing = OPTIONAL_POST_COLUMNS.find(
            (column) => column in currentRow && isMissingColumnError(updateError, column),
          );
          if (!missing) break;
          const { [missing]: _dropped, ...rest } = currentRow;
          currentRow = rest;
          ({ error: updateError } = await runUpdate(currentRow));
        }
        if (platforms !== undefined) {
          // Rebuild targets for the new platform set — but KEEP rows
          // for platforms that are still selected, so an edit after a
          // publish does not wipe the scheduler's evidence (published
          // status, published_at, external_id). Only removed platforms
          // (or rows whose account changed) are deleted, and only newly
          // added platforms get a fresh "pending" row. See
          // ./targetRebuild (2026-12-05: editing a published post
          // deleted its published target, so a live YouTube video
          // showed "Pending" with no URL).
          const { data: existingTargets } = await supabase
            .from("post_targets")
            .select("id, social_account_id, social_accounts(provider)")
            .eq("post_id", id);
          const { data: accounts } = await supabase
            .from("social_accounts")
            .select("id, provider")
            .eq("workspace_id", workspaceId ?? "")
            .eq("status", "active");
          const plan = planTargetRebuild(
            id,
            (((existingTargets ?? []) as unknown as {
              id: string;
              social_account_id: string;
              social_accounts?: { provider: string } | { provider: string }[] | null;
            }[]) ?? []).map((t) => ({
              id: t.id,
              social_account_id: t.social_account_id,
              provider: Array.isArray(t.social_accounts)
                ? (t.social_accounts[0]?.provider ?? null)
                : (t.social_accounts?.provider ?? null),
            })),
            ((accounts ?? []) as { id: string; provider: string }[]) ?? [],
            platforms,
          );
          if (plan.deleteIds.length > 0) {
            await supabase.from("post_targets").delete().in("id", plan.deleteIds);
          }
          if (plan.insertRows.length > 0) {
            await supabase.from("post_targets").insert(plan.insertRows);
          }
        }
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((p) => {
          if (p.id !== id) return p;
          const next: Post = {
            ...p,
            ...patch,
            updatedAt: new Date().toISOString(),
          };
          if (platforms !== undefined) {
            const kept = new Map(p.targets.map((t) => [t.platform, t]));
            next.targets = platforms.map(
              (platform) =>
                kept.get(platform) ?? {
                  id: newId("target"),
                  postId: id,
                  platform,
                  status: "pending" as const,
                },
            );
          }
          return next;
        }),
      );
    },
    [workspaceId, applyLocal, refresh],
  );

  const setStatus = useCallback(
    async (id: string, status: PostStatus): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase
          .from("posts")
          .update({ status, updated_at: new Date().toISOString() })
          .eq("id", id)
          .eq("workspace_id", workspaceId ?? "");
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, status, updatedAt: new Date().toISOString() } : p,
        ),
      );
    },
    [workspaceId, applyLocal, refresh],
  );

  const deletePost = useCallback(
    async (id: string): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase.from("posts").delete().eq("id", id).eq("workspace_id", workspaceId ?? "");
        await refresh();
        return;
      }
      applyLocal((prev) => prev.filter((p) => p.id !== id));
    },
    [workspaceId, applyLocal, refresh],
  );

  const submitForApproval = useCallback(
    async (id: string): Promise<void> => {
      await setStatus(id, "pending_approval");
      audit("post.submitted_for_approval", { entityType: "post", entityId: id });
    },
    [setStatus, audit],
  );

  const approvePost = useCallback(
    async (id: string): Promise<void> => {
      // Only owners/approvers approve; the stamp records who/when
      // and is what the scheduler checks before publishing.
      if (!canApprove || !user) return;
      const post = posts.find((p) => p.id === id);
      const nextStatus = post?.scheduledAt ? "scheduled" : "draft";
      await updatePost(id, {
        status: nextStatus,
        approvedBy: user.id,
        approvedAt: new Date().toISOString(),
      });
      audit("post.approved", {
        entityType: "post",
        entityId: id,
        metadata: { scheduledAt: post?.scheduledAt ?? null },
      });
    },
    [posts, canApprove, user, updatePost, audit],
  );

  const rejectPost = useCallback(
    async (id: string): Promise<void> => {
      if (!canApprove) return;
      await updatePost(id, { status: "draft", approvedBy: null, approvedAt: null });
      audit("post.rejected", { entityType: "post", entityId: id });
    },
    [canApprove, updatePost, audit],
  );


  // Phase C reliability pack: one-click retry of a failed target.
  // The target goes back to pending (error/lock cleared) and the
  // post to scheduled for "now" — or pending_approval when this
  // user cannot approve in an approval-required workspace, so the
  // approval rule is never bypassed by a retry. Published targets
  // of the same post are untouched.
  const retryFailedTarget = useCallback(
    async (postId: string, targetId: string): Promise<boolean> => {
      const post = posts.find((p) => p.id === postId);
      const target = post?.targets.find((t) => t.id === targetId);
      if (!post || !target || target.status !== "failed") return false;
      if (!workspaceId || post.workspaceId !== workspaceId) return false;
      const nowIso = new Date().toISOString();
      const needsApproval = approvalRequired && !canApprove;
      const nextStatus: PostStatus = needsApproval
        ? "pending_approval"
        : "scheduled";
      applyLocal((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                status: nextStatus,
                scheduledAt: nowIso,
                ...(needsApproval
                  ? { approvedBy: null, approvedAt: null }
                  : user
                    ? { approvedBy: user.id, approvedAt: nowIso }
                    : {}),
                updatedAt: nowIso,
                targets: p.targets.map((t) =>
                  t.id === targetId
                    ? { ...t, status: "pending" as const, error: null, lockedAt: null }
                    : t,
                ),
              }
            : p,
        ),
      );
      if (appMode === "live" && supabase) {
        const { error: targetError } = await supabase
          .from("post_targets")
          .update({ status: "pending", error: null, locked_at: null, attempt_id: null })
          .eq("id", targetId)
          .eq("post_id", postId)
          .eq("status", "failed");
        if (targetError) {
          await refresh();
          return false;
        }
        await updatePost(postId, {
          status: nextStatus,
          scheduledAt: nowIso,
          ...(needsApproval
            ? { approvedBy: null, approvedAt: null }
            : user
              ? { approvedBy: user.id, approvedAt: nowIso }
              : {}),
        });
        await refresh();
      }
      audit("post.scheduled", {
        entityType: "post",
        entityId: postId,
        metadata: { retryTargetId: targetId, platform: target.platform },
      });
      return true;
    },
    [posts, workspaceId, approvalRequired, canApprove, user, applyLocal, refresh, updatePost, audit],
  );

  const retryFirstComment = useCallback(
    async (postId: string, targetId: string): Promise<boolean> => {
      const post = posts.find((p) => p.id === postId);
      const target = post?.targets.find((t) => t.id === targetId);
      if (!post || !target || target.firstCommentStatus !== "failed") return false;
      if (!workspaceId || post.workspaceId !== workspaceId) return false;
      applyLocal((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                targets: p.targets.map((t) =>
                  t.id === targetId
                    ? { ...t, firstCommentStatus: "pending" as const, firstCommentError: null }
                    : t,
                ),
              }
            : p,
        ),
      );
      if (appMode === "live" && supabase) {
        const { error } = await supabase
          .from("post_targets")
          .update({ first_comment_status: "pending", first_comment_error: null })
          .eq("id", targetId)
          .eq("post_id", postId)
          .eq("first_comment_status", "failed");
        if (error) {
          await refresh();
          return false;
        }
        await refresh();
      }
      return true;
    },
    [posts, workspaceId, applyLocal, refresh],
  );

  // Calendar drag / time-edit (v0.4.0 Phase 2): guarded in the data
  // layer as well as the UI — published / publishing / cancelled
  // posts and past times are refused, only the current workspace's
  // row can change, and a failed live update rolls back via refresh.
  const reschedulePost = useCallback(
    async (id: string, scheduledAt: string): Promise<MoveCheck> => {
      const post = posts.find((p) => p.id === id);
      if (!post) return { ok: false, reason: "not_found" };
      if (!workspaceId || post.workspaceId !== workspaceId) {
        return { ok: false, reason: "wrong_workspace" };
      }
      const check = checkMove(post, scheduledAt);
      if (!check.ok) return check;
      const status = statusAfterMove(post, { approvalRequired, canApprove });
      // Moving into `scheduled` by an approver (or with approval
      // off) carries the approval stamp; an editor's move lands in
      // pending_approval and clears any old stamp.
      const stamp =
        status === "scheduled" && user && (canApprove || !approvalRequired)
          ? { approvedBy: user.id, approvedAt: new Date().toISOString() }
          : status === "pending_approval"
            ? { approvedBy: null, approvedAt: null }
            : {};
      // Optimistic: the chip lands on the new day immediately.
      applyLocal((prev) =>
        prev.map((p) =>
          p.id === id
            ? { ...p, scheduledAt, status, ...stamp, updatedAt: new Date().toISOString() }
            : p,
        ),
      );
      if (appMode === "live" && supabase) {
        const db = supabase;
        const runMove = (row: Record<string, unknown>) =>
          db
            .from("posts")
            .update(row)
            .eq("id", id)
            .eq("workspace_id", workspaceId)
            .in("status", ["draft", "scheduled", "pending_approval", "failed"])
            .select("id");
        let moveRow: Record<string, unknown> = {
          scheduled_at: scheduledAt,
          status,
          updated_at: new Date().toISOString(),
          ...(stamp.approvedBy !== undefined
            ? { approved_by: stamp.approvedBy, approved_at: stamp.approvedAt }
            : {}),
        };
        let { data, error } = await runMove(moveRow);
        while (error) {
          const missing = OPTIONAL_POST_COLUMNS.find(
            (column) => column in moveRow && isMissingColumnError(error, column),
          );
          if (!missing) break;
          const { [missing]: _dropped, ...rest } = moveRow;
          moveRow = rest;
          ({ data, error } = await runMove(moveRow));
        }
        if (error || !data || data.length === 0) {
          await refresh(); // rollback the optimistic move
          return { ok: false, reason: "error" };
        }
        await refresh();
      }
      audit("post.rescheduled", {
        entityType: "post",
        entityId: id,
        metadata: { scheduledAt, status },
      });
      return { ok: true };
    },
    [posts, workspaceId, approvalRequired, canApprove, user, applyLocal, refresh, audit],
  );

  // Cancel a schedule (v0.4.0 Phase 2): the post returns to draft
  // with scheduled_at cleared and a "cancelled" label (history and
  // targets are kept; published posts can never be cancelled). The
  // label write falls back gracefully before migration 0022.
  const cancelScheduledPost = useCallback(
    async (id: string): Promise<MoveCheck> => {
      const post = posts.find((p) => p.id === id);
      if (!post) return { ok: false, reason: "not_found" };
      if (!workspaceId || post.workspaceId !== workspaceId) {
        return { ok: false, reason: "wrong_workspace" };
      }
      const check = canCancelPost(post);
      if (!check.ok) return check;
      const labels = [...new Set([...(post.labels ?? []), CANCELLED_LABEL])];
      applyLocal((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                status: "draft" as PostStatus,
                scheduledAt: null,
                labels,
                updatedAt: new Date().toISOString(),
              }
            : p,
        ),
      );
      if (appMode === "live" && supabase) {
        const db = supabase;
        const runCancel = (row: Record<string, unknown>) =>
          db
            .from("posts")
            .update(row)
            .eq("id", id)
            .eq("workspace_id", workspaceId)
            .in("status", ["draft", "scheduled", "pending_approval", "failed"])
            .select("id");
        const base = {
          status: "draft",
          scheduled_at: null,
          updated_at: new Date().toISOString(),
        };
        let { data, error } = await runCancel({ ...base, labels });
        if (error && isMissingColumnError(error, "labels")) {
          ({ data, error } = await runCancel(base));
        }
        if (error || !data || data.length === 0) {
          await refresh(); // rollback
          return { ok: false, reason: "error" };
        }
        await refresh();
      }
      audit("post.cancelled", { entityType: "post", entityId: id });
      return { ok: true };
    },
    [posts, workspaceId, applyLocal, refresh, audit],
  );

  // Phase 11 evergreen: pause / resume recycling for one post, and the
  // workspace master toggle. A paused post is never re-queued by the
  // scheduler Worker; unpausing resumes it from its last publish.
  const setEvergreenPaused = useCallback(
    (id: string, paused: boolean) => updatePost(id, { evergreenPaused: paused }),
    [updatePost],
  );

  const setWorkspaceEvergreenPaused = useCallback(
    async (paused: boolean): Promise<void> => {
      setWorkspaceEvergreenPausedState(paused);
      if (!workspaceId) return;
      if (appMode === "live" && supabase) {
        await supabase
          .from("workspaces")
          .update({ evergreen_paused: paused })
          .eq("id", workspaceId);
        return;
      }
      saveDemoWorkspaces(
        loadDemoWorkspaces().map((w) =>
          w.id === workspaceId ? { ...w, evergreenPaused: paused } : w,
        ),
      );
    },
    [workspaceId],
  );

  // -- Phase 11: bulk operations with 1-hour rollback ----------------------
  // The snapshot is taken by the core engine before anything changes.
  // Demo mode: posts + operation live in localStorage. Live mode: the
  // post changes go through Supabase and the snapshot row goes to the
  // bulk_operations table (migration 0015); undo restores post rows
  // and their targets from the snapshot, then marks the row undone.
  const storeBulkOperation = useCallback(
    async (op: BulkOperation): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase.from("bulk_operations").insert({
          id: op.id,
          workspace_id: op.workspaceId,
          kind: op.kind,
          post_ids: op.postIds,
          snapshot: op.snapshot,
          applied_count: op.appliedCount,
          refused_count: op.refusedCount,
          created_by: op.createdBy,
          expires_at: op.expiresAt,
        });
      } else if (workspaceId) {
        persistDemoBulkOperations(workspaceId, [op, ...bulkOperations]);
      }
      setBulkOperations((prev) => [op, ...prev]);
    },
    [workspaceId, bulkOperations],
  );

  const bulkReschedule = useCallback(
    async (
      ids: string[],
      scheduledAt: string,
    ): Promise<{ applied: string[]; refused: BulkRefusal[]; operation: BulkOperation | null }> => {
      if (!workspaceId || !user) return { applied: [], refused: [], operation: null };
      const opId = appMode === "live" ? crypto.randomUUID() : newId("bulk_op");
      const res = applyBulkReschedule(posts, ids, scheduledAt, {
        operationId: opId,
        createdBy: user.id,
      });
      if (!res.operation) return { applied: res.applied, refused: res.refused, operation: null };
      if (appMode === "live" && supabase) {
        await supabase
          .from("posts")
          .update({ scheduled_at: scheduledAt, updated_at: new Date().toISOString() })
          .in("id", res.applied);
        await storeBulkOperation(res.operation);
        await refresh();
      } else {
        applyLocal(() => res.posts);
        await storeBulkOperation(res.operation);
      }
      return { applied: res.applied, refused: res.refused, operation: res.operation };
    },
    [workspaceId, user, posts, applyLocal, refresh, storeBulkOperation],
  );

  const bulkDelete = useCallback(
    async (
      ids: string[],
      opts?: { allowPublished?: boolean },
    ): Promise<{ applied: string[]; refused: BulkRefusal[]; operation: BulkOperation | null }> => {
      if (!workspaceId || !user) return { applied: [], refused: [], operation: null };
      const opId = appMode === "live" ? crypto.randomUUID() : newId("bulk_op");
      const res = applyBulkDelete(posts, ids, {
        operationId: opId,
        createdBy: user.id,
        allowPublished: opts?.allowPublished,
      });
      if (!res.operation) return { applied: res.applied, refused: res.refused, operation: null };
      if (appMode === "live" && supabase) {
        await supabase.from("posts").delete().in("id", res.applied);
        await storeBulkOperation(res.operation);
        await refresh();
      } else {
        applyLocal(() => res.posts);
        await storeBulkOperation(res.operation);
      }
      return { applied: res.applied, refused: res.refused, operation: res.operation };
    },
    [workspaceId, user, posts, applyLocal, refresh, storeBulkOperation],
  );

  const undoBulk = useCallback(
    async (operationId: string): Promise<boolean> => {
      const op = bulkOperations.find((o) => o.id === operationId);
      if (!op) return false;
      const res = undoBulkOperation(op, posts);
      if (!res.ok || !res.operation) return false;
      if (appMode === "live" && supabase) {
        // Restore each snapshot post + its targets exactly.
        for (const snap of op.snapshot) {
          await supabase.from("posts").upsert({
            id: snap.id,
            workspace_id: snap.workspaceId,
            body: snap.body,
            media: snap.media,
            status: snap.status,
            scheduled_at: snap.scheduledAt,
            youtube_privacy: snap.youtubePrivacy ?? null,
            created_by: snap.createdBy,
            created_at: snap.createdAt,
            updated_at: snap.updatedAt,
          });
          await supabase.from("post_targets").delete().eq("post_id", snap.id);
          const rows = snap.targets
            .filter((t) => t.socialAccountId)
            .map((t) => ({
              id: t.id,
              post_id: snap.id,
              social_account_id: t.socialAccountId as string,
              status: t.status,
              error: t.error ?? null,
              published_at: t.publishedAt ?? null,
              external_id: t.externalId ?? null,
            }));
          if (rows.length > 0) await supabase.from("post_targets").insert(rows);
        }
        await supabase
          .from("bulk_operations")
          .update({ undone_at: res.operation.undoneAt })
          .eq("id", op.id);
        await refresh();
      } else {
        applyLocal(() => res.posts);
        if (workspaceId) {
          persistDemoBulkOperations(
            workspaceId,
            bulkOperations.map((o) => (o.id === op.id ? res.operation! : o)),
          );
        }
        setBulkOperations((prev) =>
          prev.map((o) => (o.id === op.id ? res.operation! : o)),
        );
      }
      return true;
    },
    [bulkOperations, posts, workspaceId, applyLocal, refresh],
  );

  const value = useMemo<PostsState>(
    () => ({
      posts,
      loading,
      bulkOperations,
      activeBulkOperation,
      approvalRequired,
      setApprovalRequired,
      timezone,
      setTimezone,
      editingPostId,
      setEditingPostId,
      canApprove,
      canEdit,
      workspaceEvergreenPaused,
      setWorkspaceEvergreenPaused,
      setEvergreenPaused,
      createPost,
      createPostWithResult,
      updatePost,
      deletePost,
      submitForApproval,
      approvePost,
      rejectPost,
      retryFailedTarget,
      retryFirstComment,
      reschedulePost,
      cancelScheduledPost,
      bulkReschedule,
      bulkDelete,
      undoBulk,
      refresh,
    }),
    [
      posts,
      loading,
      bulkOperations,
      activeBulkOperation,
      approvalRequired,
      setApprovalRequired,
      timezone,
      setTimezone,
      editingPostId,
      canApprove,
      canEdit,
      workspaceEvergreenPaused,
      setWorkspaceEvergreenPaused,
      setEvergreenPaused,
      createPost,
      createPostWithResult,
      updatePost,
      deletePost,
      submitForApproval,
      approvePost,
      rejectPost,
      retryFailedTarget,
      retryFirstComment,
      reschedulePost,
      cancelScheduledPost,
      bulkReschedule,
      bulkDelete,
      undoBulk,
      refresh,
    ],
  );

  return <PostsContext.Provider value={value}>{children}</PostsContext.Provider>;
}

export function usePosts(): PostsState {
  const ctx = useContext(PostsContext);
  if (!ctx) throw new Error("usePosts must be used inside PostsProvider");
  return ctx;
}
