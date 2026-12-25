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
  blocked public.reason_code;
  conn record;
  seq bigint;
  ev_id bigint;
  found_conn boolean;
  is_human_only boolean;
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

  if ch.archived_at is not null then
    blocked := 'channel_archived';
  elsif ch.paused_at is not null then
    blocked := 'channel_paused';
  elsif new.hop >= ch.hop_limit then
    blocked := 'hop_limit';
  elsif not (new.sender_kind = 'human' and new.type = 'status') and private.channel_budget_used_up(ch) then
    blocked := 'budget_exceeded';
  end if;
  if blocked is null and new.sender_kind = 'agent'
     and private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots') is not null then
    blocked := 'bot_permission';
  end if;

  foreach target in array targets loop
    if blocked is not null then
      -- Governance stop: the message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, blocked,
        jsonb_build_object('agent_id', target, 'not_woken', true,
                           'hop', new.hop, 'hop_limit', ch.hop_limit)
        || case when blocked = 'bot_permission' then jsonb_build_object(
             'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots')) else '{}'::jsonb end);
      continue;
    end if;

    if not exists (
      select 1 from public.channel_members cm
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and cm.agent_id = target
    ) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'not_in_channel',
        jsonb_build_object('agent_id', target, 'not_woken', true));
      continue;
    end if;

    -- The lock makes this wait for hub_set_human_only on the same bot (and the
    -- other way round), so no event slips in while the setting changes.
    select a.human_only into is_human_only from public.agents a where a.id = target for share;
    if is_human_only and not private.is_direct_human_mention(new, target) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'human_only',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'hop', new.hop));
      continue;
    end if;

    if not (new.sender_kind = 'human' and new.type = 'status')
       and not private.bot_listens_to(target, private.started_by(new.id)) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'bot_audience',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'owner_id', private.bot_owner(target)));
      continue;
    end if;

    if private.plan_block(target) is not null then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'plan_paused',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'plan', private.plan_block(target)));
      continue;
    end if;

    found_conn := false;
    for conn in
      select c.id from public.connectors c
      where c.workspace_id = new.workspace_id and c.agent_id = target
        and c.status <> 'revoked'
        and (new.e2e is null or c.id in (select k.connector_id from private.e2e_computers(new.channel_id) k))
      order by c.created_at
    loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn.id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn.id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn.id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
      found_conn := true;
    end loop;

    if not found_conn then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'dispatcher', null, 'agent_not_running',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'why', case when new.e2e is null then 'no paired connector' else 'no computer with the key' end));
    end if;
  end loop;

  return new;
end;
$function$;
