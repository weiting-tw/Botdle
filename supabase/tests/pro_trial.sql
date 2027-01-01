-- Checks for the pro_trial migration. Run as the database owner on a scratch database that has
-- every migration applied (e.g. `supabase start`); everything is rolled back. Runs every check,
-- then raises if any failed. Two at the same moment: pro_trial_race.py.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create function pg_temp.person(p_email text, p_confirmed boolean default true, p_bootstrap boolean default true) returns uuid language plpgsql as $$
declare u uuid;
begin
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at)
  values (gen_random_uuid(), p_email, 'authenticated', 'authenticated', now(), case when p_confirmed then now() end) returning id into u;
  if p_bootstrap then perform public.hub_bootstrap(u); end if;
  return u;
end;
$$;
create function pg_temp.start(p_user uuid) returns text language plpgsql as $$
begin
  return public.hub_plan_trial(p_user)->>'source';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.offer(p_user uuid) returns jsonb language sql as $$ select nullif(public.hub_plan_status(p_user)->'trial', 'null') $$;
create function pg_temp.redeem(p_user uuid, p_code text) returns text language sql as $$ select public.hub_invite_redeem(p_user, p_code)->>'status' $$;

do $test$
declare
  boss uuid := pg_temp.person('boss@trial.example.test');
  u uuid; v uuid; r jsonb; got text; code text; ws uuid; n bigint;
