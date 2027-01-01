-- How often a bot may check for messages and still count as a polling one goes by its owner's
-- plan: every 5 minutes on Free, every minute on Pro. Such a bot takes 0.5 of a connection
-- unit (0.25 so far): 6 of them on Free, 20 on Pro. One that is always connected takes 1, as before.
--
--   Faster    nothing is refused for being fast: a bot that checks more often than its plan says
--             takes the unit of one that is always connected, as so far.
--   Late/early  a job that runs every 5 minutes is a few seconds early at times. Up to a tenth of
--             the interval is let through (private.poll_gap): 4:30 on Free, 54 seconds on Pro.
--   Plan changes  a seat has the interval it was judged by (connection_seats.poll_seconds). When
--             the plan has another one since, private.polls_often goes by the gap between the
--             bot's last two polls, at once and for every bot, without waiting for its next poll.
--             The bot keeps its place in the line. One that is too often for the new interval
--             counts as always connected for 10 minutes from when it is next heard from, as
--             after any sign of that, whatever it sends first.
--   Plan ends the bots go on for downgrade_grace_days with the units of the plan that ended, and
--             so with its interval (private.poll_seconds). Which bots fit in the next plan, and
--             which are kept, is worked out with the next plan's interval.
--
-- private.plans.polling_min_seconds takes the place of the one in private.plan_settings, which
-- goes. private.plan_blocks and plan_sweep stay as they are: they take units from live_seats.
--
-- Plan limits stay as they are switched (private.plan_settings.enforce): while they are off
-- there are no seats, and nobody notices anything. Changes only settings. Needs
-- 20270101130000_workspaces_by_plan. Apply it before publishing the web page; api and mcp need no
-- deploy, and page and database work in any order. It gives up when it has to wait 0.8 seconds
-- for a lock: then nothing has changed, and it is run again. Apply the whole file in one
-- transaction: set local holds only inside one.
--
-- What to look at before and after, and how to take it back, is at the end of this file.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.account_term(uuid)', 'e76d71992b9c97ba6ed96945557c7aa1'),
    ('private.bots_with_units(uuid)', '087948a5af7e141082f63a2b76da1b21'),
    ('private.left_out(uuid)', 'c42633346c0f8b3ccca267f602398577'),
    ('private.live_seats(uuid)', 'd71198b3a136bf26aac29729d4e13f19'),
    ('private.connectors_take_seat()', 'a6859165d97a00b3c20a499cd635dfce')) x (fn, was) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.fn::regprocedure) is distinct from f.was then
      raise exception '% is not as it was when this migration was written', f.fn;
    end if;
  end loop;
end
$guard$;

alter table private.plans add column polling_min_seconds integer not null default 60 check (polling_min_seconds > 0);
update private.plans set polling_min_seconds = 300 where id = 'free';
alter table private.plan_settings drop column polling_min_seconds;
alter table private.plan_settings alter column polling_units set default 0.5;
update private.plan_settings set polling_units = 0.5;
-- Null: judged before this, by an interval that no longer counts.
alter table private.connection_seats add column poll_seconds integer;

-- ---------------------------------------------------------------------------
-- 1. Lookups
-- ---------------------------------------------------------------------------
-- As before, and the interval of the plan that ended last.
drop function private.account_term(uuid);
create function private.account_term(p_user_id uuid)
returns table (plan_id text, expires_at timestamptz, source text, leaving boolean, since timestamptz,
               ended_since timestamptz, ended_units numeric, ended_at timestamptz, grace_until timestamptz,
               ended_poll_seconds integer)
language sql
stable
security definer
set search_path = ''
as $$
  with terms as (
    select t.*, p.connection_units, p.polling_min_seconds from (
      select ap.plan_id, ap.expires_at, ap.source, ap.leaving, ap.updated_at as since
        from private.account_plans ap where ap.user_id = p_user_id
      union all
      select s.gift_plan, s.charging_from + make_interval(days => s.gift_days), 'gift', false, s.charging_from
        from private.plan_settings s join auth.users u on u.id = p_user_id
       where s.charging_from <= now() and u.created_at < s.charging_from) t
    join private.plans p on p.id = t.plan_id
  )
  select coalesce(a.plan_id, s.default_plan), a.expires_at, coalesce(a.source, 'default'), coalesce(a.leaving, false), a.since,
         e.since, e.connection_units, e.expires_at, e.expires_at + make_interval(days => s.downgrade_grace_days),
         e.polling_min_seconds
  from private.plan_settings s
  left join lateral (select * from terms t where t.expires_at is null or t.expires_at > now()
                     order by t.connection_units desc, t.expires_at desc nulls first limit 1) a on true
  left join lateral (select * from terms t where t.expires_at <= now() order by t.expires_at desc limit 1) e on true;
$$;

