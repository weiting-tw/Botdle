-- Two kinds of channel: an ordinary one, and a direct message between people ('dm'). The second can't be used yet:
-- nobody can be put in one. This is what has to hold before the first one is made.
--
--   Who reads it      who is in it. Not the workspace's owner and admins, whom every rule about channels let in until now.
--   Who manages it    nobody: not renamed, paused, archived or deleted, no brief, no limits.
--   Who can be in it  nobody until the migration that makes them: private.channel_members_dm refuses every row, a bot's
--                     and a person's. That one replaces the function, and lets in the people of the conversation.
--                     Never a bot.
--   What is said      people's text and files. No tasks, approvals, notices or summaries.
--   Who sees it at all  nobody by reading public.channels: a page from before this would list it as a channel. The
--                     messages stay readable to who is in it, since their rules ask private.can_read_channel.
--
-- Without a row of the kind 'dm' nothing is any different. Every channel there is gets the kind 'channel', and each of
-- the 24 functions that are replaced does the same as before for one. Pages, api, mcp and connectors need no update, and
-- it can be applied before or after any of them.
--
-- Changes no messages. It stops, and nothing has changed, when one of the functions it replaces is not as it was when this
-- was written, or when it can't get its locks in about 10 seconds. Then run it again.
--
-- Locks, from section 0 to the end: public.channels, public.channel_members and public.message_reactions against
-- reading and writing, public.messages against writing. Whoever reads messages in the app waits as well, since the rules
-- for that read channels. All at once or not at all, so that it never waits with one in
-- hand. No table is rewritten and only channels is read through (for a check): under a tenth of a second here.
-- Apply the whole file in one transaction.
--
-- To go back: supabase/rollbacks/20270102030000_channel_kind.sql, in one transaction. It refuses once there is a direct
-- message: the functions from before would show it to the owner and admins. From then on only forwards.

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.can_read_channel(uuid)', '3a1e1e2c17869eaaed8d8ae761352d99'),
    ('private.can_post_channel(uuid)', '5a19cd131ac818cd1920fe3ea7780a1c'),
    ('private.person_in_channel(uuid,uuid,boolean)', 'b7bb0a7a173bfc53e3866df57cd75514'),
    ('private.is_channel_manager(uuid)', 'ff520179953c5ac395452cb203cb7c39'),
    ('private.channel_to_manage(uuid,uuid)', '634e49d5386b7804599a568be7fc65d1'),
    ('private.readers_gone(uuid[],uuid[])', 'becef5f6bfd3737f38397716de0120cc'),
    ('private.push_decides(uuid,public.approvals)', '919bd3a2c5998be9d8111793fdd1bb93'),
    ('public.hub_bot_people(text)', 'a7feb9a1a7fafc5e8d4238d3d384f820'),
    ('private.my_task_channels(uuid)', '824fb9617b21ecbd00de52eb0327c076'),
    ('private.waiting_on_me(uuid)', 'a898d49771d28deaa9b2d4920b00a89a'),
    ('private.task_require_manager(uuid,public.tasks)', '2df6ffc507690fcf79c759f09be7d49b'),
    ('private.task_confirmer(uuid,uuid)', '1533aa2a5ad9a76132bdaf37424cbf02'),
    ('private.can_reassign_task(uuid,public.messages)', '73d40dd8e418963a4b6bc832e27c0e78'),
    ('private.not_in_e2e()', 'e8d0a78fba1353e6b306e581ef90a4b2'),
    ('private.summary_message(uuid,uuid)', 'e8d9e5586278af30ed05aab0af068ba9'),
    ('public.hub_set_channel_brief(uuid,uuid,jsonb,integer)', '272608e45a0c871446f53ba83f8adcef'),
    ('public.hub_set_bot_permission(uuid,uuid,text,uuid,text,boolean,text)', '453c6fe7caa0fc5df9dbcd46aeb75803'),
    ('public.hub_set_member_channels(uuid,uuid,uuid,uuid[])', '357f9f54fb447cc13ebaf890b594f8ea'),
    ('public.hub_workspace_invite_create(uuid,uuid,text,uuid[],integer,integer)', 'b44d7e18854fb8b8a5d1f4720f8458ab'),
    ('public.hub_pair_approve(uuid,text,uuid,text,text,uuid[])', 'a55e2168843819c25530cc14dc8f7fde'),
    ('private.hosted_echo_add(uuid,uuid,uuid[])', 'b878f399ebd31d4a4a8b44b012c05686'),
    ('private.channel_must_stay(public.channels)', '289d232967855b3dd8c9008daa4b257e'),
    ('private.plan_tell(uuid,text,uuid[],timestamp with time zone)', 'dabc152a922a20ff6333b42844ec79d8'),
    ('public.audit_people(uuid)', '8b8a641e3fde54870d7cb42ae59a44d5')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 0. The kind
-- ---------------------------------------------------------------------------
do $$
begin
  for try in 1..100 loop
    begin
      lock table public.channels, public.channel_members, public.message_reactions in access exclusive mode nowait;
      lock table public.messages in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
end;
$$;

-- Not the value 'dm' that public.channel_visibility has had from the start: who manages a channel changes its visibility.
alter table public.channels
  add column kind text not null default 'channel' check (kind in ('channel', 'dm')),
  -- Without created_by: who made it would be put in it as its manager (private.add_channel_creator).
  add constraint channels_dm_check check (kind = 'channel' or (
    visibility = 'private' and created_by is null and topic is null and human_wake_policy = 'mentions_only'
    and daily_message_budget is null and paused_at is null and archived_at is null and not is_default and not e2e));

