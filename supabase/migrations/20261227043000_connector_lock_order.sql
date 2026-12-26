-- A bot's answer that asks other bots takes the connectors in the same order as every other
-- message: that of the bots' ids. private.messages_dispatch writes to the connector of each
-- bot it wakes, and after an answer public.hub_send_message writes to the sender's own. That
-- one is now locked in its place among them, so that two messages which reach the same bots
-- at the same moment wait for each other, one after the other.
--
-- Only this function changes, no data. Needs 20261227040000_tasks. Safe to apply at any time,
-- before or after the api, mcp and page.
--
-- To go back: a new migration with private.messages_dispatch as in 20261227040000_tasks, and
-- the same text in supabase/db-functions/private.messages_dispatch.sql.

-- From supabase/db-functions/private.messages_dispatch.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.messages_dispatch()'::regprocedure) is distinct from '7ea742d55ff99aafd3766b04c08a92d3' then
    raise exception 'private.messages_dispatch is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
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
  over_budget boolean;
  blocked text;
  connector_ids uuid[];
  conn_id uuid;
  seq bigint;
  ev_id bigint;
  sender_too boolean := new.sender_connector_id is not null and new.reply_to_id is not null;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents'
     -- What gives a task to one bot (private.task_give) wakes no other.
     and not exists (select 1 from public.tasks t where t.message_id = new.id) then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      join public.agents a on a.id = cm.agent_id
      -- A human-only bot has to be @mentioned.
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and not a.human_only);
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t order by t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  -- Counted once, or a message could wake one bot and find the budget used up for the next.
  over_budget := private.channel_budget_used_up(ch);
  foreach target in array targets loop
    -- Connectors are locked in the order of their bots. After an answer hub_send_message
    -- changes the sender's too, so that one is locked here, in its place.
    if sender_too and target > new.sender_agent_id then
      perform 1 from public.connectors c where c.id = new.sender_connector_id for no key update;
      sender_too := false;
    end if;
    select w.blocked, w.connector_ids into blocked, connector_ids
    from private.wake_block(new, ch, over_budget, target, null) as w;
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
