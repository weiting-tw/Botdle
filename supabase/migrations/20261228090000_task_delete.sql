-- A person deletes a task from the list. The message it came from and all answers stay, and the
-- message can be added again.
--
-- The row goes for good, and task_events with it, as they do with a channel: its trigger lets rows
-- go with their task. A mark on the row would have to be known to everything that reads or changes
-- public.tasks, some twenty functions, and one forgotten would show or wake half a task.
-- What stays, without the title or any other text:
--   audit_log                     task.deleted: who, which channel and message, how the task stood
--   message_state_log             that it ended, on the message it came from and those that gave it
--   private.deleted_tasks         that there was one, so that a bot still at it is told
--   private.deleted_task_people   whose work its bots had: a bot can't name them to approve for a
--                                 day (private.task_work_people), or deleting a task would let it
--
-- The page: Realtime tells nobody of a deleted row when they ask for one workspace, because only its id
-- is in the event. The row in message_state_log, which every reader of the channel gets, says it.
--
-- Changes no data. Apply it before the api function and the page that use it; the mcp function and the
-- connector stay as they are. As 20261227040000 it gives up when it has to wait 0.8 seconds for a lock: then nothing
-- has changed, and it is run again. Apply the whole file in one transaction: set local holds only inside one.
--
-- It replaces four functions and stops, before it changes anything, when one of them is not as in the
-- migrations before this one: private.task_lock, private.task_for_bot, private.task_work_people (all three
-- from 20261227040000_tasks) and private.waiting_on_me (20261227041000).
--
-- To go back, in this order:
-- 1. Put the page and the api function back as they were.
-- 2. Create those four functions again as in the migrations named above.
-- 3. drop function public.hub_task_delete(uuid, uuid), private.task_delete(public.tasks, uuid), private.task_work(uuid),
--      private.task_was_deleted(uuid), private.task_deleted_says();
--    drop table private.deleted_task_people, private.deleted_tasks;
--    and the nightly job botdle-cron-history again as in 20261224062629_idle_load.
-- Deleted tasks don't come back.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.task_lock(uuid,boolean)', 'f145eade5e82ba444e54acfc66f60bb4'),
    ('private.task_for_bot(uuid,uuid)', 'a7a52737333fd927d1a77ee60525a1f7'),
    ('private.task_work_people(uuid)', '14b478b6d74b8645d0d23d3f52a84150'),
    ('private.waiting_on_me(uuid)', 'd57faaa793ef64c86b8c5ce3fa97a0ad')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = f.signature::regprocedure) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

create table private.deleted_tasks (
  task_id uuid primary key,
  source_message_id uuid not null references public.messages (id) on delete cascade,
  deleted_at timestamptz not null default now()
);
create index deleted_tasks_message_idx on private.deleted_tasks (source_message_id);
-- user_id is null for someone nobody knows, as in private.task_work_people. No foreign keys to people and bots:
-- writing one locks the person's row while the task is locked, and deleting an account takes those the other way
-- round. Who is gone is seen when it is read, and the rows are gone after a day.
create table private.deleted_task_people (
  task_id uuid not null references private.deleted_tasks (task_id) on delete cascade,
  agent_id uuid not null,
  user_id uuid
);
create index deleted_task_people_agent_idx on private.deleted_task_people (agent_id);
create index deleted_task_people_task_idx on private.deleted_task_people (task_id);
alter table private.deleted_tasks enable row level security;
alter table private.deleted_task_people enable row level security;
revoke all on private.deleted_tasks, private.deleted_task_people from public, anon, authenticated, service_role;

-- The nightly clean-up of 20261224062629, with these two. People count for a day (private.task_work_people). The task
-- itself for as long as its message could come back in private.waiting_on_me, which looks 30 days back.
select cron.schedule('botdle-cron-history', '23 3 * * *', $$
  delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval '3 days';
  delete from private.deleted_task_people x using private.deleted_tasks d where d.task_id = x.task_id and d.deleted_at < now() - interval '1 day';
  delete from private.deleted_tasks where deleted_at < now() - interval '30 days';
$$);

create function private.task_was_deleted(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.deleted_tasks d where d.task_id = p_task_id);
$$;

-- What a bot reads that is still at it.
create function private.task_deleted_says()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'task_deleted: a person deleted this task; there is nothing left to do or hand in';
$$;