create function private.channels_kind()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'kind_fixed: a channel stays of the kind it was made' using errcode = '55000';
end;
$$;
revoke all on function private.channels_kind() from public, anon, authenticated;
create trigger channels_kind before update on public.channels
  for each row when (new.kind is distinct from old.kind) execute function private.channels_kind();

-- The caller's own rules on public.channels hide it, so policies ask here.
create function private.is_dm(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.channels c where c.id = p_channel_id and c.kind = 'dm');
$$;
create function private.channel_is_archived(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.channels c where c.id = p_channel_id and c.archived_at is not null);
$$;
revoke all on function private.is_dm(uuid), private.channel_is_archived(uuid) from public, anon;
grant execute on function private.is_dm(uuid) to authenticated, service_role;
grant execute on function private.channel_is_archived(uuid) to authenticated;

create policy channels_no_dm on public.channels as restrictive for select to authenticated using (kind = 'channel');
create policy channels_insert_no_dm on public.channels as restrictive for insert to authenticated with check (kind = 'channel');
-- Leaving one is not up to a row that is deleted.
create policy channel_members_delete_no_dm on public.channel_members as restrictive for delete to authenticated
  using (not (select private.is_dm(channel_id)));

-- As in 20261225090000_channel_archive, but it reads public.channels past the caller's rules: one's own emoji in a
-- direct message can be taken back.
drop policy message_reactions_delete on public.message_reactions;
create policy message_reactions_delete on public.message_reactions
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id))
         and not (select private.channel_is_archived(channel_id)));

-- Whoever writes the row: hub functions write past the policies.
create function private.channel_members_dm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_dm(new.channel_id) then
    return new;
  end if;
  -- The row policy's own words: others would tell that there is a direct message.
  if (select auth.role()) = 'authenticated' then
    raise exception 'new row violates row-level security policy for table "channel_members"' using errcode = '42501';
  end if;
  raise exception 'dm_members: nobody can be put in a direct message' using errcode = '55000';
end;
$$;
revoke all on function private.channel_members_dm() from public, anon, authenticated;
create trigger channel_members_a_dm before insert or update on public.channel_members
  for each row execute function private.channel_members_dm();

create function private.messages_dm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_dm(new.channel_id)
     -- The row policy, checked after this, refuses it, and says nothing about the channel.
     or ((select auth.role()) = 'authenticated'
         and ((select auth.jwt() ->> 'client_id') is not null or not private.can_post_channel(new.channel_id))) then
    return new;
  end if;
  if new.sender_kind <> 'human' or new.type <> 'text' then
    raise exception 'dm_text_only: a direct message takes only what people write in it' using errcode = '55000';
  elsif new.sender_user_id is null or not private.person_in_channel(new.sender_user_id, new.channel_id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.messages_dm() from public, anon, authenticated;
create trigger messages_a_dm before insert on public.messages
  for each row execute function private.messages_dm();

-- ---------------------------------------------------------------------------
-- 1. Who reads, posts and manages: being an owner or admin counts in ordinary channels only
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.can_read_channel(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        (c.kind = 'channel' and private.role_at_least(m.role, 'admin'))
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
        )
      )
  );
$function$;

-- In a direct message only while someone else is still in it.
-- From supabase/db-functions/private.can_post_channel.sql
CREATE OR REPLACE FUNCTION private.can_post_channel(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and c.archived_at is null
      and (
        (c.kind = 'channel' and private.role_at_least(m.role, 'admin'))
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
            and cm.permission in ('post', 'task', 'admin')
            and (c.kind = 'channel' or exists (
              select 1 from public.channel_members o
              where o.channel_id = c.id and o.kind = 'human' and o.user_id <> m.user_id))
        )
      )
  );
$function$;

-- The same two rules for any person.
-- From supabase/db-functions/private.person_in_channel.sql
CREATE OR REPLACE FUNCTION private.person_in_channel(p_user_id uuid, p_channel_id uuid, p_post boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = p_user_id
    where c.id = p_channel_id
      and (c.archived_at is null or not p_post)
      and (c.kind = 'channel' or not p_post or exists (
        select 1 from public.channel_members o
        where o.channel_id = c.id and o.kind = 'human' and o.user_id <> p_user_id))
      and ((c.kind = 'channel' and private.has_workspace_role(p_user_id, c.workspace_id, 'admin'))
           or (private.has_workspace_role(p_user_id, c.workspace_id, 'member')
               and (cm.permission in ('post', 'task', 'admin')
                    or (cm.permission is not null and not p_post)))));
$function$;

-- Nobody manages a direct message.
CREATE OR REPLACE FUNCTION private.is_channel_manager(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and c.kind = 'channel'
      and (
        private.role_at_least(m.role, 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
            and cm.permission = 'admin'
        )
      )
  );
$function$;

