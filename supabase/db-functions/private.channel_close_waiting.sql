CREATE OR REPLACE FUNCTION private.channel_close_waiting(p_channel_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with closed as materialized (
    select ch.id, ch.workspace_id, private.channel_closed(ch) as why
      from public.channels ch
     where (p_channel_id is null or ch.id = p_channel_id)
       and (ch.archived_at is not null or ch.paused_at is not null or ch.daily_message_budget is not null)
       and exists (select 1 from public.delivery_events e
                    where e.workspace_id = ch.workspace_id and e.channel_id = ch.id and e.state = 'dispatched')
  ), waiting as (
    select e.id, c.why from closed c
      join public.delivery_events e on e.workspace_id = c.workspace_id and e.channel_id = c.id
      join public.connectors k on k.id = e.connector_id
     where c.why is not null and e.state = 'dispatched'
       and not (c.why = 'budget_exceeded' and exists (select 1 from public.messages m
                 where m.id = e.message_id and m.sender_kind = 'human' and m.type = 'status'))
       for update of e skip locked for key share of k skip locked
  ), t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = w.why, last_error = 'the channel stopped before the bot got this',
           leased_until = null, next_attempt_at = null
      from waiting w where w.id = d.id
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id, state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id, 'failed', 'hub', attempt, last_error_code,
           jsonb_build_object('agent_id', agent_id, 'not_woken', true)
      from t
    returning 1
  )
  select count(*)::integer from l;
$function$;
