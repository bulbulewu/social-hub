// Workspace manage helpers — Phase A Workstream 2 (UI).
//
// This module owns everything the switcher UI needs that Workstream 1
// (lib/workspaces.ts — create + limit + name validation) does not:
//   - last-used workspace memory (localStorage, per user),
//   - the last-workspace delete guard + typed-name confirm check,
//   - live rename / delete against Supabase (injectable db, testable).
//
// RENAME / DELETE + RLS (checked 2026-12-05 in
// backend/supabase/migrations/0001_init.sql): the policies
// `workspaces_update_owner` and `workspaces_delete_owner` already
// exist — an owner (has_workspace_role(id, ['owner'])) may UPDATE and
// DELETE a workspaces row, so no new migration is needed for these
// two operations. The creator is always an owner (createLiveWorkspace
// inserts the owner membership), so rename/delete work for the user
// who created the workspace. Non-owners get a Supabase RLS error,
// mapped here to 'rename-failed' / 'delete-failed' and shown honestly.
//
// DELETE + CASCADE (checked 2026-12-05): every workspace_id FK in the
// migrations carries ON DELETE CASCADE (workspace_members,
// social_accounts, posts, post_targets, …), so deleting a workspace
// removes only that workspace's own rows. Nothing else is touched.

import { normalizeWorkspaceName } from "./workspaces";

/**
 * Last-used workspace memory — WHY localStorage and not a DB row:
 * instant, no migration, per-device, and the key is per-user
 * (`sh_last_workspace_v1:<userId>`) so two users sharing one browser
 * never leak each other's last workspace. A DB preference row would
 * sync across devices but needs a new table + RLS — not worth it for
 * this release.
 */
export const LAST_WORKSPACE_KEY_PREFIX = "sh_last_workspace_v1:";

export function lastWorkspaceKey(userId: string): string {
  return `${LAST_WORKSPACE_KEY_PREFIX}${userId}`;
}

export function loadLastWorkspaceId(userId: string | null): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(lastWorkspaceKey(userId)) || null;
  } catch {
    return null;
  }
}

export function saveLastWorkspaceId(
  userId: string | null,
  workspaceId: string | null,
): void {
  if (!userId) return;
  try {
    if (workspaceId) {
      localStorage.setItem(lastWorkspaceKey(userId), workspaceId);
    } else {
      localStorage.removeItem(lastWorkspaceKey(userId));
    }
  } catch {
    // Storage full/blocked — last-used memory simply won't persist.
  }
}

/**
 * Pick the workspace that should become current from a freshly loaded
 * list. Order: keep the already-current one (a list refresh must not
 * yank the user elsewhere), then the stored last-used id, then the
 * first workspace. A stored id that is no longer in the list (deleted
 * workspace, revoked membership) falls back to the first workspace —
 * never to a stale / unknown id.
 */
export function resolveCurrentWorkspaceId(
  prevId: string | null,
  loadedIds: string[],
  storedId: string | null,
): string | null {
  if (prevId && loadedIds.includes(prevId)) return prevId;
  if (storedId && loadedIds.includes(storedId)) return storedId;
  return loadedIds[0] ?? null;
}

/** Fill a "{count} / {max}" i18n template (workspace.countLabel). */
export function formatCountLabel(
  template: string,
  count: number,
  max: number,
): string {
  return template.replace("{count}", String(count)).replace("{max}", String(max));
}

/**
 * LAST-WORKSPACE DELETE GUARD (deliberate product decision, documented
 * here and in auth.deleteWorkspace): deleting the final remaining
 * workspace would leave the user with no workspace at all, and the
 * app assumes at least one workspace exists (Dashboard, Settings,
 * connect flows all read currentWorkspace). Instead of inventing an
 * empty "no workspace" state across the whole app, deletion of the
 * last workspace is refused with a clear message. The user can rename
 * it instead, or create a second workspace first and then delete this
 * one.
 */
export function isLastWorkspace(workspaceCount: number): boolean {
  return workspaceCount <= 1;
}

/**
 * Delete confirm: the user must type the workspace name EXACTLY
 * (no trim, no case folding) — a mistyped name blocks the delete.
 */
