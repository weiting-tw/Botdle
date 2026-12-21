-- Botdle MVP hub logic: mention resolution, dispatch on publish, device-flow
-- pairing, connector API (register, heartbeat, poll with lease, ACK,
-- status, send_message with idempotency, session mapping, disconnect),
-- owner actions (bootstrap, approve/cancel pairing, revoke) and a sweeper
-- for processing timeouts and exhausted retries.
--
-- Access: every public.hub_* function is SECURITY INVOKER and executable by
-- service_role only. The `api` Edge Function calls them with the service
-- role after checking the connector token (inside SQL) or the user's JWT
-- (Supabase Auth getUser, passed as p_user_id). anon/authenticated cannot
-- call them. Trigger functions live in the private schema.
--
-- Error codes raised (mapped to HTTP by the Edge Function):
--   28000 -> 401, 42501 -> 403, P0002 -> 404, 22023 -> 400,
--   55000 -> 409, 54000 -> 429.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.hub_sha256(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(pg_catalog.sha256(convert_to(p, 'UTF8')), 'hex');
$$;

create function private.hub_random_token(p_prefix text, p_bytes integer)
returns text
language sql
volatile
set search_path = ''
as $$
  select p_prefix || translate(rtrim(encode(extensions.gen_random_bytes(p_bytes), 'base64'), '='), '+/', '-_');
$$;

-- 8 characters, no vowels (no accidental words), no 0/O/1/I. Shown as XXXX-XXXX.
create function private.hub_user_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := 'BCDFGHJKLMNPQRSTVWXZ23456789';
  b bytea := extensions.gen_random_bytes(8);
  result text := '';
begin
  for i in 0..7 loop
    result := result || substr(alphabet, (get_byte(b, i) % length(alphabet)) + 1, 1);
    if i = 3 then
      result := result || '-';
    end if;
  end loop;
  return result;
end;
$$;

create function private.hub_norm_code(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- Forward order of delivery states; failed/timeout are terminal.
create function private.hub_state_rank(p public.lifecycle_state)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p
    when 'dispatched' then 1 when 'delivered' then 2 when 'accepted' then 3
    when 'processing' then 4 when 'replied' then 5
    when 'failed' then 9 when 'timeout' then 9 else 0 end;
$$;

create function private.hub_log(
  p_workspace_id uuid, p_channel_id uuid, p_message_id uuid,
  p_delivery_event_id bigint, p_connector_id uuid,
  p_state public.lifecycle_state, p_component public.lifecycle_component,
  p_attempt integer, p_reason public.reason_code, p_detail jsonb
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.message_state_log
    (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
     state, component, attempt, reason_code, detail)
  values
    (p_workspace_id, p_channel_id, p_message_id, p_delivery_event_id, p_connector_id,
     p_state, p_component, p_attempt, p_reason, coalesce(p_detail, '{}'::jsonb));
$$;

create function private.hub_audit(
  p_workspace_id uuid, p_actor public.actor_kind, p_user_id uuid,
  p_agent_id uuid, p_connector_id uuid, p_action text,
  p_target_type text, p_target_id text, p_detail jsonb
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.audit_log
    (workspace_id, actor_kind, actor_user_id, actor_agent_id, actor_connector_id,
     action, target_type, target_id, detail)
  values
    (p_workspace_id, p_actor, p_user_id, p_agent_id, p_connector_id,
     p_action, p_target_type, p_target_id, coalesce(p_detail, '{}'::jsonb));
$$;

-- Resolve a connector token. Raises 28000 when unknown or revoked.
create function private.hub_connector(p_token text)
returns public.connectors
language plpgsql
volatile
set search_path = ''
as $$
declare
  c public.connectors;
  cred_id uuid;
  cred_used timestamptz;
  conn_id uuid;
begin
  select k.id, k.last_used_at, k.connector_id
    into cred_id, cred_used, conn_id
  from public.connector_credentials k
  where k.token_hash = private.hub_sha256(coalesce(p_token, ''))
    and k.revoked_at is null
    and (k.expires_at is null or k.expires_at > now());
  if cred_id is null then
    raise exception 'invalid or revoked connector token' using errcode = '28000';
  end if;
  select * into c from public.connectors where id = conn_id;
  if c.id is null or c.status = 'revoked' then
    raise exception 'connector revoked' using errcode = '28000';
  end if;
  if cred_used is null or cred_used < now() - interval '60 seconds' then
    update public.connector_credentials set last_used_at = now() where id = cred_id;
  end if;
  return c;
end;
$$;

create function private.hub_require_admin(p_user_id uuid, p_workspace_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_user_id is null or not exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = p_user_id
      and m.role in ('owner', 'admin')
  ) then
    raise exception 'workspace owner or admin required' using errcode = '42501';
  end if;
end;
$$;

revoke all on function
  private.hub_sha256(text), private.hub_random_token(text, integer),
  private.hub_user_code(), private.hub_norm_code(text),
  private.hub_state_rank(public.lifecycle_state),
  private.hub_log(uuid, uuid, uuid, bigint, uuid, public.lifecycle_state, public.lifecycle_component, integer, public.reason_code, jsonb),
  private.hub_audit(uuid, public.actor_kind, uuid, uuid, uuid, text, text, text, jsonb),
  private.hub_connector(text), private.hub_require_admin(uuid, uuid)
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Messages: resolve @mentions server side, then dispatch on publish.
-- ---------------------------------------------------------------------------
create function private.messages_resolve_mentions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Mentions come from the body only; a client-supplied list is ignored.
  select coalesce(array_agg(distinct a.id), '{}')
    into new.mentioned_agent_ids
  from public.agents a
  where a.workspace_id = new.workspace_id
    and a.archived_at is null
    and a.handle in (
      select lower(m[1])
      from regexp_matches(new.body, '(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})', 'g') as m
    );
  return new;
end;
$$;

create function private.messages_dispatch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ch public.channels;
  targets uuid[];
  target uuid;
  blocked public.reason_code;
  conn record;
  seq bigint;
  ev_id bigint;
  found_conn boolean;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and ch.human_wake_policy = 'all_agents' then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      where cm.channel_id = new.channel_id and cm.kind = 'agent');
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  if ch.paused_at is not null then
    blocked := 'channel_paused';
  elsif new.hop >= ch.hop_limit then
    blocked := 'hop_limit';
  elsif ch.daily_message_budget is not null and (
    select count(*) from public.messages m
    where m.channel_id = ch.id and m.sender_kind = 'agent'
      and m.created_at >= date_trunc('day', now())
  ) > ch.daily_message_budget then
    blocked := 'budget_exceeded';
  end if;

  foreach target in array targets loop
    if blocked is not null then
      -- Governance stop: the message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, blocked,
        jsonb_build_object('agent_id', target, 'not_woken', true,
                           'hop', new.hop, 'hop_limit', ch.hop_limit));
      continue;
    end if;

    if not exists (
      select 1 from public.channel_members cm
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and cm.agent_id = target
    ) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'not_in_channel',
        jsonb_build_object('agent_id', target, 'not_woken', true));
      continue;
    end if;

    found_conn := false;
    for conn in
      select c.id from public.connectors c
      where c.workspace_id = new.workspace_id and c.agent_id = target
        and c.status <> 'revoked'
      order by c.created_at
    loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn.id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn.id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn.id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
      found_conn := true;
    end loop;

    if not found_conn then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'dispatcher', null, 'agent_not_running',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'why', 'no paired connector'));
    end if;
  end loop;

  return new;