-- The interval that counts for a person's bots now, in seconds: with the units, the one of the plan that ended.
create function private.poll_seconds(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when private.grace_until(p_user_id) is not null then t.ended_poll_seconds else p.polling_min_seconds end
  from private.account_term(p_user_id) t join private.plans p on p.id = t.plan_id;
$$;

-- Polls closer together than this are too often for it.
create function private.poll_gap(p_seconds integer)
returns interval
language sql
immutable
set search_path = ''
as $$ select make_interval(secs => p_seconds * 0.9) $$;

-- Whether a bot counts as always connected with this interval: as its seat says, if that was
-- judged by the same one, else by the gap between its last two polls. It has polled only once:
-- as its seat says all the same. No seat either: yes.
create function private.polls_often(p_seat private.connection_seats, p_observed integer, p_seconds integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when p_seat.poll_seconds = p_seconds or p_observed is null then coalesce(p_seat.realtime, true)
              else make_interval(secs => p_observed) < private.poll_gap(p_seconds) end;
$$;

-- With the interval of the plan to fit in (private.plan_to_fit), or the one given.
drop function private.bots_with_units(uuid);
create function private.bots_with_units(p_user_id uuid, p_poll_seconds integer default null)
returns table (agent_id uuid, handle text, display_name text, units numeric, created_at timestamptz)
language sql
stable
rows 5
security definer
set search_path = ''
as $$
  select a.id, a.handle, a.display_name, sum(case
      when h.hooked then ps.realtime_units
      when not private.polls_often(s, c.observed_poll_interval_seconds, coalesce(p_poll_seconds, fit.seconds)) then ps.polling_units
      else ps.realtime_units end), a.created_at
  from private.person_bots(p_user_id) a
  join public.connectors c on c.workspace_id = a.workspace_id and c.agent_id = a.id and c.status <> 'revoked'
  cross join private.plan_settings ps
  cross join (select p.polling_min_seconds as seconds from private.plan_to_fit(p_user_id) f join private.plans p on p.id = f.plan_id) fit
  cross join lateral (select exists (select 1 from private.mcp_subscriptions m where m.connector_id = c.id and m.expires_at > now()) as hooked) h
  left join private.connection_seats s on s.connector_id = c.id
  where a.deleted_at is null
    and not exists (select 1 from private.hosted_connectors x where x.connector_id = c.id)
    and (h.hooked or c.last_heartbeat_at > now() - interval '14 days'
         or (c.last_heartbeat_at is not null and a.plan_pause = 'connections')
         or a.id = any (coalesce((select ch.left_out from private.plan_choices ch where ch.user_id = p_user_id), '{}')))
  group by a.id, a.handle, a.display_name, a.created_at;
$$;

create or replace function private.left_out(p_user_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select c.left_out from private.plan_choices c cross join lateral (select private.unit_limit(p_user_id) as units) l
    where c.user_id = p_user_id and l.units <= c.units
      and (select sum(b.units) from private.bots_with_units(p_user_id, private.poll_seconds(p_user_id)) b) > l.units), '{}');
$$;

create or replace function private.live_seats(p_user_id uuid)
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
  select c.id, c.agent_id, c.hooked or s.often,
         case when c.hooked or s.often then ps.realtime_units else ps.polling_units end,
         case when c.hooked and s.realtime is not true then 'infinity' else s.admitted_at end
  from mine c
  left join lateral (
    select x.realtime, x.admitted_at, x.last_seen_at, private.polls_often(x, c.observed_poll_interval_seconds, (select private.poll_seconds(p_user_id))) as often
      from private.connection_seats x where x.connector_id = c.id) s on true
  cross join private.plan_settings ps
  where c.hooked or (c.status <> 'offline'
    and s.last_seen_at > now() - case when s.often then interval '5 minutes'
      else least(greatest(make_interval(secs => 2 * coalesce(c.observed_poll_interval_seconds, 0)), interval '1 hour'), interval '2 days') end);
$$;

-- ---------------------------------------------------------------------------
-- 2. Taking a seat
-- ---------------------------------------------------------------------------
create or replace function private.connectors_take_seat()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  plan private.plans;
  every integer;  -- seconds: who polls more often is a realtime bot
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
  every := private.poll_seconds(v_owner);
  select * into seat from private.connection_seats where connector_id = new.id;
  select * into held from private.live_seats(v_owner) l where l.connector_id = new.id;
  live := found;

  fast := (polled and old.last_poll_at > now() - private.poll_gap(every))
    or exists (select 1 from private.mcp_subscriptions m where m.connector_id = new.id and m.expires_at > now())
    -- At work on something long it only sends heartbeats: still the same bot.
    or (live and held.realtime and new.self_status = 'busy')
    -- Judged by another interval for the first time (the plan changed): what its seat says about
    -- when it was always connected is about the old one. It starts anew, and keeps its place.
    or (live and held.realtime and seat.poll_seconds is distinct from every);
  -- It is a polling bot again after 10 minutes without such a sign.
  rt := coalesce(fast or (live and held.realtime and seat.realtime_at > now() - interval '10 minutes'), false);
  need := case when rt then s.realtime_units else s.polling_units end;

  -- Asking for more than before means queueing again, behind everyone.
  since := case when live and (held.realtime or not rt) then held.admitted_at end;
  select coalesce(sum(l.units), 0) into others from private.live_seats(v_owner) l
   where l.connector_id <> new.id
     and (since is null or (l.admitted_at, l.connector_id) < (since, new.id));
  if others + need > units then
    raise exception 'plan_limit: the % plan has % connection units and % are in use; this bot needs %. Stop another bot, let this one check for messages only every % or more (% units), or change the plan',
      plan.name, trim_scale(units), trim_scale(others), trim_scale(need), case when every = 60 then 'minute' else trim_scale(round(every / 60.0, 1)) || ' minutes' end, trim_scale(s.polling_units)
      using errcode = '55000';
  end if;

  insert into private.connection_seats (connector_id, user_id, realtime, poll_seconds, realtime_at, admitted_at, last_seen_at)
  values (new.id, v_owner, rt, every, case when fast then now() end, case when isfinite(since) then since else now() end, now())
  on conflict (connector_id) do update
    set user_id = excluded.user_id, realtime = excluded.realtime, poll_seconds = excluded.poll_seconds,
        realtime_at = coalesce(excluded.realtime_at, connection_seats.realtime_at),
        admitted_at = excluded.admitted_at, last_seen_at = excluded.last_seen_at;
  return new;
end;
$$;

revoke all on function private.account_term(uuid), private.poll_seconds(uuid), private.poll_gap(integer),
  private.polls_often(private.connection_seats, integer, integer), private.bots_with_units(uuid, integer)
from public, anon, authenticated, service_role;
grant execute on function private.account_term(uuid), private.bots_with_units(uuid, integer) to service_role;

-- From supabase/db-functions/public.hub_plan_status.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from '2bd9314810e83078193f097e5388b993' then
    raise exception 'public.hub_plan_status is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_plan_status(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
        'bots', floor(p.connection_units / s.realtime_units), 'connection_units', p.connection_units, 'bot_messages_per_month', p.bot_messages_per_month, 'tasks', p.tasks_at_once, 'poll_seconds', p.polling_min_seconds,
        'workspaces', (select least(w.max_owned, p.workspaces_owned) from private.workspace_settings w), 'own_icon', p.own_icon, 'e2e_channels', p.e2e_channels) order by p.price_month, p.id)
      from private.plans p cross join lateral (select private.intro_ends(p, p_user_id) as ends) e),
    'bot_messages', jsonb_build_object('used', private.bot_messages_used(p_user_id), 'limit', plan.bot_messages_per_month,
      'resets_at', (private.usage_month(now()) + interval '1 month') at time zone 'UTC'),
    -- On the list and not done, in all the workspaces they own (20261227075000). No limit: null.
    'tasks', jsonb_build_object('used', private.tasks_used(p_user_id), 'limit', plan.tasks_at_once),
    'connection_units', jsonb_build_object('limit', private.unit_limit(p_user_id),
      'used', (select coalesce(sum(l.units), 0) from private.live_seats(p_user_id) l),
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', l.agent_id, 'realtime', l.realtime, 'units', l.units)
                                         order by l.admitted_at), '[]'::jsonb) from private.live_seats(p_user_id) l)));
