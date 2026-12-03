-- Social Hub — migration 0016: per-workspace kill switch (Phase 11).
--
-- ONE toggle per workspace that pauses ALL scheduled publishing for that
-- workspace instantly. The scheduler Worker checks this flag at the start
-- of every run (before any claim) and skips the whole workspace — no
-- claims, no publishes, no queue drains, no evergreen recycles. Due
-- posts are NOT dropped: they stay `scheduled`/pending and publish on
-- the next run after the switch is turned off again.
--
-- RLS: the flag is workspace data. The existing `workspaces_update_owner`
-- policy (migration 0001) lets only the owner UPDATE the workspaces row,
-- so editors cannot flip the flag with a plain UPDATE. To let owners AND
-- editors use the switch without widening that policy to every column,
-- the toggle goes through the SECURITY DEFINER function below, which
-- checks `has_workspace_role(..., array['owner', 'editor'])` and updates
-- ONLY this one column. The web app always calls that function (never a
-- direct UPDATE), so both roles work identically.

alter table public.workspaces
  add column if not exists publishing_paused boolean not null default false;

comment on column public.workspaces.publishing_paused is
  'Phase 11 kill switch: when true, the scheduler skips this entire workspace (no claims, no publishes). Due posts stay scheduled and publish after the switch is turned off.';

-- Toggle the kill switch. Returns true when the workspace exists and the
-- flag was written. Raises when the caller is not an owner or editor of
-- the workspace; returns false for an unknown workspace id.
create or replace function public.set_workspace_publishing_paused(
  p_workspace_id uuid,
  p_paused boolean
)
returns boolean
language plpgsql
security definer
as $$
begin
  if not public.has_workspace_role(p_workspace_id, array['owner', 'editor']) then
    raise exception 'not allowed: only a workspace owner or editor can pause publishing';
  end if;
  update public.workspaces
    set publishing_paused = p_paused
    where id = p_workspace_id;
  return found;
end;
$$;

revoke all on function public.set_workspace_publishing_paused(uuid, boolean) from public;
grant execute on function public.set_workspace_publishing_paused(uuid, boolean) to authenticated;
