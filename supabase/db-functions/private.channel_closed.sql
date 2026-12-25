CREATE OR REPLACE FUNCTION private.channel_closed(ch public.channels)
 RETURNS public.reason_code
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case when ch.archived_at is not null then 'channel_archived'
              when ch.paused_at is not null then 'channel_paused'
              when private.channel_budget_used_up(ch) then 'budget_exceeded' end::public.reason_code;
$function$;