end;
$$;

revoke all on function private.messages_resolve_mentions() from public, anon, authenticated;
revoke all on function private.messages_dispatch() from public, anon, authenticated;

create trigger messages_resolve_mentions
  before insert on public.messages
  for each row execute function private.messages_resolve_mentions();

create trigger messages_dispatch
  after insert on public.messages
  for each row execute function private.messages_dispatch();

-- ---------------------------------------------------------------------------
-- Sweeper: processing timeout and retry exhaustion (dead letter).
-- ---------------------------------------------------------------------------
create function public.hub_sweep()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n_timeout integer;
  n_dead integer;
begin
  with t as (
    update public.delivery_events d
       set state = 'timeout', last_error_code = 'processing_timeout',
           last_error = 'no reply within the channel processing timeout',
           leased_until = null, next_attempt_at = null
      from public.channels c
     where c.id = d.channel_id
       and d.state in ('delivered', 'accepted', 'processing')
       and d.updated_at < now() - make_interval(secs => c.processing_timeout_seconds)
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'timeout', 'hub', attempt, 'processing_timeout', '{}'::jsonb
    from t
    returning 1
  )
  select count(*) into n_timeout from l;

  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'retry_exhausted',
           last_error = 'lease expired on every attempt without an ACK',
           leased_until = null, next_attempt_at = null, dead_lettered_at = now()
     where d.state = 'dispatched'
       and d.attempt >= 6
       and d.leased_until < now()
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'failed', 'hub', attempt, 'retry_exhausted', '{"dead_letter": true}'::jsonb
    from t
    returning 1
  )
  select count(*) into n_dead from l;

  return jsonb_build_object('timed_out', n_timeout, 'dead_lettered', n_dead);
