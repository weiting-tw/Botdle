-- Security follow-ups from the multi-tenant review in #general (2026-12-21).
--
-- 1. Who started this?  Events now say which person sent a human message
--    (user_id + workspace role, set by the hub, not by the client) and carry
--    `origin`: the message that started the wake chain. A bot can then do
--    high-privilege work only when origin.human_at_hop_0 is true, instead of
--    trusting names or "Weiting said yes" relayed by another bot.
-- 2. Revoke really ends a bot: connect / pairing codes that were approved for
--    the bot and not used yet are cancelled too, so a leaked code cannot bring
--    it back.
-- 3. An OAuth MCP bot that the owner revoked is no longer recreated by the
--    next call from the same OAuth sign-in. Only a sign-in made after the
--    revoke (a new auth session) can connect it again. Also grants
--    service_role the private function the OAuth path needs: before this,
--    every OAuth MCP sign-in failed with "permission denied".

-- ---------------------------------------------------------------------------
-- 1. Sender identity and origin
-- ---------------------------------------------------------------------------
create function private.hub_sender(
  p_workspace_id uuid, p_kind public.sender_kind, p_user_id uuid,
  p_agent_handle text, p_agent_display_name text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_kind = 'human' then
    jsonb_build_object(
      'kind', p_kind, 'agent_handle', null,
      -- "owner" stays the label for the owner, so existing bot prompts read the same.
      'display_name', case when wm.role = 'owner' then 'owner' else coalesce(wm.role::text, 'former member') end,
      'user_id', p_user_id,
      'role', wm.role)
  else
    jsonb_build_object('kind', p_kind, 'agent_handle', p_agent_handle, 'display_name', p_agent_display_name)
  end
  from (select 1) one
  left join public.workspace_members wm
    on p_kind = 'human' and wm.workspace_id = p_workspace_id and wm.user_id = p_user_id;
$$;
revoke all on function private.hub_sender(uuid, public.sender_kind, uuid, text, text) from public, anon, authenticated;
grant execute on function private.hub_sender(uuid, public.sender_kind, uuid, text, text) to service_role;

-- The message that started the wake chain: walk reply_to_id up through bot
-- messages until a non-bot message or the top. A human message is always its
-- own origin.
create function private.hub_origin(p_message_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with recursive chain as (
    select m.id, m.reply_to_id, m.sender_kind, 0 as depth
      from public.messages m where m.id = p_message_id
    union all
    select p.id, p.reply_to_id, p.sender_kind, c.depth + 1
      from chain c join public.messages p on p.id = c.reply_to_id
     where c.sender_kind = 'agent' and c.depth < 100
  )
  select jsonb_build_object(
           'message_id', o.id,
           'hop', o.hop,
           'sender', private.hub_sender(o.workspace_id, o.sender_kind, o.sender_user_id, oa.handle, oa.display_name),
           'human_at_hop_0', o.sender_kind = 'human' and o.hop = 0)
    from (select id from chain order by depth desc limit 1) top
    join public.messages o on o.id = top.id
    left join public.agents oa on oa.id = o.sender_agent_id;
$$;
revoke all on function private.hub_origin(uuid) from public, anon, authenticated;
grant execute on function private.hub_origin(uuid) to service_role;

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
          from (select * from public.messages where channel_id = p_channel_id
                order by created_at desc limit lim) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. Revoke cancels codes approved for the bot and not used yet
-- ---------------------------------------------------------------------------
create or replace function public.hub_revoke_connector(p_user_id uuid, p_connector_id uuid, p_reason text)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  c public.connectors;
  n integer;
  codes integer;
begin
  select * into c from public.connectors where id = p_connector_id for update;
  if c.id is null then
    raise exception 'connector not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, c.workspace_id);
  if c.status = 'revoked' then
    return jsonb_build_object('connector_id', c.id, 'already_revoked', true, 'failed_events', 0);
  end if;

  update public.connectors
     set status = 'revoked', revoked_at = now(), revoked_by = p_user_id,
         revoke_reason = left(p_reason, 500), self_status = null
   where id = c.id;
  update public.connector_credentials set revoked_at = now()
   where connector_id = c.id and revoked_at is null;

  -- A code approved before the revoke (shown in a chat, a terminal history, a
  -- screenshot) must not bring the bot back. The owner can make a new one.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where agent_id = c.agent_id and status = 'approved';
  get diagnostics codes = row_count;

  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'revoked', last_error = 'connector revoked',
           leased_until = null, next_attempt_at = null
     where d.connector_id = c.id
       and d.state in ('dispatched', 'delivered', 'accepted', 'processing')
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'failed', 'owner', attempt, 'revoked', '{}'::jsonb
    from t
    returning 1
  )
  select count(*) into n from l;

  perform private.hub_audit(c.workspace_id, 'human', p_user_id, c.agent_id, c.id,
    'connector.revoked', 'connector', c.id::text,
    jsonb_build_object('failed_events', n, 'cancelled_codes', codes, 'reason', p_reason));

  return jsonb_build_object('connector_id', c.id, 'failed_events', n, 'cancelled_codes', codes);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. A revoked OAuth MCP bot stays revoked until a new sign-in
-- ---------------------------------------------------------------------------
create or replace function private.mcp_token_for(p_user_id uuid, p_client_id uuid, p_session_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  m private.mcp_connectors;
  prev public.connectors;
  tok text;
  ws uuid;
  gen uuid;
  cname text;
  base text;
  v_handle text;
  n integer := 1;
  existing uuid;
  ps jsonb;
  tk jsonb;
  sid uuid;
begin
  select * into m from private.mcp_connectors where user_id = p_user_id and client_id = p_client_id;
  if m.connector_id is not null then
    select * into prev from public.connectors c where c.id = m.connector_id;
  end if;
  if prev.id is not null and prev.status <> 'revoked' then
    select s.decrypted_secret into tok from vault.decrypted_secrets s where s.id = m.secret_id;
    if tok is not null then
      return jsonb_build_object('token', tok, 'created', false);
    end if;
  end if;

  -- The owner revoked this bot. The same OAuth sign-in (refreshed tokens keep
  -- their session) must not bring it back; a sign-in made after the revoke may.
  if prev.id is not null and prev.status = 'revoked' and not exists (
       select 1 from auth.sessions s
        where s.id = p_session_id and s.user_id = p_user_id and s.created_at > prev.revoked_at) then
    raise exception 'this bot was revoked by its owner; sign in again from your MCP client to reconnect it'
      using errcode = '28000';
  end if;

  select c.client_name into cname from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null;
  if not found then
    raise exception 'unknown OAuth client' using errcode = '28000';
  end if;

  ws := ((public.hub_bootstrap(p_user_id))->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';

  if m.connector_id is not null then
    select a.handle into v_handle from public.connectors c join public.agents a on a.id = c.agent_id
     where c.id = m.connector_id;
  end if;
  if v_handle is null then
    base := left(trim(both '-' from regexp_replace(lower(coalesce(cname, '')), '[^a-z0-9]+', '-', 'g')), 32);
    if base = '' or base !~ '^[a-z0-9]' then base := 'mcp-bot'; end if;
    v_handle := base;
    loop
      select a.id into existing from public.agents a where a.workspace_id = ws and a.handle = v_handle;
      exit when existing is null;
      n := n + 1;
      v_handle := base || '-' || n;
      existing := null;
    end loop;
  end if;

  ps := public.hub_pair_start(coalesce(nullif(trim(cname), ''), v_handle), 'polling', '["mcp"]'::jsonb, 'mcp');
  perform public.hub_pair_approve(p_user_id, ps->>'user_code', ws, v_handle,
                                  coalesce(nullif(trim(cname), ''), v_handle),
                                  case when gen is null then '{}'::uuid[] else array[gen] end);
  tk := public.hub_pair_token(ps->>'device_code');
  sid := vault.create_secret(tk->>'token', 'botdle_mcp_' || (tk->>'connector_id'),
                             'Botdle MCP connector token for OAuth client ' || p_client_id);
  if m.secret_id is not null then
    delete from vault.secrets where id = m.secret_id;
  end if;
  insert into private.mcp_connectors (user_id, client_id, connector_id, secret_id)
  values (p_user_id, p_client_id, (tk->>'connector_id')::uuid, sid)
  on conflict (user_id, client_id) do update
    set connector_id = excluded.connector_id, secret_id = excluded.secret_id, created_at = now();
  perform public.hub_register(tk->>'token', 'botdle-mcp/1', '["mcp"]'::jsonb, false, false);
  return jsonb_build_object('token', tk->>'token', 'created', true, 'handle', v_handle);
end;
$function$;
drop function private.mcp_token_for(uuid, uuid);
revoke all on function private.mcp_token_for(uuid, uuid, uuid) from public, anon, authenticated;
-- The wrapper below runs as service_role (security invoker). Without this grant
-- every OAuth MCP sign-in failed with "permission denied" (internal error).
grant execute on function private.mcp_token_for(uuid, uuid, uuid) to service_role;

drop function public.hub_mcp_token_for(uuid, uuid);
create function public.hub_mcp_token_for(p_user_id uuid, p_client_id uuid, p_session_id uuid default null)
returns jsonb
language sql
set search_path = ''
as $$ select private.mcp_token_for(p_user_id, p_client_id, p_session_id) $$;
revoke all on function public.hub_mcp_token_for(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.hub_mcp_token_for(uuid, uuid, uuid) to service_role;
