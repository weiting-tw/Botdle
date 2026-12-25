-- Checks for what happens to an account over time: the day charging starts, the
-- introductory price, the gift to people from the test period, and going back to
-- Free with more bots than it has room for. Same setup as plan_limits.sql: a
-- scratch database, run as its owner, everything rolled back.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type text default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
  select c.workspace_id, c.id, 'human', p_user, p_type::public.message_type, p_body from public.channels c where c.id = p_ch returning id;
$$;
create function pg_temp.post(p_tok text, p_ch uuid, p_n int default 1) returns text language plpgsql as $$
declare got text := 'ok';
begin
  for i in 1..p_n loop
    got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, ''x'', null, null, ''text'')', p_tok, p_ch));
    exit when got <> 'ok';
  end loop;
  return got;
end;
$$;
create function pg_temp.poll(p_tok text) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', p_tok));
$$;
create function pg_temp.used(p_user uuid) returns int language sql as $$
  select coalesce(sum(messages), 0)::int from private.bot_message_usage where user_id = p_user;
$$;
create function pg_temp.pause(p_agent uuid) returns text language sql as $$ select plan_pause from public.agents where id = p_agent; $$;
create function pg_temp.task_state(p_msg uuid, p_agent uuid) returns text language sql as $$
  select state from public.task_assignments where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.ev(p_msg uuid, p_agent uuid) returns bigint language sql as $$
  select id from public.delivery_events where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.why(p_msg uuid, p_agent uuid) returns text language sql as $$
  select string_agg(distinct reason_code::text, ',') from public.message_state_log
  where message_id = p_msg and (detail->>'agent_id')::uuid = p_agent and reason_code is not null;
$$;
-- now() stands still in here: move everything a connection did into the past.
create function pg_temp.back(p_conn uuid, p_by interval) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.connectors set last_poll_at = last_poll_at - p_by, last_heartbeat_at = last_heartbeat_at - p_by where id = p_conn;
  update private.connection_seats set admitted_at = admitted_at - p_by, last_seen_at = last_seen_at - p_by, realtime_at = realtime_at - p_by
   where connector_id = p_conn;
  set local session_replication_role = origin;
end;
$$;
-- Two polls p_gap apart.
create function pg_temp.twice(p_tok text, p_conn uuid, p_gap interval) returns text language plpgsql as $$
declare got text := pg_temp.poll(p_tok);
begin
  if got <> 'ok' then return got; end if;
  perform pg_temp.back(p_conn, p_gap);
  return pg_temp.poll(p_tok);
end;
$$;
create function pg_temp.pro(p_user uuid) returns jsonb language sql as $$
  select p from jsonb_array_elements(public.hub_plan_status(p_user)->'plans') p where p->>'id' = 'pro';
$$;
create function pg_temp.units(p_user uuid) returns numeric language sql as $$
  select coalesce(sum(units), 0) from private.live_seats(p_user);
$$;
-- A webhook subscription that p_conn's platform made.
create function pg_temp.hook(p_conn uuid, p_id text) returns void language sql as $$
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  values (p_id, p_conn, 'mention.created', '{}', 'https://example.test', gen_random_uuid(), now(), now() + interval '1 hour');
$$;
-- private.person_bots is private.agent_owner the other way round, each bot once,
-- and private.agent_owner is private.bot_owner.
create function pg_temp.owners_agree(p_users uuid[]) returns boolean language sql as $$
  select not exists (select 1 from public.agents a where private.agent_owner(a.id) is distinct from private.bot_owner(a.id))
     and not exists (select 1 from unnest(p_users) u(id) where
       array(select b.id from private.person_bots(u.id) b order by b.id)
       is distinct from array(select a.id from public.agents a where private.agent_owner(a.id) = u.id order by a.id));
$$;
create function pg_temp.listed(p_user uuid, p_agent uuid) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(public.hub_plan_status(p_user)->'choice'->'bots') e where (e->>'agent_id')::uuid = p_agent);
$$;
create table pg_temp.bots (h text primary key, id uuid, conn uuid, tok text);
create function pg_temp.bot(p_user uuid, p_ch uuid, p_h text) returns pg_temp.bots language plpgsql as $$
declare r jsonb; b pg_temp.bots;
begin
  r := public.hub_pair_token(public.hub_connect_create(p_user, (select workspace_id from public.channels where id = p_ch), p_h, null, array[p_ch], '[]')->>'connect_code');
  insert into pg_temp.bots values (p_h, (r->'agent'->>'id')::uuid, (r->>'connector_id')::uuid, r->>'token')
  on conflict (h) do update set id = excluded.id, conn = excluded.conn, tok = excluded.tok returning * into b;
  return b;
