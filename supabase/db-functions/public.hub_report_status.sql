CREATE OR REPLACE FUNCTION public.hub_report_status(p_token text, p_event_id bigint, p_state text, p_reason text, p_detail jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  st public.lifecycle_state;
  rc public.reason_code;
  emoji text := case when p_state = 'read' then nullif(btrim(p_detail->>'reaction'), '') end;
begin
  if p_state is null or p_state not in ('accepted', 'processing', 'failed', 'read') then
    raise exception 'state must be accepted, processing, failed or read' using errcode = '22023';
  end if;
  -- "read" is not a state of its own: the event is answered, by nothing or by
  -- an emoji.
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
  if emoji is not null and not private.is_one_emoji(emoji) then
    raise exception 'reaction must be one emoji' using errcode = '22023';
  end if;
  if emoji is not null and not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = d.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;

  -- The event ends, without the emoji: on an error a connector would stop.
  if emoji is not null and exists (select 1 from public.channels ch where ch.id = d.channel_id and ch.archived_at is not null) then
    emoji := null;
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

  if emoji is not null then
    insert into public.message_reactions (message_id, emoji, agent_id) values (d.message_id, emoji, c.agent_id)
    on conflict do nothing;
  end if;

  perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
    st, case when st = 'processing' then 'agent' else 'connector' end::public.lifecycle_component,
    d.attempt, case when st = 'failed' then rc else null end,
    case when jsonb_typeof(p_detail) = 'object' then p_detail - 'body' - 'reaction' else '{}'::jsonb end
      || case when p_state = 'read' then '{"no_reply": true}'::jsonb else '{}'::jsonb end
      || case when emoji is not null then jsonb_build_object('reaction', emoji) else '{}'::jsonb end);

  if st = 'failed' and rc in ('model_auth_failed') then
    update public.connectors set self_status = 'model_auth_failed', last_error_code = rc where id = c.id;
  elsif p_state = 'read' then
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('event_id', d.id, 'state', st, 'changed', true)
    || case when emoji is not null then jsonb_build_object('reaction', emoji) else '{}'::jsonb end;
end;
$function$;
