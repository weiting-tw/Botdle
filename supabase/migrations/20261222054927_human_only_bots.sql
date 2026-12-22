-- Human-only bots: a high-privilege bot is woken only by a person's direct
-- order, that is a message sent by a person, at hop 0, that @mentions the bot.
--
-- The hub enforces it where events are made (private.messages_dispatch, the
-- only place that inserts delivery_events), so it holds for the connector API,
-- MCP, the hosted bot and the web page alike:
--   * a bot's message that @mentions a human-only bot makes no event; the
--     status chain shows Failed (human_only). It does not matter that a person
--     started the chain: words passed on by a bot are not a person's order;
--   * a channel that wakes all its bots on every human message
--     (human_wake_policy = all_agents) leaves out human-only bots that are not
--     @mentioned.
-- A human-only bot still reads its channels like any other bot.
--
-- Only the workspace owner changes the setting, through hub_set_human_only.
-- agents.capabilities is not used for this: bots declare it themselves.

alter type public.reason_code add value if not exists 'human_only';

alter table public.agents add column human_only boolean not null default false;

-- Signed-in users have no UPDATE grant on the new column, but INSERT is granted
-- on the whole table to owners and admins: new rows start with it off.
create policy agents_insert_not_human_only on public.agents
  as restrictive for insert to authenticated
  with check (not human_only);

create function private.is_direct_human_mention(m public.messages, p_agent_id uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select m.sender_kind = 'human' and m.hop = 0 and p_agent_id = any(m.mentioned_agent_ids);
$$;
revoke all on function private.is_direct_human_mention(public.messages, uuid) from public, anon, authenticated;
grant execute on function private.is_direct_human_mention(public.messages, uuid) to service_role;

-- Same as in 20261221001753_mvp_hub_api, plus the human-only checks.
create or replace function private.messages_dispatch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
  if new.sender_kind = 'human' and ch.human_wake_policy = 'all_agents' then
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

  if ch.paused_at is not null then
    blocked := 'channel_paused';
  elsif new.hop >= ch.hop_limit then
    blocked := 'hop_limit';
  elsif ch.daily_message_budget is not null and (
    select count(*) from public.messages m
    where m.channel_id = ch.id and m.sender_kind = 'agent'
      and m.created_at >= date_trunc('day', now())
  ) > ch.daily_message_budget then
    blocked := 'budget_exceeded';
  end if;

  foreach target in array targets loop
    if blocked is not null then
      -- Governance stop: the message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, blocked,
        jsonb_build_object('agent_id', target, 'not_woken', true,
                           'hop', new.hop, 'hop_limit', ch.hop_limit));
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

    found_conn := false;
    for conn in
      select c.id from public.connectors c
      where c.workspace_id = new.workspace_id and c.agent_id = target
        and c.status <> 'revoked'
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
        jsonb_build_object('agent_id', target, 'not_woken', true, 'why', 'no paired connector'));
    end if;
  end loop;

  return new;
end;
$$;

-- Turning it on also fails the bot's events that are still waiting (or leased
-- and not ACKed) and would not have been made under the new setting. Events the
-- bot already ACKed are in its hands and stay as they are.
create function public.hub_set_human_only(p_user_id uuid, p_agent_id uuid, p_human_only boolean)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  a public.agents;
  n integer := 0;
begin
  if p_human_only is null then
    raise exception 'human_only must be true or false' using errcode = '22023';
  end if;
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null or a.deleted_at is not null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.workspace_members m
    where m.workspace_id = a.workspace_id and m.user_id = p_user_id and m.role = 'owner'
  ) then
    raise exception 'workspace owner required' using errcode = '42501';
  end if;
  if a.human_only = p_human_only then
    return jsonb_build_object('agent_id', a.id, 'human_only', a.human_only, 'failed_events', 0);
  end if;

  update public.agents set human_only = p_human_only where id = a.id;

  if p_human_only then
    with t as (
      update public.delivery_events d
         set state = 'failed', last_error_code = 'human_only',
             last_error = 'the bot now takes only direct orders from people',
             leased_until = null, next_attempt_at = null
        from public.messages m
       where m.id = d.message_id
         and d.agent_id = a.id
         and d.state = 'dispatched'
         and not private.is_direct_human_mention(m, a.id)
      returning d.*
    ), l as (
      insert into public.message_state_log
        (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
         state, component, attempt, reason_code, detail)
      select workspace_id, channel_id, message_id, id, connector_id,
             'failed', 'owner', attempt, 'human_only', '{}'::jsonb
      from t
      returning 1
    )
    select count(*) into n from l;
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.human_only_changed', 'agent', a.id::text,
    jsonb_build_object('human_only', p_human_only, 'failed_events', n));

  return jsonb_build_object('agent_id', a.id, 'human_only', p_human_only, 'failed_events', n);
end;
$function$;

revoke all on function public.hub_set_human_only(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.hub_set_human_only(uuid, uuid, boolean) to service_role;