export function typedConfirmMatches(input: string, expectedName: string): boolean {
  return input === expectedName;
}

/** Client-side duplicate check for rename (excludes the workspace
 *  being renamed). Names compare normalized + case-insensitive, the
 *  same rule the server unique index enforces (migration 0021). The
 *  server 23505 mapping in renameLiveWorkspace is the backstop. */
export function isDuplicateWorkspaceName(
  workspaces: { id: string; name: string }[],
  name: string,
  excludeId: string,
): boolean {
  const wanted = normalizeWorkspaceName(name).toLowerCase();
  return workspaces.some(
    (w) =>
      w.id !== excludeId &&
      normalizeWorkspaceName(w.name).toLowerCase() === wanted,
  );
}

/** Minimal shape of the Supabase client surface rename/delete use.
 *
 * WARNING — call update()/delete() as METHODS on the object from()
 * returns (query.update(...), query.delete()), NEVER extract them
 * unbound (const update = query.update; update(...)). The real
 * @supabase/postgrest-js PostgrestQueryBuilder methods read `this`
 * (this.cloneRequestState()) and throw a TypeError when called
 * unbound — live bug 2026-12-05: both Rename and Delete hung with
 * the button disabled forever, because the throw rejected the
 * promise and the modal's bare `.then()` never cleared `busy`.
 * See the regression tests in workspaceManage.test.ts, which use a
 * `this`-sensitive fake client that reproduces the live failure. */
export interface WorkspaceManageDb {
  from(table: string): {
    update?(row: Record<string, unknown>): {
      eq(
        column: string,
        value: unknown,
      ): PromiseLike<{ error: { message: string; code?: string } | null }>;
    };
    delete?(): {
      eq(
        column: string,
        value: unknown,
      ): PromiseLike<{ error: { message: string; code?: string } | null }>;
    };
  };
}

export type RenameLiveWorkspaceResult =
  | { ok: true }
  | { ok: false; error: "duplicate-name" | "rename-failed" };

/**
 * Rename a workspace row in Supabase. Maps the 0021 unique-index
 * violation (23505) to 'duplicate-name'; any other failure (including
 * RLS for a non-owner) to 'rename-failed'.
 *
 * Never rejects: a throw from the client (network, or a
 * `this`-dependent builder method called wrongly — the live hang of
 * 2026-12-05) is caught and reported as 'rename-failed', so callers
 * can always show an error instead of hanging with a disabled button.
 */
export async function renameLiveWorkspace(
  db: WorkspaceManageDb,
  input: { id: string; name: string },
): Promise<RenameLiveWorkspaceResult> {
  try {
    const query = db.from("workspaces");
    if (!query.update) return { ok: false, error: "rename-failed" };
    // Call update() as a METHOD on the query builder — never extract
    // it unbound (see the interface warning above).
    const { error } = await query.update({ name: input.name }).eq("id", input.id);
    if (!error) return { ok: true };
    if (error.code === "23505") return { ok: false, error: "duplicate-name" };
    return { ok: false, error: "rename-failed" };
  } catch {
    return { ok: false, error: "rename-failed" };
  }
}

export type DeleteLiveWorkspaceResult =
  | { ok: true }
  | { ok: false; error: "delete-failed" };

/**
 * Delete a workspace row in Supabase. All workspace-owned rows
 * cascade (see the module header). Any failure (RLS, network) is
 * reported — the UI must never pretend the workspace is gone.
 *
 * Never rejects: see renameLiveWorkspace (same 2026-12-05 live hang
 * — the unbound `.delete` extraction threw inside the async function
 * and the modal's bare `.then()` never cleared `busy`).
 */
export async function deleteLiveWorkspace(
  db: WorkspaceManageDb,
  input: { id: string },
): Promise<DeleteLiveWorkspaceResult> {
  try {
    const query = db.from("workspaces");
    if (!query.delete) return { ok: false, error: "delete-failed" };
    // Call delete() as a METHOD on the query builder — never extract
    // it unbound (see the interface warning above).
    const { error } = await query.delete().eq("id", input.id);
    if (!error) return { ok: true };
    return { ok: false, error: "delete-failed" };
  } catch {
    return { ok: false, error: "delete-failed" };
  }
}