end;
$$;

-- ---------------------------------------------------------------------------
-- Owner: first sign-in bootstrap (workspace + #general).
-- ---------------------------------------------------------------------------
create function public.hub_bootstrap(p_user_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  ws public.workspaces;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));

  select w.* into ws
  from public.workspaces w
  join public.workspace_members m on m.workspace_id = w.id and m.user_id = p_user_id
  order by (m.role = 'owner') desc, w.created_at
  limit 1;

  if ws.id is null then
    insert into public.workspaces (name, owner_id)
    values ('My Botdle', p_user_id)
    returning * into ws;
    insert into public.channels (workspace_id, name, topic, created_by)
    values (ws.id, 'general', 'Default channel', p_user_id);
    perform private.hub_audit(ws.id, 'human', p_user_id, null, null,
      'workspace.bootstrapped', 'workspace', ws.id::text, '{}'::jsonb);
  end if;

  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

-- ---------------------------------------------------------------------------
-- Device-flow pairing
-- ---------------------------------------------------------------------------
create function public.hub_pair_start(
  p_name text, p_mode text, p_capabilities jsonb, p_version text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  device_code text := private.hub_random_token('bdd_', 32);
  user_code text;
  mode public.connector_mode;
  caps jsonb := coalesce(p_capabilities, '[]'::jsonb);
begin
  begin
    mode := coalesce(nullif(p_mode, ''), 'polling')::public.connector_mode;
  exception when invalid_text_representation then
    raise exception 'mode must be polling, websocket, sse or webhook' using errcode = '22023';
  end;
  if jsonb_typeof(caps) <> 'array' then
    raise exception 'capabilities must be an array' using errcode = '22023';
  end if;

  update public.pairing_codes set status = 'expired'
  where status = 'pending' and expires_at < now();

  for i in 1..5 loop
    user_code := private.hub_user_code();
    begin
      insert into public.pairing_codes
        (device_code_hash, user_code_hash, requested_name, requested_mode,
         requested_capabilities, connector_version)
      values
        (private.hub_sha256(device_code), private.hub_sha256(private.hub_norm_code(user_code)),
         left(nullif(trim(p_name), ''), 80), mode, caps, left(p_version, 64));
      exit;
    exception when unique_violation then
      if i = 5 then raise; end if;
    end;
  end loop;

  return jsonb_build_object(
    'device_code', device_code,
    'user_code', user_code,
    'expires_in', 300,
    'interval', 3);
end;
$$;

-- Connector exchanges the device code. One use; returns the credential once.
create function public.hub_pair_token(p_device_code text)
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
  if pc.expires_at < now() - interval '2 minutes' then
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

-- Finds a live code for the signed-in user to review. Counts as an attempt.
create function public.hub_pair_lookup(p_user_id uuid, p_user_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pc public.pairing_codes;
  ws_id uuid;
  misses integer;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;

  select * into pc from public.pairing_codes
  where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
    and status = 'pending'
  for update;

  if pc.id is null or pc.expires_at < now() then
    select m.workspace_id into ws_id from public.workspace_members m
    where m.user_id = p_user_id order by m.created_at limit 1;
    if ws_id is not null then
      select count(*) into misses from public.audit_log a
      where a.actor_user_id = p_user_id and a.action = 'pairing.code_miss'
        and a.at > now() - interval '10 minutes';
      if misses >= 10 then
        raise exception 'too many wrong codes, wait a few minutes' using errcode = '54000';
      end if;
      perform private.hub_audit(ws_id, 'human', p_user_id, null, null,
        'pairing.code_miss', null, null, '{}'::jsonb);
    end if;
    raise exception 'code not found or expired' using errcode = 'P0002';
  end if;

  if pc.attempts + 1 > pc.max_attempts then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now() where id = pc.id;
    raise exception 'too many attempts on this code; start pairing again' using errcode = '54000';
  end if;
  update public.pairing_codes set attempts = attempts + 1 where id = pc.id;

  return jsonb_build_object(
    'requested_name', pc.requested_name,
    'requested_mode', pc.requested_mode,
    'capabilities', pc.requested_capabilities,
    'connector_version', pc.connector_version,
    'expires_at', pc.expires_at);
end;
$$;

create function public.hub_pair_approve(
  p_user_id uuid, p_user_code text, p_workspace_id uuid,
  p_handle text, p_display_name text, p_channel_ids uuid[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pc public.pairing_codes;
  ag public.agents;
  v_handle text := lower(trim(coalesce(p_handle, '')));
  ch_id uuid;
  granted uuid[] := '{}';
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);

  select * into pc from public.pairing_codes
  where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
    and status = 'pending'
  for update;
  if pc.id is null or pc.expires_at < now() then
    raise exception 'code not found or expired' using errcode = 'P0002';
  end if;
  if pc.attempts + 1 > pc.max_attempts then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now() where id = pc.id;
    raise exception 'too many attempts on this code; start pairing again' using errcode = '54000';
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
  else
    update public.agents
       set archived_at = null,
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
$$;

-- Cancel by user code (signed-in human) or by device code (the connector).
create function public.hub_pair_cancel(p_user_id uuid, p_user_code text, p_device_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n integer;
begin
  if p_device_code is not null then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
    where device_code_hash = private.hub_sha256(p_device_code) and status in ('pending', 'approved');
  elsif p_user_id is not null and p_user_code is not null then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
    where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code)) and status = 'pending';
  else
    raise exception 'user code or device code required' using errcode = '22023';
  end if;
  get diagnostics n = row_count;
  return jsonb_build_object('cancelled', n > 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- Connector API
-- ---------------------------------------------------------------------------
create function public.hub_register(
  p_token text, p_version text, p_capabilities jsonb,
  p_can_wake_session boolean, p_supports_thread_sessions boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  ag public.agents;
  was public.connector_status := c.status;
begin
  update public.connectors
     set status = 'connected', self_status = 'idle',
         version = coalesce(left(p_version, 64), version),
         capabilities = case when jsonb_typeof(p_capabilities) = 'array' then p_capabilities else capabilities end,
         can_wake_session = coalesce(p_can_wake_session, can_wake_session),
         supports_thread_sessions = coalesce(p_supports_thread_sessions, supports_thread_sessions),
         last_heartbeat_at = now(), disconnected_at = null,
         last_error_code = null, last_error = null
   where id = c.id
  returning * into c;

  select * into ag from public.agents where id = c.agent_id;

  if was <> 'connected' then
    perform private.hub_audit(c.workspace_id, 'connector', null, c.agent_id, c.id,
      'connector.connected', 'connector', c.id::text,
      jsonb_build_object('from', was, 'version', c.version));
  end if;

  return jsonb_build_object(
    'connector', jsonb_build_object('id', c.id, 'mode', c.mode, 'status', c.status,
       'lease_seconds', c.lease_seconds, 'can_wake_session', c.can_wake_session),
    'agent', jsonb_build_object('id', ag.id, 'handle', ag.handle, 'display_name', ag.display_name),
    'workspace_id', c.workspace_id,
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object('id', ch.id, 'name', ch.name, 'permission', cm.permission) order by ch.name)
      from public.channel_members cm join public.channels ch on ch.id = cm.channel_id
      where cm.kind = 'agent' and cm.agent_id = c.agent_id), '[]'::jsonb),
    'pending_events', (select count(*) from public.delivery_events d
                       where d.connector_id = c.id and d.state = 'dispatched'));
end;
$$;

create function public.hub_heartbeat(p_token text, p_self_status text, p_error text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  st public.connector_self_status;
begin
  begin
    st := nullif(p_self_status, '')::public.connector_self_status;
  exception when invalid_text_representation then
    raise exception 'self_status must be idle, busy, model_auth_failed or session_error' using errcode = '22023';
  end;
  update public.connectors
     set status = 'connected', last_heartbeat_at = now(),
         self_status = coalesce(st, self_status),
         last_error = case when st in ('model_auth_failed', 'session_error') then left(p_error, 2000) else last_error end,
         last_error_code = case st when 'model_auth_failed' then 'model_auth_failed'::public.reason_code
                                   when 'session_error' then 'session_reset'::public.reason_code
                                   else last_error_code end,
         disconnected_at = null
   where id = c.id;
  return jsonb_build_object('ok', true,
    'pending_events', (select count(*) from public.delivery_events d
                       where d.connector_id = c.id and d.state = 'dispatched'));
end;
$$;

-- Lease up to p_limit events. Taking an event is not an ACK: an event not
-- ACKed before its lease ends is handed out again (attempt + 1), with
-- backoff, up to 6 attempts, then the sweeper dead-letters it.
create function public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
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
           'channel', jsonb_build_object('id', ch.id, 'name', ch.name),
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
  left join public.session_mappings sm
    on sm.channel_id = l.channel_id and sm.agent_id = l.agent_id and sm.thread_root_id is null;

  return jsonb_build_object(
    'events', events,
    'next_cursor', greatest(cur, coalesce(next_cursor, 0)),
    'lease_seconds', c.lease_seconds);
end;
$$;

create function public.hub_ack(p_token text, p_event_ids bigint[])
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  results jsonb := '[]'::jsonb;
  eid bigint;
begin
  foreach eid in array coalesce(p_event_ids, '{}') loop
    select * into d from public.delivery_events where id = eid and connector_id = c.id for update;
    if d.id is null then
      results := results || jsonb_build_object('event_id', eid, 'result', 'not_found');
    elsif d.state = 'dispatched' then
      update public.delivery_events
         set state = 'delivered', leased_until = null, next_attempt_at = null
       where id = d.id;
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{}'::jsonb);
      results := results || jsonb_build_object('event_id', eid, 'result', 'delivered');
    else
      -- Duplicate ACK: idempotent, reports the current state.
      results := results || jsonb_build_object('event_id', eid, 'result', 'already_' || d.state::text);
    end if;
  end loop;
  return jsonb_build_object('results', results);
end;
$$;

create function public.hub_report_status(
  p_token text, p_event_id bigint, p_state text, p_reason text, p_detail jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  st public.lifecycle_state;
  rc public.reason_code;
begin
  if p_state not in ('accepted', 'processing', 'failed') then
    raise exception 'state must be accepted, processing or failed' using errcode = '22023';
  end if;
  st := p_state::public.lifecycle_state;
  begin
    rc := nullif(p_reason, '')::public.reason_code;
  exception when invalid_text_representation then
    rc := 'other';
  end;
  if st = 'failed' and rc is null then
    rc := 'other';
  end if;

  select * into d from public.delivery_events where id = p_event_id and connector_id = c.id for update;
  if d.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;

  if private.hub_state_rank(d.state) >= private.hub_state_rank(st) then
    return jsonb_build_object('event_id', d.id, 'state', d.state, 'changed', false);
  end if;

  if d.state = 'dispatched' then
    -- Reporting progress implies receipt.
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
  end if;

  update public.delivery_events
     set state = st, leased_until = null, next_attempt_at = null,
         last_error_code = case when st = 'failed' then rc else last_error_code end,
         last_error = case when st = 'failed' then left(coalesce(p_detail->>'message', p_reason), 2000) else last_error end
   where id = d.id;

  perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
    st, case when st = 'processing' then 'agent' else 'connector' end::public.lifecycle_component,
    d.attempt, case when st = 'failed' then rc else null end,
    case when jsonb_typeof(p_detail) = 'object' then p_detail - 'body' else '{}'::jsonb end);

  if st = 'failed' and rc in ('model_auth_failed') then
    update public.connectors set self_status = 'model_auth_failed', last_error_code = rc where id = c.id;
  end if;

  return jsonb_build_object('event_id', d.id, 'state', st, 'changed', true);
end;
$$;

create function public.hub_send_message(
  p_token text, p_channel_id uuid, p_body text, p_idempotency_key text,
  p_reply_to_event_id bigint, p_type text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  parent public.messages;
  msg public.messages;
  ch_id uuid := p_channel_id;
  mtype public.message_type;
  new_hop smallint := 1;
  dup boolean := false;
begin
  if coalesce(trim(p_body), '') = '' then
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

  if p_idempotency_key is not null then
    select * into msg from public.messages
    where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
      and sender_kind = 'agent';
    dup := msg.id is not null;
  end if;

  if not dup then
    begin
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, p_body, new_hop, left(p_idempotency_key, 200))
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      dup := true;
    end;
  end if;

  if d.id is not null and d.state not in ('replied', 'failed', 'timeout') then
    if d.state = 'dispatched' then
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
    end if;
    update public.delivery_events
       set state = 'replied', reply_message_id = msg.id, leased_until = null, next_attempt_at = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'replied', 'connector', d.attempt, null, jsonb_build_object('reply_message_id', msg.id));
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup);
end;
$$;

