-- The audit log on the web page. The page reads public.audit_log itself: Row
-- Level Security gives it to the workspace's owner and admins only, and no
-- signed-in person may write it. Missing until now were names, since no table a
-- person may read says who a user id is, and an index for reading page by page.

-- The people of a workspace: its members, and whoever its audit log has as the
-- one who acted or was acted on, so removed people too (role null). For owners
-- and admins only.
--
-- `name` is what the person is called in this workspace (display_name, which no
-- two people there share). Without one, or once they are removed, it is the part
-- of the sign-in address before the @, and null for who has done nothing in this
-- workspace. Anyone can own a workspace and add any user id to it without
-- asking, so being a member, or having had something done to you, must not give
-- your address away. Only what people do themselves counts: a message, or an entry
-- in the log. Leaving, or anything else done to oneself, doesn't: someone who
-- was added by a stranger must be able to leave without telling who they are.
-- Nor does a wrong pairing code: where that was written to the log (before
-- pair_code_lockout), it went to whichever workspace the person was in longest.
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
      -- As text: a target_id that is no uuid must not cost everyone their name.
      select t.id from public.audit_log a join auth.users t on t.id::text = a.target_id
       where a.workspace_id = p_workspace_id and a.target_type = 'user'
    ), active as (
      select a.actor_user_id as id from public.audit_log a
       where a.workspace_id = p_workspace_id and a.target_id is distinct from a.actor_user_id::text
         and a.action <> 'pairing.code_miss'
    )
    select u.id,
           coalesce(wm.display_name,
             case when u.id in (select ac.id from active ac)
                    or exists (select 1 from public.messages m where m.sender_user_id = u.id and m.workspace_id = p_workspace_id)
                  then split_part(u.email, '@', 1) end),
           wm.role
      from people p
      join auth.users u on u.id = p.id
      left join public.workspace_members wm on wm.workspace_id = p_workspace_id and wm.user_id = u.id;
end;
$$;
revoke all on function public.audit_people(uuid) from public, anon, authenticated, service_role;
grant execute on function public.audit_people(uuid) to authenticated;

-- Since when someone is a member is not for the one who adds them to say: it
-- decides which workspace is their first. Everything else can be given as before.
revoke insert on public.workspace_members from authenticated;
grant insert (workspace_id, user_id, role, display_name) on public.workspace_members to authenticated;

create index audit_log_workspace_id_idx on public.audit_log (workspace_id, id desc);
