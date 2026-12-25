CREATE OR REPLACE FUNCTION private.messages_dispatch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  targets uuid[];
  target uuid;
  blocked text;
  connector_ids uuid[];
  conn_id uuid;
  seq bigint;
  ev_id bigint;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents' then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      join public.agents a on a.id = cm.agent_id
      -- A human-only bot has to be @mentioned.
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and not a.human_only);
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  -- The lock makes this wait for hub_set_human_only and hub_set_bot_audience on
  -- the same bots (and the other way round), so no event slips in while a
  -- setting changes. One query for all bots, so that they see the same state.
  perform 1 from public.agents a where a.id = any (targets) order by a.id for share;
  for target, blocked, connector_ids in
    select t, w.blocked, w.connector_ids
    from unnest(targets) as t cross join lateral private.wake_block(new, ch, t, null) as w
  loop
    if blocked is not null then
      -- The message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null, 'failed',
        case when blocked = 'agent_not_running' then 'dispatcher' else 'hub' end::public.lifecycle_component,
        null, blocked::public.reason_code,
        jsonb_build_object('agent_id', target, 'not_woken', true) || case blocked
          when 'not_in_channel' then '{}'
          when 'human_only' then jsonb_build_object('hop', new.hop)
          when 'bot_audience' then jsonb_build_object('owner_id', private.bot_owner(target))
          when 'plan_paused' then jsonb_build_object('plan', private.plan_block(target))
          when 'agent_not_running' then jsonb_build_object('why',
            case when new.e2e is null then 'no paired connector' else 'no computer with the key' end)
          when 'bot_permission' then jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit,
            'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots'))
          else jsonb_build_object('hop', new.hop, 'hop_limit', ch.hop_limit) end);
      continue;
    end if;

    foreach conn_id in array connector_ids loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn_id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn_id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn_id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
    end loop;
  end loop;

  return new;
end;
$function$;
