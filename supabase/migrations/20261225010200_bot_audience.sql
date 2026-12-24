-- Whom a bot listens to: only its owner (the default), or everyone in the
-- workspace. Decided here by who started the conversation, never by what a
-- message says, so that nobody reaches a bot through another one.
--
-- Who started a message:
--   a person's message    that person
--   a bot's answer        whoever started what it answers, or gave it that task
--                         (hub_reassign_task)
--   a bot by itself       its owner if it listens only to them, else nobody known
--   a bot, once more about something that has ended
--                         whoever started that if it listens only to its owner,
--                         else nobody known
--   ... either of these while it holds work from someone else
--                         nobody known
-- "Nobody known" wakes no bot that listens only to its owner. With one person in
-- the workspace when it is written it is that person, so nothing changes there;
-- what someone started stays theirs after they left.
--
-- A bot reads what others wrote in its channel when its owner wakes it; this
-- says who may wake it, not what it reads.

-- All at once or not at all: nobody who is sending waits for this while this waits
-- for them.
do $$
begin
  for try in 1..100 loop
    begin
      lock table public.messages, public.agents in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
end;
$$;

alter type public.reason_code add value if not exists 'bot_audience';

alter table public.agents add column audience text not null default 'owner' check (audience in ('owner', 'members'));
create policy agents_insert_owner_audience on public.agents
  as restrictive for insert to authenticated with check (audience = 'owner');

-- Written with each message of a bot, so that a later change of a setting does
-- not change who started it. Messages from before have no row.
create table private.message_starts (
  message_id uuid primary key references public.messages (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null -- null: nobody known
);
create index message_starts_user_idx on private.message_starts (user_id);
revoke all on private.message_starts from public, anon, authenticated;
grant select on private.message_starts to service_role;

-- The only person in the workspace, or null when there are more.
create function private.sole_person(p_workspace_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case when count(*) = 1 then (array_agg(m.user_id))[1] end
    from public.workspace_members m where m.workspace_id = p_workspace_id;
$$;

-- Null: nobody known. What was written before this is of the only person there is.
create function private.started_by(p_message_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m record;
  who uuid;
begin
  select x.workspace_id, x.sender_kind, x.sender_user_id, x.type, x.reply_to_id into m from public.messages x where x.id = p_message_id;
  if m.sender_kind = 'human' then
    -- A decision on a request goes on with what the request was about.
    return case when m.type = 'status' then private.started_by(m.reply_to_id) else m.sender_user_id end;
  elsif m.sender_kind = 'agent' then
    select s.user_id into who from private.message_starts s where s.message_id = p_message_id;
    if found then return who; end if;
    who := private.work_started_by(p_message_id);
  end if;
  return coalesce(who, private.sole_person(m.workspace_id));
end;
$$;

-- Who the bot has a message from: who gave it the task last, or started it.
create function private.handed_by(p_message_id uuid, p_agent_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select was.reassigned_by from public.task_assignments was join public.task_assignments ta on ta.id = was.reassigned_to
      where was.message_id = p_message_id and ta.agent_id = p_agent_id limit 1),
    private.started_by(p_message_id));
$$;

-- The bot was handed something, not finished, that someone else started. What ran
-- out or was stopped after the bot had it counts for another day.
create function private.holds_work_of_others(p_agent_id uuid, p_user_id uuid)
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
       and private.handed_by(d.message_id, a.id) is distinct from p_user_id);
$$;

create function private.messages_start()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.agents;
  sole uuid := private.sole_person(new.workspace_id);
  who uuid;
begin
  select * into a from public.agents where id = new.sender_agent_id;
  if new.reply_to_id is null then
    who := case when a.audience = 'owner' then private.bot_owner(a.id) else sole end;
  else
    who := private.handed_by(new.reply_to_id, a.id);
  end if;
  -- An answer to what it has now is that person's. For anything else the bot says
  -- itself what it is about, and that may be someone else's idea.
  if (new.reply_to_id is null or not exists (
        select 1 from public.delivery_events d
         where d.workspace_id = new.workspace_id and d.message_id = new.reply_to_id and d.agent_id = a.id
           and d.state in ('dispatched', 'delivered', 'accepted', 'processing')))
     and (private.holds_work_of_others(a.id, who) or (a.audience = 'members' and sole is null)) then
    who := null;
  end if;
  insert into private.message_starts (message_id, user_id) values (new.id, who);
  return null;
end;
$$;
-- Named to run before messages_dispatch, which asks for it.
create trigger messages_a_start
  after insert on public.messages
  for each row when (new.sender_kind = 'agent')
  execute function private.messages_start();

create function private.bot_listens_to(p_agent_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select a.audience = 'members' or private.bot_owner(a.id) = p_user_id
                     from public.agents a where a.id = p_agent_id), false);
