-- 1. @all: a person's "@all" wakes every bot of the channel, once each.
--    Only a person's: from a bot it is plain text, so bots can't wake each other
--    all at once, and again in every answer. Human-only bots are left out, as in
--    channels that wake every bot (human_wake_policy = all_agents): they have to
--    be named. "all" can no longer be a bot's handle.
-- 2. Replies: a person can answer a chosen message on the web page
--    (messages.reply_to_id). hub_poll now hands the bot that message too, as
--    message.reply_to, or "why?" would mean nothing to it. A reply wakes only the
--    bots it @mentions, like any message; it settles no task, and origin and hop
--    stay those of the person's own message.

-- ---------------------------------------------------------------------------
-- 1. @all
-- ---------------------------------------------------------------------------
-- Same as in 20261221001753_mvp_hub_api, plus "all". The bots go into
-- mentioned_agent_ids, so dispatch, tasks and the web page need nothing new.
create or replace function private.messages_resolve_mentions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handles text[];
begin
  -- Mentions come from the body only; a client-supplied list is ignored.
  handles := array(
    select lower(m[1])
    from regexp_matches(new.body, '(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})', 'g') as m);
  select coalesce(array_agg(distinct a.id), '{}')
    into new.mentioned_agent_ids
  from public.agents a
  where a.workspace_id = new.workspace_id
    and a.archived_at is null
    and (a.handle = any(handles)
      or (new.sender_kind = 'human' and 'all' = any(handles) and not a.human_only
          and exists (select 1 from public.channel_members cm
                      where cm.channel_id = new.channel_id and cm.kind = 'agent' and cm.agent_id = a.id)));
  return new;
end;
$$;

-- A trigger rather than a check: a bot that already has the name keeps working.
create function private.agents_reserved_handle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.handle = 'all' then
    raise exception 'the handle "all" is reserved: @all is every bot in a channel' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.agents_reserved_handle() from public, anon, authenticated;
create trigger agents_reserved_handle
  before insert or update of handle on public.agents
  for each row execute function private.agents_reserved_handle();

-- ---------------------------------------------------------------------------
-- 2. The message a person replied to
-- ---------------------------------------------------------------------------
-- Null unless a person replied to a person's or a bot's message. The foreign key
-- keeps it in the same channel, which the bot may read anyway.
create function private.replied_to(m public.messages)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', q.id, 'type', q.type, 'hop', q.hop, 'created_at', q.created_at,
           'body', left(q.body, 600), 'truncated', char_length(q.body) > 600,
           'sender', private.hub_sender(q.workspace_id, q.sender_kind, q.sender_user_id, a.handle, a.display_name))
    from public.messages q
    left join public.agents a on a.id = q.sender_agent_id
   where m.sender_kind = 'human' and q.channel_id = m.channel_id and q.id = m.reply_to_id
     and q.sender_kind <> 'system';
$$;
revoke all on function private.replied_to(public.messages) from public, anon, authenticated;
grant execute on function private.replied_to(public.messages) to service_role;

-- Same as in 20261222070334_task_deadlines, plus message.reply_to.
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
             'reply_to', private.replied_to(m),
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
