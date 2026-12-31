-- Checks for the invite_codes migration. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything
-- is rolled back. Runs every check, then raises if any failed. That attempts
-- are still counted after a refusal, over HTTP, is in http_plan_limits.py.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.person(p_email text, p_created timestamptz default now()) returns uuid language sql as $$
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at)
  values (gen_random_uuid(), p_email, 'authenticated', 'authenticated', p_created, now()) returning id;
$$;
create function pg_temp.redeem(p_user uuid, p_code text) returns text language sql as $$
  select public.hub_invite_redeem(p_user, p_code)->>'status';
$$;
create function pg_temp.code(p_admin uuid, p_kind text, p_uses int default 1, p_label text default null) returns text language sql as $$
  select public.hub_invite_create(p_admin, p_kind, 1, p_label, p_uses, null)->'codes'->0->>'code';
$$;

-- The person's own bot has answered them: only then they have codes to give away.
create function pg_temp.answered(p_user uuid) returns void language plpgsql as $$
declare w uuid; ch uuid; bot uuid; con uuid; msg uuid;
begin
  select x.id into w from public.workspaces x where x.owner_id = p_user;
  select c.id into ch from public.channels c where c.workspace_id = w and c.name = 'general';
  insert into public.agents (workspace_id, handle, display_name, created_by) values (w, 'own', 'Own', p_user) returning id into bot;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (w, ch, 'agent', bot);
  insert into public.connectors (workspace_id, agent_id, mode, status, paired_by) values (w, bot, 'polling', 'connected', p_user) returning id into con;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (w, ch, 'human', p_user, 'hi') returning id into msg;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, reply_to_id, body) values (w, ch, 'agent', bot, con, msg, 'hello');
end;
$$;

do $test$
declare
  boss uuid := pg_temp.person('boss@example.test', now() - interval '1 day');
  adm uuid := pg_temp.person('adm@example.test', now() - interval '1 day');
  mem uuid := pg_temp.person('mem@example.test', now() - interval '1 day');
  old uuid := pg_temp.person('old@example.test', now() - interval '1 day');
  p uuid; q uuid; ws uuid; c text; c2 text; got text; r jsonb;
  checks int := 0; failures text[] := '{}';
