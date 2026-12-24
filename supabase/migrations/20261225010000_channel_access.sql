-- A member sees a channel only when they are in it (channel_members), public
-- ones too. Owners and admins see every channel, as before. Messages, files,
-- search, reactions, approvals, tasks, briefs and Realtime all ask
-- private.can_read_channel, so they follow. The bot roster, connections, bot
-- pictures and bot permissions now follow as well (private.can_see_agent).

-- Members who could read a public channel until now are put in it first, so that
-- nobody loses one. The locks keep out a channel or member made meanwhile; they
-- are taken all at once or not at all, so that nobody using the hub waits for
-- this while this waits for them.
do $$
begin
  for try in 1..100 loop
    begin
      lock table public.workspace_members, public.channels, public.channel_members,
                 public.agents, public.connectors, public.bot_permission_blocks in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select c.workspace_id, c.id, 'human', m.user_id, 'post'
    from public.channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.role = 'member'
   where c.visibility = 'public'
  on conflict (channel_id, user_id) where kind = 'human' do nothing;
end;
$$;

-- As in 20261224003130_workspace_roles, without the branch for public channels.
create or replace function private.can_read_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        private.role_at_least(m.role, 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
        )
      )
  );
$$;

create or replace function private.can_post_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        private.role_at_least(m.role, 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
            and cm.permission in ('post', 'task', 'admin')
        )
      )
  );
$$;

-- The same two rules for any person, for the hub functions.
create or replace function private.person_in_channel(p_user_id uuid, p_channel_id uuid, p_post boolean)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = p_user_id
    where c.id = p_channel_id
      and (private.has_workspace_role(p_user_id, c.workspace_id, 'admin')
           or (private.has_workspace_role(p_user_id, c.workspace_id, 'member')
               and (cm.permission in ('post', 'task', 'admin')
                    or (cm.permission is not null and not p_post)))));
$$;

create or replace function private.can_reassign_task(p_user_id uuid, m public.messages)
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_workspace_role(p_user_id, m.workspace_id, 'admin')
      or (m.sender_kind = 'human' and m.sender_user_id = p_user_id
          and private.person_in_channel(p_user_id, m.channel_id, true));
$$;

-- Who made a channel reads it back in the statement that makes it, before the
-- trigger has put them in it. Afterwards they are asked like anyone else.
drop policy channels_select on public.channels;
create policy channels_select on public.channels
  for select to authenticated
  using (
    (select private.can_read_channel(id))
    or (created_by = (select auth.uid()) and created_at = now()
        and (select private.is_workspace_member(workspace_id)))
  );

-- ---------------------------------------------------------------------------
-- Bots
-- ---------------------------------------------------------------------------
-- A member sees a bot that is in a channel of theirs, that wrote in one (its
-- messages need its name), or that is their own.
create function private.can_see_agent(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.agents a
    join public.workspace_members m
      on m.workspace_id = a.workspace_id and m.user_id = (select auth.uid())
    where a.id = p_agent_id
      and (private.role_at_least(m.role, 'admin')
           or a.created_by = m.user_id
           or exists (
             select 1 from public.channel_members me
             where me.workspace_id = a.workspace_id and me.kind = 'human' and me.user_id = m.user_id
               and (exists (select 1 from public.channel_members b
                             where b.channel_id = me.channel_id and b.kind = 'agent' and b.agent_id = a.id)
                    or exists (select 1 from public.messages x
                                where x.workspace_id = a.workspace_id and x.sender_agent_id = a.id
                                  and x.channel_id = me.channel_id)))));
$$;
revoke all on function private.can_see_agent(uuid) from public, anon;
grant execute on function private.can_see_agent(uuid) to authenticated;

-- An admin's own insert is read back before can_see_agent finds the row.
drop policy agents_select on public.agents;
create policy agents_select on public.agents
  for select to authenticated
  using ((select private.is_workspace_admin(workspace_id)) or (select private.can_see_agent(id)));

drop policy connectors_select on public.connectors;
create policy connectors_select on public.connectors
  for select to authenticated
  using ((select private.can_see_agent(agent_id)));

drop policy bot_permission_blocks_select on public.bot_permission_blocks;
create policy bot_permission_blocks_select on public.bot_permission_blocks
  for select to authenticated
  using ((select private.can_see_agent(agent_id))
         and (channel_id is null or (select private.can_read_channel(channel_id))));

-- As in 20261224150936_bot_icons, for the bots the person sees.
create or replace function private.icon_readable(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.jwt() ->> 'client_id') is null and exists (
    select 1 from private.bot_icons i
     where i.path = p_path and private.can_see_agent(i.agent_id)
       and private.icon_shown(i.agent_id) is not null);
$$;
