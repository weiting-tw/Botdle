-- Task deadlines and reassignment.
--
-- A task is a message of type task_request. public.task_assignments has one row
-- per (task, bot it is given to):
--   open        waiting for the bot's result
--   done        the bot answered the task; result_message_id is that answer
--   timeout     due_at passed first (hub_task_sweep, every minute). A result
--               that still comes makes it done, as long as nobody reassigned it
--   reassigned  given to another bot (reassigned_to). Final: a result this bot
--               still sends is kept as a message and in result_message_id, but
--               is not the task's result and changes nothing for the new bot
--
-- A result is the bot's first text or task_result reply to the task. Connectors
-- and MCP bots send every reply as text, so task_result alone would let every
-- task time out. A reply of type status is progress, not a result.
--
-- The deadline is separate from channels.processing_timeout_seconds, which ends
-- one delivery to one connector. Tasks sent before this migration get no row.

alter type public.reason_code add value if not exists 'task_overdue';
alter type public.reason_code add value if not exists 'reassigned';

-- ---------------------------------------------------------------------------
-- 1. Deadlines
-- ---------------------------------------------------------------------------
alter table public.channels
  add column task_deadline_seconds integer not null default 86400
  check (task_deadline_seconds between 60 and 2592000);
grant update (task_deadline_seconds) on public.channels to authenticated;

alter table public.messages
  add column task_due_at timestamptz check (task_due_at is null or type = 'task_request');
grant insert (task_due_at) on public.messages to authenticated;

-- The requested deadline if it makes sense, else the channel's default from now.
create function private.task_due_at(p_channel_id uuid, p_requested timestamptz)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_requested is null then
    return (select now() + make_interval(secs => c.task_deadline_seconds)
            from public.channels c where c.id = p_channel_id);
  end if;
  if p_requested <= now() or p_requested > now() + interval '365 days' then
    raise exception 'the deadline must be in the future, at most 365 days away' using errcode = '22023';
  end if;
  return p_requested;
end;
$$;

create function private.messages_task_deadline()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.task_due_at := private.task_due_at(new.channel_id, new.task_due_at);
  return new;
end;
$$;
create trigger messages_task_deadline
  before insert on public.messages
  for each row when (new.type = 'task_request')
  execute function private.messages_task_deadline();

-- ---------------------------------------------------------------------------
-- 2. Assignments
-- ---------------------------------------------------------------------------
create table public.task_assignments (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  channel_id uuid not null,
  message_id uuid not null,
  agent_id uuid not null,
  state text not null default 'open' check (state in ('open', 'done', 'timeout', 'reassigned')),
  due_at timestamptz not null,
  result_message_id uuid references public.messages (id) on delete set null,
  reassigned_to bigint references public.task_assignments (id) on delete set null,
  reassigned_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- When it became done or reassigned.
  closed_at timestamptz,
  unique (message_id, agent_id),
  foreign key (channel_id, message_id) references public.messages (channel_id, id) on delete cascade,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade
);
create index task_assignments_due_idx on public.task_assignments (due_at) where state = 'open';
create index task_assignments_channel_idx on public.task_assignments (channel_id, message_id);
create index task_assignments_agent_idx on public.task_assignments (workspace_id, agent_id);
create index task_assignments_result_idx on public.task_assignments (result_message_id);
create index task_assignments_reassigned_to_idx on public.task_assignments (reassigned_to);
create index task_assignments_reassigned_by_idx on public.task_assignments (reassigned_by);

alter table public.task_assignments enable row level security;
revoke all on public.task_assignments from public, anon, authenticated;
grant select on public.task_assignments to authenticated;
grant select, insert, update, delete on public.task_assignments to service_role;
create policy task_assignments_select on public.task_assignments
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));
create policy no_oauth_clients on public.task_assignments
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- Runs after messages_dispatch (triggers fire in name order). Bots that were
-- @mentioned but could not be woken count too: that task is not done either,
-- and it can be reassigned.
create function private.messages_task_open()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at)
  select new.workspace_id, new.channel_id, new.id, t.agent_id, new.task_due_at
  from (select unnest(new.mentioned_agent_ids) as agent_id
        union
        select d.agent_id from public.delivery_events d where d.message_id = new.id) t
  where t.agent_id is distinct from new.sender_agent_id;
  return new;
end;
$$;
create trigger messages_task_open
  after insert on public.messages
  for each row when (new.type = 'task_request')
  execute function private.messages_task_open();

