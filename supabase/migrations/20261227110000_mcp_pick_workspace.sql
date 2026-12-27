-- An AI assistant that signs in again can go to another workspace: the person picks it on
-- the page where they allow it, as they do the first time. An assistant still uses one bot at
-- a time. The one it leaves stays as it is (name, settings, channels, what waits for it), and
-- the assistant gets that same one when it comes back.
--
-- hub_mcp_choose_workspace only writes the choice down. The change is made whole or not at
-- all by the first call of a sign-in made after it (private.mcp_token_for); until then, and
-- when that is refused, everything is as it was. Sign-ins from before the change are refused
-- from then on (signed_in_after): what an old conversation or another device writes was meant
-- for the other workspace.
--
-- A bot left behind holds no connection and gives back its place in the plan, as one that is
-- offline does; coming back asks for a place again.
--
-- Changes one thing in the data: a choice that says another workspace than the one the bot in
-- use is in (section 5). Apply it before deploying mcp and api, and before publishing the web page,
-- which reads connectors.away_since.

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's request. Then apply it again.
set local lock_timeout = '800ms';

-- ---------------------------------------------------------------------------
-- 1. What is kept
-- ---------------------------------------------------------------------------
-- For the page: this bot's assistant works in another workspace since then. Which one is not said.
alter table public.connectors add column away_since timestamptz;

-- One row for each bot of an assistant, one of them in use.
alter table private.mcp_connectors
  add column away boolean not null default false,
  add column signed_in_after timestamptz,
  drop constraint mcp_connectors_pkey,
  add primary key (connector_id);
create unique index mcp_connectors_in_use_idx on private.mcp_connectors (user_id, client_id) where not away;
create index mcp_connectors_user_client_idx on private.mcp_connectors (user_id, client_id);

-- Every choice since the last change: which one a sign-in was made with is told by the time.
alter table private.mcp_workspace_choices
  drop constraint mcp_workspace_choices_pkey,
  add primary key (user_id, client_id, chosen_at);

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------
create function private.mcp_lock(p_user_id uuid, p_client_id uuid)
returns void
language sql
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('botdle.mcp.' || p_user_id || '.' || p_client_id, 0));
$$;

-- The bot this assistant has or left in a workspace, if it may take it up again: not a
-- deleted one, nor one that someone else has taken over. A revoked one only gives its name.
create function private.mcp_bot_in(p_user_id uuid, p_client_id uuid, p_workspace_id uuid)
returns private.mcp_connectors
language sql
stable
set search_path = ''
as $$
  select x from private.mcp_connectors x
    join public.connectors c on c.id = x.connector_id
    join public.agents a on a.id = c.agent_id
   where x.user_id = p_user_id and x.client_id = p_client_id and c.workspace_id = p_workspace_id
     and a.deleted_at is null and private.bot_owner(a.id) = p_user_id
   order by c.status = 'revoked', c.paired_at desc limit 1;
$$;

-- Its token, unless that or the bot was revoked.
create function private.mcp_usable_token(p_bot private.mcp_connectors)
returns text
language sql
stable
set search_path = ''
as $$
  select s.decrypted_secret from vault.decrypted_secrets s
    join public.connectors c on c.id = p_bot.connector_id and c.status <> 'revoked'
    join public.connector_credentials k on k.connector_id = c.id and k.revoked_at is null
     and k.token_hash = private.hub_sha256(s.decrypted_secret)
   where s.id = p_bot.secret_id;
$$;

-- The assistant leaves this bot. Its token stops working, also for a call on its way, and so do
-- its webhooks: what they bring would be answered from the other workspace. A program that
-- joined the same bot goes on, and then the bot is not away.
create function private.mcp_put_away(p_bot private.mcp_connectors)
returns void
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors;
begin
  update private.mcp_connectors x set away = true where x.connector_id = p_bot.connector_id;
  update public.connector_credentials k set expires_at = now()
    from vault.decrypted_secrets s
   where s.id = p_bot.secret_id and k.connector_id = p_bot.connector_id and k.token_hash = private.hub_sha256(s.decrypted_secret);
  select * into c from public.connectors x where x.id = p_bot.connector_id for update;
  delete from private.mcp_subscriptions x where x.connector_id = c.id;
  if c.status = 'revoked' or exists (select 1 from public.connector_credentials k
       where k.connector_id = c.id and k.revoked_at is null and (k.expires_at is null or k.expires_at > now())) then
    return;
  end if;
  update public.connectors x set away_since = now(), status = 'offline', self_status = null, disconnected_at = now() where x.id = c.id;
  perform private.hub_audit(c.workspace_id, 'connector', null, c.agent_id, c.id,
    'connector.disconnected', 'connector', c.id::text, '{"away": true}'::jsonb);
