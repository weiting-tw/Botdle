-- How many unfinished tasks an account may have at a time, by its plan.
--
-- As every limit (20261224150752) it is off while private.plan_settings.enforce is: then
-- nothing is counted, no lock is taken and nobody is told anything. The number is
-- private.plans.tasks_at_once; null = no limit. A new plan has none until it is given one.
--
--   Whose     the owner of the workspace, over all the workspaces they own: with a limit
--             for each channel or workspace, another one would be a way around it.
--   Counts    every task that is not done, also in an archived channel: else archiving it
--             would make room, and restoring it bring the tasks back on top. A deleted
--             channel takes its tasks along, which makes room.
--   Asks      only what puts a task on the list. What is there can be taken, reported on,
--             handed in, given to another bot, ended and sent back, whatever the number is:
--             after a change of plan, too, and when a done task that is sent back makes
--             one too many.
--   Full      a person who adds a message gets task_limit. Only the owner is told the number
--             and the plan, others that it is full. A task_request goes out, wakes its bots and is answered as ever, but is not on
--             the list: messages.task_listed is false. It is then a task as they were
--             before there was a list: task_assignments has whom it was given to, when it
--             runs out and to whom it was handed on. When there is room a person can add
--             it (hub_task_add), which sends nothing: a bot still at it goes on with it.
--
-- messages.task_listed: null = nothing to say, false = left out, true = left out at first
-- and added since. The page reads it with the message, and is told of the change like of
-- any other of the message.
--
-- Locks: 'botdle.tasks.' and the owner's id, one at a time per owner. Its place in the
-- order at the top of 20261227040000 and in supabase/README.md is after the delivery events
-- and before the task and the bot: private.task_give goes on to those with it. So a message
-- takes it before it wakes anyone, not when its task is made, and before any other lock of its
-- triggers, which run in the order of their names: messages_a_a_task_limit has to be the first.
-- The bot that sends it, the channel's budget and the sender's rate come after it. A message
-- that a later trigger refuses may have waited for it, and gets the answer it always got. Not
-- taken for an account without a limit.
-- When a plan changes or the limits are switched on while task_requests are on their way, they
-- may find a limit only once they hold the locks after this one. They never wait then: when
-- someone else has the lock, the task goes on the list uncounted. So may each of those on their
-- way at that moment; whatever is sent later finds the list full.
-- The message that uses up an account's month ends what waits for all its bots, so it wants
-- events after this lock: private.plan_close_waiting leaves those someone is using.
--
-- Changes no data. Apply it before the functions and the page that use it. As 20261227040000
-- it gives up when it has to wait 0.8 seconds for a lock: then nothing has changed, and it is
-- run again. Apply the whole file in one transaction: set local holds only inside one.
--
-- How to take it back is at the end of this file.

set local lock_timeout = '800ms';

alter table private.plans add column tasks_at_once integer check (tasks_at_once >= 0);
update private.plans set tasks_at_once = 2 where id = 'free';

-- Not in the INSERT grant of signed-in people, which names its columns.
alter table public.messages add column task_listed boolean;