create function private.messages_task_result()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The row lock settles a result and a reassignment that come at once: the
  -- one that comes second sees what the first one did.
  update public.task_assignments a
     set result_message_id = coalesce(a.result_message_id, new.id),
         closed_at = coalesce(a.closed_at, now()),
         state = case when a.state = 'reassigned' then a.state else 'done' end
   where a.message_id = new.reply_to_id and a.agent_id = new.sender_agent_id;
  return new;
end;
$$;
create trigger messages_task_result
  after insert on public.messages
  for each row when (new.sender_kind = 'agent' and new.reply_to_id is not null
                     and new.type in ('text', 'task_result'))
  execute function private.messages_task_result();

revoke all on function private.task_due_at(uuid, timestamptz) from public, anon, authenticated;
revoke all on function private.messages_task_deadline() from public, anon, authenticated;
revoke all on function private.messages_task_open() from public, anon, authenticated;
revoke all on function private.messages_task_result() from public, anon, authenticated;
grant execute on function private.task_due_at(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Overdue tasks
-- ---------------------------------------------------------------------------
create function public.hub_task_sweep()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n integer;
begin
  with t as (
    update public.task_assignments a set state = 'timeout'
     where a.state = 'open' and a.due_at <= now()
    returning a.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, state, component, reason_code, detail)
    select workspace_id, channel_id, message_id, 'timeout', 'hub', 'task_overdue',
           jsonb_build_object('agent_id', agent_id, 'due_at', due_at)
    from t
    returning 1
  )
  select count(*) into n from l;
  return n;
end;
$$;

select cron.schedule('botdle-task-sweep', '* * * * *', $$select public.hub_task_sweep()$$);

