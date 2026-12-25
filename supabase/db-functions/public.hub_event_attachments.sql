CREATE OR REPLACE FUNCTION public.hub_event_attachments(p_token text, p_event_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  att jsonb;
begin
  select m.attachments into att
  from public.delivery_events d join public.messages m on m.id = d.message_id
  where d.id = p_event_id and d.connector_id = c.id;
  if att is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived((select d.channel_id from public.delivery_events d where d.id = p_event_id), '42501');
  return jsonb_build_object('event_id', p_event_id, 'attachments', att);
end;
$function$;
