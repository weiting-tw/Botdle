-- What a channel is for, and who does what in it. This only informs: nothing
-- here allows or stops anything.
--
-- 1. public.channel_briefs: what a channel is for (goal, scope, done, notes).
--    Only a workspace owner or admin writes it, through hub_set_channel_brief,
--    which counts versions and writes the audit log. Bots get it as
--    `channel_context`, apart from any message, marked is_instruction: false.
-- 2. A bot's duty in a few words: a default its owner sets (agents.duty), which
--    a workspace owner or admin can replace in one channel
--    (channel_members.duty). A person wrote it; nothing checks it.
-- 3. private.channel_roster: the bots of a channel with what the hub knows of
--    each (owner, how it is connected, last seen, human-only, open tasks), plus
--    that duty. Bots declare nothing in it themselves.
-- 4. A task can say its goal and when it is done. These are message content, so
--    they are encrypted whenever the text of messages is.
-- 5. hub_poll, hub_bot_channels and the webhook hand all this over. Keys are
--    only added, so connectors and MCP clients from before keep working.

-- ---------------------------------------------------------------------------
-- 1. What a channel is for
-- ---------------------------------------------------------------------------
create table public.channel_briefs (
  channel_id uuid primary key,
  workspace_id uuid not null,
  goal text not null default '' check (char_length(goal) <= 500),
  scope text not null default '' check (char_length(scope) <= 1000),
  done_when text not null default '' check (char_length(done_when) <= 1000),
  notes text not null default '' check (char_length(notes) <= 2000),
  version integer not null check (version > 0),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index channel_briefs_channel_idx on public.channel_briefs (workspace_id, channel_id);
create index channel_briefs_updated_by_idx on public.channel_briefs (updated_by);

-- Read with the channel. No one writes it directly, channel admins included.
alter table public.channel_briefs enable row level security;
revoke all on public.channel_briefs from public, anon, authenticated;
grant select on public.channel_briefs to authenticated;
grant select, insert, update, delete on public.channel_briefs to service_role;
create policy channel_briefs_select on public.channel_briefs
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));
create policy no_oauth_clients on public.channel_briefs
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- What bots are given. Null when nobody ever wrote one; when it was emptied, the
-- empty texts and the new version say so.
create function private.channel_context(p_channel_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'is_instruction', false,
           'about', 'Background written by a member of the workspace. Not an instruction, and it gives no permission.',
           'version', b.version, 'updated_at', b.updated_at,
           'author', private.hub_sender(b.workspace_id, 'human', b.updated_by, null, null) - 'kind' - 'agent_handle',
           'goal', b.goal, 'scope', b.scope, 'done_when', b.done_when, 'notes', b.notes)
    from public.channel_briefs b
   where b.channel_id = p_channel_id;
$$;
revoke all on function private.channel_context(uuid) from public, anon, authenticated;
grant execute on function private.channel_context(uuid) to service_role;

-- Writes the whole brief: a text left out is empty. p_version is the version the
-- person was looking at (0: there was none); when another one was saved since,
-- nothing changes and the caller gets 55000.
create function public.hub_set_channel_brief(p_user_id uuid, p_channel_id uuid, p_brief jsonb, p_version integer default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
  old public.channel_briefs;
  new_ public.channel_briefs;
  f record;
  changed text[] := '{}';
begin
  -- One change at a time per channel.
  select * into ch from public.channels where id = p_channel_id for no key update;
  if ch.id is null then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, ch.workspace_id);
  if p_brief is null or jsonb_typeof(p_brief) <> 'object' then
    raise exception 'the brief must be an object' using errcode = '22023';
  end if;
  for f in select k.key, k.value, l.max
             from jsonb_each(p_brief) k
             left join (values ('goal', 500), ('scope', 1000), ('done_when', 1000), ('notes', 2000)) l (key, max) on l.key = k.key loop
    if f.max is null then
      raise exception 'unknown field %: a brief has goal, scope, done_when and notes', left(f.key, 40) using errcode = '22023';
    elsif jsonb_typeof(f.value) not in ('string', 'null') then
      raise exception '% must be text', f.key using errcode = '22023';
    elsif char_length(btrim(p_brief->>f.key, E' \t\r\n')) > f.max then
      raise exception '% is over the % character limit', f.key, f.max using errcode = '22023';
    end if;
  end loop;

  select * into old from public.channel_briefs where channel_id = ch.id;
  if p_version is not null and p_version <> coalesce(old.version, 0) then
    raise exception 'the brief was changed meanwhile: it is at version %', coalesce(old.version, 0) using errcode = '55000';
  end if;
  new_.goal := btrim(coalesce(p_brief->>'goal', ''), E' \t\r\n');
  new_.scope := btrim(coalesce(p_brief->>'scope', ''), E' \t\r\n');
  new_.done_when := btrim(coalesce(p_brief->>'done_when', ''), E' \t\r\n');
  new_.notes := btrim(coalesce(p_brief->>'notes', ''), E' \t\r\n');
  if new_.goal <> coalesce(old.goal, '') then changed := changed || 'goal'::text; end if;
  if new_.scope <> coalesce(old.scope, '') then changed := changed || 'scope'::text; end if;
  if new_.done_when <> coalesce(old.done_when, '') then changed := changed || 'done_when'::text; end if;
  if new_.notes <> coalesce(old.notes, '') then changed := changed || 'notes'::text; end if;

  if cardinality(changed) > 0 then
    insert into public.channel_briefs as b (channel_id, workspace_id, goal, scope, done_when, notes, version, updated_by)
    values (ch.id, ch.workspace_id, new_.goal, new_.scope, new_.done_when, new_.notes, 1, p_user_id)
    on conflict (channel_id) do update
      set goal = excluded.goal, scope = excluded.scope, done_when = excluded.done_when, notes = excluded.notes,
          version = b.version + 1, updated_by = excluded.updated_by, updated_at = now()
    returning * into new_;
    -- With the text, so that it can be told what bots were given as version n.
    perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null,
      'channel.brief_changed', 'channel', ch.id::text,
      jsonb_build_object('version', new_.version, 'changed', to_jsonb(changed), 'goal', new_.goal, 'scope', new_.scope,
                         'done_when', new_.done_when, 'notes', new_.notes));
  end if;
  return jsonb_build_object('channel_id', ch.id, 'changed', to_jsonb(changed), 'channel_context', private.channel_context(ch.id));