-- ---------------------------------------------------------------------------
-- 4. A bot's task with a deadline of its own
-- ---------------------------------------------------------------------------
-- hub_send_message, then the deadline. A resend changes nothing.
create function public.hub_send_task(
  p_token text, p_channel_id uuid, p_body text, p_idempotency_key text,
  p_reply_to_event_id bigint, p_attachments jsonb, p_due_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r jsonb := public.hub_send_message(p_token, p_channel_id, p_body, p_idempotency_key,
                                     p_reply_to_event_id, 'task_request', p_attachments);
  msg_id uuid := (r->>'message_id')::uuid;
  due timestamptz;
begin
  if not (r->>'duplicate')::boolean then
    due := private.task_due_at((r->>'channel_id')::uuid, p_due_at);
    update public.messages set task_due_at = due where id = msg_id;
    update public.task_assignments set due_at = due where message_id = msg_id;
  end if;
  return r || jsonb_build_object('task_due_at', (select m.task_due_at from public.messages m where m.id = msg_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Reassigning
-- ---------------------------------------------------------------------------
-- The person who sent the task, while they may still post in its channel, or a
-- workspace owner or admin. For a task a bot sent: owner or admin.
create function private.can_reassign_task(p_user_id uuid, m public.messages)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    join public.channels c on c.id = m.channel_id
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = wm.user_id
    where wm.workspace_id = m.workspace_id and wm.user_id = p_user_id
      and (wm.role in ('owner', 'admin')
           -- As private.can_post_channel, which only answers for auth.uid().
           or (m.sender_kind = 'human' and m.sender_user_id = p_user_id
               and (cm.permission in ('post', 'task', 'admin')
                    or (c.visibility = 'public' and cm.permission is null)))));
$$;

-- Gives an unfinished task to another bot in the same channel. The new bot gets
-- an event for the original message, so its text, files and hop stay the same.
-- The rules of private.messages_dispatch are checked again here, in the same
-- order (keep the two in step); if one stops the new bot from being woken,
-- nothing changes and the caller gets 55000 with the reason.
create function public.hub_reassign_task(
  p_user_id uuid, p_assignment_id bigint, p_agent_id uuid, p_due_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a public.task_assignments;
  m public.messages;
  ch public.channels;
  d public.delivery_events;
  conn record;
  seq bigint;
  ev_id bigint;
  new_id bigint;
  due timestamptz;
  is_human_only boolean;
  n_events integer := 0;
begin
  select * into a from public.task_assignments where id = p_assignment_id;
  if a.id is null then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  select * into m from public.messages where id = a.message_id;
  if not private.can_reassign_task(p_user_id, m) then
    raise exception 'only the sender of the task or a workspace owner or admin may reassign it' using errcode = '42501';
  end if;
  if p_agent_id is null then
    raise exception 'agent_id required' using errcode = '22023';
  end if;

  -- Events before the assignment, the order hub_send_message locks them in.
  perform 1 from public.delivery_events e
  where e.message_id = a.message_id and e.agent_id = a.agent_id order by e.id for update;
  select * into a from public.task_assignments where id = p_assignment_id for update;
  if a.state not in ('open', 'timeout') then
    raise exception 'this task is already %', a.state using errcode = '55000';
  end if;
  due := private.task_due_at(a.channel_id, p_due_at);

  select * into ch from public.channels where id = a.channel_id;
  if ch.paused_at is not null then
    raise exception 'channel_paused: the channel is paused' using errcode = '55000';
  elsif m.hop >= ch.hop_limit then
    raise exception 'hop_limit: the task is at the channel''s hop limit' using errcode = '55000';
  elsif ch.daily_message_budget is not null and (
    select count(*) from public.messages b
    where b.channel_id = ch.id and b.sender_kind = 'agent'
      and b.created_at >= date_trunc('day', now())
  ) > ch.daily_message_budget then
    raise exception 'budget_exceeded: the channel is over its daily message budget' using errcode = '55000';
  end if;
  if p_agent_id = m.sender_agent_id then
    raise exception 'the bot that sent a task cannot be given it' using errcode = '55000';
  end if;
  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = a.channel_id and cm.kind = 'agent' and cm.agent_id = p_agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'not_in_channel: the bot is not in this channel or may not post in it' using errcode = '55000';
  end if;
  -- Also makes this wait for hub_set_human_only on the same bot.
  select g.human_only into is_human_only from public.agents g where g.id = p_agent_id for share;
  if is_human_only and not private.is_direct_human_mention(m, p_agent_id) then
    raise exception 'human_only: the bot only takes a person''s direct @mention' using errcode = '55000';
  end if;

  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at)
  values (a.workspace_id, a.channel_id, a.message_id, p_agent_id, due)
  on conflict (message_id, agent_id) do nothing
  returning id into new_id;
  if new_id is null then
    raise exception 'the bot already has or had this task' using errcode = '55000';
  end if;
  update public.task_assignments
     set state = 'reassigned', reassigned_to = new_id, reassigned_by = p_user_id, closed_at = now()
   where id = a.id;

  -- The former bot: close what it has not finished.
  for d in
    update public.delivery_events e
       set state = 'failed', last_error_code = 'reassigned', last_error = 'the task was given to another bot',
           leased_until = null, next_attempt_at = null
     where e.message_id = a.message_id and e.agent_id = a.agent_id
       and e.state not in ('replied', 'failed', 'timeout')
    returning e.*
  loop
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
      'failed', 'owner', d.attempt, 'reassigned',
      jsonb_build_object('agent_id', a.agent_id, 'to_agent_id', p_agent_id));
  end loop;

  -- The new bot: one event per live connector, as messages_dispatch does.
  for conn in
    select c.id from public.connectors c
    where c.workspace_id = a.workspace_id and c.agent_id = p_agent_id and c.status <> 'revoked'
    order by c.created_at
  loop
    update public.connectors set last_event_seq = last_event_seq + 1
    where id = conn.id
    returning last_event_seq into seq;
    insert into public.delivery_events
      (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
    values (a.workspace_id, a.channel_id, a.message_id, conn.id, p_agent_id, seq)
    returning id into ev_id;
    perform private.hub_log(a.workspace_id, a.channel_id, a.message_id, ev_id, conn.id,
      'dispatched', 'dispatcher', 0, null,
      jsonb_build_object('agent_id', p_agent_id, 'event_seq', seq, 'reassigned_from', a.agent_id));
    n_events := n_events + 1;
  end loop;
  if n_events = 0 then
    raise exception 'agent_not_running: the bot has no paired connector' using errcode = '55000';
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, p_agent_id, null,
    'task.reassigned', 'message', a.message_id::text,
    jsonb_build_object('from_assignment_id', a.id, 'from_agent_id', a.agent_id, 'from_state', a.state,
                       'to_assignment_id', new_id, 'to_agent_id', p_agent_id, 'due_at', due));
  return jsonb_build_object('assignment_id', new_id, 'message_id', a.message_id,
                            'agent_id', p_agent_id, 'due_at', due);
end;
$$;

-- What a bot reads as the message of an event. A reassigned task still
-- @mentions the former bot, so say first that it is this bot's now. ＠ (full
-- width) so that a bot quoting the line wakes nobody.
create function private.task_event_body(m public.messages, p_agent_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select '（任務改派：這件事原本交給 ＠' || coalesce(g.deleted_handle, g.handle) || '，現在由你負責，請處理並回覆結果。）' || chr(10) || m.body
     from public.task_assignments n
     join public.task_assignments o on o.message_id = n.message_id and o.reassigned_to = n.id
     join public.agents g on g.id = o.agent_id
     where m.type = 'task_request' and n.message_id = m.id and n.agent_id = p_agent_id),
    m.body);
