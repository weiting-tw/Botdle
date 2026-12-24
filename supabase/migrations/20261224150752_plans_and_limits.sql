-- Plans, connection units and limits. Everything is OFF:
-- until private.plan_settings.enforce is true, no message, bot or connection is
-- treated differently and nothing is counted.
--
--   Settings   private.plans, private.plan_settings (one row), and
--              private.account_plans (who is on what; no row = the default plan).
--              Only the database owner changes them, with SQL (supabase/README.md).
--   Account    a bot counts for the person who created it (agents.created_by)
--              while they are in its workspace, else for the workspace's owner
--              (private.bot_owner), in every workspace.
--   Messages   only bots' messages count, per calendar month in UTC. People's are
--              only limited per minute.
--   Units      a bot that is always connected is 1 unit, one that checks in at
--              most once a minute 0.25. connectors.mode can't tell them apart (the
--              connector and MCP bots all say 'polling'), so the hub goes by the
--              time between polls that it measures itself. An MCP bot whose
--              platform subscribed to webhooks is reachable at any time: 1 unit
--              for as long as the subscription lasts. Heartbeats don't count as
--              polls: a scheduled bot sends them all through a long job. So a
--              client made for it can learn from frequent heartbeats that
--              something waits, poll only then, and stay at 0.25.
--              The hosted @echo has no connection from outside: none.
--   Time       private.account_term: which plan a person is on today. When a plan
--              ends the messages are the next plan's at once, the units only
--              after downgrade_grace_days, or once the person chose which bots
--              to keep (private.plan_choices). Who has not chosen by then keeps the
--              bots made first (private.plan_auto_choice).
--   Control    revoking, deleting, pausing, disconnecting and status reports write
--              no bot message and take no seat, so no limit can stop them.
--
-- A bot stopped by its plan (private.plan_block):
--   rate         it sent more than its hourly number; stays until someone resumes it
--   quota        its account's messages for the month are used up
--   choice       there is no room for all of its owner's bots, and it is not one of those kept
--   connections  no unit left for it, and it is not connected
-- It is not woken, can't be given a task, and its open tasks become plan_paused
-- instead of timing out. What it was already handed it may still answer, once per
-- event: refusing that would throw away finished work and stop the connector.

alter type public.reason_code add value if not exists 'plan_paused';

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------
create table private.plans (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{0,31}$'),
  name text not null,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  price_month numeric(10, 2) not null check (price_month >= 0),
  -- Null = not offered.
  price_year numeric(10, 2) check (price_year >= 0),
  -- An introductory price per month, for intro_months from the day charging
  -- starts (private.intro_ends); intro_until sets another end by hand.
  intro_price_month numeric(10, 2) check (intro_price_month >= 0),
  intro_months integer check (intro_months > 0),
  intro_until timestamptz,
  connection_units numeric(8, 2) not null check (connection_units >= 0),
  bot_messages_per_month integer not null check (bot_messages_per_month >= 0)
);
insert into private.plans (id, name, price_month, intro_price_month, intro_months, connection_units, bot_messages_per_month) values
  ('free', 'Free', 0, null, null, 3, 3000),
  ('pro', 'Pro', 5, 3, 6, 10, 30000);

create table private.plan_settings (
  only_row boolean primary key default true check (only_row),
  enforce boolean not null default false,
  -- When it was last switched on (kept by a trigger). What was sent before does not count.
  enforced_at timestamptz,
  default_plan text not null default 'free' references private.plans (id),
  human_messages_per_minute integer not null default 30 check (human_messages_per_minute > 0),
  bot_messages_per_hour integer not null default 60 check (bot_messages_per_hour > 0),
  realtime_units numeric(8, 2) not null default 1 check (realtime_units > 0),
  polling_units numeric(8, 2) not null default 0.25 check (polling_units > 0),
  -- Polls at least this far apart make a bot a polling one.
  polling_min_seconds integer not null default 60 check (polling_min_seconds > 0),
  -- The day charging starts; null = not yet, and nothing below happens. Who
  -- signed up before it is on gift_plan for gift_days from that day.
  charging_from timestamptz,
  gift_plan text not null default 'pro' references private.plans (id),
  gift_days integer not null default 90 check (gift_days >= 0),
  -- How long the bots of a plan that ended go on, unless the person chooses sooner.
  downgrade_grace_days integer not null default 7 check (downgrade_grace_days >= 0),
  check (polling_units <= realtime_units)
);
insert into private.plan_settings default values;

create table private.account_plans (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan_id text not null references private.plans (id),
  -- Null = no end. After it the account is on the default plan again.
  expires_at timestamptz,
  source text not null default 'manual' check (source in ('manual', 'trial')),
  -- The person set the end themselves (hub_plan_leave), so they can take it back.
  leaving boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Which bots a person does without where their plan has units units or fewer and
-- there is no room for all. The table has those that are left out, not the chosen
-- ones: a bot made later is no part of the choice.
create table private.plan_choices (
  user_id uuid primary key references auth.users (id) on delete cascade,
  left_out uuid[] not null,
  units numeric(8, 2) not null,
  -- Made by private.plan_auto_choice, not by the person.
  auto boolean not null default false,
  chosen_at timestamptz not null default now()
);

-- The end of a plan that a person was told about in their channel.
create table private.plan_told (
  user_id uuid primary key references auth.users (id) on delete cascade,
  ended_at timestamptz not null
);

-- leaving says that the person set the end. Whoever changes the row in another
-- way than hub_plan_leave gives it an end of their own, which the person must not
-- be able to take back.
create function private.account_plans_leaving()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.leaving := false;
  return new;
end;
$$;
create trigger account_plans_leaving
  before update on private.account_plans
  for each row when (old.leaving and new.leaving)
  execute function private.account_plans_leaving();

-- Bot messages per account, month (UTC) and plan: what was sent on Pro does not
-- use up the month on Free. A counter, so that deleting a
-- channel gives nothing back and a send does not count the whole month.
create table private.bot_message_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  month date not null,
  plan_id text not null references private.plans (id),
  messages integer not null default 0,
  primary key (user_id, month, plan_id)
);

