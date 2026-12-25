-- May this message wake this bot? The rules in one place, asked by
-- private.messages_dispatch and public.hub_reassign_task, which each had their
-- own copy. Nothing changes in what they decide, log or say. Only functions are
-- replaced here: no table is locked, and what calls them stays as it is.

-- The first rule in the way, or null and the connectors that get the event.
-- p_reassigned_by: the person handing the task over; null when a new message is
-- dispatched. What only one of the two asks says so. 'own_task' is not a
-- public.reason_code: a dispatch leaves out the sender before it asks.
create function private.wake_block(m public.messages, ch public.channels, p_over_budget boolean, p_agent_id uuid,
                                   p_reassigned_by uuid, out blocked text, out connector_ids uuid[])
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- A person's decision on a bot's request: always comes back to the bot.
  is_decision boolean := p_reassigned_by is null and m.sender_kind = 'human' and m.type = 'status';
  is_human_only boolean;
begin
  if ch.archived_at is not null then
    blocked := 'channel_archived';
  elsif ch.paused_at is not null then
    blocked := 'channel_paused';
  elsif m.hop >= ch.hop_limit then
    blocked := 'hop_limit';
  elsif not is_decision and p_over_budget then
    blocked := 'budget_exceeded';
  elsif p_reassigned_by is null and m.sender_kind = 'agent'
        and private.bot_denied_by(m.sender_agent_id, m.channel_id, 'wake_bots') is not null then
    blocked := 'bot_permission';
  elsif p_reassigned_by is not null and p_agent_id = m.sender_agent_id then
    blocked := 'own_task';
  elsif not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = m.channel_id and cm.kind = 'agent' and cm.agent_id = p_agent_id
      and (p_reassigned_by is null or cm.permission in ('post', 'task'))
  ) then
    blocked := 'not_in_channel';
  end if;
  if blocked is not null then
    return;
  end if;

  -- The lock makes this wait for hub_set_human_only and hub_set_bot_audience on
  -- the same bot (and the other way round), so no event slips in while the
  -- setting changes. What follows has to be read after it, in statements of its own.
  select a.human_only into is_human_only from public.agents a where a.id = p_agent_id for share;
  if is_human_only and not private.is_direct_human_mention(m, p_agent_id) then
    blocked := 'human_only';
  elsif not is_decision
        and not private.bot_listens_to(p_agent_id, coalesce(p_reassigned_by, private.started_by(m.id))) then
    blocked := 'bot_audience';
  elsif private.plan_block(p_agent_id) is not null then
    blocked := 'plan_paused';
  else
    select array_agg(c.id order by c.created_at) into connector_ids
    from public.connectors c
    where c.workspace_id = m.workspace_id and c.agent_id = p_agent_id and c.status <> 'revoked'
      -- 🔒: only computers that have the key. Reassigning does not ask.
      and (p_reassigned_by is not null or m.e2e is null
           or c.id in (select k.connector_id from private.e2e_computers(m.channel_id) k));
    if connector_ids is null then
      blocked := 'agent_not_running';
    end if;
  end if;
end;
$$;
revoke all on function private.wake_block(public.messages, public.channels, boolean, uuid, uuid) from public, anon, authenticated;
grant execute on function private.wake_block(public.messages, public.channels, boolean, uuid, uuid) to service_role;

-- From supabase/db-functions/private.messages_dispatch.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.messages_dispatch()'::regprocedure) is distinct from 'e69292607d4e43a2a0c604a54bd21b04' then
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
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents' then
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
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_reassign_task(uuid,bigint,uuid,timestamp with time zone)'::regprocedure) is distinct from 'fe02227f45c18c6e336fe896cb913516' then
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

  -- Events before the assignment, the order hub_send_message locks them in.
  perform 1 from public.delivery_events e
  where e.message_id = a.message_id and e.agent_id = a.agent_id order by e.id for update;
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

  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at)
  values (a.workspace_id, a.channel_id, a.message_id, p_agent_id, due)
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

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, p_agent_id, null,
    'task.reassigned', 'message', a.message_id::text,
    jsonb_build_object('from_assignment_id', a.id, 'from_agent_id', a.agent_id, 'from_state', a.state,
                       'to_assignment_id', new_id, 'to_agent_id', p_agent_id, 'due_at', due));
  return jsonb_build_object('assignment_id', new_id, 'message_id', a.message_id,
                            'agent_id', p_agent_id, 'due_at', due);
end;
$function$;

