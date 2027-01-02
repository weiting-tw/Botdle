CREATE OR REPLACE FUNCTION private.hosted_echo_add(p_user_id uuid, p_workspace_id uuid, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing uuid;
  ps jsonb;
  tk jsonb;
  ch uuid;
  v_agent_id uuid;
  sid uuid;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);

  select c.id, c.agent_id into existing, v_agent_id
  from private.hosted_connectors h
  join public.connectors c on c.id = h.connector_id
  where c.workspace_id = p_workspace_id and c.status <> 'revoked' and h.kind = 'echo'
  limit 1;

  if existing is not null then
    foreach ch in array coalesce(p_channel_ids, '{}') loop
      if exists (select 1 from public.channels x where x.id = ch and x.workspace_id = p_workspace_id and x.kind = 'channel') then
        insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
        values (p_workspace_id, ch, 'agent', v_agent_id, 'post', p_user_id)
        on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
      end if;
    end loop;
    return jsonb_build_object('connector_id', existing, 'agent_id', v_agent_id, 'created', false);
  end if;

  update public.agents a set created_by = p_user_id,
         audience = case when created_by is distinct from p_user_id then 'owner' else audience end -- hub_pair_approve would refuse another's
   where a.workspace_id = p_workspace_id and a.handle = 'echo'
     and exists (select 1 from public.connectors c join private.hosted_connectors h on h.connector_id = c.id
                  where c.agent_id = a.id)
     and not exists (select 1 from public.connectors c where c.agent_id = a.id and c.status <> 'revoked');
  ps := public.hub_pair_start('Echo Bot', 'polling', '["echo", "hosted"]', 'hosted-echo/1');
  perform public.hub_pair_approve(p_user_id, ps->>'user_code', p_workspace_id, 'echo', 'Echo Bot',
                                  coalesce(p_channel_ids, '{}'));
  tk := public.hub_pair_token(ps->>'device_code');
  sid := vault.create_secret(tk->>'token', 'botdle_hosted_' || (tk->>'connector_id'),
                             'Botdle hosted echo connector token');
  insert into private.hosted_connectors (connector_id, kind, secret_id)
  values ((tk->>'connector_id')::uuid, 'echo', sid);
  perform public.hub_register(tk->>'token', 'hosted-echo/1', '["echo", "hosted"]', false, false);

  return jsonb_build_object('connector_id', tk->>'connector_id', 'agent_id', tk->'agent'->>'id', 'created', true);
end;
$function$;