$$;

-- What waits for the bot from someone else ends, as in hub_set_human_only. An
-- answer to the bot's own question does not. In plpgsql, because the reason code
-- that is new above can't be used yet, and SQL would be checked at once.
create function private.bot_audience_end(p_agent_id uuid, p_component text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'bot_audience',
           last_error = 'the bot now listens only to its owner',
           leased_until = null, next_attempt_at = null
      from public.messages m, public.agents a
     where a.id = p_agent_id and m.id = d.message_id
       and d.workspace_id = a.workspace_id and d.agent_id = a.id and d.state = 'dispatched'
       and not (m.sender_kind = 'human' and m.type = 'status')
       and private.handed_by(m.id, a.id) is distinct from private.bot_owner(a.id)
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id, state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id, 'failed', p_component::public.lifecycle_component, attempt, 'bot_audience',
           jsonb_build_object('agent_id', agent_id, 'owner_id', private.bot_owner(agent_id))
    from t
    returning 1
  )
  select count(*) into n from l;
  return n;
end;
$$;

create function public.hub_set_bot_audience(p_user_id uuid, p_agent_id uuid, p_audience text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  n integer := 0;
begin
  if p_audience is null or p_audience not in ('owner', 'members') then
    raise exception 'audience must be owner or members' using errcode = '22023';
  end if;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update; -- messages_dispatch waits for it, a bot's answer doesn't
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
$$;

revoke all on function
  private.started_by(uuid), private.handed_by(uuid, uuid), private.sole_person(uuid), private.holds_work_of_others(uuid, uuid),
  private.messages_start(), private.bot_listens_to(uuid, uuid), private.bot_audience_end(uuid, text), public.hub_set_bot_audience(uuid, uuid, text)
from public, anon, authenticated;
grant execute on function
  private.started_by(uuid), private.handed_by(uuid, uuid), private.sole_person(uuid), private.bot_listens_to(uuid, uuid),
  private.bot_audience_end(uuid, text), public.hub_set_bot_audience(uuid, uuid, text)
to service_role;

-- Where the hub asks. Edits the functions as they are now, as in
-- 20261224061004_bot_permissions; it stops with an error if a line it looks for
-- is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      -- After the lock on the bot's row that the human_only check takes, so that
      -- no event slips in while hub_set_bot_audience runs. An answer to the
      -- bot's own question always comes back, whoever decided.
      ('private.messages_dispatch()'::regprocedure,
       $a$    if private.plan_block(target) is not null then
      perform private.hub_log($a$,
       $b$    if not (new.sender_kind = 'human' and new.type = 'status')
       and not private.bot_listens_to(target, private.started_by(new.id)) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'bot_audience',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'owner_id', private.bot_owner(target)));
      continue;
    end if;

    if private.plan_block(target) is not null then
      perform private.hub_log($b$),
      -- Who hands the task over is who gives it to the bot now.
      ('public.hub_reassign_task(uuid, bigint, uuid, timestamptz)'::regprocedure,
       $a$  if private.plan_block(p_agent_id) is not null then$a$,
       $b$  if not private.bot_listens_to(p_agent_id, p_user_id) then
    raise exception 'bot_audience: the bot only listens to its owner' using errcode = '55000';
  end if;

  if private.plan_block(p_agent_id) is not null then$b$),
      ('private.channel_roster(uuid, uuid)'::regprocedure,
       $a$'human_only', a.human_only,$a$,
       $b$'human_only', a.human_only,
           'audience', a.audience,$b$),
      -- Who takes over the bot of someone who left starts with the default.
      ('public.hub_pair_approve(uuid, text, uuid, text, text, uuid[])'::regprocedure,
       $a$       set archived_at = null, created_by = p_user_id,$a$,
       $b$       set archived_at = null, created_by = p_user_id,
           audience = case when created_by is distinct from p_user_id then 'owner' else audience end,$b$),
      ('private.hosted_echo_add(uuid, uuid, uuid[])'::regprocedure,
       $a$set created_by = p_user_id -- hub$a$,
       $b$set created_by = p_user_id,
         audience = case when created_by is distinct from p_user_id then 'owner' else audience end -- hub$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot add whom a bot listens to', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
