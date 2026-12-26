-- One person can have several workspaces of their own, up to a number in
-- private.workspace_settings, and sees all of theirs, with news or not, in one call.
--
--   private.workspaces_max_owned   the limit, on the table: signed-in people may insert a
--                                  workspace themselves (workspaces_insert)
--   hub_create_workspace           one more, with #general and @echo; the same request again
--                                  gives the same one
--   my_workspaces, workspace_seen  called by the web page itself
--
-- hub_own_workspace answers as before; what it makes is now made by private.workspace_make.
-- Plans go by person, not by workspace (20261224150752_plans_and_limits), so more workspaces
-- give nobody more units or bot messages: supabase/tests/many_workspaces.sql.
--
-- Apply it before deploying the `api` function, and that before publishing the web page.
-- To change the limit: update private.workspace_settings set max_owned = 10;

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's request. Then apply it again.
set local lock_timeout = '800ms';

create table private.workspace_settings (
  only_row boolean primary key default true check (only_row),
  -- Workspaces of their own a person can have. Who has more keeps them, and gets no further one.
  max_owned integer not null default 5 check (max_owned > 0)
);
insert into private.workspace_settings default values;

-- Which request made a workspace. Goes with the workspace, and so with the account.
create table private.workspace_requests (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  request_id uuid not null,
  unique (user_id, request_id)
);

-- When a person last had a workspace open. No row: when they joined it.
create table private.workspace_visits (
  workspace_id uuid not null,
  user_id uuid not null,
  seen_at timestamptz not null,
  primary key (workspace_id, user_id),
  foreign key (workspace_id, user_id) references public.workspace_members (workspace_id, user_id) on delete cascade
);
-- What was there before this counts as seen.
insert into private.workspace_visits (workspace_id, user_id, seen_at)
select m.workspace_id, m.user_id, now() from public.workspace_members m;

alter table private.workspace_settings enable row level security;
alter table private.workspace_requests enable row level security;
alter table private.workspace_visits enable row level security;
revoke all on private.workspace_settings, private.workspace_requests, private.workspace_visits
  from public, anon, authenticated, service_role;
grant select, insert on private.workspace_requests to service_role;

-- ---------------------------------------------------------------------------
-- 1. How many
-- ---------------------------------------------------------------------------
-- One at a time per person, or two made at once would not count each other. The lock is the
-- one hub_own_workspace takes.
create function private.workspaces_max_owned()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  most integer;
begin
  -- Someone else's workspace is refused by its policy; don't answer more than that here.
  if new.owner_id <> coalesce(auth.uid(), new.owner_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || new.owner_id::text));
  select s.max_owned into strict most from private.workspace_settings s;
  if (select count(*) from public.workspaces w where w.owner_id = new.owner_id) >= most then
    raise exception 'workspace_limit: at most % workspaces of your own', most using errcode = '54000';
  end if;
  return new;
end;
$$;
create trigger workspaces_max_owned
  before insert on public.workspaces
  for each row execute function private.workspaces_max_owned();

-- ---------------------------------------------------------------------------
-- 2. Making one
-- ---------------------------------------------------------------------------
-- With #general and the built-in @echo. The caller holds the person's lock.
create function private.workspace_make(p_user_id uuid, p_name text)
returns public.workspaces
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
  general_id uuid;
begin
  insert into public.workspaces (name, owner_id) values (p_name, p_user_id) returning * into ws;
  insert into public.channels (workspace_id, name, topic, created_by)
  values (ws.id, 'general', 'Default channel', p_user_id)
  returning id into general_id;
  perform private.hub_audit(ws.id, 'human', p_user_id, null, null,
    'workspace.bootstrapped', 'workspace', ws.id::text, '{}'::jsonb);
  perform private.hosted_echo_add(p_user_id, ws.id, array[general_id]);
  return ws;
end;
$$;

