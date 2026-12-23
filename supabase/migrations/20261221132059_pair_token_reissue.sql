-- Pairing survives a dropped response. If a proxy cuts the connection after
-- the hub issued the token, the connector asks again with the same device
-- code; within 10 minutes of the exchange the hub revokes the lost token and
-- issues a new one for the same connector (instead of "already_used").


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
    -- The connector may have lost the response (a proxy cut the connection
    -- after the hub had already issued the token). Whoever holds the device
    -- code may ask again for a short while: the old token is revoked and a
    -- new one issued for the same connector.
    select * into conn from public.connectors where id = pc.connector_id;
    if pc.consumed_at < now() - interval '10 minutes' or conn.id is null or conn.status = 'revoked' then
      return jsonb_build_object('status', 'already_used');
    end if;
    select * into ag from public.agents where id = conn.agent_id;
    update public.connector_credentials set revoked_at = now()
     where connector_id = conn.id and revoked_at is null;
    token := private.hub_random_token('bdl_', 32);
    insert into public.connector_credentials (connector_id, token_hash, token_prefix)
    values (conn.id, private.hub_sha256(token), left(token, 10));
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
