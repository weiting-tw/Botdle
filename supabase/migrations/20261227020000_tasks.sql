-- A task list: anything said in a channel can become a task, a bot takes it, a
-- person says when it is done.
--
--   open     nobody has it
--   doing    one bot has it, until claimed_until
--   blocked  that bot can't go on: why, and who it waits for (one person or bot)
--   review   the bot says it is done, or answered; a person looks
--   done     a person said so. No bot gets a task here
--
-- public.tasks alone says where a task stands. public.task_assignments stays the
-- record of which bot a message gave it to. Every change is in public.task_events.
--
-- Where tasks come from: a person adds a message (hub_task_add), or any
-- task_request is sent, whichever way. Of several bots in one the first in the
-- text has the task; the others get the message and may answer as before.
-- Giving a task to a bot is a task_request in the person's name, so bots of
-- today need no update. Taking a task gives a bot no right it did not have.
--
-- An answer of the bot that has the task, to the message that gave it:
--   text, task_result   the first one hands it in as "answered, please look"
--                 (handed_in = 'reply'): the programs of today send every answer to
--                 a task as task_result, "got it, working on it" too
--   task_result   of a bot that has used the task tools since it got the task, or
--                 whose program says that it knows tasks (connectors.capabilities
--                 has "tasks"): it is done (handed_in = 'result')
--   text          of a bot that has used the tools: progress
--   status        progress
-- When its time was over and nobody has the task since, the late answer of that bot
-- (text, task_result) hands it in too. Any other bot's answer, and one to an earlier
-- message, changes nothing.
--
-- Titles, names of goals, reasons and notes are stored as messages are: sealed
-- while a message key is in use, also when keys change (private.messages_seal).
--
-- Locks, always in this order: a bot's token, workspace, channel (share), delivery
-- events, task, its assignment, bots, connectors, other assignments. The changes that
-- follow from something else (a bot or person is gone) are made at the end of its
-- transaction, and skip tasks that are in use; hub_task_sweep, every minute, does those.
-- Revoking a bot and removing a member took the connector first, before the bot's token
-- and events: now they take the order of a bot's own call. What changes a bot (its name,
-- audience, duty, ...) took the bot first: now the workspace or its waiting events come
-- before it. The jobs of every minute don't wait for events and assignments in use: they
-- do those the next time.
--
-- Tasks from before are not brought over. Nothing here needs a deploy: apply it
-- before the functions and the page that use it. It takes locks that stop writing to
-- messages, members, channels and bots until it is through, which is quick; but it would
-- wait for a long transaction, and everyone else behind it. So it gives up after
-- 0.8 seconds: then nothing has changed, and it is run again. Apply the whole file in one
-- transaction, as `supabase db push` does: set local holds only inside one.
--
-- To go back, in this order:
-- 1. Put the api and mcp functions and the page back as they were before they used this.
-- 2. Take back 20261227021000_waiting_on_me (its file says how): it reads public.tasks.
-- 3. Drop the triggers messages_a_answer_task and messages_task_reply on public.messages,
--    tasks_clock on public.channels, tasks_bot_left and tasks_person_left on
--    public.channel_members, tasks_bot_revoked on public.connectors and
--    tasks_person_changed on public.workspace_members.
-- 4. Put these back as they were in the migrations before this one, before any table
--    goes: private.messages_task_open, messages_dispatch, messages_seal, messages_unseal,
--    message_key_drop, message_encryption_status, push_on_message, holds_work_of_others,
--    revoke_connector, icon_agent and plan_close_waiting; public.hub_send_task,
--    hub_delete_channel, hub_request_approval, hub_remove_member, hub_delete_account,
--    hub_resume_agent, hub_delete_agent, hub_set_bot_duty, hub_set_bot_permission,
--    hub_set_agent_face, hub_rename_agent, hub_set_bot_audience, hub_set_human_only,
--    hub_reassign_task, hub_sweep and hub_task_sweep.
-- 5. alter table public.task_assignments drop column task_id;
--    drop table public.task_events, public.tasks, public.goals cascade;
-- 6. Drop the functions made here.
-- Messages and assignments are not touched; the list, its goals and its record are lost.

set local lock_timeout = '800ms';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table public.goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  name text not null check (char_length(name) <= 80),
  name_enc bytea,
  text_key uuid references private.message_keys (id) on delete restrict,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (channel_id, id),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  check ((name_enc is null) = (text_key is null) and (name_enc is null) = (name <> ''))
);
create index goals_workspace_channel_idx on public.goals (workspace_id, channel_id);
create index goals_created_by_idx on public.goals (created_by);
create index goals_text_key_idx on public.goals (text_key) where text_key is not null;

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  goal_id uuid,
  -- One task per message, whoever adds it and however often.
  source_message_id uuid not null unique,
  title text not null check (char_length(title) <= 200),
  title_enc bytea,
  -- Someone wrote another title than the message or who added it gave: who, or null
  -- when their account is gone. The words a bot gets are theirs then.
  title_edited boolean not null default false,
  title_by_user_id uuid references auth.users (id) on delete set null,
  state text not null default 'open' check (state in ('open', 'doing', 'blocked', 'review', 'done')),
  agent_id uuid,
  -- The message that gave the task last, and the row of the bot that got it by
  -- that. Both stay when the bot loses the task: they say whom to ask next.
  message_id uuid,
  assignment_id bigint references public.task_assignments (id) on delete set null,
  claimed_until timestamptz,
  handed_in text check (handed_in in ('reply', 'result')),
  -- The bot took it by itself or reported on it, since it got it.
  used_tools boolean not null default false,
  reason text check (char_length(reason) <= 2000),
  reason_enc bytea,
  -- Of an open task: why nobody has it any more, or why its first bot never had it.
  reason_code public.reason_code,
  waiting_user_id uuid references auth.users (id) on delete set null,
  waiting_agent_id uuid,
  -- Who is asked to look at it. Never for long someone who can't read the channel.
  confirm_user_id uuid references auth.users (id) on delete set null,
  added_by_user_id uuid references auth.users (id) on delete set null,
  added_by_agent_id uuid,
  text_key uuid references private.message_keys (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  state_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (channel_id, goal_id) references public.goals (channel_id, id) on delete set null (goal_id),
  foreign key (channel_id, source_message_id) references public.messages (channel_id, id) on delete cascade,
  -- Written just before the message itself: see private.task_give.
  foreign key (channel_id, message_id) references public.messages (channel_id, id)
    on delete set null (message_id) deferrable initially deferred,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete set null (agent_id),
  foreign key (workspace_id, waiting_agent_id) references public.agents (workspace_id, id) on delete set null (waiting_agent_id),
  foreign key (workspace_id, added_by_agent_id) references public.agents (workspace_id, id) on delete set null (added_by_agent_id),
  constraint tasks_sealed_check check ((title_enc is null) = (title <> '') and (title_enc is null) = (text_key is null)),
  constraint tasks_holder_check check (case state when 'open' then agent_id is null
                                                  when 'doing' then agent_id is not null and claimed_until is not null
                                                  when 'blocked' then agent_id is not null else true end),
  constraint tasks_blocked_check check (case when state = 'blocked'
      then num_nonnulls(reason, reason_enc) = 1 and num_nonnulls(waiting_user_id, waiting_agent_id) = 1
      else num_nonnulls(reason, reason_enc, waiting_user_id, waiting_agent_id) = 0 end),
  constraint tasks_reason_code_check check (state = 'open' or reason_code is null),
  constraint tasks_review_check check (case state when 'review' then handed_in is not null
                                                     when 'done' then true else handed_in is null end)
);
-- An answer is matched to its task by this one.
create unique index tasks_message_idx on public.tasks (message_id) where message_id is not null;
-- The list: what is not done, and what was done lately, newest first.
create index tasks_active_idx on public.tasks (workspace_id, state_at desc) where state <> 'done';
create index tasks_done_idx on public.tasks (workspace_id, state_at desc) where state = 'done';
-- The every-minute job.
create index tasks_due_idx on public.tasks (claimed_until) where state = 'doing';
-- Foreign keys, and what a bot or person who left still has.
create index tasks_channel_idx on public.tasks (workspace_id, channel_id);
create index tasks_goal_idx on public.tasks (channel_id, goal_id) where goal_id is not null;
create index tasks_agent_idx on public.tasks (workspace_id, agent_id) where agent_id is not null;
create index tasks_assignment_idx on public.tasks (assignment_id) where assignment_id is not null;
create index tasks_waiting_user_idx on public.tasks (waiting_user_id) where waiting_user_id is not null;
create index tasks_waiting_agent_idx on public.tasks (workspace_id, waiting_agent_id) where waiting_agent_id is not null;
create index tasks_confirm_idx on public.tasks (confirm_user_id);
create index tasks_added_by_user_idx on public.tasks (added_by_user_id);
create index tasks_title_by_idx on public.tasks (title_by_user_id) where title_by_user_id is not null;
create index tasks_added_by_agent_idx on public.tasks (workspace_id, added_by_agent_id) where added_by_agent_id is not null;
create index tasks_text_key_idx on public.tasks (text_key) where text_key is not null;

create table public.task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.tasks (id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null check (kind in ('added', 'edited', 'given', 'claimed', 'progress', 'blocked', 'handed_in',
                                     'returned', 'done', 'expired', 'released', 'waiting_moved', 'confirm_moved')),
  from_state text,
  to_state text not null,
  -- Who did it: a person, a bot, or neither (the hub).
  by_user_id uuid references auth.users (id) on delete set null,
  by_agent_id uuid references public.agents (id) on delete set null,
  -- The bot it is about.
  agent_id uuid references public.agents (id) on delete set null,
  reason_code public.reason_code,
  note text check (char_length(note) <= 2000),
  note_enc bytea,
  text_key uuid references private.message_keys (id) on delete restrict,
  check ((note_enc is null) = (text_key is null) and num_nonnulls(note, note_enc) <= 1)
);
create index task_events_task_idx on public.task_events (task_id, id);
create index task_events_by_user_idx on public.task_events (by_user_id) where by_user_id is not null;
-- Also what a bot did in the last hour and day.
create index task_events_by_agent_idx on public.task_events (by_agent_id, at) where by_agent_id is not null;
create index task_events_agent_idx on public.task_events (agent_id, at) where agent_id is not null;
create index task_events_claimed_idx on public.task_events (by_agent_id) where kind = 'claimed';
create index task_events_text_key_idx on public.task_events (text_key) where text_key is not null;

alter table public.task_assignments
  add column task_id uuid references public.tasks (id) on delete set null;
create index task_assignments_task_idx on public.task_assignments (task_id, agent_id, id desc) where task_id is not null;

create trigger tasks_set_updated_at before update on public.tasks
  for each row execute function private.set_updated_at();
-- The hub functions refuse 🔒 channels with a reason of their own. This is for whatever does not ask.
create trigger tasks_a_e2e before insert on public.tasks
  for each row execute function private.not_in_e2e();
create trigger goals_a_e2e before insert on public.goals
  for each row execute function private.not_in_e2e();

-- ---------------------------------------------------------------------------
-- 2. Texts
-- ---------------------------------------------------------------------------
-- Writers set the plain column; nothing plain reaches the table or the write-ahead
-- log while a key is in use. As private.messages_seal_body: a missing key stops
-- the write. One key per row, so a new text takes the row's other one along.
create function private.tasks_seal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid := coalesce((select id from private.message_keys where active), new.text_key);
begin
  if k is null then
    return new;
  end if;
  -- The table's own checks see the emptied texts.
  if char_length(new.title) > 200 or char_length(new.reason) > 2000 then
    raise exception 'the title of a task takes 200 characters, a reason 2000' using errcode = '23514';
  end if;
  if new.title <> '' then
    new.title_enc := private.message_seal(new.title, k);
    new.title := '';
  elsif new.text_key <> k then
    new.title_enc := private.message_seal(private.message_open_strict(new.title_enc, new.text_key), k);
  end if;
  if new.reason is not null then
    new.reason_enc := private.message_seal(new.reason, k);
    new.reason := null;
  elsif new.reason_enc is not null and new.text_key <> k then
    new.reason_enc := private.message_seal(private.message_open_strict(new.reason_enc, new.text_key), k);
  end if;
  new.text_key := k;
  return new;
end;
$$;
create trigger tasks_zz_seal before insert or update of title, reason on public.tasks
  for each row when (new.title <> '' or new.reason is not null) execute function private.tasks_seal();

create function private.goals_seal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid := coalesce((select id from private.message_keys where active), new.text_key);
begin
  if k is not null then
    if char_length(new.name) > 80 then
      raise exception 'the name of a goal takes 80 characters' using errcode = '23514';
    end if;
    new.name_enc := private.message_seal(new.name, k);
    new.text_key := k;
    new.name := '';
  end if;
  return new;
end;
$$;
create trigger goals_zz_seal before insert or update of name on public.goals
  for each row when (new.name <> '') execute function private.goals_seal();

create function private.task_events_seal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid := (select id from private.message_keys where active);
begin
  if k is not null then
    if char_length(new.note) > 2000 then
      raise exception 'a note takes 2000 characters' using errcode = '23514';
    end if;
    new.note_enc := private.message_seal(new.note, k);
    new.text_key := k;
    new.note := null;
  end if;
  return new;
end;
$$;
create trigger task_events_zz_seal before insert or update of note on public.task_events
  for each row when (new.note is not null) execute function private.task_events_seal();

-- Append-only. What passes: rows going with their task, a person or bot that no
-- longer exists being emptied, and the same note under another key.
create function private.task_events_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  names text[] := array['by_user_id', 'by_agent_id', 'agent_id'];
  texts text[] := array['note', 'note_enc', 'text_key'];
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
  elsif pg_trigger_depth() > 1 then
    if to_jsonb(new) - names = to_jsonb(old) - names
       and (new.by_user_id is null or new.by_user_id = old.by_user_id)
       and (new.by_agent_id is null or new.by_agent_id = old.by_agent_id)
       and (new.agent_id is null or new.agent_id = old.agent_id) then
      return new;
    end if;
  elsif to_jsonb(new) - texts = to_jsonb(old) - texts
        and (case when old.text_key is null then old.note else private.message_open_strict(old.note_enc, old.text_key) end
             is not distinct from
             case when new.text_key is null then new.note else private.message_open_strict(new.note_enc, new.text_key) end) then
    return new;
  end if;
  raise exception 'task_events is append-only (% refused)', tg_op using errcode = 'insufficient_privilege';
end;
$$;
-- After the seal, whose result it compares.
create trigger task_events_zzz_append_only before update or delete on public.task_events
  for each row execute function private.task_events_append_only();

-- A bot's row or a person's account that goes for good empties the columns that
-- name it. The task then moves on instead of standing in the way.
create function private.tasks_row_gone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.agent_id is null then
    new.state := 'open';
    new.state_at := now();
    new.claimed_until := null;
    new.used_tools := false;
    new.waiting_user_id := null;
    new.waiting_agent_id := null;
    new.reason := null;
    new.reason_enc := null;
    new.reason_code := 'revoked';
  else
    new.waiting_user_id := (select w.owner_id from public.workspaces w where w.id = new.workspace_id);
    if new.waiting_user_id is null then -- the workspace is going too
      new.state := 'review';
      new.handed_in := 'reply';
      new.reason := null;
      new.reason_enc := null;
    end if;
  end if;
  return new;
end;
$$;
create trigger tasks_a_row_gone before update of agent_id, waiting_user_id, waiting_agent_id on public.tasks
  for each row when (new.state = old.state and new.state in ('doing', 'blocked')
                     and (new.agent_id is null
                          or (new.state = 'blocked' and new.waiting_user_id is null and new.waiting_agent_id is null)))
  execute function private.tasks_row_gone();