-- Connections that hold units. admitted_at is the order: who came first stays.
create table private.connection_seats (
  connector_id uuid primary key references public.connectors (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  realtime boolean not null,
  -- The last sign that it is a realtime bot.
  realtime_at timestamptz,
  admitted_at timestamptz not null,
  last_seen_at timestamptz not null
);
create index connection_seats_user_idx on private.connection_seats (user_id);

revoke all on private.plans, private.plan_settings, private.account_plans,
  private.bot_message_usage, private.connection_seats, private.plan_choices, private.plan_told from public, anon, authenticated;

-- For the web page. 'quota' and 'connections' are brought up to date every
-- minute; what counts is private.plan_block.
alter table public.agents
  add column plan_pause text check (plan_pause in ('rate', 'quota', 'choice', 'connections')),
  add column plan_paused_at timestamptz,
  add column plan_resumed_at timestamptz;
-- As for human_only: INSERT is granted on the whole table, UPDATE is not.
create policy agents_insert_no_plan_pause on public.agents
  as restrictive for insert to authenticated
  with check (plan_pause is null and plan_paused_at is null and plan_resumed_at is null);

create index messages_human_rate_idx on public.messages (sender_user_id, created_at) where sender_kind = 'human';
create index messages_bot_rate_idx on public.messages (sender_agent_id, created_at) where sender_kind = 'agent';

-- ---------------------------------------------------------------------------
-- 2. Lookups
-- ---------------------------------------------------------------------------
create function private.plan_enforced()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select coalesce((select s.enforce from private.plan_settings s), false) $$;

create function private.agent_owner(p_agent_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$ select private.bot_owner(p_agent_id) $$;

-- The plan a person is on: the best of their own and the gift, or else the
-- default. ended_*: the one that ended last. The gift is worked out, not stored,
-- so moving charging_from moves it too.
create function private.account_term(p_user_id uuid)
returns table (plan_id text, expires_at timestamptz, source text, leaving boolean, since timestamptz,
               ended_since timestamptz, ended_units numeric, ended_at timestamptz, grace_until timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with terms as (
    select t.*, p.connection_units from (
      select ap.plan_id, ap.expires_at, ap.source, ap.leaving, ap.updated_at as since
        from private.account_plans ap where ap.user_id = p_user_id
      union all
      select s.gift_plan, s.charging_from + make_interval(days => s.gift_days), 'gift', false, s.charging_from
        from private.plan_settings s join auth.users u on u.id = p_user_id
       where s.charging_from <= now() and u.created_at < s.charging_from) t
    join private.plans p on p.id = t.plan_id
  )
  select coalesce(a.plan_id, s.default_plan), a.expires_at, coalesce(a.source, 'default'), coalesce(a.leaving, false), a.since,
         e.since, e.connection_units, e.expires_at, e.expires_at + make_interval(days => s.downgrade_grace_days)
  from private.plan_settings s
  left join lateral (select * from terms t where t.expires_at is null or t.expires_at > now()
                     order by t.connection_units desc, t.expires_at desc nulls first limit 1) a on true
  left join lateral (select * from terms t where t.expires_at <= now() order by t.expires_at desc limit 1) e on true;
$$;

create function private.account_plan(p_user_id uuid)
returns private.plans
language sql
stable
security definer
set search_path = ''
as $$ select p.* from private.account_term(p_user_id) t join private.plans p on p.id = t.plan_id $$;

-- Until when the bots of a plan that ended go on, or null: a choice the person
-- made since that plan began is used right away.
create function private.grace_until(p_user_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select t.grace_until from private.account_term(p_user_id) t join private.plans p on p.id = t.plan_id
  where t.grace_until > now() and t.ended_units > p.connection_units
    and not exists (select 1 from private.plan_choices c where c.user_id = p_user_id and c.chosen_at >= t.ended_since);
$$;

-- The units a person has now.
create function private.unit_limit(p_user_id uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.grace_until(p_user_id) is not null then t.ended_units else p.connection_units end
  from private.account_term(p_user_id) t join private.plans p on p.id = t.plan_id;
$$;

-- When the introductory price ends for a person; null = no end yet. It is the
-- same day for everyone. To count from each person's own first payment instead,
-- this is the one place to change.
create function private.intro_ends(p_plan private.plans, p_user_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_plan.intro_until, (select s.charging_from + make_interval(months => p_plan.intro_months) from private.plan_settings s));
$$;

-- Everything below goes by person: what counts for all of a person's bots is
-- looked up once, not again for each bot. `rows 5` says that a person has few of
-- them: otherwise Postgres expects 1,000 and reads every connection and
-- subscription there is for each person (supabase/tests/plan_speed.sql).
-- The bots private.bot_owner gives to this person: the two must say the same.
create function private.person_bots(p_user_id uuid)
returns setof public.agents
language sql
stable
rows 5
security definer
set search_path = ''
as $$
  select a.* from public.agents a
  join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = a.created_by
  where a.created_by = p_user_id
  union all
  select a.* from public.workspaces w join public.agents a on a.workspace_id = w.id
  where w.owner_id = p_user_id
    and not exists (select 1 from public.workspace_members m where m.workspace_id = a.workspace_id and m.user_id = a.created_by);
$$;

-- A person's bots that take a place, in every workspace, and how much of it when
-- they are online, whether they are or not. Not a bot that never connected or
-- was not seen for 14 days, unless it is waiting for a place.
create function private.bots_with_units(p_user_id uuid)
returns table (agent_id uuid, handle text, display_name text, units numeric, created_at timestamptz)
language sql
stable
rows 5
security definer
set search_path = ''
as $$
  select a.id, a.handle, a.display_name, sum(case
      when h.hooked then ps.realtime_units
      when not coalesce(s.realtime, coalesce(c.observed_poll_interval_seconds, 0) < ps.polling_min_seconds) then ps.polling_units
      else ps.realtime_units end), a.created_at
  from private.person_bots(p_user_id) a
  join public.connectors c on c.workspace_id = a.workspace_id and c.agent_id = a.id and c.status <> 'revoked'
  cross join private.plan_settings ps
  cross join lateral (select exists (select 1 from private.mcp_subscriptions m where m.connector_id = c.id and m.expires_at > now()) as hooked) h
  left join private.connection_seats s on s.connector_id = c.id
  where a.deleted_at is null
    and not exists (select 1 from private.hosted_connectors x where x.connector_id = c.id)
    and (h.hooked or c.last_heartbeat_at > now() - interval '14 days'
         or (c.last_heartbeat_at is not null and a.plan_pause = 'connections')
         or a.id = any (coalesce((select ch.left_out from private.plan_choices ch where ch.user_id = p_user_id), '{}')))
  group by a.id, a.handle, a.display_name, a.created_at;
$$;

-- The bots a person does without now: none while there is room for all, or when
-- the plan has more room than it had when they chose.
create function private.left_out(p_user_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select c.left_out from private.plan_choices c cross join lateral (select private.unit_limit(p_user_id) as units) l
    where c.user_id = p_user_id and l.units <= c.units
      and (select sum(b.units) from private.bots_with_units(p_user_id) b) > l.units), '{}');
$$;

-- The month a bot message counts for.
create function private.usage_month(p_at timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$ select date_trunc('month', p_at at time zone 'UTC')::date $$;

create function private.bot_messages_used(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select u.messages from private.bot_message_usage u
                   where u.user_id = p_user_id and u.month = private.usage_month(now())
                     and u.plan_id = (private.account_plan(p_user_id)).id), 0);
$$;

-- The account's connections that are in use. A realtime bot is gone after 5
-- minutes of silence. A polling one keeps its units between visits: twice its
-- usual interval, at least an hour, at most two days. One with a webhook
-- subscription is in use while that lasts: messages reach it however quiet it is,
-- and even if it never polled or said it disconnected. Until it has a realtime
-- seat it stands at the end of the line (infinity), pushing nobody out.
create function private.live_seats(p_user_id uuid)
returns table (connector_id uuid, agent_id uuid, realtime boolean, units numeric, admitted_at timestamptz)
language sql
stable
rows 5
security definer
set search_path = ''
as $$
  with mine as materialized (
    select c.id, c.agent_id, c.status, c.observed_poll_interval_seconds,
           exists (select 1 from private.mcp_subscriptions m where m.connector_id = c.id and m.expires_at > now()) as hooked
    from private.person_bots(p_user_id) a
    join public.connectors c on c.workspace_id = a.workspace_id and c.agent_id = a.id and c.status <> 'revoked'
    -- In a select of its own it runs once, not for each bot.
    where not a.id = any ((select private.left_out(p_user_id))::uuid[])
  )
  select c.id, c.agent_id, c.hooked or s.realtime,
         case when c.hooked or s.realtime then ps.realtime_units else ps.polling_units end,
         case when c.hooked and s.realtime is not true then 'infinity' else s.admitted_at end
  from mine c
  left join private.connection_seats s on s.connector_id = c.id
  cross join private.plan_settings ps
  where c.hooked or (c.status <> 'offline'
    and s.last_seen_at > now() - case when s.realtime then interval '5 minutes'
      else least(greatest(make_interval(secs => 2 * coalesce(c.observed_poll_interval_seconds, 0)), interval '1 hour'), interval '2 days') end);
$$;

-- Why each of a person's bots is kept from working by the plan, or null.
create function private.plan_blocks(p_user_id uuid)
returns table (agent_id uuid, block text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  spent boolean;
  room numeric;
  gone uuid[];
begin
  if not private.plan_enforced() then
    return;
  end if;
  spent := private.bot_messages_used(p_user_id) >= (private.account_plan(p_user_id)).bot_messages_per_month;
  room := private.unit_limit(p_user_id);
  gone := private.left_out(p_user_id);
  return query
  with seats as materialized (
    select l.agent_id, l.units, sum(l.units) over (order by l.admitted_at, l.connector_id) as upto
    from private.live_seats(p_user_id) l
  ), held as (
    select x.agent_id, sum(x.units) as units, min(x.upto) as upto from seats x group by x.agent_id
  ), own as (
    -- Only a bot that has a connection of its own can lack units for it.
    select a.id, a.plan_pause, bool_or(c.id is not null) as connects,
           bool_or(exists (select 1 from private.mcp_subscriptions m where m.connector_id = c.id and m.expires_at > now())) as hooked
    from private.person_bots(p_user_id) a
    left join public.connectors c on c.workspace_id = a.workspace_id and c.agent_id = a.id and c.status <> 'revoked'
      and not exists (select 1 from private.hosted_connectors x where x.connector_id = c.id)
    group by a.id, a.plan_pause
  )
  select o.id, case
      when o.plan_pause = 'rate' then 'rate'
      when spent then 'quota'
      when o.id = any (gone) then 'choice'
      when not o.connects or h.upto <= room then null
      when (select coalesce(sum(x.units), 0) from seats x where x.agent_id <> o.id)
           + case when o.hooked then ps.realtime_units else ps.polling_units end <= room then null
      else 'connections' end
  from own o left join held h on h.agent_id = o.id cross join private.plan_settings ps;
end;
$$;

create function private.plan_block(p_agent_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select b.block from private.plan_blocks(private.agent_owner(p_agent_id)) b where b.agent_id = p_agent_id and private.plan_enforced();
$$;

-- ---------------------------------------------------------------------------
-- 3. Stopping a bot, and only that bot
-- ---------------------------------------------------------------------------
-- Ends what waits for a bot its plan stops: its open tasks, and events it has
-- not been handed. Events it has stay, so that it can still answer them.
create function private.plan_close_waiting(p_agent_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    update public.delivery_events e
       set state = 'failed', last_error_code = 'plan_paused', last_error = 'the bot is paused by its plan: ' || p_reason,
           leased_until = null, next_attempt_at = null
     where e.agent_id = p_agent_id and e.state = 'dispatched'
       and (e.leased_until is null or e.leased_until < now())
    returning e.*
  loop
    perform private.hub_log(r.workspace_id, r.channel_id, r.message_id, r.id, r.connector_id,
      'failed', 'hub', r.attempt, 'plan_paused', jsonb_build_object('agent_id', p_agent_id, 'plan', p_reason));
  end loop;
  for r in
    update public.task_assignments t set state = 'plan_paused'
     where t.agent_id = p_agent_id and t.state = 'open'
    returning t.*
  loop
    perform private.hub_log(r.workspace_id, r.channel_id, r.message_id, null, null,
      'failed', 'hub', null, 'plan_paused', jsonb_build_object('agent_id', p_agent_id, 'plan', p_reason));
  end loop;
end;
$$;

create function private.plan_pause_agent(p_agent_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.agents;
begin
  update public.agents set plan_pause = p_reason, plan_paused_at = now()
   where id = p_agent_id and plan_pause is distinct from p_reason
  returning * into a;
  if a.id is not null then
    perform private.hub_audit(a.workspace_id, 'system', null, a.id, null,
      'agent.plan_paused', 'agent', a.id::text, jsonb_build_object('reason', p_reason));
  end if;
  perform private.plan_close_waiting(p_agent_id, p_reason);
end;
$$;

-- Tells the owner, in the channel where it happened. A system message wakes nobody.
create function private.plan_notice(p_channel_id uuid, p_agent_id uuid, p_event text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         a.display_name || '（' || a.handle || '）' || case p_event
           when 'bot_rate_paused' then '發太多訊息，已暫停這個 bot。擁有者可以在 bot 的設定裡恢復它'
           when 'bot_quota_reached' then '的擁有者這個月的 bot 訊息額度用完了，名下的 bot 都先暫停' end,
         jsonb_build_object('event', p_event, 'agent_id', a.id, 'handle', a.handle,
                            'display_name', a.display_name, 'owner_id', private.agent_owner(a.id))
    from public.channels ch join public.agents a on a.id = p_agent_id
   where ch.id = p_channel_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Messages
-- ---------------------------------------------------------------------------
create function private.messages_plan_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  used integer;
  paused text;
  chosen_out boolean;
begin
  select * into s from private.plan_settings;
  if not coalesce(s.enforce, false) then
    return new;
  end if;

  if new.sender_kind = 'human' then
    -- One at a time per person, or messages sent at once would not see each other.
    perform pg_advisory_xact_lock(hashtext('botdle.human_rate.' || new.sender_user_id::text));
    if (select count(*) from public.messages m
        where m.sender_kind = 'human' and m.sender_user_id = new.sender_user_id
          and m.created_at > now() - interval '1 minute') >= s.human_messages_per_minute then
      raise exception 'human_rate: at most % messages a minute, wait a moment', s.human_messages_per_minute using errcode = '54000';
    end if;
    return new;
  end if;

  v_owner := private.agent_owner(new.sender_agent_id);
  insert into private.bot_message_usage as u (user_id, month, plan_id, messages)
  values (v_owner, private.usage_month(now()), (private.account_plan(v_owner)).id, 1)
  on conflict (user_id, month, plan_id) do update set messages = u.messages + 1
  returning u.messages into used;

  select a.plan_pause into paused from public.agents a where a.id = new.sender_agent_id;
  chosen_out := new.sender_agent_id = any (private.left_out(v_owner));
  if (paused = 'rate' or chosen_out or used > (private.account_plan(v_owner)).bot_messages_per_month)
     -- The first answer to something it was handed is let through, and counted.
     and not exists (
       select 1 from public.delivery_events e
       where e.message_id = new.reply_to_id and e.connector_id = new.sender_connector_id
         and (e.state in ('delivered', 'accepted', 'processing', 'timeout')
              or (e.state = 'dispatched' and e.attempt > 0))) then
    -- The raise takes the count back too.
    if paused = 'rate' then
      raise exception 'plan_limit: this bot is paused, it sent more than % messages in an hour; its owner can resume it', s.bot_messages_per_hour
        using errcode = '54000';
    end if;
    if chosen_out then
      raise exception 'plan_limit: this bot is paused, its owner''s plan has no room for it and other bots are kept' using errcode = '54000';
    end if;
    raise exception 'plan_limit: the bot messages of its owner''s plan are used up for this month' using errcode = '54000';
  end if;
  return new;
end;
$$;
create trigger messages_plan_check
  before insert on public.messages
  for each row when (new.sender_kind in ('human', 'agent'))
  execute function private.messages_plan_check();

-- The message that goes over a limit is posted, and stops the bot in the same
-- transaction. Refusing it instead would roll the pause back with it.
-- The name makes it run last, after messages_task_result.
create function private.messages_usage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  other record;
begin
  select * into s from private.plan_settings;
  if not coalesce(s.enforce, false) then
    return null;
  end if;

  if exists (select 1 from public.agents a where a.id = new.sender_agent_id and a.plan_pause is distinct from 'rate')
     and (select count(*) from public.messages m
          where m.sender_kind = 'agent' and m.sender_agent_id = new.sender_agent_id
            and m.created_at > greatest(now() - interval '1 hour', s.enforced_at,
              (select a.plan_resumed_at from public.agents a where a.id = new.sender_agent_id))) > s.bot_messages_per_hour then
    perform private.plan_pause_agent(new.sender_agent_id, 'rate');
    perform private.plan_notice(new.channel_id, new.sender_agent_id, 'bot_rate_paused');
  end if;

  v_owner := private.agent_owner(new.sender_agent_id);
  if private.bot_messages_used(v_owner) = (private.account_plan(v_owner)).bot_messages_per_month then
    for other in select a.id from public.agents a
                  where a.archived_at is null and private.agent_owner(a.id) = v_owner
                    and a.plan_pause is distinct from 'rate' order by a.id loop
      perform private.plan_pause_agent(other.id, 'quota');
    end loop;
    perform private.plan_notice(new.channel_id, new.sender_agent_id, 'bot_quota_reached');
  end if;
  return null;
end;
$$;
create trigger messages_usage
  after insert on public.messages
  for each row when (new.sender_kind = 'agent')
  execute function private.messages_usage();

-- ---------------------------------------------------------------------------
-- 5. Connections
-- ---------------------------------------------------------------------------
-- Every way to be online (register, heartbeat, poll) sets last_heartbeat_at, so
-- one trigger covers them. It refuses the bot that needs more than is left, and
-- never one that was there before it. What it refuses is rolled back, so the bot
-- does not show as connected and gets no events.
create function private.connectors_take_seat()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  plan private.plans;
  seat private.connection_seats;
  held record;
  live boolean;
  polled boolean := new.last_poll_at is distinct from old.last_poll_at;
  fast boolean;
  rt boolean;
  since timestamptz;
  others numeric;
  need numeric;
  units numeric;
begin
  select * into s from private.plan_settings;
  if not coalesce(s.enforce, false) or new.status = 'revoked'
     or exists (select 1 from private.hosted_connectors h where h.connector_id = new.id) then
    return new;
  end if;
  v_owner := private.agent_owner(new.agent_id);
  perform pg_advisory_xact_lock(hashtext('botdle.seats.' || v_owner::text));
  if new.agent_id = any (private.left_out(v_owner)) then
    raise exception 'plan_limit: this bot is paused, its owner''s plan has no room for it and other bots are kept' using errcode = '55000';
  end if;
  plan := private.account_plan(v_owner);
  units := private.unit_limit(v_owner);
  select * into seat from private.connection_seats where connector_id = new.id;
  select * into held from private.live_seats(v_owner) l where l.connector_id = new.id;
  live := found;

  fast := (polled and old.last_poll_at > now() - make_interval(secs => s.polling_min_seconds))
    or exists (select 1 from private.mcp_subscriptions m where m.connector_id = new.id and m.expires_at > now())
    -- At work on something long it only sends heartbeats: still the same bot.
    or (live and seat.realtime and new.self_status = 'busy');
  -- It is a polling bot again after 10 minutes without such a sign.
  rt := coalesce(fast, false) or (live and seat.realtime and seat.realtime_at > now() - interval '10 minutes');
  need := case when rt then s.realtime_units else s.polling_units end;

  -- Asking for more than before means queueing again, behind everyone.
  since := case when live and (held.realtime or not rt) then held.admitted_at end;
  select coalesce(sum(l.units), 0) into others from private.live_seats(v_owner) l
   where l.connector_id <> new.id
     and (since is null or (l.admitted_at, l.connector_id) < (since, new.id));
  if others + need > units then
    raise exception 'plan_limit: the % plan has % connection units and % are in use; this bot needs %. Stop another bot, let this one check in every % seconds or more (% units), or change the plan',
      plan.name, trim_scale(units), trim_scale(others), trim_scale(need), s.polling_min_seconds, trim_scale(s.polling_units)
      using errcode = '55000';
  end if;

  insert into private.connection_seats (connector_id, user_id, realtime, realtime_at, admitted_at, last_seen_at)
  values (new.id, v_owner, rt, case when fast then now() end, case when isfinite(since) then since else now() end, now())
  on conflict (connector_id) do update
    set user_id = excluded.user_id, realtime = excluded.realtime,
        realtime_at = coalesce(excluded.realtime_at, connection_seats.realtime_at),
        admitted_at = excluded.admitted_at, last_seen_at = excluded.last_seen_at;
  return new;
end;
$$;
create trigger connectors_take_seat
  before update of last_heartbeat_at on public.connectors
  for each row when (new.last_heartbeat_at is not null)
  execute function private.connectors_take_seat();

-- ---------------------------------------------------------------------------
-- 6. Tasks
-- ---------------------------------------------------------------------------
-- plan_paused is like timeout: the task can be reassigned, and a result that
-- still comes makes it done. It does not open again when the bot is resumed.
alter table public.task_assignments drop constraint task_assignments_state_check;
alter table public.task_assignments add constraint task_assignments_state_check
  check (state in ('open', 'done', 'timeout', 'reassigned', 'plan_paused'));

create function private.task_assignments_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.plan_block(new.agent_id) is not null then
    new.state := 'plan_paused';
  end if;
  return new;
end;
$$;
create trigger task_assignments_plan
  before insert on public.task_assignments
  for each row when (new.state = 'open')
  execute function private.task_assignments_plan();

-- What is left out when the person does not choose: the bots made first stay, one
-- after the other, and one that no longer fits is skipped. What they chose for an
-- earlier plan goes before that.
create function private.auto_left_out(p_user_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  room numeric := (select f.units from private.plan_to_fit(p_user_id) f);
  before uuid[] := coalesce((select c.left_out from private.plan_choices c where c.user_id = p_user_id), '{}');
  gone uuid[] := '{}';
  b record;
begin
  for b in select x.agent_id, x.units from private.bots_with_units(p_user_id) x
            order by x.agent_id = any (before), x.created_at, x.agent_id loop
    if b.units <= room then
      room := room - b.units;
    else
      gone := gone || b.agent_id;
    end if;
  end loop;
  return gone;
end;
$$;

-- A line about a person's plan, in the channel of their own workspace where they
-- wrote last, or its oldest one. It names only that workspace's bots: the others
-- there need not know of any elsewhere. A system message wakes nobody.
create function private.plan_tell(p_user_id uuid, p_event text, p_gone uuid[], p_until timestamptz)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         case p_event
           when 'plan_choose_bots' then '方案結束了，新的方案放不下全部的 bot。擁有者可以在「方案」選要留哪些。沒選的話，'
             || to_char(p_until at time zone 'Asia/Taipei', 'YYYY-MM-DD') || ' 起先建立的先留，這裡會留下：' || k.kept
           else '方案放不下全部的 bot，擁有者沒有選，所以先建立的先留，這裡留下：' || k.kept || '。其他的先暫停，擁有者可以在「方案」改' end,
         jsonb_strip_nulls(jsonb_build_object('event', p_event, 'owner_id', p_user_id, 'kept', k.kept, 'until', p_until))
    from public.workspaces w join public.channels ch on ch.workspace_id = w.id
   cross join lateral (
     select coalesce(string_agg('@' || b.handle, ' ' order by b.created_at, b.agent_id), '-') as kept
       from private.bots_with_units(p_user_id) b join public.agents a on a.id = b.agent_id
      where a.workspace_id = w.id and not b.agent_id = any (p_gone)) k
   where w.owner_id = p_user_id
   order by (select max(m.created_at) from public.messages m
              where m.channel_id = ch.id and m.sender_kind = 'human' and m.sender_user_id = p_user_id) desc nulls last, ch.created_at, ch.id
   limit 1;
$$;

-- After a plan ended with more bots than the next one has room for: tells its
-- person once, and chooses for them when the days to do it are over.
create function private.plan_auto_choice(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  term record;
  gone uuid[];
begin
  select t.*, p.connection_units as units into term
    from private.account_term(p_user_id) t join private.plans p on p.id = t.plan_id;
  if term.ended_at is null or term.ended_units <= term.units
     or exists (select 1 from private.plan_choices c where c.user_id = p_user_id and c.chosen_at >= term.ended_since)
     or (term.grace_until > now() and exists (select 1 from private.plan_told x where x.user_id = p_user_id and x.ended_at = term.ended_at))
     or (select coalesce(sum(b.units), 0) from private.bots_with_units(p_user_id) b) <= term.units then
    return;
  end if;
  gone := private.auto_left_out(p_user_id);
  if term.grace_until > now() then
    insert into private.plan_told (user_id, ended_at) values (p_user_id, term.ended_at)
    on conflict (user_id) do update set ended_at = excluded.ended_at;
    perform private.plan_tell(p_user_id, 'plan_choose_bots', gone, term.grace_until);
    return;
  end if;
  -- The person may choose at this very moment: theirs stays.
  insert into private.plan_choices as c (user_id, left_out, units, auto) values (p_user_id, gone, term.units, true)
  on conflict (user_id) do update set left_out = excluded.left_out, units = excluded.units, auto = true, chosen_at = now()
    where c.chosen_at < term.ended_since;
  if found then
    perform private.plan_tell(p_user_id, 'plan_bots_kept', gone, null);
  end if;
end;
$$;

-- Every minute for everyone, from hub_task_sweep, before it looks for overdue
-- tasks; for one person's bots when they choose.
create function private.plan_sweep(p_owner uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  a record;
begin
  if not private.plan_enforced() then
    return;
  end if;
  -- private.bot_owner as a join: not a call for every bot.
  for o in select distinct coalesce(m.user_id, w.owner_id) as id
             from public.agents g join public.workspaces w on w.id = g.workspace_id
             left join public.workspace_members m on m.workspace_id = g.workspace_id and m.user_id = g.created_by
            where g.archived_at is null and (p_owner is null or coalesce(m.user_id, w.owner_id) = p_owner)
            order by 1 loop
    perform private.plan_auto_choice(o.id);
    for a in select g.id, b.block from private.plan_blocks(o.id) b join public.agents g on g.id = b.agent_id
              where g.archived_at is null and (b.block is not null or g.plan_pause is not null)
              order by g.id loop
      if a.block is not null then
        perform private.plan_pause_agent(a.id, a.block);
      else
        update public.agents set plan_pause = null, plan_paused_at = null where id = a.id;
      end if;
    end loop;
  end loop;
end;
$$;

create function private.plan_settings_on()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.enforced_at := now();
  return new;
end;
$$;
create trigger plan_settings_on
  before update on private.plan_settings
  for each row when (new.enforce and not old.enforce)
  execute function private.plan_settings_on();

-- Switching the limits off lets every bot go at once.
create function private.plan_settings_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.agents set plan_pause = null, plan_paused_at = null where plan_pause is not null;
  delete from private.connection_seats;
  return null;
end;
$$;
create trigger plan_settings_off
  after update on private.plan_settings
  for each row when (old.enforce and not new.enforce)
  execute function private.plan_settings_changed();

-- The three functions that decide who gets a message or a task ask the plan too.
-- Edited as they are now rather than written out again, as in
-- 20261222065831_bot_join_notices; it stops if a line is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('private.messages_dispatch()'::regprocedure,
       $a$    found_conn := false;
$a$,
       $b$    if private.plan_block(target) is not null then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'plan_paused',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'plan', private.plan_block(target)));
      continue;
    end if;

    found_conn := false;
$b$),
      ('public.hub_reassign_task(uuid, bigint, uuid, timestamptz)'::regprocedure,
       $a$if a.state not in ('open', 'timeout') then$a$,
       $b$if a.state not in ('open', 'timeout', 'plan_paused') then$b$),
      ('public.hub_reassign_task(uuid, bigint, uuid, timestamptz)'::regprocedure,
       $a$  insert into public.task_assignments ($a$,
       $b$  if private.plan_block(p_agent_id) is not null then
    raise exception 'plan_paused: the bot is paused by its plan (%)', private.plan_block(p_agent_id) using errcode = '55000';
  end if;

  insert into public.task_assignments ($b$),
      ('public.hub_task_sweep()'::regprocedure,
       $a$  with t as ($a$,
       $b$  -- A bot stopped by its plan did not run out of time.
  perform private.plan_sweep();
  with t as ($b$)) as t (fn, line, instead) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.line, '')) <> length(e.line) then
      raise exception '% has changed: cannot add the plan check', e.fn;
    end if;
    execute replace(def, e.line, e.instead);
  end loop;
end;
$do$;

-- ---------------------------------------------------------------------------
-- 7. For the owner
-- ---------------------------------------------------------------------------
create function public.hub_resume_agent(p_user_id uuid, p_agent_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
begin
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null or a.deleted_at is not null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, a.workspace_id);
  if a.plan_pause is distinct from 'rate' then
    if a.plan_pause is not null then
      raise exception 'plan_limit: this bot comes back by itself when its plan has room again' using errcode = '55000';
    end if;
    return jsonb_build_object('agent_id', a.id, 'resumed', false);
  end if;
  -- Its hour starts over, or the next message would stop it again.
  update public.agents set plan_pause = null, plan_paused_at = null, plan_resumed_at = now() where id = a.id;
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.plan_resumed', 'agent', a.id::text, '{}'::jsonb);
  return jsonb_build_object('agent_id', a.id, 'resumed', true);
end;
$$;

-- The plan whose units a person has to fit in, and from when (null = now): the
-- default one when theirs has an end or just ended.
create function private.plan_to_fit(p_user_id uuid)
returns table (plan_id text, units numeric, starts timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.connection_units, coalesce(t.expires_at, private.grace_until(p_user_id))
  from private.account_term(p_user_id) t
  cross join private.plan_settings s
  join private.plans p on p.id = case when t.expires_at is null then t.plan_id else s.default_plan end;
$$;

-- Which bots to keep where there is no room for all; null takes the choice back.
create function public.hub_plan_choose(p_user_id uuid, p_agent_ids uuid[])
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  fit numeric;
  taken numeric;
begin
  if not private.plan_enforced() then
    raise exception 'plan_limit: the limits are off, every bot goes on' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.seats.' || p_user_id::text));
  if p_agent_ids is null then
    delete from private.plan_choices where user_id = p_user_id;
  else
    if cardinality(p_agent_ids) = 0 then
      raise exception 'choose at least one bot' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(p_agent_ids) i where i is null or i not in (select b.agent_id from private.bots_with_units(p_user_id) b)) then
      raise exception 'bot not found' using errcode = 'P0002';
    end if;
    select f.units into fit from private.plan_to_fit(p_user_id) f;
    select sum(b.units) into taken from private.bots_with_units(p_user_id) b where b.agent_id = any (p_agent_ids);
    if taken > fit then
      raise exception 'plan_choice: these bots take %, the plan has %', trim_scale(taken), trim_scale(fit) using errcode = '22023';
    end if;
    insert into private.plan_choices (user_id, left_out, units)
    values (p_user_id, array(select b.agent_id from private.bots_with_units(p_user_id) b where not b.agent_id = any (p_agent_ids)), fit)
    on conflict (user_id) do update set left_out = excluded.left_out, units = excluded.units, auto = false, chosen_at = now();
  end if;
  perform private.plan_sweep(p_user_id);
  return public.hub_plan_status(p_user_id);
end;
$$;

-- Back to the default plan when the introductory price ends (now, if it has no
-- end or is over), or stay after all. Only for a plan that is the person's own.
create function public.hub_plan_leave(p_user_id uuid, p_leave boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ap private.account_plans;
begin
  if not private.plan_enforced() then
    raise exception 'plan_limit: the limits are off, there is no plan to leave' using errcode = '55000';
  end if;
  select * into ap from private.account_plans where user_id = p_user_id and source = 'manual' for update;
  if ap.user_id is null or (case when p_leave then ap.expires_at is not null else not ap.leaving or ap.expires_at <= now() end)
     or ap.plan_id = (select s.default_plan from private.plan_settings s) then
    raise exception 'plan_limit: there is nothing to change about this plan' using errcode = '55000';
  end if;
  update private.account_plans
     set leaving = p_leave,
         expires_at = case when p_leave then greatest(now(), private.intro_ends((select p from private.plans p where p.id = ap.plan_id), p_user_id)) end
   where user_id = p_user_id;
  return public.hub_plan_status(p_user_id);
end;
$$;

create function public.hub_plan_status(p_user_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  plan private.plans;
  term record;
  fit record;
  s private.plan_settings;
  choice private.plan_choices;
  made boolean;
  auto_from timestamptz;
  gone uuid[];
begin
  if not private.plan_enforced() then
    return jsonb_build_object('enforced', false);
  end if;
  plan := private.account_plan(p_user_id);
  select * into s from private.plan_settings;
  select * into term from private.account_term(p_user_id);
  select * into fit from private.plan_to_fit(p_user_id);
  -- A choice made for a smaller plan than the one to fit in says nothing here.
  select * into choice from private.plan_choices c where c.user_id = p_user_id and c.units >= fit.units;
  -- Nor does one from before the plan that ends or ended.
  made := choice.user_id is not null and not choice.auto
    and choice.chosen_at >= coalesce(case when term.expires_at is not null then term.since else term.ended_since end, '-infinity');
  -- When it is chosen for the person, unless they do it.
  if not made then
    auto_from := coalesce(term.expires_at + make_interval(days => s.downgrade_grace_days), private.grace_until(p_user_id));
  end if;
  gone := case when auto_from is not null then private.auto_left_out(p_user_id) else coalesce(choice.left_out, '{}') end;
  return jsonb_build_object('enforced', true, 'plan', plan.id,
    'source', term.source, 'expires_at', term.expires_at, 'leaving', term.leaving,
    -- So many bots that look in now and then take the place of one that is always connected.
    'light_per_bot', floor(s.realtime_units / s.polling_units),
    'choice', jsonb_build_object('plan', fit.plan_id, 'units', fit.units, 'from', fit.starts, 'made', made, 'auto_from', auto_from,
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'handle', b.handle, 'display_name', b.display_name,
                 'units', b.units, 'kept', not b.agent_id = any (gone)) order by b.handle, b.agent_id), '[]'::jsonb)
               from private.bots_with_units(p_user_id) b)),
    'plans', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'currency', p.currency,
        'price_month', p.price_month, 'price_year', p.price_year,
        'intro_price_month', case when e.ends <= now() then null else p.intro_price_month end,
        'intro_until', case when e.ends <= now() or p.intro_price_month is null then null else e.ends end,
        'bots', floor(p.connection_units / s.realtime_units), 'connection_units', p.connection_units, 'bot_messages_per_month', p.bot_messages_per_month) order by p.price_month, p.id)
      from private.plans p cross join lateral (select private.intro_ends(p, p_user_id) as ends) e),
    'bot_messages', jsonb_build_object('used', private.bot_messages_used(p_user_id), 'limit', plan.bot_messages_per_month,
      'resets_at', (private.usage_month(now()) + interval '1 month') at time zone 'UTC'),
    'connection_units', jsonb_build_object('limit', private.unit_limit(p_user_id),
      'used', (select coalesce(sum(l.units), 0) from private.live_seats(p_user_id) l),
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', l.agent_id, 'realtime', l.realtime, 'units', l.units)
                                         order by l.admitted_at), '[]'::jsonb) from private.live_seats(p_user_id) l)));
end;
$$;

revoke all on function
  private.plan_enforced(), private.agent_owner(uuid), private.account_plan(uuid), private.bot_messages_used(uuid),
  private.live_seats(uuid), private.plan_block(uuid), private.plan_close_waiting(uuid, text),
  private.plan_pause_agent(uuid, text), private.plan_notice(uuid, uuid, text), private.messages_plan_check(),
  private.messages_usage(), private.connectors_take_seat(), private.task_assignments_plan(), private.plan_sweep(uuid),
  private.account_term(uuid), private.grace_until(uuid), private.unit_limit(uuid), private.intro_ends(private.plans, uuid),
  private.left_out(uuid), private.person_bots(uuid), private.plan_blocks(uuid), private.auto_left_out(uuid),
  private.plan_auto_choice(uuid), private.plan_tell(uuid, text, uuid[], timestamptz), private.account_plans_leaving(), private.plan_to_fit(uuid), private.bots_with_units(uuid),
  public.hub_plan_choose(uuid, uuid[]), public.hub_plan_leave(uuid, boolean),
  private.plan_settings_on(), private.plan_settings_changed(), private.usage_month(timestamptz),
  public.hub_resume_agent(uuid, uuid), public.hub_plan_status(uuid)
from public, anon, authenticated;
grant usage on type private.plans to service_role;
grant select on private.plans, private.plan_settings to service_role;
grant select, insert, update, delete on private.plan_choices to service_role;
grant select, insert, update on private.account_plans to service_role;
grant execute on function
  private.plan_enforced(), private.account_plan(uuid), private.bot_messages_used(uuid), private.live_seats(uuid),
  private.account_term(uuid), private.unit_limit(uuid), private.intro_ends(private.plans, uuid), private.plan_to_fit(uuid),
  private.bots_with_units(uuid), private.auto_left_out(uuid), private.grace_until(uuid), public.hub_plan_choose(uuid, uuid[]), public.hub_plan_leave(uuid, boolean),
  private.plan_block(uuid), private.plan_sweep(uuid), private.usage_month(timestamptz), public.hub_resume_agent(uuid, uuid), public.hub_plan_status(uuid)
to service_role;