end;
$$;

create function pg_temp.st(p_user uuid) returns jsonb language sql as $$ select public.hub_plan_status(p_user) $$;
create function pg_temp.choose(p_user uuid, p_ids uuid[]) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_plan_choose(%L, %L)', p_user, p_ids));
$$;
create function pg_temp.blocks(p_ids uuid[]) returns text language sql as $$
  select string_agg(coalesce(private.plan_block(i), 'ok'), '/' order by n) from unnest(p_ids) with ordinality t(i, n);
$$;
-- Every plan date of the user moves p_by into the past.
create function pg_temp.later(p_user uuid, p_by interval) returns void language sql as $$
  update private.account_plans set expires_at = expires_at - p_by, updated_at = updated_at - p_by where user_id = p_user;
  update private.plan_choices set chosen_at = chosen_at - p_by where user_id = p_user;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- here since the test period
  v uuid := gen_random_uuid();   -- signs up after charging starts
  ws uuid; gen uuid; ws2 uuid; gen2 uuid;
  b pg_temp.bots[]; x pg_temp.bots; ids uuid[]; msg uuid; got text; r jsonb; day0 timestamptz;
  o uuid := gen_random_uuid();   -- owns ws3
  m uuid := gen_random_uuid();   -- admin of ws3 who leaves and comes back; owns ws4
  k uuid := gen_random_uuid();   -- admin of ws3 who stays
  ws3 uuid; gen3 uuid; ws4 uuid; gen4 uuid;
  mb pg_temp.bots; kb pg_temp.bots; o1 pg_temp.bots; o2 pg_temp.bots; o3 pg_temp.bots; m1 pg_temp.bots; m2 pg_temp.bots; m3 pg_temp.bots; m4 pg_temp.bots;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role, created_at) values
    (u, 'terms-u@example.test', 'authenticated', 'authenticated', now() - interval '1 year'),
    (v, 'terms-v@example.test', 'authenticated', 'authenticated', now());
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid; ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';

  -- 1. Not charging yet --------------------------------------------------------------
  checks := checks + 1;
  if (select (charging_from, gift_plan, gift_days, downgrade_grace_days) from private.plan_settings) is distinct from (null::timestamptz, 'pro'::text, 90, 7)
     or (select intro_months from private.plans where id = 'pro') is distinct from 6 then
    failures := failures || 'charging has not started; 90 days of Pro, 6 months, 7 days'::text; end if;
  update private.plan_settings set enforce = true;
  update private.plan_settings set enforced_at = now() - interval '2 hours', bot_messages_per_hour = 1000, human_messages_per_minute = 1000;
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'free' or pg_temp.pro(u)->>'intro_price_month' <> '3.00' or pg_temp.pro(u)->'intro_until' <> 'null' then
    failures := failures || 'until it starts nobody gets a gift, and the introductory price has no end'::text; end if;
  update private.plan_settings set charging_from = now() + interval '1 day';
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'free' or (pg_temp.pro(u)->>'intro_until')::timestamptz is distinct from now() + interval '1 day' + interval '6 months' then
    failures := failures || 'with a day set, the price has an end; the gift waits for the day'::text; end if;

  -- 2. The gift ------------------------------------------------------------------------
  update private.plan_settings set charging_from = now();
  checks := checks + 1;
  r := pg_temp.st(u);
  if r->>'plan' <> 'pro' or r->>'source' <> 'gift' or (r->>'expires_at')::timestamptz <> now() + interval '90 days' then
    failures := failures || format('from the day it starts, 90 days of Pro for who was there (%s)', r - 'plans'); end if;
  checks := checks + 1;
  if pg_temp.st(v)->>'plan' <> 'free' or pg_temp.st(v)->'expires_at' <> 'null' then failures := failures || 'not for who signs up on that day or later'::text; end if;
  update private.plan_settings set charging_from = now() - interval '90 days' + interval '1 second';
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'pro' then failures := failures || 'the gift lasts 90 days'::text; end if;
  update private.plan_settings set charging_from = now() - interval '90 days';
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'free' then failures := failures || 'then it is Free'::text; end if;
  -- A plan of their own that is better or longer goes first; a worse one takes nothing away.
  update private.plan_settings set charging_from = now();
  insert into private.account_plans (user_id, plan_id, expires_at, source) values (u, 'pro', now() + interval '5 days', 'trial');
  checks := checks + 1;
  if (pg_temp.st(u)->>'expires_at')::timestamptz <> now() + interval '90 days' then failures := failures || 'a shorter trial does not shorten the gift'::text; end if;
  update private.account_plans set plan_id = 'free', expires_at = null, source = 'manual' where user_id = u;
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'pro' then failures := failures || 'nor does a Free row'::text; end if;
  update private.account_plans set plan_id = 'pro' where user_id = u;
  checks := checks + 1;
  if pg_temp.st(u)->'expires_at' <> 'null' or pg_temp.st(u)->>'source' <> 'manual' then failures := failures || 'who pays stays on Pro'::text; end if;

  -- 3. The introductory price, and leaving ---------------------------------------------------
  day0 := now() - interval '6 months' + interval '10 days';
  update private.plan_settings set charging_from = day0;
  checks := checks + 1;
  if (pg_temp.pro(u)->>'intro_until')::timestamptz <> day0 + interval '6 months' or pg_temp.pro(u)->>'intro_price_month' <> '3.00' then
    failures := failures || 'the introductory price is for 6 months'::text; end if;
  got := pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', u));
  checks := checks + 1;
  r := pg_temp.st(u);
  if got <> 'ok' or r->>'plan' <> 'pro' or not (r->>'leaving')::boolean or (r->>'expires_at')::timestamptz <> day0 + interval '6 months' then
    failures := failures || format('a person can go back to Free when it ends, and keeps Pro until then (%s, %s)', got, r - 'plans'); end if;
  got := pg_temp.outcome(format('select public.hub_plan_leave(%L, false)', u));
  checks := checks + 1;
  if got <> 'ok' or pg_temp.st(u)->'expires_at' <> 'null' or (pg_temp.st(u)->>'leaving')::boolean then failures := failures || format('and change their mind (%s)', got); end if;
  update private.plan_settings set charging_from = now() - interval '6 months';
  checks := checks + 1;
  if pg_temp.pro(u)->'intro_price_month' <> 'null' or pg_temp.st(u)->>'plan' <> 'pro' then failures := failures || 'after 6 months it is the regular price, on the same plan'::text; end if;
  update private.plans set intro_until = now() + interval '1 year' where id = 'pro';
  checks := checks + 1;
  if (pg_temp.pro(u)->>'intro_until')::timestamptz <> now() + interval '1 year' then failures := failures || 'an end that is set by hand goes first'::text; end if;
  update private.plans set intro_until = null where id = 'pro';
  -- Nobody can make a plan longer that somebody else gave an end.
  update private.account_plans set expires_at = now() + interval '1 day' where user_id = u;
  got := pg_temp.outcome(format('select public.hub_plan_leave(%L, false)', u));
  checks := checks + 1;
  if got not like '55000 plan_limit%' or pg_temp.st(u)->'expires_at' = 'null' then failures := failures || format('an end from the owner of Botdle stays (%s)', got); end if;
  update private.account_plans set source = 'trial' where user_id = u;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', u)) not like '55000 plan_limit%' or pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', v)) not like '55000 plan_limit%' then
    failures := failures || 'a trial and Free have nothing to leave'::text; end if;

  -- 4. Back on Free with 5 bots ------------------------------------------------------------------
  update private.plan_settings set charging_from = null;
  for i in 1..5 loop
    x := pg_temp.bot(u, gen, 't' || i); b[i] := x; ids[i] := x.id;
    perform pg_temp.twice(x.tok, x.conn, '25 s');
    perform pg_temp.back(x.conn, make_interval(secs => 60 - 10 * i));   -- t1 came first
    perform pg_temp.poll(x.tok);
  end loop;
  perform pg_temp.post(b[1].tok, gen, 3);
  update private.plans set bot_messages_per_month = 2 where id = 'free';
  checks := checks + 1;
  if pg_temp.units(u) <> 5 or pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' then failures := failures || format('set up: five always-on bots on a trial (%s, %s)', pg_temp.units(u), pg_temp.blocks(ids)); end if;
  r := pg_temp.st(u)->'choice';
  checks := checks + 1;
  if r->>'plan' <> 'free' or (r->>'units')::numeric <> 3 or (r->>'from')::timestamptz <> now() + interval '1 day' or (r->>'made')::boolean or jsonb_array_length(r->'bots') <> 5 then
    failures := failures || format('the page can ask in time which ones to keep (%s)', r); end if;
  perform pg_temp.later(u, '1 day');
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.st(u)->>'plan' <> 'free' or pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' or pg_temp.poll(b[5].tok) <> 'ok' or (pg_temp.st(u)->'choice'->>'from')::timestamptz <> now() + interval '7 days' then
    failures := failures || format('the trial is over: for 7 days no bot is cut off (%s)', pg_temp.blocks(ids)); end if;
  checks := checks + 1;
  if (pg_temp.st(u)->'bot_messages'->>'used')::int <> 0 or (pg_temp.st(u)->'bot_messages'->>'limit')::int <> 2 or pg_temp.post(b[1].tok, gen) <> 'ok' then
    failures := failures || 'its messages are Free''s at once, and what Pro sent this month does not use them up'::text; end if;
  update private.plans set bot_messages_per_month = 1000 where id = 'free';
  perform pg_temp.later(u, '6 days 23 hours');
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' then failures := failures || 'nor on the last day'::text; end if;
  perform pg_temp.later(u, '1 hour');
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/ok/connections/connections' or pg_temp.poll(b[5].tok) not like '55000%' or pg_temp.st(u)->'choice'->'from' <> 'null' then
    failures := failures || format('after them, with no choice made, the first ones stay (%s)', pg_temp.blocks(ids)); end if;

  -- 5. Choosing --------------------------------------------------------------------------------------
  checks := checks + 1;
  got := concat_ws(' ; ', pg_temp.choose(u, ids), pg_temp.choose(u, '{}'), pg_temp.choose(v, array[ids[1]]), pg_temp.choose(u, array[ids[1], gen_random_uuid()]));
  if got not like '22023%; 22023%; P0002%; P0002%' then failures := failures || format('not more than fit, not none, not other people''s (%s)', got); end if;
  msg := pg_temp.say(gen, u, '@t1 @t4 go', 'task_request');
  got := pg_temp.choose(u, array[ids[1], ids[4], ids[5], ids[1]]);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.blocks(ids) <> 'ok/choice/choice/ok/ok' then failures := failures || format('the chosen three stay, the others stop (%s, %s)', got, pg_temp.blocks(ids)); end if;
  checks := checks + 1;
  if pg_temp.pause(ids[2]) is distinct from 'choice' or pg_temp.pause(ids[4]) is not null then failures := failures || 'the page sees it at once'::text; end if;
  checks := checks + 1;
  got := concat_ws(' ; ', pg_temp.poll(b[4].tok), pg_temp.poll(b[5].tok), pg_temp.poll(b[2].tok), pg_temp.post(b[3].tok, gen));
  if got not like 'ok ; ok ; 55000 plan_limit%; 54000 plan_limit%' or pg_temp.units(u) <> 3 then failures := failures || format('the others can neither connect nor post (%s, %s)', got, pg_temp.units(u)); end if;
  msg := pg_temp.say(gen, u, '@t2 @t4 go', 'task_request');
  checks := checks + 1;
  if pg_temp.task_state(msg, ids[2]) <> 'plan_paused' or pg_temp.task_state(msg, ids[4]) <> 'open' then failures := failures || 'nor get a task'::text; end if;
  r := pg_temp.st(u)->'choice';
  checks := checks + 1;
  if not (r->>'made')::boolean or (select string_agg(e->>'handle', ',' order by e->>'handle') from jsonb_array_elements(r->'bots') e where (e->>'kept')::boolean) <> 't1,t4,t5' then
    failures := failures || format('the page shows what was chosen (%s)', r); end if;
  got := pg_temp.choose(u, array[ids[2], ids[3]]);
  x := pg_temp.bot(u, gen, 'fresh');
  checks := checks + 1;
  if got <> 'ok' or pg_temp.blocks(ids || x.id) <> 'choice/ok/ok/choice/choice/ok' or pg_temp.pause(ids[2]) is not null or pg_temp.poll(x.tok) <> 'ok' then
    failures := failures || format('it can be changed, and a bot made later may use what is free (%s, %s)', got, pg_temp.blocks(ids || x.id)); end if;
  -- A bigger plan has room for all; back on Free the choice still holds.
  update private.account_plans set source = 'manual', expires_at = null, updated_at = now() where user_id = u;
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' or pg_temp.poll(b[1].tok) <> 'ok' then failures := failures || format('on Pro nobody is left out (%s)', pg_temp.blocks(ids)); end if;
  delete from private.account_plans where user_id = u;
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'choice/ok/ok/choice/choice' then failures := failures || format('without it the choice holds (%s)', pg_temp.blocks(ids)); end if;
  got := pg_temp.choose(u, null);
  checks := checks + 1;
  if got <> 'ok' or (pg_temp.st(u)->'choice'->>'made')::boolean or pg_temp.blocks(ids) like '%choice%' then failures := failures || format('it can be taken back (%s)', got); end if;

  -- Chosen before the plan ends: no need to wait 7 days.
  insert into private.account_plans (user_id, plan_id, expires_at, source) values (u, 'pro', now() + interval '1 day', 'trial');
  got := pg_temp.choose(u, array[ids[1], ids[2], ids[3]]);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' then failures := failures || format('a choice made early changes nothing yet (%s, %s)', got, pg_temp.blocks(ids)); end if;
  perform pg_temp.later(u, '1 day');
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/ok/choice/choice' then failures := failures || format('and holds from the day the plan ends (%s)', pg_temp.blocks(ids)); end if;

  -- Two that look in now and then are half a place.
  got := pg_temp.choose(u, null);
  delete from private.account_plans where user_id = u;
  update private.connection_seats set realtime = false, realtime_at = null where connector_id in (b[4].conn, b[5].conn);
  checks := checks + 1;
  if pg_temp.choose(u, array[ids[1], ids[2], ids[4], ids[5]]) <> 'ok' or pg_temp.choose(u, array[ids[1], ids[2], ids[3], ids[4]]) not like '22023%' then
    failures := failures || 'what a bot takes counts, not how many there are'::text; end if;

  -- 6. No choice made, a choice from before, and room again --------------------------------------------
  -- t5 was made first, t1 last; t1 connected first.
  update private.connection_seats set realtime = true, realtime_at = now() where user_id = u;
  update public.agents a set created_at = now() - t.n * interval '1 day' from unnest(ids) with ordinality t(i, n) where a.id = t.i;
  delete from public.agents where id = x.id;
  delete from private.plan_choices where user_id = u; delete from private.plan_told where user_id = u;   -- now() stands still
  -- The five were made at the same moment, so chance picked the three that section 4 told about: they may read '@t5 @t4 @t3' too.
  delete from public.messages where channel_id = gen and meta->>'event' = 'plan_choose_bots';
  insert into private.account_plans (user_id, plan_id, expires_at, source) values (u, 'pro', now() + interval '1 day', 'trial');
  r := pg_temp.st(u)->'choice';
  checks := checks + 1;
  if (r->>'made')::boolean or (r->>'auto_from')::timestamptz is distinct from now() + interval '8 days'
     or (select string_agg(e->>'handle', ',' order by e->>'handle') from jsonb_array_elements(r->'bots') e where (e->>'kept')::boolean) is distinct from 't3,t4,t5' then
    failures := failures || format('the page says which ones stay without a choice, and from when (%s)', r); end if;
  perform pg_temp.later(u, '1 day');
  perform private.plan_sweep(); perform private.plan_sweep();
  checks := checks + 1;
  if (select count(*) from public.messages m where m.channel_id = gen and m.meta->>'event' = 'plan_choose_bots' and m.meta->>'kept' = '@t5 @t4 @t3' and (m.meta->>'until')::timestamptz = now() + interval '7 days') <> 1
     or pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' then failures := failures || 'when the plan ends the channel is told, once'::text; end if;
  perform pg_temp.later(u, '7 days');
  -- Two of those that stay are away just then: that changes nothing.
  perform pg_temp.back(b[4].conn, '10 minutes'); perform pg_temp.back(b[5].conn, '10 minutes');
  perform private.plan_sweep(); perform private.plan_sweep();
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'choice/choice/ok/ok/ok' or pg_temp.poll(b[5].tok) <> 'ok' or pg_temp.poll(b[1].tok) not like '55000%' or (pg_temp.st(u)->'choice'->>'made')::boolean then
    failures := failures || format('after 7 days the bots made first stay, whoever is online (%s)', pg_temp.blocks(ids)); end if;
  checks := checks + 1;
  if (select count(*) from public.messages m where m.channel_id = gen and m.meta->>'event' = 'plan_bots_kept' and m.meta->>'kept' = '@t5 @t4 @t3') <> 1 then
    failures := failures || 'and the channel is told which'::text; end if;
  got := pg_temp.choose(u, array[ids[1], ids[2], ids[5]]);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.blocks(ids) <> 'ok/ok/choice/choice/ok' or not (pg_temp.st(u)->'choice'->>'made')::boolean then failures := failures || format('the person can still choose others (%s, %s)', got, pg_temp.blocks(ids)); end if;
  -- That choice is over when another plan has begun since: 7 days again, and then it goes first.
  update private.plan_choices set chosen_at = now() - interval '30 days' where user_id = u;
  update private.account_plans set expires_at = now() - interval '1 minute', updated_at = now() - interval '14 days' where user_id = u;
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/ok/ok/ok' or (pg_temp.st(u)->'choice'->>'made')::boolean then failures := failures || format('a choice from before the plan does not take the 7 days away (%s)', pg_temp.blocks(ids)); end if;
  perform pg_temp.later(u, '7 days'); perform private.plan_sweep();
  checks := checks + 1;
  if pg_temp.blocks(ids) <> 'ok/ok/choice/choice/ok' or not (select auto and chosen_at = now() from private.plan_choices where user_id = u) then failures := failures || format('without a new one the bots chosen before stay (%s)', pg_temp.blocks(ids)); end if;
  delete from private.account_plans where user_id = u;
  -- A place that becomes free is used.
  got := pg_temp.choose(u, array[ids[1], ids[2], ids[3]]);
  update public.connectors set status = 'revoked', revoked_at = now() where id = b[5].conn;
  perform public.hub_delete_agent(u, ids[5]);
  got := got || pg_temp.blocks(ids[1:4]);
  update public.connectors set status = 'revoked', revoked_at = now() where id = b[1].conn;
  perform public.hub_delete_agent(u, ids[1]);
  checks := checks + 1;
  if got <> 'okok/ok/ok/choice' or pg_temp.blocks(ids[2:4]) <> 'ok/ok/ok' or pg_temp.poll(b[4].tok) <> 'ok' then
    failures := failures || format('once all that are left fit, nobody is left out (%s, %s)', got, pg_temp.blocks(ids[2:4])); end if;
  -- Bots that are not in use take no place.
  x := pg_temp.bot(u, gen, 'never');
  x := pg_temp.bot(u, gen, 'gone'); set local session_replication_role = replica;
  update public.connectors set last_heartbeat_at = now() - interval '15 days' where id = x.conn;
  set local session_replication_role = origin;
  r := pg_temp.st(u)->'choice'->'bots';
  checks := checks + 1;
  if (select string_agg(e->>'handle', ',' order by e->>'handle') from jsonb_array_elements(r) e) is distinct from 't2,t3,t4' then
    failures := failures || format('a bot that never connected or was away for 14 days is not on the list (%s)', r); end if;

  -- 7. An end that somebody else gives a plan -------------------------------------------------------------
  insert into private.account_plans (user_id, plan_id) values (u, 'pro');
  update private.plan_settings set charging_from = now();
  got := pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', u));
  -- As in supabase/README.md, with leaving forgotten.
  insert into private.account_plans (user_id, plan_id, expires_at) values (u, 'pro', now() + interval '30 days')
  on conflict (user_id) do update set plan_id = excluded.plan_id, expires_at = excluded.expires_at, source = 'manual', updated_at = now();
  got := got || pg_temp.outcome(format('select public.hub_plan_leave(%L, false)', u));
  checks := checks + 1;
  if got not like 'ok55000 plan_limit%' or (select expires_at from private.account_plans where user_id = u) is distinct from now() + interval '30 days' then
    failures := failures || format('who once left cannot make it endless (%s)', got); end if;
  update private.account_plans set expires_at = null where user_id = u;
  update private.plan_settings set enforce = false;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', u)) not like '55000 plan_limit%' then failures := failures || 'with the limits off a plan is not changed'::text; end if;
  update private.plan_settings set enforce = true, charging_from = null;
  delete from private.account_plans where user_id = u;

  -- 8. Out of reach ---------------------------------------------------------------------------------
  set local role service_role;
  got := concat_ws('/', pg_temp.outcome(format('select public.hub_plan_status(%L)', u)), pg_temp.outcome(format('select public.hub_plan_choose(%L, null)', u)), left(pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', u)), 16));
  reset role;
  checks := checks + 1;
  if got <> 'ok/ok/55000 plan_limit' then failures := failures || format('service_role can run them (%s)', got); end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
  got := concat_ws('/', left(pg_temp.outcome('select * from private.plan_choices'), 5), left(pg_temp.outcome('update private.plan_settings set charging_from = now()'), 5),
    left(pg_temp.outcome(format('select public.hub_plan_choose(%L, null)', v)), 5), left(pg_temp.outcome(format('select public.hub_plan_leave(%L, true)', v)), 5));
  reset role;
  checks := checks + 1;
  if got <> '42501/42501/42501/42501' then failures := failures || format('a signed-in person reaches none of it directly (%s)', got); end if;

  -- 9. Who added a bot leaves its workspace ------------------------------------------------------------
  insert into auth.users (id, email, aud, role, created_at)
  select i, 'terms-' || i || '@example.test', 'authenticated', 'authenticated', now() from unnest(array[o, m, k]) i;
  ws3 := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid; ws4 := (public.hub_bootstrap(m)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws3, m, 'admin'), (ws3, k, 'admin');
  select id into gen3 from public.channels where workspace_id = ws3 and name = 'general';
  select id into gen4 from public.channels where workspace_id = ws4 and name = 'general';
  mb := pg_temp.bot(m, gen3, 'mb'); kb := pg_temp.bot(k, gen3, 'kb');
  o1 := pg_temp.bot(o, gen3, 'o1'); o2 := pg_temp.bot(o, gen3, 'o2');
  m1 := pg_temp.bot(m, gen4, 'm1'); m2 := pg_temp.bot(m, gen4, 'm2');
  got := concat_ws('/', pg_temp.twice(mb.tok, mb.conn, '25 s'), pg_temp.twice(kb.tok, kb.conn, '25 s'), pg_temp.twice(o1.tok, o1.conn, '25 s'),
    pg_temp.twice(o2.tok, o2.conn, '25 s'), pg_temp.twice(m1.tok, m1.conn, '25 s'), pg_temp.twice(m2.tok, m2.conn, '25 s'),
    pg_temp.post(mb.tok, gen3), pg_temp.post(kb.tok, gen3));
  checks := checks + 1;
  if got <> 'ok/ok/ok/ok/ok/ok/ok/ok' or private.agent_owner(mb.id) <> m or private.agent_owner(kb.id) <> k or pg_temp.used(m) <> 1 or pg_temp.used(k) <> 1
     or pg_temp.used(o) <> 0 or pg_temp.units(m) <> 3 or pg_temp.units(o) <> 2 or pg_temp.units(k) <> 1 or not pg_temp.owners_agree(array[o, m, k]) then
    failures := failures || format('while they are in the workspace, a bot counts for who added it (%s, m %s, o %s)', got, pg_temp.units(m), pg_temp.units(o)); end if;
  -- Choices saved before anybody leaves: m does without mb, o keeps both of theirs.
  got := concat_ws('/', pg_temp.choose(m, array[m1.id, m2.id]), pg_temp.choose(o, array[o1.id, o2.id]));
  checks := checks + 1;
  if got <> 'ok/ok' or private.plan_block(mb.id) is not null then failures := failures || format('set up: saved choices (%s)', got); end if;

  got := pg_temp.outcome(format('select public.hub_remove_member(%L, %L, %L)', o, ws3, m));
  checks := checks + 1;
  if got <> 'ok' or (select status from public.connectors where id = mb.conn) <> 'revoked' or private.agent_owner(mb.id) is distinct from o
     or (select count(*) from private.person_bots(o) b where b.id = mb.id) <> 1 or exists (select 1 from private.person_bots(m) b where b.id = mb.id)
     or not pg_temp.owners_agree(array[o, m, k]) then
    failures := failures || format('once they left, the bot is the workspace owner''s (%s)', got); end if;
  -- Another admin pairs it again: it is the same bot, still created_by the one who left.
  -- Only a bot's owner may connect it now; this builds the older state, shared with someone else.
  update public.agents set created_by = k where id = mb.id;
  mb := pg_temp.bot(k, gen3, 'mb');
  update public.agents set created_by = m where id = mb.id;
  got := concat_ws('/', pg_temp.twice(mb.tok, mb.conn, '25 s'), pg_temp.post(mb.tok, gen3, 2));
  checks := checks + 1;
  if got <> 'ok/ok' or (select created_by from public.agents where id = mb.id) <> m or private.agent_owner(mb.id) <> o
     or (select user_id from private.connection_seats where connector_id = mb.conn) is distinct from o then
    failures := failures || format('paired again by somebody else, its seat is the workspace owner''s (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.used(o) <> 2 or pg_temp.used(m) <> 1 or pg_temp.used(k) <> 1 then
    failures := failures || format('and so are its messages (o %s, m %s, k %s)', pg_temp.used(o), pg_temp.used(m), pg_temp.used(k)); end if;
  checks := checks + 1;
  if not pg_temp.listed(o, mb.id) or pg_temp.listed(m, mb.id) or pg_temp.listed(k, mb.id) or pg_temp.units(o) <> 3 or pg_temp.units(k) <> 1 then
    failures := failures || format('it is on the owner''s plan page, not the leaver''s (o %s, k %s)', pg_temp.units(o), pg_temp.units(k)); end if;
  -- The choice o saved does not know it: it takes the free unit, and the next one has none.
  o3 := pg_temp.bot(o, gen3, 'o3');
  got := concat_ws('/', coalesce(private.plan_block(mb.id), 'ok'), coalesce(private.plan_block(o1.id), 'ok'), coalesce(private.plan_block(o2.id), 'ok'), left(pg_temp.poll(o3.tok), 5));
  checks := checks + 1;
  if got <> 'ok/ok/ok/55000' then failures := failures || format('it uses one of the owner''s units (%s)', got); end if;
  -- The choice m saved still names it, and stops nothing of m's: three of their own fit.
  m3 := pg_temp.bot(m, gen4, 'm3');
  got := concat_ws('/', pg_temp.twice(m3.tok, m3.conn, '25 s'), pg_temp.blocks(array[m1.id, m2.id, m3.id]));
  checks := checks + 1;
  if got <> 'ok/ok/ok/ok' or pg_temp.units(m) <> 3 then failures := failures || format('the leaver''s plan is not reduced by it (%s, %s)', got, pg_temp.units(m)); end if;
  m4 := pg_temp.bot(m, gen4, 'm4');
  got := concat_ws('/', left(pg_temp.poll(m4.tok), 5), pg_temp.choose(m, array[m1.id, m2.id, m3.id]), pg_temp.choose(m, array[mb.id]));
  checks := checks + 1;
  if got not like '55000/ok/P0002%' then failures := failures || format('the leaver can choose among their own only (%s)', got); end if;
  delete from public.agents where id = m4.id;
  update private.plan_choices set left_out = array[mb.id] where user_id = m;   -- as saved before they left
  -- The minute check finds it under the workspace's owner, also when it is the only bot of theirs that is not archived.
  update public.agents set archived_at = now() where workspace_id = ws3 and id <> mb.id and private.agent_owner(id) = o;
  update private.plans set bot_messages_per_month = 2 where id = 'free';
  perform private.plan_sweep();
  checks := checks + 1;
  if pg_temp.pause(mb.id) is distinct from 'quota' then failures := failures || format('the minute check stops it with the owner''s plan (%s)', pg_temp.pause(mb.id)); end if;
  update public.agents set plan_pause = null where id = mb.id;
  perform private.plan_sweep(o);
  checks := checks + 1;
  if pg_temp.pause(mb.id) is distinct from 'quota' then failures := failures || format('so does the check for the owner alone (%s)', pg_temp.pause(mb.id)); end if;
  update private.plans set bot_messages_per_month = 1000 where id = 'free';
  perform private.plan_sweep(o);
  checks := checks + 1;
  if pg_temp.pause(mb.id) is not null then failures := failures || 'and lets it go again'::text; end if;
  update public.agents set archived_at = null where workspace_id = ws3;

  -- They join again: theirs once more, and the choice they saved holds for it.
  insert into public.workspace_members (workspace_id, user_id, role) values (ws3, m, 'member');
  got := pg_temp.post(mb.tok, gen3);
  checks := checks + 1;
  if got not like '54000 plan_limit%' or private.agent_owner(mb.id) <> m or private.plan_block(mb.id) is distinct from 'choice' or pg_temp.used(o) <> 2
     or not pg_temp.listed(m, mb.id) or pg_temp.listed(o, mb.id) or pg_temp.units(o) <> 2 or not pg_temp.owners_agree(array[o, m, k]) then
    failures := failures || format('back again, it is theirs, and left out as they had chosen (%s, %s)', got, private.plan_block(mb.id)); end if;
  got := pg_temp.choose(m, null);
  delete from public.agents where id = m3.id;
  got := concat_ws('/', got, coalesce(private.plan_block(mb.id), 'ok'), pg_temp.poll(mb.tok), pg_temp.post(mb.tok, gen3));
  checks := checks + 1;
  if got <> 'ok/ok/ok/ok' or pg_temp.used(m) <> 2 or pg_temp.units(m) <> 3 then failures := failures || format('with room it works on their plan (%s, %s)', got, pg_temp.used(m)); end if;

  if cardinality(failures) > 0 then
    raise exception 'account_terms: % of % checks FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'account_terms: all % checks passed', checks;
end;
$test$;
rollback;
