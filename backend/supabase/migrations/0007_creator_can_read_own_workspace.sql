-- 0007_creator_can_read_own_workspace.sql — workspace creator can
-- SELECT the row they just created (bug fix, 2026-11-30).
--
-- WHY: workspaces_select_member (0001) only allowed members to read a
-- workspace, but the membership row is inserted AFTER the workspace
-- row. A creator therefore could not read their own brand-new row —
-- so `insert(...).select("id")` from the web app returned zero rows
-- and the app fell back to a local-only workspace that vanished on
-- reload (the row sat orphaned in the DB, invisible to its creator).
-- The app now generates the workspace id client-side and never
-- select-after-inserts (see apps/web/src/lib/workspaces.ts), but the
-- policy itself was still a trap for any future read-before-membership,
-- so creators can now read workspaces they created. Membership is
-- still required for everything else (members, posts, accounts) —
-- this changes nothing about who can see other users' data.
drop policy if exists "workspaces_select_member" on public.workspaces;
create policy "workspaces_select_member" on public.workspaces
  for select using (
    public.is_workspace_member(id) or created_by = auth.uid()
  );
