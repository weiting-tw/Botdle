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
