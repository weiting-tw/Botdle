-- No bot comes into a channel that is paused, whoever adds it: a code for a new
-- bot, a pairing code, the built-in bot, someone who manages the channel, or a
-- bot that signs in by itself. Bots that are in it stay, and people are added
-- as before.
create function private.channel_members_paused()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.channels c where c.id = new.channel_id and c.paused_at is not null) then
    return new;
  end if;
  -- It is in the channel already, so this row changes nothing (`on conflict do
  -- nothing`): a new code for a bot names the channels it has.
  if exists (select 1 from public.channel_members m
              where m.channel_id = new.channel_id and m.kind = 'agent' and m.agent_id = new.agent_id) then
    return new;
  end if;
  -- Who may not add a bot here gets the row policy's own words: others would tell
  -- people who can't see the channel that it is paused. Refused here and not left
  -- to the policy, because hub functions write past it: a signed roster can take
  -- out the one who sends it before it brings the bots in.
  -- An agent with its owner's sign-in (client_id) adds no bots at all.
  if (select auth.role()) = 'authenticated'
     and ((select auth.jwt() ->> 'client_id') is not null or not coalesce(private.is_channel_manager(new.channel_id), false)) then
    raise exception 'new row violates row-level security policy for table "channel_members"' using errcode = '42501';
  end if;
  raise exception 'channel_paused: this channel is paused; no bot can be added to it until an owner or admin of the workspace resumes it'
    using errcode = '55000';
end;
$$;
revoke all on function private.channel_members_paused() from public, anon, authenticated;
create trigger channel_members_a_paused
  before insert on public.channel_members
  for each row when (new.kind = 'agent')
  execute function private.channel_members_paused();

-- An MCP agent goes into #general by itself when it signs in, not while that is
-- paused. And a bot is told which of its channels is paused.
-- From supabase/db-functions/private.mcp_token_for.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.mcp_token_for(uuid,uuid,uuid)'::regprocedure) is distinct from '12c30fc46c59c74471bffbe844b02ad7' then
    raise exception 'private.mcp_token_for is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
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

  ws := private.mcp_workspace(p_user_id);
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

-- From supabase/db-functions/public.hub_bot_channels.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_channels(text)'::regprocedure) is distinct from 'cb80992b7b42844186bc4e15103acdeb' then
    raise exception 'public.hub_bot_channels is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_bot_channels(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  me public.agents;
begin
  select * into me from public.agents where id = c.agent_id;
  return jsonb_build_object(
    'you', jsonb_build_object('handle', me.handle, 'display_name', me.display_name),
    'channels', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit, 'paused', ch.paused_at is not null,
        'permissions', private.bot_permissions(me.id, ch.id),
        'channel_context', private.channel_context(ch.id), 'roster', private.channel_roster(ch.id, me.id),
        'bots', (select coalesce(jsonb_agg(a.handle order by a.handle), '[]'::jsonb)
                   from public.channel_members m2 join public.agents a on a.id = m2.agent_id
                  where m2.channel_id = ch.id and m2.kind = 'agent' and a.id <> me.id and a.archived_at is null))
        order by ch.name), '[]'::jsonb)
      from public.channel_members m join public.channels ch on ch.id = m.channel_id
      where m.agent_id = me.id and m.kind = 'agent' and ch.archived_at is null));
end;
$function$;