begin
  update private.invite_settings set admin_user_id = boss, required_from = null;
  u := pg_temp.person('off@trial.example.test');
  perform pg_temp.ok('limits off: nothing is offered or started', public.hub_plan_status(u) = '{"enforced": false}' and pg_temp.start(u) like '55000 plan_trial%');
  perform pg_temp.ok('... and nothing is used up', not exists (select 1 from private.invite_redemptions where user_id = u));
  update private.plan_settings set enforce = true;
  code := public.hub_invite_create(boss, 'trial', 1, null, 20, null)->'codes'->0->>'code';

  -- Start, and once.
  perform pg_temp.ok('on Free it is offered', pg_temp.offer(u) = '{"plan": "pro", "days": 14}', pg_temp.offer(u)::text);
  perform pg_temp.ok('looking starts nothing', not exists (select 1 from private.account_plans where user_id = u));
  r := public.hub_plan_trial(u);
  perform pg_temp.ok('started: Pro for 14 days from now', r->>'plan' = 'pro' and r->>'source' = 'trial' and (r->>'expires_at')::timestamptz = now() + interval '14 days' and r->'trial' = 'null', r::text);
  perform pg_temp.ok('again: no', pg_temp.start(u) like '55000 plan_trial%');
  perform pg_temp.ok('nor with a code, now', pg_temp.redeem(u, code) = 'already_on_plan');
  select w.id into ws from public.workspaces w where w.owner_id = u;
  update private.account_plans set expires_at = now() - interval '1 day' where user_id = u;
  r := public.hub_plan_status(u);
  perform pg_temp.ok('after its end: Free, nothing offered, and the days to choose bots', r->>'plan' = 'free' and r->>'source' = 'default' and r->'trial' = 'null'
    and private.grace_until(u) = now() + interval '6 days', r::text);
  perform pg_temp.ok('everything is there', exists (select 1 from public.workspaces where id = ws));
  perform pg_temp.ok('and no second one, by button or by code', pg_temp.start(u) like '55000 plan_trial%' and pg_temp.redeem(u, code) = 'trial_used');

  -- The same account with another address: the trial was the person's, not only the address's.
  update auth.users set email = 'moved@trial.example.test' where id = u;
  perform pg_temp.ok('nor with another address', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%'
    and (select count(*) = 1 from private.invite_redemptions where user_id = u));

  -- A plan that was paid for, and that the person ended, is over: its row is still there.
  u := pg_temp.person('paid@trial.example.test');
  insert into private.account_plans (user_id, plan_id, expires_at, source, leaving) values (u, 'pro', now() - interval '20 days', 'manual', true);
  got := pg_temp.start(u);
  perform pg_temp.ok('after a paid plan: 14 days of Pro, and nobody is leaving', got = 'trial'
    and (select (plan_id, expires_at, source, leaving) is not distinct from ('pro'::text, now() + interval '14 days', 'trial'::text, false) from private.account_plans where user_id = u)
    and public.hub_plan_status(u)->>'plan' = 'pro' and public.hub_plan_status(u)->>'leaving' = 'false',
    concat_ws(' ', got, (select x::text from private.account_plans x where user_id = u)));

  -- The other way round.
  u := pg_temp.person('code@trial.example.test');
  got := pg_temp.redeem(u, code);
  perform pg_temp.ok('with a code: no button', got = 'ok' and pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%', got);
  update private.account_plans set expires_at = now() - interval '30 days' where user_id = u;
  perform pg_temp.ok('... nor after that trial', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%');
  u := pg_temp.person('free-code@trial.example.test');
  got := pg_temp.redeem(u, public.hub_invite_create(boss, 'free', 1, null, 1, null)->'codes'->0->>'code');
  perform pg_temp.ok('a code without a trial takes none away', got = 'ok' and pg_temp.start(u) = 'trial', got);

  -- One address.
  u := pg_temp.person('so.me@gmail.com'); perform pg_temp.start(u);
  v := pg_temp.person('some+2@googlemail.com');
  perform pg_temp.ok('the same mailbox in another account', pg_temp.offer(v) is null and pg_temp.start(v) like '55000 plan_trial%');
  u := pg_temp.person('gone@trial.example.test'); perform pg_temp.start(u);
  update private.invite_redemptions set user_id = null, email = null, email_normalized = private.trial_email_mark(email_normalized) where user_id = u; -- as the deletion of an account does
  delete from private.account_plans where user_id = u;
  update auth.users set email = 'was@trial.example.test' where id = u;
  v := pg_temp.person('gone@trial.example.test');
  perform pg_temp.ok('the address of a deleted account', pg_temp.offer(v) is null and pg_temp.start(v) like '55000 plan_trial%');
  perform pg_temp.ok('... and only that one', pg_temp.start(pg_temp.person('fresh@trial.example.test')) = 'trial');

  -- Who gets none.
  u := pg_temp.person('unsure@trial.example.test', false);
  perform pg_temp.ok('an address nobody confirmed', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%');
  u := pg_temp.person('pro@trial.example.test');
  insert into private.account_plans (user_id, plan_id) values (u, 'pro');
  perform pg_temp.ok('on Pro', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%' and (select expires_at is null and source = 'manual' from private.account_plans where user_id = u));
  update private.invite_settings set required_from = now() - interval '1 hour';
  u := pg_temp.person('waiting@trial.example.test', true, false);
  perform pg_temp.ok('who still needs an invite code does not get in this way', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%' and private.needs_invite(u));
  update private.invite_settings set required_from = null;
  u := pg_temp.person('gift@trial.example.test');
  update auth.users set created_at = now() - interval '200 days' where id = u;
  update private.plan_settings set charging_from = now() - interval '1 day';
  perform pg_temp.ok('on the gift', pg_temp.offer(u) is null and pg_temp.start(u) like '55000 plan_trial%' and not exists (select 1 from private.invite_redemptions where user_id = u));
  -- It is over: who had no trial can have one. And a gift that begins in a trial goes first, for its own days alone.
  update private.plan_settings set charging_from = now() - make_interval(days => gift_days);
  got := pg_temp.start(u);
  perform pg_temp.ok('after the gift: a trial', got = 'trial' and (select expires_at = now() + interval '14 days' from private.account_term(u)), got);
  update private.plan_settings set charging_from = now();
  perform pg_temp.ok('a gift in a trial: 30 days, nothing added', (select source = 'gift' and expires_at = now() + interval '30 days' from private.account_term(u)));
  update private.plan_settings set charging_from = now() - make_interval(days => gift_days);
  perform pg_temp.ok('... and no second trial', (select source <> 'gift' from private.account_term(u)) and pg_temp.start(u) like '55000 plan_trial%');
  update private.plan_settings set charging_from = null;

  -- Who may call it.
  select count(*) into n from unnest(array['anon', 'authenticated']) x where has_function_privilege(x, 'public.hub_plan_trial(uuid)', 'execute') or has_function_privilege(x, 'private.trial_open(uuid)', 'execute');
  perform pg_temp.ok('only the api calls it', n = 0);
  u := pg_temp.person('api@trial.example.test');
  set local role service_role;
  got := pg_temp.start(u);
  reset role;
  perform pg_temp.ok('and it can', got = 'trial', got);
end;
$test$;

do $$
declare failed text := (select string_agg(what, '; ' order by n) from pg_temp.fails); n bigint := (select count(*) from pg_temp.ran);
begin
  if failed is not null then
    raise exception 'pro_trial: % of % failed: %', (select count(*) from pg_temp.fails), n, failed;
  end if;
  raise notice 'pro_trial: % checks passed', n;
end;
$$;
rollback;
