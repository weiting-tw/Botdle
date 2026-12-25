CREATE OR REPLACE FUNCTION public.hub_register(p_token text, p_version text, p_capabilities jsonb, p_can_wake_session boolean, p_supports_thread_sessions boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  ag public.agents;
  was public.connector_status := c.status;
begin
  update public.connectors
     set status = 'connected', self_status = 'idle',
         version = coalesce(left(p_version, 64), version),
         capabilities = case when jsonb_typeof(p_capabilities) = 'array' then p_capabilities else capabilities end,
         can_wake_session = coalesce(p_can_wake_session, can_wake_session),
         supports_thread_sessions = coalesce(p_supports_thread_sessions, supports_thread_sessions),
         last_heartbeat_at = now(), registered_at = greatest(registered_at, now()), disconnected_at = null,
         last_error_code = null, last_error = null
   where id = c.id
  returning * into c;

  select * into ag from public.agents where id = c.agent_id;

  if was <> 'connected' then
    perform private.hub_audit(c.workspace_id, 'connector', null, c.agent_id, c.id,
      'connector.connected', 'connector', c.id::text,
      jsonb_build_object('from', was, 'version', c.version));
  end if;

  return jsonb_build_object(
    'connector', jsonb_build_object('id', c.id, 'mode', c.mode, 'status', c.status,
       'lease_seconds', c.lease_seconds, 'can_wake_session', c.can_wake_session),
    'agent', jsonb_build_object('id', ag.id, 'handle', ag.handle, 'display_name', ag.display_name),
    'workspace_id', c.workspace_id,
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object('id', ch.id, 'name', ch.name, 'permission', cm.permission) order by ch.name)
      from public.channel_members cm join public.channels ch on ch.id = cm.channel_id
      where cm.kind = 'agent' and cm.agent_id = c.agent_id and ch.archived_at is null), '[]'::jsonb),
    'pending_events', (select count(*) from public.delivery_events d
                       where d.connector_id = c.id and d.state = 'dispatched'));
end;
$function$;
