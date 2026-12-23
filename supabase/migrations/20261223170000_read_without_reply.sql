-- A bot that has nothing to add, and one that takes long.
--
-- Until now only a reply ended an event. A bot that read "thanks, will do" and
-- rightly said nothing was shown as timed out ten minutes later, so bots either
-- looked broken or answered every thanks with one more. And a reply that came
-- after the time-out was posted while its event went on saying "timed out".
--
-- 1. hub_report_status takes the state "read": the event ends as replied, with
--    no message, and its log line says {"no_reply": true}. Not for a task, which
--    needs a result.
-- 2. "read" or a reply that comes after a time-out ends the event as replied.
--    The log keeps the time-out. Failed events (revoked, reassigned, given up)
--    stay failed.
--
-- No new type or column: pages and connectors from before this keep working.

-- Same as in 20261221001753_mvp_hub_api, plus "read".
create or replace function public.hub_report_status(
  p_token text, p_event_id bigint, p_state text, p_reason text, p_detail jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  st public.lifecycle_state;
  rc public.reason_code;
begin
  if p_state is null or p_state not in ('accepted', 'processing', 'failed', 'read') then
    raise exception 'state must be accepted, processing, failed or read' using errcode = '22023';
  end if;
  -- "read" is not a state of its own: the event is answered, by nothing.
  st := case p_state when 'read' then 'replied' else p_state end::public.lifecycle_state;
  begin
    rc := nullif(p_reason, '')::public.reason_code;
  exception when invalid_text_representation then
    rc := 'other';
  end;
  if st = 'failed' and rc is null then
    rc := 'other';
  end if;

  select * into d from public.delivery_events where id = p_event_id and connector_id = c.id for update;
  if d.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;

  if p_state = 'read' and (select m.type from public.messages m where m.id = d.message_id) = 'task_request' then
    raise exception 'a task needs a reply with its result' using errcode = '22023';
  end if;

  -- A time-out only says that nothing had come yet, so "read" still ends it.
  if private.hub_state_rank(d.state) >= private.hub_state_rank(st)
     and not (p_state = 'read' and d.state = 'timeout') then
    return jsonb_build_object('event_id', d.id, 'state', d.state, 'changed', false);
  end if;

  if d.state = 'dispatched' then
    -- Reporting progress implies receipt.
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
  end if;

  update public.delivery_events
     set state = st, leased_until = null, next_attempt_at = null,
         last_error_code = case st when 'failed' then rc when 'replied' then null else last_error_code end,
         last_error = case st when 'failed' then left(coalesce(p_detail->>'message', p_reason), 2000) when 'replied' then null else last_error end
   where id = d.id;

  perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
    st, case when st = 'processing' then 'agent' else 'connector' end::public.lifecycle_component,
    d.attempt, case when st = 'failed' then rc else null end,
    case when jsonb_typeof(p_detail) = 'object' then p_detail - 'body' else '{}'::jsonb end
      || case when p_state = 'read' then '{"no_reply": true}'::jsonb else '{}'::jsonb end);

  if st = 'failed' and rc in ('model_auth_failed') then
    update public.connectors set self_status = 'model_auth_failed', last_error_code = rc where id = c.id;
  elsif p_state = 'read' then
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('event_id', d.id, 'state', st, 'changed', true);
end;
$$;

-- Same as in 20261222030859_attachments, plus replies after a time-out.
create or replace function public.hub_send_message(
  p_token text, p_channel_id uuid, p_body text, p_idempotency_key text,
  p_reply_to_event_id bigint, p_type text, p_attachments jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  parent public.messages;
  msg public.messages;
  ch_id uuid := p_channel_id;
  mtype public.message_type;
  new_hop smallint := 1;
  dup boolean := false;
  att jsonb := coalesce(p_attachments, '[]'::jsonb);
begin
  if jsonb_typeof(att) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if coalesce(trim(p_body), '') = '' and jsonb_array_length(att) = 0 then
    raise exception 'body required' using errcode = '22023';
  end if;
  begin
    mtype := coalesce(nullif(p_type, ''), 'text')::public.message_type;
  exception when invalid_text_representation then
    raise exception 'bad message type' using errcode = '22023';
  end;
  if mtype = 'approval_request' then
    raise exception 'approval requests are not in the MVP' using errcode = '22023';
  end if;

  if p_reply_to_event_id is not null then
    select * into d from public.delivery_events
    where id = p_reply_to_event_id and connector_id = c.id for update;
    if d.id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
    select * into parent from public.messages where id = d.message_id;
    ch_id := d.channel_id;
    new_hop := least(parent.hop + 1, 100);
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

  if p_idempotency_key is not null then
    select * into msg from public.messages
    where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
      and sender_kind = 'agent';
    dup := msg.id is not null;
  end if;

  if not dup then
    begin
      -- The messages_check_attachments trigger checks and rewrites `attachments`.
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, attachments)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, coalesce(p_body, ''), new_hop, left(p_idempotency_key, 200), att)
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      dup := true;
    end;
  end if;

  -- Also after a time-out: work can take longer than the channel's limit, and
  -- the reply is there.
  if d.id is not null and d.state not in ('replied', 'failed') then
    if d.state = 'dispatched' then
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
    end if;
    update public.delivery_events
       set state = 'replied', reply_message_id = msg.id, leased_until = null, next_attempt_at = null,
           last_error_code = null, last_error = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'replied', 'connector', d.attempt, null, jsonb_build_object('reply_message_id', msg.id));
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments);
end;
$$;
