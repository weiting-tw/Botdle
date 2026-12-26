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
  perform private.tasks_sweep();
  with t as (
    update public.task_assignments a set state = 'timeout'
     where a.id in (select y.id from public.task_assignments y where y.state = 'open' and y.due_at <= now()
                     order by y.id for no key update skip locked) -- in use: next time
       -- No time passes for a task that is blocked, or in a channel that stands still.
       and not exists (select 1 from public.tasks x join public.channels c on c.id = x.channel_id
                        where x.assignment_id = a.id
                          and (x.state = 'blocked'
                               or (x.state = 'doing' and (c.paused_at is not null or c.archived_at is not null))))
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
