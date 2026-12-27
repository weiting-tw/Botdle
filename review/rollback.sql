-- Takes 20261227110000_mcp_pick_workspace back. First deploy the web page and mcp/api of before.
-- An assistant keeps the bot it uses now. A bot it left in another workspace is disconnected (its waiting
-- messages become failed), because the functions of before know one bot for each assistant.
set local lock_timeout = '800ms';
select private.revoke_connector(m.user_id, m.connector_id, 'workspace choice taken back', true)
  from private.mcp_connectors m join public.connectors c on c.id = m.connector_id where m.away and c.away_since is not null and c.status <> 'revoked';
delete from private.mcp_connectors where away;
drop trigger connectors_back on public.connectors;
drop function private.connectors_back(), private.mcp_put_away(private.mcp_connectors), private.mcp_usable_token(private.mcp_connectors),
  private.mcp_bot_in(uuid, uuid, uuid);
drop index private.mcp_connectors_in_use_idx, private.mcp_connectors_user_client_idx;
alter table private.mcp_connectors drop constraint mcp_connectors_pkey, drop column away, drop column signed_in_after, add primary key (user_id, client_id);
delete from private.mcp_workspace_choices x where exists (select 1 from private.mcp_workspace_choices y
  where y.user_id = x.user_id and y.client_id = x.client_id and y.chosen_at > x.chosen_at);
alter table private.mcp_workspace_choices drop constraint mcp_workspace_choices_pkey, add primary key (user_id, client_id);
alter table public.connectors drop column away_since;

create or replace function private.mcp_live_bot(p_user_id uuid, p_client_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('workspace_id', w.id, 'workspace_name', w.name, 'handle', a.handle, 'display_name', a.display_name)
    from private.mcp_connectors m
    join public.connectors c on c.id = m.connector_id and c.status <> 'revoked'
    join public.agents a on a.id = c.agent_id
    join public.workspaces w on w.id = c.workspace_id
   where m.user_id = p_user_id and m.client_id = p_client_id
     and exists (select 1 from vault.secrets s where s.id = m.secret_id)
     and private.has_workspace_role(p_user_id, w.id, 'member');
$$;

create or replace function private.mcp_workspace_for(p_user_id uuid, p_client_id uuid, p_before uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  c private.mcp_workspace_choices;
begin
  select * into c from private.mcp_workspace_choices x where x.user_id = p_user_id and x.client_id = p_client_id;
  if c.user_id is null then
    if private.has_workspace_role(p_user_id, p_before, 'admin') then
      return p_before;
    end if;
  elsif private.has_workspace_role(p_user_id, c.workspace_id, 'admin') then
    return c.workspace_id;
  elsif exists (select 1 from public.workspace_members m
                 where m.user_id = p_user_id and private.role_at_least(m.role, 'admin')) then
    raise exception 'workspace_choose: the workspace chosen for this assistant is gone, or its owner no longer lets you add bots there; sign in again from your MCP client and choose another'
      using errcode = '42501';
  end if;
  return private.mcp_workspace(p_user_id);
end;
$$;

create or replace function private.assistant_sign_ins(p_user_id uuid)
returns table (session_id uuid, client_id uuid, connector_id uuid, signed_in_at timestamptz, last_used_at timestamptz, use boolean)
language sql
stable
set search_path = ''
as $$
  select s.id, s.oauth_client_id, case when c.status <> 'revoked' then c.id end,
         s.created_at, greatest(s.refreshed_at at time zone 'utc', s.updated_at, s.created_at),
         c.id is null or c.status <> 'revoked' or s.created_at > c.revoked_at
    from auth.sessions s
    left join private.mcp_connectors m on m.user_id = s.user_id and m.client_id = s.oauth_client_id
    left join public.connectors c on c.id = m.connector_id
   where s.user_id = p_user_id and s.oauth_client_id is not null and (s.not_after is null or s.not_after > now());
$$;

create or replace function public.hub_mcp_workspaces(p_user_id uuid, p_client_id uuid, p_authorization_id text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  client uuid := p_client_id;
  cname text;
  list jsonb;
  live jsonb;
begin
  if client is null then
    select a.client_id into client from auth.oauth_authorizations a
     where a.authorization_id = p_authorization_id and a.user_id = p_user_id;
  end if;
  select c.client_name into cname from auth.oauth_clients c where c.id = client and c.deleted_at is null;
  if not found then
    raise exception 'OAuth client not found' using errcode = 'P0002';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'mine', w.owner_id = p_user_id) order by m.role, w.created_at, w.id), '[]'::jsonb) into list
    from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
   where m.user_id = p_user_id and private.role_at_least(m.role, 'admin');
  live := private.mcp_live_bot(p_user_id, client);
  return jsonb_build_object(
    'client', jsonb_build_object('id', client, 'name', cname),
    'workspaces', list,
    'chosen', (select x.workspace_id from private.mcp_workspace_choices x
                where x.user_id = p_user_id and x.client_id = client
                  and private.has_workspace_role(p_user_id, x.workspace_id, 'admin')),
    'connected', live,
    'problem', case
      when live is not null or jsonb_array_length(list) > 0 then null
      when exists (select 1 from public.workspace_members m where m.user_id = p_user_id) then 'workspace_needed'
      when private.needs_invite(p_user_id) then 'invite_required'
    end);
