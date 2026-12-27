CREATE OR REPLACE FUNCTION private.mcp_token_for(p_user_id uuid, p_client_id uuid, p_session_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  ws := private.mcp_workspace_for(p_user_id, p_client_id, prev.workspace_id);
  -- No new bot goes into a paused channel: then it starts in none, and people add it.
  select id into gen from public.channels where workspace_id = ws and name = 'general' and paused_at is null;

  if m.connector_id is not null then
    select a.handle into v_handle from public.connectors c join public.agents a on a.id = c.agent_id
     where c.id = m.connector_id and c.workspace_id = ws and private.bot_owner(a.id) = p_user_id;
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