-- So it is not archived or deleted either.
CREATE OR REPLACE FUNCTION private.channel_to_manage(p_user_id uuid, p_channel_id uuid)
 RETURNS public.channels
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
begin
  perform 1 from public.workspaces w
   where w.id = (select c.workspace_id from public.channels c where c.id = p_channel_id) for no key update;
  select * into ch from public.channels where id = p_channel_id for no key update;
  if ch.id is null or ch.kind <> 'channel' or not private.person_in_channel(p_user_id, ch.id, false) then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  if not private.has_workspace_role(p_user_id, ch.workspace_id, 'admin') and not exists (
    select 1 from public.channel_members cm
     where cm.channel_id = ch.id and cm.kind = 'human' and cm.user_id = p_user_id and cm.permission = 'admin') then
    raise exception 'only a workspace owner or admin, or an admin of the channel, can do this' using errcode = '42501';
  end if;
  return ch;
end;
$function$;

CREATE OR REPLACE FUNCTION private.readers_gone(p_users uuid[], p_channels uuid[])
 RETURNS TABLE(user_id uuid, channel_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with maybe as materialized (
    select x.who, c.id
      from unnest(p_users, p_channels) x (who, channel)
      join public.channels c on c.id = x.channel -- not one that is being deleted
      left join public.workspace_members m on m.workspace_id = c.workspace_id and m.user_id = x.who
      left join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = x.who
     where x.who is not null
       and ((c.kind = 'channel' and m.role in ('owner', 'admin')) or (m.user_id is not null and cm.permission is not null)) is not true
  )
  select b.who, b.id from maybe b where not private.person_in_channel(b.who, b.id, false);
$function$;

CREATE OR REPLACE FUNCTION private.push_decides(p_user_id uuid, a public.approvals)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p_user_id is distinct from a.requested_by_user_id
     and case when cardinality(a.approver_ids) > 0 then p_user_id = any (a.approver_ids)
              else private.has_workspace_role(p_user_id, a.workspace_id, 'admin') and not private.is_dm(a.channel_id) end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_bot_people(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
begin
  return (select coalesce(jsonb_object_agg(ch.id, case when ch.e2e then '[]'::jsonb else (
              select coalesce(jsonb_agg(jsonb_build_object('user_id', wm.user_id, 'name', wm.display_name, 'role', wm.role,
                         'display_name', coalesce(wm.display_name || '（' || wm.role || '）', wm.role::text))
                       order by wm.role, wm.display_name, wm.user_id), '[]'::jsonb)
                from public.workspace_members wm
                left join public.channel_members cm on cm.channel_id = ch.id and cm.kind = 'human' and cm.user_id = wm.user_id
               where wm.workspace_id = ch.workspace_id and ((ch.kind = 'channel' and wm.role in ('owner', 'admin')) or cm.permission is not null)) end), '{}'::jsonb)
            from public.channel_members m join public.channels ch on ch.id = m.channel_id
           where m.agent_id = c.agent_id and m.kind = 'agent' and ch.archived_at is null);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. What there is none of in a direct message: tasks, approvals, briefs, summaries
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.my_task_channels(p_workspace_id uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(c.id), '{}')
    from public.channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.user_id = (select auth.uid())
   where c.workspace_id = p_workspace_id and c.kind = 'channel' and c.archived_at is null
     and (select auth.jwt() ->> 'client_id') is null
     and (private.role_at_least(m.role, 'admin')
          or exists (select 1 from public.channel_members cm
                      where cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = m.user_id));
$function$;

CREATE OR REPLACE FUNCTION private.waiting_on_me(p_workspace_id uuid)
 RETURNS TABLE(kind text, message_id uuid, channel_id uuid, created_at timestamp with time zone, at timestamp with time zone, body text, files jsonb, bots jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as materialized (
    select m.user_id, private.role_at_least(m.role, 'admin') as is_admin
      from public.workspace_members m
     where m.workspace_id = p_workspace_id and m.user_id = (select auth.uid())
       and (select auth.jwt() ->> 'client_id') is null
  ), chans as materialized (
    select c.id, c.e2e
      from me join public.channels c on c.workspace_id = p_workspace_id
     where c.kind = 'channel' and c.archived_at is null and private.can_read_channel(c.id)
  ), asked as materialized (
    -- 30 days: a bot that was off may get a message, and fail, long after it was sent.
    -- "is true" makes the list of channels a filter. As a join, the planner may go through a person's
    -- messages again for each channel: it doesn't know how many channels there are.
    select m.id, m.channel_id, m.created_at, m.mentioned_agent_ids
      from public.messages m
     where m.sender_kind = 'human' and m.sender_user_id = (select user_id from me)
       and m.created_at >= now() - interval '30 days'
       and m.workspace_id = p_workspace_id and m.type = 'text' and m.mentioned_agent_ids <> '{}'
       and (m.channel_id in (select id from chans)) is true
  ), suspect as materialized (
    -- Few of them went wrong. One look at the events says which; a bot that was not woken has none, only
    -- a line in the log, from when the message was sent or its channel closed.
    select a.*
      from asked a
     cross join lateral (
       select array_agg(d.agent_id) as reached,
              bool_or(d.state in ('failed', 'timeout') and d.updated_at >= now() - interval '2 days') as is_failed
         from public.delivery_events d
        where d.workspace_id = p_workspace_id and d.message_id = a.id) e
     where e.is_failed or (a.mentioned_agent_ids <@ e.reached) is not true
  ), who as (
    select s.id, s.channel_id, s.created_at, u.agent_id, min(u.n) as pos
      from suspect s
     cross join lateral unnest(s.mentioned_agent_ids) with ordinality u (agent_id, n)
      join public.agents g on g.id = u.agent_id -- not one that was deleted
     where not exists (select 1 from public.tasks t where t.source_message_id = s.id)
       -- Nor one that was, until a person deleted the task: they are done with it.
       and not exists (select 1 from private.deleted_tasks t where t.source_message_id = s.id)
       and not exists (select 1 from public.task_assignments t where t.message_id = s.id and t.task_id is not null)
     group by s.id, s.channel_id, s.created_at, u.agent_id
  ), bot as (
    -- On several computers: the one that got furthest.
    select distinct on (w.id, w.agent_id) w.*, d.connector_id,
           case when back.is_there then 'replied' else coalesce(d.state::text, no.state) end as state,
           case when back.is_there then null
                when d.state in ('failed', 'timeout') then d.last_error_code else no.reason_code end::text as reason,
           case when d.state = 'failed' and not back.is_there then l.detail ->> 'e2e' end as sealed,
           case when o.is_read then l.detail ->> 'reaction' end as reaction, o.is_read as no_reply,
           coalesce(l.at, d.updated_at, no.at) as at
      from who w
      left join public.delivery_events d
        on d.workspace_id = p_workspace_id and d.message_id = w.id and d.agent_id = w.agent_id
      -- When it ended, and how.
      left join lateral (
        select g.at, g.detail from public.message_state_log g
         where g.delivery_event_id = d.id and g.state = d.state and d.state in ('failed', 'timeout', 'replied')
         order by g.id desc limit 1) l on true
      left join lateral (
        select 'failed' as state, g.reason_code, g.at from public.message_state_log g
         where d.id is null and g.message_id = w.id and g.connector_id is null and g.state = 'failed'
           and g.detail ->> 'agent_id' = w.agent_id::text and g.detail ? 'not_woken'
         order by g.id desc limit 1) no on true
      -- An answer that came late counts, whatever its event says.
     cross join lateral (
       select exists (select 1 from public.messages r
                       where r.channel_id = w.channel_id and r.reply_to_id = w.id and r.sender_agent_id = w.agent_id) as is_there) back
     cross join lateral (
       select d.state is not distinct from 'replied' and not back.is_there and coalesce(l.detail ? 'no_reply', false) as is_read) o
     order by w.id, w.agent_id,
              array_position(array['replied', 'processing', 'accepted', 'delivered', 'dispatched', 'failed', 'timeout']::public.lifecycle_state[], d.state),
              o.is_read, at desc
  ), item as (
    select 'message' as kind, b.id, b.channel_id,
           max(b.at) filter (where b.state in ('failed', 'timeout')) as at,
           null as summary,
           jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'connector_id', b.connector_id, 'state', b.state,
             'reason', b.reason, 'sealed', b.sealed, 'reaction', b.reaction, 'no_reply', b.no_reply, 'at', b.at)
             order by b.pos, b.agent_id) as bots
      from bot b
     where b.state is not null
     group by b.id, b.channel_id
    having max(b.at) filter (where b.state in ('failed', 'timeout')) >= now() - interval '2 days'
    union all
    -- Who may decide it: as public.hub_decide_approval.
    select 'approval', a.request_message_id, a.channel_id, a.created_at, a.action_summary,
           case when a.requested_by_agent_id is null then '[]' else jsonb_build_array(jsonb_build_object('agent_id', a.requested_by_agent_id)) end
      from me join public.approvals a on a.workspace_id = p_workspace_id
     where a.status = 'pending' and (a.expires_at is null or a.expires_at > now())
       and (me.is_admin or me.user_id = any (a.approver_ids))
       and (a.channel_id in (select id from chans)) is true
  ), top as materialized (
    select i.* from item i order by i.at desc, i.id limit 101
  )
  -- Texts are read, and decrypted, only for the rows that are sent. Never of a 🔒 channel.
  select t.kind, t.id, t.channel_id, m.created_at, t.at,
         case when not s.is_sealed then left(coalesce(t.summary, private.message_text(m)), 600) end,
         case when s.is_sealed then '[]' else (
           select coalesce(jsonb_agg(f.value -> 'name' order by f.ordinality), '[]')
             from jsonb_array_elements(m.attachments) with ordinality f) end,
         t.bots
    from top t
    join public.messages m on m.id = t.id
    join chans c on c.id = t.channel_id
   cross join lateral (select c.e2e or m.e2e is not null as is_sealed) s
   order by t.at desc, t.id;
$function$;

CREATE OR REPLACE FUNCTION private.task_require_manager(p_user_id uuid, t public.tasks)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_user_id is distinct from t.added_by_user_id and p_user_id is distinct from t.confirm_user_id
     and (private.is_dm(t.channel_id) or not private.has_workspace_role(p_user_id, t.workspace_id, 'admin')) then
    raise exception 'task_not_yours: only who added the task, who is asked to check it, or a workspace owner or admin can do this'
      using errcode = '42501';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.task_confirmer(p_channel_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when p_user_id is not null and private.person_in_channel(p_user_id, c.id, false) then p_user_id
              when c.kind = 'channel' then w.owner_id end
    from public.channels c join public.workspaces w on w.id = c.workspace_id where c.id = p_channel_id;
$function$;

CREATE OR REPLACE FUNCTION private.can_reassign_task(p_user_id uuid, m public.messages)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select (private.has_workspace_role(p_user_id, m.workspace_id, 'admin') and not private.is_dm(m.channel_id))
      or (m.sender_kind = 'human' and m.sender_user_id = p_user_id
          and private.person_in_channel(p_user_id, m.channel_id, true));
$function$;

-- Also keeps briefs, sessions, tasks and goals out of a direct message. Emoji are welcome there.
CREATE OR REPLACE FUNCTION private.not_in_e2e()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if exists (select 1 from public.channels c where c.id = new.channel_id and c.e2e) then
    raise exception 'e2e_not_yet: this does not work in an end-to-end encrypted channel' using errcode = '55000';
  end if;
  if tg_table_name <> 'message_reactions' and private.is_dm(new.channel_id) then
    raise exception 'dm_not_here: this does not work in a direct message' using errcode = '55000';
  end if;
  return new;
end;
$function$;

-- Its text would go to an outside AI service.
CREATE OR REPLACE FUNCTION private.summary_message(p_user_id uuid, p_message_id uuid)
 RETURNS public.messages
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  m public.messages;
begin
  select * into m from public.messages where id = p_message_id for share;
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'summary_gone: no such message' using errcode = 'P0002';
  end if;
  if m.e2e is not null or (select c.e2e from public.channels c where c.id = m.channel_id) then
    raise exception 'summary_e2e: not in an end-to-end encrypted channel' using errcode = '42501';
  end if;
  if private.is_dm(m.channel_id) then
    raise exception 'summary_dm: not in a direct message' using errcode = '42501';
  end if;
  return m;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_channel_brief(p_user_id uuid, p_channel_id uuid, p_brief jsonb, p_version integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  old public.channel_briefs;
  new_ public.channel_briefs;
  f record;
  changed text[] := '{}';
begin
  -- One change at a time per channel.
  select * into ch from public.channels where id = p_channel_id for no key update;
  if ch.id is null or ch.kind <> 'channel' then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, ch.workspace_id);
  if p_brief is null or jsonb_typeof(p_brief) <> 'object' then
    raise exception 'the brief must be an object' using errcode = '22023';
  end if;
  for f in select k.key, k.value, l.max
             from jsonb_each(p_brief) k
             left join (values ('goal', 500), ('scope', 1000), ('done_when', 1000), ('notes', 2000)) l (key, max) on l.key = k.key loop
    if f.max is null then
      raise exception 'unknown field %: a brief has goal, scope, done_when and notes', left(f.key, 40) using errcode = '22023';
    elsif jsonb_typeof(f.value) not in ('string', 'null') then
      raise exception '% must be text', f.key using errcode = '22023';
    elsif char_length(btrim(p_brief->>f.key, E' \t\r\n')) > f.max then
      raise exception '% is over the % character limit', f.key, f.max using errcode = '22023';
    end if;
  end loop;

  select * into old from public.channel_briefs where channel_id = ch.id;
  if p_version is not null and p_version <> coalesce(old.version, 0) then
    raise exception 'the brief was changed meanwhile: it is at version %', coalesce(old.version, 0) using errcode = '55000';
  end if;
  new_.goal := btrim(coalesce(p_brief->>'goal', ''), E' \t\r\n');
  new_.scope := btrim(coalesce(p_brief->>'scope', ''), E' \t\r\n');
  new_.done_when := btrim(coalesce(p_brief->>'done_when', ''), E' \t\r\n');
  new_.notes := btrim(coalesce(p_brief->>'notes', ''), E' \t\r\n');
  if new_.goal <> coalesce(old.goal, '') then changed := changed || 'goal'::text; end if;
  if new_.scope <> coalesce(old.scope, '') then changed := changed || 'scope'::text; end if;
  if new_.done_when <> coalesce(old.done_when, '') then changed := changed || 'done_when'::text; end if;
  if new_.notes <> coalesce(old.notes, '') then changed := changed || 'notes'::text; end if;

  if cardinality(changed) > 0 then
    insert into public.channel_briefs as b (channel_id, workspace_id, goal, scope, done_when, notes, version, updated_by)
    values (ch.id, ch.workspace_id, new_.goal, new_.scope, new_.done_when, new_.notes, 1, p_user_id)
    on conflict (channel_id) do update
      set goal = excluded.goal, scope = excluded.scope, done_when = excluded.done_when, notes = excluded.notes,
          version = b.version + 1, updated_by = excluded.updated_by, updated_at = now()
    returning * into new_;
    -- With the text, so that it can be told what bots were given as version n.
    perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null,
      'channel.brief_changed', 'channel', ch.id::text,
      jsonb_build_object('version', new_.version, 'changed', to_jsonb(changed), 'goal', new_.goal, 'scope', new_.scope,
                         'done_when', new_.done_when, 'notes', new_.notes));
  end if;
  return jsonb_build_object('channel_id', ch.id, 'changed', to_jsonb(changed), 'channel_context', private.channel_context(ch.id));
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_bot_permission(p_user_id uuid, p_agent_id uuid, p_layer text, p_channel_id uuid, p_action text, p_allowed boolean, p_mode text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  was text;
  n integer;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_layer = 'bot_owner' then
    if p_user_id is distinct from private.bot_owner(a.id) then
      raise exception 'only the owner of the bot can change this' using errcode = '42501';
    end if;
    if p_channel_id is not null then
      raise exception 'the bot''s owner sets it for every channel' using errcode = '22023';
    end if;
  elsif p_layer = 'workspace' then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
    if p_channel_id is not null and not exists (
      select 1 from public.channels c where c.id = p_channel_id and c.workspace_id = a.workspace_id and c.kind = 'channel') then
      raise exception 'channel not found' using errcode = 'P0002';
    end if;
  else
    raise exception 'layer must be bot_owner or workspace' using errcode = '22023';
  end if;

  if p_action = 'create_channels' then
    if p_channel_id is not null then
      raise exception 'create_channels is set for the whole workspace, not for one channel' using errcode = '22023';
    end if;
    if p_mode is null or p_mode not in ('off', 'ask', 'allow') then
      raise exception 'mode must be off, ask or allow' using errcode = '22023';
    end if;
    select b.mode into was from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action
       and (b.mode = 'off' or b.layer = 'workspace' or b.set_by = p_user_id); -- as private.bot_channel_rule
    was := coalesce(was, 'ask');
    -- Also when it stays the same: whose yes it is counts.
    delete from public.bot_permission_blocks b where b.agent_id = a.id and b.layer = p_layer and b.action = p_action;
    if p_mode <> 'ask' then
      insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action, mode, set_by)
      values (a.workspace_id, a.id, p_layer, p_action, p_mode, p_user_id);
    end if;
    if was <> p_mode then
      perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
        'agent.permission_changed', 'agent', a.id::text,
        jsonb_build_object('layer', p_layer, 'action', p_action, 'from', was, 'mode', p_mode));
    end if;
    return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'action', p_action, 'mode', p_mode, 'changed', was <> p_mode);
  end if;

  if p_action is null or p_action not in ('wake_bots', 'create_tasks', 'attach_files') then
    raise exception 'action must be wake_bots, create_tasks, attach_files or create_channels' using errcode = '22023';
  end if;
  if p_allowed is null then
    raise exception 'allowed must be true or false' using errcode = '22023';
  end if;

  if p_allowed then
    delete from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action and b.channel_id is not distinct from p_channel_id;
  else
    insert into public.bot_permission_blocks (workspace_id, agent_id, channel_id, layer, action, set_by)
    values (a.workspace_id, a.id, p_channel_id, p_layer, p_action, p_user_id)
    on conflict on constraint bot_permission_blocks_once do nothing;
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.permission_changed', 'agent', a.id::text,
      jsonb_build_object('layer', p_layer, 'channel_id', p_channel_id, 'action', p_action, 'allowed', p_allowed));
  end if;
  return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'channel_id', p_channel_id, 'action', p_action,
                            'allowed', p_allowed, 'changed', n > 0);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. What goes through a workspace's channels, or is given one