end;
$function$;


-- Before and after. While enforce is false nobody notices anything.
--   select enforce from private.plan_settings;                        -- the same before and after
--   select count(*) from private.connection_seats;                    -- 0 while enforce is false
--   select polling_units from private.plan_settings;                  -- before 0.25, after 0.5
--   select id, polling_min_seconds, connection_units from private.plans;  -- after: free 300, 3; pro 60, 10
-- Before `enforce` is switched on: bots on Free that check more often than every 5 minutes will take 1 each.
--
-- To take it back, in one transaction (the page can stay, and no bot changes):
--   alter table private.plan_settings add column polling_min_seconds integer not null default 60 check (polling_min_seconds > 0);
--   alter table private.plan_settings alter column polling_units set default 0.25;
--   update private.plan_settings set polling_units = 0.25;
--   drop function private.bots_with_units(uuid, integer), private.account_term(uuid);
--   private.account_term, private.bots_with_units, private.left_out, private.live_seats and
--     private.connectors_take_seat as in 20261224150752_plans_and_limits, with create or replace, and
--     public.hub_plan_status: its file in supabase/db-functions as it was before this migration
--   revoke all on function private.account_term(uuid), private.bots_with_units(uuid) from public, anon, authenticated;
--   grant execute on function private.account_term(uuid), private.bots_with_units(uuid) to service_role;
--   drop function private.polls_often(private.connection_seats, integer, integer), private.poll_gap(integer), private.poll_seconds(uuid);
--   alter table private.connection_seats drop column poll_seconds;
--   alter table private.plans drop column polling_min_seconds;