end;
$$;

create or replace function public.hub_mcp_choose_workspace(p_user_id uuid, p_client_id uuid, p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  live jsonb;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  if not exists (select 1 from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null) then
    raise exception 'OAuth client not found' using errcode = 'P0002';
  end if;
  live := private.mcp_live_bot(p_user_id, p_client_id);
  if (live->>'workspace_id')::uuid <> p_workspace_id then
    raise exception 'mcp_connected: this assistant already has a bot in another workspace; revoke it there first' using errcode = '55000';
  end if;
  insert into private.mcp_workspace_choices as x (user_id, client_id, workspace_id)
  values (p_user_id, p_client_id, p_workspace_id)
  on conflict (user_id, client_id) do update set workspace_id = excluded.workspace_id, chosen_at = now();
  return jsonb_build_object('workspace_id', p_workspace_id);
end;
$$;

CREATE OR REPLACE FUNCTION private.channel_roster(p_channel_id uuid, p_me uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'handle', a.handle, 'display_name', a.display_name,
           'you', a.id is not distinct from p_me,
           'online', exists (select 1 from public.connectors mc
                             where mc.agent_id = a.id and mc.status in ('connected', 'degraded')),
           'agent_id', a.id,
           'owner', private.hub_sender(a.workspace_id, 'human', private.bot_owner(a.id), null, null) - 'kind' - 'agent_handle',
           'connection', jsonb_build_object(
             'kind', k.kind,
             'replies', case when k.kind = 'none' or c.seen is null then 'not_connected'
                             when k.kind = 'mcp' then 'when_it_runs'
                             when k.kind = 'schedule' or (k.kind = 'connector' and c.observed_poll_interval_seconds > 60) then 'when_it_checks'
                             else 'at_once' end,
             'checks_every_seconds', c.observed_poll_interval_seconds),
           'last_seen_at', c.seen,
           'human_only', a.human_only,
           'audience', a.audience,
           'open_task_count', coalesce(o.n, 0),
           'open_tasks', coalesce(o.latest, '[]'::jsonb),
           -- A person's words, not checked by anyone.
           'duty', case when coalesce(cm.duty, a.duty) is not null then jsonb_build_object(
             'text', coalesce(cm.duty, a.duty), 'is_verified', false,
             'set_by', case when cm.duty is not null then 'workspace' else 'bot_owner' end) end)
         order by a.handle), '[]'::jsonb)
    from public.channel_members cm
    join public.agents a on a.id = cm.agent_id and a.archived_at is null
    left join lateral (
      select x.*, greatest(x.last_heartbeat_at, x.last_poll_at) as seen
        from public.connectors x
       where x.agent_id = a.id and x.status <> 'revoked'
       order by x.paired_at desc nulls last limit 1) c on true
    cross join lateral (
      select case when c.id is null then 'none'
                  when c.capabilities ? 'hosted' then 'hosted'
                  when exists (select 1 from private.mcp_subscriptions s
                               where s.connector_id = c.id and s.name = 'mention.created' and s.expires_at > now()
                                 and (s.channel_id is null or s.channel_id = cm.channel_id)) then 'mcp_webhook'
                  when c.capabilities ? 'mcp' then 'mcp'
                  when c.version is null or c.version ~ '^(botdle-py/|web-connect$)' then 'connector'
                  else 'schedule' end as kind) k
    -- Overdue ones count: nobody has done them yet.
    left join lateral (
      select max(t.total) as n,
             jsonb_agg(jsonb_build_object('state', t.state, 'due_at', t.due_at,
               -- Full-width, so that a bot that repeats it wakes nobody.
               'title', replace(left(regexp_replace(coalesce(private.task_spec(m)->>'goal', private.message_text(m)), '\s+', ' ', 'g'), 80), '@', '＠'))
               order by t.id desc) as latest
        from (select ta.*, count(*) over () as total from public.task_assignments ta
               where ta.workspace_id = a.workspace_id and ta.agent_id = a.id and ta.channel_id = cm.channel_id
                 and ta.state in ('open', 'timeout')
               order by ta.id desc limit 5) t
        join public.messages m on m.id = t.message_id) o on true
   where cm.channel_id = p_channel_id and cm.kind = 'agent'
     and (p_me is null or private.bot_in_channel(p_me, p_channel_id));
$function$;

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

drop function private.mcp_lock(uuid, uuid);
delete from supabase_migrations.schema_migrations where version = '20261227110000';
