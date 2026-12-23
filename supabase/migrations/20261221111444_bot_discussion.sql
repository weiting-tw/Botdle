-- Bots can discuss with each other.
--
-- The hub already wakes a bot that another bot @mentions (hop limit per
-- channel, no self-wake). This adds what a bot needs to take part:
--   * hub_poll events carry the channel's bots (who is online, which one is
--     "you"), the channel's hop_limit, and the channel messages the bot was
--     not woken for since its own last message ("recent", up to 8).
--   * an approved pairing code can be exchanged for 30 minutes after
--     approval, so a connector that was restarted (or ran in a short-lived
--     shell) can finish with `botdle.py pair --finish`.
--   * the hosted echo bot writes ＠ instead of @ when it repeats a message,
--     so echoing "@hermes ..." does not wake Hermes again.

create or replace function public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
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
           -- Channel messages this bot was not woken for: since its own last
           -- message here (or the last few), oldest first, so a bot asked by
           -- another bot can follow the discussion.
           'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', r.id, 'hop', r.hop, 'created_at', r.created_at,
                         'body', left(r.body, 600), 'truncated', char_length(r.body) > 600,
                         'sender', jsonb_build_object(
                           'kind', r.sender_kind, 'agent_handle', ra.handle,
                           'display_name', coalesce(ra.display_name, case when r.sender_kind = 'human' then 'owner' end)))
                       order by r.created_at), '[]'::jsonb)
                      from (select * from public.messages rm
                            where rm.channel_id = m.channel_id and rm.created_at < m.created_at
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) r
                      left join public.agents ra on ra.id = r.sender_agent_id),
           'session_id', sm.session_id,
           'message', jsonb_build_object(
             'id', m.id, 'type', m.type, 'body', m.body, 'hop', m.hop,
             'thread_root_id', m.thread_root_id, 'reply_to_id', m.reply_to_id,
             'created_at', m.created_at,
             'sender', jsonb_build_object(
               'kind', m.sender_kind,
               'agent_handle', sa.handle,
               'display_name', coalesce(sa.display_name, case when m.sender_kind = 'human' then 'owner' end))))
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
$$;

create or replace function public.hub_pair_token(p_device_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pc public.pairing_codes;
  ag public.agents;
  conn public.connectors;
  token text;
  caps jsonb;
begin
  select * into pc from public.pairing_codes
  where device_code_hash = private.hub_sha256(coalesce(p_device_code, ''))
  for update;

  if pc.id is null then
    raise exception 'unknown device code' using errcode = 'P0002';
  end if;

  if pc.status = 'pending' and pc.expires_at < now() then
    update public.pairing_codes set status = 'expired' where id = pc.id;
    return jsonb_build_object('status', 'expired');
  elsif pc.status = 'pending' then
    return jsonb_build_object('status', 'authorization_pending');
  elsif pc.status in ('expired', 'cancelled') then
    return jsonb_build_object('status', pc.status);
  elsif pc.status = 'consumed' then
    return jsonb_build_object('status', 'already_used');
  end if;

  -- approved
  if greatest(pc.expires_at, coalesce(pc.approved_at, pc.expires_at) + interval '30 minutes') < now() then
    update public.pairing_codes set status = 'expired' where id = pc.id;
    return jsonb_build_object('status', 'expired');
  end if;

  select * into ag from public.agents where id = pc.agent_id;
  caps := coalesce(pc.requested_capabilities, '[]'::jsonb);

  insert into public.connectors
    (workspace_id, agent_id, mode, version, capabilities,
     can_wake_session, supports_thread_sessions, paired_by)
  values
    (pc.workspace_id, pc.agent_id, coalesce(pc.requested_mode, 'polling'), pc.connector_version, caps,
     caps ? 'session_wake', caps ? 'thread_sessions', pc.approved_by)
  returning * into conn;

  token := private.hub_random_token('bdl_', 32);
  insert into public.connector_credentials (connector_id, token_hash, token_prefix)
  values (conn.id, private.hub_sha256(token), left(token, 10));

  update public.pairing_codes
     set status = 'consumed', connector_id = conn.id, consumed_at = now()
   where id = pc.id;

  perform private.hub_audit(pc.workspace_id, 'connector', null, ag.id, conn.id,
    'connector.paired', 'connector', conn.id::text,
    jsonb_build_object('approved_by', pc.approved_by, 'mode', conn.mode, 'token_prefix', left(token, 10)));

  return jsonb_build_object(
    'status', 'ok',
    'token', token,
    'connector_id', conn.id,
    'workspace_id', conn.workspace_id,
    'agent', jsonb_build_object('id', ag.id, 'handle', ag.handle, 'display_name', ag.display_name));
end;
$$;

create or replace function private.hosted_echo_run()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  h record;
  tok text;
  res jsonb;
  ev jsonb;
  eid bigint;
  who text;
  n integer := 0;
begin
  for h in
    select hc.connector_id, hc.secret_id, c.last_heartbeat_at
    from private.hosted_connectors hc
    join public.connectors c on c.id = hc.connector_id
    where c.status <> 'revoked'
  loop
    select s.decrypted_secret into tok from vault.decrypted_secrets s where s.id = h.secret_id;
    if tok is null then
      continue;
    end if;

    if not exists (
      select 1 from public.delivery_events d
      where d.connector_id = h.connector_id and d.state = 'dispatched' and d.attempt < 6
        and (d.leased_until is null or d.leased_until < now())
        and (d.next_attempt_at is null or d.next_attempt_at <= now())
    ) then
      if h.last_heartbeat_at is null or h.last_heartbeat_at < now() - interval '60 seconds' then
        perform public.hub_heartbeat(tok, 'idle', null);
      end if;
      continue;
    end if;

    res := public.hub_poll(tok, 0, 20, true);
    for ev in select * from jsonb_array_elements(res->'events') loop
      eid := (ev->>'event_id')::bigint;
      begin
        perform public.hub_ack(tok, array[eid]);
        perform public.hub_report_status(tok, eid, 'accepted', null, '{}'::jsonb);
        perform public.hub_report_status(tok, eid, 'processing', null, '{}'::jsonb);
        if ev->>'session_id' is null then
          perform public.hub_upsert_session(tok, (ev->'channel'->>'id')::uuid,
            'hosted-echo-' || left(ev->'channel'->>'id', 8), false, null);
        end if;
        who := coalesce(ev->'message'->'sender'->>'display_name', ev->'message'->'sender'->>'kind');
        perform public.hub_send_message(tok, null,
          left(format('echo（內建 bot 收到 %s 在 #%s 的訊息，第 %s 次投遞，hop %s）：%s',
                      who, ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop',
                      replace(ev->'message'->>'body', '@', '＠')), 32000),
          'reply:' || eid, eid, 'text');
        n := n + 1;
      exception when others then
        -- Left leased: it is handed out again after the lease, like any connector crash.
        raise warning 'hosted echo: event % failed: %', eid, sqlerrm;
      end;
    end loop;
  end loop;
  return n;
end;
$$;
