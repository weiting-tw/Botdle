-- A connect code (or an approved pairing code) can be exchanged once.
--
-- Before: asking pair/token again within 10 minutes of the exchange revoked
-- the token that code issued and handed out a new one
-- (20261221132059_pair_token_reissue). Connect codes get pasted into chats
-- and agent prompts, so anyone who saw one in that window could take the bot
-- over and cut the real machine off. Now a second exchange fails with
-- SQLSTATE 55000 (HTTP 409 from the `api` function) and the token from the
-- first exchange keeps working. A machine that lost the answer needs a new
-- code from the web page.
--
-- The code is claimed with one conditional UPDATE (no read first): of two
-- concurrent exchanges, the second waits for the first one's row lock, then
-- finds the row no longer 'approved' and fails. Expiry is unchanged: 5
-- minutes to approve, 30 minutes from approval to exchange.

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
  -- Claim the code: approved and still inside its window. This takes the
  -- row lock; status becomes 'consumed' below, in the same transaction (it
  -- needs the connector id first), so a concurrent exchange that waited for
  -- the lock no longer matches status = 'approved'.
  update public.pairing_codes
     set consumed_at = now()
   where device_code_hash = private.hub_sha256(coalesce(p_device_code, ''))
     and status = 'approved'
     and greatest(expires_at, coalesce(approved_at, expires_at) + interval '30 minutes') >= now()
  returning * into pc;

  if pc.id is null then
    -- Nothing claimed: say why.
    select * into pc from public.pairing_codes
     where device_code_hash = private.hub_sha256(coalesce(p_device_code, ''));
    if pc.id is null then
      raise exception 'unknown device code' using errcode = 'P0002';
    elsif pc.status = 'consumed' then
      raise exception 'this code was already used: a code connects once. Make a new one on the web page'
        using errcode = '55000';
    elsif pc.status in ('expired', 'cancelled') then
      return jsonb_build_object('status', pc.status);
    elsif pc.status = 'pending' and pc.expires_at >= now()
       or pc.status = 'approved'
          and greatest(pc.expires_at, coalesce(pc.approved_at, pc.expires_at) + interval '30 minutes') >= now() then
      -- Not approved yet (or approved just after the claim looked): ask again.
      return jsonb_build_object('status', 'authorization_pending');
    end if;
    -- Pending past its 5 minutes, or approved and not exchanged within 30.
    update public.pairing_codes set status = 'expired' where id = pc.id and status = pc.status;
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
     set status = 'consumed', connector_id = conn.id, credential_id = cred_id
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