end;
$$;

-- Whoever connects as this bot has it back: the assistant, or a program that joined it.
create function private.connectors_back()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.away_since := null;
  return new;
end;
$$;
create trigger connectors_back
  before update of last_heartbeat_at on public.connectors
  for each row when (old.away_since is not null)
  execute function private.connectors_back();

-- As before, but only of the bot in use.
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
   where m.user_id = p_user_id and m.client_id = p_client_id and not m.away
     and exists (select 1 from vault.secrets s where s.id = m.secret_id)
     and private.has_workspace_role(p_user_id, w.id, 'member');
$$;

-- As before, by the latest choice.
create or replace function private.mcp_workspace_for(p_user_id uuid, p_client_id uuid, p_before uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  c private.mcp_workspace_choices;
begin
  select * into c from private.mcp_workspace_choices x where x.user_id = p_user_id and x.client_id = p_client_id
   order by x.chosen_at desc limit 1;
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

-- As before, but only the bot in use, and a sign-in from before the assistant changed
-- workspace can do nothing any more either.
create or replace function private.assistant_sign_ins(p_user_id uuid)
returns table (session_id uuid, client_id uuid, connector_id uuid, signed_in_at timestamptz, last_used_at timestamptz, use boolean)
language sql
stable
set search_path = ''
as $$
  select s.id, s.oauth_client_id, case when c.status <> 'revoked' then c.id end,
         s.created_at, greatest(s.refreshed_at at time zone 'utc', s.updated_at, s.created_at),
         (c.id is null or c.status <> 'revoked' or s.created_at > c.revoked_at)
           and (m.signed_in_after is null or s.created_at >= m.signed_in_after)
    from auth.sessions s
    left join private.mcp_connectors m on m.user_id = s.user_id and m.client_id = s.oauth_client_id and not m.away
    left join public.connectors c on c.id = m.connector_id
   where s.user_id = p_user_id and s.oauth_client_id is not null and (s.not_after is null or s.not_after > now());
$$;

-- ---------------------------------------------------------------------------
-- 3. For the page where a person allows an assistant
-- ---------------------------------------------------------------------------
-- As before, and with each workspace the name of the bot the assistant has or left there.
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
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'mine', w.owner_id = p_user_id,
           'handle', (select a.handle from public.connectors c join public.agents a on a.id = c.agent_id
                       where c.id = (private.mcp_bot_in(p_user_id, client, w.id)).connector_id)) order by m.role, w.created_at, w.id), '[]'::jsonb) into list
    from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
   where m.user_id = p_user_id and private.role_at_least(m.role, 'admin');
  live := private.mcp_live_bot(p_user_id, client);
  return jsonb_build_object(
    'client', jsonb_build_object('id', client, 'name', cname),
    'workspaces', list,
    'chosen', (select x.workspace_id from (select y.* from private.mcp_workspace_choices y
                where y.user_id = p_user_id and y.client_id = client order by y.chosen_at desc limit 1) x
                where x.workspace_id = (live->>'workspace_id')::uuid or private.has_workspace_role(p_user_id, x.workspace_id, 'admin')),
    'connected', live,
    'problem', case
      when live is not null or jsonb_array_length(list) > 0 then null
      when exists (select 1 from public.workspace_members m where m.user_id = p_user_id) then 'workspace_needed'
      when private.needs_invite(p_user_id) then 'invite_required'
    end);
end;
$$;

