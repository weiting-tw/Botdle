-- Threads, the database's part, for ordinary channels. Nothing shows them yet: no page writes
-- messages.thread_root_id, and 🔒 channels go on refusing it (messages_e2e_check stays as it is).
--
--   What a thread is   the messages that name the same message as their thread_root_id. That one is in the
--                      same channel and not in a thread itself, and a message never changes threads:
--                      messages_a_thread_root, also for a row that is inserted directly.
--   Bots               told of a message in a thread they get the message it hangs from and up to 7 of the same
--                      thread since their own last one there; told of one in the channel, the channel's without its
--                      threads. hub_bot_read the same, by its new p_thread_root_id. In a channel that wakes every
--                      bot, a message in a thread wakes only who is @mentioned.
--   People             channel_threads: how many answers, the last, who, how many are new, for many threads
--                      at once. thread_seen: how far a person has read, on all their devices.
--   Other workspaces   my_workspaces stays as it is: something new in a thread is something new, as in the channel.
--
-- Until something writes thread_root_id nothing is any different. The trigger runs only for a row that has one,
-- each function that is replaced does the same as before for rows that have none, and hub_bot_read called
-- with its three old arguments is the call of before. So the page, the edge functions and the
-- connector need no update, and it can be applied before or after any of them.
--
-- Changes no data. It stops, and nothing has changed, when
--   one of the three functions it replaces is not as in the migrations before this one: public.hub_poll and
--     public.hub_bot_read (20261227075000_task_limit), private.messages_dispatch (20261227043000_connector_lock_order);
--   there are messages with a thread_root_id already that the new rule refuses. Which, says section 4;
--   it has to wait 0.8 seconds for a lock. Then run it again.
--
-- Locks: public.messages and public.workspace_members, against writing but not reading, from section 4 to the end.
-- What is done meanwhile reads only messages that are in a thread, by messages_thread_root_idx, and makes one empty
-- table: milliseconds, however many messages there are. No index on messages, no constraint, no rewrite.
-- Apply the whole file in one transaction: set local holds only inside one.
--
-- To go back, in this order and in one transaction (supabase/tests/threads_migration.py does it):
-- 1. The page and the edge functions, once they use any of this.
-- 2. set local lock_timeout = '800ms';
--    drop trigger messages_a_thread_root on public.messages; drop trigger messages_a_thread_root_stays on public.messages;
--    drop function private.message_thread_root(), public.channel_threads(uuid, uuid[]), public.thread_seen(uuid);
--    drop table private.thread_reads;
--    drop function public.hub_bot_read(text, uuid, integer, uuid);
-- 3. Create the three functions again as in the migrations named above, and
--    revoke all on function public.hub_bot_read(text, uuid, integer) from public, anon, authenticated;
--    grant execute on function public.hub_bot_read(text, uuid, integer) to service_role;
-- How far people had read is lost. Messages written in threads stay, and are among the channel's again for bots.
-- Going back locks messages and workspace_members against reading too, for a moment; hence the limit in 2. When
-- it gives up nothing has changed, and it is run again.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('public.hub_poll(text,bigint,integer,boolean)', '1f0c7bc67bb966c0bb9ec595fe2a50b2'),
    ('public.hub_bot_read(text,uuid,integer)', '5c4fd6ddf5d5529bac58325c99267e9c'),
    ('private.messages_dispatch()', '197091772a16712cf4358ab2ed485da5')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. What wakes bots
-- ---------------------------------------------------------------------------

-- From supabase/db-functions/private.messages_dispatch.sql
CREATE OR REPLACE FUNCTION private.messages_dispatch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  targets uuid[];
  target uuid;
  over_budget boolean;
  blocked text;
  connector_ids uuid[];
  conn_id uuid;
  seq bigint;
  ev_id bigint;
  sender_too boolean := new.sender_connector_id is not null and new.reply_to_id is not null;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents'
     -- In a thread only who is @mentioned.
     and new.thread_root_id is null
     -- What gives a task to one bot (private.task_give) wakes no other.
     and not exists (select 1 from public.tasks t where t.message_id = new.id) then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      join public.agents a on a.id = cm.agent_id
      -- A human-only bot has to be @mentioned.
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and not a.human_only);
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t order by t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  -- Counted once, or a message could wake one bot and find the budget used up for the next.
  over_budget := private.channel_budget_used_up(ch);
  foreach target in array targets loop
    -- Connectors are locked in the order of their bots. After an answer hub_send_message
    -- changes the sender's too, so that one is locked here, in its place.
    if sender_too and target > new.sender_agent_id then
      perform 1 from public.connectors c where c.id = new.sender_connector_id for no key update;
      sender_too := false;
    end if;
    select w.blocked, w.connector_ids into blocked, connector_ids
    from private.wake_block(new, ch, over_budget, target, null) as w;
    if blocked is not null then
      -- The message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null, 'failed',
        case when blocked = 'agent_not_running' then 'dispatcher' else 'hub' end::public.lifecycle_component,
        null, blocked::public.reason_code,
        jsonb_build_object('agent_id', target, 'not_woken', true) || case blocked
          when 'not_in_channel' then '{}'
          when 'human_only' then jsonb_build_object('hop', new.hop)
          when 'bot_audience' then jsonb_build_object('owner_id', private.bot_owner(target))
          when 'plan_paused' then jsonb_build_object('plan', private.plan_block(target))
          when 'agent_not_running' then jsonb_build_object('why',
            case when new.e2e is null then 'no paired connector' else 'no computer with the key' end)
          when 'bot_permission' then jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit,
            'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots'))
          else jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit) end);
      continue;
    end if;

    foreach conn_id in array connector_ids loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn_id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn_id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn_id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
    end loop;
  end loop;

  return new;
