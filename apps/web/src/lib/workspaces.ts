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

export interface WorkspaceDb {
  from(table: string): {
    insert(
      row: Record<string, unknown>,
    ): PromiseLike<{ error: { message: string } | null }>;
  };
}

export interface LiveWorkspace {
  id: string;
  name: string;
  role: "owner";
}

export type CreateLiveWorkspaceResult =
  | { ok: true; workspace: LiveWorkspace }
  | { ok: false; error: "workspace-insert-failed" | "membership-insert-failed" };

/**
 * Create a workspace row + the creator's owner membership in Supabase.
 * Returns the workspace on success; on any failure returns an error
 * code and creates NOTHING the UI may pretend is saved.
 */
export async function createLiveWorkspace(
  db: WorkspaceDb,
  input: { userId: string; name: string },
): Promise<CreateLiveWorkspaceResult> {
  const id = crypto.randomUUID();
  const { error: wsError } = await db
    .from("workspaces")
    .insert({ id, name: input.name, created_by: input.userId });
  if (wsError) {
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
  return { ok: true, workspace: { id, name: input.name, role: "owner" } };
}