-- As in 20261227040000. Deleted while this waited for the lock: a bot is told.
create or replace function private.task_lock(p_task_id uuid, p_for_bot boolean)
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
        raise exception '%', case when p_for_bot and private.task_was_deleted(p_task_id) then private.task_deleted_says() else 'task not found' end
          using errcode = 'P0002';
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

-- As in 20261227040000. A bot of its channel is told that a task was deleted; any other, as ever,
-- only that it is not there.
create or replace function private.task_for_bot(p_agent_id uuid, p_task_id uuid)
returns public.tasks
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tasks;
begin
  select * into t from public.tasks where id = p_task_id;
  if t.id is null and private.bot_in_channel(p_agent_id, (
       select m.channel_id from private.deleted_tasks d join public.messages m on m.id = d.source_message_id where d.task_id = p_task_id)) then
    raise exception '%', private.task_deleted_says() using errcode = 'P0002';
  elsif t.id is null or not private.bot_in_channel(p_agent_id, t.channel_id) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  t := private.task_lock(p_task_id, true);
  if not private.bot_in_channel(p_agent_id, t.channel_id) then
    raise exception 'task not found' using errcode = 'P0002';
  end if;
  return t;
end;
$$;

-- What private.task_work_people was, with the task beside each person.
create function private.task_work(p_agent_id uuid)
returns table (task_id uuid, who uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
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
  select distinct t.id, p.who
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

-- As in 20261227040000, also of tasks that were deleted: for a day, whether the bot has answered since or not.
create or replace function private.task_work_people(p_agent_id uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select w.who from private.task_work(p_agent_id) w
  union
  select u.id from private.deleted_task_people x join private.deleted_tasks d on d.task_id = x.task_id
    left join auth.users u on u.id = x.user_id -- null when the account is gone since: nobody knows them any more
   where x.agent_id = p_agent_id and d.deleted_at > now() - interval '1 day';
end;
$$;

-- As in 20261227041000, without messages whose task was deleted: they would come back to the same page.
create or replace function private.waiting_on_me(p_workspace_id uuid)
returns table (kind text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
               body text, files jsonb, bots jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with me as materialized (
    select m.user_id, private.role_at_least(m.role, 'admin') as is_admin
      from public.workspace_members m
     where m.workspace_id = p_workspace_id and m.user_id = (select auth.uid())
       and (select auth.jwt() ->> 'client_id') is null
  ), chans as materialized (
    select c.id, c.e2e
      from me join public.channels c on c.workspace_id = p_workspace_id
     where c.archived_at is null and private.can_read_channel(c.id)
  ), asked as materialized (
    -- 30 days: a bot that was off may get a message, and fail, long after it was sent.
    -- "is true" makes the list of channels a filter. As a join, the planner may go through a person's
    -- messages again for each channel: it doesn't know how many channels there are.
    select m.id, m.channel_id, m.created_at, m.mentioned_agent_ids
      from public.messages m
     where m.sender_kind = 'human' and m.sender_user_id = (select user_id from me)
       and m.created_at >= now() - interval '30 days'
       and m.workspace_id = p_workspace_id and m.type = 'text' and m.mentioned_agent_ids <> '{}'
       and (m.channel_id in (select id from chans)) is true
  ), suspect as materialized (
    -- Few of them went wrong. One look at the events says which; a bot that was not woken has none, only
    -- a line in the log, from when the message was sent or its channel closed.
    select a.*
      from asked a
     cross join lateral (
       select array_agg(d.agent_id) as reached,
              bool_or(d.state in ('failed', 'timeout') and d.updated_at >= now() - interval '2 days') as is_failed
         from public.delivery_events d
        where d.workspace_id = p_workspace_id and d.message_id = a.id) e
     where e.is_failed or (a.mentioned_agent_ids <@ e.reached) is not true
  ), who as (
    select s.id, s.channel_id, s.created_at, u.agent_id, min(u.n) as pos
      from suspect s
     cross join lateral unnest(s.mentioned_agent_ids) with ordinality u (agent_id, n)
      join public.agents g on g.id = u.agent_id -- not one that was deleted
     where not exists (select 1 from public.tasks t where t.source_message_id = s.id)
       -- Nor one that was, until a person deleted the task: they are done with it.
       and not exists (select 1 from private.deleted_tasks t where t.source_message_id = s.id)
       and not exists (select 1 from public.task_assignments t where t.message_id = s.id and t.task_id is not null)
     group by s.id, s.channel_id, s.created_at, u.agent_id
  ), bot as (
    -- On several computers: the one that got furthest.
    select distinct on (w.id, w.agent_id) w.*, d.connector_id,
           case when back.is_there then 'replied' else coalesce(d.state::text, no.state) end as state,
           case when back.is_there then null
                when d.state in ('failed', 'timeout') then d.last_error_code else no.reason_code end::text as reason,
           case when d.state = 'failed' and not back.is_there then l.detail ->> 'e2e' end as sealed,
           case when o.is_read then l.detail ->> 'reaction' end as reaction, o.is_read as no_reply,
           coalesce(l.at, d.updated_at, no.at) as at
      from who w
      left join public.delivery_events d
        on d.workspace_id = p_workspace_id and d.message_id = w.id and d.agent_id = w.agent_id
      -- When it ended, and how.
      left join lateral (
        select g.at, g.detail from public.message_state_log g
         where g.delivery_event_id = d.id and g.state = d.state and d.state in ('failed', 'timeout', 'replied')
         order by g.id desc limit 1) l on true
      left join lateral (
        select 'failed' as state, g.reason_code, g.at from public.message_state_log g
         where d.id is null and g.message_id = w.id and g.connector_id is null and g.state = 'failed'
           and g.detail ->> 'agent_id' = w.agent_id::text and g.detail ? 'not_woken'
         order by g.id desc limit 1) no on true
      -- An answer that came late counts, whatever its event says.
     cross join lateral (
       select exists (select 1 from public.messages r
                       where r.channel_id = w.channel_id and r.reply_to_id = w.id and r.sender_agent_id = w.agent_id) as is_there) back
     cross join lateral (
       select d.state is not distinct from 'replied' and not back.is_there and coalesce(l.detail ? 'no_reply', false) as is_read) o
     order by w.id, w.agent_id,
              array_position(array['replied', 'processing', 'accepted', 'delivered', 'dispatched', 'failed', 'timeout']::public.lifecycle_state[], d.state),
              o.is_read, at desc
  ), item as (
    select 'message' as kind, b.id, b.channel_id,
           max(b.at) filter (where b.state in ('failed', 'timeout')) as at,
           null as summary,
           jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'connector_id', b.connector_id, 'state', b.state,
             'reason', b.reason, 'sealed', b.sealed, 'reaction', b.reaction, 'no_reply', b.no_reply, 'at', b.at)
             order by b.pos, b.agent_id) as bots
      from bot b
     where b.state is not null
     group by b.id, b.channel_id
    having max(b.at) filter (where b.state in ('failed', 'timeout')) >= now() - interval '2 days'
    union all
    -- Who may decide it: as public.hub_decide_approval.
    select 'approval', a.request_message_id, a.channel_id, a.created_at, a.action_summary,
           case when a.requested_by_agent_id is null then '[]' else jsonb_build_array(jsonb_build_object('agent_id', a.requested_by_agent_id)) end
      from me join public.approvals a on a.workspace_id = p_workspace_id
     where a.status = 'pending' and (a.expires_at is null or a.expires_at > now())
       and (me.is_admin or me.user_id = any (a.approver_ids))
       and (a.channel_id in (select id from chans)) is true
  ), top as materialized (
    select i.* from item i order by i.at desc, i.id limit 101
  )
  -- Texts are read, and decrypted, only for the rows that are sent. Never of a 🔒 channel.
  select t.kind, t.id, t.channel_id, m.created_at, t.at,
         case when not s.is_sealed then left(coalesce(t.summary, private.message_text(m)), 600) end,
         case when s.is_sealed then '[]' else (
           select coalesce(jsonb_agg(f.value -> 'name' order by f.ordinality), '[]')
             from jsonb_array_elements(m.attachments) with ordinality f) end,
         t.bots
    from top t
    join public.messages m on m.id = t.id
    join chans c on c.id = t.channel_id
   cross join lateral (select c.e2e or m.e2e is not null as is_sealed) s
   order by t.at desc, t.id;
$$;

-- Deletes a locked task. What no program has received yet is not sent any more, to any bot the task
-- was given to: such an event ends as in private.task_skip_delivery. What has been received goes on as
-- there, and its answer arrives as an answer to the message.
create function private.task_delete(t public.tasks, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.delivery_events;
  a public.task_assignments;
  told text[] := '{}';
begin
  insert into private.deleted_tasks (task_id, source_message_id) values (t.id, t.source_message_id);
  insert into private.deleted_task_people (task_id, agent_id, user_id)
  select t.id, b.agent_id, w.who
    from (select t.agent_id
          union select e.agent_id from public.task_events e where e.task_id = t.id
          union select e.by_agent_id from public.task_events e where e.task_id = t.id
          union select x.agent_id from public.task_assignments x where x.task_id = t.id) b
   cross join lateral private.task_work(b.agent_id) w
   where b.agent_id is not null and w.task_id = t.id;

  -- Again until nothing is open. Someone may be giving what another bot had of the same message to a third one, which
  -- does not lock the task: the first round waits for them, and only the next one sees what they gave.
  loop
    -- Those of the bot that has it are locked (private.task_lock). Of the others, what is in use at this
    -- moment is on its way: waiting for it here would be against the order of locks.
    for d in
      update public.delivery_events e
         set state = 'replied', leased_until = null, next_attempt_at = null, last_error_code = null, last_error = null
       where e.id in (select y.id from public.task_assignments x
                        join public.delivery_events y on y.workspace_id = x.workspace_id and y.message_id = x.message_id and y.agent_id = x.agent_id
                       where x.task_id = t.id and y.state = 'dispatched'
                       order by y.id for update of y skip locked)
      returning e.*
    loop
      told := told || concat(d.message_id, d.agent_id);
      -- It may have read the message without a word that it did. Ended, the event no longer says whose work
      -- that is, and of a bot that never had the task nothing else does.
      insert into private.deleted_task_people (task_id, agent_id, user_id)
      select t.id, d.agent_id, private.started_by(d.message_id)
      union select t.id, d.agent_id, w from private.work_started_by(d.message_id) w where w is not null;
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
        'replied', 'owner', d.attempt, null, jsonb_build_object('agent_id', d.agent_id, 'no_reply', true, 'task_done', true, 'task_deleted', true));
    end loop;
    -- Nothing runs out any more, and no bot has it on its list.
    for a in
      update public.task_assignments x set state = 'done', closed_at = now()
       where x.task_id = t.id and x.state in ('open', 'timeout', 'plan_paused')
      returning x.*
    loop
      if concat(a.message_id, a.agent_id) <> all (told) then
        perform private.hub_log(a.workspace_id, a.channel_id, a.message_id, null, null,
          'published', 'owner', null, null, jsonb_build_object('agent_id', a.agent_id, 'task_done', true, 'task_deleted', true));
      end if;
    end loop;
    exit when not found and not exists (
      select 1 from public.task_assignments x where x.task_id = t.id and x.state in ('open', 'timeout', 'plan_paused'));
  end loop;

  -- Pages of others read the list again when they get this one.
  perform private.hub_log(t.workspace_id, t.channel_id, t.source_message_id, null, null,
    'published', 'owner', null, null, '{"task_deleted": true}');
  perform private.hub_audit(t.workspace_id, 'human', p_user_id, null, null, 'task.deleted', 'task', t.id::text,
    jsonb_build_object('channel_id', t.channel_id, 'message_id', t.source_message_id, 'state', t.state));
  delete from public.tasks x where x.id = t.id;
end;
$$;

-- The same people as for "done".
create function public.hub_task_delete(p_user_id uuid, p_task_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  t public.tasks := private.task_for_person(p_user_id, p_task_id);
begin
  perform private.task_require_manager(p_user_id, t);
  perform private.task_delete(t, p_user_id);
  return jsonb_build_object('task_id', t.id, 'deleted', true);
end;
$$;

revoke all on function private.task_was_deleted(uuid), private.task_deleted_says(), private.task_work(uuid),
  private.task_delete(public.tasks, uuid), public.hub_task_delete(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.task_delete(public.tasks, uuid), public.hub_task_delete(uuid, uuid) to service_role;
