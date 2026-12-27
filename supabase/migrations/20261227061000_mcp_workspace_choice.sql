-- Someone may have several workspaces. Which one an AI assistant that signs in
-- goes into is their choice on the page where they allow it, no longer silently
-- the oldest. The bot itself is still made on the assistant's first call
-- (private.mcp_token_for), so the choice is kept until then, and after it for
-- when the bot was revoked and the assistant signs in again.
--
-- workspace_id is emptied, not the row deleted, when the workspace goes: that a
-- choice was made has to stay known, or the bot would land in the oldest one.
-- client_id has no foreign key, as in private.mcp_connectors.

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's request. Then apply it again.
set local lock_timeout = '800ms';

create table private.mcp_workspace_choices (
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null,
  workspace_id uuid references public.workspaces (id) on delete set null,
  chosen_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
create index mcp_workspace_choices_workspace_id_idx on private.mcp_workspace_choices (workspace_id);
alter table private.mcp_workspace_choices enable row level security;
revoke all on private.mcp_workspace_choices from public, anon, authenticated;

-- The bot that stands for this client, while it is connected: the one
-- private.mcp_token_for hands out. Null when there is none.
create function private.mcp_live_bot(p_user_id uuid, p_client_id uuid)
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

-- Where a new bot of this client goes: what the person chose; without a choice
-- (a page from before this) where its revoked bot was; else as before. A choice
-- that is no longer good is not replaced by a guess, not even where only one is
-- left: they never said that one. With none left, as for someone new.
create function private.mcp_workspace_for(p_user_id uuid, p_client_id uuid, p_before uuid)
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

-- For the page where a person allows an assistant. The client is named by its id,
-- or by the authorization the person is answering: when they allowed it before,
-- Auth goes on without asking and doesn't tell the page whom it is about.
-- problem: why no bot can be made for them, in the order private.mcp_workspace
-- would find it.
create function public.hub_mcp_workspaces(p_user_id uuid, p_client_id uuid, p_authorization_id text default null)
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

-- Written down before the person allows it. A bot that is connected stays where
-- it is: another choice would be a promise nobody keeps.
create function public.hub_mcp_choose_workspace(p_user_id uuid, p_client_id uuid, p_workspace_id uuid)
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

revoke all on function private.mcp_live_bot(uuid, uuid), private.mcp_workspace_for(uuid, uuid, uuid),
  public.hub_mcp_workspaces(uuid, uuid, text), public.hub_mcp_choose_workspace(uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function public.hub_mcp_workspaces(uuid, uuid, text), public.hub_mcp_choose_workspace(uuid, uuid, uuid) to service_role;

-- From supabase/db-functions/private.mcp_token_for.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.mcp_token_for(uuid,uuid,uuid)'::regprocedure) is distinct from 'beab63968131c69ca748b01fb1038a71' then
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

