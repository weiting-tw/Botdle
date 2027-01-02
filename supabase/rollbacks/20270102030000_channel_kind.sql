-- Goes back from 20270102030000_channel_kind. Not a migration: nothing applies it by itself.
-- Apply the whole file in one transaction (psql -1), and take its row out of supabase_migrations.schema_migrations.
-- Find that row by name = 'channel_kind', not by the number of this file: the hosted project records the time it was
-- applied as the version.
--
-- It refuses, and nothing has changed, when
--   there is a direct message. The functions from before let a workspace's owner and admins read every channel: they
--     would see it. From then on only forwards, with a new migration;
--   20270102061500_direct_messages is there, or another later migration changed one of the functions. Go back from that
--     one first;
--   it can't get its locks in about 10 seconds: those of the migration, and public.messages against reading too.

do $$
begin
  for try in 1..100 loop
    begin
      lock table public.channels, public.channel_members, public.message_reactions, public.messages in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
  if to_regclass('private.dms') is not null then
    raise exception 'go back from 20270102061500_direct_messages first';
  end if;
  if exists (select 1 from public.channels where kind <> 'channel') then
    raise exception 'there are direct messages: going back would show them to the workspace''s owner and admins';
  end if;
end;
$$;

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.can_read_channel(uuid)', 'edb1561a730734f169abf90ab5c351af'),
    ('private.can_post_channel(uuid)', '52223d2f817bd670b634cae193f9f04e'),
    ('private.person_in_channel(uuid,uuid,boolean)', '343788163924ec9073981dcf4612aa33'),
    ('private.is_channel_manager(uuid)', '7e6bb07daccb290ce9873664d2e91d0f'),
    ('private.channel_to_manage(uuid,uuid)', 'e61f0e4534dd180fd9802e44c5227a5e'),
    ('private.readers_gone(uuid[],uuid[])', '729fc783e900dc701ddd1baddecf6674'),
    ('private.push_decides(uuid,public.approvals)', '3e867b2e384d573894a2903aa2a7de9e'),
    ('public.hub_bot_people(text)', '9f1723bd6a3fbeb2f0e8a6231fce3a19'),
    ('private.my_task_channels(uuid)', '6068529a3d5da31d87bbebbf7790e1ba'),
    ('private.waiting_on_me(uuid)', '8c957aa329b2b68a6dd3d1dc89b84d9f'),
    ('private.task_require_manager(uuid,public.tasks)', 'c1464dd0ab989b479ac69fa967b1d311'),
    ('private.task_confirmer(uuid,uuid)', '4ee330a36193c73d4a7ccdcb12562949'),
    ('private.can_reassign_task(uuid,public.messages)', '1e7831818a2ee0fec14d9e38eea2a100'),
    ('private.not_in_e2e()', 'd8089c00bda75b99edc805cc75553d63'),
    ('private.summary_message(uuid,uuid)', '1bf6750047659cf62b5208f87ef53a5a'),
    ('public.hub_set_channel_brief(uuid,uuid,jsonb,integer)', 'a8da854cd9d554dade94bd257cc55da6'),
    ('public.hub_set_bot_permission(uuid,uuid,text,uuid,text,boolean,text)', 'a8d70eaae09ad6815c2badf9f212ade4'),
    ('public.hub_set_member_channels(uuid,uuid,uuid,uuid[])', '43b6c15c0f062197f22a62d5d633365e'),
    ('public.hub_workspace_invite_create(uuid,uuid,text,uuid[],integer,integer)', '056dec8ac661d41bd72c7f3f5daaa933'),
    ('public.hub_pair_approve(uuid,text,uuid,text,text,uuid[])', '9d818cd16cdc838160e11e904650a40e'),
    ('private.hosted_echo_add(uuid,uuid,uuid[])', '11d871889e93735c38f9e4f232b73a1a'),
    ('private.channel_must_stay(public.channels)', '151be16a6f06236e1c23edeac52bcc94'),
    ('private.plan_tell(uuid,text,uuid[],timestamp with time zone)', '6c125bf6312d472424c3e7aab351ed87'),
    ('public.audit_people(uuid)', '93b9c66e0f3db2b829c46e6679c80a32')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was after 20270102030000_channel_kind: go back from what changed it first', f.signature;
    end if;
  end loop;
