CREATE OR REPLACE FUNCTION public.hub_event_files(p_token text, p_event_id bigint, p_message_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  own public.messages;
begin
  select m.* into own
  from public.delivery_events d join public.messages m on m.id = d.message_id
  where d.id = p_event_id and d.connector_id = c.id;
  if own.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived(own.channel_id, '42501');
  return public.hub_message_attachments(array(
    select m.id from public.messages m
    where m.id = any (p_message_ids[1:100])
      and (m.id = own.id
           or m.channel_id = own.channel_id and m.created_at <= own.created_at
              and exists (select 1 from public.channel_members cm
                          where cm.channel_id = own.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id))));
end;
$function$;
