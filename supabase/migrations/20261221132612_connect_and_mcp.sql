-- Two easier ways to connect a bot.
--
-- 1. Web-first connect: the owner creates the bot on the web page and gets a
--    one-time connect code for `botdle.py connect <code>`. Creating it is the
--    approval, so the machine exchanges the code once and is done (valid for
--    30 minutes after creation, single use, like an approved pairing code).
--
-- 2. Remote MCP: an MCP-capable agent signs in with Supabase Auth's OAuth 2.1
--    server (or sends a connector token as a header). The `mcp` Edge Function
--    turns each (user, OAuth client) into a normal Botdle connector whose
--    token lives only in Vault, and calls the same hub_* functions. MCP
--    agents are not woken on @mention: they read when they are run.
--
-- OAuth access tokens carry the user's full rights, so restrictive policies
-- keep OAuth clients out of the tables: they only reach Botdle through the
-- MCP function, as a bot.

-- ---------------------------------------------------------------------------
-- 1. Web-first connect
-- ---------------------------------------------------------------------------
create function public.hub_connect_create(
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
  return jsonb_build_object(
    'connect_code', ps->>'device_code',
    'agent', ap->'agent',
    'channels', ap->'channels',
    'expires_at', now() + interval '30 minutes');
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. MCP connectors
-- ---------------------------------------------------------------------------
create table private.mcp_connectors (
  user_id uuid not null,
  client_id uuid not null,
  connector_id uuid not null references public.connectors (id) on delete cascade,
  secret_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
alter table private.mcp_connectors enable row level security;
revoke all on private.mcp_connectors from public, anon, authenticated;

-- Token of the bot that stands for this OAuth client, created on first use:
-- a bot in the user's workspace, in #general only (the owner can add it to
-- more channels on the web page). Revoking it on the web page ends that
-- connector, but the client's next request (any request with a valid OAuth
-- token, not only a new sign-in) creates a new connector for the same bot.
create function private.mcp_token_for(p_user_id uuid, p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  m private.mcp_connectors;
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
  if m.connector_id is not null
     and exists (select 1 from public.connectors c where c.id = m.connector_id and c.status <> 'revoked') then
    select s.decrypted_secret into tok from vault.decrypted_secrets s where s.id = m.secret_id;
    if tok is not null then
      return jsonb_build_object('token', tok, 'created', false);
    end if;
  end if;

  select c.client_name into cname from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null;
  if not found then
    raise exception 'unknown OAuth client' using errcode = '28000';
  end if;

  ws := ((public.hub_bootstrap(p_user_id))->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';

  -- Same bot again if this client had one before; otherwise a fresh handle.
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
$$;
revoke all on function private.mcp_token_for(uuid, uuid) from public, anon, authenticated;

-- Thin wrapper the Edge Function can call through PostgREST (service role only).
create function public.hub_mcp_token_for(p_user_id uuid, p_client_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.mcp_token_for(p_user_id, p_client_id) $$;
revoke all on function public.hub_mcp_token_for(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hub_mcp_token_for(uuid, uuid) to service_role;

-- The bot's channels, with the other bots in each.
create function public.hub_bot_channels(p_token text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  me public.agents;
begin
  select * into me from public.agents where id = c.agent_id;
  return jsonb_build_object(
    'you', jsonb_build_object('handle', me.handle, 'display_name', me.display_name),
    'channels', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit,
        'bots', (select coalesce(jsonb_agg(a.handle order by a.handle), '[]'::jsonb)
                   from public.channel_members m2 join public.agents a on a.id = m2.agent_id
                  where m2.channel_id = ch.id and m2.kind = 'agent' and a.id <> me.id and a.archived_at is null))
        order by ch.name), '[]'::jsonb)
      from public.channel_members m join public.channels ch on ch.id = m.channel_id
      where m.agent_id = me.id and m.kind = 'agent'));
end;
$$;

-- Recent messages of one of the bot's channels, oldest first.
create function public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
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
             'text', r.body) order by r.created_at), '[]'::jsonb)
          from (select * from public.messages where channel_id = p_channel_id
                order by created_at desc limit lim) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$$;

revoke all on function public.hub_connect_create(uuid, uuid, text, text, uuid[], jsonb) from public, anon, authenticated;
revoke all on function public.hub_bot_channels(text) from public, anon, authenticated;
revoke all on function public.hub_bot_read(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.hub_connect_create(uuid, uuid, text, text, uuid[], jsonb) to service_role;
grant execute on function public.hub_bot_channels(text) to service_role;
grant execute on function public.hub_bot_read(text, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 3. OAuth client tokens never reach the tables directly
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['workspaces', 'workspace_members', 'channels', 'channel_members', 'agents',
                           'connectors', 'connector_credentials', 'pairing_codes', 'messages',
                           'delivery_events', 'message_state_log', 'session_mappings', 'approvals', 'audit_log']
  loop
    execute format(
      'create policy no_oauth_clients on public.%I as restrictive for all to authenticated
         using ((select auth.jwt() ->> ''client_id'') is null)
         with check ((select auth.jwt() ->> ''client_id'') is null)', t);
  end loop;
end;
$$;
