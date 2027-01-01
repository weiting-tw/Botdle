-- A person on Free can start the trial themselves, once, from the list of plans: no code, no
-- card. It is the trial of the invite codes: private.invite_settings has the plan (trial_plan)
-- and the days (trial_days), and it is a row in private.invite_redemptions, without a code. So
-- one trial per account and per address, whichever way it began, also after the account was
-- deleted (private.trial_once), and the two can't be had after each other.
--
-- The trial runs from the press of the button. It ends like every plan that ends: everything
-- stays, and the bots go on for downgrade_grace_days (private.account_term).
--
-- hub_plan_status says whether it can be started (`trial`), and then the page shows the button.
-- Never while plan limits are off (private.plan_settings.enforce), on a plan or a gift, without
-- a confirmed address, or before the invite code that the account needs.
--
-- Also: the gift to who was there before charging began is 30 days of Pro, not 90
-- (private.plan_settings.gift_days). Who never had a trial can start one after it, or after a plan
-- they paid for. A gift that begins during a trial goes first, and the days left are not added.
--
-- Of the rows there are, only gift_days changes. Needs 20270101140000_poll_interval_by_plan. Apply it first, then deploy api,
-- then publish the web page: without the new api the button would answer "not found". Apply the
-- whole file in one transaction. It gives up when it waits 0.8 seconds for a lock: run it again.
--
-- What to look at before and after, and how to take it back, is at the end of this file.

set local lock_timeout = '800ms';

do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from '3c2f1bb54655435abb085d861ba8c5e6' then
    raise exception 'public.hub_plan_status is not as it was when this migration was written';
  end if;
end
$guard$;

-- The gift. Nobody has it yet; once charging_from is set people may have been told how long it is,
-- so then this stops, as it does when the number is not the one from before. Nothing is changed then.
alter table private.plan_settings alter column gift_days set default 30;
do $gift$
begin
  update private.plan_settings set gift_days = 30 where charging_from is null and gift_days = 90;
  if not found then
    raise exception 'private.plan_settings: charging_from is set, or gift_days is not 90. Look at it before changing the gift';
  end if;
end
$gift$;

-- Null: started by the person, without a code.
alter table private.invite_redemptions alter column code_id drop not null;

-- Whether a person can start the trial now. The same address at the same moment is caught by the
-- indexes on private.invite_redemptions, not here.
create function private.trial_open(p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  mail text := private.normalize_email(private.user_email(p_user_id));
begin
  -- No trial while plan limits are off: Pro gives almost nothing more then, and the days would be
  -- gone. Only this line refuses it; the page has no list of plans then either, so no button.
  if not private.plan_enforced() then return false; end if;
  if mail is null or private.needs_invite(p_user_id)
     or (select t.source from private.account_term(p_user_id) t) <> 'default'
     or exists (select 1 from private.invite_redemptions r where r.kind = 'trial' and (r.user_id = p_user_id or r.email_normalized = mail)) then
    return false;
  end if;
  -- As in private.trial_once: without any mark there may be no key yet, and this must not make one.
  return not exists (select 1 from private.invite_redemptions r where r.kind = 'trial' and r.email_normalized like 'deleted:%')
    or not exists (select 1 from private.invite_redemptions r where r.kind = 'trial' and r.email_normalized = private.trial_email_mark(mail));
end;
$$;

create function public.hub_plan_trial(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.invite_settings;
  mail text;
begin
  select * into s from private.invite_settings;
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text)); -- as hub_invite_redeem: one at a time
  if private.trial_open(p_user_id) is not true then
    raise exception 'plan_trial: there is no trial to start for this account' using errcode = '55000';
  end if;
  mail := private.user_email(p_user_id);
  begin
    insert into private.invite_redemptions (user_id, kind, email, email_normalized)
    values (p_user_id, 'trial', mail, private.normalize_email(mail));
  exception when unique_violation then
    raise exception 'plan_trial: this email address already had a trial' using errcode = '55000';
  end;
  insert into private.account_plans (user_id, plan_id, expires_at, source)
  values (p_user_id, s.trial_plan, now() + make_interval(days => s.trial_days), 'trial')
  on conflict (user_id) do update
    set plan_id = excluded.plan_id, expires_at = excluded.expires_at, source = excluded.source, leaving = false, updated_at = now()
    -- A plan that someone wrote since trial_open looked is not replaced.
    where account_plans.expires_at <= now();
  if not found then -- takes the redemption above back as well
    raise exception 'plan_trial: this account is on a plan' using errcode = '55000';
  end if;
  return public.hub_plan_status(p_user_id);
end;
$$;

revoke all on function private.trial_open(uuid), public.hub_plan_trial(uuid) from public, anon, authenticated;
grant execute on function private.trial_open(uuid), public.hub_plan_trial(uuid) to service_role;

-- From supabase/db-functions/public.hub_plan_status.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from '3c2f1bb54655435abb085d861ba8c5e6' then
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
    -- What the person can start themselves (hub_plan_trial), or null.
    'trial', case when private.trial_open(p_user_id) then (select jsonb_build_object('plan', i.trial_plan, 'days', i.trial_days) from private.invite_settings i) end,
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


-- Before and after. Nobody gets or loses a plan by this.
--   select gift_days, charging_from from private.plan_settings;              -- before 90 and null, or it stops; after 30 and null
--   select enforce from private.plan_settings;                               -- the same before and after
--   select count(*), count(*) filter (where code_id is null) from private.invite_redemptions;  -- after: the same, 0
--   select trial_plan, trial_days from private.invite_settings;              -- pro, 14
-- Later, who started one without a code:
--   select count(*) from private.invite_redemptions where kind = 'trial' and code_id is null;
--
-- To take it back: first the page and api as they were, then in one transaction:
--   public.hub_plan_status: its file in supabase/db-functions as it was before this migration
--   drop function public.hub_plan_trial(uuid), private.trial_open(uuid);
--   alter table private.plan_settings alter column gift_days set default 90;
--   update private.plan_settings set gift_days = 90 where charging_from is null and gift_days = 30;
-- Once charging_from is set the gift runs: then leave gift_days as it is, or its end moves for everyone.
-- Leave code_id as it is: the rows without a code say who had a trial, and nothing else needs
-- the column to be filled. Trials that run go on to their end.
