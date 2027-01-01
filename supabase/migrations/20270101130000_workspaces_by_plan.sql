-- How many workspaces of their own a person can have, by their plan: Free 1, Pro 5.
--
-- As every limit (20261224150752) the plan's number is off while private.plan_settings.enforce
-- is: then it is private.workspace_settings.max_owned (5) for everyone, as before. The number is
-- private.plans.workspaces_owned; null = max_owned, which is also the most that any plan gives.
--
--   Counts    only workspaces the person owns. Those they were invited to don't, and no limit
--             says how many these are. Everyone can have a first one.
--   Too many  who has more, because Pro ended or the limits went on, keeps all of them, and
--             they work as before. There is only no further one until there is room.
--   Where     private.workspaces_max_owned, the trigger on the table that stopped at max_owned.
--   Locks     none that is new: the trigger takes the person's ('botdle.bootstrap.') as before,
--             and then only reads the plan. It waits for no change of a plan: a workspace made at
--             that moment goes by the plan that was committed when it was counted.
--
-- my_workspaces.max_owned is the person's own number now, and every plan of hub_plan_status has
-- `workspaces`, the number that counts.
--
-- Changes no data but the two numbers in the new column. Needs 20261227075000_task_limit. Apply
-- it before publishing the web page; api and mcp need no deploy. Page and database work in any
-- order: an older page shows the number in max_owned, a newer one leaves out what an older
-- database doesn't say. It gives up when it has to wait 0.8 seconds for a lock: then nothing has
-- changed, and it is run again. Apply the whole file in one transaction: set local holds only
-- inside one.
--
-- What to look at before and after, and how to take it back, is at the end of this file.

set local lock_timeout = '800ms';

do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.workspaces_max_owned()'::regprocedure) is distinct from '5999333d0ba96b017bd8a0e1b5a11114' then
    raise exception 'private.workspaces_max_owned is not as it was when this migration was written';
  end if;
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.my_workspaces()'::regprocedure) is distinct from '00bb442d48912abada50bc689b9c9aba' then
    raise exception 'public.my_workspaces is not as it was when this migration was written';
  end if;
end
$guard$;

alter table private.plans add column workspaces_owned integer check (workspaces_owned > 0);
update private.plans set workspaces_owned = 1 where id = 'free';
update private.plans set workspaces_owned = 5 where id = 'pro';

-- How many a person can have now. least() leaves out a null.
create function private.workspace_limit(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select least(s.max_owned, case when private.plan_enforced() then (private.account_plan(p_user_id)).workspaces_owned end)
    from private.workspace_settings s;
$$;
revoke all on function private.workspace_limit(uuid) from public, anon, authenticated, service_role;

-- As in 20261227060000_many_workspaces, but for where the number comes from.
create or replace function private.workspaces_max_owned()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  most integer;
begin
  -- Someone else's workspace is refused by its policy; don't answer more than that here.
  if new.owner_id <> coalesce(auth.uid(), new.owner_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || new.owner_id::text));
  most := private.workspace_limit(new.owner_id);
  if (select count(*) from public.workspaces w where w.owner_id = new.owner_id) < most then
    return new;
  end if;
  raise exception 'workspace_limit: at most % workspaces of your own', most using errcode = '54000';
end;
$$;

-- The same: only max_owned is another.
create or replace function public.my_workspaces()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  return jsonb_build_object(
    'max_owned', private.workspace_limit(me),
    'owned', (select count(*) from public.workspaces w where w.owner_id = me),
    'workspaces', (
      select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'owner_id', w.owner_id, 'mine', w.owner_id = me,
                                                   'role', m.role, 'created_at', w.created_at, 'news', n.news)
                                order by w.owner_id = me desc, w.created_at, w.id), '[]'::jsonb)
        from public.workspace_members m
        join public.workspaces w on w.id = m.workspace_id
        left join private.workspace_visits v on v.workspace_id = m.workspace_id and v.user_id = m.user_id
        cross join lateral (select exists (
          select 1 from public.channels c
           where c.workspace_id = w.id and c.archived_at is null and private.can_read_channel(c.id)
             and exists (select 1 from public.messages x
                          where x.channel_id = c.id and x.created_at > coalesce(v.seen_at, m.created_at)
                            and x.sender_kind <> 'system' and x.sender_user_id is distinct from me
                          offset 0)) as news) n  -- offset 0: by the index, channel for channel. Made into a join, it could read every message
       where m.user_id = me));
end;
$$;

-- hub_plan_status reads max_owned as the service role.
grant select on private.workspace_settings to service_role;

-- From supabase/db-functions/public.hub_plan_status.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from 'd21ecfa55a365686260ad365c5753349' then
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
        'bots', floor(p.connection_units / s.realtime_units), 'connection_units', p.connection_units, 'bot_messages_per_month', p.bot_messages_per_month, 'tasks', p.tasks_at_once,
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


-- Before and after. While enforce is false everyone still has max_owned, and nobody notices anything.
--   select enforce from private.plan_settings;                          -- the same before and after
--   select max_owned from private.workspace_settings;                   -- the same before and after
--   select count(*), count(distinct owner_id) from public.workspaces;   -- the same, but for new ones
--   select id, workspaces_owned from private.plans;                     -- after: free 1, pro 5
-- Before `enforce` is switched on: who will have more than their plan gives, and so gets no further one.
--   select w.owner_id, count(*), (private.account_plan(w.owner_id)).id as plan from public.workspaces w
--    group by w.owner_id having count(*) > (private.account_plan(w.owner_id)).workspaces_owned;
--
-- To let everyone have max_owned again without taking anything back:
--   update private.plans set workspaces_owned = null;
-- To take it back, in one transaction (the page can stay, and no workspace changes):
--   put back private.workspaces_max_owned and public.my_workspaces as in 20261227060000_many_workspaces,
--     with create or replace, and public.hub_plan_status: its file in supabase/db-functions as it was
--     before this migration
--   revoke select on private.workspace_settings from service_role;
--   drop function private.workspace_limit(uuid);
--   alter table private.plans drop column workspaces_owned;