begin
  -- 1. Off --------------------------------------------------------------------
  checks := checks + 1;
  if exists (select 1 from private.invite_settings where required_from is not null or admin_user_id is not null or member_codes_enabled or member_codes <> 3
               or valid_days <> 30 or trial_days <> 14 or trial_plan <> 'pro') then
    failures := failures || 'off, with the draft numbers'::text; end if;
  p := pg_temp.person('free-for-all@example.test');
  ws := (public.hub_bootstrap(boss)->'workspace'->>'id')::uuid;
  checks := checks + 1;
  if public.hub_bootstrap(p)->'workspace'->>'id' is null then failures := failures || 'off: anyone gets a workspace'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_invite_create(%L, ''trial'', 1, null, 1, null)', boss)) not like '42501%' then
    failures := failures || 'off: nobody makes codes'::text; end if;

  insert into public.workspace_members (workspace_id, user_id, role) values (ws, adm, 'admin'), (ws, mem, 'member');
  update private.invite_settings set required_from = now() - interval '1 hour', admin_user_id = boss, attempts_per_10_minutes = 1000;

  -- 2. Who manages codes --------------------------------------------------------
  checks := checks + 1;
  got := concat_ws('/', left(pg_temp.outcome(format('select pg_temp.code(%L, ''free'')', boss)), 5), left(pg_temp.outcome(format('select pg_temp.code(%L, ''free'')', adm)), 5),
    left(pg_temp.outcome(format('select pg_temp.code(%L, ''free'')', mem)), 5), left(pg_temp.outcome(format('select pg_temp.code(%L, ''trial'')', p)), 5),
    left(pg_temp.outcome(format('select public.hub_invite_list(%L)', p)), 5), left(pg_temp.outcome(format('select public.hub_invite_revoke(%L, null, ''x'', ''y'')', p)), 5));
  if got <> 'ok/42501/42501/42501/42501/42501' then
    failures := failures || format('the one person who is named, not the admins or members of their workspace, not an owner of another (%s)', got); end if;

  -- 3. Needing a code -------------------------------------------------------------
  p := pg_temp.person('new@example.test');
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_bootstrap(%L)', p)) not like '42501 invite_required%' then failures := failures || 'a new person needs a code'::text; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated')::text, true);
  set local role authenticated;
  got := pg_temp.outcome(format('insert into public.workspaces (name, owner_id) values (''sneaky'', %L)', p));
  reset role;
  checks := checks + 1;
  if got not like '42501 invite_required%' then failures := failures || format('also when inserting the workspace directly (%s)', got); end if;
  checks := checks + 1;
  if public.hub_bootstrap(old)->'workspace'->>'id' is null or public.hub_bootstrap(boss)->'workspace'->>'id' <> ws::text or public.hub_bootstrap(mem)->'workspace'->>'id' <> ws::text then
    failures := failures || 'people from before do not'::text; end if;

  -- 4. Free codes -------------------------------------------------------------------
  c := pg_temp.code(boss, 'free');
  checks := checks + 1;
  if length(private.hub_norm_code(c)) < 24 or exists (select 1 from private.invite_codes where code_hash = c or position(replace(c, '-', '') in code_hash) > 0)
     or (select expires_at from private.invite_codes order by created_at desc, id limit 1) <> now() + interval '30 days' then
    failures := failures || 'long, kept as a hash, 30 days'::text; end if;
  checks := checks + 1;
  if pg_temp.redeem(p, ' ' || lower(c) || ' ') <> 'ok' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', p)) <> 'ok' then
    failures := failures || 'a free code lets the person in, typed in any case'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.account_plans where user_id = p) then failures := failures || 'a free code gives no plan'::text; end if;
  q := pg_temp.person('second@example.test');
  checks := checks + 1;
  if pg_temp.redeem(q, c) <> 'used_up' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', q)) = 'ok' then failures := failures || 'it works once'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_invite_create(%L, ''free'', 1, null, 2, null)', boss)) not like '22023%'
     or pg_temp.outcome(format('select public.hub_invite_create(%L, ''free'', 1, null, 1, 31)', boss)) not like '22023%' then
    failures := failures || 'a free code can''t be made for more uses or longer'::text; end if;
  c := pg_temp.code(boss, 'free', 1, 'late');
  update private.invite_codes set expires_at = now() where label = 'late';
  checks := checks + 1;
  if pg_temp.redeem(q, c) <> 'expired' then failures := failures || 'an expired code is refused'::text; end if;
  checks := checks + 1;
  if pg_temp.redeem(q, 'BCDF-GHJK-BCDF-GHJK-BCDF-GHJK') <> 'invalid' or pg_temp.redeem(q, '') <> 'invalid' then failures := failures || 'a made-up code is refused'::text; end if;

  -- 5. Trials -------------------------------------------------------------------------
  c := pg_temp.code(boss, 'trial', 3);
  q := pg_temp.person('jo.hn+one@gmail.com');
  -- On its own line: the queries in one expression don't see what it changed.
  got := pg_temp.redeem(q, c);
  checks := checks + 1;
  if got <> 'ok' or (select (plan_id, expires_at, source) from private.account_plans where user_id = q) is distinct from ('pro'::text, now() + interval '14 days', 'trial'::text)
     or (private.account_plan(q)).id <> 'pro' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', q)) <> 'ok' then
    failures := failures || 'a trial code: in, and 14 days of Pro'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from private.invite_redemptions where user_id = q and email = 'jo.hn+one@gmail.com' and email_normalized = 'john@gmail.com') then
    failures := failures || 'the address as it was is kept too'::text; end if;
  checks := checks + 1;
  got := concat_ws('/', pg_temp.redeem(pg_temp.person('john@gmail.com'), c), pg_temp.redeem(pg_temp.person('j.o.h.n@googlemail.com'), c), pg_temp.redeem(pg_temp.person('john+two@gmail.com'), pg_temp.code(boss, 'trial')));
  if got <> 'trial_used/trial_used/trial_used' then failures := failures || format('Gmail aliases share one trial (%s)', got); end if;
  checks := checks + 1;
  if (select uses from private.invite_codes where code_hash = private.hub_sha256(private.hub_norm_code(c))) <> 1 then failures := failures || 'a refusal uses nothing up'::text; end if;
  checks := checks + 1;
  got := concat_ws('/', pg_temp.redeem(pg_temp.person('jo.hn+one@example.test'), c), pg_temp.redeem(pg_temp.person('john@example.test'), c));
  if got <> 'ok/ok' then failures := failures || format('elsewhere those are different people (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.redeem(pg_temp.person('fourth@example.test'), c) <> 'used_up' then failures := failures || 'max_uses holds'::text; end if;
  checks := checks + 1;
  if array[private.normalize_email('A.B+x@GMail.com'), private.normalize_email('A.b+x@Outlook.com'), private.normalize_email('a.b@gmail.com.example.test'), private.normalize_email('a.b@notgmail.com')]
     <> array['ab@gmail.com', 'A.b+x@Outlook.com', 'a.b@gmail.com.example.test', 'a.b@notgmail.com'] then
    failures := failures || 'only Gmail''s own domains are changed'::text; end if;
  -- Deleting the account and signing up again.
  delete from public.workspaces where owner_id = q;
  delete from auth.users where id = q;
  checks := checks + 1;
  if pg_temp.redeem(pg_temp.person('jo.hn+one@gmail.com'), pg_temp.code(boss, 'trial')) <> 'trial_used' then failures := failures || 'a new account with the address gets no second trial'::text; end if;
  p := pg_temp.person('unconfirmed@example.test');
  update auth.users set email_confirmed_at = null where id = p;
  got := pg_temp.redeem(p, pg_temp.code(boss, 'trial'));
  checks := checks + 1;
  if got <> 'no_email' or exists (select 1 from private.account_plans where user_id = p) then failures := failures || format('an address nobody confirmed gets no trial (%s)', got); end if;
  insert into private.account_plans (user_id, plan_id) values (old, 'pro');
  got := pg_temp.redeem(old, pg_temp.code(boss, 'trial'));
  checks := checks + 1;
  if got <> 'already_on_plan' or (select expires_at from private.account_plans where user_id = old) is not null then
    failures := failures || 'a trial never replaces a plan'::text; end if;

  -- 6. Taking codes back ----------------------------------------------------------------
  r := public.hub_invite_create(boss, 'trial', 3, 'leaked', 50, null);
  c := r->'codes'->0->>'code'; c2 := pg_temp.code(boss, 'trial', 1, 'fine');
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_invite_revoke(%L, null, ''leaked'', '' '')', boss)) not like '22023%'
     or pg_temp.outcome(format('select public.hub_invite_revoke(%L, null, null, ''why'')', boss)) not like '22023%' then
    failures := failures || 'taking back needs a reason, and which'::text; end if;
  r := public.hub_invite_revoke(boss, null, 'leaked', 'posted on a forum');
  checks := checks + 1;
  if (r->>'revoked')::int <> 3 or (select count(*) from private.invite_codes where label = 'leaked' and revoked_by = boss and revoke_reason = 'posted on a forum' and revoked_at is not null) <> 3
     or not exists (select 1 from public.audit_log where workspace_id = ws and action = 'invite.revoked' and actor_user_id = boss and detail->>'reason' = 'posted on a forum') then
    failures := failures || 'all at once, with who and why'::text; end if;
  checks := checks + 1;
  p := pg_temp.person('late@example.test');
  if pg_temp.redeem(p, c) <> 'revoked' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', p)) = 'ok' then failures := failures || 'a code taken back is refused'::text; end if;
  checks := checks + 1;
  if pg_temp.redeem(p, c2) <> 'ok' then failures := failures || 'other codes still work'::text; end if;

  perform pg_temp.code(boss, 'trial', 1, repeat('long ', 18));
  checks := checks + 1;
  if (public.hub_invite_revoke(boss, null, repeat('long ', 18), 'x')->>'revoked')::int <> 1 then failures := failures || 'a label over 80 characters takes back its codes too'::text; end if;

  -- 7. Guessing ----------------------------------------------------------------------------
  update private.invite_settings set attempts_per_10_minutes = 5;
  p := pg_temp.person('guess@example.test'); c := pg_temp.code(boss, 'free');
  perform pg_temp.redeem(p, 'nope' || i) from generate_series(1, 5) i;
  checks := checks + 1;
  if pg_temp.redeem(p, c) <> 'rate_limited' then failures := failures || 'after 5 tries even a real code waits'::text; end if;
  checks := checks + 1;
  if pg_temp.redeem(pg_temp.person('other@example.test'), c) <> 'ok' then failures := failures || 'someone else does not'::text; end if;
  update private.invite_attempts set at = at - interval '10 minutes' where user_id = p;
  checks := checks + 1;
  if pg_temp.redeem(p, pg_temp.code(boss, 'free')) <> 'ok' then failures := failures || 'after 10 minutes it goes on'::text; end if;

  -- A gift is a plan too: a trial code is not used up on it.
  p := pg_temp.person('here-before@example.test', now() - interval '1 year');
  update private.plan_settings set charging_from = now() - interval '1 day';
  c := pg_temp.code(boss, 'trial');
  got := pg_temp.redeem(p, c);
  update private.plan_settings set charging_from = null;
  checks := checks + 1;
  if got <> 'already_on_plan' then failures := failures || format('a trial code is kept for after the gift (%s)', got); end if;

  -- But who signed up when codes were needed can't get in without one.
  p := pg_temp.person('in-between@example.test', now() - interval '1 hour');
  update private.invite_settings set required_from = now() - interval '2 hours';
  update private.plan_settings set charging_from = now();
  got := pg_temp.redeem(p, c);
  got := got || (select '/' || source || '/' || (expires_at = now() + interval '90 days') from private.account_term(p));
  checks := checks + 1;
  if got <> 'ok/gift/true' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', p)) <> 'ok' or pg_temp.redeem(p, pg_temp.code(boss, 'trial')) <> 'already_on_plan' then
    failures := failures || format('it lets them in, and the gift stays (%s)', got); end if;
  update private.plan_settings set charging_from = null;
  p := pg_temp.person('invited-by-hand@example.test');
  insert into private.account_plans (user_id, plan_id) values (p, 'pro');
  got := pg_temp.redeem(p, pg_temp.code(boss, 'trial'));
  got := got || (select '/' || source || '/' || (expires_at is null) from private.account_term(p));
  checks := checks + 1;
  if got <> 'ok/manual/true' then failures := failures || format('a trial code takes no better plan away (%s)', got); end if;

  -- 8. Codes that everyone may give away -------------------------------------------------------------
  p := pg_temp.person('giver@example.test');
  checks := checks + 1;
  if pg_temp.redeem(p, pg_temp.code(boss, 'free')) <> 'ok' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', p)) <> 'ok'
     or public.hub_invite_mine(p, false) <> '{"enabled": false}' or pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', p)) not like '42501%' then
    failures := failures || 'off: nobody has codes of their own'::text; end if;
  update private.invite_settings set member_codes_enabled = true;
  perform pg_temp.answered(p), pg_temp.answered(old);
  q := pg_temp.person('uninvited@example.test');
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', q)) not like '42501%' then failures := failures || 'someone who still needs a code can''t make one'::text; end if;
  r := public.hub_invite_mine(p, true); c := r->>'code';
  perform public.hub_invite_mine(p, true) from generate_series(1, 2);
  got := pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', p));
  checks := checks + 1;
  if (r->>'left')::int <> 2 or got not like '54000 invite_none_left%' or (public.hub_invite_mine(p, false)->>'left')::int <> 0
     or exists (select 1 from private.invite_codes where created_by = p and (kind <> 'free' or max_uses <> 1 or expires_at <> now() + interval '30 days')) then
    failures := failures || format('three free codes each, and no more (%s, %s)', r - 'code', got); end if;
  got := pg_temp.redeem(q, c);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.outcome(format('select public.hub_bootstrap(%L)', q)) <> 'ok' or exists (select 1 from private.account_plans where user_id = q) then
    failures := failures || format('one lets a person in, on Free without an end (%s)', got); end if;
  update private.invite_codes set expires_at = now() where created_by = p;
  checks := checks + 1;
  if (public.hub_invite_mine(p, false)->>'left')::int <> 2 then failures := failures || 'a code nobody used in time comes back, a used one does not'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select pg_temp.code(%L, ''trial'')', p)) not like '42501%' or pg_temp.outcome(format('select public.hub_invite_list(%L)', p)) not like '42501%' then
    failures := failures || 'and no trials, and no list'::text; end if;

  -- 9. Out of reach ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', boss, 'role', 'authenticated')::text, true);
  set local role authenticated;
  got := concat_ws('/', left(pg_temp.outcome('select * from private.invite_codes'), 5), left(pg_temp.outcome('select * from private.invite_redemptions'), 5),
    left(pg_temp.outcome('update private.invite_settings set required_from = null'), 5), left(pg_temp.outcome(format('select public.hub_invite_redeem(%L, ''x'')', boss)), 5),
    left(pg_temp.outcome(format('update private.invite_settings set admin_user_id = %L', boss)), 5), left(pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', boss)), 5));
  reset role;
  checks := checks + 1;
  if got <> '42501/42501/42501/42501/42501/42501' then failures := failures || format('a signed-in person reaches none of it directly (%s)', got); end if;
  -- The hub functions run as service_role, not as the owner of the database.
  set local role service_role;
  got := concat_ws('/', pg_temp.outcome(format('select public.hub_invite_create(%L, ''free'', 1, ''svc'', 1, null)', boss)), pg_temp.outcome(format('select public.hub_invite_list(%L)', boss)),
    pg_temp.outcome(format('select public.hub_invite_revoke(%L, null, ''svc'', ''x'')', boss)), pg_temp.outcome(format('select public.hub_invite_redeem(%L, ''x'')', old)), pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', old)));
  reset role;
  checks := checks + 1;
  if got <> 'ok/ok/ok/ok/ok' then failures := failures || format('service_role can run them (%s)', got); end if;

  if cardinality(failures) > 0 then
    raise exception 'invite_codes: % of % checks FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'invite_codes: all % checks passed', checks;
end;
$test$;
rollback;
