-- Checks for the channel_limits migration: pausing a channel, and how many
-- messages its bots may send a day. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
grant all on pg_temp.fails, pg_temp.ran to public;
grant usage on sequence pg_temp.fails_n_seq to public;
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
-- 'ok:<rows>', or SQLSTATE and message of running a statement.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
  set local role authenticated;
  got := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type text default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type)
  select workspace_id, id, 'human', p_user, p_body, p_type::public.message_type from public.channels where id = p_ch returning id;
$$;
create function pg_temp.post(p_tok text, p_ch uuid, p_body text, p_event bigint default null, p_key text default null, p_type text default 'text')
returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, %L, %L, %L)', p_tok, p_ch, p_body, p_key, p_event, p_type));
$$;
create function pg_temp.event(p_msg uuid, p_agent uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg and agent_id = p_agent order by id desc limit 1;
$$;
create function pg_temp.not_woken(p_msg uuid, p_agent uuid) returns text language sql as $$
  select reason_code::text from public.message_state_log
   where message_id = p_msg and state = 'failed' and detail->>'agent_id' = p_agent::text and (detail->>'not_woken')::boolean;
$$;
create function pg_temp.polled(p_tok text, p_msg uuid) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') e where e->'message'->>'id' = p_msg::text);
$$;
-- What a person gets who writes a bot's message into the table.
create function pg_temp.forge(p_user uuid, p_ws uuid, p_ch uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format(
    'insert into public.messages (workspace_id, channel_id, sender_kind, body) values (%L, %L, ''agent'', ''x'')', p_ws, p_ch));
$$;
create function pg_temp.audits(p_ch uuid, p_action text) returns bigint language sql as $$
  select count(*) from public.audit_log where target_id = p_ch::text and action = p_action;
$$;
create function pg_temp.today(p_ch uuid) returns bigint language sql as $$
  select count(*) from public.messages where channel_id = p_ch and sender_kind = 'agent'
     and created_at >= date_trunc('day', now(), 'UTC');
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member of ws, admin of the channel `gen` only
  q uuid := gen_random_uuid();   -- member of ws
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; gen uuid; side uuid; secret uuid; one uuid; two uuid; echo uuid;
  t_one text; t_two text;
  msg uuid; m2 uuid; got text; none text; hook_key text; r jsonb; ev public.delivery_events; row_ public.audit_log; n bigint;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'limits-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'secret', u, 'private') returning id into secret;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'admin');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', q, 'post');
  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(v, ws, 'two', 'Two', array[gen, side], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  update public.agents set audience = 'members' where workspace_id = ws;   -- u wakes v's bot, and bots each other
  select id into echo from public.agents where workspace_id = ws and handle = 'echo';

  -- 1. Nothing set: as before ------------------------------------------------
  perform pg_temp.ok('nothing set: a bot posts', pg_temp.post(t_one, gen, 'hello') = 'ok:1');
  msg := pg_temp.say(gen, u, '@one hi');
  perform pg_temp.ok('nothing set: a bot is woken', pg_temp.polled(t_one, msg));

  -- 2. Who may change it -----------------------------------------------------
  foreach got in array array['paused_at = now()', 'daily_message_budget = 5'] loop
    perform pg_temp.ok('a member cannot set ' || got, pg_temp.as_user(q, format('update public.channels set %s where id = %L', got, gen)) = 'ok:0');
    perform pg_temp.ok('a channel admin who is a member cannot set ' || got,
      pg_temp.as_user(p, format('update public.channels set %s where id = %L', got, gen)) like '42501%');
    perform pg_temp.ok('an outsider cannot set ' || got, pg_temp.as_user(x, format('update public.channels set %s where id = %L', got, gen)) = 'ok:0');
    perform pg_temp.ok('an OAuth client of the owner cannot set ' || got,
      pg_temp.as_user(u, format('update public.channels set %s where id = %L', got, gen), 'client') = 'ok:0');
  end loop;
  perform pg_temp.ok('that channel admin still sets the hop limit',
    pg_temp.as_user(p, format('update public.channels set hop_limit = 9 where id = %L', gen)) = 'ok:1');
  got := pg_temp.as_user(q, format('insert into public.channels (workspace_id, name, created_by, daily_message_budget) values (%L, ''q-one'', %L, 1)', ws, q));
  perform pg_temp.ok('a member cannot make a channel that starts with a budget', got like '42501%', got);
  perform pg_temp.ok('but makes one without', pg_temp.as_user(q, format('insert into public.channels (workspace_id, name, created_by) values (%L, ''q-two'', %L)', ws, q)) = 'ok:1');
  got := pg_temp.as_user(v, format('insert into public.channels (workspace_id, name, created_by, daily_message_budget) values (%L, ''v-one'', %L, 1)', ws, v));
  perform pg_temp.ok('an admin makes one with, and it is logged', got = 'ok:1' and (select count(*) from public.audit_log
    where workspace_id = ws and action = 'channel.daily_budget_changed' and actor_user_id = v and detail->>'to' = '1') = 1, got);
  perform pg_temp.ok('refused changes changed and logged nothing',
    (select paused_at is null and daily_message_budget is null from public.channels where id = gen)
    and pg_temp.audits(gen, 'channel.paused') + pg_temp.audits(gen, 'channel.daily_budget_changed') = 0);
  update public.channels set paused_at = null, daily_message_budget = null where id = gen;
  perform pg_temp.ok('0 is not a budget', pg_temp.as_user(v, format('update public.channels set daily_message_budget = 0 where id = %L', gen)) like '23514%');

  -- 3. Pausing ----------------------------------------------------------------
  msg := pg_temp.say(gen, u, '@one waiting');            -- waits, not fetched
  m2 := pg_temp.say(gen, u, '@two in hand');
  perform public.hub_poll(t_two, 0, 50, true);
  ev := pg_temp.event(m2, two);
  perform public.hub_ack(t_two, array[ev.id]);
  got := pg_temp.as_user(v, format('update public.channels set paused_at = ''2001-01-01'' where id = %L', gen));
  perform pg_temp.ok('an admin pauses', got = 'ok:1', got);
  perform pg_temp.ok('the time is the server''s', (select paused_at = now() from public.channels where id = gen));
  select * into row_ from public.audit_log where target_id = gen::text and action = 'channel.paused';
  perform pg_temp.ok('pausing is in the audit log, by whom', row_.actor_user_id = v and row_.actor_kind = 'human' and row_.workspace_id = ws
    and row_.detail->>'from' is null and row_.detail->>'to' is not null, row_.detail::text);
  -- As if it had been paused an hour ago; now() stands still in this test.
  perform pg_temp.outcome('alter table public.channels disable trigger channels_limits_check, disable trigger channels_limits_changed');
  update public.channels set paused_at = now() - interval '1 hour' where id = gen;
  perform pg_temp.outcome('alter table public.channels enable trigger channels_limits_check, enable trigger channels_limits_changed');
  perform pg_temp.as_user(u, format('update public.channels set paused_at = now() where id = %L', gen));
  perform pg_temp.ok('pausing again changes nothing', (select paused_at = now() - interval '1 hour' from public.channels where id = gen) and pg_temp.audits(gen, 'channel.paused') = 1);
  ev := pg_temp.event(msg, one);
  perform pg_temp.ok('what was waiting ends, with the reason', ev.state = 'failed' and ev.last_error_code = 'channel_paused', ev.state::text);
  perform pg_temp.ok('and is not handed out', not pg_temp.polled(t_one, msg));
  perform pg_temp.ok('what a bot has in hand stays', (pg_temp.event(m2, two)).state = 'delivered');

  got := pg_temp.post(t_one, gen, 'news');
  perform pg_temp.ok('paused: a bot cannot post', got like '55000 channel_paused:%resumes it%', got);
  msg := pg_temp.say(gen, u, '@one are you there');
  perform pg_temp.ok('paused: a person posts', msg is not null);
  perform pg_temp.ok('paused: that wakes nobody', (pg_temp.event(msg, one)).id is null and pg_temp.not_woken(msg, one) = 'channel_paused');
  perform pg_temp.ok('paused: another channel goes on', pg_temp.post(t_one, side, 'here') = 'ok:1');

  -- The answer to an event in hand: refused, without an error.
  ev := pg_temp.event(m2, two);
  n := pg_temp.today(gen);
  begin
    r := public.hub_send_message(t_two, null, 'my answer', 'reply:' || ev.id, ev.id, 'text');
  exception when others then r := jsonb_build_object('raised', sqlstate || ' ' || sqlerrm);
  end;
  perform pg_temp.ok('paused: a reply is refused, and says why', r->>'refused' = 'channel_paused' and r->'message_id' = 'null' and r->>'message' like 'channel_paused:%'
    and r->'duplicate' = 'false', r::text);
  perform pg_temp.ok('paused: nothing was posted', pg_temp.today(gen) = n);
  ev := pg_temp.event(m2, two);
  perform pg_temp.ok('the event ends with the reason', ev.state = 'failed' and ev.last_error_code = 'channel_paused' and ev.reply_message_id is null, ev.state::text);
  perform pg_temp.ok('one log line for it', (select count(*) from public.message_state_log where delivery_event_id = ev.id and state = 'failed') = 1);
  got := pg_temp.post(t_two, null, '@one do it', ev.id, null, 'task_request');
  perform pg_temp.ok('paused: a task for another bot is an error', got like '55000 channel_paused:%', got);
  perform pg_temp.ok('paused: a bot still reports, checks in and leaves', public.hub_report_status(t_two, ev.id, 'processing', null, '{}') is not null
    and public.hub_heartbeat(t_two, 'idle', null) is not null and pg_temp.outcome(format('select public.hub_disconnect(%L)', t_two)) = 'ok:1');

  got := pg_temp.as_user(u, format('update public.channels set paused_at = null where id = %L', gen));
  perform pg_temp.ok('the owner resumes', got = 'ok:1' and pg_temp.audits(gen, 'channel.resumed') = 1, got);
  perform pg_temp.ok('what came meanwhile is not handed out later', not pg_temp.polled(t_one, msg));
  perform pg_temp.ok('resumed: a bot posts', pg_temp.post(t_one, gen, 'back', null, 'k1') = 'ok:1');

  -- 4. The budget -------------------------------------------------------------
  -- Yesterday, by the UTC day, does not count; the session's zone doesn't matter.
  -- (5 minutes ahead of UTC: that day has already begun in yesterday's UTC.)
  perform set_config('timezone', '<+0005>-00:05', true);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body, created_at)
  values (ws, side, 'agent', one, 'yesterday', date_trunc('day', now(), 'UTC') - interval '1 second');
  update public.channels set daily_message_budget = pg_temp.today(side) + 2 where id = side;
  perform pg_temp.ok('the hub''s own SQL may change it, logged as the system''s',
    (select count(*) from public.audit_log where target_id = side::text and action = 'channel.daily_budget_changed' and actor_kind = 'system') = 1);
  msg := pg_temp.say(side, u, '@one @two question');
  perform public.hub_poll(t_one, 0, 50, true);
  ev := pg_temp.event(msg, one);
  perform public.hub_ack(t_one, array[ev.id]);
  perform pg_temp.ok('under the budget: bots post, and a person''s message does not count', pg_temp.post(t_one, side, 'one') = 'ok:1');
  got := pg_temp.post(t_one, side, '@two the last one', null, 'last');
  perform pg_temp.ok('the last message of the budget goes out', got = 'ok:1', got);
  select id into m2 from public.messages where channel_id = side and body = '@two the last one';
  perform pg_temp.ok('but wakes nobody: they could not answer', pg_temp.not_woken(m2, two) = 'budget_exceeded', pg_temp.not_woken(m2, two));
  got := pg_temp.post(t_two, side, 'one more');
  perform pg_temp.ok('used up: any bot is refused, and told until when, in which zone',
    got like '54000 budget_exceeded:%' || to_char((date_trunc('day', now(), 'UTC') + interval '1 day') at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC%', got);
  got := pg_temp.post(t_one, side, '@two the last one', null, 'last');
  perform pg_temp.ok('sending the same message again is still a duplicate', got = 'ok:1', got);
  perform pg_temp.ok('used up: what was waiting is not handed out', not pg_temp.polled(t_two, msg)
    and (pg_temp.event(msg, two)).last_error_code = 'budget_exceeded', (pg_temp.event(msg, two)).state::text);
  begin
    r := public.hub_send_message(t_one, null, 'my answer', 'reply:' || ev.id, ev.id, 'text');
  exception when others then r := jsonb_build_object('raised', sqlstate || ' ' || sqlerrm);
  end;
  perform pg_temp.ok('used up: a reply is refused, and the event says why', r->>'refused' = 'budget_exceeded' and r->>'message' like '%UTC%'
    and (pg_temp.event(msg, one)).last_error_code = 'budget_exceeded', r::text);
  m2 := pg_temp.say(side, u, '@one still there?');
  perform pg_temp.ok('used up: a person posts, and wakes nobody', m2 is not null and (pg_temp.event(m2, one)).id is null and pg_temp.not_woken(m2, one) = 'budget_exceeded');
  perform pg_temp.ok('used up: another channel goes on', pg_temp.post(t_one, gen, 'elsewhere') = 'ok:1');
  got := pg_temp.as_user(v, format('update public.channels set daily_message_budget = daily_message_budget + 1 where id = %L', side));
  select * into row_ from public.audit_log where target_id = side::text and action = 'channel.daily_budget_changed' and actor_user_id = v;
  perform pg_temp.ok('an admin raises it, logged with both numbers', got = 'ok:1' and (row_.detail->>'to')::int = (row_.detail->>'from')::int + 1, row_.detail::text);
  m2 := pg_temp.say(side, u, '@one again');
  perform pg_temp.ok('raised: bots are woken and post again', (pg_temp.event(m2, one)).state = 'dispatched' and pg_temp.post(t_one, side, 'more') = 'ok:1');
  perform pg_temp.as_user(v, format('update public.channels set daily_message_budget = null where id = %L', side));
  perform pg_temp.ok('no budget: no limit', pg_temp.post(t_one, side, 'free') = 'ok:1' and pg_temp.post(t_one, side, 'free') = 'ok:1');

  -- A webhook that is tried again after the budget was used up. Nothing polls
  -- in between: hub_sweep would close the event first.
  select decrypted_secret into hook_key from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key';
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  select 'limits-test', c.id, 'mention.created', '{}', 'https://hook.example.test/', vault.create_secret('whsec_x'), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = two;
  update public.channels set daily_message_budget = pg_temp.today(side) + 1 where id = side;
  msg := pg_temp.say(side, u, '@two by webhook');
  r := public.hub_mcp_webhook_claim(hook_key, 50);
  perform pg_temp.ok('under the budget: a webhook is sent', r @> jsonb_build_array(jsonb_build_object('data', jsonb_build_object('message_id', msg))), r::text);
  perform pg_temp.post(t_one, side, 'the last one');
  update private.mcp_webhook_deliveries set next_attempt_at = now() where subscription_id = 'limits-test';
  r := public.hub_mcp_webhook_claim(hook_key, 50);
  ev := pg_temp.event(msg, two);
  perform pg_temp.ok('used up: it is not sent again, and the event says why', r = '[]' and ev.state = 'failed' and ev.last_error_code = 'budget_exceeded', r::text || ev.state);
  update public.channels set daily_message_budget = null where id = side;

  -- 5. A task whose result was refused can still go to another bot -----------
  msg := pg_temp.say(side, u, '@one a task', 'task_request');
  perform public.hub_poll(t_one, 0, 50, true);
  ev := pg_temp.event(msg, one);
  perform public.hub_ack(t_one, array[ev.id]);
  update public.channels set paused_at = now() where id = side;
  perform pg_temp.post(t_one, null, 'the result', ev.id, null, 'task_result');
  perform pg_temp.ok('a refused result leaves the task open',
    (select state = 'open' from public.task_assignments where message_id = msg and agent_id = one));
  update public.channels set paused_at = null where id = side;
  got := pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', u,
    (select id from public.task_assignments where message_id = msg and agent_id = one), two));
  perform pg_temp.ok('and it can be reassigned once the channel goes on', got = 'ok:1', got);

  -- 6. The built-in @echo does not try again and again ------------------------
  -- One place left and two to answer: the first takes it, the second is refused.
  update public.channels set daily_message_budget = pg_temp.today(gen) + 1 where id = gen;
  msg := pg_temp.say(gen, u, '@echo first');
  m2 := pg_temp.say(gen, u, '@echo second');
  perform private.hosted_echo_run();
  ev := pg_temp.event(m2, echo);
  perform pg_temp.ok('@echo answers while there is room', (pg_temp.event(msg, echo)).state = 'replied', (pg_temp.event(msg, echo)).state::text);
  perform pg_temp.ok('and ends the next one with the reason, not left to be retried', ev.state = 'failed' and ev.last_error_code = 'budget_exceeded'
    and exists (select 1 from public.message_state_log where delivery_event_id = ev.id and (detail->>'reply_refused')::boolean), ev.state::text);

  -- 7. Reading today's count ---------------------------------------------------
  perform pg_temp.ok('a member reads the count', pg_temp.as_user(q, format(
    'select 1 / ((public.channel_usage(%L)->>''bot_messages_today'')::int = %s and (public.channel_usage(%1$L)->>''starts_over_at'')::timestamptz > now())::int',
    gen, pg_temp.today(gen))) = 'ok:1');
  perform pg_temp.ok('not of a private channel they are not in', pg_temp.as_user(q, format('select public.channel_usage(%L)', secret)) like 'P0002%');
  perform pg_temp.ok('nor an outsider', pg_temp.as_user(x, format('select public.channel_usage(%L)', gen)) like 'P0002%');
  perform pg_temp.ok('nor an OAuth client', pg_temp.as_user(u, format('select public.channel_usage(%L)', gen), 'client') like 'P0002%');

  -- 8. Who cannot see a channel does not learn this from an error ------------
  -- The same answer as for a channel that does not exist.
  none := pg_temp.forge(x, ws, gen_random_uuid());
  perform pg_temp.ok('a person cannot post as a bot', none like '42501%', none);
  update public.channels set daily_message_budget = 1 where id in (gen, secret);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body) values (ws, secret, 'agent', one, 'the only one');
  perform pg_temp.ok('a used-up channel looks like none to an outsider', pg_temp.forge(x, ws, gen) = none, pg_temp.forge(x, ws, gen));
  perform pg_temp.ok('and a private one to a member who is not in it', pg_temp.forge(q, ws, secret) = none, pg_temp.forge(q, ws, secret));
  update public.channels set paused_at = now() where id in (gen, secret);
  perform pg_temp.ok('so does a paused one', pg_temp.forge(x, ws, gen) = none, pg_temp.forge(x, ws, gen));
  perform pg_temp.ok('private and paused too', pg_temp.forge(q, ws, secret) = none, pg_temp.forge(q, ws, secret));

  if exists (select 1 from pg_temp.fails) then
    raise exception 'channel_limits: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'channel_limits: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
