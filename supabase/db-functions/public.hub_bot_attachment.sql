CREATE OR REPLACE FUNCTION public.hub_bot_attachment(p_token text, p_path text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  uuid_re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  ch uuid;
  att jsonb;
begin
  if coalesce(p_path, '') !~ ('^' || uuid_re || '/' || uuid_re || '/' || uuid_re || '-[a-z0-9._-]{1,60}$') then
    raise exception 'not an attachment path' using errcode = '22023';
  end if;
  ch := split_part(p_path, '/', 2)::uuid;
  if not exists (select 1 from public.channel_members cm
                 where cm.channel_id = ch and cm.kind = 'agent' and cm.agent_id = c.agent_id) then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  perform private.channel_not_archived(ch);
  select x.value into att
  from public.messages m, jsonb_array_elements(m.attachments) x
  where m.channel_id = ch and m.workspace_id = c.workspace_id
    and m.attachments @> jsonb_build_array(jsonb_build_object('path', p_path))
    and x.value->>'path' = p_path
  limit 1;
  if att is null then
    raise exception 'no message in that channel has this attachment' using errcode = 'P0002';
  end if;
  return att;
end;
$function$;
