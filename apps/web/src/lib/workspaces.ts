// Live workspace creation against Supabase (web app).
//
// WHY this module exists (bug found 2026-11-30, production):
// the old code did
//   supabase.from("workspaces").insert({ name, created_by: userId })
//     .select("id").single()
// and PostgREST applies the SELECT RLS policy to the rows an INSERT
// returns. Before the membership row exists,
// `workspaces_select_member` (is_workspace_member(id)) is FALSE for
// the brand-new row, so the select returned ZERO rows, `.single()`
// errored, and the app silently fell back to a local-only `ws_...`
// workspace that vanished on reload — while the UI still showed
// "workspace created". The workspace row was left orphaned in the DB.
//
// The fix: generate the UUID on the client and insert it explicitly,
// with NO `.select()` on the insert. The id is known before the call,
// so the membership insert can run right after. Any failure is
// returned as an error — never a silent local fallback.

/**
 * Maximum workspaces one user may create. SINGLE source of truth for
 * the limit in app code — it MUST match the `101` in the server-side
 * trigger in backend/supabase/migrations/0021_workspace_limit_101.sql
 * (function public.enforce_workspace_limit), which enforces the same
 * limit even for direct API inserts. The UI workstream reads this
 * constant to disable/hide the create button at the limit; the
 * trigger is the enforcement that cannot be bypassed.
 */
export const MAX_WORKSPACES = 101;

/** Maximum workspace name length, in characters, after normalizing. */
export const MAX_WORKSPACE_NAME_LENGTH = 100;

export interface WorkspaceDb {
  from(table: string): {
    insert(
      row: Record<string, unknown>,
    ): PromiseLike<{ error: { message: string; code?: string } | null }>;
    /**
     * Optional: the real Supabase client has it; minimal fakes may
     * omit it. Only used for the best-effort description save (see
     * createLiveWorkspace) — never for anything the create depends on.
     */
    update?(row: Record<string, unknown>): {
      eq(
        column: string,
        value: unknown,
      ): PromiseLike<{ error: { message: string; code?: string } | null }>;
    };
  };
}

export interface LiveWorkspace {
  id: string;
  name: string;
  role: "owner";
}

export type CreateLiveWorkspaceResult =
  | { ok: true; workspace: LiveWorkspace }
  | {
      ok: false;
      error:
        | "workspace-insert-failed"
        | "membership-insert-failed"
        | "limit-reached"
        | "duplicate-name";
    };

/**
 * Trim leading/trailing whitespace and collapse every internal run of
 * whitespace to a single space, so "  Voice   of Deen  " and
 * "Voice of Deen" are the same name. Matches the server-side unique
 * index on (created_by, lower(btrim(name))) in migration 0021, which
 * trims (but does not collapse) — collapsing here keeps the UI and
 * the DB from disagreeing about near-identical names.
 */
export function normalizeWorkspaceName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export type ValidateWorkspaceNameResult =
  | { ok: true; name: string }
  | { ok: false; error: "empty" | "too-long" };

/**
 * Validate a workspace name after normalizing it. Bengali and English
 * names are both allowed. Returns the normalized name on success.
 */
export function validateWorkspaceName(name: string): ValidateWorkspaceNameResult {
  const normalized = normalizeWorkspaceName(name);
  if (normalized.length === 0) {
    return { ok: false, error: "empty" };
  }
  if ([...normalized].length > MAX_WORKSPACE_NAME_LENGTH) {
    return { ok: false, error: "too-long" };
  }
  return { ok: true, name: normalized };
}

/**
 * Create a workspace row + the creator's owner membership in Supabase.
 * Returns the workspace on success; on any failure returns an error
 * code and creates NOTHING the UI may pretend is saved.
 *
 * Error mapping for the workspace insert (migration 0021 contracts):
 * - the limit trigger raises an exception whose message starts with
 *   `workspace_limit_reached` -> 'limit-reached'.
 * - the (created_by, lower(btrim(name))) unique index raises a
 *   PostgREST 23505 unique violation -> 'duplicate-name'.
 * Anything else -> 'workspace-insert-failed'.
 *
 * Description: the `description` column only exists once migration
 * 0021 is applied, so it is saved with a SEPARATE, best-effort update
 * AFTER the workspace + membership are created — never as part of the
 * insert (an unknown column would fail the whole insert on a
 * pre-migration database). If that update fails for any reason
 * (column missing, RLS, network) the error is swallowed: the
 * workspace was still created successfully and the description is
 * simply dropped. Callers must not treat a failed description save
 * as a failed create.
 */
export async function createLiveWorkspace(
  db: WorkspaceDb,
  input: { userId: string; name: string; description?: string },
): Promise<CreateLiveWorkspaceResult> {
  const id = crypto.randomUUID();
  const { error: wsError } = await db
    .from("workspaces")
    .insert({ id, name: input.name, created_by: input.userId });
  if (wsError) {
    if (wsError.message.includes("workspace_limit_reached")) {
      return { ok: false, error: "limit-reached" };
    }
    if (wsError.code === "23505") {
      return { ok: false, error: "duplicate-name" };
    }
    return { ok: false, error: "workspace-insert-failed" };
  }
  const { error: memberError } = await db.from("workspace_members").insert({
    workspace_id: id,
    user_id: input.userId,
    role: "owner",
  });
  if (memberError) {
    return { ok: false, error: "membership-insert-failed" };
  }
  // Best-effort description save (see the doc comment above): the
  // column only exists after migration 0021, so pre-migration this
  // update fails and the description is dropped — the create still
  // succeeds. Swallow every failure, including a missing update().
  const description = input.description?.trim();
  if (description) {
    try {
      await db.from("workspaces").update?.({ description }).eq("id", id);
    } catch {
      // Intentionally swallowed: description is optional metadata.
    }
  }
  return { ok: true, workspace: { id, name: input.name, role: "owner" } };
}