-- Who the tasks of a workspace count for, how many they may have and by which plan. All
-- null when there is no limit.
create function private.task_limit(p_workspace_id uuid, out owner_id uuid, out at_once integer, out plan text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p private.plans;
begin
  if not private.plan_enforced() then
    return;
  end if;
  select w.owner_id into owner_id from public.workspaces w where w.id = p_workspace_id;
  p := private.account_plan(owner_id);
  if p.tasks_at_once is null then
    owner_id := null;
  else
    at_once := p.tasks_at_once;
    plan := p.name;
  end if;
end;
$$;

-- What a person has on the list, counted up to p_most (null = all).
create function private.tasks_used(p_user_id uuid, p_most integer default null)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from (
    select 1 from public.workspaces w join public.tasks t on t.workspace_id = w.id
     where w.owner_id = p_user_id and t.state <> 'done' limit p_most) x;
$$;

create function private.tasks_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select hashtextextended('botdle.tasks.' || p_user_id, 0);
$$;

-- Whether there is no room for one more. Until the end of the transaction nobody else gets
-- an answer for this owner, or two at once would both get the last place.
create function private.tasks_full(p_user_id uuid, p_at_once integer)
returns boolean
language plpgsql
volatile -- counts what was committed during the wait
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(private.tasks_key(p_user_id));
  return private.tasks_used(p_user_id, p_at_once) >= p_at_once;
end;
$$;

-- A new task_request: is there room for its task? It is sent either way.
create function private.messages_task_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  l record;
begin
  l := private.task_limit(new.workspace_id);
  if l.owner_id is not null
     -- Not what gives a task that is on the list (private.task_give). A browser's own id says
     -- nothing: private.messages_e2e, which comes later, replaces it.
     and ((select auth.role()) is not distinct from 'authenticated'
          or not exists (select 1 from public.tasks t where t.message_id = new.id))
     and private.tasks_full(l.owner_id, l.at_once) then
    new.task_listed := false;
  end if;
  return new;
end;
$$;
create trigger messages_a_a_task_limit
  before insert on public.messages
  for each row when (new.type = 'task_request')
  execute function private.messages_task_limit();

-- Every new task comes by here. From the trigger of its message: what that decided, and whether
-- there still is room, because one statement can write several messages, and all of them are
-- there before the first has its task. From a person who adds a message: there is room, or an error,
-- with the numbers for the owner. Who adds a message that gave bots work is not in the row: no numbers.
create function private.tasks_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  l record;
begin
  if pg_trigger_depth() > 1 then
    if (select m.task_listed from public.messages m where m.id = new.source_message_id) is false then
      return null; -- private.task_of_request goes on without a task
    end if;
    l := private.task_limit(new.workspace_id);
    -- The message has the lock since messages_task_limit. If not, there was no limit then, and bots
    -- and the sender's rate are locked by now: not the time to wait for it.
    if l.owner_id is null or not pg_try_advisory_xact_lock(private.tasks_key(l.owner_id)) then
      return new;
    end if;
    if private.tasks_full(l.owner_id, l.at_once) then
      update public.messages m set task_listed = false where m.id = new.source_message_id;
      return null;
    end if;
    return new;
  end if;
  l := private.task_limit(new.workspace_id);
  if l.owner_id is not null and private.tasks_full(l.owner_id, l.at_once) then
    -- A statement of its own, to see what was committed during the wait: when someone added
    -- this very message, hub_task_add answers with their task.
    if not exists (select 1 from public.tasks t where t.source_message_id = new.source_message_id) then
      if new.added_by_user_id = l.owner_id and new.message_id is null then
        raise exception 'task_limit: at most % unfinished tasks at a time, on the plan %', l.at_once, l.plan using errcode = '55000';
      end if;
      raise exception 'task_limit: the task list is full' using errcode = '55000';
    end if;
  end if;
  update public.messages m set task_listed = true where m.id = new.source_message_id and m.task_listed is false;
  return new;
end;
$$;
create trigger tasks_b_limit
  before insert on public.tasks
  for each row execute function private.tasks_limit();

-- For the page: {used, limit, plan} for the workspace's owner, {full} for others in it. Null
-- without a limit, and for who is not in the workspace.
create function public.task_quota(p_workspace_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  l record;
begin
  if (select auth.jwt() ->> 'client_id') is not null or not private.is_workspace_member(p_workspace_id) then
    return null;
  end if;
  l := private.task_limit(p_workspace_id);
  if l.owner_id is null then
    return null;
  end if;
  if l.owner_id is distinct from (select auth.uid()) then
    return jsonb_build_object('full', private.tasks_used(l.owner_id, l.at_once) >= l.at_once);
  end if;
  return jsonb_build_object('used', private.tasks_used(l.owner_id), 'limit', l.at_once, 'plan', l.plan);
end;
$$;

revoke all on function private.task_limit(uuid), private.tasks_used(uuid, integer), private.tasks_key(uuid), private.tasks_full(uuid, integer),
  private.messages_task_limit(), private.tasks_limit(), public.task_quota(uuid)
from public, anon, authenticated, service_role;
grant execute on function private.tasks_used(uuid, integer) to service_role;
grant execute on function public.task_quota(uuid) to authenticated;

-- From supabase/db-functions/public.hub_bot_read.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_read(text,uuid,integer)'::regprocedure) is distinct from '013b51d8c605b43196981835e6aac8c9' then
    raise exception 'public.hub_bot_read is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if not exists (select 1 from public.channel_members m
                 where m.channel_id = p_channel_id and m.agent_id = c.agent_id and m.kind = 'agent') then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  elsif exists (select 1 from public.channels ch where ch.id = p_channel_id and ch.e2e) then
    raise exception 'e2e_not_here: this channel is end-to-end encrypted, the server cannot read it' using errcode = '55000';
  end if;
  perform private.channel_not_archived(p_channel_id);
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'created_at', r.created_at, 'hop', r.hop,
             'from', coalesce('@' || a.handle, case when r.sender_kind = 'human' then 'owner' else r.sender_kind::text end),
             'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id, a.handle, a.display_name),
             'text', private.message_text(r.m), 'reactions', private.reactions_on(r.id))
             || case when r.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb order by r.created_at), '[]'::jsonb)
          from (select msg as m, msg.* from public.messages msg where channel_id = p_channel_id and sender_kind <> 'system'
                order by created_at desc limit lim) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;

