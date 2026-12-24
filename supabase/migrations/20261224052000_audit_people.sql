-- The audit log on the web page. The page reads public.audit_log itself: Row
-- Level Security gives it to the workspace's owner and admins only, and no
-- signed-in person may write it. Missing until now were names, since no table a
-- person may read says who a user id is, and an index for reading page by page.

-- The people of a workspace: its members, and whoever its audit log has as the
-- one who acted or was acted on, so removed people too (role null). For owners
-- and admins only. `name` is the part of the sign-in address before the @: the
-- name people give themselves (raw_user_meta_data) can be changed by them to
-- anyone's, and the page doesn't need the whole address.
create function public.audit_people(p_workspace_id uuid)
returns table (user_id uuid, name text, role public.workspace_role)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- As the no_oauth_clients policies: this function reads past them.
  if (select auth.jwt() ->> 'client_id') is not null or not private.is_workspace_admin(p_workspace_id) then
    raise exception 'workspace owner or admin required' using errcode = '42501';
  end if;
  return query
    with people as (
      select m.user_id as id from public.workspace_members m where m.workspace_id = p_workspace_id
      union
      select a.actor_user_id from public.audit_log a where a.workspace_id = p_workspace_id
      union
      select a.target_id::uuid from public.audit_log a where a.workspace_id = p_workspace_id and a.target_type = 'user'
    )
    select u.id, split_part(u.email, '@', 1), wm.role
      from people p
      join auth.users u on u.id = p.id
      left join public.workspace_members wm on wm.workspace_id = p_workspace_id and wm.user_id = u.id;
end;
$$;
revoke all on function public.audit_people(uuid) from public, anon, authenticated, service_role;
grant execute on function public.audit_people(uuid) to authenticated;

create index audit_log_workspace_id_idx on public.audit_log (workspace_id, id desc);
