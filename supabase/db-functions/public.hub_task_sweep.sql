CREATE OR REPLACE FUNCTION public.hub_task_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  n integer;
begin
  -- A bot stopped by its plan did not run out of time.
  perform private.plan_sweep();
  with t as (
    update public.task_assignments a set state = 'timeout'
     where a.state = 'open' and a.due_at <= now()
    returning a.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, state, component, reason_code, detail)
    select workspace_id, channel_id, message_id, 'timeout', 'hub', 'task_overdue',
           jsonb_build_object('agent_id', agent_id, 'due_at', due_at)
    from t
    returning 1
  )
  select count(*) into n from l;
  return n;
end;
$function$;