-- ---------------------------------------------------------------------------

-- The list holds channels only. A direct message in it, as a page from before sends one that the
-- admin has with that person, is passed over; one that is not in it stays.
CREATE OR REPLACE FUNCTION public.hub_set_member_channels(p_user_id uuid, p_workspace_id uuid, p_member_id uuid, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  picked uuid[] := array(select distinct x from unnest(p_channel_ids) x where x is not null);
  added uuid[];
  removed uuid[];
begin
  if private.member_to_manage(p_user_id, p_workspace_id, p_member_id, false) <> 'member' then
    raise exception 'an owner or admin sees every channel' using errcode = '55000';
  elsif p_channel_ids is null then
    raise exception 'channel_ids must be a list' using errcode = '22023';
  elsif exists (select 1 from unnest(picked) x
                 where not exists (select 1 from public.channels c where c.id = x and c.workspace_id = p_workspace_id)) then
    raise exception 'channel not in workspace' using errcode = '22023';
  end if;
  picked := array(select x from unnest(picked) x where not private.is_dm(x));
  with t as (
    delete from public.channel_members cm
     where cm.workspace_id = p_workspace_id and cm.kind = 'human' and cm.user_id = p_member_id
       and not cm.channel_id = any (picked) and not private.is_dm(cm.channel_id)
    returning cm.channel_id
  )
  select coalesce(array_agg(t.channel_id), '{}') into removed from t;
  with t as (
    insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by)
    select p_workspace_id, x, 'human', p_member_id, 'post', p_user_id from unnest(picked) x
    on conflict (channel_id, user_id) where kind = 'human' do nothing
    returning channel_id
  )
  select coalesce(array_agg(t.channel_id), '{}') into added from t;
  if cardinality(added) + cardinality(removed) > 0 then
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'member.channels_changed', 'user', p_member_id::text,
      jsonb_build_object('added', to_jsonb(added), 'removed', to_jsonb(removed)));
  end if;
  return jsonb_build_object('user_id', p_member_id, 'added', to_jsonb(added), 'removed', to_jsonb(removed));
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_workspace_invite_create(p_user_id uuid, p_workspace_id uuid, p_role text, p_channel_ids uuid[], p_max_uses integer, p_valid_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_role text := coalesce(p_role, 'member');
  uses integer := coalesce(p_max_uses, 1);
  days integer := coalesce(p_valid_days, 7);
  picked uuid[] := array(select distinct x from unnest(p_channel_ids) x where x is not null);
  tok text := private.hub_random_token('', 32);
  i private.workspace_invites;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  if v_role not in ('admin', 'member') then
    raise exception 'role must be admin or member' using errcode = '22023';
  elsif v_role = 'admin' and not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'only an owner can invite an admin' using errcode = '42501';
  elsif uses not between 1 and 100 then
    raise exception 'max_uses must be 1 to 100' using errcode = '22023';
  elsif days not between 1 and 30 then
    raise exception 'valid_days must be 1 to 30' using errcode = '22023';
  end if;
  if v_role = 'admin' then
    picked := '{}'; -- an admin sees every channel
  elsif cardinality(picked) = 0 then
    raise exception 'pick at least one channel' using errcode = '22023';
  elsif exists (select 1 from unnest(picked) x
                 where not exists (select 1 from public.channels c where c.id = x and c.workspace_id = p_workspace_id and c.kind = 'channel')) then
    raise exception 'channel not in workspace' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.workspace_invites.' || p_workspace_id::text));
  if (select count(*) from private.workspace_invites x
       where x.workspace_id = p_workspace_id and x.revoked_at is null and x.expires_at > now() and x.uses < x.max_uses) >= 50 then
    raise exception 'too many open invite links; take some back first' using errcode = '54000';
  end if;

  insert into private.workspace_invites (workspace_id, token_hash, role, max_uses, expires_at, created_by)
  values (p_workspace_id, private.hub_sha256(tok), v_role::public.workspace_role, uses, now() + make_interval(days => days), p_user_id)
  returning * into i;
  insert into private.workspace_invite_channels (invite_id, channel_id) select i.id, x from unnest(picked) x;
  perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
    'workspace_invite.created', 'workspace_invite', i.id::text,
    jsonb_build_object('role', i.role, 'channel_ids', to_jsonb(picked), 'max_uses', i.max_uses, 'expires_at', i.expires_at));
  return jsonb_build_object('id', i.id, 'token', tok, 'role', i.role, 'channel_ids', to_jsonb(picked),
                            'max_uses', i.max_uses, 'expires_at', i.expires_at);
