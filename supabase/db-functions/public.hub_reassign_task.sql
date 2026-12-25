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
  conn record;
  seq bigint;
  ev_id bigint;
  new_id bigint;
  due timestamptz;
  is_human_only boolean;
  n_events integer := 0;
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
  perform private.channel_not_archived(ch.id);
  if ch.paused_at is not null then
    raise exception 'channel_paused: the channel is paused' using errcode = '55000';
  elsif m.hop >= ch.hop_limit then
    raise exception 'hop_limit: the task is at the channel''s hop limit' using errcode = '55000';
  elsif private.channel_budget_used_up(ch) then
    raise exception '%', private.channel_budget_message(ch) using errcode = '55000';
  end if;
  if p_agent_id = m.sender_agent_id then
    raise exception 'the bot that sent a task cannot be given it' using errcode = '55000';
  end if;
  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = a.channel_id and cm.kind = 'agent' and cm.agent_id = p_agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'not_in_channel: the bot is not in this channel or may not post in it' using errcode = '55000';
  end if;
  -- Also makes this wait for hub_set_human_only on the same bot.
  select g.human_only into is_human_only from public.agents g where g.id = p_agent_id for share;
  if is_human_only and not private.is_direct_human_mention(m, p_agent_id) then
    raise exception 'human_only: the bot only takes a person''s direct @mention' using errcode = '55000';
  end if;

  if not private.bot_listens_to(p_agent_id, p_user_id) then
    raise exception 'bot_audience: the bot only listens to its owner' using errcode = '55000';
  end if;

  if private.plan_block(p_agent_id) is not null then
    raise exception 'plan_paused: the bot is paused by its plan (%)', private.plan_block(p_agent_id) using errcode = '55000';
  end if;

  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at)
  values (a.workspace_id, a.channel_id, a.message_id, p_agent_id, due)
  on conflict (message_id, agent_id) do nothing
  returning id into new_id;
  if new_id is null then
    raise exception 'the bot already has or had this task' using errcode = '55000';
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
  for conn in
    select c.id from public.connectors c
    where c.workspace_id = a.workspace_id and c.agent_id = p_agent_id and c.status <> 'revoked'
    order by c.created_at
  loop
    update public.connectors set last_event_seq = last_event_seq + 1
    where id = conn.id
    returning last_event_seq into seq;
    insert into public.delivery_events
      (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
    values (a.workspace_id, a.channel_id, a.message_id, conn.id, p_agent_id, seq)
    returning id into ev_id;
    perform private.hub_log(a.workspace_id, a.channel_id, a.message_id, ev_id, conn.id,
      'dispatched', 'dispatcher', 0, null,
      jsonb_build_object('agent_id', p_agent_id, 'event_seq', seq, 'reassigned_from', a.agent_id));
    n_events := n_events + 1;
  end loop;
  if n_events = 0 then
    raise exception 'agent_not_running: the bot has no paired connector' using errcode = '55000';
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, p_agent_id, null,
    'task.reassigned', 'message', a.message_id::text,
    jsonb_build_object('from_assignment_id', a.id, 'from_agent_id', a.agent_id, 'from_state', a.state,
                       'to_assignment_id', new_id, 'to_agent_id', p_agent_id, 'due_at', due));
  return jsonb_build_object('assignment_id', new_id, 'message_id', a.message_id,
                            'agent_id', p_agent_id, 'due_at', due);
end;
$function$;