create function public.hub_upsert_session(
  p_token text, p_channel_id uuid, p_session_id text, p_reset boolean, p_event_id bigint
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  sm public.session_mappings;
  d public.delivery_events;
begin
  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = p_channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
  ) then
    raise exception 'agent is not in this channel' using errcode = '42501';
  end if;
  if coalesce(trim(p_session_id), '') = '' then
    raise exception 'session_id required' using errcode = '22023';
  end if;

  insert into public.session_mappings (workspace_id, channel_id, agent_id, thread_root_id, connector_id, session_id)
  values (c.workspace_id, p_channel_id, c.agent_id, null, c.id, left(p_session_id, 500))
  on conflict (channel_id, agent_id, thread_root_id) do update
    set session_id = excluded.session_id,
        connector_id = excluded.connector_id,
        reset_count = public.session_mappings.reset_count + case when coalesce(p_reset, false) then 1 else 0 end,
        last_reset_at = case when coalesce(p_reset, false) then now() else public.session_mappings.last_reset_at end
  returning * into sm;

  if coalesce(p_reset, false) and p_event_id is not null then
    select * into d from public.delivery_events where id = p_event_id and connector_id = c.id;
    if d.id is not null then
      -- The owner sees "it forgot the context" instead of silent amnesia.
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'processing', 'agent', d.attempt, 'session_reset', '{}'::jsonb);
    end if;
  end if;

  return to_jsonb(sm);