-- Written down before the person allows it; nothing changes yet. Where the bot is now it may
-- stay, also when they can no longer add one there.
create or replace function public.hub_mcp_choose_workspace(p_user_id uuid, p_client_id uuid, p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.mcp_lock(p_user_id, p_client_id);
  if p_workspace_id is null or p_workspace_id is distinct from (private.mcp_live_bot(p_user_id, p_client_id)->>'workspace_id')::uuid then
    perform private.hub_require_admin(p_user_id, p_workspace_id);
  end if;
  if not exists (select 1 from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null) then
    raise exception 'OAuth client not found' using errcode = 'P0002';
  end if;
  insert into private.mcp_workspace_choices (user_id, client_id, workspace_id, chosen_at)
  select p_user_id, p_client_id, p_workspace_id, clock_timestamp()
   where p_workspace_id is distinct from (select x.workspace_id from private.mcp_workspace_choices x
     where x.user_id = p_user_id and x.client_id = p_client_id order by x.chosen_at desc limit 1);
  return jsonb_build_object('workspace_id', p_workspace_id);
end;
$$;

revoke all on function private.mcp_lock(uuid, uuid), private.mcp_bot_in(uuid, uuid, uuid), private.mcp_usable_token(private.mcp_connectors),
  private.mcp_put_away(private.mcp_connectors), private.connectors_back()
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. The bot of a sign-in, and what bots are told
-- ---------------------------------------------------------------------------

-- From supabase/db-functions/private.channel_roster.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.channel_roster(uuid,uuid)'::regprocedure) is distinct from '35a4a97d90eba8bb70fbf0d3914c3a10' then
    raise exception 'private.channel_roster is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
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
             'replies', case when k.kind = 'none' or c.seen is null or c.away_since is not null then 'not_connected'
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

-- From supabase/db-functions/private.mcp_token_for.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.mcp_token_for(uuid,uuid,uuid)'::regprocedure) is distinct from 'ba19eab8755273537afce20014e71e0d' then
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
  m private.mcp_connectors;       -- the bot this assistant uses now
  r private.mcp_connectors;       -- the one it has in the workspace it goes to
  prev public.connectors;
  mine private.mcp_workspace_choices;
  latest private.mcp_workspace_choices;
  signed timestamptz;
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
  select s.created_at into signed from auth.sessions s where s.id = p_session_id and s.user_id = p_user_id;
  -- Nearly every call ends in the first round. What makes or changes a bot looks again, one at a time.
  for round in 1..2 loop
    if round = 2 then
      perform private.mcp_lock(p_user_id, p_client_id);
    end if;
    select * into m from private.mcp_connectors x where x.user_id = p_user_id and x.client_id = p_client_id and not x.away;
    select * into prev from public.connectors c where c.id = m.connector_id;
    -- A sign-in from before the assistant changed workspace was for the other one. It must
    -- not read or write here without a word, nor bring the assistant back.
    if m.signed_in_after is not null and (signed is null or signed < m.signed_in_after) then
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
  -- The same for a bot it left there earlier and that was revoked meanwhile.
  if exists (select 1 from private.mcp_connectors x join public.connectors c on c.id = x.connector_id
              where x.user_id = p_user_id and x.client_id = p_client_id and c.workspace_id = ws
                and c.status = 'revoked' and (signed > c.revoked_at) is not true) then
    raise exception 'this bot was revoked by its owner; sign in again from your MCP client to reconnect it'
      using errcode = '28000';
  end if;
  -- Also after a revoke: a sign-in from before it was for the workspace that bot was in.
  since := case when prev.workspace_id = ws then m.signed_in_after else greatest(mine.chosen_at, prev.revoked_at) end;
  r := private.mcp_bot_in(p_user_id, p_client_id, ws);
  if prev.workspace_id <> ws then
    perform private.mcp_put_away(m);
  end if;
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

-- From supabase/db-functions/public.hub_bot_channels.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_channels(text)'::regprocedure) is distinct from '1ad02b1b24880c4bf6fb74e5b268732a' then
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
    'workspace', (select jsonb_build_object('name', w.name) from public.workspaces w where w.id = c.workspace_id),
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

-- ---------------------------------------------------------------------------
-- 5. Choices from before that say something else than where the bot is
-- ---------------------------------------------------------------------------
-- When the chosen workspace was no good any more and the person had no other, the bot went into
-- one of their own, and the choice was left as it was. From now on it has to say where the bot
-- is, or an assistant that works would be told to choose. A choice whose bot is still to be
-- made (none yet, or a revoked one) stays: the next sign-in goes by it.
update private.mcp_workspace_choices x set workspace_id = c.workspace_id
  from private.mcp_connectors m join public.connectors c on c.id = m.connector_id
 where x.user_id = m.user_id and x.client_id = m.client_id and x.workspace_id is distinct from c.workspace_id
   and private.mcp_usable_token(m) is not null;
