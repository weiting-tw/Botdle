CREATE OR REPLACE FUNCTION public.hub_attachment_slot(p_token text, p_channel_id uuid, p_reply_to_event_id bigint, p_name text, p_mime text, p_size bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  ch_id uuid := p_channel_id;
begin
  if p_reply_to_event_id is not null then
    select d.channel_id into ch_id from public.delivery_events d
    where d.id = p_reply_to_event_id and d.connector_id = c.id;
    if ch_id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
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
  perform private.channel_not_archived(ch_id, case when p_reply_to_event_id is null then '55000' else '42501' end);
  perform private.bot_require(c.agent_id, ch_id, 'attach_files');
  return private.attachment_slot(c.workspace_id, ch_id, p_name, p_mime, p_size)
         || jsonb_build_object('channel_id', ch_id);
end;
$function$;