-- ---------------------------------------------------------------------------
-- 3. Who sees them
-- ---------------------------------------------------------------------------
-- Who reads the channel, while it is not archived.
create function private.can_read_tasks(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.can_read_channel(p_channel_id)
     and exists (select 1 from public.channels c where c.id = p_channel_id and c.archived_at is null);
$$;

alter table public.goals enable row level security;
alter table public.tasks enable row level security;
alter table public.task_events enable row level security;
revoke all on public.goals, public.tasks, public.task_events from public, anon, authenticated, service_role;
revoke all on sequence public.task_events_id_seq from public, anon, authenticated, service_role;
-- Not the texts: those come from task_list and task_history.
grant select (id, workspace_id, channel_id, created_by, created_at) on public.goals to authenticated;
grant select (id, workspace_id, channel_id, goal_id, source_message_id, state, agent_id, message_id, assignment_id, claimed_until,
              handed_in, used_tools, reason_code, waiting_user_id, waiting_agent_id, confirm_user_id, added_by_user_id, added_by_agent_id,
              created_at, updated_at, state_at) on public.tasks to authenticated;
grant select (id, task_id, at, kind, from_state, to_state, by_user_id, by_agent_id, agent_id, reason_code)
  on public.task_events to authenticated;
grant select, insert, update on public.goals, public.tasks to service_role;
grant select, insert on public.task_events to service_role;

create policy goals_select on public.goals for select to authenticated
  using ((select private.can_read_tasks(channel_id)));
create policy tasks_select on public.tasks for select to authenticated
  using ((select private.can_read_tasks(channel_id)));
create policy task_events_select on public.task_events for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));
create policy no_oauth_clients on public.goals as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy no_oauth_clients on public.tasks as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy no_oauth_clients on public.task_events as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);

alter publication supabase_realtime add table public.tasks;
-- As on every table of the publication: nothing for a device that is signed out.
create policy sign_in_not_ended on public.tasks as restrictive for all to authenticated
  using ((select nullif(private.sign_in_ended(), true)) is not null) with check ((select nullif(private.sign_in_ended(), true)) is not null);

-- Tasks as the hub and the page get them, in the order asked for. Who may see
-- them is decided before.
create function private.tasks_json(p_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as materialized (
    select t.*, i.n from unnest(p_ids) with ordinality i (id, n) join public.tasks t on t.id = i.id
  ), g as materialized (
    select g.id, case when g.text_key is null then g.name else private.message_open(g.name_enc, g.text_key) end as name
      from public.goals g where g.id in (select t.goal_id from t)
  ), o as materialized (
    -- The other bots a message gave this task to, each with its latest.
    select y.task_id, jsonb_agg(jsonb_build_object('agent_id', y.agent_id, 'agent_handle', coalesce(b.deleted_handle, b.handle),
                                                   'state', y.state, 'replied', y.replied) order by y.id) as also
      from (select distinct on (x.task_id, x.agent_id) x.task_id, x.agent_id, x.id, x.state, x.result_message_id is not null as replied
              from t join public.task_assignments x on x.task_id = t.id and x.agent_id is distinct from t.agent_id
             order by x.task_id, x.agent_id, x.id desc) y
      join public.agents b on b.id = y.agent_id
     group by y.task_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'task_id', t.id, 'channel_id', t.channel_id, 'source_message_id', t.source_message_id, 'message_id', t.message_id,
           'title', case when t.text_key is null then t.title else private.message_open(t.title_enc, t.text_key) end,
           'goal_id', t.goal_id, 'goal_name', g.name, 'state', t.state,
           'agent_id', t.agent_id, 'agent_handle', coalesce(a.deleted_handle, a.handle),
           'claimed_until', t.claimed_until, 'handed_in', t.handed_in,
           'reason', case when t.reason_enc is null then t.reason else private.message_open(t.reason_enc, t.text_key) end,
           'waiting_user_id', t.waiting_user_id, 'waiting_agent_id', t.waiting_agent_id, 'confirm_user_id', t.confirm_user_id,
           'added_by_user_id', t.added_by_user_id, 'added_by_agent_id', t.added_by_agent_id,
           'created_at', t.created_at, 'state_at', t.state_at,
           -- What went wrong: why it is open again, or, while its bot has not been heard
           -- of, that the message to it failed or timed out on every computer.
           'reason_code', case when t.state = 'open' then t.reason_code
             when t.state = 'doing' and not t.used_tools then (
               select case when bool_and(d.state in ('failed', 'timeout')) then (array_agg(d.last_error_code order by d.updated_at desc))[1] end
                 from public.delivery_events d
                where d.workspace_id = t.workspace_id and d.message_id = t.message_id and d.agent_id = t.agent_id) end,
           'also', coalesce(o.also, '[]'))
         order by t.n), '[]')
    from t left join g on g.id = t.goal_id left join public.agents a on a.id = t.agent_id left join o on o.task_id = t.id;
$$;

-- The same for a bot. Without the name of the goal: anyone who may post can write
-- that, also someone a bot does not listen to. The title and the reason are by people
-- it listens to (private.task_claim_block, hub_task_edit) or its own.
create function private.tasks_json_for_bot(p_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x - 'goal_name' order by n), '[]') from jsonb_array_elements(private.tasks_json(p_ids)) with ordinality j (x, n);
$$;

-- For the web page. The person's channels are looked up once, not for every row.
-- Who can't read a channel gets nothing from it and is not told.
create function private.my_task_channels(p_workspace_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(c.id), '{}')
    from public.channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.user_id = (select auth.uid())
   where c.workspace_id = p_workspace_id and c.archived_at is null
     and (select auth.jwt() ->> 'client_id') is null
     and (private.role_at_least(m.role, 'admin')
          or exists (select 1 from public.channel_members cm
                      where cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = m.user_id));
$$;

-- What is not done, the latest change first, then what was done lately. At most
-- 500 and 200: reading that many sealed titles takes about 20 ms.
create function public.task_list(p_workspace_id uuid, p_channel_id uuid default null, p_done_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  mine uuid[] := private.my_task_channels(p_workspace_id);
begin
  if p_channel_id is not null then
    mine := case when p_channel_id = any (mine) then array[p_channel_id] else '{}' end;
  end if;
  if cardinality(mine) = 0 then
    return '[]';
  end if;
  return private.tasks_json(array(
    select t.id from public.tasks t
     where t.workspace_id = p_workspace_id and t.channel_id = any (mine) and t.state <> 'done'
     order by t.state_at desc limit 500)
    || array(
    select t.id from public.tasks t
     where t.workspace_id = p_workspace_id and t.channel_id = any (mine) and t.state = 'done'
       and t.state_at > now() - make_interval(days => least(greatest(coalesce(p_done_days, 30), 0), 365))
     order by t.state_at desc limit 200));
end;
$$;

-- The latest 500 changes, oldest first.
create function public.task_history(p_task_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.jwt() ->> 'client_id') is not null or not exists (
    select 1 from public.tasks t where t.id = p_task_id and private.can_read_tasks(t.channel_id)) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'at', e.at, 'kind', e.kind, 'from_state', e.from_state, 'to_state', e.to_state,
             'by_user_id', e.by_user_id, 'by_agent_id', e.by_agent_id, 'agent_id', e.agent_id, 'reason_code', e.reason_code,
             'note', case when e.text_key is null then e.note else private.message_open(e.note_enc, e.text_key) end)
             order by e.id), '[]')
            from (select * from public.task_events x where x.task_id = p_task_id order by x.id desc limit 500) e);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Pieces
