CREATE OR REPLACE FUNCTION public.hub_send_message(p_token text, p_channel_id uuid, p_body text, p_idempotency_key text, p_reply_to_event_id bigint, p_type text, p_attachments jsonb DEFAULT '[]'::jsonb, p_e2e jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  people jsonb := '{}';
begin
  if jsonb_typeof(att) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if p_e2e is not null and (coalesce(p_body, '') <> '' or jsonb_array_length(att) > 0) then
    raise exception 'e2e takes no body and no attachments' using errcode = '22023';
  end if;
  if p_e2e is null and coalesce(trim(p_body), '') = '' and jsonb_array_length(att) = 0 then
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

  -- The computer that signed it is the one that sends it: the trigger only knows the connector.
  if p_e2e is not null and not private.e2e_may_send(ch_id, p_token, p_e2e) then
    raise exception 'e2e_sender: this computer is not in the channel''s roster, or another one signed it' using errcode = '42501';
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
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, attachments, e2e)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, coalesce(p_body, ''), new_hop, left(p_idempotency_key, 200), att, p_e2e)
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      if msg.id is null then
        raise; -- the id of an end-to-end encrypted message, taken by another one
      end if;
      dup := true;
    when object_not_in_prerequisite_state or program_limit_exceeded then
      if d.id is null or mtype = 'task_request'
         or split_part(sqlerrm, ':', 1) not in ('channel_archived', 'channel_paused', 'budget_exceeded') then
        raise;
      end if;
      return private.reply_refused(d, split_part(sqlerrm, ':', 1)::public.reason_code, sqlerrm);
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

  -- Whom the message called, when it was to call someone. For a repeated call: whom the first one did.
  if p_body ~ private.person_token(true) then
    people := jsonb_build_object(
      'people', (select coalesce(jsonb_agg(jsonb_build_object(
                   'user_id', x.id, 'display_name', private.hub_sender(msg.workspace_id, 'human', x.id, null, null)->>'display_name',
                   'notified', not x.quiet) order by x.n), '[]')
                   from (select (e->>'id')::uuid as id, bool_or(e ? 'quiet') as quiet, min(n) as n
                           from jsonb_array_elements(msg.mentioned_people) with ordinality y (e, n) group by 1) x),
      'people_not_called', (select coalesce(jsonb_agg(x.token order by x.n), '[]')
                   from (select m[1] as token, min(n) as n
                           from regexp_matches(p_body, private.person_token(true), 'g') with ordinality y (m, n) group by 1) x
                  where not msg.mentioned_people @> jsonb_build_array(jsonb_build_object('id',
                          case when lower(x.token) = 'owner' then private.bot_owner(c.agent_id) else x.token::uuid end))));
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments) || people
    -- A task_request that found the task list full (20261227042000).
    || case when msg.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb;
end;
$function$;
