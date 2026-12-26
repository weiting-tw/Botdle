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
  -- What the list says of it, if it is there (20261227040000).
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