-- From supabase/db-functions/public.hub_plan_status.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from '15992b728fa4b9a94bba176662c9be84' then
    raise exception 'public.hub_plan_status is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_plan_status(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  plan private.plans;
  term record;
  fit record;
  s private.plan_settings;
  choice private.plan_choices;
  made boolean;
  auto_from timestamptz;
  gone uuid[];
begin
  if not private.plan_enforced() then
    return jsonb_build_object('enforced', false);
  end if;
  plan := private.account_plan(p_user_id);
  select * into s from private.plan_settings;
  select * into term from private.account_term(p_user_id);
  select * into fit from private.plan_to_fit(p_user_id);
  -- A choice made for a smaller plan than the one to fit in says nothing here.
  select * into choice from private.plan_choices c where c.user_id = p_user_id and c.units >= fit.units;
  -- Nor does one from before the plan that ends or ended.
  made := choice.user_id is not null and not choice.auto
    and choice.chosen_at >= coalesce(case when term.expires_at is not null then term.since else term.ended_since end, '-infinity');
  -- When it is chosen for the person, unless they do it.
  if not made then
    auto_from := coalesce(term.expires_at + make_interval(days => s.downgrade_grace_days), private.grace_until(p_user_id));
  end if;
  gone := case when auto_from is not null then private.auto_left_out(p_user_id) else coalesce(choice.left_out, '{}') end;
  return jsonb_build_object('enforced', true, 'plan', plan.id,
    'source', term.source, 'expires_at', term.expires_at, 'leaving', term.leaving,
    -- So many bots that look in now and then take the place of one that is always connected.
    'light_per_bot', floor(s.realtime_units / s.polling_units),
    'choice', jsonb_build_object('plan', fit.plan_id, 'units', fit.units, 'from', fit.starts, 'made', made, 'auto_from', auto_from,
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'handle', b.handle, 'display_name', b.display_name,
                 'units', b.units, 'kept', not b.agent_id = any (gone)) order by b.handle, b.agent_id), '[]'::jsonb)
               from private.bots_with_units(p_user_id) b)),
    'plans', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'currency', p.currency,
        'price_month', p.price_month, 'price_year', p.price_year,
        'intro_price_month', case when e.ends <= now() then null else p.intro_price_month end,
        'intro_until', case when e.ends <= now() or p.intro_price_month is null then null else e.ends end,
        'bots', floor(p.connection_units / s.realtime_units), 'connection_units', p.connection_units, 'bot_messages_per_month', p.bot_messages_per_month, 'tasks', p.tasks_at_once, 'own_icon', p.own_icon, 'e2e_channels', p.e2e_channels) order by p.price_month, p.id)
      from private.plans p cross join lateral (select private.intro_ends(p, p_user_id) as ends) e),
    'bot_messages', jsonb_build_object('used', private.bot_messages_used(p_user_id), 'limit', plan.bot_messages_per_month,
      'resets_at', (private.usage_month(now()) + interval '1 month') at time zone 'UTC'),
    -- On the list and not done, in all the workspaces they own (20261227075000). No limit: null.
    'tasks', jsonb_build_object('used', private.tasks_used(p_user_id), 'limit', plan.tasks_at_once),
    'connection_units', jsonb_build_object('limit', private.unit_limit(p_user_id),
      'used', (select coalesce(sum(l.units), 0) from private.live_seats(p_user_id) l),
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', l.agent_id, 'realtime', l.realtime, 'units', l.units)
                                         order by l.admitted_at), '[]'::jsonb) from private.live_seats(p_user_id) l)));