end;
$function$;

-- From supabase/db-functions/public.hub_pair_approve.sql
CREATE OR REPLACE FUNCTION public.hub_pair_approve(p_user_id uuid, p_user_code text, p_workspace_id uuid, p_handle text, p_display_name text, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  pc public.pairing_codes;
  ag public.agents;
  v_handle text := lower(trim(coalesce(p_handle, '')));
  ch_id uuid;
  granted uuid[] := '{}';
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  -- hub_connect_create, the hosted bot and MCP sign-ins approve a code they
  -- made in this same transaction. Nobody typed that one, so the limit does not
  -- apply. Any other code was made in an earlier transaction.
  if not exists (select 1 from public.pairing_codes c
                  where c.user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
                    and c.status = 'pending' and c.created_at = now()) then
    perform private.hub_pair_guard(p_user_id);
  end if;

  select * into pc from public.pairing_codes
  where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
    and status = 'pending'
  for update;
  if pc.id is null or pc.expires_at < now() then
    perform private.hub_pair_miss(p_user_id);
    return private.hub_pair_error(404, 'P0002', 'code not found or expired');
  end if;
  if pc.attempts + 1 > pc.max_attempts then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now() where id = pc.id;
    return private.hub_pair_error(429, '54000', 'too many attempts on this code; start pairing again');
  end if;
  update public.pairing_codes set attempts = attempts + 1 where id = pc.id;

  if v_handle !~ '^[a-z0-9][a-z0-9_-]{0,39}$' then
    raise exception 'handle: lowercase letters, digits, - or _ (max 40)' using errcode = '22023';
  end if;

  select * into ag from public.agents a where a.workspace_id = p_workspace_id and a.handle = v_handle;
  if ag.id is null then
    insert into public.agents (workspace_id, handle, display_name, capabilities, created_by)
    values (p_workspace_id, v_handle,
            left(coalesce(nullif(trim(p_display_name), ''), pc.requested_name, v_handle), 80),
            coalesce(pc.requested_capabilities, '[]'::jsonb), p_user_id)
    returning * into ag;
  elsif private.bot_owner(ag.id) is distinct from p_user_id then
    raise exception 'bot_taken: @% belongs to someone else in this workspace; pick another handle', v_handle using errcode = '55000';
  else
    -- Who takes over the bot of someone who left keeps it, also when they return.
    update public.agents
       set archived_at = null, created_by = p_user_id,
           audience = case when created_by is distinct from p_user_id then 'owner' else audience end,
           display_name = left(coalesce(nullif(trim(p_display_name), ''), display_name), 80)
     where id = ag.id
    returning * into ag;
  end if;

  -- Least privilege: the bot reaches only the channels picked here.
  foreach ch_id in array coalesce(p_channel_ids, '{}') loop
    if not exists (select 1 from public.channels c where c.id = ch_id and c.workspace_id = p_workspace_id and c.kind = 'channel') then
      raise exception 'channel not in workspace' using errcode = '22023';
    end if;
    insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
    values (p_workspace_id, ch_id, 'agent', ag.id, 'post', p_user_id)
    on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
    granted := granted || ch_id;
  end loop;

  update public.pairing_codes
     set status = 'approved', workspace_id = p_workspace_id, agent_id = ag.id,
         approved_by = p_user_id, approved_at = now()
   where id = pc.id;

  perform private.hub_audit(p_workspace_id, 'human', p_user_id, ag.id, null,
    'pairing.approved', 'agent', ag.id::text,
    jsonb_build_object('channels', to_jsonb(granted), 'requested_name', pc.requested_name));

  return jsonb_build_object('agent', to_jsonb(ag), 'channels', to_jsonb(granted));
end;
$function$;

-- From supabase/db-functions/private.hosted_echo_add.sql
CREATE OR REPLACE FUNCTION private.hosted_echo_add(p_user_id uuid, p_workspace_id uuid, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing uuid;
  ps jsonb;
  tk jsonb;
  ch uuid;
  v_agent_id uuid;
  sid uuid;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);

  select c.id, c.agent_id into existing, v_agent_id
  from private.hosted_connectors h
  join public.connectors c on c.id = h.connector_id
  where c.workspace_id = p_workspace_id and c.status <> 'revoked' and h.kind = 'echo'
  limit 1;

  if existing is not null then
    foreach ch in array coalesce(p_channel_ids, '{}') loop
      if exists (select 1 from public.channels x where x.id = ch and x.workspace_id = p_workspace_id and x.kind = 'channel') then
        insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
        values (p_workspace_id, ch, 'agent', v_agent_id, 'post', p_user_id)
        on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
      end if;
    end loop;
    return jsonb_build_object('connector_id', existing, 'agent_id', v_agent_id, 'created', false);
  end if;

  update public.agents a set created_by = p_user_id,
         audience = case when created_by is distinct from p_user_id then 'owner' else audience end -- hub_pair_approve would refuse another's
   where a.workspace_id = p_workspace_id and a.handle = 'echo'
     and exists (select 1 from public.connectors c join private.hosted_connectors h on h.connector_id = c.id
                  where c.agent_id = a.id)
     and not exists (select 1 from public.connectors c where c.agent_id = a.id and c.status <> 'revoked');
  ps := public.hub_pair_start('Echo Bot', 'polling', '["echo", "hosted"]', 'hosted-echo/1');
  perform public.hub_pair_approve(p_user_id, ps->>'user_code', p_workspace_id, 'echo', 'Echo Bot',
                                  coalesce(p_channel_ids, '{}'));
  tk := public.hub_pair_token(ps->>'device_code');
  sid := vault.create_secret(tk->>'token', 'botdle_hosted_' || (tk->>'connector_id'),
                             'Botdle hosted echo connector token');
  insert into private.hosted_connectors (connector_id, kind, secret_id)
  values ((tk->>'connector_id')::uuid, 'echo', sid);
  perform public.hub_register(tk->>'token', 'hosted-echo/1', '["echo", "hosted"]', false, false);

  return jsonb_build_object('connector_id', tk->>'connector_id', 'agent_id', tk->'agent'->>'id', 'created', true);
end;
$function$;

CREATE OR REPLACE FUNCTION private.channel_must_stay(ch public.channels)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if ch.is_default then
    raise exception 'default_channel: the workspace''s default channel cannot be archived or deleted' using errcode = '55000';
  end if;
  if ch.archived_at is null and not exists (
    select 1 from public.channels c
     where c.workspace_id = ch.workspace_id and c.id <> ch.id and c.kind = 'channel' and c.archived_at is null) then
    raise exception 'last_channel: the workspace''s last channel that is not archived cannot be archived or deleted' using errcode = '55000';
  end if;
end;
$function$;

-- From supabase/db-functions/private.plan_tell.sql
CREATE OR REPLACE FUNCTION private.plan_tell(p_user_id uuid, p_event text, p_gone uuid[], p_until timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         case p_event
           when 'plan_choose_bots' then '方案結束了，新的方案放不下全部的 bot。擁有者可以在「方案」選要留哪些。沒選的話，'
             || to_char(p_until at time zone 'Asia/Taipei', 'YYYY-MM-DD') || ' 起先建立的先留，這裡會留下：' || k.kept
           else '方案放不下全部的 bot，擁有者沒有選，所以先建立的先留，這裡留下：' || k.kept || '。其他的先暫停，擁有者可以在「方案」改' end,
         jsonb_strip_nulls(jsonb_build_object('event', p_event, 'owner_id', p_user_id, 'kept', k.kept, 'until', p_until))
    from public.workspaces w join public.channels ch on ch.workspace_id = w.id
   cross join lateral (
     select coalesce(string_agg('@' || b.handle, ' ' order by b.created_at, b.agent_id), '-') as kept
       from private.bots_with_units(p_user_id) b join public.agents a on a.id = b.agent_id
      where a.workspace_id = w.id and not b.agent_id = any (p_gone)) k
   where w.owner_id = p_user_id and ch.kind = 'channel' and ch.archived_at is null
   order by (select max(m.created_at) from public.messages m
              where m.channel_id = ch.id and m.sender_kind = 'human' and m.sender_user_id = p_user_id) desc nulls last, ch.created_at, ch.id
   limit 1;
$function$;

CREATE OR REPLACE FUNCTION public.audit_people(p_workspace_id uuid)
 RETURNS TABLE(user_id uuid, name text, role public.workspace_role)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
                    or exists (select 1 from public.messages m join public.channels c on c.id = m.channel_id and c.kind = 'channel'
                                where m.sender_user_id = u.id and m.workspace_id = p_workspace_id)
                  then split_part(u.email, '@', 1) end),
           wm.role
      from people p
      join auth.users u on u.id = p.id
      left join public.workspace_members wm on wm.workspace_id = p_workspace_id and wm.user_id = u.id;
end;
$function$;
