CREATE OR REPLACE FUNCTION public.hub_mcp_webhook_claim(p_key text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  items jsonb;
begin
  perform private.mcp_webhook_check_key(p_key);
  perform private.channel_close_waiting();
  with due as (
    select d.id from private.mcp_webhook_deliveries d
    where d.state = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ), allowed as (
    select d.id
    from due
    join private.mcp_webhook_deliveries d on d.id = due.id
    join private.mcp_subscriptions s on s.id = d.subscription_id and s.expires_at > now()
    join public.connectors c on c.id = s.connector_id and c.status <> 'revoked'
    join public.agents a on a.id = c.agent_id and a.archived_at is null
    join public.delivery_events e on e.id = d.event_id and e.connector_id = c.id and e.workspace_id = c.workspace_id
      and e.state not in ('replied', 'failed', 'timeout')
      and (s.channel_id is null or s.channel_id = e.channel_id)
    join public.channel_members cm on cm.channel_id = e.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
    where d.attempt < 5
      and not exists (select 1 from public.channels x where x.id = e.channel_id and x.archived_at is not null)
      and exists (select 1 from public.connector_credentials k
                  where k.connector_id = c.id and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()))
  ), taken as (
    update private.mcp_webhook_deliveries d
       set state = case when al.id is null then 'abandoned' else 'pending' end,
           last_error = case when al.id is null and d.attempt < 5 then 'not_allowed' else d.last_error end,
           attempt = d.attempt + case when al.id is null then 0 else 1 end,
           next_attempt_at = now() + make_interval(mins => least(d.attempt + 1, 4)),
           -- Which text it is, for good: tried again it is the same one, and the bot then gets the whole of that (hub_poll).
           -- Kept here: a lock on the delivery would make hub_poll pass over it, and its cursor move on.
           version = case when al.id is null then d.version else coalesce(d.version,
             (select min(o.version) from private.mcp_webhook_deliveries o where o.event_id = d.event_id),
             (select e.handed_version from public.delivery_events e where e.id = d.event_id),
             (select m.version from public.delivery_events e join public.messages m on m.id = e.message_id where e.id = d.event_id)) end
      from due left join allowed al on al.id = due.id
     where d.id = due.id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'attempt', t.attempt, 'webhook_id', t.webhook_id,
           'subscription_id', s.id, 'url', s.url,
           'secrets', case when s.old_secret_until > now() then to_jsonb(string_to_array(v.decrypted_secret, ' '))
                           else jsonb_build_array(split_part(v.decrypted_secret, ' ', 1)) end,
           'name', s.name, 'timestamp', e.created_at,
           'data', jsonb_build_object(
             'event_id', e.id, 'message_id', m.id, 'channel', ch.name, 'approval', private.approval_result(m.id) - 'text' - 'create_channel',
             'from', case when m.sender_kind = 'agent' then '@' || sa.handle
                          else private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id, null, null)->>'display_name' end,
             'text', left(said.body, 280), 'truncated', char_length(said.body) > 280, 'hop', m.hop, 'channel_context', private.channel_context(ch.id)))), '[]'::jsonb)
    into items
  from taken t
  join private.mcp_subscriptions s on s.id = t.subscription_id
  join vault.decrypted_secrets v on v.id = s.secret_id
  join public.delivery_events e on e.id = t.event_id
  join public.messages m on m.id = e.message_id
  cross join lateral (select private.message_text(private.message_at(m, t.version)) as body offset 0) said
  join public.channels ch on ch.id = e.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  where t.state = 'pending';
  return items;
end;
$function$;
