-- The web page shows a new bot right away, and the channel says when a bot
-- joins, comes back on a new connection, or leaves.
--
-- 1. `agents` joins the Realtime publication: a bot made in the web page, by a
--    pairing code or by a first MCP sign-in shows up without a reload. Realtime
--    applies the table's select policies (workspace members only, no OAuth
--    client tokens) and column grants to every row it sends, the same as a
--    select. `channel_members` stays out: joining and leaving arrive as the
--    message below, and Realtime sends the id of a deleted row to every
--    unfiltered subscriber, whatever the policies say. Bots are never deleted
--    as rows, only marked.
--
-- 2. System messages (sender_kind 'system', type 'status', meta.event):
--      bot_joined       the bot is in the channel and connected: posted when the
--                       second of the two happens, so a connect code nobody
--                       used says nothing
--      bot_reconnected  a new connection of a bot that was connected here before
--                       (its old one was revoked and the owner approved a new one)
--      bot_left         a bot that was connected here was taken out
--    Going offline and back, restarting, and a second credential for the same
--    connection post nothing. `private.messages_dispatch` returns on system
--    messages before it looks at mentions, so these never wake a bot, and no
--    client can write one (messages_insert_human).
--
-- 3. Bots don't get these lines in `recent` (hub_poll) or read_channel
--    (hub_bot_read): they already get the list of the channel's bots, and the
--    lines would push real messages out of the 8 they are given.

alter publication supabase_realtime add table public.agents;

-- Was the bot connected (a connection that had checked in and was not revoked)
-- at some point since p_since? p_except leaves out one connection.
create function private.bot_was_connected(p_agent_id uuid, p_since timestamptz, p_except uuid default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.connectors c
    where c.agent_id = p_agent_id
      and c.id is distinct from p_except
      and c.last_heartbeat_at is not null
      and (c.revoked_at is null or c.revoked_at >= p_since));
$$;

-- Nothing is posted when the channel, its workspace or the bot is itself being
-- deleted (the rows go by cascade and are already out of sight).
create function private.post_bot_notice(p_channel_id uuid, p_agent_id uuid, p_event text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         a.display_name || '（' || a.handle || '）' || case p_event
           when 'bot_joined' then '加入了頻道'
           when 'bot_reconnected' then '用新的連線重新連上了'
           when 'bot_left' then '離開了頻道' end,
         jsonb_build_object('event', p_event, 'agent_id', a.id,
                            'handle', a.handle, 'display_name', a.display_name)
    from public.channels ch
    join public.workspaces w on w.id = ch.workspace_id
    join public.agents a on a.id = p_agent_id and a.workspace_id = ch.workspace_id
   where ch.id = p_channel_id;
$$;

create function private.channel_members_bot_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.connectors c
                where c.agent_id = new.agent_id and c.status <> 'revoked' and c.last_heartbeat_at is not null) then
      perform private.post_bot_notice(new.channel_id, new.agent_id, 'bot_joined');
    end if;
  elsif private.bot_was_connected(old.agent_id, old.created_at) then
    perform private.post_bot_notice(old.channel_id, old.agent_id, 'bot_left');
  end if;
  return null;
end;
$$;
create trigger channel_members_bot_joined
  after insert on public.channel_members
  for each row when (new.kind = 'agent') execute function private.channel_members_bot_notice();
create trigger channel_members_bot_left
  after delete on public.channel_members
  for each row when (old.kind = 'agent') execute function private.channel_members_bot_notice();

-- A connection's first check-in (register, heartbeat and poll all set
-- last_heartbeat_at). The WHEN clause keeps every later one free of cost.
create function private.connectors_bot_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m record;
begin
  -- One more connection next to a working one is the same bot to the channel.
  if exists (select 1 from public.connectors c
              where c.agent_id = new.agent_id and c.id <> new.id
                and c.status <> 'revoked' and c.last_heartbeat_at is not null) then
    return null;
  end if;
  for m in select cm.channel_id, cm.created_at from public.channel_members cm
            where cm.workspace_id = new.workspace_id and cm.agent_id = new.agent_id and cm.kind = 'agent' loop
    perform private.post_bot_notice(m.channel_id, new.agent_id,
      case when private.bot_was_connected(new.agent_id, m.created_at, new.id)
           then 'bot_reconnected' else 'bot_joined' end);
  end loop;
  return null;
end;
$$;
create trigger connectors_bot_first_check_in
  after update of last_heartbeat_at on public.connectors
  for each row when (old.last_heartbeat_at is null and new.last_heartbeat_at is not null and new.status <> 'revoked')
  execute function private.connectors_bot_notice();

revoke all on function
  private.bot_was_connected(uuid, timestamptz, uuid),
  private.post_bot_notice(uuid, uuid, text),
  private.channel_members_bot_notice(),
  private.connectors_bot_notice()
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Same as in 20261222013355_security_origin_revoke, minus system messages in
-- `recent`.
-- ---------------------------------------------------------------------------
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
                            where rm.channel_id = m.channel_id and rm.created_at < m.created_at
                              and rm.sender_kind <> 'system'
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
             'id', m.id, 'type', m.type, 'body', m.body, 'hop', m.hop,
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

-- Same as before, minus system messages.
create or replace function public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if not exists (select 1 from public.channel_members m
                 where m.channel_id = p_channel_id and m.agent_id = c.agent_id and m.kind = 'agent') then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'created_at', r.created_at, 'hop', r.hop,
             'from', coalesce('@' || a.handle, case when r.sender_kind = 'human' then 'owner' else r.sender_kind::text end),
             'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id, a.handle, a.display_name),
             'text', r.body) order by r.created_at), '[]'::jsonb)
          from (select * from public.messages where channel_id = p_channel_id and sender_kind <> 'system'
                order by created_at desc limit lim) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;
