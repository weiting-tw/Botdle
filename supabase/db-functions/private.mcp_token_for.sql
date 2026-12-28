CREATE OR REPLACE FUNCTION private.mcp_token_for(p_user_id uuid, p_client_id uuid, p_session_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m private.mcp_connectors;       -- the bot this assistant uses now
  r private.mcp_connectors;       -- the one it has in the workspace it goes to
  prev public.connectors;
  mine private.mcp_workspace_choices;
  latest private.mcp_workspace_choices;
  signed timestamptz;
  revoked timestamptz;
  since timestamptz;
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
  -- Nearly every call ends in the first round. What makes or changes a bot looks again, one at a time.
  for round in 1..2 loop
    if round = 2 then
      perform private.mcp_lock(p_user_id, p_client_id);
    end if;
    select * into m from private.mcp_connectors x where x.user_id = p_user_id and x.client_id = p_client_id and not x.away;
    select * into prev from public.connectors c where c.id = m.connector_id;
    -- After those two: when they went with a workspace, the sign-ins that don't count any more went with them.
    select s.created_at into signed from auth.sessions s where s.id = p_session_id and s.user_id = p_user_id;
    if p_session_id is not null and signed is null then
      raise exception 'this sign-in is over; sign in again from your MCP client' using errcode = '28000';
    end if;
    -- A sign-in from before the assistant changed workspace was for the other one. It must
    -- not read or write here without a word, nor bring the assistant back.
    -- Nor may one from before its connection was ended, once a later sign-in has made a new one.
    if m.signed_in_after is not null and (signed is null or signed < m.signed_in_after) then
      if exists (select 1 from public.connectors c where c.workspace_id = prev.workspace_id and c.revoked_at = m.signed_in_after) then
        raise exception 'this bot was revoked by its owner; sign in again from your MCP client to reconnect it' using errcode = '28000';
      end if;
      raise exception 'mcp_moved: this assistant now works in another workspace; sign in again from your MCP client' using errcode = '28000';
    end if;
    -- What the person chose for this sign-in: the last choice before it.
    select * into mine from private.mcp_workspace_choices x
     where x.user_id = p_user_id and x.client_id = p_client_id and x.chosen_at <= signed order by x.chosen_at desc limit 1;
    if prev.status <> 'revoked' and (mine.user_id is null or mine.workspace_id = prev.workspace_id) then
      tok := private.mcp_usable_token(m);
      if tok is not null then
        return jsonb_build_object('token', tok, 'created', false);
      end if;
    end if;
  end loop;

  -- The owner revoked this bot. The same OAuth sign-in (refreshed tokens keep
  -- their session) must not bring it back; a sign-in made after the revoke may.
  if prev.status = 'revoked' and (signed > prev.revoked_at) is not true then
    raise exception 'this bot was revoked by its owner; sign in again from your MCP client to reconnect it'
      using errcode = '28000';
  end if;
  -- They have chosen again since, for another sign-in: that one decides.
  select * into latest from private.mcp_workspace_choices x
   where x.user_id = p_user_id and x.client_id = p_client_id order by x.chosen_at desc limit 1;
  if latest.chosen_at is distinct from mine.chosen_at then
    raise exception 'mcp_moved: another workspace was chosen for this assistant since; sign in again from your MCP client' using errcode = '28000';
  end if;

  select c.client_name into cname from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null;
  if not found then
    raise exception 'unknown OAuth client' using errcode = '28000';
  end if;

  ws := private.mcp_workspace_for(p_user_id, p_client_id, prev.workspace_id);
  -- In the order of who deletes a workspace or a bot: those first, then what belongs to them.
  perform 1 from public.workspaces w where w.id in (ws, prev.workspace_id) order by w.id for key share;
  perform 1 from public.agents a where a.id in (select c.agent_id from private.mcp_connectors x join public.connectors c on c.id = x.connector_id
     where x.user_id = p_user_id and x.client_id = p_client_id and (c.workspace_id = ws or c.id = prev.id)) order by a.id for no key update;
  if prev.workspace_id <> ws then
    perform private.mcp_put_away(m);
  end if;
  -- The same for a bot it left there earlier and that was revoked meanwhile, and for one that is
  -- revoked just now: from here on that waits. In the order of revoke_connector, the token first.
  perform 1 from public.connector_credentials k where k.connector_id in (select x.connector_id from private.mcp_connectors x
     join public.connectors c on c.id = x.connector_id where x.user_id = p_user_id and x.client_id = p_client_id and c.workspace_id = ws) order by k.id for update;
  perform 1 from private.mcp_connectors x join public.connectors c on c.id = x.connector_id
   where x.user_id = p_user_id and x.client_id = p_client_id and c.workspace_id = ws order by c.id for no key update of c;
  select max(c.revoked_at) into revoked from private.mcp_connectors x join public.connectors c on c.id = x.connector_id
   where x.user_id = p_user_id and x.client_id = p_client_id and (c.workspace_id = ws or c.id = prev.id);
  if revoked is not null and (signed > revoked) is not true then
    raise exception 'this bot was revoked by its owner; sign in again from your MCP client to reconnect it'
      using errcode = '28000';
  end if;
  -- What ended the sign-ins before this one, here or where it comes from, goes along with the bot: the latest counts.
  since := greatest(m.signed_in_after, revoked, case when prev.workspace_id is distinct from ws then mine.chosen_at end);
  r := private.mcp_bot_in(p_user_id, p_client_id, ws);
  -- Everything before these is over for this assistant.
  delete from private.mcp_workspace_choices x where x.user_id = p_user_id and x.client_id = p_client_id and x.chosen_at < mine.chosen_at;
  -- It goes elsewhere when what was chosen is no good and they have no other: the next call has to find it there.
  update private.mcp_workspace_choices x set workspace_id = ws
   where x.user_id = p_user_id and x.client_id = p_client_id and x.chosen_at = mine.chosen_at and x.workspace_id is distinct from ws;

  -- It has been there before: the same bot, with its name, its channels and what waits for it.
  tok := private.mcp_usable_token(r);
  if tok is not null then
    update public.connector_credentials k set expires_at = null where k.connector_id = r.connector_id and k.token_hash = private.hub_sha256(tok);
    update private.mcp_connectors x set away = false, signed_in_after = since where x.connector_id = r.connector_id;
    perform public.hub_register(tok, 'botdle-mcp/1', '["mcp"]'::jsonb, false, false);
    return jsonb_build_object('token', tok, 'created', false);
  end if;

  -- No new bot goes into a paused channel: then it starts in none, and people add it.
  select id into gen from public.channels where workspace_id = ws and name = 'general' and paused_at is null;

  select a.handle into v_handle from public.connectors c join public.agents a on a.id = c.agent_id where c.id = r.connector_id;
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
  -- The new connection stands for the bot now. The old one's token leaves the Vault with its row.
  delete from private.mcp_connectors x using public.connectors c
   where x.user_id = p_user_id and x.client_id = p_client_id and c.id = x.connector_id and c.workspace_id = ws;
  insert into private.mcp_connectors (user_id, client_id, connector_id, secret_id, signed_in_after)
  values (p_user_id, p_client_id, (tk->>'connector_id')::uuid, sid, since);
  perform public.hub_register(tk->>'token', 'botdle-mcp/1', '["mcp"]'::jsonb, false, false);
  return jsonb_build_object('token', tk->>'token', 'created', true, 'handle', v_handle);
end;
$function$;