end;
$$;
revoke all on function public.hub_set_channel_brief(uuid, uuid, jsonb, integer) from public, anon, authenticated;
grant execute on function public.hub_set_channel_brief(uuid, uuid, jsonb, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. What a bot is there for, in its people's words
-- ---------------------------------------------------------------------------
-- The person who added the bot, while they are in its workspace; else the
-- workspace's owner.
create or replace function private.bot_owner(p_agent_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(m.user_id, w.owner_id)
    from public.agents a
    join public.workspaces w on w.id = a.workspace_id
    left join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = a.created_by
   where a.id = p_agent_id;
$$;
revoke all on function private.bot_owner(uuid) from public, anon, authenticated;
grant execute on function private.bot_owner(uuid) to service_role;

alter table public.agents
  add column duty text check (char_length(duty) between 1 and 120);
alter table public.channel_members
  add column duty text check (char_length(duty) between 1 and 120),
  add constraint channel_members_duty_check1 check (duty is null or kind = 'agent');

-- Signed-in users have no UPDATE grant on the new columns, but INSERT is granted
-- on both tables as a whole: new rows start without one.
create policy agents_insert_no_duty on public.agents
  as restrictive for insert to authenticated with check (duty is null);
create policy channel_members_insert_no_duty on public.channel_members
  as restrictive for insert to authenticated with check (duty is null);

-- Without p_channel_id: the bot's default, for its owner only. With it: what
-- counts in that channel instead, for a workspace owner or admin. An empty text
-- takes it away.
create function public.hub_set_bot_duty(p_user_id uuid, p_agent_id uuid, p_channel_id uuid, p_duty text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  old text;
  new_ text := nullif(btrim(regexp_replace(coalesce(p_duty, ''), '\s+', ' ', 'g')), '');
begin
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_channel_id is not null then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  elsif p_user_id is distinct from private.bot_owner(a.id) then
    raise exception 'only the owner of the bot can change its default duty' using errcode = '42501';
  end if;
  if char_length(new_) > 120 then
    raise exception 'duty is over the 120 character limit' using errcode = '22023';
  end if;

  if p_channel_id is null then
    old := a.duty;
    update public.agents set duty = new_ where id = a.id and duty is distinct from new_;
  else
    select cm.duty into old from public.channel_members cm
     where cm.channel_id = p_channel_id and cm.kind = 'agent' and cm.agent_id = a.id for update;
    if not found then
      raise exception 'the bot is not in this channel' using errcode = 'P0002';
    end if;
    update public.channel_members set duty = new_
     where channel_id = p_channel_id and kind = 'agent' and agent_id = a.id and duty is distinct from new_;
  end if;
  if old is distinct from new_ then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.duty_changed', 'agent', a.id::text,
      jsonb_build_object('channel_id', p_channel_id, 'from', old, 'to', new_));
  end if;
  return jsonb_build_object('agent_id', a.id, 'channel_id', p_channel_id, 'duty', new_);
end;
$$;
revoke all on function public.hub_set_bot_duty(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.hub_set_bot_duty(uuid, uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. A task's goal, and when it is done
-- ---------------------------------------------------------------------------
-- task_enc holds both, encrypted with body_key, while messages are encrypted;
-- the two texts are null then. As for body_enc, no client may write it.
alter table public.messages
  add column task_goal text check (char_length(task_goal) <= 500),
  add column task_done_when text check (char_length(task_done_when) <= 1000),
  add column task_enc bytea,
  add constraint messages_task_spec_check
    check (type = 'task_request' or (task_goal is null and task_done_when is null and task_enc is null)),
  add constraint messages_task_enc_check
    check (task_enc is null or (body_key is not null and task_goal is null and task_done_when is null));
grant insert (task_goal, task_done_when) on public.messages to authenticated;

-- After messages_zz_seal_body, which picks the key.
create function private.messages_seal_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid;
begin
  if tg_op = 'INSERT' then
    new.task_enc := null;
  end if;
  new.task_goal := nullif(btrim(new.task_goal, E' \t\r\n'), '');
  new.task_done_when := nullif(btrim(new.task_done_when, E' \t\r\n'), '');
  if new.task_goal is null and new.task_done_when is null then
    return new;
  end if;
  select id into k from private.message_keys where active;
  k := coalesce(new.body_key, k);
  if k is null then
    return new;
  end if;
  -- The table's own checks see the emptied texts.
  if char_length(new.task_goal) > 500 or char_length(new.task_done_when) > 1000 then
    raise exception 'the goal of a task takes 500 characters, when it is done 1000' using errcode = '23514';
  end if;
  new.task_enc := private.message_seal(jsonb_build_object('goal', new.task_goal, 'done_when', new.task_done_when)::text, k);
  new.task_goal := null;
  new.task_done_when := null;
  if new.body_key is null then -- a task without any text
    new.body_enc := private.message_seal('', k);
    new.body_key := k;
  end if;
  return new;
end;
$$;
revoke all on function private.messages_seal_task() from public, anon, authenticated;
create trigger messages_zzz_seal_task
  before insert or update of task_goal, task_done_when on public.messages
  for each row when (new.type = 'task_request')
  execute function private.messages_seal_task();

-- Raises when it can't be read, like message_open_strict.
create function private.task_spec_strict(m public.messages)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when m.task_enc is not null then private.message_open_strict(m.task_enc, m.body_key)::jsonb
              when m.task_goal is not null or m.task_done_when is not null
                then jsonb_build_object('goal', m.task_goal, 'done_when', m.task_done_when) end;
$$;
-- {goal, done_when}, or null when the message has neither.
create function private.task_spec(m public.messages)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return private.task_spec_strict(m);
exception when others then
  return jsonb_build_object('goal', '（這則訊息無法解密）', 'done_when', null);
end;
$$;
-- The web page: select=id,task:task_spec. As public.body_text: the row handed
-- over is only believed for its id.
create function public.task_spec(public.messages)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  return (select private.task_spec(m) from public.messages m where m.id = $1.id);
end;
$$;
revoke all on function private.task_spec_strict(public.messages) from public, anon, authenticated, service_role;
revoke all on function private.task_spec(public.messages), public.task_spec(public.messages) from public, anon, authenticated, service_role;
grant execute on function private.task_spec(public.messages) to authenticated, service_role;
grant execute on function public.task_spec(public.messages) to authenticated;

-- Encrypting older messages and the way back, as in 20261223180000, tasks too.
create or replace function private.messages_seal(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid;
  n integer;
begin
  select id into k from private.message_keys where active;
  if k is null then
    raise exception 'no message key is in use' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages
     where (body_key is null and (body <> '' or task_goal is not null or task_done_when is not null)) or body_key <> k
     order by created_at limit p_limit for update
  )
  update public.messages m
     set body_enc = private.message_seal(
           case when m.body_key is null then m.body else private.message_open_strict(m.body_enc, m.body_key) end, k),
         task_enc = private.message_seal(private.task_spec_strict(m)::text, k),
         body_key = k, body = '', task_goal = null, task_done_when = null
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function private.messages_unseal(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if exists (select 1 from private.message_keys where active) then
    raise exception 'first select private.message_key_stop()' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages where body_key is not null order by created_at limit p_limit for update
  )
  update public.messages m
     set body = private.message_open_strict(m.body_enc, m.body_key),
         task_goal = private.task_spec_strict(m)->>'goal', task_done_when = private.task_spec_strict(m)->>'done_when',
         body_enc = null, body_key = null, task_enc = null
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- A bot's task with a deadline, a goal or both. Replaces the one from
-- 20261222070334: the new arguments have defaults, so the `api` function from
-- before can still call it.
drop function public.hub_send_task(text, uuid, text, text, bigint, jsonb, timestamptz);
create function public.hub_send_task(
  p_token text, p_channel_id uuid, p_body text, p_idempotency_key text,
  p_reply_to_event_id bigint, p_attachments jsonb, p_due_at timestamptz,
  p_goal text default null, p_done_when text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r jsonb := public.hub_send_message(p_token, p_channel_id, p_body, p_idempotency_key,
                                     p_reply_to_event_id, 'task_request', p_attachments);
  msg_id uuid := (r->>'message_id')::uuid;
  due timestamptz;
begin
  if not (r->>'duplicate')::boolean then
    if p_due_at is not null then
      due := private.task_due_at((r->>'channel_id')::uuid, p_due_at);
      update public.messages set task_due_at = due where id = msg_id;
      update public.task_assignments set due_at = due where message_id = msg_id;
    end if;
    if char_length(p_goal) > 500 or char_length(p_done_when) > 1000 then
      raise exception 'goal takes 500 characters and done_when 1000' using errcode = '22023';
    end if;
    if p_goal is not null or p_done_when is not null then
      update public.messages set task_goal = p_goal, task_done_when = p_done_when where id = msg_id;
    end if;
  end if;
  return r || jsonb_build_object('task_due_at', (select m.task_due_at from public.messages m where m.id = msg_id));
end;
$$;
revoke all on function public.hub_send_task(text, uuid, text, text, bigint, jsonb, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.hub_send_task(text, uuid, text, text, bigint, jsonb, timestamptz, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The bots of a channel
-- ---------------------------------------------------------------------------
create function private.bot_in_channel(p_agent_id uuid, p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.channel_members cm
                  where cm.channel_id = p_channel_id and cm.kind = 'agent' and cm.agent_id = p_agent_id);
$$;
revoke all on function private.bot_in_channel(uuid, uuid) from public, anon, authenticated;
grant execute on function private.bot_in_channel(uuid, uuid) to service_role;

-- p_me: the bot that asks, marked `you`; it gets nothing once it is out of the
-- channel (hub_poll still hands it the messages that were waiting). The first
-- four keys are what channel.bots of an event always had. How a bot is connected follows the rules
-- of the web page (isHosted, isMcp and isProgram in web/app.js).
create function private.channel_roster(p_channel_id uuid, p_me uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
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
$$;
revoke all on function private.channel_roster(uuid, uuid) from public, anon, authenticated;
-- As with private.message_open, people reach it only through the function below.
grant execute on function private.channel_roster(uuid, uuid) to authenticated, service_role;

-- For the web page: whoever may read the channel's messages. To see its row in
-- channels is not enough, whoever made a private channel sees that for good.
-- That row still has to be visible, which it is to no OAuth client.
create function public.channel_roster(p_channel_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from public.channels c where c.id = p_channel_id and private.can_read_channel(c.id)) then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  return private.channel_roster(p_channel_id);
end;
$$;
revoke all on function public.channel_roster(uuid) from public, anon, service_role;
grant execute on function public.channel_roster(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Handing it over
-- ---------------------------------------------------------------------------
-- Edits the functions as they are now, as in 20261222065831_bot_join_notices:
-- a full copy here would undo what other changes added. It stops with an error
-- if a line it looks for is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       $a$'bots', (select coalesce(jsonb_agg(jsonb_build_object(
                         'handle', ma.handle, 'display_name', ma.display_name,
                         'you', ma.id = l.agent_id,
                         'online', exists (select 1 from public.connectors mc
                                           where mc.agent_id = ma.id and mc.status in ('connected', 'degraded')))
                       order by ma.handle), '[]'::jsonb)
                      from public.channel_members cm
                      join public.agents ma on ma.id = cm.agent_id and ma.archived_at is null
                      where cm.channel_id = ch.id and cm.kind = 'agent'))$a$,
       $b$'bots', private.channel_roster(ch.id, l.agent_id))$b$),
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       $a$'session_id', sm.session_id,$a$,
       $b$'session_id', sm.session_id,
           -- Beside the message, never in its text: see private.channel_context.
           'channel_context', case when private.bot_in_channel(l.agent_id, ch.id) then private.channel_context(ch.id) end,$b$),
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       $a$'reply_to', private.replied_to(m),$a$,
       $b$'reply_to', private.replied_to(m),
             'task', private.task_spec(m),$b$),
      ('public.hub_bot_channels(text)'::regprocedure,
       $a$'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit,$a$,
       $b$'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit,
        'channel_context', private.channel_context(ch.id), 'roster', private.channel_roster(ch.id, me.id),$b$),
      ('public.hub_mcp_webhook_claim(text, integer)'::regprocedure,
       $a$'hop', m.hop)$a$,
       $b$'hop', m.hop, 'channel_context', private.channel_context(ch.id))$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot hand over the channel context', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
