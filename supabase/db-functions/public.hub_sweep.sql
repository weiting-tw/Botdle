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