end;
$$;

create function public.hub_disconnect(p_token text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
begin
  update public.connectors
     set status = 'offline', self_status = null, disconnected_at = now()
   where id = c.id;
  perform private.hub_audit(c.workspace_id, 'connector', null, c.agent_id, c.id,
    'connector.disconnected', 'connector', c.id::text, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Owner: revoke a connector. Credentials stop working at once; undelivered
-- and in-flight events become Failed(revoked), never silently dropped.
-- ---------------------------------------------------------------------------
create function public.hub_revoke_connector(p_user_id uuid, p_connector_id uuid, p_reason text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors;
  n integer;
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
    jsonb_build_object('failed_events', n, 'reason', p_reason));

  return jsonb_build_object('connector_id', c.id, 'failed_events', n);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: service_role only.
-- ---------------------------------------------------------------------------
revoke all on function
  public.hub_sweep(),
  public.hub_bootstrap(uuid),
  public.hub_pair_start(text, text, jsonb, text),
  public.hub_pair_token(text),
  public.hub_pair_lookup(uuid, text),
  public.hub_pair_approve(uuid, text, uuid, text, text, uuid[]),
  public.hub_pair_cancel(uuid, text, text),
  public.hub_register(text, text, jsonb, boolean, boolean),
  public.hub_heartbeat(text, text, text),
  public.hub_poll(text, bigint, integer, boolean),
  public.hub_ack(text, bigint[]),
  public.hub_report_status(text, bigint, text, text, jsonb),
  public.hub_send_message(text, uuid, text, text, bigint, text),
  public.hub_upsert_session(text, uuid, text, boolean, bigint),
  public.hub_disconnect(text),
  public.hub_revoke_connector(uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.hub_sweep(),
  public.hub_bootstrap(uuid),
  public.hub_pair_start(text, text, jsonb, text),
  public.hub_pair_token(text),
  public.hub_pair_lookup(uuid, text),
  public.hub_pair_approve(uuid, text, uuid, text, text, uuid[]),
  public.hub_pair_cancel(uuid, text, text),
  public.hub_register(text, text, jsonb, boolean, boolean),
  public.hub_heartbeat(text, text, text),
  public.hub_poll(text, bigint, integer, boolean),
  public.hub_ack(text, bigint[]),
  public.hub_report_status(text, bigint, text, text, jsonb),
  public.hub_send_message(text, uuid, text, text, bigint, text),
  public.hub_upsert_session(text, uuid, text, boolean, bigint),
  public.hub_disconnect(text),
  public.hub_revoke_connector(uuid, uuid, text)
to service_role;

-- service_role calls the private helpers through the functions above.
grant usage on schema private to service_role;
grant execute on function
  private.hub_sha256(text), private.hub_random_token(text, integer),
  private.hub_user_code(), private.hub_norm_code(text),
  private.hub_state_rank(public.lifecycle_state),
  private.hub_log(uuid, uuid, uuid, bigint, uuid, public.lifecycle_state, public.lifecycle_component, integer, public.reason_code, jsonb),
  private.hub_audit(uuid, public.actor_kind, uuid, uuid, uuid, text, text, text, jsonb),
  private.hub_connector(text), private.hub_require_admin(uuid, uuid)
to service_role;

-- Realtime for the connector list on the web page.
alter publication supabase_realtime add table public.connectors;