end;
$function$;
-- ---------------------------------------------------------------------------
-- 2. What bots are told
-- ---------------------------------------------------------------------------

-- From supabase/db-functions/public.hub_poll.sql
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
                      -- In the channel: what was said there since the bot's last message there, not in threads.
                      from (select x.* from (select rm as m, rm.* from public.messages rm
                            where m.thread_root_id is null and rm.thread_root_id is null
                              and rm.channel_id = m.channel_id and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id and om.thread_root_id is null
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) x
                            -- In a thread: the message it hangs from, always, and the same from that thread only.
                            union all
                            select rt as m, rt.* from public.messages rt
                            where rt.channel_id = m.channel_id and rt.id = m.thread_root_id
                            union all
                            select x.* from (select rm as m, rm.* from public.messages rm
                            where rm.channel_id = m.channel_id and rm.thread_root_id = m.thread_root_id
                              and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id and om.thread_root_id = m.thread_root_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 7) x) r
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
-- From supabase/db-functions/public.hub_bot_read.sql. One more argument makes it another function: the old one goes
-- in the same moment, or a call with three would fit both.
drop function public.hub_bot_read(text, uuid, integer);
CREATE OR REPLACE FUNCTION public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer, p_thread_root_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  -- A thread: the message it hangs from and the latest 7, when no number is given.
  lim integer := least(greatest(coalesce(p_limit, case when p_thread_root_id is null then 20 else 8 end), 1), 50);
begin
  if not exists (select 1 from public.channel_members m
                 where m.channel_id = p_channel_id and m.agent_id = c.agent_id and m.kind = 'agent') then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  elsif exists (select 1 from public.channels ch where ch.id = p_channel_id and ch.e2e) then
    raise exception 'e2e_not_here: this channel is end-to-end encrypted, the server cannot read it' using errcode = '55000';
  end if;
  perform private.channel_not_archived(p_channel_id);
  if p_thread_root_id is not null and not exists (
    select 1 from public.messages t where t.channel_id = p_channel_id and t.id = p_thread_root_id and t.thread_root_id is null) then
    raise exception 'no such thread in that channel' using errcode = 'P0002';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'created_at', r.created_at, 'hop', r.hop,
             'from', coalesce('@' || a.handle, case when r.sender_kind = 'human' then 'owner' else r.sender_kind::text end),
             'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id, a.handle, a.display_name),
             'text', private.message_text(r.m), 'reactions', private.reactions_on(r.id))
             || case when r.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb order by r.created_at), '[]'::jsonb)
          from (select x.* from (select msg as m, msg.* from public.messages msg
                where p_thread_root_id is null and msg.channel_id = p_channel_id and msg.thread_root_id is null and msg.sender_kind <> 'system'
                order by msg.created_at desc limit lim) x
                union all
                select msg as m, msg.* from public.messages msg where msg.channel_id = p_channel_id and msg.id = p_thread_root_id
                union all
                select x.* from (select msg as m, msg.* from public.messages msg
                where msg.channel_id = p_channel_id and msg.thread_root_id = p_thread_root_id and msg.sender_kind <> 'system'
                order by msg.created_at desc limit lim - 1) x) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;