end
$guard$;

drop trigger messages_a_dm on public.messages;
drop trigger channel_members_a_dm on public.channel_members;
drop trigger channels_kind on public.channels;
drop policy channels_no_dm on public.channels;
drop policy channels_insert_no_dm on public.channels;
drop policy channel_members_delete_no_dm on public.channel_members;
drop policy message_reactions_delete on public.message_reactions;
create policy message_reactions_delete on public.message_reactions
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id))
         and exists (select 1 from public.channels c where c.id = message_reactions.channel_id and c.archived_at is null));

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
        private.role_at_least(m.role, 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
        )
      )
  );
$function$;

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
$function$;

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
      and (private.has_workspace_role(p_user_id, c.workspace_id, 'admin')
           or (private.has_workspace_role(p_user_id, c.workspace_id, 'member')
               and (cm.permission in ('post', 'task', 'admin')
                    or (cm.permission is not null and not p_post)))));
$function$;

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
  if ch.id is null or not private.person_in_channel(p_user_id, ch.id, false) then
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
       and (m.role in ('owner', 'admin') or (m.user_id is not null and cm.permission is not null)) is not true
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
              else private.has_workspace_role(p_user_id, a.workspace_id, 'admin') end;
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
               where wm.workspace_id = ch.workspace_id and (wm.role in ('owner', 'admin') or cm.permission is not null)) end), '{}'::jsonb)
            from public.channel_members m join public.channels ch on ch.id = m.channel_id
           where m.agent_id = c.agent_id and m.kind = 'agent' and ch.archived_at is null);
end;
$function$;

CREATE OR REPLACE FUNCTION private.my_task_channels(p_workspace_id uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(c.id), '{}')
    from public.channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.user_id = (select auth.uid())
   where c.workspace_id = p_workspace_id and c.archived_at is null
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
     where c.archived_at is null and private.can_read_channel(c.id)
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
     and not private.has_workspace_role(p_user_id, t.workspace_id, 'admin') then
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
  select case when p_user_id is not null and private.person_in_channel(p_user_id, c.id, false) then p_user_id else w.owner_id end
    from public.channels c join public.workspaces w on w.id = c.workspace_id where c.id = p_channel_id;
$function$;

CREATE OR REPLACE FUNCTION private.can_reassign_task(p_user_id uuid, m public.messages)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select private.has_workspace_role(p_user_id, m.workspace_id, 'admin')
      or (m.sender_kind = 'human' and m.sender_user_id = p_user_id
          and private.person_in_channel(p_user_id, m.channel_id, true));
$function$;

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
  return new;
end;
$function$;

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
  if ch.id is null then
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
      select 1 from public.channels c where c.id = p_channel_id and c.workspace_id = a.workspace_id) then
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
  with t as (
    delete from public.channel_members cm
     where cm.workspace_id = p_workspace_id and cm.kind = 'human' and cm.user_id = p_member_id
       and not cm.channel_id = any (picked)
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
                 where not exists (select 1 from public.channels c where c.id = x and c.workspace_id = p_workspace_id)) then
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
    if not exists (select 1 from public.channels c where c.id = ch_id and c.workspace_id = p_workspace_id) then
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
      if exists (select 1 from public.channels x where x.id = ch and x.workspace_id = p_workspace_id) then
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
     where c.workspace_id = ch.workspace_id and c.id <> ch.id and c.archived_at is null) then
    raise exception 'last_channel: the workspace''s last channel that is not archived cannot be archived or deleted' using errcode = '55000';
  end if;
end;
$function$;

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
   where w.owner_id = p_user_id and ch.archived_at is null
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
                    or exists (select 1 from public.messages m where m.sender_user_id = u.id and m.workspace_id = p_workspace_id)
                  then split_part(u.email, '@', 1) end),
           wm.role
      from people p
      join auth.users u on u.id = p.id
      left join public.workspace_members wm on wm.workspace_id = p_workspace_id and wm.user_id = u.id;
end;
$function$;

drop function private.messages_dm(), private.channel_members_dm(), private.channels_kind(),
              private.is_dm(uuid), private.channel_is_archived(uuid);
alter table public.channels drop constraint channels_dm_check, drop column kind;