end;
$function$;

-- From supabase/db-functions/public.hub_poll.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_poll(text,bigint,integer,boolean)'::regprocedure) is distinct from 'ea129a18a1f7eaa75b1c79d625f3e40a' then
    raise exception 'public.hub_poll is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  cur bigint := greatest(coalesce(p_cursor, 0), 0);
  ses uuid := private.poll_session();
  -- Only one program can have this cursor (20261224160000_redeliver_unreceived).
  sole boolean := exists (select 1 from public.delivery_events p
                          where p.connector_id = c.id and p.event_seq = cur and not p.handed_twice
                            and p.handed_at > coalesce(c.registered_at, '-infinity'));
  events jsonb;
  next_cursor bigint;
begin
  perform public.hub_sweep();

  if coalesce(p_touch, true) then
    update public.connectors
       set observed_poll_interval_seconds = case when last_poll_at is null then observed_poll_interval_seconds
             else greatest(0, least(extract(epoch from now() - last_poll_at)::integer, 86400)) end,
           last_poll_at = now(), last_heartbeat_at = now(),
           status = 'connected', disconnected_at = null
     where id = c.id;
  end if;

  with picked as (
    select d.id, coalesce(d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end, false) as unreceived, d.handed_at as before from public.delivery_events d
    where d.connector_id = c.id
      and d.state = 'dispatched'
      and d.attempt < 6
      and ((d.leased_until is null or d.leased_until < now())
           and (d.next_attempt_at is null or d.next_attempt_at <= now())
           or d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end
              and d.attempt between 1 and 3
              and d.handed_at <= now() - interval '3 seconds')
      and (d.event_seq > cur or d.attempt > 0)
      and private.e2e_may_hand(d.channel_id, p_token)
    order by d.event_seq
    limit lim
    for update skip locked
  ), leased as (
    update public.delivery_events d
       set attempt = d.attempt + 1,
           handed_at = now(), handed_cursor = cur, handed_session = ses,
           handed_twice = d.handed_twice or d.attempt > 0 and not picked.unreceived,
           leased_until = now() + make_interval(secs => c.lease_seconds),
           next_attempt_at = now() + make_interval(secs => c.lease_seconds)
             + (array[interval '1 second', interval '5 seconds', interval '30 seconds',
                      interval '2 minutes', interval '10 minutes', interval '10 minutes'])[least(d.attempt + 1, 6)]
      from picked
     where d.id = picked.id
    returning d.*, picked.unreceived, picked.before
  ), logged as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select l.workspace_id, l.channel_id, l.message_id, l.id, l.connector_id,
           'dispatched', 'dispatcher', l.attempt, 'lease_expired',
           jsonb_build_object('redelivery', true, 'unreceived', l.unreceived, 'handed_before', l.before)
    from leased l where l.attempt > 1
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', l.id,
           'seq', l.event_seq,
           'attempt', l.attempt,
           'leased_until', l.leased_until,
           'channel', jsonb_build_object('id', ch.id, 'name', ch.name, 'topic', ch.topic,
             'hop_limit', ch.hop_limit, 'e2e', ch.e2e,
             'bots', private.channel_roster(ch.id, l.agent_id)),
           'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name,
             'permissions', private.bot_permissions(ya.id, ch.id)),
           'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', r.id, 'hop', r.hop, 'created_at', r.created_at,
                         'body', left(private.message_text(r.m), 600), 'truncated', char_length(private.message_text(r.m)) > 600,
                         'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id,
                                                      ra.handle, ra.display_name)) || private.e2e_message(r.m)
                       order by r.created_at), '[]'::jsonb)
                      from (select rm as m, rm.* from public.messages rm
                            where rm.channel_id = m.channel_id and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) r
                      left join public.agents ra on ra.id = r.sender_agent_id),
           'session_id', sm.session_id, 'reactions', private.reactions_to(l.agent_id, l.channel_id),
           -- Beside the message, never in its text: see private.channel_context.
           'channel_context', case when private.bot_in_channel(l.agent_id, ch.id) then private.channel_context(ch.id) end,
           -- Set by the hub: who started the chain of wakes that led here.
           'origin', private.hub_origin(m.id),
           'message', jsonb_build_object(
             'id', m.id, 'type', m.type, 'body', private.task_event_body(m, l.agent_id), 'hop', m.hop,
             'thread_root_id', m.thread_root_id, 'reply_to_id', m.reply_to_id,
             'reply_to', private.replied_to(m),
             'task', private.task_spec(m),
             'approval', private.approval_result(m.id),
             'created_at', m.created_at,
             'sender', private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id,
                                          sa.handle, sa.display_name)) || private.e2e_message(m)
             || case when m.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb)
         order by l.event_seq), '[]'::jsonb),
         max(l.event_seq)
    into events, next_cursor
  from leased l
  join public.messages m on m.id = l.message_id
  join public.channels ch on ch.id = l.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  join public.agents ya on ya.id = l.agent_id
  left join public.session_mappings sm
    on sm.channel_id = l.channel_id and sm.agent_id = l.agent_id and sm.thread_root_id is null;

  return jsonb_build_object(
    'events', events,
    'next_cursor', greatest(cur, coalesce(next_cursor, 0)),
    'lease_seconds', c.lease_seconds);