-- As in 20261225210000_workspace_default_name, but for workspace_make.
create or replace function public.hub_own_workspace(p_user_id uuid, p_lang text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
  own_name text;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));
  select * into ws from public.workspaces w where w.owner_id = p_user_id order by w.created_at limit 1;
  if ws.id is null then
    select m.display_name into own_name from public.workspace_members m
     where m.user_id = p_user_id and m.display_name is not null
     order by m.created_at desc, m.workspace_id limit 1;
    ws := private.workspace_make(p_user_id,
      case when p_lang = 'zh-Hant' then coalesce(own_name || '的工作區', '我的工作區')
           else coalesce(own_name || '''s workspace', 'My workspace') end);
  end if;
  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

-- One more. p_request_id: the page makes it up once and sends it again when it got no answer.
-- The triggers on the table ask for the invite code and count.
create function public.hub_create_workspace(p_user_id uuid, p_name text, p_request_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
  name_ text := private.clean_name(p_name);
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  if p_request_id is null then
    raise exception 'request_id required' using errcode = '22023';
  end if;
  if name_ is null or char_length(name_) > 80 then
    raise exception 'a name takes 1 to 80 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));
  select w.* into ws from private.workspace_requests r join public.workspaces w on w.id = r.workspace_id
   where r.user_id = p_user_id and r.request_id = p_request_id;
  if ws.id is null then
    ws := private.workspace_make(p_user_id, name_);
    insert into private.workspace_requests (workspace_id, user_id, request_id) values (ws.id, p_user_id, p_request_id);
  end if;
  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

revoke all on function private.workspaces_max_owned(), private.workspace_make(uuid, text),
  public.hub_create_workspace(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function private.workspace_make(uuid, text), public.hub_create_workspace(uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Called by the web page itself
-- ---------------------------------------------------------------------------
-- The person is the one of the token, never an argument; not an OAuth client's token, and not
-- a device that is signed out (private.signed_in_now).

-- {max_owned, owned, workspaces: [{id, name, owner_id, mine, role, created_at, news}]}
-- news: someone else, or a bot, wrote in a channel the person can read since they last saw the
-- workspace. Not in an archived channel, and not what the system says.
create function public.my_workspaces()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  return jsonb_build_object(
    'max_owned', (select s.max_owned from private.workspace_settings s),
    'owned', (select count(*) from public.workspaces w where w.owner_id = me),
    'workspaces', (
      select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'owner_id', w.owner_id, 'mine', w.owner_id = me,
                                                   'role', m.role, 'created_at', w.created_at, 'news', n.news)
                                order by w.owner_id = me desc, w.created_at, w.id), '[]'::jsonb)
        from public.workspace_members m
        join public.workspaces w on w.id = m.workspace_id
        left join private.workspace_visits v on v.workspace_id = m.workspace_id and v.user_id = m.user_id
        cross join lateral (select exists (
          select 1 from public.channels c
           where c.workspace_id = w.id and c.archived_at is null and private.can_read_channel(c.id)
             and exists (select 1 from public.messages x
                          where x.channel_id = c.id and x.created_at > coalesce(v.seen_at, m.created_at)
                            and x.sender_kind <> 'system' and x.sender_user_id is distinct from me
                          offset 0)) as news) n  -- offset 0: by the index, channel for channel. Made into a join, it could read every message
       where m.user_id = me));
end;
$$;

create function public.workspace_seen(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  -- Being removed from it at this moment waits, or is seen here.
  perform 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.user_id = me for key share;
  if not found then
    raise exception 'no such workspace' using errcode = '42501';
  end if;
  insert into private.workspace_visits as v (workspace_id, user_id, seen_at) values (p_workspace_id, me, now())
  on conflict (workspace_id, user_id) do update set seen_at = greatest(v.seen_at, excluded.seen_at);
end;
$$;

revoke all on function public.my_workspaces(), public.workspace_seen(uuid) from public, anon, authenticated, service_role;
grant execute on function public.my_workspaces(), public.workspace_seen(uuid) to authenticated;
