-- A connect code for a bot that already exists joins its live connector.
--
-- Before: 「新增 bot」 with an existing handle made a second connector, so
-- every @mention was dispatched to both (and the one nobody polls kept a
-- message waiting forever). Now the code carries join_connector_id; the
-- exchange adds one more credential to that connector and leaves the bot's
-- other credentials working (e.g. a test bot's token kept in Vault while the
-- same bot also runs on a Mac). A retried exchange revokes only the token
-- that code issued.

alter table public.pairing_codes
  add column join_connector_id uuid references public.connectors (id) on delete set null,
  add column credential_id uuid references public.connector_credentials (id) on delete set null;
create index pairing_codes_join_connector_id_idx on public.pairing_codes (join_connector_id);
create index pairing_codes_credential_id_idx on public.pairing_codes (credential_id);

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
  cred_id uuid;
  joined boolean := false;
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
    -- The connector may have lost the response (a proxy cut the connection
    -- after the hub had already issued the token). Whoever holds the device
    -- code may ask again for a short while: the old token is revoked and a
    -- new one issued for the same connector.
    select * into conn from public.connectors where id = pc.connector_id;
    if pc.consumed_at < now() - interval '10 minutes' or conn.id is null or conn.status = 'revoked' then
      return jsonb_build_object('status', 'already_used');
    end if;
    select * into ag from public.agents where id = conn.agent_id;
    -- Revoke only the token this code issued: a code that joined an existing
    -- connector must not cut off the bot's other machines. (Codes from before
    -- credential_id was kept revoke all, as before.)
    update public.connector_credentials set revoked_at = now()
     where connector_id = conn.id and revoked_at is null
       and (pc.credential_id is null or id = pc.credential_id);
    token := private.hub_random_token('bdl_', 32);
    insert into public.connector_credentials (connector_id, token_hash, token_prefix)
    values (conn.id, private.hub_sha256(token), left(token, 10))
    returning id into cred_id;
    update public.pairing_codes set credential_id = cred_id where id = pc.id;
    perform private.hub_audit(conn.workspace_id, 'connector', null, ag.id, conn.id,
      'connector.token_reissued', 'connector', conn.id::text,
      jsonb_build_object('token_prefix', left(token, 10)));
    return jsonb_build_object(
      'status', 'ok', 'reissued', true,
      'token', token,
      'connector_id', conn.id,
      'workspace_id', conn.workspace_id,
      'agent', jsonb_build_object('id', ag.id, 'handle', ag.handle, 'display_name', ag.display_name));
  end if;

  -- approved
  if greatest(pc.expires_at, coalesce(pc.approved_at, pc.expires_at) + interval '30 minutes') < now() then
    update public.pairing_codes set status = 'expired' where id = pc.id;
    return jsonb_build_object('status', 'expired');
  end if;

  select * into ag from public.agents where id = pc.agent_id;
  caps := coalesce(pc.requested_capabilities, '[]'::jsonb);

  -- A connect code made for a bot that already has a live connector joins
  -- that connector (one more credential, the others keep working), so the
  -- bot gets each message once instead of once per machine.
  if pc.join_connector_id is not null then
    select * into conn from public.connectors c
     where c.id = pc.join_connector_id and c.agent_id = pc.agent_id and c.status <> 'revoked';
    joined := conn.id is not null;
  end if;
  if not joined then
    insert into public.connectors
      (workspace_id, agent_id, mode, version, capabilities,
       can_wake_session, supports_thread_sessions, paired_by)
    values
      (pc.workspace_id, pc.agent_id, coalesce(pc.requested_mode, 'polling'), pc.connector_version, caps,
       caps ? 'session_wake', caps ? 'thread_sessions', pc.approved_by)
    returning * into conn;
  end if;

  token := private.hub_random_token('bdl_', 32);
  insert into public.connector_credentials (connector_id, token_hash, token_prefix)
  values (conn.id, private.hub_sha256(token), left(token, 10))
  returning id into cred_id;

  update public.pairing_codes
     set status = 'consumed', connector_id = conn.id, consumed_at = now(), credential_id = cred_id
   where id = pc.id;

  perform private.hub_audit(pc.workspace_id, 'connector', null, ag.id, conn.id,
    case when joined then 'connector.credential_added' else 'connector.paired' end,
    'connector', conn.id::text,
    jsonb_build_object('approved_by', pc.approved_by, 'mode', conn.mode, 'token_prefix', left(token, 10),
                       'joined', joined));

  return jsonb_build_object(
    'status', 'ok',
    'joined', joined,
    'token', token,
    'connector_id', conn.id,
    'workspace_id', conn.workspace_id,
    'agent', jsonb_build_object('id', ag.id, 'handle', ag.handle, 'display_name', ag.display_name));
end;
$$;

create or replace function public.hub_connect_create(
  p_user_id uuid, p_workspace_id uuid, p_handle text, p_display_name text,
  p_channel_ids uuid[], p_capabilities jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  ps jsonb;
  ap jsonb;
  caps jsonb := coalesce(p_capabilities, '[]'::jsonb);
  v_join uuid;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  if jsonb_typeof(caps) <> 'array' then
    raise exception 'capabilities must be an array' using errcode = '22023';
  end if;
  ps := public.hub_pair_start(coalesce(nullif(trim(p_display_name), ''), p_handle), 'polling', caps, 'web-connect');
  ap := public.hub_pair_approve(p_user_id, ps->>'user_code', p_workspace_id, p_handle, p_display_name, p_channel_ids);
  -- A new code for the same bot replaces any earlier one not used yet.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where agent_id = (ap->'agent'->>'id')::uuid and status = 'approved'
     and device_code_hash <> private.hub_sha256(ps->>'device_code');
  -- An existing bot with a live connector: the new machine joins it.
  select c.id into v_join from public.connectors c
   where c.agent_id = (ap->'agent'->>'id')::uuid and c.status <> 'revoked'
   order by c.created_at limit 1;
  if v_join is not null then
    update public.pairing_codes set join_connector_id = v_join
     where device_code_hash = private.hub_sha256(ps->>'device_code');
  end if;
  return jsonb_build_object(
    'connect_code', ps->>'device_code',
    'joins_existing', v_join is not null,
    'agent', ap->'agent',
    'channels', ap->'channels',
    'expires_at', now() + interval '30 minutes');
end;
$$;