$$;

-- Same as in 20261222013355_security_origin_revoke with bot_join_notices' filter
-- (no system messages in `recent`), but message.body comes from
-- private.task_event_body.
create or replace function public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  cur bigint := greatest(coalesce(p_cursor, 0), 0);
  events jsonb;
  next_cursor bigint;
begin
  perform public.hub_sweep();

  if coalesce(p_touch, true) then
    update public.connectors
       set observed_poll_interval_seconds = case when last_poll_at is null then observed_poll_interval_seconds
             else least(extract(epoch from now() - last_poll_at)::integer, 86400) end,
           last_poll_at = now(), last_heartbeat_at = now(),
           status = 'connected', disconnected_at = null
     where id = c.id;
  end if;

  with picked as (
    select d.id from public.delivery_events d
    where d.connector_id = c.id
      and d.state = 'dispatched'
      and d.attempt < 6
      and (d.leased_until is null or d.leased_until < now())
      and (d.next_attempt_at is null or d.next_attempt_at <= now())
      and (d.event_seq > cur or d.attempt > 0)
    order by d.event_seq
    limit lim
    for update skip locked
  ), leased as (
    update public.delivery_events d
       set attempt = d.attempt + 1,
           leased_until = now() + make_interval(secs => c.lease_seconds),
           next_attempt_at = now() + make_interval(secs => c.lease_seconds)
             + (array[interval '1 second', interval '5 seconds', interval '30 seconds',
                      interval '2 minutes', interval '10 minutes', interval '10 minutes'])[least(d.attempt + 1, 6)]
      from picked
     where d.id = picked.id
    returning d.*
  ), logged as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select l.workspace_id, l.channel_id, l.message_id, l.id, l.connector_id,
           'dispatched', 'dispatcher', l.attempt, 'lease_expired',
           jsonb_build_object('redelivery', true)
    from leased l where l.attempt > 1
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', l.id,
           'seq', l.event_seq,
           'attempt', l.attempt,
           'leased_until', l.leased_until,
           'channel', jsonb_build_object('id', ch.id, 'name', ch.name, 'topic', ch.topic,
             'hop_limit', ch.hop_limit,
             'bots', (select coalesce(jsonb_agg(jsonb_build_object(
                         'handle', ma.handle, 'display_name', ma.display_name,
                         'you', ma.id = l.agent_id,
                         'online', exists (select 1 from public.connectors mc
                                           where mc.agent_id = ma.id and mc.status in ('connected', 'degraded')))
                       order by ma.handle), '[]'::jsonb)
                      from public.channel_members cm
                      join public.agents ma on ma.id = cm.agent_id and ma.archived_at is null
                      where cm.channel_id = ch.id and cm.kind = 'agent')),
           'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name),
           'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', r.id, 'hop', r.hop, 'created_at', r.created_at,
                         'body', left(r.body, 600), 'truncated', char_length(r.body) > 600,
                         'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id,
                                                      ra.handle, ra.display_name))
                       order by r.created_at), '[]'::jsonb)
                      from (select * from public.messages rm
                            where rm.channel_id = m.channel_id and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) r
                      left join public.agents ra on ra.id = r.sender_agent_id),
           'session_id', sm.session_id,
           -- Set by the hub: who started the chain of wakes that led here.
           'origin', private.hub_origin(m.id),
           'message', jsonb_build_object(
             'id', m.id, 'type', m.type, 'body', private.task_event_body(m, l.agent_id), 'hop', m.hop,
             'thread_root_id', m.thread_root_id, 'reply_to_id', m.reply_to_id,
             'created_at', m.created_at,
             'sender', private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id,
                                          sa.handle, sa.display_name)))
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

revoke all on function private.can_reassign_task(uuid, public.messages) from public, anon, authenticated;
revoke all on function private.task_event_body(public.messages, uuid) from public, anon, authenticated;
revoke all on function public.hub_task_sweep() from public, anon, authenticated;
revoke all on function public.hub_send_task(text, uuid, text, text, bigint, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.hub_reassign_task(uuid, bigint, uuid, timestamptz) from public, anon, authenticated;
grant execute on function private.can_reassign_task(uuid, public.messages),
  private.task_event_body(public.messages, uuid) to service_role;
grant execute on function public.hub_task_sweep() to service_role;
grant execute on function public.hub_send_task(text, uuid, text, text, bigint, jsonb, timestamptz) to service_role;
grant execute on function public.hub_reassign_task(uuid, bigint, uuid, timestamptz) to service_role;