end;
$function$;

-- From supabase/db-functions/public.hub_send_message.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_send_message(text,uuid,text,text,bigint,text,jsonb,jsonb)'::regprocedure) is distinct from '51f985b07c931dd562df9b72306d6c9f' then
    raise exception 'public.hub_send_message is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_send_message(p_token text, p_channel_id uuid, p_body text, p_idempotency_key text, p_reply_to_event_id bigint, p_type text, p_attachments jsonb DEFAULT '[]'::jsonb, p_e2e jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  parent public.messages;
  msg public.messages;
  ch_id uuid := p_channel_id;
  mtype public.message_type;
  new_hop smallint := 1;
  dup boolean := false;
  att jsonb := coalesce(p_attachments, '[]'::jsonb);
  people jsonb := '{}';
begin
  if jsonb_typeof(att) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if p_e2e is not null and (coalesce(p_body, '') <> '' or jsonb_array_length(att) > 0) then
    raise exception 'e2e takes no body and no attachments' using errcode = '22023';
  end if;
  if p_e2e is null and coalesce(trim(p_body), '') = '' and jsonb_array_length(att) = 0 then
    raise exception 'body required' using errcode = '22023';
  end if;
  begin
    mtype := coalesce(nullif(p_type, ''), 'text')::public.message_type;
  exception when invalid_text_representation then
    raise exception 'bad message type' using errcode = '22023';
  end;
  if mtype = 'approval_request' then
    raise exception 'approval requests are not in the MVP' using errcode = '22023';
  end if;

  if p_reply_to_event_id is not null then
    select * into d from public.delivery_events
    where id = p_reply_to_event_id and connector_id = c.id for update;
    if d.id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
    select * into parent from public.messages where id = d.message_id;
    ch_id := d.channel_id;
    new_hop := least(parent.hop + 1, 100);
  end if;

  if ch_id is null then
    raise exception 'channel_id or reply_to_event_id required' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = ch_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;

  -- The computer that signed it is the one that sends it: the trigger only knows the connector.
  if p_e2e is not null and not private.e2e_may_send(ch_id, p_token, p_e2e) then
    raise exception 'e2e_sender: this computer is not in the channel''s roster, or another one signed it' using errcode = '42501';
  end if;

  if p_idempotency_key is not null then
    select * into msg from public.messages
    where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
      and sender_kind = 'agent';
    dup := msg.id is not null;
  end if;

  if not dup then
    begin
      -- The messages_check_attachments trigger checks and rewrites `attachments`.
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, attachments, e2e)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, coalesce(p_body, ''), new_hop, left(p_idempotency_key, 200), att, p_e2e)
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      if msg.id is null then
        raise; -- the id of an end-to-end encrypted message, taken by another one
      end if;
      dup := true;
    when object_not_in_prerequisite_state or program_limit_exceeded then
      if d.id is null or mtype = 'task_request'
         or split_part(sqlerrm, ':', 1) not in ('channel_archived', 'channel_paused', 'budget_exceeded') then
        raise;
      end if;
      return private.reply_refused(d, split_part(sqlerrm, ':', 1)::public.reason_code, sqlerrm);
    end;
  end if;

  -- Also after a time-out: work can take longer than the channel's limit, and
  -- the reply is there.
  if d.id is not null and d.state not in ('replied', 'failed') then
    if d.state = 'dispatched' then
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
    end if;
    update public.delivery_events
       set state = 'replied', reply_message_id = msg.id, leased_until = null, next_attempt_at = null,
           last_error_code = null, last_error = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'replied', 'connector', d.attempt, null, jsonb_build_object('reply_message_id', msg.id));
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  -- Whom the message called, when it was to call someone. For a repeated call: whom the first one did.
  if p_body ~ private.person_token(true) then
    people := jsonb_build_object(
      'people', (select coalesce(jsonb_agg(jsonb_build_object(
                   'user_id', x.id, 'display_name', private.hub_sender(msg.workspace_id, 'human', x.id, null, null)->>'display_name',
                   'notified', not x.quiet) order by x.n), '[]')
                   from (select (e->>'id')::uuid as id, bool_or(e ? 'quiet') as quiet, min(n) as n
                           from jsonb_array_elements(msg.mentioned_people) with ordinality y (e, n) group by 1) x),
      'people_not_called', (select coalesce(jsonb_agg(x.token order by x.n), '[]')
                   from (select m[1] as token, min(n) as n
                           from regexp_matches(p_body, private.person_token(true), 'g') with ordinality y (m, n) group by 1) x
                  where not msg.mentioned_people @> jsonb_build_array(jsonb_build_object('id',
                          case when lower(x.token) = 'owner' then private.bot_owner(c.agent_id) else x.token::uuid end))));
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments) || people
    -- A task_request that found the task list full (20261227075000).
    || case when msg.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb;
end;
$function$;

-- To take it back, after the api and mcp functions and the page are back as they were
-- (tasks stay as they are, and what was left out is only no longer marked), in one
-- transaction. If it stops because of a lock that a job of the hub has, nothing has
-- changed: run it again.
--   drop trigger messages_a_a_task_limit on public.messages;
--   drop trigger tasks_b_limit on public.tasks;
--   put back public.hub_plan_status, hub_send_message, hub_poll and hub_bot_read: their
--     files in supabase/db-functions as they were before this migration
--   drop function public.task_quota(uuid), private.messages_task_limit(), private.tasks_limit(),
--     private.tasks_full(uuid, integer), private.tasks_key(uuid), private.tasks_used(uuid, integer),
--     private.task_limit(uuid);
--   alter table public.messages drop column task_listed;
--   alter table private.plans drop column tasks_at_once;