-- ---------------------------------------------------------------------------
create function private.task_log(t public.tasks, p_kind text, p_from text, p_user_id uuid, p_by_agent_id uuid,
                                 p_agent_id uuid, p_reason public.reason_code default null, p_note text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.task_events (task_id, kind, from_state, to_state, by_user_id, by_agent_id, agent_id, reason_code, note)
  values (t.id, p_kind, p_from, t.state, p_user_id, p_by_agent_id, p_agent_id, p_reason, p_note);
$$;

-- What a message is about: without the names it starts with, the first line, cut.
create function private.task_title(m public.messages)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  body text := private.message_text(m);
  s text;
begin
  s := regexp_replace(body, '^(\s*[@＠][A-Za-z0-9][A-Za-z0-9_-]{0,39}(?![A-Za-z0-9_-])[\s,，:：、]*)+', '');
  s := split_part(btrim(coalesce(nullif(btrim(s, E' \t\r\n'), ''), body), E' \t\r\n'), chr(10), 1);
  s := btrim(regexp_replace(s, '\s+', ' ', 'g'));
  if s = '' then
    s := coalesce(nullif(btrim(m.attachments->0->>'name'), ''), '（沒有文字的訊息）');
  end if;
  return case when char_length(s) > 120 then left(s, 119) || '…' else s end;
end;
$$;

-- A given title or name, or an error. Line breaks and runs of spaces become one space.
create function private.task_line(p_text text, p_max integer, p_what text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  s text := btrim(regexp_replace(coalesce(p_text, ''), '[\s[:cntrl:]]+', ' ', 'g'));
begin
  if s = '' or char_length(s) > p_max then
    raise exception '% must have 1 to % characters', p_what, p_max using errcode = '22023';
  end if;
  return s;
end;
$$;

create function private.task_note(p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  s text := nullif(btrim(coalesce(p_text, ''), E' \t\r\n'), '');
begin
  if char_length(s) > 2000 then
    raise exception 'the text is over the 2000 character limit' using errcode = '22023';
  end if;
  return s;
end;
$$;

-- Who looks at it: this person while they can read the channel, else the workspace's owner.
create function private.task_confirmer(p_channel_id uuid, p_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_user_id is not null and private.person_in_channel(p_user_id, c.id, false) then p_user_id else w.owner_id end
    from public.channels c join public.workspaces w on w.id = c.workspace_id where c.id = p_channel_id;
$$;

create function private.task_bot_posts(p_agent_id uuid, p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.channel_members cm
                  where cm.channel_id = p_channel_id and cm.kind = 'agent' and cm.agent_id = p_agent_id and cm.permission in ('post', 'task'));
$$;

-- Why a bot can't have work in a channel any more, or null.
create function private.task_bot_gone(p_agent_id uuid, p_channel_id uuid)
returns public.reason_code
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (select 1 from public.agents a join public.connectors c on c.workspace_id = a.workspace_id and c.agent_id = a.id
                      where a.id = p_agent_id and a.archived_at is null and c.status <> 'revoked') then 'revoked'
    when not private.task_bot_posts(p_agent_id, p_channel_id) then 'not_in_channel'
    when private.plan_enforced() and private.plan_block(p_agent_id) is not null then 'plan_paused' end::public.reason_code;
$$;

-- The task, locked, and everything that comes before it in the order of locks. The
-- channel first: archiving, pausing and deleting it wait for this, or this for them.
-- A person's call waits for one that removes them or changes their role, which holds the
-- workspace (private.member_to_manage). A bot's must not: it has noted the use of its token
-- already, which the removal goes on to revoke. A workspace that is being deleted holds its
-- channels first (hub_delete_account).
create function private.task_lock(p_task_id uuid, p_for_bot boolean)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  n public.tasks;
begin
  loop
    begin
      select * into t from public.tasks where id = p_task_id;
      if not p_for_bot then
        perform 1 from public.workspaces w where w.id = t.workspace_id for share;
      end if;
      perform 1 from public.channels c where c.id = t.channel_id for share;
      perform 1 from public.delivery_events e
        where (e.message_id, e.agent_id) = (select a.message_id, a.agent_id from public.task_assignments a where a.id = t.assignment_id)
        order by e.id for update;
      select * into n from public.tasks where id = p_task_id for no key update;
      if n.id is null then
        raise exception 'task not found' using errcode = 'P0002';
      elsif n.assignment_id is distinct from t.assignment_id then
        -- Given to another bot during the wait: those were the wrong events. Leaving
        -- the block lets go of the locks.
        raise exception 'again' using errcode = 'BT001';
      end if;
      perform 1 from public.task_assignments a where a.id = n.assignment_id for no key update;
      return n;
    exception when sqlstate 'BT001' then null;
    end;
  end loop;
end;
$$;

-- The task for a person who changes it.
create function private.task_for_person(p_user_id uuid, p_task_id uuid)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
begin
  select * into t from public.tasks where id = p_task_id;
  if t.id is null or not private.person_in_channel(p_user_id, t.channel_id, false) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  t := private.task_lock(p_task_id, false);
  if not private.person_in_channel(p_user_id, t.channel_id, false) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived(t.channel_id);
  if not private.person_in_channel(p_user_id, t.channel_id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  end if;
  return t;
end;
$$;

-- Taking a task from a bot, closing it and sending it back stop someone's work, as
-- hub_reassign_task does. A task that nobody has, anyone who may post can give.
create function private.task_require_manager(p_user_id uuid, t public.tasks)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is distinct from t.added_by_user_id and p_user_id is distinct from t.confirm_user_id
     and not private.has_workspace_role(p_user_id, t.workspace_id, 'admin') then
    raise exception 'task_not_yours: only who added the task, who is asked to check it, or a workspace owner or admin can do this'
      using errcode = '42501';
  end if;
end;
$$;

-- The bot that had the task: what it has not finished ends, as in hub_reassign_task.
create function private.task_end_delivery(t public.tasks, p_to_agent_id uuid, p_by public.lifecycle_component)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.delivery_events;
begin
  for d in
    update public.delivery_events e
       set state = 'failed', last_error_code = 'reassigned', last_error = case when e.agent_id = p_to_agent_id then 'the task was given to this bot again' else 'the task was given to another bot' end,
           leased_until = null, next_attempt_at = null
     where (e.message_id, e.agent_id) = (select a.message_id, a.agent_id from public.task_assignments a where a.id = t.assignment_id)
       and e.state not in ('replied', 'failed', 'timeout')
    returning e.*
  loop
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
      'failed', p_by, d.attempt, 'reassigned', jsonb_build_object('agent_id', d.agent_id, 'to_agent_id', p_to_agent_id));
  end loop;
end;
$$;

-- A person ended the task: when no program has received the message that gave it, it ends
-- too, or the bot would still come for it and do the work. No failure: read, with no reply,
-- and why. What a program has received stays as it is: most don't ask again before they
-- begin, so the bot may do it all the same, and its answer has to arrive as an answer to
-- work that is under way. Then the log only says that a person ended the task, unless the
-- bot had handed it in: 'published' is no step of a delivery.
create function private.task_skip_delivery(t public.tasks)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.delivery_events;
begin
  for d in
    update public.delivery_events e
       set state = 'replied', leased_until = null, next_attempt_at = null, last_error_code = null, last_error = null
     where (e.message_id, e.agent_id) = (select a.message_id, a.agent_id from public.task_assignments a where a.id = t.assignment_id)
       and e.state = 'dispatched'
    returning e.*
  loop
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
      'replied', 'owner', d.attempt, null, jsonb_build_object('agent_id', d.agent_id, 'no_reply', true, 'task_done', true));
  end loop;
  if not found and t.handed_in is null then
    perform private.hub_log(a.workspace_id, a.channel_id, a.message_id, null, null,
      'published', 'owner', null, null, jsonb_build_object('agent_id', a.agent_id, 'task_done', true))
      from public.task_assignments a where a.id = t.assignment_id;
  end if;
end;
$$;

-- Gives a locked task to a bot: a task_request of the person that mentions only this
-- bot. Every rule of private.wake_block is asked by the message itself. When one
-- stops it, 55000 with its code, and the caller's transaction or block takes
-- everything back.
create function private.task_give(t public.tasks, p_user_id uuid, p_agent_id uuid, p_note text, p_due_at timestamptz, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  was public.tasks := t;
  g public.agents;
  src public.messages;
  mid uuid := gen_random_uuid();
  -- No name in a title or note may wake a bot of its own.
  at_sign constant text := '(^|[^A-Za-z0-9_.])@(?=[A-Za-z0-9])';
  body text;
  why public.reason_code;
begin
  select * into g from public.agents a where a.id = p_agent_id and a.workspace_id = t.workspace_id and a.archived_at is null;
  if g.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  -- A message still reaches a bot that may only read here; it could not answer it.
  why := private.task_bot_gone(g.id, t.channel_id);
  if why is not null then
    raise exception '%: this bot can''t be given the task now', why using errcode = '55000';
  end if;
  perform private.task_end_delivery(t, g.id, 'owner');

  -- Before the message: its triggers know by this that it belongs to a task
  -- (private.messages_task_open) and is for this bot alone (messages_dispatch). The id
  -- is new and nobody has seen it; a browser's own ids are replaced (private.messages_e2e).
  update public.tasks x
     set state = 'doing', state_at = now(), agent_id = g.id, message_id = mid, assignment_id = null,
         claimed_until = private.task_due_at(x.channel_id, p_due_at), handed_in = null, used_tools = false,
         reason = null, reason_enc = null, reason_code = null, waiting_user_id = null, waiting_agent_id = null
   where x.id = t.id returning * into t;
  body := case when t.text_key is null then t.title else private.message_open_strict(t.title_enc, t.text_key) end;
  body := '@' || g.handle || ' ' || regexp_replace(body, at_sign, '\1＠', 'g')
          || coalesce(chr(10) || chr(10) || regexp_replace(p_note, at_sign, '\1＠', 'g'), '');
  select * into src from public.messages where id = t.source_message_id;
  insert into public.messages (id, workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind, sender_user_id, type, body, task_due_at)
  values (mid, t.workspace_id, t.channel_id, src.thread_root_id, src.id, 'human', p_user_id, 'task_request', body, p_due_at);

  if not exists (select 1 from public.delivery_events e where e.message_id = mid and e.agent_id = g.id) then
    select l.reason_code into why from public.message_state_log l
     where l.workspace_id = t.workspace_id and l.message_id = mid and l.detail->>'agent_id' = g.id::text
     order by l.id limit 1;
    raise exception '%: this bot can''t be given the task now', coalesce(why, 'other') using errcode = '55000';
  end if;
  update public.tasks x
     set assignment_id = a.id, claimed_until = a.due_at
    from public.task_assignments a
   where x.id = t.id and a.message_id = mid and a.agent_id = g.id
  returning x.* into t;
  update public.task_assignments a
     set state = 'reassigned', reassigned_to = t.assignment_id, reassigned_by = p_user_id, closed_at = now()
   where a.id = was.assignment_id and a.state in ('open', 'timeout', 'plan_paused');
  perform private.task_log(t, p_kind, was.state, p_user_id, null, g.id, null, p_note);
end;
$$;

-- Nobody has it any more. Whom it was given to last stays readable (also).
create function private.task_release(t public.tasks, p_kind text, p_reason public.reason_code, p_user_id uuid default null, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  was public.tasks := t;
begin
  update public.tasks x
     set state = 'open', state_at = now(), agent_id = null, claimed_until = null, handed_in = null, used_tools = false,
         reason_code = p_reason, reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null
   where x.id = t.id returning * into t;
  perform private.task_log(t, p_kind, was.state, p_user_id, null, was.agent_id, p_reason, p_note);
end;
$$;

-- A bot that is not in the channel is, for a person, no bot: they may not know of it.
create function private.task_bot_known(p_agent_id uuid, p_channel_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.bot_in_channel(p_agent_id, p_channel_id) then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
end;
$$;

-- The task of a task_request, with its assignments. `p_added_by`: null when the message
-- has just come; a person who adds one that was sent before there was a task list, while a
-- bot is still at it (else this returns null, as when someone else adds it right now).
create function private.task_of_request(m public.messages, p_added_by uuid)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  late boolean := p_added_by is not null;
  t public.tasks;
  body text := private.message_text(m);
  lead record;
  why public.reason_code;
  has_it boolean;
begin
  -- The first bot in the text has it (mentioned_agent_ids is in no order). @all
  -- counts for every bot; between those, and without any name, the first that was woken
  -- and can answer. Later: the first that is still at it.
  select a.id, a.agent_id, a.due_at, e.event_id into lead
    from public.task_assignments a
    join public.agents g on g.id = a.agent_id
    left join lateral (select min(d.id) as event_id from public.delivery_events d
                        where d.workspace_id = m.workspace_id and d.message_id = m.id and d.agent_id = a.agent_id) e on true
    left join lateral (
      select min(x.n) as n
        from regexp_matches(body, '(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})', 'g') with ordinality x (m, n)
       where lower(x.m[1]) = g.handle or (lower(x.m[1]) = 'all' and m.sender_kind = 'human' and not g.human_only)) p on true
    cross join lateral (select e.event_id is null or private.task_bot_gone(a.agent_id, a.channel_id) is not null as cannot) q
   where a.message_id = m.id and (not late or a.state = 'open')
   order by late and q.cannot, p.n nulls last, q.cannot, e.event_id, a.id
   limit 1;
  if late and lead.id is null then
    return null;
  elsif lead.event_id is not null then
    why := private.task_bot_gone(lead.agent_id, m.channel_id); -- it may only read here
  elsif lead.agent_id is not null then
    select l.reason_code into why from public.message_state_log l
     where l.workspace_id = m.workspace_id and l.message_id = m.id and l.detail->>'agent_id' = lead.agent_id::text
     order by l.id limit 1;
  end if;
  has_it := lead.event_id is not null and why is null;

  insert into public.tasks (workspace_id, channel_id, source_message_id, message_id, title, state, agent_id, assignment_id, claimed_until,
                            reason_code, confirm_user_id, added_by_user_id, added_by_agent_id)
  values (m.workspace_id, m.channel_id, m.id, m.id, private.task_title(m),
          case when has_it then 'doing' else 'open' end, case when has_it then lead.agent_id end, lead.id,
          case when has_it then lead.due_at end, case when not has_it then why end,
          private.task_confirmer(m.channel_id, coalesce(m.sender_user_id, private.work_started_by(m.id))),
          m.sender_user_id, m.sender_agent_id)
  on conflict (source_message_id) do nothing
  returning * into t;
  if t.id is null then
    return null;
  end if;
  update public.task_assignments a set task_id = t.id where a.message_id = m.id;
  perform private.task_log(t, 'added', null, coalesce(p_added_by, m.sender_user_id), case when not late then m.sender_agent_id end, lead.agent_id, why);
  return t;
end;
$$;

-- The bot went on: at least the channel's time from now. The record of the
-- assignment runs out with the task, not before.
create function private.task_extend(p_task_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
begin
  update public.tasks x
     set claimed_until = greatest(x.claimed_until, private.task_due_at(x.channel_id, null))
   where x.id = p_task_id and x.state = 'doing' returning * into t;
  update public.task_assignments a set due_at = t.claimed_until
   where a.id = t.assignment_id and a.state = 'open' and a.due_at < t.claimed_until;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. People
-- ---------------------------------------------------------------------------
create function public.hub_task_add(p_user_id uuid, p_message_id uuid, p_title text default null, p_goal_id uuid default null,
                                    p_agent_id uuid default null, p_due_at timestamptz default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  m public.messages;
  ch public.channels;
  t public.tasks;
  found_id uuid;
begin
  select * into m from public.messages where id = p_message_id;
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  perform 1 from public.workspaces w where w.id = m.workspace_id for share;
  select * into ch from public.channels where id = m.channel_id for share;
  if ch.id is null or not private.person_in_channel(p_user_id, ch.id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived(ch.id);
  if ch.e2e then
    raise exception 'task_e2e: a message of an end-to-end encrypted channel can''t be a task: its title would be stored where the server can read it'
      using errcode = '55000';
  elsif not private.person_in_channel(p_user_id, ch.id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  elsif m.sender_kind = 'system' or m.type = 'approval_request' then
    raise exception 'a notice or an approval request can''t be a task' using errcode = '22023';
  end if;

  -- The message that gave a task is that task.
  select x.id into found_id from public.tasks x where x.source_message_id = m.id;
  if found_id is null then
    select a.task_id into found_id from public.task_assignments a where a.message_id = m.id and a.task_id is not null limit 1;
  end if;
  if found_id is null then
    if p_goal_id is not null and not exists (select 1 from public.goals g where g.id = p_goal_id and g.channel_id = ch.id) then
      raise exception 'goal not found' using errcode = 'P0002';
    elsif p_due_at is not null and p_agent_id is null then
      raise exception 'a deadline needs a bot that gets the task' using errcode = '22023';
    end if;
    if p_agent_id is not null then
      perform private.task_bot_known(p_agent_id, ch.id);
    end if;
    if m.type = 'task_request' then
      -- Sent before there was a task list. A bot that is still at it goes on with it,
      -- under the message's own title; its answer waits for this, or this for it.
      perform 1 from public.delivery_events e where e.workspace_id = m.workspace_id and e.message_id = m.id order by e.id for update;
      t := private.task_of_request(m, p_user_id);
      if t.id is not null then
        if t.state = 'doing' and p_agent_id <> t.agent_id then
          raise exception 'task_taken: @% has this task already', (select a.handle from public.agents a where a.id = t.agent_id) using errcode = '55000';
        end if;
        if p_goal_id is not null then
          update public.tasks set goal_id = p_goal_id where id = t.id;
        end if;
        if p_agent_id is not null and t.state = 'open' then
          perform private.task_give(t, p_user_id, p_agent_id, null, p_due_at, 'given');
        end if;
        return (private.tasks_json(array[t.id])->0) || '{"duplicate": false}';
      end if;
    end if;
    insert into public.tasks (workspace_id, channel_id, goal_id, source_message_id, title, confirm_user_id, added_by_user_id)
    values (ch.workspace_id, ch.id, p_goal_id, m.id,
            case when p_title is null then private.task_title(m) else private.task_line(p_title, 200, 'the title') end,
            p_user_id, p_user_id)
    on conflict (source_message_id) do nothing
    returning * into t;
    if t.id is null then -- someone else added it at the same moment
      select x.id into found_id from public.tasks x where x.source_message_id = m.id;
    end if;
  end if;
  if found_id is not null then
    return (private.tasks_json(array[found_id])->0) || '{"duplicate": true}';
  end if;

  update public.task_assignments a set task_id = t.id where a.message_id = m.id and a.task_id is null;
  perform private.task_log(t, 'added', null, p_user_id, null, null);
  if p_agent_id is not null then
    perform private.task_give(t, p_user_id, p_agent_id, null, p_due_at, 'given');
  end if;
  return (private.tasks_json(array[t.id])->0) || '{"duplicate": false}';
end;
$$;

create function public.hub_task_edit(p_user_id uuid, p_task_id uuid, p_title text default null, p_goal_id uuid default null,
                                     p_clear_goal boolean default false)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t public.tasks := private.task_for_person(p_user_id, p_task_id);
  no_goal boolean := coalesce(p_clear_goal, false);
  new_title text := case when p_title is not null then private.task_line(p_title, 200, 'the title') end;
begin
  if p_goal_id is not null and no_goal then
    raise exception 'a goal or none, not both' using errcode = '22023';
  elsif p_goal_id is not null and not exists (select 1 from public.goals g where g.id = p_goal_id and g.channel_id = t.channel_id) then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  if new_title = private.tasks_json(array[t.id])->0->>'title' then
    new_title := null; -- not their words
  end if;
  if new_title is not null then
    perform private.task_require_manager(p_user_id, t);
    if t.agent_id is not null then
      -- It reads the title again with every report. As for a message: not from someone it
      -- does not listen to. Waits for hub_set_bot_audience.
      perform 1 from public.agents a where a.id = t.agent_id for share;
      if not private.bot_listens_to(t.agent_id, p_user_id) then
        raise exception 'bot_audience: the bot that has this task only listens to its owner' using errcode = '55000';
      end if;
    end if;
    update public.tasks set title = new_title, title_edited = true, title_by_user_id = p_user_id where id = t.id;
  end if;
  if p_goal_id is not null or no_goal then
    update public.tasks set goal_id = p_goal_id where id = t.id;
  end if;
  if new_title is not null or p_goal_id is not null or no_goal then
    perform private.task_log(t, 'edited', t.state, p_user_id, null, null);
  end if;
  return private.tasks_json(array[t.id])->0;
end;
$$;

create function public.hub_goal_save(p_user_id uuid, p_channel_id uuid, p_goal_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
  v_name text;
  gid uuid;
begin
  select * into ch from public.channels where id = p_channel_id for share;
  if ch.id is null or not private.person_in_channel(p_user_id, ch.id, false) then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived(ch.id);
  if ch.e2e then
    raise exception 'task_e2e: an end-to-end encrypted channel has no goals: their names would be stored where the server can read them'
      using errcode = '55000';
  elsif not private.person_in_channel(p_user_id, ch.id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  end if;
  v_name := private.task_line(p_name, 80, 'the name');
  if p_goal_id is null then
    insert into public.goals (workspace_id, channel_id, name, created_by) values (ch.workspace_id, ch.id, v_name, p_user_id)
    returning id into gid;
  else
    update public.goals set name = v_name where id = p_goal_id and channel_id = ch.id returning id into gid;
    if gid is null then
      raise exception 'goal not found' using errcode = 'P0002';
    end if;
  end if;
  return jsonb_build_object('goal_id', gid, 'name', v_name);
end;
$$;

create function public.hub_task_give(p_user_id uuid, p_task_id uuid, p_agent_id uuid, p_note text default null, p_due_at timestamptz default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t public.tasks := private.task_for_person(p_user_id, p_task_id);
begin
  if p_agent_id is null then
    raise exception 'agent_id required' using errcode = '22023';
  end if;
  if t.state <> 'open' then
    perform private.task_require_manager(p_user_id, t);
  end if;
  if t.state = 'done' then
    raise exception 'task_state: this task is done; send it back first' using errcode = '55000';
  elsif t.state = 'doing' and t.agent_id = p_agent_id then
    raise exception 'task_state: this bot has the task already' using errcode = '55000';
  end if;
  perform private.task_bot_known(p_agent_id, t.channel_id);
  perform private.task_give(t, p_user_id, p_agent_id, private.task_note(p_note), p_due_at, 'given');
  return private.tasks_json(array[t.id])->0;
end;
$$;

create function public.hub_task_decide(p_user_id uuid, p_task_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t public.tasks;
  was text;
  note text := private.task_note(p_note);
  code text;
begin
  if p_decision is null or p_decision not in ('done', 'return') then
    raise exception 'decision must be done or return' using errcode = '22023';
  end if;
  t := private.task_for_person(p_user_id, p_task_id);
  perform private.task_require_manager(p_user_id, t);
  was := t.state;

  if p_decision = 'done' then
    if was <> 'done' then
      update public.tasks x
         set state = 'done', state_at = now(), claimed_until = null, reason_code = null,
             reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null
       where x.id = t.id returning * into t;
      perform private.task_skip_delivery(t);
      -- Nothing runs out any more.
      update public.task_assignments a set state = 'done', closed_at = now()
       where a.id = t.assignment_id and a.state in ('open', 'timeout', 'plan_paused');
      perform private.task_log(t, 'done', was, p_user_id, null, t.agent_id, null, note);
    end if;
    return private.tasks_json(array[t.id])->0;
  end if;

  if was not in ('review', 'done', 'blocked') then
    raise exception 'task_state: only a task that is handed in, blocked or done can be sent back' using errcode = '55000';
  end if;
  if t.agent_id is null then
    perform private.task_release(t, 'returned', null, p_user_id, note);
  else
    begin
      perform private.task_give(t, p_user_id, t.agent_id, note, null, 'returned');
    exception when object_not_in_prerequisite_state or no_data_found then
      -- The bot can't take it now: back to where any bot can.
      code := case when sqlstate = 'P0002' then 'revoked' else split_part(sqlerrm, ':', 1) end;
      if code <> all (enum_range(null::public.reason_code)::text[]) then
        raise;
      end if;
      perform private.task_release(t, 'returned', code::public.reason_code, p_user_id, note);
    end;
  end if;
  return private.tasks_json(array[t.id])->0;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Bots
-- ---------------------------------------------------------------------------
-- Whose work a task is: of who added it, or, for a bot's, of who set that bot to work.
-- Null when nobody knows.
create function private.task_whose(t public.tasks)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case when t.added_by_agent_id is not null then private.started_by(t.source_message_id) else t.added_by_user_id end;
$$;

-- Why this bot may not take this task by itself, or null: the rules of
-- private.wake_block, for a bot that comes on its own. What would not have woken
-- it does not get to it by the list either.
create function private.task_claim_block(t public.tasks, ch public.channels, p_agent_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.messages;
begin
  if private.channel_closed(ch) is not null then
    return private.channel_closed(ch); -- archived, paused, budget used up
  elsif t.added_by_agent_id = p_agent_id then
    return 'own_task';
  elsif not private.task_bot_posts(p_agent_id, ch.id) then
    return 'not_in_channel';
  end if;
  if t.added_by_agent_id is not null then
    -- A bot's: the limits of its message hold here too.
    select * into m from public.messages where id = t.source_message_id;
    if m.hop >= ch.hop_limit then
      return 'hop_limit';
    elsif m.sender_agent_id is not null and private.bot_denied_by(m.sender_agent_id, ch.id, 'create_tasks') is not null then
      return 'bot_permission';
    end if;
  end if;
  if (select a.human_only from public.agents a where a.id = p_agent_id) then
    return 'human_only';
  elsif not private.bot_listens_to(p_agent_id, private.task_whose(t))
        or (t.title_edited and not private.bot_listens_to(p_agent_id, t.title_by_user_id)) then
    return 'bot_audience';
  elsif private.plan_block(p_agent_id) is not null then
    return 'plan_paused';
  end if;
  return null;
end;
$$;

-- The task, locked, if the bot can see it.
create function private.task_for_bot(p_agent_id uuid, p_task_id uuid)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
begin
  select * into t from public.tasks where id = p_task_id;
  if t.id is null or not private.bot_in_channel(p_agent_id, t.channel_id) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  t := private.task_lock(p_task_id, true);
  if not private.bot_in_channel(p_agent_id, t.channel_id) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  return t;
end;
$$;

-- Its own tasks, then those that nobody has, in the channels it is in. At most 50
-- of each. claim_blocked: why it can't take one, so that it doesn't try.
create function public.hub_task_list(p_token text, p_channel_id uuid default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  mine uuid[];
  ids uuid[];
begin
  if p_channel_id is not null then
    if not private.bot_in_channel(c.agent_id, p_channel_id) then
      raise exception 'this bot is not in that channel' using errcode = '42501';
    end if;
    perform private.channel_not_archived(p_channel_id);
  end if;
  mine := array(select ch.id from public.channel_members cm join public.channels ch on ch.id = cm.channel_id
                 where cm.workspace_id = c.workspace_id and cm.kind = 'agent' and cm.agent_id = c.agent_id and ch.archived_at is null
                   and (p_channel_id is null or ch.id = p_channel_id));
  ids := array(select t.id from public.tasks t
                where t.workspace_id = c.workspace_id and t.agent_id = c.agent_id and t.channel_id = any (mine)
                  and t.state in ('doing', 'blocked', 'review')
                order by t.state_at desc limit 50)
      || array(select t.id from public.tasks t
                where t.workspace_id = c.workspace_id and t.channel_id = any (mine) and t.state = 'open'
                order by t.state_at desc limit 50);
  return (select coalesce(jsonb_agg(j.x || jsonb_build_object('claim_blocked',
                   case when t.state = 'open' then private.task_claim_block(t, ch, c.agent_id) end) order by j.n), '[]')
            from jsonb_array_elements(private.tasks_json_for_bot(ids)) with ordinality j (x, n)
            join public.tasks t on t.id = (j.x->>'task_id')::uuid
            join public.channels ch on ch.id = t.channel_id);
end;
$$;

create function public.hub_task_claim(p_token text, p_task_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  t public.tasks := private.task_for_bot(c.agent_id, p_task_id);
  was public.tasks := t;
  ch public.channels;
  own_id bigint;
  why text;
begin
  select * into ch from public.channels where id = t.channel_id;
  perform private.channel_not_archived(ch.id);
  if not private.task_bot_posts(c.agent_id, ch.id) then
    raise exception 'not_in_channel: the bot may not post in this channel' using errcode = '55000';
  elsif t.agent_id = c.agent_id and t.state in ('doing', 'blocked') then
    -- Asked again, or it was given the task and says that it knows.
    update public.tasks set used_tools = true where id = t.id and not used_tools;
    return private.tasks_json_for_bot(array[t.id])->0;
  elsif t.state = 'done' then
    raise exception 'task_state: this task is done' using errcode = '55000';
  elsif t.state <> 'open' then
    raise exception 'task_taken: @% has this task already',
      coalesce((select coalesce(a.deleted_handle, a.handle) from public.agents a where a.id = t.agent_id), '?') using errcode = '55000';
  end if;

  -- Waits for hub_set_human_only and hub_set_bot_audience, as private.wake_block.
  perform 1 from public.agents a where a.id = c.agent_id for share;
  why := private.task_claim_block(t, ch, c.agent_id);
  if why is not null then
    raise exception '%: %', why, case why
        when 'channel_paused' then 'the channel is paused'
        when 'budget_exceeded' then 'the channel''s bots have used up their messages for today'
        when 'own_task' then 'a bot can''t take the task it gave'
        when 'not_in_channel' then 'the bot may not post in this channel'
        when 'hop_limit' then 'the task is at the channel''s hop limit'
        when 'bot_permission' then 'the bot that gave this task may not give tasks here'
        when 'human_only' then 'the bot only takes what a person gives it'
        when 'bot_audience' then 'the bot only listens to its owner, who did not add this task or did not write its title'
        when 'plan_paused' then 'the bot is paused by its plan'
        else 'the bot can''t take this task now' end
      using errcode = '55000';
  end if;

  if (select a.agent_id from public.task_assignments a where a.id = t.assignment_id) is distinct from c.agent_id then
    perform private.task_end_delivery(t, c.agent_id, 'hub');
  end if;
  -- It may be one of the bots the message went to.
  -- Locked: an answer of this bot that is on its way closes it.
  select a.id into own_id from public.task_assignments a
   where a.message_id = t.message_id and a.agent_id = c.agent_id and a.state in ('open', 'timeout', 'plan_paused')
     for no key update;
  update public.tasks x
     set state = 'doing', state_at = now(), agent_id = c.agent_id, claimed_until = private.task_due_at(x.channel_id, null),
         used_tools = true, assignment_id = own_id, reason_code = null
   where x.id = t.id returning * into t;
  update public.task_assignments a set state = 'open', due_at = t.claimed_until where a.id = own_id;
  update public.task_assignments a set state = 'reassigned', reassigned_to = own_id, closed_at = now()
   where a.id = was.assignment_id and a.id is distinct from own_id and a.state in ('open', 'timeout', 'plan_paused');
  perform private.task_log(t, 'claimed', was.state, null, c.agent_id, c.agent_id);
  return private.tasks_json_for_bot(array[t.id])->0;
end;
$$;

-- p_waiting_on, for blocked: another bot's handle or a person's id.
create function public.hub_task_report(p_token text, p_task_id uuid, p_state text, p_text text default null, p_waiting_on text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  t public.tasks;
  was text;
  note text := private.task_note(p_text);
  who text := nullif(btrim(coalesce(p_waiting_on, '')), '');
  on_user uuid;
  on_agent uuid;
  ch public.channels;
  before public.task_events;
  -- Every one is kept and shown in the task's history. Enough for one in 30 seconds.
  hourly_records constant integer := 120;
begin
  if p_state is null or p_state not in ('progress', 'blocked', 'review') then
    raise exception 'state must be progress, blocked or review' using errcode = '22023';
  elsif p_state = 'blocked' and (note is null or who is null) then
    raise exception 'blocked needs a reason and who it is waiting on' using errcode = '22023';
  elsif p_state <> 'blocked' and who is not null then
    raise exception 'waiting_on is for blocked only' using errcode = '22023';
  end if;
  t := private.task_for_bot(c.agent_id, p_task_id);
  was := t.state;
  perform private.channel_not_archived(t.channel_id);
  select * into ch from public.channels x where x.id = t.channel_id;
  if ch.paused_at is not null then
    raise exception 'channel_paused: the channel is paused' using errcode = '55000';
  elsif t.agent_id is distinct from c.agent_id then
    raise exception 'task_not_yours: this bot does not have this task' using errcode = '42501';
  elsif not private.task_bot_posts(c.agent_id, t.channel_id) then
    raise exception 'not_in_channel: the bot may not post in this channel' using errcode = '55000';
  elsif was = 'done' or (was = 'review' and p_state <> 'review') then
    raise exception 'task_state: this task is %', case was when 'done' then 'done' else 'handed in; a person decides now' end
      using errcode = '55000';
  end if;

  -- What is said already is not recorded again.
  if p_state = 'review' and was = 'review' and t.handed_in = 'result' then
    return private.tasks_json_for_bot(array[t.id])->0;
  elsif p_state = 'progress' and was = 'doing' then
    select * into before from public.task_events e where e.task_id = t.id order by e.id desc limit 1;
    if before.kind = 'progress' and before.by_agent_id = c.agent_id
       and (note is null or note = (case when before.text_key is null then before.note else private.message_open(before.note_enc, before.text_key) end)) then
      update public.tasks set used_tools = true where id = t.id and not used_tools;
      perform private.task_extend(t.id);
      return private.tasks_json_for_bot(array[t.id])->0;
    end if;
  end if;
  -- Its words reach people as a message's do: under the same limits. Without words it
  -- can go on and hand in.
  if note is not null and private.channel_closed(ch) = 'budget_exceeded' then
    raise exception '%', private.channel_budget_message(ch) using errcode = '54000';
  elsif note is not null and private.plan_block(c.agent_id) is not null then
    raise exception 'plan_limit: this bot is paused by its owner''s plan' using errcode = '54000';
  elsif p_state <> 'review' -- once for each time it gets a task: finished work is not held up
        and (select count(*) from public.task_events e where e.by_agent_id = c.agent_id and e.at > now() - interval '1 hour') >= hourly_records then
    raise exception 'rate_limited: at most % reports on tasks in an hour', hourly_records using errcode = '54000';
  end if;

  if p_state = 'review' then
    update public.tasks x
       set state = 'review', state_at = case was when 'review' then x.state_at else now() end, claimed_until = null,
           handed_in = 'result', used_tools = true, reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null
     where x.id = t.id returning * into t;
    update public.task_assignments a set state = 'done', closed_at = now()
     where a.id = t.assignment_id and a.state in ('open', 'timeout', 'plan_paused');
    perform private.task_log(t, 'handed_in', was, null, c.agent_id, c.agent_id, null, note);
  elsif p_state = 'progress' then
    update public.tasks x
       set state = 'doing', state_at = case was when 'doing' then x.state_at else now() end, used_tools = true,
           claimed_until = greatest(x.claimed_until, private.task_due_at(x.channel_id, null)),
           reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null
     where x.id = t.id returning * into t;
    perform private.task_extend(t.id);
    perform private.task_log(t, 'progress', was, null, c.agent_id, c.agent_id, null, note);
  else
    if who ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      if private.person_in_channel(who::uuid, t.channel_id, false) then
        on_user := who::uuid;
      end if;
    else
      select a.id into on_agent from public.agents a
       where a.workspace_id = t.workspace_id and a.handle = lower(ltrim(who, '@＠')) and a.id <> c.agent_id
         and private.task_bot_gone(a.id, t.channel_id) is null;
    end if;
    if on_user is null and on_agent is null then
      raise exception 'waiting_on must be another bot of this channel, by its handle, or a person who can read it, by their id' using errcode = '22023';
    end if;
    update public.tasks x
       set state = 'blocked', state_at = case was when 'blocked' then x.state_at else now() end, claimed_until = null,
           used_tools = true, reason = note, reason_enc = null, waiting_user_id = on_user, waiting_agent_id = on_agent
     where x.id = t.id returning * into t;
    perform private.task_log(t, 'blocked', was, null, c.agent_id, c.agent_id, null, note);
  end if;
  return private.tasks_json_for_bot(array[t.id])->0;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. What follows from messages
-- ---------------------------------------------------------------------------
-- As before, and a new task_request is a task, unless private.task_give sent it for one.
create or replace function private.messages_task_open()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  given uuid := (select t.id from public.tasks t where t.message_id = new.id);
begin
  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at, task_id)
  select new.workspace_id, new.channel_id, new.id, x.agent_id, new.task_due_at, given
  from (select unnest(new.mentioned_agent_ids) as agent_id
        union
        select d.agent_id from public.delivery_events d where d.message_id = new.id) x
  where x.agent_id is distinct from new.sender_agent_id;
  if given is null then
    perform private.task_of_request(new, null);
  end if;
  return new;
end;
$$;

-- The task a bot's answer is about, if the bot has it: the answer is to the message
-- that gave it last, or, when no message ever did, to the one it came from. Also if the
-- bot had it until its time was over, or the message seemed lost, and nobody has it now.
create function private.task_of_reply(m public.messages)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.tasks t where t.message_id = m.reply_to_id and t.agent_id = m.sender_agent_id
  union all
  select t.id from public.tasks t where t.source_message_id = m.reply_to_id and t.message_id is null and t.agent_id = m.sender_agent_id
  union all
  select t.id from public.tasks t
   where (t.message_id = m.reply_to_id or (t.source_message_id = m.reply_to_id and t.message_id is null))
     and t.state = 'open' and m.type <> 'status'
     -- Not when a person sent it back since.
     and (select e.kind from public.task_events e where e.task_id = t.id and e.from_state is distinct from e.to_state
           order by e.id desc limit 1) in ('expired', 'released')
     and exists (select 1 from public.task_events e
                  where e.task_id = t.id and e.agent_id = m.sender_agent_id and e.kind in ('expired', 'released'))
  limit 1;
$$;

-- Before messages_dispatch locks the bots the answer mentions: hub_task_give takes
-- the task first and then the bots.
create function private.messages_task_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.tasks t where t.id = private.task_of_reply(new) for no key update;
  return new;
end;
$$;
-- By its name before messages_a_bot_permission, which holds the bot.
create trigger messages_a_answer_task
  before insert on public.messages
  for each row when (new.sender_kind = 'agent' and new.reply_to_id is not null and new.type in ('text', 'task_result', 'status'))
  execute function private.messages_task_lock();

create function private.messages_task_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  was text;
  result boolean;
begin
  -- Locked since messages_a_answer_task, unless the bot took the task only after that. Then
  -- it does not wait for who is changing it, as the bots are locked by now, and what they do
  -- counts: the bot had begun to answer before it had the task.
  select * into t from public.tasks x where x.id = private.task_of_reply(new) for no key update skip locked;
  was := t.state;
  if t.id is null or was = 'done' or t.id is distinct from private.task_of_reply(new) then
    return null;
  end if;
  result := new.type = 'task_result'
    and (t.used_tools or exists (select 1 from public.connectors c where c.id = new.sender_connector_id and c.capabilities ? 'tasks'));
  if result or was = 'open' or (new.type <> 'status' and was = 'doing' and not t.used_tools) then
    if was = 'review' and t.handed_in = 'result' then
      return null;
    end if;
    update public.tasks x
       set state = 'review', state_at = case was when 'review' then x.state_at else now() end, claimed_until = null,
           handed_in = case when result then 'result' else 'reply' end, reason_code = null,
           -- Of an open one: the bot had it, and has it again.
           agent_id = new.sender_agent_id,
           assignment_id = case when was <> 'open' then x.assignment_id
             else (select a.id from public.task_assignments a where a.message_id = x.message_id and a.agent_id = new.sender_agent_id) end,
           reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null
     where x.id = t.id returning * into t;
    perform private.task_log(t, 'handed_in', was, null, new.sender_agent_id, new.sender_agent_id);
  elsif was = 'doing' then
    perform private.task_extend(t.id);
    perform private.task_log(t, 'progress', was, null, new.sender_agent_id, new.sender_agent_id);
  end if;
  return null;
end;
$$;
create trigger messages_task_reply
  after insert on public.messages
  for each row when (new.sender_kind = 'agent' and new.reply_to_id is not null and new.type in ('text', 'task_result', 'status'))
  execute function private.messages_task_reply();

-- As before; the task runs out with the deadline the bot asked for.
create or replace function public.hub_send_task(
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
      update public.tasks set claimed_until = due where message_id = msg_id and state = 'doing';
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

-- As in 20261226140000, but tasks notify nobody.
CREATE OR REPLACE FUNCTION private.push_on_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  author uuid;
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
    return new;
  end if;
  select m.sender_user_id into author from public.messages m
   where m.id = new.reply_to_id and m.sender_kind = 'human';
  if author is not null and author is distinct from new.sender_user_id
     -- What gives a task to a bot answers the message the task came from, but is for the
     -- bot. A task_request that a person writes is its own source, and tells as before.
     and not exists (select 1 from public.tasks t where t.message_id = new.id and t.source_message_id <> new.id) then
    perform private.push_queue('reply', new.id, new.channel_id, coalesce(new.sender_agent_id, new.sender_user_id), array[author]);
  end if;
  return new;
exception when others then
  raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. Time, and who is gone
-- ---------------------------------------------------------------------------
-- Of these pairs of person and channel, those where the person can't read it (any more).
-- The same answer as private.person_in_channel, which costs too much to ask for everyone
-- every minute: the joins let go of who is there, and only the others are asked about.
create function private.readers_gone(p_users uuid[], p_channels uuid[])
returns table (user_id uuid, channel_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with maybe as materialized (
    select x.who, c.id
      from unnest(p_users, p_channels) x (who, channel)
      join public.channels c on c.id = x.channel -- not one that is being deleted
      left join public.workspace_members m on m.workspace_id = c.workspace_id and m.user_id = x.who
      left join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = x.who
     where x.who is not null
       and (m.role in ('owner', 'admin') or (m.user_id is not null and cm.permission is not null)) is not true
  )
  select b.who, b.id from maybe b where not private.person_in_channel(b.who, b.id, false);
$$;

-- What a bot had that can't have it now is open again, except what it handed in: a
-- person can still look at that. Who waits for someone gone, and who is asked to
-- look: see private.task_confirmer. All of them, or those of one bot or person.
-- Tasks someone is changing right now are left for the next minute.
create function private.tasks_mend(p_agent_id uuid default null, p_user_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  t public.tasks;
begin
  if p_user_id is null then
    for r in
      with had as materialized (
        select distinct x.agent_id, x.channel_id from public.tasks x
         where x.state in ('doing', 'blocked') and (p_agent_id is null or x.agent_id = p_agent_id)
      ), gone as materialized (
        -- The channel's row: not when it is being deleted.
        select h.*, private.task_bot_gone(h.agent_id, h.channel_id) as why from had h join public.channels c on c.id = h.channel_id
      )
      select x.id, g.why from public.tasks x join gone g on g.agent_id = x.agent_id and g.channel_id = x.channel_id
       where g.why is not null and x.state in ('doing', 'blocked')
       order by x.id for no key update of x skip locked
    loop
      -- Looked at again under the lock: the bot may be back, with this task, since the search.
      select * into t from public.tasks where id = r.id;
      r.why := private.task_bot_gone(t.agent_id, t.channel_id);
      continue when r.why is null;
      perform private.task_release(t, 'released', r.why);
    end loop;
  end if;

  if p_agent_id is null then
    for r in
      with asked as materialized (
        select distinct x.confirm_user_id, x.channel_id from public.tasks x
         where x.state <> 'done' and (p_user_id is null or x.confirm_user_id = p_user_id)
      ), lost as materialized (
        select g.user_id as confirm_user_id, g.channel_id
          from private.readers_gone(array(select a.confirm_user_id from asked a order by a.channel_id, a.confirm_user_id),
                                    array(select a.channel_id from asked a order by a.channel_id, a.confirm_user_id)) g
        union all
        select null, a.channel_id from asked a where a.confirm_user_id is null -- their account is gone
      ), moved as materialized (
        select l.*, private.task_confirmer(l.channel_id, l.confirm_user_id) as next from lost l
      )
      select x.id, m.next from public.tasks x
        join moved m on m.channel_id = x.channel_id and m.confirm_user_id is not distinct from x.confirm_user_id
       where x.state <> 'done' and m.next is distinct from m.confirm_user_id and m.next is not null
       order by x.id for no key update of x skip locked
    loop
      update public.tasks x set confirm_user_id = r.next where x.id = r.id returning * into t;
      perform private.task_log(t, 'confirm_moved', t.state, null, null, t.agent_id);
    end loop;
  end if;

  for r in
    with awaited as materialized (
      select distinct x.waiting_agent_id as bot, x.waiting_user_id as person, x.channel_id from public.tasks x
       where x.state = 'blocked' and (p_agent_id is null or x.waiting_agent_id = p_agent_id) and (p_user_id is null or x.waiting_user_id = p_user_id)
    ), gone as materialized (
      select a.bot, null::uuid as person, a.channel_id from awaited a join public.channels c on c.id = a.channel_id
       where a.bot is not null and private.task_bot_gone(a.bot, a.channel_id) is not null
      union all
      select null, g.user_id, g.channel_id
        from private.readers_gone(array(select a.person from awaited a order by a.channel_id, a.person, a.bot),
                                  array(select a.channel_id from awaited a order by a.channel_id, a.person, a.bot)) g
    )
    select x.id, x.waiting_agent_id from public.tasks x
      join gone g on g.channel_id = x.channel_id and (x.waiting_agent_id = g.bot or x.waiting_user_id = g.person)
     where x.state = 'blocked'
     order by x.id for no key update of x skip locked
  loop
    update public.tasks x set waiting_agent_id = null, waiting_user_id = private.task_confirmer(x.channel_id, x.confirm_user_id)
     where x.id = r.id returning * into t;
    perform private.task_log(t, 'waiting_moved', t.state, null, null, coalesce(r.waiting_agent_id, t.agent_id));
  end loop;
end;
$$;

-- At the end of the transaction, when it has all the locks it needs: in the middle it would
-- hold tasks and still want delivery events, which private.task_lock takes the other way round.
create function private.tasks_someone_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    return null; -- it is being deleted
  elsif tg_argv[0] = 'bot' then
    perform private.tasks_mend(p_agent_id => old.agent_id);
  else
    perform private.tasks_mend(p_user_id => old.user_id);
  end if;
  return null;
end;
$$;
create constraint trigger tasks_bot_left after delete or update of permission on public.channel_members
  deferrable initially deferred
  for each row when (old.kind = 'agent') execute function private.tasks_someone_left('bot');
create constraint trigger tasks_person_left after delete on public.channel_members
  deferrable initially deferred
  for each row when (old.kind = 'human') execute function private.tasks_someone_left('person');
create constraint trigger tasks_person_changed after delete or update of role on public.workspace_members
  deferrable initially deferred
  for each row execute function private.tasks_someone_left('person');
create constraint trigger tasks_bot_revoked after update of status on public.connectors
  deferrable initially deferred
  for each row when (new.status = 'revoked' and old.status <> 'revoked') execute function private.tasks_someone_left('bot');

-- While a channel is paused or archived no time passes for its tasks: when it goes
-- on they get the time back. Of a stretch in which it was both, each minute counts once.
create function private.channel_tasks_clock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lost interval := '0';
begin
  if old.paused_at is not null and new.paused_at is null then
    lost := lost + greatest(coalesce(old.archived_at, now()) - old.paused_at, '0');
  end if;
  if old.archived_at is not null and new.archived_at is null then
    lost := lost + greatest(coalesce(new.paused_at, now()) - old.archived_at, '0');
  end if;
  if lost > '0' then
    with t as (
      update public.tasks x set claimed_until = x.claimed_until + lost
       where x.workspace_id = new.workspace_id and x.channel_id = new.id and x.state = 'doing'
      returning x.assignment_id
    )
    update public.task_assignments a set due_at = a.due_at + lost
      from t where a.id = t.assignment_id and a.state = 'open';
  end if;
  return null;
end;
$$;
create trigger tasks_clock after update of paused_at, archived_at on public.channels
  for each row when (old.paused_at is distinct from new.paused_at or old.archived_at is distinct from new.archived_at)
  execute function private.channel_tasks_clock();

-- Every minute, from hub_task_sweep.
create function private.tasks_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  r record;
  seen record;
begin
  for t in
    select x.* from public.tasks x join public.channels c on c.id = x.channel_id
     where x.state = 'doing' and x.claimed_until <= now() and c.paused_at is null and c.archived_at is null
     order by x.claimed_until limit 1000
       for no key update of x skip locked
  loop
    perform private.task_release(t, 'expired', 'task_overdue');
  end loop;
  -- The message that gave it failed on every computer of its bot, and the bot has not used
  -- the tools: nobody is at it. Not a time-out: work can take longer than that. Pausing a
  -- channel fails what no computer has picked up yet. Each time a bot is given a task has
  -- events of its own, so there is no need to compare times: those of two transactions
  -- that ran at once are in no order.
  for r in
    select x.id from public.tasks x
     cross join lateral (
       select bool_and(d.state = 'failed') as lost from public.delivery_events d
        where d.workspace_id = x.workspace_id and d.message_id = x.message_id and d.agent_id = x.agent_id) f
     where x.state = 'doing' and not x.used_tools and f.lost
     order by x.claimed_until limit 1000
       for no key update of x skip locked
  loop
    -- Looked at again under the lock: it may have been given anew since the search.
    select * into t from public.tasks where id = r.id;
    select bool_and(d.state = 'failed') as lost, (array_agg(d.last_error_code order by d.updated_at desc))[1] as why into seen
      from public.delivery_events d
     where d.workspace_id = t.workspace_id and d.message_id = t.message_id and d.agent_id = t.agent_id;
    continue when seen.lost is not true;
    perform private.task_release(t, 'released', coalesce(seen.why, 'other'));
  end loop;
  perform private.tasks_mend();
end;
$$;

-- As before; the tasks are locked after the events, in the order everything else takes them.
create or replace function public.hub_delete_channel(p_user_id uuid, p_channel_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
set statement_timeout = '120s'
as $$
declare
  ch public.channels;
  n_messages bigint;
  n_files bigint;
begin
  ch := private.channel_to_manage(p_user_id, p_channel_id);
  -- It takes everyone's messages: not for who only manages the channel, such as its creator.
  if not private.has_workspace_role(p_user_id, ch.workspace_id, 'admin') then
    raise exception 'workspace owner or admin required' using errcode = '42501';
  end if;
  perform private.channel_must_stay(ch);
  if p_name is distinct from ch.name then
    raise exception 'name_mismatch: the name given is not the name of this channel' using errcode = '22023';
  end if;

  -- First the events in flight. A poll or sweep holds one while it writes a log
  -- line, which needs the channel's row: a deadlock if that is locked already.
  perform 1 from public.delivery_events e
    where e.workspace_id = ch.workspace_id and e.channel_id = ch.id
      and e.state in ('dispatched', 'delivered', 'accepted', 'processing')
    order by e.id for update;
  perform 1 from public.tasks t
    where t.workspace_id = ch.workspace_id and t.channel_id = ch.id and t.state <> 'done'
    order by t.id for no key update;
  -- The same with the tasks that hub_task_sweep and hub_reassign_task hold.
  perform 1 from public.task_assignments a
    where a.channel_id = ch.id and a.state in ('open', 'timeout')
    order by a.id for update;
  select count(*), coalesce(sum(jsonb_array_length(m.attachments)), 0) into n_messages, n_files
    from public.messages m where m.channel_id = ch.id;
  perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null, 'channel.deleted', 'channel', ch.id::text,
    jsonb_build_object('name', ch.name, 'visibility', ch.visibility, 'messages', n_messages, 'files', n_files,
                       'was_archived', ch.archived_at is not null, 'created_at', ch.created_at));
  delete from public.channels where id = ch.id;
  return jsonb_build_object('channel_id', ch.id, 'deleted', true, 'messages', n_messages, 'files', n_files);
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Keys: the texts of tasks change with those of messages
-- ---------------------------------------------------------------------------
-- One table at a time, no transaction holds rows of two: adding or giving a task holds the
-- task and then looks at messages and goals.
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
  -- The triggers of these three seal what is written plain.
  if n = 0 then
    with todo as (select id from public.goals where text_key is distinct from k order by id limit p_limit for update)
    update public.goals g
       set name = case when g.text_key is null then g.name else private.message_open_strict(g.name_enc, g.text_key) end
      from todo where g.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.tasks where text_key is distinct from k order by id limit p_limit for update)
    update public.tasks t
       set title = case when t.text_key is null then t.title else private.message_open_strict(t.title_enc, t.text_key) end
      from todo where t.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.task_events where (text_key is null and note is not null) or text_key <> k
                  order by id limit p_limit for update)
    update public.task_events e
       set note = case when e.text_key is null then e.note else private.message_open_strict(e.note_enc, e.text_key) end
      from todo where e.id = todo.id;
    get diagnostics n = row_count;
  end if;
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
  -- With no key left on the row their triggers have none to seal with.
  if n = 0 then
    with todo as (select id from public.goals where text_key is not null order by id limit p_limit for update)
    update public.goals g set name = private.message_open_strict(g.name_enc, g.text_key), name_enc = null, text_key = null
      from todo where g.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.tasks where text_key is not null order by id limit p_limit for update)
    update public.tasks t
       set title = private.message_open_strict(t.title_enc, t.text_key), title_enc = null,
           reason = case when t.reason_enc is not null then private.message_open_strict(t.reason_enc, t.text_key) end, reason_enc = null,
           text_key = null
      from todo where t.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.task_events where text_key is not null order by id limit p_limit for update)
    update public.task_events e set note = private.message_open_strict(e.note_enc, e.text_key), note_enc = null, text_key = null
      from todo where e.id = todo.id;
    get diagnostics n = row_count;
  end if;
  return n;
end;
$$;

create or replace function private.message_key_drop(p_key uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if exists (select 1 from private.message_keys where id = p_key and active)
     or exists (select 1 from public.messages where body_key = p_key)
     or exists (select 1 from public.goals where text_key = p_key)
     or exists (select 1 from public.tasks where text_key = p_key)
     or exists (select 1 from public.task_events where text_key = p_key) then
    raise exception 'message key % is still needed', p_key using errcode = '55000';
  end if;
  delete from private.message_keys where id = p_key returning secret_id into sid;
  delete from vault.secrets where id = sid;
end;
$$;

-- The count is of messages and the texts of tasks.
create or replace function private.message_encryption_status()
returns table (key_id uuid, fingerprint text, active boolean, readable boolean, messages bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.fingerprint, k.active, private.message_key_secret(k.id) is not null,
         (select count(*) from public.messages m where m.body_key = k.id)
         + (select count(*) from public.goals g where g.text_key = k.id)
         + (select count(*) from public.tasks t where t.text_key = k.id)
         + (select count(*) from public.task_events e where e.text_key = k.id)
    from private.message_keys k
  union all
  select null, '(plain text)', null, null,
         (select count(*) from public.messages m where m.body_key is null and m.body <> '')
         + (select count(*) from public.goals g where g.text_key is null)
         + (select count(*) from public.tasks t where t.text_key is null)
         + (select count(*) from public.task_events e where e.note is not null);
$$;

-- ---------------------------------------------------------------------------
-- 10. Whose work a bot has, and the order of locks when it goes
-- ---------------------------------------------------------------------------
-- Whether the bot has answered the message of this assignment: what private.messages_task_result
-- takes for a result.
create function private.task_answered(x public.task_assignments)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.messages r
                  where r.channel_id = x.channel_id and r.reply_to_id = x.message_id and r.sender_agent_id = x.agent_id
                    and r.type in ('text', 'task_result'));
$$;

-- The people behind the tasks a bot works on: who added each, who wrote its title, everyone
-- who gave it to this bot. A null among them: someone nobody knows. A task counts while the
-- bot has it, for a day after its last word on it, and for a day after it ran out, was taken
-- away or a person ended it, until the bot hands it in or answers the message that gave it.
-- A claimed task is in no delivery event, so this is asked besides those.
create function private.task_work_people(p_agent_id uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- In plpgsql, so that it is planned for this bot: most bots have few of the tasks.
  return query
  with mine as (
    select t.id from public.agents a join public.tasks t on t.workspace_id = a.workspace_id and t.agent_id = a.id
     where a.id = p_agent_id and t.state in ('doing', 'blocked')
    union
    select e.task_id from public.task_events e
     where e.by_agent_id = p_agent_id and e.at > now() - interval '1 day' and e.kind in ('claimed', 'progress', 'blocked', 'handed_in')
     group by e.task_id
    having (array_agg(e.kind order by e.id desc))[1] <> 'handed_in'
    union
    -- Given to another bot, also when this one was only among several in the message.
    select x.task_id from public.agents a
      join public.task_assignments x on x.workspace_id = a.workspace_id and x.agent_id = a.id
     where a.id = p_agent_id and x.task_id is not null and x.state = 'reassigned' and x.closed_at > now() - interval '1 day'
       and not private.task_answered(x)
       and not exists (select 1 from public.task_events e -- it got the task again, and handed it in
                        where e.task_id = x.task_id and e.by_agent_id = a.id and e.kind = 'handed_in' and e.at >= x.closed_at)
    union
    -- It had the task, and what ended that is less than a day ago. The record of that names
    -- the bot, unless the task went to another one: that is above, or it had claimed it.
    select t.id
      from (select e.task_id from public.task_events e
             where e.agent_id = p_agent_id and e.at > now() - interval '1 day' and e.kind in ('returned', 'done', 'expired', 'released')
            union
            select e.task_id from public.task_events e where e.by_agent_id = p_agent_id and e.kind = 'claimed') c
      join public.tasks t on t.id = c.task_id and t.state_at > now() - interval '1 day'
     cross join lateral (
       select e.id, e.kind from public.task_events e
        where e.task_id = t.id and e.agent_id = p_agent_id and e.to_state = 'doing' and e.kind in ('added', 'given', 'claimed', 'returned')
        order by e.id desc limit 1) got
     where exists (select 1 from public.task_events e
                    where e.task_id = t.id and e.id > got.id and e.at > now() - interval '1 day' and e.kind in ('given', 'returned', 'done', 'expired', 'released'))
       and not exists (select 1 from public.task_events e
                        where e.task_id = t.id and e.id > got.id and e.kind = 'handed_in' and e.by_agent_id = p_agent_id)
       and (got.kind = 'claimed' or not coalesce(private.task_answered(
         (select x from public.task_assignments x where x.task_id = t.id and x.agent_id = p_agent_id order by x.id desc limit 1)), false))
  )
  select distinct p.who
    from mine join public.tasks t on t.id = mine.id
   cross join lateral (
     select private.task_whose(t) as who
     union all
     select w from private.work_started_by(t.source_message_id) w where t.added_by_agent_id is not null and w is not null
     union all
     select t.title_by_user_id where t.title_edited
     union all
     -- Whose message it is. With hub_reassign_task the message stays: then who did that as well.
     -- Nobody did when a bot claims what another one had from the same message.
     select unnest(array_remove(array[w.reassigned_by], null) || private.started_by(x.message_id))
       from public.task_assignments x left join public.task_assignments w on w.reassigned_to = x.id and w.message_id = x.message_id
      where x.task_id = t.id and x.agent_id = p_agent_id) p;
end;
$$;

create or replace function private.holds_work_of_others(p_agent_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.agents a
      join public.delivery_events d on d.workspace_id = a.workspace_id and d.agent_id = a.id
     where a.id = p_agent_id
       -- Also what waits: a webhook or read_channel may have shown it already.
       and (d.state in ('dispatched', 'delivered', 'accepted', 'processing')
            or (d.updated_at > now() - interval '1 day'
                and (d.state = 'timeout' or (d.state = 'failed'
                     and (d.attempt > 0 or exists (select 1 from private.mcp_webhook_deliveries w where w.event_id = d.id))))))
       and private.handed_by(d.message_id, a.id) is distinct from p_user_id)
    or exists (select 1 from private.task_work_people(p_agent_id) who where who is distinct from p_user_id);
$$;

-- As in 20261225100000, with the people of the bot's tasks.
CREATE OR REPLACE FUNCTION public.hub_request_approval(p_token text, p_user_id uuid, p_channel_id uuid, p_reply_to_event_id bigint, p_text text, p_approver_ids uuid[], p_expires_at timestamp with time zone, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors;
  parent public.messages;
  msg public.messages;
  a public.approvals;
  ch_id uuid := p_channel_id;
  ws uuid;
  say text := btrim(coalesce(p_text, ''), E' \t\r\n');
  key text := left(nullif(p_idempotency_key, ''), 200);
  approvers uuid[] := array(select distinct x from unnest(p_approver_ids) x where x is not null);
  counted uuid[];
  starters uuid[];
  stranger uuid;
  unknown boolean;
begin
  if p_token is not null then
    c := private.hub_connector(p_token);
    if p_reply_to_event_id is not null then
      select m.* into parent from public.delivery_events d join public.messages m on m.id = d.message_id
       where d.id = p_reply_to_event_id and d.connector_id = c.id;
      if parent.id is null then
        raise exception 'event not found' using errcode = 'P0002';
      end if;
      ch_id := parent.channel_id;
    end if;
    if ch_id is null then
      raise exception 'channel_id or reply_to_event_id required' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.channel_members cm
      where cm.channel_id = ch_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
        and cm.permission in ('post', 'task')
    ) then
      raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
    end if;
  elsif not private.person_in_channel(p_user_id, ch_id, true) then
    raise exception 'you cannot post in this channel' using errcode = '42501';
  elsif p_user_id = any(approvers) then
    raise exception 'you cannot name yourself as an approver' using errcode = '22023';
  end if;
  select ch.workspace_id into ws from public.channels ch where ch.id = ch_id;

  -- Twice: when another call with the same key gets there first, the second
  -- round finds what it made.
  for round in 1..2 loop
    if key is not null then
      select x.* into a from public.approvals x join public.messages m on m.id = x.request_message_id
       where m.idempotency_key = key
         and (p_token is not null and m.sender_kind = 'agent' and m.sender_agent_id = c.agent_id
              or p_token is null and m.sender_kind = 'human' and m.sender_user_id = p_user_id);
      if a.id is not null then
        if private.approval_json(a)->>'text' is distinct from say then
          raise exception 'this idempotency_key belongs to a request with another text' using errcode = '55000';
        end if;
        return private.approval_json(a) || '{"duplicate": true}';
      end if;
    end if;

    if say = '' or char_length(say) > 4000 then
      raise exception 'text must say what is to be approved, in at most 4000 characters' using errcode = '22023';
    end if;
    if cardinality(approvers) > 20 then
      raise exception 'at most 20 approvers' using errcode = '22023';
    end if;
    select x into stranger from unnest(approvers) x where not private.person_in_channel(x, ch_id, false) limit 1;
    if stranger is not null then
      raise exception 'approver % is not a person who can read this channel', stranger using errcode = '22023';
    end if;
    if p_token is not null then
      -- Nobody approves through a bot what they told it to do. Which message a
      -- request is about is only what the bot says, so everyone it has not
      -- answered yet counts, besides who started the event it gives. Owners and
      -- admins decide anyway; they are left out, so that none does by name once
      -- a member.
      counted := array(select d.message_id from public.delivery_events d
                        where d.agent_id = c.agent_id
                          and (d.id = p_reply_to_event_id or d.state not in ('replied', 'failed')));
      -- Both: started_by knows whom a bot speaks for of its own accord, and
      -- work_started_by whom it answers while it has work of others too.
      -- And the people of the tasks it has: a task it claimed is in no event.
      starters := array(select private.started_by(x) from unnest(counted) x
                        union select private.work_started_by(x) from unnest(counted) x
                        union select x from private.task_work_people(c.agent_id) x);
      -- Where nobody is known to have started it, it may be any of them.
      unknown := exists (select 1 from unnest(counted) x where private.started_by(x) is null)
              or exists (select 1 from private.task_work_people(c.agent_id) x where x is null);
      if unknown then
        select x into stranger from unnest(approvers) x where not private.has_workspace_role(x, ws, 'admin') limit 1;
        if stranger is not null then
          raise exception 'approver % cannot be named: nobody is known to have started this, or something you have not answered or handed in yet (leave approver_ids out: the owner and admins decide)',
            stranger using errcode = '22023';
        end if;
        approvers := '{}';
      end if;
      select x into stranger from unnest(approvers) x
       where x = any(starters) and not private.has_workspace_role(x, ws, 'admin') limit 1;
      if stranger is not null then
        raise exception 'approver % is who asked for this, or for something you have not answered or handed in yet: only someone else can approve it (leave approver_ids out for the owner and admins)',
          stranger using errcode = '22023';
      end if;
      approvers := array(select x from unnest(approvers) x where (x = any(starters)) is not true);
    end if;
    if p_expires_at is not null then
      perform private.task_due_at(ch_id, p_expires_at); -- in the future, at most a year away
    end if;

    begin
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_user_id, sender_agent_id, sender_connector_id, type, body, hop, idempotency_key)
      values
        (ws, ch_id, parent.thread_root_id, parent.id, case when p_token is null then 'human' else 'agent' end::public.sender_kind,
         case when p_token is null then p_user_id end, c.agent_id, c.id, 'approval_request', say,
         case when p_token is null then 0 else least(coalesce(parent.hop, 0) + 1, 100) end, key)
      returning * into msg;
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;
  if msg.id is null then
    raise exception 'this idempotency_key belongs to another message' using errcode = '55000';
  end if;

  insert into public.approvals
    (workspace_id, channel_id, request_message_id, requested_by_agent_id, requested_by_user_id, approver_ids, expires_at)
  values (ws, ch_id, msg.id, c.agent_id, case when p_token is null then p_user_id end, approvers, p_expires_at)
  returning * into a;
  perform private.hub_audit(ws, case when p_token is null then 'human' else 'agent' end::public.actor_kind,
    a.requested_by_user_id, c.agent_id, c.id, 'approval.requested', 'approval', a.id::text,
    jsonb_build_object('channel_id', ch_id, 'message_id', msg.id, 'approver_ids', to_jsonb(approvers), 'expires_at', p_expires_at));
  return private.approval_json(a) || '{"duplicate": false}';
end;
$function$;

-- As before, but the bot's token and events are locked before the bot.
CREATE OR REPLACE FUNCTION private.revoke_connector(p_user_id uuid, p_connector_id uuid, p_reason text, p_cancel_codes boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors;
  n integer;
  codes integer := 0;
begin
  -- In the order of the bot's own calls: its token, its events, itself.
  perform 1 from public.connector_credentials k where k.connector_id = p_connector_id order by k.id for update;
  perform 1 from public.delivery_events d where d.connector_id = p_connector_id
      and d.state in ('dispatched', 'delivered', 'accepted', 'processing') order by d.id for update;
  select * into c from public.connectors where id = p_connector_id for update;
  if c.status = 'revoked' then
    return jsonb_build_object('connector_id', c.id, 'already_revoked', true, 'failed_events', 0);
  end if;

  update public.connectors
     set status = 'revoked', revoked_at = now(), revoked_by = p_user_id,
         revoke_reason = left(p_reason, 500), self_status = null
   where id = c.id;
  update public.connector_credentials set revoked_at = now()
   where connector_id = c.id and revoked_at is null;

  -- A code approved before the revoke (shown in a chat, a terminal history, a
  -- screenshot) must not bring the bot back. The owner can make a new one.
  if p_cancel_codes then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
     where agent_id = c.agent_id and status = 'approved';
    get diagnostics codes = row_count;
  end if;

  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'revoked', last_error = 'connector revoked',
           leased_until = null, next_attempt_at = null
     where d.connector_id = c.id
       and d.state in ('dispatched', 'delivered', 'accepted', 'processing')
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'failed', 'owner', attempt, 'revoked', '{}'::jsonb
    from t
    returning 1
  )
  select count(*) into n from l;

  perform private.hub_audit(c.workspace_id, 'human', p_user_id, c.agent_id, c.id,
    'connector.revoked', 'connector', c.id::text,
    jsonb_build_object('failed_events', n, 'cancelled_codes', codes, 'reason', p_reason));

  return jsonb_build_object('connector_id', c.id, 'failed_events', n, 'cancelled_codes', codes);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_remove_member(p_user_id uuid, p_workspace_id uuid, p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  old_role public.workspace_role;
  conn uuid;
  conns uuid[];
  n integer;
  codes integer;
  revoked integer := 0;
  credentials integer := 0;
begin
  old_role := private.member_to_manage(p_user_id, p_workspace_id, p_member_id, true);

  delete from public.workspace_members
   where workspace_id = p_workspace_id and user_id = p_member_id;
  delete from public.channel_members
   where workspace_id = p_workspace_id and kind = 'human' and user_id = p_member_id;

  -- Codes first: this waits for an exchange in flight, whose connector is then
  -- seen below.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where workspace_id = p_workspace_id and approved_by = p_member_id and status = 'approved';
  get diagnostics codes = row_count;

  -- Then the tokens and events of the bots concerned, before the bots: see revoke_connector.
  conns := array(
    select c.id from public.connectors c
     where c.workspace_id = p_workspace_id and c.status <> 'revoked'
       and (c.paired_by = p_member_id
            or exists (select 1 from public.pairing_codes pc
                       join public.connector_credentials k on k.id = pc.credential_id
                       where k.connector_id = c.id and k.revoked_at is null
                         and pc.approved_by = p_member_id)));
  perform 1 from public.connector_credentials k where k.connector_id = any(conns) order by k.id for update;
  perform 1 from public.delivery_events d where d.connector_id = any(conns)
      and d.state in ('dispatched', 'delivered', 'accepted', 'processing') order by d.id for update;

  for conn in
    select c.id from public.connectors c
     where c.workspace_id = p_workspace_id and c.status <> 'revoked'
       and (c.paired_by = p_member_id
            or exists (select 1 from public.pairing_codes pc
                       join public.connector_credentials k on k.id = pc.credential_id
                       where k.connector_id = c.id and k.revoked_at is null
                         and pc.approved_by = p_member_id))
     order by c.id
     for update of c
  loop
    -- A credential belongs to whoever approved its code.
    update public.connector_credentials k set revoked_at = now()
      from public.connectors c
     where c.id = conn and k.connector_id = c.id and k.revoked_at is null
       and coalesce((select pc.approved_by from public.pairing_codes pc where pc.credential_id = k.id limit 1),
                    c.paired_by) = p_member_id;
    get diagnostics n = row_count;
    if exists (select 1 from public.connector_credentials k
               where k.connector_id = conn and k.revoked_at is null
                 and (k.expires_at is null or k.expires_at > now())) then
      credentials := credentials + n;
      delete from private.mcp_subscriptions s where s.connector_id = conn;
    else
      perform private.revoke_connector(p_user_id, conn, 'member removed', false);
      revoked := revoked + 1;
    end if;
  end loop;

  perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
    'member.removed', 'user', p_member_id::text,
    jsonb_build_object('role', old_role, 'left', p_user_id = p_member_id, 'cancelled_codes', codes,
                       'revoked_connectors', revoked, 'revoked_credentials', credentials));
  return jsonb_build_object('user_id', p_member_id, 'previous_role', old_role, 'cancelled_codes', codes,
    'revoked_connectors', revoked, 'revoked_credentials', credentials);
end;
$function$;

-- What changes a bot: the workspace before the bot, as everything else takes them.

CREATE OR REPLACE FUNCTION public.hub_resume_agent(p_user_id uuid, p_agent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null or a.deleted_at is not null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, a.workspace_id);
  if a.plan_pause is distinct from 'rate' then
    if a.plan_pause is not null then
      raise exception 'plan_limit: this bot comes back by itself when its plan has room again' using errcode = '55000';
    end if;
    return jsonb_build_object('agent_id', a.id, 'resumed', false);
  end if;
  -- Its hour starts over, or the next message would stop it again.
  update public.agents set plan_pause = null, plan_paused_at = null, plan_resumed_at = now() where id = a.id;
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.plan_resumed', 'agent', a.id::text, '{}'::jsonb);
  return jsonb_build_object('agent_id', a.id, 'resumed', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_delete_agent(p_user_id uuid, p_agent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  codes integer;
  live integer;
  left_channels integer;
  new_handle text;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, a.workspace_id);
  if a.deleted_at is not null then
    return jsonb_build_object('agent_id', a.id, 'handle', a.deleted_handle, 'already_deleted', true);
  end if;

  -- Codes first: this waits for an exchange in flight on the same code.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where agent_id = a.id and status in ('pending', 'approved');
  get diagnostics codes = row_count;

  perform 1 from public.connectors c where c.agent_id = a.id for update;
  select count(*) into live from public.connectors c
   where c.agent_id = a.id and c.status <> 'revoked';
  if live > 0 then
    raise exception 'bot @% is still connected; revoke its connection first', a.handle
      using errcode = '55000';
  end if;

  delete from public.channel_members where agent_id = a.id and kind = 'agent';
  get diagnostics left_channels = row_count;

  new_handle := 'deleted-' || left(replace(a.id::text, '-', ''), 12);
  update public.agents
     set handle = new_handle,
         deleted_handle = a.handle,
         deleted_at = now(),
         deleted_by = p_user_id,
         archived_at = coalesce(archived_at, now()),
         updated_at = now()
   where id = a.id;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.deleted', 'agent', a.id::text,
    jsonb_build_object('handle', a.handle, 'cancelled_codes', codes, 'left_channels', left_channels));

  return jsonb_build_object('agent_id', a.id, 'handle', a.handle,
    'cancelled_codes', codes, 'left_channels', left_channels);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_bot_duty(p_user_id uuid, p_agent_id uuid, p_channel_id uuid, p_duty text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  old text;
  new_ text := nullif(btrim(regexp_replace(coalesce(p_duty, ''), '\s+', ' ', 'g')), '');
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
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
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_bot_permission(p_user_id uuid, p_agent_id uuid, p_layer text, p_channel_id uuid, p_action text, p_allowed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  n integer;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_layer = 'bot_owner' then
    if p_user_id is distinct from private.bot_owner(a.id) then
      raise exception 'only the owner of the bot can change this' using errcode = '42501';
    end if;
    if p_channel_id is not null then
      raise exception 'the bot''s owner sets it for every channel' using errcode = '22023';
    end if;
  elsif p_layer = 'workspace' then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
    if p_channel_id is not null and not exists (
      select 1 from public.channels c where c.id = p_channel_id and c.workspace_id = a.workspace_id) then
      raise exception 'channel not found' using errcode = 'P0002';
    end if;
  else
    raise exception 'layer must be bot_owner or workspace' using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('wake_bots', 'create_tasks', 'attach_files') then
    raise exception 'action must be wake_bots, create_tasks or attach_files' using errcode = '22023';
  end if;
  if p_allowed is null then
    raise exception 'allowed must be true or false' using errcode = '22023';
  end if;

  if p_allowed then
    delete from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action and b.channel_id is not distinct from p_channel_id;
  else
    insert into public.bot_permission_blocks (workspace_id, agent_id, channel_id, layer, action, set_by)
    values (a.workspace_id, a.id, p_channel_id, p_layer, p_action, p_user_id)
    on conflict on constraint bot_permission_blocks_once do nothing;
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.permission_changed', 'agent', a.id::text,
      jsonb_build_object('layer', p_layer, 'channel_id', p_channel_id, 'action', p_action, 'allowed', p_allowed));
  end if;
  return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'channel_id', p_channel_id, 'action', p_action,
                            'allowed', p_allowed, 'changed', n > 0);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_agent_face(p_user_id uuid, p_agent_id uuid, p_face text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  new_ text := nullif(btrim(p_face), '');
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  if new_ !~ '^[0-9]{1,2} [a-z]{1,10} [a-z]{1,10} [0-9]{1,2} [a-z]{1,10} [a-z]{1,10}$' then
    raise exception 'face must be six parts: head top ears eyes mouth plate' using errcode = '22023';
  end if;
  if new_ is distinct from a.face then
    update public.agents set face = new_ where id = a.id;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.face_changed', 'agent', a.id::text, jsonb_build_object('from', a.face, 'to', new_));
  end if;
  return jsonb_build_object('agent_id', a.id, 'handle', a.handle, 'face', new_);
end;
$function$;

CREATE OR REPLACE FUNCTION private.icon_agent(p_user_id uuid, p_agent_id uuid)
 RETURNS agents
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  return a;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_rename_agent(p_user_id uuid, p_agent_id uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  new_ text := private.clean_name(p_name);
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for no key update;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  if new_ is distinct from a.display_name then
    perform private.check_name(a.workspace_id, new_, 80, null, a.id);
    update public.agents set display_name = new_ where id = a.id;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.renamed', 'agent', a.id::text, jsonb_build_object('from', a.display_name, 'to', new_));
  end if;
  return jsonb_build_object('agent_id', a.id, 'handle', a.handle, 'display_name', new_);
end;
$function$;

-- A bot that is about to lose some of what waits for it: those events, then the bot. An
-- event that comes in between belongs before the bot too, so then it starts over.
create function private.bot_and_waiting(p_agent_id uuid)
returns public.agents
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  had bigint[];
begin
  loop
    begin
      had := array(select d.id from public.agents g join public.delivery_events d on d.workspace_id = g.workspace_id and d.agent_id = g.id
                    where g.id = p_agent_id and d.state = 'dispatched' order by d.id for update of d);
      select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update; -- messages_dispatch waits for it
      if exists (select 1 from public.delivery_events d
                  where d.workspace_id = a.workspace_id and d.agent_id = a.id and d.state = 'dispatched' and d.id <> all (had)) then
        raise exception 'again' using errcode = 'BT001';
      end if;
      return a;
    exception when sqlstate 'BT001' then null;
    end;
  end loop;
end;
$$;

CREATE OR REPLACE FUNCTION public.hub_set_bot_audience(p_user_id uuid, p_agent_id uuid, p_audience text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  n integer := 0;
begin
  if p_audience is null or p_audience not in ('owner', 'members') then
    raise exception 'audience must be owner or members' using errcode = '22023';
  end if;
  a := private.bot_and_waiting(p_agent_id);
  if a.id is null or not private.has_workspace_role(p_user_id, a.workspace_id, 'member') then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    raise exception 'only the owner of the bot can change this' using errcode = '42501';
  end if;
  if a.audience = p_audience then
    return jsonb_build_object('agent_id', a.id, 'audience', a.audience, 'failed_events', 0);
  end if;
  update public.agents set audience = p_audience where id = a.id;

  if p_audience = 'owner' then
    n := private.bot_audience_end(a.id, 'owner');
  end if;
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.audience_changed', 'agent', a.id::text, jsonb_build_object('audience', p_audience, 'failed_events', n));
  return jsonb_build_object('agent_id', a.id, 'audience', p_audience, 'failed_events', n);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_set_human_only(p_user_id uuid, p_agent_id uuid, p_human_only boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.agents;
  n integer := 0;
begin
  if p_human_only is null then
    raise exception 'human_only must be true or false' using errcode = '22023';
  end if;
  a := private.bot_and_waiting(p_agent_id);
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if not private.has_workspace_role(p_user_id, a.workspace_id, 'owner') then
    raise exception 'workspace owner required' using errcode = '42501';
  end if;
  if a.human_only = p_human_only then
    return jsonb_build_object('agent_id', a.id, 'human_only', a.human_only, 'failed_events', 0);
  end if;

  update public.agents set human_only = p_human_only where id = a.id;

  if p_human_only then
    with t as (
      update public.delivery_events d
         set state = 'failed', last_error_code = 'human_only',
             last_error = 'the bot now takes only direct orders from people',
             leased_until = null, next_attempt_at = null
        from public.messages m
       where m.id = d.message_id
         and d.agent_id = a.id
         and d.state = 'dispatched'
         and not private.is_direct_human_mention(m, a.id)
      returning d.*
    ), l as (
      insert into public.message_state_log
        (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
         state, component, attempt, reason_code, detail)
      select workspace_id, channel_id, message_id, id, connector_id,
             'failed', 'owner', attempt, 'human_only', '{}'::jsonb
      from t
      returning 1
    )
    select count(*) into n from l;
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.human_only_changed', 'agent', a.id::text,
    jsonb_build_object('human_only', p_human_only, 'failed_events', n));

  return jsonb_build_object('agent_id', a.id, 'human_only', p_human_only, 'failed_events', n);
end;
$function$;

-- It has the bot already. What someone uses right now is left for private.plan_sweep, in a minute.
CREATE OR REPLACE FUNCTION private.plan_close_waiting(p_agent_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
begin
  for r in
    update public.delivery_events e
       set state = 'failed', last_error_code = 'plan_paused', last_error = 'the bot is paused by its plan: ' || p_reason,
           leased_until = null, next_attempt_at = null
     where e.id in (select d.id from public.delivery_events d
                     where d.agent_id = p_agent_id and d.state = 'dispatched'
                       and (d.leased_until is null or d.leased_until < now())
                     order by d.id for update skip locked)
    returning e.*
  loop
    perform private.hub_log(r.workspace_id, r.channel_id, r.message_id, r.id, r.connector_id,
      'failed', 'hub', r.attempt, 'plan_paused', jsonb_build_object('agent_id', p_agent_id, 'plan', p_reason));
  end loop;
  for r in
    update public.task_assignments t set state = 'plan_paused'
     where t.id in (select x.id from public.task_assignments x
                     where x.agent_id = p_agent_id and x.state = 'open' order by x.id for no key update skip locked)
    returning t.*
  loop
    perform private.hub_log(r.workspace_id, r.channel_id, r.message_id, null, null,
      'failed', 'hub', null, 'plan_paused', jsonb_build_object('agent_id', p_agent_id, 'plan', p_reason));
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_delete_account(p_user_id uuid, p_workspaces uuid[] DEFAULT '{}'::uuid[], p_shared uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w record;
  touched uuid[];
  gone uuid[] := '{}';
  given uuid[] := coalesce(p_workspaces, '{}') || coalesce(p_shared, '{}');
  others boolean;
  lefts integer := 0;
begin
  perform 1 from auth.users u where u.id = p_user_id;
  if not found then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  -- The locks in the order everything else takes them: the workspace (joining, approving,
  -- renaming), the code (its exchange), and only then the account (not_while_deleting).
  -- The other way round, each could wait for the other. No key update, as in
  -- private.member_to_manage: an exchange in flight still writes to the audit log.
  touched := private.account_workspaces(p_user_id);
  perform 1 from public.workspaces x where x.id = any (touched) order by x.id for no key update;
  perform 1 from public.pairing_codes c
    where c.status = 'approved' and (c.approved_by = p_user_id
          or c.workspace_id in (select x.id from public.workspaces x where x.owner_id = p_user_id))
    order by c.id for update;
  perform pg_advisory_xact_lock(private.account_deletion_key(p_user_id));
  if touched is distinct from private.account_workspaces(p_user_id) then
    raise exception 'account_busy: its workspaces changed just now, run this again' using errcode = '55000';
  end if;
  if private.used_e2e(p_user_id) then
    raise exception 'e2e_account: this account has used end-to-end encrypted channels, see docs/account-deletion.md' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(given) g (id)
             where not exists (select 1 from public.workspaces x where x.id = g.id and x.owner_id = p_user_id)
               -- Gone already: the same command again, after a stop halfway.
               and not exists (select 1 from private.account_deletions d
                               where d.user_id = p_user_id and g.id = any (d.workspace_ids)
                                 and not exists (select 1 from public.workspaces x where x.id = g.id))) then
    raise exception 'not_theirs: a workspace named here is not owned by this account' using errcode = '22023';
  end if;

  for w in select x.id, x.name from public.workspaces x where x.owner_id = p_user_id order by x.id loop
    others := exists (select 1 from public.workspace_members m where m.workspace_id = w.id and m.user_id <> p_user_id);
    if others and not (w.id = any (coalesce(p_shared, '{}'))) then
      raise exception 'workspace_shared: other people are in workspace % (%)', w.id, w.name using errcode = '55000';
    elsif not (w.id = any (given)) then
      raise exception 'workspace_owned: this account owns workspace % (%)', w.id, w.name using errcode = '55000';
    end if;
    gone := gone || w.id;
  end loop;

  if exists (select 1 from private.invite_settings s where s.admin_user_id = p_user_id) then
    raise exception 'invite_admin: this account manages the invite codes, give that to someone else first' using errcode = '55000';
  end if;

  -- The bots that end, in the order a bot's own call takes them: its token (private.hub_connector
  -- notes when it was used), what it is answering (hub_send_message), and last the connector.
  perform 1 from public.connector_credentials k join public.connectors c on c.id = k.connector_id
    where k.revoked_at is null
      and (c.workspace_id = any (gone) or c.paired_by = p_user_id
           or c.id in (select x.connector_id from public.pairing_codes x where x.approved_by = p_user_id))
    order by k.id for no key update of k;
  -- Before the events: a bot's call on a task holds its channel and then wants them.
  perform 1 from public.channels ch where ch.workspace_id = any (gone) order by ch.id for no key update;
  perform 1 from public.delivery_events e
    where e.state in ('dispatched', 'delivered', 'accepted', 'processing')
      and (e.workspace_id = any (gone)
           or e.connector_id in (select c.id from public.connectors c where c.paired_by = p_user_id
                                 union select c.connector_id from public.pairing_codes c where c.approved_by = p_user_id))
    order by e.id for update;

  insert into private.account_deletions as d (user_id, workspace_ids) values (p_user_id, gone)
  on conflict (user_id) do update
    set state = 'running', done_at = null,
        workspace_ids = array(select distinct unnest(d.workspace_ids || excluded.workspace_ids));

  delete from public.workspaces x where x.id = any (gone);
  -- Leaves the others, which ends the bots and codes they connected there.
  for w in select m.workspace_id as id from public.workspace_members m where m.user_id = p_user_id order by m.workspace_id loop
    perform public.hub_remove_member(p_user_id, w.id, p_user_id);
    lefts := lefts + 1;
  end loop;
  -- Leaving cancels these. One left over would refuse the account's end: an approved code needs its person.
  update public.pairing_codes c set status = 'cancelled', cancelled_at = now()
   where c.approved_by = p_user_id and c.status = 'approved';
  delete from private.mcp_connectors c where c.user_id = p_user_id;
  update private.invite_redemptions r
     set email = null,
         email_normalized = case when r.kind = 'trial' and r.email_normalized is not null
                                 then private.trial_email_mark(r.email_normalized) end
   where r.user_id = p_user_id and r.email is not null;
  update public.audit_log a set detail = '{"erased": true}'::jsonb
   where a.action = 'member.renamed' and a.target_type = 'user' and a.target_id = p_user_id::text
     and a.detail <> '{"erased": true}'::jsonb;

  return jsonb_build_object('user_id', p_user_id, 'deleted_workspaces', to_jsonb(gone), 'left_workspaces', lefts);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 11. Who may call what
-- ---------------------------------------------------------------------------
revoke all on function
  private.tasks_seal(), private.goals_seal(), private.task_events_seal(), private.task_events_append_only(), private.tasks_row_gone(),
  private.can_read_tasks(uuid), private.tasks_json(uuid[]), private.tasks_json_for_bot(uuid[]), private.my_task_channels(uuid),
  private.task_log(public.tasks, text, text, uuid, uuid, uuid, public.reason_code, text), private.task_title(public.messages),
  private.task_line(text, integer, text), private.task_note(text), private.task_confirmer(uuid, uuid), private.task_bot_posts(uuid, uuid), private.task_bot_gone(uuid, uuid),
  private.task_lock(uuid, boolean), private.task_for_person(uuid, uuid), private.task_require_manager(uuid, public.tasks),
  private.task_end_delivery(public.tasks, uuid, public.lifecycle_component), private.task_skip_delivery(public.tasks),
  private.task_give(public.tasks, uuid, uuid, text, timestamptz, text),
  private.task_release(public.tasks, text, public.reason_code, uuid, text), private.task_extend(uuid),
  private.task_bot_known(uuid, uuid), private.task_of_request(public.messages, uuid), private.task_work_people(uuid), private.task_answered(public.task_assignments),
  private.task_whose(public.tasks), private.task_claim_block(public.tasks, public.channels, uuid), private.task_for_bot(uuid, uuid), private.task_of_reply(public.messages),
  private.messages_task_lock(), private.messages_task_reply(), private.readers_gone(uuid[], uuid[]), private.tasks_mend(uuid, uuid), private.tasks_someone_left(),
  private.channel_tasks_clock(), private.tasks_sweep(), private.bot_and_waiting(uuid),
  public.task_list(uuid, uuid, integer), public.task_history(uuid),
  public.hub_task_add(uuid, uuid, text, uuid, uuid, timestamptz), public.hub_task_edit(uuid, uuid, text, uuid, boolean),
  public.hub_goal_save(uuid, uuid, uuid, text), public.hub_task_give(uuid, uuid, uuid, text, timestamptz),
  public.hub_task_decide(uuid, uuid, text, text), public.hub_task_list(text, uuid), public.hub_task_claim(text, uuid),
  public.hub_task_report(text, uuid, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  private.tasks_json(uuid[]), private.tasks_json_for_bot(uuid[]), private.task_log(public.tasks, text, text, uuid, uuid, uuid, public.reason_code, text),
  private.task_title(public.messages), private.task_line(text, integer, text), private.task_note(text),
  private.task_bot_posts(uuid, uuid), private.task_bot_gone(uuid, uuid), private.task_for_person(uuid, uuid),
  private.task_require_manager(uuid, public.tasks), private.task_end_delivery(public.tasks, uuid, public.lifecycle_component), private.task_skip_delivery(public.tasks),
  private.task_give(public.tasks, uuid, uuid, text, timestamptz, text),
  private.task_release(public.tasks, text, public.reason_code, uuid, text), private.task_extend(uuid),
  private.task_bot_known(uuid, uuid), private.task_of_request(public.messages, uuid), private.task_work_people(uuid), private.task_answered(public.task_assignments),
  private.task_whose(public.tasks), private.task_claim_block(public.tasks, public.channels, uuid), private.task_for_bot(uuid, uuid), private.tasks_sweep(), private.bot_and_waiting(uuid),
  public.hub_task_add(uuid, uuid, text, uuid, uuid, timestamptz), public.hub_task_edit(uuid, uuid, text, uuid, boolean),
  public.hub_goal_save(uuid, uuid, uuid, text), public.hub_task_give(uuid, uuid, uuid, text, timestamptz),
  public.hub_task_decide(uuid, uuid, text, text), public.hub_task_list(text, uuid), public.hub_task_claim(text, uuid),
  public.hub_task_report(text, uuid, text, text, text)
to service_role;
grant execute on function private.can_read_tasks(uuid), public.task_list(uuid, uuid, integer), public.task_history(uuid) to authenticated;


-- From supabase/db-functions/private.messages_dispatch.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.messages_dispatch()'::regprocedure) is distinct from '232cb9f0a4135c51eb63a702b1d17575' then
    raise exception 'private.messages_dispatch is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION private.messages_dispatch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  targets uuid[];
  target uuid;
  over_budget boolean;
  blocked text;
  connector_ids uuid[];
  conn_id uuid;
  seq bigint;
  ev_id bigint;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents'
     -- What gives a task to one bot (private.task_give) wakes no other.
     and not exists (select 1 from public.tasks t where t.message_id = new.id) then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      join public.agents a on a.id = cm.agent_id
      -- A human-only bot has to be @mentioned.
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and not a.human_only);
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  -- Counted once, or a message could wake one bot and find the budget used up for the next.
  over_budget := private.channel_budget_used_up(ch);
  foreach target in array targets loop
    select w.blocked, w.connector_ids into blocked, connector_ids
    from private.wake_block(new, ch, over_budget, target, null) as w;
    if blocked is not null then
      -- The message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null, 'failed',
        case when blocked = 'agent_not_running' then 'dispatcher' else 'hub' end::public.lifecycle_component,
        null, blocked::public.reason_code,
        jsonb_build_object('agent_id', target, 'not_woken', true) || case blocked
          when 'not_in_channel' then '{}'
          when 'human_only' then jsonb_build_object('hop', new.hop)
          when 'bot_audience' then jsonb_build_object('owner_id', private.bot_owner(target))
          when 'plan_paused' then jsonb_build_object('plan', private.plan_block(target))
          when 'agent_not_running' then jsonb_build_object('why',
            case when new.e2e is null then 'no paired connector' else 'no computer with the key' end)
          when 'bot_permission' then jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit,
            'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots'))
          else jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit) end);
      continue;
    end if;

    foreach conn_id in array connector_ids loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn_id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn_id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn_id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
    end loop;
  end loop;

  return new;
end;
$function$;

-- From supabase/db-functions/public.hub_reassign_task.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_reassign_task(uuid,bigint,uuid,timestamp with time zone)'::regprocedure) is distinct from 'c8d37264239342951a3c636f6cbf9a16' then
    raise exception 'public.hub_reassign_task is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_reassign_task(p_user_id uuid, p_assignment_id bigint, p_agent_id uuid, p_due_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.task_assignments;
  t public.tasks;
  m public.messages;
  ch public.channels;
  d public.delivery_events;
  blocked text;
  connector_ids uuid[];
  conn_id uuid;
  seq bigint;
  ev_id bigint;
  new_id bigint;
  due timestamptz;
  old_state text;
begin
  select * into a from public.task_assignments where id = p_assignment_id;
  if a.id is null then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  select * into m from public.messages where id = a.message_id;
  if not private.can_reassign_task(p_user_id, m) then
    raise exception 'only the sender of the task or a workspace owner or admin may reassign it' using errcode = '42501';
  end if;
  if p_agent_id is null then
    raise exception 'agent_id required' using errcode = '22023';
  end if;

  if a.task_id is not null then
    -- As private.task_lock: a person's call on a task.
    perform 1 from public.workspaces w where w.id = a.workspace_id for share;
    perform 1 from public.channels c where c.id = a.channel_id for share;
    if not private.can_reassign_task(p_user_id, m) then
      raise exception 'only the sender of the task or a workspace owner or admin may reassign it' using errcode = '42501';
    end if;
  end if;
  -- Events before the assignment, the order hub_send_message locks them in.
  perform 1 from public.delivery_events e
  where e.message_id = a.message_id and e.agent_id = a.agent_id order by e.id for update;
  -- What the list says of it, if it is there (20261227020000).
  select * into t from public.tasks x where x.message_id = a.message_id for no key update;
  old_state := t.state;
  -- The same people as in hub_task_give.
  if t.id is not null and t.state <> 'open' then
    perform private.task_require_manager(p_user_id, t);
  end if;
  select * into a from public.task_assignments where id = p_assignment_id for update;
  if a.state not in ('open', 'timeout', 'plan_paused') then
    raise exception 'this task is already %', a.state using errcode = '55000';
  end if;
  due := private.task_due_at(a.channel_id, p_due_at);

  select * into ch from public.channels where id = a.channel_id;
  select w.blocked, w.connector_ids into blocked, connector_ids
  from private.wake_block(m, ch, private.channel_budget_used_up(ch), p_agent_id, p_user_id) as w;
  if blocked <> 'agent_not_running' then -- that one comes after "already has or had"
    raise exception '%', case blocked
        when 'channel_archived' then 'channel_archived: this channel is archived; nobody can post in it, and bots cannot read it, until it is restored'
        when 'channel_paused' then 'channel_paused: the channel is paused'
        when 'hop_limit' then 'hop_limit: the task is at the channel''s hop limit'
        when 'budget_exceeded' then private.channel_budget_message(ch)
        when 'own_task' then 'the bot that sent a task cannot be given it'
        when 'not_in_channel' then 'not_in_channel: the bot is not in this channel or may not post in it'
        when 'human_only' then 'human_only: the bot only takes a person''s direct @mention'
        when 'bot_audience' then 'bot_audience: the bot only listens to its owner'
        when 'plan_paused' then format('plan_paused: the bot is paused by its plan (%s)', private.plan_block(p_agent_id))
      end using errcode = '55000';
  end if;

  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at, task_id)
  values (a.workspace_id, a.channel_id, a.message_id, p_agent_id, due, a.task_id)
  on conflict (message_id, agent_id) do nothing
  returning id into new_id;
  if new_id is null then
    raise exception 'the bot already has or had this task' using errcode = '55000';
  end if;
  if blocked = 'agent_not_running' then
    raise exception 'agent_not_running: the bot has no paired connector' using errcode = '55000';
  end if;
  update public.task_assignments
     set state = 'reassigned', reassigned_to = new_id, reassigned_by = p_user_id, closed_at = now()
   where id = a.id;

  -- The former bot: close what it has not finished.
  for d in
    update public.delivery_events e
       set state = 'failed', last_error_code = 'reassigned', last_error = 'the task was given to another bot',
           leased_until = null, next_attempt_at = null
     where e.message_id = a.message_id and e.agent_id = a.agent_id
       and e.state not in ('replied', 'failed', 'timeout')
    returning e.*
  loop
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
      'failed', 'owner', d.attempt, 'reassigned',
      jsonb_build_object('agent_id', a.agent_id, 'to_agent_id', p_agent_id));
  end loop;

  -- The new bot: one event per live connector, as messages_dispatch does.
  foreach conn_id in array connector_ids loop
    update public.connectors set last_event_seq = last_event_seq + 1
    where id = conn_id
    returning last_event_seq into seq;
    insert into public.delivery_events
      (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
    values (a.workspace_id, a.channel_id, a.message_id, conn_id, p_agent_id, seq)
    returning id into ev_id;
    perform private.hub_log(a.workspace_id, a.channel_id, a.message_id, ev_id, conn_id,
      'dispatched', 'dispatcher', 0, null,
      jsonb_build_object('agent_id', p_agent_id, 'event_seq', seq, 'reassigned_from', a.agent_id));
  end loop;

  -- Only the bot that has the task, or had it last, hands it on: what the others the
  -- message went to do is no part of it.
  if t.assignment_id = a.id and t.state <> 'done' then
    update public.tasks x
       set state = 'doing', state_at = now(), agent_id = p_agent_id, assignment_id = new_id, claimed_until = due,
           handed_in = null, used_tools = false,
           reason = null, reason_enc = null, reason_code = null, waiting_user_id = null, waiting_agent_id = null
     where x.id = t.id returning * into t;
    perform private.task_log(t, 'given', old_state, p_user_id, null, p_agent_id);
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, p_agent_id, null,
    'task.reassigned', 'message', a.message_id::text,
    jsonb_build_object('from_assignment_id', a.id, 'from_agent_id', a.agent_id, 'from_state', a.state,
                       'to_assignment_id', new_id, 'to_agent_id', p_agent_id, 'due_at', due));
  return jsonb_build_object('assignment_id', new_id, 'message_id', a.message_id,
                            'agent_id', p_agent_id, 'due_at', due);
end;
$function$;

-- From supabase/db-functions/public.hub_sweep.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_sweep()'::regprocedure) is distinct from 'a1144a71db9261acfc5263884a07d3b3' then
    raise exception 'public.hub_sweep is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  n_timeout integer;
  n_dead integer;
begin
  with t as (
    update public.delivery_events d
       set state = 'timeout', last_error_code = 'processing_timeout',
           last_error = 'no reply within the channel processing timeout',
           leased_until = null, next_attempt_at = null
     where d.id in (select x.id from public.delivery_events x join public.channels c on c.id = x.channel_id
                     where x.state in ('delivered', 'accepted', 'processing')
                       and x.updated_at < now() - make_interval(secs => c.processing_timeout_seconds)
                     order by x.id for update of x skip locked) -- in use: next time
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'timeout', 'hub', attempt, 'processing_timeout', '{}'::jsonb
    from t
    returning 1
  )
  select count(*) into n_timeout from l;

  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'retry_exhausted',
           last_error = 'lease expired on every attempt without an ACK',
           leased_until = null, next_attempt_at = null, dead_lettered_at = now()
     where d.id in (select x.id from public.delivery_events x
                     where x.state = 'dispatched' and x.attempt >= 6 and x.leased_until < now()
                     order by x.id for update skip locked)
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'failed', 'hub', attempt, 'retry_exhausted', '{"dead_letter": true}'::jsonb
    from t
    returning 1
  )
  select count(*) into n_dead from l;

  perform private.channel_close_waiting();
  return jsonb_build_object('timed_out', n_timeout, 'dead_lettered', n_dead);
end;
$function$;

-- From supabase/db-functions/public.hub_task_sweep.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_task_sweep()'::regprocedure) is distinct from 'c8cd0b0e066aefca0dfe50b5fda68d46' then
    raise exception 'public.hub_task_sweep is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_task_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  n integer;
begin
  -- A bot stopped by its plan did not run out of time.
  perform private.plan_sweep();
  perform private.tasks_sweep();
  with t as (
    update public.task_assignments a set state = 'timeout'
     where a.id in (select y.id from public.task_assignments y where y.state = 'open' and y.due_at <= now()
                     order by y.id for no key update skip locked) -- in use: next time
       -- No time passes for a task that is blocked, or in a channel that stands still.
       and not exists (select 1 from public.tasks x join public.channels c on c.id = x.channel_id
                        where x.assignment_id = a.id
                          and (x.state = 'blocked'
                               or (x.state = 'doing' and (c.paused_at is not null or c.archived_at is not null))))
    returning a.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, state, component, reason_code, detail)
    select workspace_id, channel_id, message_id, 'timeout', 'hub', 'task_overdue',
           jsonb_build_object('agent_id', agent_id, 'due_at', due_at)
    from t
    returning 1
  )
  select count(*) into n from l;
  return n;
end;
$function$;

