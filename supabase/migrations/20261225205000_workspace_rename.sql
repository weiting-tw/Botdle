-- Renaming a workspace: only its owner, and every change is in the audit log.
--
-- Owners and admins could update workspaces.name directly. That left no trace,
-- so the policy and the grant are taken back and hub_rename_workspace, called by
-- the `api` function, is the only way.

-- Locks the workspace first: of two renames at once the second one logs the name
-- the first one gave, and a role change in progress is waited for.
create function public.hub_rename_workspace(p_user_id uuid, p_workspace_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old text;
  new_ text := private.clean_name(p_name);
begin
  select w.name into old from public.workspaces w where w.id = p_workspace_id for no key update;
  if not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'workspace owner required' using errcode = '42501';
  end if;
  if new_ is null or char_length(new_) > 80 then
    raise exception 'a name takes 1 to 80 characters' using errcode = '22023';
  end if;
  if new_ is distinct from old then
    update public.workspaces set name = new_ where id = p_workspace_id;
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'workspace.renamed', 'workspace', p_workspace_id::text, jsonb_build_object('from', old, 'to', new_));
  end if;
  return jsonb_build_object('workspace_id', p_workspace_id, 'name', new_);
end;
$$;
revoke all on function public.hub_rename_workspace(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.hub_rename_workspace(uuid, uuid, text) to service_role;

drop policy workspaces_update on public.workspaces;
revoke update (name) on public.workspaces from authenticated;

-- Open pages show the new name at once. Row Level Security applies to what each
-- subscriber is sent (workspaces_select, no_oauth_clients), and members can read
-- every column already. A DELETE is not filtered, but carries only the id, as
-- with channels.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'workspaces') then
    alter publication supabase_realtime add table public.workspaces;
  end if;
end;
$$;