revoke all on function public.hub_bot_read(text, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.hub_bot_read(text, uuid, integer, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The rule
-- ---------------------------------------------------------------------------
-- With the rights of who writes: somebody who can't read a channel is not told by the refusal which
-- messages are in it. The foreign key holds the message a thread hangs from while an answer is written, and it can't
-- move into a thread later, so two at once need no lock here.
create function private.message_thread_root()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'thread_root: a message stays in its thread' using errcode = '23514';
  elsif not exists (select 1 from public.messages r
                     where r.channel_id = new.channel_id and r.id = new.thread_root_id and r.thread_root_id is null) then
    raise exception 'thread_root: not a message of this channel, or one that is in a thread itself' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.message_thread_root() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. From here on nobody writes a message until this is done: creating a trigger locks the table
-- ---------------------------------------------------------------------------
create trigger messages_a_thread_root
  before insert on public.messages
  for each row when (new.thread_root_id is not null) execute function private.message_thread_root();
create trigger messages_a_thread_root_stays
  before update of thread_root_id on public.messages
  for each row when (new.thread_root_id is distinct from old.thread_root_id) execute function private.message_thread_root();

-- What was there before. After the triggers, which lock the table: nothing can come in between.
do $check$
declare
  bad bigint;
  one uuid;
begin
  select count(*), (array_agg(m.id order by m.created_at))[1] into bad, one
    from public.messages m join public.messages r on r.channel_id = m.channel_id and r.id = m.thread_root_id
   where m.thread_root_id is not null and r.thread_root_id is not null;
  if bad > 0 then
    raise exception '% messages are in a thread that hangs from a message in a thread, the first is %', bad, one
      using hint = 'Nothing was changed. Decide what they should be, then apply this again: select m.id, m.thread_root_id, r.thread_root_id from public.messages m join public.messages r on r.id = m.thread_root_id where r.thread_root_id is not null;';
  end if;
end
$check$;

-- How far a person has read a thread: when the last message they saw was written. No row: never opened.
-- Goes with the message the thread hangs from (so with its channel) and when the person leaves the workspace.
create table private.thread_reads (
  root_id uuid not null references public.messages (id) on delete cascade,
  workspace_id uuid not null,
  user_id uuid not null,
  seen_at timestamptz not null,
  primary key (root_id, user_id),
  foreign key (workspace_id, user_id) references public.workspace_members (workspace_id, user_id) on delete cascade
);
create index thread_reads_member_idx on private.thread_reads (workspace_id, user_id);
alter table private.thread_reads enable row level security;
revoke all on private.thread_reads from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Called by the web page itself
-- ---------------------------------------------------------------------------
-- The person is the one of the token, never an argument; not an OAuth client's token, and not
-- a device that is signed out (private.signed_in_now).

-- One row for each of these messages that has answers. Nothing for a channel the person can't read,
-- as when they ask for its messages. unread: from others, since the person last saw the thread, or joined the
-- workspace when they never did. people: who answered, the latest first, at most 5.
create function public.channel_threads(p_channel_id uuid, p_root_ids uuid[])
returns table (root_id uuid, replies integer, last_at timestamptz, people jsonb, seen_at timestamptz, unread integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  if cardinality(p_root_ids) > 500 then
    raise exception 'at most 500 messages at once' using errcode = '22023';
  elsif not private.can_read_channel(p_channel_id) then
    return;
  end if;
  return query
  with who as (
    select m.thread_root_id as root, m.sender_user_id as u, m.sender_agent_id as a, count(*) as n, max(m.created_at) as last,
           count(*) filter (where m.sender_user_id is distinct from me and m.created_at > coalesce(s.seen_at, w.created_at)) as news,
           s.seen_at as seen
      from public.channels c
      join public.workspace_members w on w.workspace_id = c.workspace_id and w.user_id = me
      join public.messages m on m.channel_id = c.id and m.thread_root_id = any (p_root_ids) and m.sender_kind <> 'system'
      left join private.thread_reads s on s.root_id = m.thread_root_id and s.user_id = me
     where c.id = p_channel_id
     group by 1, 2, 3, s.seen_at
  ), ranked as (
    select who.*, row_number() over (partition by root order by u is null and a is null, last desc, u, a) as place from who
  )
  select root, sum(n)::integer, max(last),
         -- Neither: someone whose account is gone.
         coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('user_id', u, 'agent_id', a)) order by place)
                    filter (where place <= 5 and (u is not null or a is not null)), '[]'::jsonb),
         seen, sum(news)::integer
    from ranked group by root, seen;
end;
$$;

-- The person has this message in a thread before them, and so everything before it. Never goes back:
-- the phone may say it later than the computer.
create function public.thread_seen(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
  m public.messages;
begin
  perform private.signed_in_now();
  me := auth.uid();
  select * into m from public.messages x where x.id = p_message_id and x.thread_root_id is not null;
  -- Being removed from the workspace at this moment waits, or is seen here.
  perform 1 from public.workspace_members w where w.workspace_id = m.workspace_id and w.user_id = me for key share;
  if not found or not private.can_read_channel(m.channel_id) then
    raise exception 'no such message in a thread' using errcode = '42501';
  end if;
  insert into private.thread_reads as r (root_id, workspace_id, user_id, seen_at) values (m.thread_root_id, m.workspace_id, me, m.created_at)
  on conflict (root_id, user_id) do update set seen_at = excluded.seen_at where r.seen_at < excluded.seen_at;
end;
$$;

revoke all on function public.channel_threads(uuid, uuid[]), public.thread_seen(uuid) from public, anon, authenticated, service_role;
grant execute on function public.channel_threads(uuid, uuid[]), public.thread_seen(uuid) to authenticated;
