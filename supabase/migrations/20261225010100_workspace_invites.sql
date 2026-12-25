-- Links that let a person who has an account join someone else's workspace, as
-- a member with the channels picked for them, or as an admin. Not the codes of
-- 20261224150902_invite_codes: those let a person open a workspace of their own,
-- and joining one gives nobody that.
--
-- The token is shown once, to whoever makes the link; only its hash is kept.
-- As with the codes, a refusal is an answer and not an exception, or the record
-- of the attempt would be rolled back with it.

create table private.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  token_hash text not null unique,
  role public.workspace_role not null check (role in ('admin', 'member')),
  max_uses integer not null check (max_uses between 1 and 100),
  uses integer not null default 0 check (uses between 0 and max_uses),
  expires_at timestamptz not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null
);
create index workspace_invites_workspace_idx on private.workspace_invites (workspace_id, created_at desc);
create index workspace_invites_created_by_idx on private.workspace_invites (created_by);
create index workspace_invites_revoked_by_idx on private.workspace_invites (revoked_by);

create table private.workspace_invite_channels (
  invite_id uuid not null references private.workspace_invites (id) on delete cascade,
  channel_id uuid not null references public.channels (id) on delete cascade,
  primary key (invite_id, channel_id)
);
create index workspace_invite_channels_channel_idx on private.workspace_invite_channels (channel_id);

create table private.workspace_invite_uses (
  id bigint generated always as identity primary key,
  invite_id uuid not null references private.workspace_invites (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  joined_at timestamptz not null default now()
);
create index workspace_invite_uses_invite_idx on private.workspace_invite_uses (invite_id);
create index workspace_invite_uses_user_idx on private.workspace_invite_uses (user_id);

create table private.workspace_invite_attempts (
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index workspace_invite_attempts_user_idx on private.workspace_invite_attempts (user_id, at);

-- When someone was removed or left: a link from before that does not let them
-- back in.
create table private.workspace_departures (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  left_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_departures_user_idx on private.workspace_departures (user_id);

revoke all on private.workspace_invites, private.workspace_invite_channels, private.workspace_invite_uses,
  private.workspace_invite_attempts, private.workspace_departures
from public, anon, authenticated;
grant select, insert, update on private.workspace_invites to service_role;
grant select, insert on private.workspace_invite_channels, private.workspace_invite_uses to service_role;
grant select, insert, delete on private.workspace_invite_attempts to service_role;
grant select on private.workspace_departures to service_role;

-- Nobody joins without saying yes: people come in through a link only.
drop policy workspace_members_insert on public.workspace_members;
drop policy workspace_members_insert_no_name on public.workspace_members;
revoke insert on public.workspace_members from authenticated;
revoke insert (workspace_id, user_id, role, display_name) on public.workspace_members from authenticated;

-- ---------------------------------------------------------------------------
-- Making, listing, taking back
-- ---------------------------------------------------------------------------
create function public.hub_workspace_invite_create(
  p_user_id uuid, p_workspace_id uuid, p_role text, p_channel_ids uuid[], p_max_uses integer, p_valid_days integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_role text := coalesce(p_role, 'member');
  uses integer := coalesce(p_max_uses, 1);
  days integer := coalesce(p_valid_days, 7);
  picked uuid[] := array(select distinct x from unnest(p_channel_ids) x where x is not null);
  tok text := private.hub_random_token('', 32);
  i private.workspace_invites;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  if v_role not in ('admin', 'member') then
    raise exception 'role must be admin or member' using errcode = '22023';
  elsif v_role = 'admin' and not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'only an owner can invite an admin' using errcode = '42501';
  elsif uses not between 1 and 100 then
    raise exception 'max_uses must be 1 to 100' using errcode = '22023';
  elsif days not between 1 and 30 then
    raise exception 'valid_days must be 1 to 30' using errcode = '22023';
  end if;
  if v_role = 'admin' then
    picked := '{}'; -- an admin sees every channel
  elsif cardinality(picked) = 0 then
    raise exception 'pick at least one channel' using errcode = '22023';
  elsif exists (select 1 from unnest(picked) x
                 where not exists (select 1 from public.channels c where c.id = x and c.workspace_id = p_workspace_id)) then
    raise exception 'channel not in workspace' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.workspace_invites.' || p_workspace_id::text));
  if (select count(*) from private.workspace_invites x
       where x.workspace_id = p_workspace_id and x.revoked_at is null and x.expires_at > now() and x.uses < x.max_uses) >= 50 then
    raise exception 'too many open invite links; take some back first' using errcode = '54000';
  end if;

  insert into private.workspace_invites (workspace_id, token_hash, role, max_uses, expires_at, created_by)
  values (p_workspace_id, private.hub_sha256(tok), v_role::public.workspace_role, uses, now() + make_interval(days => days), p_user_id)
  returning * into i;
  insert into private.workspace_invite_channels (invite_id, channel_id) select i.id, x from unnest(picked) x;
  perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
    'workspace_invite.created', 'workspace_invite', i.id::text,
    jsonb_build_object('role', i.role, 'channel_ids', to_jsonb(picked), 'max_uses', i.max_uses, 'expires_at', i.expires_at));
  return jsonb_build_object('id', i.id, 'token', tok, 'role', i.role, 'channel_ids', to_jsonb(picked),
                            'max_uses', i.max_uses, 'expires_at', i.expires_at);
end;
$$;

-- A link stops with whoever made it: they must still be allowed to invite
-- someone as this role.
create function private.workspace_invite_backed(i private.workspace_invites)
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_workspace_role(i.created_by, i.workspace_id,
           case when i.role = 'admin' then 'owner' else 'admin' end::public.workspace_role);
$$;

-- Without the tokens, which nobody can show again.
create function public.hub_workspace_invite_list(p_user_id uuid, p_workspace_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  return jsonb_build_object('invites', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'role', i.role, 'max_uses', i.max_uses, 'uses', i.uses, 'created_by', i.created_by,
             'created_at', i.created_at, 'expires_at', i.expires_at, 'revoked_at', i.revoked_at,
             'status', case when i.revoked_at is not null or not private.workspace_invite_backed(i) then 'revoked' when i.expires_at <= now() then 'expired'
                            when i.uses >= i.max_uses then 'used_up' else 'open' end,
             'channels', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.name), '[]'::jsonb)
                            from private.workspace_invite_channels ic join public.channels c on c.id = ic.channel_id
                           where ic.invite_id = i.id)) order by i.created_at desc), '[]'::jsonb)
      from (select * from private.workspace_invites where workspace_id = p_workspace_id
             order by created_at desc limit 100) i));
end;
$$;

create function public.hub_workspace_invite_revoke(p_user_id uuid, p_invite_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  i private.workspace_invites;
begin
  select * into i from private.workspace_invites where id = p_invite_id;
  if i.id is null or not private.has_workspace_role(p_user_id, i.workspace_id, 'member') then
    raise exception 'invite link not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, i.workspace_id);
  update private.workspace_invites set revoked_at = now(), revoked_by = p_user_id
   where id = i.id and revoked_at is null;
  if not found then
    return jsonb_build_object('id', i.id, 'changed', false);
  end if;
  perform private.hub_audit(i.workspace_id, 'human', p_user_id, null, null,
    'workspace_invite.revoked', 'workspace_invite', i.id::text, jsonb_build_object('role', i.role));
  return jsonb_build_object('id', i.id, 'changed', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Looking and joining
-- ---------------------------------------------------------------------------
-- 20 in 10 minutes for looking and joining together. The token can't be guessed;
-- this keeps one account from making the database look things up all day.
create function private.workspace_invite_attempt(p_user_id uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.workspace_invite.' || p_user_id::text));
  delete from private.workspace_invite_attempts where user_id = p_user_id and at < now() - interval '10 minutes';
  if (select count(*) from private.workspace_invite_attempts a where a.user_id = p_user_id) >= 20 then
    return false;
  end if;
  insert into private.workspace_invite_attempts (user_id) values (p_user_id);
  return true;
end;
$$;

-- ok, or why the person can't use the link.
create function private.workspace_invite_status(i private.workspace_invites, p_user_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when i.id is null then 'invalid'
    when private.has_workspace_role(p_user_id, i.workspace_id, 'member') then 'already_member'
    when i.revoked_at is not null
      or not private.workspace_invite_backed(i) then 'revoked'
    when exists (select 1 from private.workspace_departures d
                  where d.workspace_id = i.workspace_id and d.user_id = p_user_id and d.left_at >= i.created_at) then 'left'
    when i.expires_at <= now() then 'expired'
    when i.uses >= i.max_uses then 'used_up'
    else 'ok' end;
$$;

-- {status: ok | rate_limited | invalid | already_member | revoked | left | expired | used_up}
-- What it is an invitation to comes only with ok; already_member names the
-- workspace, which the person sees anyway.
create function public.hub_workspace_invite_look(p_user_id uuid, p_token text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  i private.workspace_invites;
  st text;
begin
  if not private.workspace_invite_attempt(p_user_id) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  select * into i from private.workspace_invites where token_hash = private.hub_sha256(coalesce(p_token, ''));
  st := private.workspace_invite_status(i, p_user_id);
  if st = 'already_member' then
    return jsonb_build_object('status', st, 'workspace_id', i.workspace_id);
  elsif st <> 'ok' then
    return jsonb_build_object('status', st);
  end if;
  return (select jsonb_build_object('status', 'ok', 'role', i.role, 'expires_at', i.expires_at,
      'workspace', jsonb_build_object('id', w.id, 'name', w.name),
      -- Someone without a name here is shown as in the audit log.
      'invited_by', coalesce(m.display_name, split_part(private.user_email(i.created_by), '@', 1)),
      'channels', (select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb)
                     from private.workspace_invite_channels ic join public.channels c on c.id = ic.channel_id
                    where ic.invite_id = i.id))
    from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id and m.user_id = i.created_by
   where w.id = i.workspace_id);
end;
$$;

create function public.hub_workspace_invite_accept(p_user_id uuid, p_token text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  i private.workspace_invites;
  st text;
  given uuid[];
begin
  if not private.workspace_invite_attempt(p_user_id) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  select * into i from private.workspace_invites where token_hash = private.hub_sha256(coalesce(p_token, ''));
  if i.id is null then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- As private.hub_require_admin: waits for a role change or removal in the
  -- workspace. Then the link itself, so that the last use goes to one person.
  perform 1 from public.workspaces w where w.id = i.workspace_id for share;
  select * into i from private.workspace_invites where id = i.id for update;
  st := private.workspace_invite_status(i, p_user_id);
  if st = 'already_member' then
    return jsonb_build_object('status', st, 'workspace_id', i.workspace_id);
  elsif st <> 'ok' then
    return jsonb_build_object('status', st);
  end if;

  begin
    insert into public.workspace_members (workspace_id, user_id, role) values (i.workspace_id, p_user_id, i.role);
  exception when unique_violation then -- another link, at the same moment
    return jsonb_build_object('status', 'already_member', 'workspace_id', i.workspace_id);
  end;
  with ch as ( -- locked: one that is being deleted is waited for and then left out
    select c.workspace_id, c.id
      from private.workspace_invite_channels ic join public.channels c on c.id = ic.channel_id
     where ic.invite_id = i.id
       for key share of c
  ), t as (
    insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by)
    select ch.workspace_id, ch.id, 'human', p_user_id, 'post', i.created_by from ch
    on conflict (channel_id, user_id) where kind = 'human' do nothing
    returning channel_id
  )
  select coalesce(array_agg(t.channel_id), '{}') into given from t;
  update private.workspace_invites set uses = uses + 1 where id = i.id;
  insert into private.workspace_invite_uses (invite_id, user_id) values (i.id, p_user_id);
  perform private.hub_audit(i.workspace_id, 'human', p_user_id, null, null,
    'member.joined', 'user', p_user_id::text,
    jsonb_build_object('invite_id', i.id, 'invited_by', i.created_by, 'role', i.role, 'channel_ids', to_jsonb(given)));
  return jsonb_build_object('status', 'ok', 'workspace_id', i.workspace_id, 'role', i.role);
end;
$$;

-- ---------------------------------------------------------------------------
-- Leaving, and who may make an admin
-- ---------------------------------------------------------------------------
-- A member's bot runs on their computer, so it leaves the channels they are not
-- in. Only someone who was an admin has bots here as a member.
create function private.bots_leave_with_owner(p_workspace_id uuid, p_user_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.channel_members b
   using public.agents a, public.workspace_members m
   where m.workspace_id = p_workspace_id and m.user_id = p_user_id and m.role = 'member'
     and a.workspace_id = m.workspace_id and a.created_by = m.user_id
     and b.workspace_id = a.workspace_id and b.kind = 'agent' and b.agent_id = a.id
     and not exists (select 1 from public.channel_members me
                      where me.channel_id = b.channel_id and me.kind = 'human' and me.user_id = m.user_id);
$$;
create function private.channel_member_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.bots_leave_with_owner(old.workspace_id, old.user_id);
  return null;
end;
$$;
create trigger channel_members_left
  after delete on public.channel_members
  for each row when (old.kind = 'human')
  execute function private.channel_member_left();

-- On the table, so that it holds however someone leaves. Links of someone who
-- may no longer invite are closed; workspace_invite_status refuses them anyway,
-- this makes the list say so.
create function private.member_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone uuid;
begin
  -- Not found: the workspace is being deleted.
  if not exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    return null;
  end if;
  if tg_op = 'DELETE' then
    insert into private.workspace_departures as d (workspace_id, user_id)
    select old.workspace_id, u.id from auth.users u where u.id = old.user_id -- unless the account goes too
    on conflict (workspace_id, user_id) do update set left_at = now();
  end if;
  for gone in
    update private.workspace_invites i set revoked_at = now()
     where i.workspace_id = old.workspace_id and i.created_by = old.user_id and i.revoked_at is null
       and i.expires_at > now() and i.uses < i.max_uses
       and not private.workspace_invite_backed(i)
    returning i.id
  loop
    perform private.hub_audit(old.workspace_id, 'system', null, null, null,
      'workspace_invite.revoked', 'workspace_invite', gone::text,
      jsonb_build_object('reason', 'creator_changed', 'created_by', old.user_id));
  end loop;
  perform private.bots_leave_with_owner(old.workspace_id, old.user_id);
  return null;
end;
$$;
create trigger workspace_members_changed
  after update of role or delete on public.workspace_members
  for each row execute function private.member_changed();

-- Which channels a member is in: exactly these. What they may do in one they
-- keep (post, only read, manage it) stays.
create function public.hub_set_member_channels(p_user_id uuid, p_workspace_id uuid, p_member_id uuid, p_channel_ids uuid[])
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  picked uuid[] := array(select distinct x from unnest(p_channel_ids) x where x is not null);
  added uuid[];
  removed uuid[];
begin
  if private.member_to_manage(p_user_id, p_workspace_id, p_member_id, false) <> 'member' then
    raise exception 'an owner or admin sees every channel' using errcode = '55000';
  elsif p_channel_ids is null then
    raise exception 'channel_ids must be a list' using errcode = '22023';
  elsif exists (select 1 from unnest(picked) x
                 where not exists (select 1 from public.channels c where c.id = x and c.workspace_id = p_workspace_id)) then
    raise exception 'channel not in workspace' using errcode = '22023';
  end if;
  with t as (
    delete from public.channel_members cm
     where cm.workspace_id = p_workspace_id and cm.kind = 'human' and cm.user_id = p_member_id
       and not cm.channel_id = any (picked)
    returning cm.channel_id
  )
  select coalesce(array_agg(t.channel_id), '{}') into removed from t;
  with t as (
    insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by)
    select p_workspace_id, x, 'human', p_member_id, 'post', p_user_id from unnest(picked) x
    on conflict (channel_id, user_id) where kind = 'human' do nothing
    returning channel_id
  )
  select coalesce(array_agg(t.channel_id), '{}') into added from t;
  if cardinality(added) + cardinality(removed) > 0 then
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'member.channels_changed', 'user', p_member_id::text,
      jsonb_build_object('added', to_jsonb(added), 'removed', to_jsonb(removed)));
  end if;
  return jsonb_build_object('user_id', p_member_id, 'added', to_jsonb(added), 'removed', to_jsonb(removed));
end;
$$;

-- ---------------------------------------------------------------------------
-- People without a workspace of their own
-- ---------------------------------------------------------------------------
-- The person's own workspace, made if they have none. The trigger
-- workspaces_need_invite still asks for a code.
create function public.hub_own_workspace(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
  general_id uuid;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));
  select * into ws from public.workspaces w where w.owner_id = p_user_id order by w.created_at limit 1;
  if ws.id is null then
    insert into public.workspaces (name, owner_id)
    values ('My Botdle', p_user_id)
    returning * into ws;
    insert into public.channels (workspace_id, name, topic, created_by)
    values (ws.id, 'general', 'Default channel', p_user_id)
    returning id into general_id;
    perform private.hub_audit(ws.id, 'human', p_user_id, null, null,
      'workspace.bootstrapped', 'workspace', ws.id::text, '{}'::jsonb);
    perform private.hosted_echo_add(p_user_id, ws.id, array[general_id]);
  end if;
  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

-- As before: any workspace the person is in, their own first; else a new one.
create or replace function public.hub_bootstrap(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));
  select w.* into ws
  from public.workspaces w
  join public.workspace_members m on m.workspace_id = w.id and m.user_id = p_user_id
  order by (m.role = 'owner') desc, w.created_at
  limit 1;
  if ws.id is null then
    return public.hub_own_workspace(p_user_id);
  end if;
  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

-- Where a bot that signs in over MCP goes: the person's own workspace, else the
-- first they manage. A member may not connect bots.
create function private.mcp_workspace(p_user_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  ws uuid;
begin
  select m.workspace_id into ws from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
   where m.user_id = p_user_id and private.role_at_least(m.role, 'admin')
   order by m.role, w.created_at limit 1;
  if ws is null and exists (select 1 from public.workspace_members m where m.user_id = p_user_id) then
    raise exception 'workspace_needed: you are only a member of other people''s workspaces; open your own on the Botdle web page, or ask to be made an admin, then sign in again'
      using errcode = '42501';
  end if;
  return coalesce(ws, (public.hub_own_workspace(p_user_id)->'workspace'->>'id')::uuid);
end;
$$;

revoke all on function
  public.hub_workspace_invite_create(uuid, uuid, text, uuid[], integer, integer), public.hub_workspace_invite_list(uuid, uuid),
  public.hub_workspace_invite_revoke(uuid, uuid), private.workspace_invite_attempt(uuid),
  private.workspace_invite_backed(private.workspace_invites),
  private.workspace_invite_status(private.workspace_invites, uuid), public.hub_workspace_invite_look(uuid, text),
  public.hub_workspace_invite_accept(uuid, text), private.member_changed(),
  private.bots_leave_with_owner(uuid, uuid), private.channel_member_left(),
  public.hub_set_member_channels(uuid, uuid, uuid, uuid[]), public.hub_own_workspace(uuid), private.mcp_workspace(uuid)
from public, anon, authenticated;
grant execute on function
  public.hub_workspace_invite_create(uuid, uuid, text, uuid[], integer, integer), public.hub_workspace_invite_list(uuid, uuid),
  public.hub_workspace_invite_revoke(uuid, uuid), private.workspace_invite_attempt(uuid),
  private.workspace_invite_backed(private.workspace_invites),
  private.workspace_invite_status(private.workspace_invites, uuid), public.hub_workspace_invite_look(uuid, text),
  public.hub_workspace_invite_accept(uuid, text),
  public.hub_set_member_channels(uuid, uuid, uuid, uuid[]), public.hub_own_workspace(uuid), private.mcp_workspace(uuid)
to service_role;

-- Edits the functions as they are now, as in 20261224061004_bot_permissions. It
-- stops with an error if a line it looks for is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('public.hub_set_member_role(uuid, uuid, uuid, text)'::regprocedure,
       $a$  if old_role::text <> p_role then$a$,
       $b$  if p_role = 'admin' and old_role <> 'admin' and not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'only an owner can make someone an admin' using errcode = '42501';
  end if;
  if old_role::text <> p_role then$b$),
      ('private.mcp_token_for(uuid, uuid, uuid)'::regprocedure,
       $a$ws := ((public.hub_bootstrap(p_user_id))->'workspace'->>'id')::uuid;$a$,
       $b$ws := private.mcp_workspace(p_user_id);$b$),
      -- The old name only where it was, and while the bot is still theirs.
      ('private.mcp_token_for(uuid, uuid, uuid)'::regprocedure,
       $a$     where c.id = m.connector_id;
  end if;$a$,
       $b$     where c.id = m.connector_id and c.workspace_id = ws and private.bot_owner(a.id) = p_user_id;
  end if;$b$),
      -- The built-in bot has one handle: whoever adds it again after a revoke owns it,
      -- unless someone's own computer goes by that handle now.
      ('private.hosted_echo_add(uuid, uuid, uuid[])'::regprocedure,
       $a$  ps := public.hub_pair_start($a$,
       $b$  update public.agents a set created_by = p_user_id -- hub_pair_approve would refuse another's
   where a.workspace_id = p_workspace_id and a.handle = 'echo'
     and exists (select 1 from public.connectors c join private.hosted_connectors h on h.connector_id = c.id
                  where c.agent_id = a.id)
     and not exists (select 1 from public.connectors c where c.agent_id = a.id and c.status <> 'revoked');
  ps := public.hub_pair_start($b$),
      -- Its computer would take orders from the bot's owner, and not from who
      -- connected it.
      ('public.hub_pair_approve(uuid, text, uuid, text, text, uuid[])'::regprocedure,
       $a$  else
    update public.agents
       set archived_at = null,$a$,
       $b$  elsif private.bot_owner(ag.id) is distinct from p_user_id then
    raise exception 'bot_taken: @% belongs to someone else in this workspace; pick another handle', v_handle using errcode = '55000';
  else
    -- Who takes over the bot of someone who left keeps it, also when they return.
    update public.agents
       set archived_at = null, created_by = p_user_id,$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot add the workspace invites', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
