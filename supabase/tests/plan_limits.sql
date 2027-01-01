-- Checks for the plans_and_limits migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
-- What has to survive a transaction (a pause, over HTTP) is in http_plan_limits.py.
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

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws, with bots of their own there; owner of ws2
  ws uuid; ws2 uuid; gen uuid; gen2 uuid; echo uuid;
  a pg_temp.bots; b pg_temp.bots; c pg_temp.bots; d pg_temp.bots; e pg_temp.bots; va pg_temp.bots; u2 pg_temp.bots; x pg_temp.bots; w pg_temp.bots; w2 pg_temp.bots;
  msg uuid; m2 uuid; got text; n int; r jsonb;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select i, 'plan-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws2, u, 'admin');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';
  a := pg_temp.bot(u, gen, 'a'); b := pg_temp.bot(u, gen, 'b'); c := pg_temp.bot(u, gen, 'c');
  d := pg_temp.bot(u, gen, 'd'); e := pg_temp.bot(u, gen, 'e');
  va := pg_temp.bot(v, gen, 'va');     -- v's bot in u's workspace
  u2 := pg_temp.bot(u, gen2, 'u2');    -- u's bot in v's workspace
  update public.agents set audience = 'members' where id in (va.id, u2.id);   -- the other of the two wakes them
  select id into echo from public.agents where workspace_id = ws and handle = 'echo';

  -- 0. Defaults --------------------------------------------------------------
  checks := checks + 1;
  if exists (select 1 from private.plan_settings where enforce or human_messages_per_minute <> 30 or bot_messages_per_hour <> 60
               or realtime_units <> 1 or polling_units <> 0.5 or default_plan <> 'free')
     or (select string_agg(id || ' ' || polling_min_seconds, ', ' order by id) from private.plans) <> 'free 300, pro 60'
     or (select array_agg(concat_ws(' ', id, currency, price_month, coalesce(price_year::text, '-'), coalesce(intro_price_month::text, '-'), coalesce(intro_until::text, '-'), connection_units, bot_messages_per_month) order by id) from private.plans)
        is distinct from array['free USD 0.00 - - - 3.00 3000', 'pro USD 5.00 - 3.00 - 10.00 30000'] then
    failures := failures || 'the draft numbers, and switched off'::text; end if;

  -- 1. Off: over every limit and nothing happens -------------------------------
  update private.plans set bot_messages_per_month = 2, connection_units = 0 where id = 'free';
  update private.plan_settings set bot_messages_per_hour = 2, human_messages_per_minute = 2;
  checks := checks + 1;
  got := pg_temp.post(a.tok, gen, 5);
  if got <> 'ok' then failures := failures || format('off: bot messages are not limited (%s)', got); end if;
  msg := pg_temp.say(gen, u, '@a 1');
  got := pg_temp.outcome(format('select pg_temp.say(%L, %L, ''@a'') from generate_series(1, 5)', gen, u));
  checks := checks + 1;
  if got <> 'ok' then failures := failures || format('off: people are not limited (%s)', got); end if;
  checks := checks + 1;
  got := concat_ws('/', pg_temp.twice(a.tok, a.conn, '5 s'), pg_temp.twice(b.tok, b.conn, '5 s'), pg_temp.twice(c.tok, c.conn, '5 s'), pg_temp.twice(d.tok, d.conn, '5 s'));
  if got <> 'ok/ok/ok/ok' then failures := failures || format('off: connections are not limited (%s)', got); end if;
  msg := pg_temp.say(gen, u, '@a task', 'task_request');
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.task_state(msg, a.id) <> 'open' or pg_temp.ev(msg, a.id) is null then failures := failures || 'off: tasks are as before'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.bot_message_usage where user_id in (u, v)) or exists (select 1 from private.connection_seats where user_id in (u, v))
     or exists (select 1 from public.agents where workspace_id in (ws, ws2) and plan_pause is not null)
     or public.hub_plan_status(u) <> '{"enforced": false}' then
    failures := failures || 'off: nothing is counted or marked'::text; end if;

  -- Switching on: what was sent before does not count, for the hour either.
  update private.plans set bot_messages_per_month = 1000, connection_units = 100 where id = 'free';
  update private.plan_settings set bot_messages_per_hour = 60, human_messages_per_minute = 1000;
  delete from public.messages where workspace_id in (ws, ws2);
  perform pg_temp.post(a.tok, gen, 61);
  set local session_replication_role = replica;
  update public.messages set created_at = created_at - interval '1 minute' where sender_agent_id = a.id;
  set local session_replication_role = origin;
  update private.plan_settings set enforce = true;
  got := pg_temp.post(a.tok, gen);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.pause(a.id) is not null or pg_temp.used(u) <> 1 then
    failures := failures || format('61 messages before the limits are on and 1 after stop no bot (%s, %s)', got, pg_temp.pause(a.id)); end if;

  -- Start clean, with the limits on for a while: now() stands still in here.
  delete from public.messages where workspace_id in (ws, ws2);
  delete from private.bot_message_usage where user_id in (u, v);
  update public.agents set plan_pause = null where workspace_id in (ws, ws2);
  perform pg_temp.outcome('update private.plan_settings set enforced_at = now() - interval ''2 hours''');
  update private.plan_settings set bot_messages_per_hour = 1000;

  -- 2. Whose messages -----------------------------------------------------------
  perform pg_temp.post(a.tok, gen, 2);
  perform pg_temp.post(u2.tok, gen2, 1);
  perform pg_temp.post(va.tok, gen, 4);
  checks := checks + 1;
  if pg_temp.used(u) <> 3 or pg_temp.used(v) <> 4 then
    failures := failures || format('a message counts for the bot''s owner, in any workspace (u %s, v %s)', pg_temp.used(u), pg_temp.used(v)); end if;
  perform pg_temp.say(gen, u, 'hello') from generate_series(1, 5);
  checks := checks + 1;
  if pg_temp.used(u) <> 3 then failures := failures || 'people''s messages do not count'::text; end if;
  perform public.hub_send_message(a.tok, gen, 'once', 'same-key', null, 'text');
  perform public.hub_send_message(a.tok, gen, 'once', 'same-key', null, 'text');
  checks := checks + 1;
  if pg_temp.used(u) <> 4 then failures := failures || 'a resend counts once'::text; end if;
  update public.agents set created_by = null where id = a.id;
  perform pg_temp.post(a.tok, gen);
  update public.agents set created_by = u where id = a.id;
  checks := checks + 1;
  if pg_temp.used(u) <> 5 then failures := failures || 'without a creator it counts for the workspace''s owner'::text; end if;

  -- 3. The month's messages ------------------------------------------------------
  msg := pg_temp.say(gen, u, '@b in hand', 'task_request');
  perform public.hub_poll(b.tok, 0, 20, true);
  perform public.hub_ack(b.tok, array[pg_temp.ev(msg, b.id)]);
  m2 := pg_temp.say(gen, u, '@c still waiting', 'task_request');
  update private.plans set bot_messages_per_month = 6 where id = 'free';
  checks := checks + 1;
  got := pg_temp.post(a.tok, gen);
  if got <> 'ok' then failures := failures || format('the last message of the month is posted (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.pause(a.id) is distinct from 'quota' or pg_temp.pause(c.id) is distinct from 'quota' or pg_temp.pause(va.id) is not null then
    failures := failures || 'then every bot of that owner stops, and nobody else''s'::text; end if;
  checks := checks + 1;
  if (select count(*) from public.messages where channel_id = gen and sender_kind = 'system' and meta->>'event' = 'bot_quota_reached') <> 1 then
    failures := failures || 'the owner is told once'::text; end if;
  checks := checks + 1;
  got := pg_temp.post(a.tok, gen);
  if got not like '54000 plan_limit%' or pg_temp.used(u) <> 6 then failures := failures || format('one more is refused, and not counted (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.post(va.tok, gen) <> 'ok' then failures := failures || 'another owner''s bot in the same workspace goes on'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select pg_temp.say(%L, %L, ''people go on'')', gen, u)) <> 'ok' then failures := failures || 'people go on'::text; end if;
  checks := checks + 1;
  if pg_temp.task_state(m2, c.id) <> 'plan_paused' or pg_temp.why(m2, c.id) not like '%plan_paused%' then
    failures := failures || 'its waiting task is plan_paused'::text; end if;
  -- What it was handed: one answer, then no more.
  checks := checks + 1;
  got := pg_temp.outcome(format('select public.hub_send_message(%L, null, ''result'', ''r1'', %s, ''text'')', b.tok, pg_temp.ev(msg, b.id)));
  if got <> 'ok' or pg_temp.task_state(msg, b.id) <> 'done' or pg_temp.used(u) <> 7 then
    failures := failures || format('work in hand can still be answered, and counts (%s, %s)', got, pg_temp.task_state(msg, b.id)); end if;
  checks := checks + 1;
  got := pg_temp.outcome(format('select public.hub_send_message(%L, null, ''again'', ''r2'', %s, ''text'')', b.tok, pg_temp.ev(msg, b.id)));
  if got not like '54000 plan_limit%' then failures := failures || format('but only once (%s)', got); end if;
  msg := pg_temp.say(gen, u, '@a @va wake', 'task_request');
  checks := checks + 1;
  if pg_temp.ev(msg, a.id) is not null or pg_temp.ev(msg, va.id) is null or pg_temp.why(msg, a.id) <> 'plan_paused' or pg_temp.task_state(msg, a.id) <> 'plan_paused' then
    failures := failures || 'a stopped bot is not woken, and the chain says why'::text; end if;
  -- A new month, or a bigger plan.
  update private.bot_message_usage set month = (month - interval '1 month')::date where user_id = u;
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.pause(a.id) is not null or pg_temp.post(a.tok, gen) <> 'ok' then failures := failures || 'a new month starts at nothing'::text; end if;
  update private.bot_message_usage set messages = 6 where user_id = u and month = date_trunc('month', now() at time zone 'UTC')::date;
  insert into private.account_plans (user_id, plan_id, expires_at) values (u, 'pro', now() + interval '1 day');
  checks := checks + 1;
  if pg_temp.post(a.tok, gen) <> 'ok' then failures := failures || 'a bigger plan has room'::text; end if;
  update private.account_plans set expires_at = now() where user_id = u;
  update private.bot_message_usage set messages = 6 where user_id = u;
  checks := checks + 1;
  if pg_temp.post(a.tok, gen) not like '54000 plan_limit%' then failures := failures || 'a plan that ended is over'::text; end if;
  delete from private.account_plans where user_id = u;   -- its bots would go on for a week, see account_terms.sql

  -- The month is UTC's, wherever the database or its owner is.
  set local timezone = 'Asia/Taipei';
  got := pg_temp.outcome($q$ select 1 / (array[private.usage_month('2027-01-31 16:30+00'), private.usage_month('2027-01-31 23:59:59+00'), private.usage_month('2027-02-01 00:00+00')]
    = array['2027-01-01', '2027-01-01', '2027-02-01']::date[])::int $q$);
  set local timezone = 'UTC';
  checks := checks + 1;
  if got <> 'ok' then failures := failures || format('a month begins at midnight UTC (%s)', got); end if;

  -- 4. Control is never limited --------------------------------------------------
  -- u is over the month, and over the minute too.
  update private.plan_settings set human_messages_per_minute = 1;
  msg := pg_temp.say(gen2, v, '@u2 x');
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.outcome(format('select pg_temp.say(%L, %L, ''x'')', gen, u)) not like '54000 human_rate%' or private.plan_block(d.id) <> 'quota' then
    failures := failures || 'set up: over both limits'::text; end if;
  checks := checks + 1;
  got := concat_ws('/',
    pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, true)', u, d.id)),
    pg_temp.outcome(format('select public.hub_disconnect(%L)', d.tok)),
    pg_temp.outcome(format('select public.hub_revoke_connector(%L, %L, ''stop'')', u, d.conn)),
    pg_temp.outcome(format('select public.hub_delete_agent(%L, %L)', u, d.id)),
    pg_temp.outcome(format('update public.channels set paused_at = now() where id = %L', gen)));
  if got <> 'ok/ok/ok/ok/ok' then failures := failures || format('human-only, disconnect, revoke, delete and pausing a channel (%s)', got); end if;
  update public.channels set paused_at = null where id = gen;
  -- A bot can still say that it failed, or that it read something.
  update private.plans set bot_messages_per_month = 1000 where id = 'free';
  update private.plan_settings set human_messages_per_minute = 1000;
  perform public.hub_task_sweep();
  msg := pg_temp.say(gen, u, '@b @c report');
  perform public.hub_poll(b.tok, 0, 20, true); perform public.hub_poll(c.tok, 0, 20, true);
  update private.plans set bot_messages_per_month = 1 where id = 'free';
  perform public.hub_task_sweep();
  checks := checks + 1;
  got := concat_ws('/', pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''failed'', null, null)', b.tok, pg_temp.ev(msg, b.id))),
    pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, null)', c.tok, pg_temp.ev(msg, c.id))));
  if got <> 'ok/ok' or (select string_agg(state::text, ',' order by state) from public.delivery_events where message_id = msg) <> 'replied,failed' then
    failures := failures || format('status reports (%s)', got); end if;
  update private.plans set bot_messages_per_month = 1000 where id = 'free';
  perform public.hub_task_sweep();

  -- 5. One bot's rate ------------------------------------------------------------
  delete from public.messages where workspace_id = ws;
  update private.plan_settings set bot_messages_per_hour = 3;
  msg := pg_temp.say(gen, u, '@a @b both', 'task_request');
  got := pg_temp.post(a.tok, gen, 3);
  checks := checks + 1;
  if got <> 'ok' or pg_temp.pause(a.id) is not null then failures := failures || format('up to the limit nothing happens (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.post(a.tok, gen) <> 'ok' or pg_temp.pause(a.id) is distinct from 'rate' then failures := failures || 'the message over it stops the bot'::text; end if;
  checks := checks + 1;
  if pg_temp.pause(b.id) is not null or pg_temp.pause(va.id) is not null or pg_temp.post(b.tok, gen) <> 'ok'
     or (select paused_at from public.channels where id = gen) is not null or pg_temp.task_state(msg, b.id) <> 'open' then
    failures := failures || 'only that bot: not the owner''s others, not the channel'::text; end if;
  checks := checks + 1;
  if (select count(*) from public.messages where channel_id = gen and sender_kind = 'system' and meta->>'event' = 'bot_rate_paused'
        and meta->>'agent_id' = a.id::text and meta->>'owner_id' = u::text) <> 1 then
    failures := failures || 'its owner is told'::text; end if;
  checks := checks + 1;
  if pg_temp.post(a.tok, gen) not like '54000 plan_limit%' then failures := failures || 'it can''t post any more'::text; end if;
  checks := checks + 1;
  if pg_temp.task_state(msg, a.id) <> 'plan_paused' then failures := failures || 'its task is plan_paused'::text; end if;
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = msg;
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.task_state(msg, a.id) <> 'plan_paused' or pg_temp.task_state(msg, b.id) <> 'timeout' or pg_temp.why(msg, a.id) like '%task_overdue%' then
    failures := failures || 'past its deadline it is still plan_paused, the other bot''s is timeout'::text; end if;

  -- 6. Reassigning ----------------------------------------------------------------
  m2 := pg_temp.say(gen, u, '@c give away', 'task_request');
  checks := checks + 1;
  got := pg_temp.outcome(format('select public.hub_reassign_task(%L, (select id from public.task_assignments where message_id = %L), %L, null)', u, m2, a.id));
  if got not like '55000 plan_paused%' or pg_temp.task_state(m2, c.id) <> 'open' then failures := failures || format('a stopped bot can''t be given a task (%s)', got); end if;
  checks := checks + 1;
  got := pg_temp.outcome(format('select public.hub_reassign_task(%L, (select id from public.task_assignments where message_id = %L and agent_id = %L), %L, null)', u, msg, a.id, c.id));
  if got <> 'ok' or pg_temp.task_state(msg, a.id) <> 'reassigned' or pg_temp.task_state(msg, c.id) <> 'open' then
    failures := failures || format('a stopped bot''s task can be given to another (%s)', got); end if;

  -- 7. Resuming -------------------------------------------------------------------
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_resume_agent(%L, %L)', gen_random_uuid(), a.id)) not like '42501%' then
    failures := failures || 'only a workspace owner or admin resumes it'::text; end if;
  set local session_replication_role = replica;
  update public.messages set created_at = created_at - interval '1 minute' where sender_agent_id = a.id;
  set local session_replication_role = origin;
  perform public.hub_resume_agent(u, a.id);
  checks := checks + 1;
  if pg_temp.pause(a.id) is not null or pg_temp.post(a.tok, gen, 2) <> 'ok' or pg_temp.pause(a.id) is not null then
    failures := failures || 'resumed, its hour starts over'::text; end if;
  update private.plan_settings set bot_messages_per_hour = 1000;

  -- 8. Connection units -------------------------------------------------------------
  x := pg_temp.bot(u, gen, 'x');       -- has something in hand, then no unit
  m2 := pg_temp.say(gen, u, '@x in hand');
  perform public.hub_poll(x.tok, 0, 20, true);
  delete from private.connection_seats;
  -- Round numbers for the sums below; those of the plans are in poll_interval.sql.
  update private.plan_settings set polling_units = 0.25;
  update private.plans set connection_units = 3, polling_min_seconds = 60 where id = 'free';
  d := pg_temp.bot(u, gen, 'd');
  set local session_replication_role = replica;
  update public.connectors set last_poll_at = null, last_heartbeat_at = null, observed_poll_interval_seconds = null where workspace_id = ws;
  set local session_replication_role = origin;
  got := pg_temp.twice(a.tok, a.conn, '25 s');
  checks := checks + 1;
  if got <> 'ok' or pg_temp.units(u) <> 1 then failures := failures || format('polling every 25 s is 1 unit (%s, %s)', got, pg_temp.units(u)); end if;
  got := pg_temp.twice(b.tok, b.conn, '60 s');
  checks := checks + 1;
  if got <> 'ok' or pg_temp.units(u) <> 1.25 then failures := failures || format('every 60 s is 0.25 (%s, %s)', got, pg_temp.units(u)); end if;
  got := pg_temp.twice(b.tok, b.conn, '53 s');
  checks := checks + 1;
  if got <> 'ok' or pg_temp.units(u) <> 2 then failures := failures || format('every 53 s is 1 (%s, %s)', got, pg_temp.units(u)); end if;
  got := pg_temp.twice(c.tok, c.conn, '25 s');
  checks := checks + 1;
  if got <> 'ok' or pg_temp.units(u) <> 3 then failures := failures || format('three always-on bots fit (%s, %s)', got, pg_temp.units(u)); end if;
  perform pg_temp.back(c.conn, '4 minutes 59 seconds');
  r := to_jsonb(pg_temp.units(u));
  perform pg_temp.back(c.conn, '2 seconds');
  checks := checks + 1;
  if r <> '3' or pg_temp.units(u) <> 2 then failures := failures || format('an always-on bot leaves its unit after 5 minutes of silence (%s, %s)', r, pg_temp.units(u)); end if;
  perform pg_temp.back(c.conn, '-5 minutes -1 second');
  checks := checks + 1;
  if (select count(*) from public.hub_poll(a.tok, 0, 20, true)) <> 1 or public.hub_register(a.tok, 'x', null, null, null) is null or pg_temp.units(u) <> 3 then
    failures := failures || 'those three go on'::text; end if;
  got := pg_temp.outcome(format('select public.hub_register(%L, ''x'', null, null, null)', d.tok));
  checks := checks + 1;
  if got not like '55000 plan_limit: the Free plan has 3 connection units and 3 are in use%'
     or (select status from public.connectors where id = d.conn) <> 'paired' then
    failures := failures || format('a fourth can''t come online, and is told why (%s)', got); end if;
  checks := checks + 1;
  got := concat_ws('/', left(pg_temp.poll(d.tok), 16), left(pg_temp.outcome(format('select public.hub_heartbeat(%L, null, null)', d.tok)), 16));
  if got <> '55000 plan_limit/55000 plan_limit' then failures := failures || format('nor by polling or a heartbeat (%s)', got); end if;
  checks := checks + 1;
  got := private.plan_block(x.id) || ':' || concat_ws('/',
    pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''failed'', null, null)', x.tok, pg_temp.ev(m2, x.id))),
    pg_temp.outcome(format('select public.hub_disconnect(%L)', x.tok)),
    pg_temp.outcome(format('select public.hub_revoke_connector(%L, %L, ''stop'')', u, x.conn)),
    pg_temp.outcome(format('select public.hub_delete_agent(%L, %L)', u, x.id)));
  if got is distinct from 'connections:ok/ok/ok/ok' then failures := failures || format('a bot without a unit can still be stopped (%s)', got); end if;
  msg := pg_temp.say(gen, u, '@a @d hi', 'task_request');
  checks := checks + 1;
  if private.plan_block(d.id) is distinct from 'connections' or pg_temp.task_state(msg, d.id) <> 'plan_paused' or pg_temp.task_state(msg, a.id) <> 'open' then
    failures := failures || 'its task is plan_paused, a connected bot''s is not'::text; end if;
  checks := checks + 1;
  if pg_temp.poll(va.tok) <> 'ok' then failures := failures || 'another owner''s bot is not affected'::text; end if;
  -- Busy with something long: only heartbeats, then a poll.
  for i in 1..4 loop
    perform public.hub_heartbeat(c.tok, 'busy', null);
    perform pg_temp.back(c.conn, '4 minutes');
  end loop;
  checks := checks + 1;
  if pg_temp.poll(c.tok) <> 'ok' or pg_temp.units(u) <> 3 then failures := failures || 'a long job does not make it a polling bot'::text; end if;
  -- Room again.
  perform public.hub_disconnect(b.tok);
  checks := checks + 1;
  got := pg_temp.twice(d.tok, d.conn, '25 s');
  if got <> 'ok' or private.plan_block(d.id) is not null then failures := failures || format('a bot that disconnects makes room (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.poll(b.tok) not like '55000 plan_limit%' then failures := failures || 'and has to wait its turn when it comes back'::text; end if;
  perform public.hub_revoke_connector(u, d.conn, null);
  perform public.hub_disconnect(c.tok);
  -- 1 always on + 8 polling = 3.
  for i in 1..8 loop
    e := pg_temp.bot(u, gen, 'p' || i);
    got := pg_temp.twice(e.tok, e.conn, '2 minutes');
    exit when got <> 'ok';
  end loop;
  checks := checks + 1;
  if got <> 'ok' or pg_temp.units(u) <> 3 then failures := failures || format('one always-on and eight polling bots fit (%s, %s)', got, pg_temp.units(u)); end if;
  perform pg_temp.back(e.conn, '25 s');
  checks := checks + 1;
  if pg_temp.poll(e.tok) not like '55000 plan_limit%this bot needs 1%' or pg_temp.units(u) <> 3 then
    failures := failures || 'a polling bot can''t turn into an always-on one without room'::text; end if;
  perform pg_temp.hook(a.conn, 'plan-test');
  perform public.hub_disconnect(a.tok);
  perform pg_temp.back(a.conn, '1 day');
  update private.plan_settings set enforce = enforce;
  checks := checks + 1;
  if pg_temp.poll(a.tok) <> 'ok' or pg_temp.units(u) <> 3 then failures := failures || 'an MCP bot with a webhook subscription is 1'::text; end if;
  -- Reachable for as long as the subscription is, however quiet the bot.
  perform pg_temp.back(a.conn, '6 hours');
  r := to_jsonb(pg_temp.units(u));
  perform public.hub_disconnect(a.tok);
  checks := checks + 1;
  if r <> '3' or pg_temp.units(u) <> 3 then failures := failures || format('and stays 1 while the subscription lasts (%s, disconnected %s)', r, pg_temp.units(u)); end if;
  update private.mcp_subscriptions set expires_at = now() where id = 'plan-test';
  checks := checks + 1;
  if pg_temp.units(u) <> 2 then failures := failures || format('but no longer (%s)', pg_temp.units(u)); end if;
  update private.mcp_subscriptions set expires_at = now() + interval '1 hour' where id = 'plan-test';
  perform pg_temp.poll(a.tok);
  -- Half a unit left: enough for a polling bot, not for one with a webhook.
  update private.plans set connection_units = 3.5 where id = 'free';
  w := pg_temp.bot(u, gen, 'w'); w2 := pg_temp.bot(u, gen, 'w2');
  checks := checks + 1;
  if private.plan_block(w.id) is not null then failures := failures || 'a bot that may be a polling one fits in half a unit'::text; end if;
  perform pg_temp.hook(w.conn, 'plan-test-w');
  msg := pg_temp.say(gen, u, '@w hi', 'task_request');
  perform public.hub_task_sweep();
  got := pg_temp.poll(w.tok);
  checks := checks + 1;
  if private.plan_block(w.id) is distinct from 'connections' or pg_temp.task_state(msg, w.id) <> 'plan_paused' or pg_temp.ev(msg, w.id) is not null
     or pg_temp.pause(w.id) is distinct from 'connections' or got not like '55000 plan_limit%this bot needs 1%' then
    failures := failures || format('one with a webhook does not: it gets no task it could not fetch, and the page says why (%s, %s, %s)', private.plan_block(w.id), pg_temp.task_state(msg, w.id), got); end if;
  perform pg_temp.back(e.conn, '1 minute');   -- its last poll was 25 s ago: too soon for a polling bot
  checks := checks + 1;
  if pg_temp.poll(e.tok) <> 'ok' or private.plan_block(e.id) is not null or private.plan_block(a.id) is not null then failures := failures || 'and the bots that are there are not pushed out'::text; end if;
  -- Two wait and there is room for one: that one gets in.
  perform pg_temp.hook(w2.conn, 'plan-test-w2');
  update private.plans set connection_units = 4 where id = 'free';
  if private.plan_block(w.id) is not null then x := w; w := w2; w2 := x; end if;
  got := concat_ws('/', coalesce(private.plan_block(w.id), 'fits'), coalesce(private.plan_block(w2.id), 'fits'), left(pg_temp.poll(w2.tok), 5), left(pg_temp.poll(w.tok), 5));
  checks := checks + 1;
  if got <> 'fits/connections/55000/ok' or pg_temp.units(u) <> 5 then failures := failures || format('of two that wait one gets the unit (%s, %s)', got, pg_temp.units(u)); end if;
  perform public.hub_revoke_connector(u, w.conn, null); perform public.hub_revoke_connector(u, w2.conn, null);
  update private.plans set connection_units = 3 where id = 'free';
  -- A polling bot whose platform subscribes needs the rest of a unit.
  perform pg_temp.hook(e.conn, 'plan-test-e');
  checks := checks + 1;
  if private.plan_block(e.id) is distinct from 'connections' or pg_temp.poll(e.tok) not like '55000%' or private.plan_block(a.id) is not null then
    failures := failures || 'a polling bot can''t get a webhook without room'::text; end if;
  delete from private.mcp_subscriptions where id = 'plan-test-e';
  -- A smaller plan: the ones that came first stay.
  update private.plans set connection_units = 1 where id = 'free';
  update private.connection_seats set admitted_at = now() - interval '1 hour' where connector_id = a.conn;
  checks := checks + 1;
  if pg_temp.poll(a.tok) <> 'ok' or pg_temp.poll(e.tok) not like '55000%' or private.plan_block(a.id) is not null or private.plan_block(e.id) is distinct from 'connections' then
    failures := failures || 'a smaller plan stops the newest first'::text; end if;
  -- The way past the api function (public.connector_sync) polls through the same trigger.
  delete from private.connection_seats where connector_id = e.conn;
  got := pg_temp.outcome(format('select public.connector_sync(%L)', e.tok));
  checks := checks + 1;
  if got not like 'PT409 plan_limit%' or exists (select 1 from private.connection_seats where connector_id = e.conn) then
    failures := failures || format('connector_sync refuses a bot without a unit (%s)', got); end if;
  update private.plans set connection_units = 100 where id = 'free';
  got := pg_temp.outcome(format('select public.connector_sync(%L)', e.tok));
  checks := checks + 1;
  if got <> 'ok' or not exists (select 1 from private.connection_seats where connector_id = e.conn and user_id = u) then
    failures := failures || format('a poll through connector_sync takes a seat (%s)', got); end if;
  delete from private.connection_seats where connector_id = e.conn;
  update private.plans set connection_units = 1 where id = 'free';
  checks := checks + 1;
  if private.plan_block(echo) is not null or exists (select 1 from private.connection_seats s join public.connectors k on k.id = s.connector_id where k.agent_id = echo) then
    failures := failures || 'the hosted echo takes no units'::text; end if;

  -- The prices a person sees. The introductory one ends by itself.
  checks := checks + 1;
  r := pg_temp.pro(u);
  if r->>'price_month' <> '5.00' or r->>'intro_price_month' <> '3.00' or r->'intro_until' <> 'null' or r->'price_year' <> 'null' then
    failures := failures || format('Pro is 3 for now, 5 later, with no yearly price (%s)', r); end if;
  update private.plans set intro_until = now() + interval '1 second' where id = 'pro';
  checks := checks + 1;
  r := pg_temp.pro(u);
  if r->>'intro_price_month' is distinct from '3.00' or (r->>'intro_until')::timestamptz is distinct from now() + interval '1 second' then
    failures := failures || format('until its end it is the introductory price (%s)', r); end if;
  update private.plans set intro_until = now() where id = 'pro';
  checks := checks + 1;
  r := pg_temp.pro(u);
  if r->'intro_price_month' <> 'null' or r->'intro_until' <> 'null' or r->>'price_month' <> '5.00' then
    failures := failures || format('from its end it is the regular price (%s)', r); end if;
  update private.plans set price_year = 50 where id = 'pro';
  checks := checks + 1;
  if pg_temp.pro(u)->>'price_year' is distinct from '50.00' then failures := failures || 'a yearly price can be set'::text; end if;
  -- The hub functions run as service_role, not as the owner of the database.
  set local role service_role;
  got := pg_temp.outcome(format('select public.hub_plan_status(%L)', u));
  reset role;
  checks := checks + 1;
  if got <> 'ok' then failures := failures || format('service_role can read the plans (%s)', got); end if;

  -- 9. Off again ----------------------------------------------------------------------
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.pause(e.id) is distinct from 'connections' then failures := failures || 'the page can see who has no unit'::text; end if;
  update private.plan_settings set enforce = false;
  checks := checks + 1;
  if exists (select 1 from public.agents where plan_pause is not null) or pg_temp.poll(e.tok) <> 'ok' or pg_temp.post(e.tok, gen) <> 'ok' then
    failures := failures || 'switched off, every bot goes again'::text; end if;

  -- 10. What a signed-in person can reach ------------------------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
  checks := checks + 1;
  got := concat_ws('/', left(pg_temp.outcome('select * from private.plan_settings'), 5), left(pg_temp.outcome('update private.plans set price_month = 0'), 5),
    left(pg_temp.outcome(format('update public.agents set plan_pause = null where id = %L', a.id)), 5), left(pg_temp.outcome(format('select public.hub_resume_agent(%L, %L)', u, a.id)), 5),
    left(pg_temp.outcome(format('insert into public.agents (workspace_id, handle, display_name, created_by, plan_resumed_at) values (%L, ''sly'', ''Sly'', %L, now() + interval ''1 year'')', ws, u)), 5),
    left(pg_temp.outcome(format('insert into public.agents (workspace_id, handle, display_name, created_by) values (%L, ''sly'', ''Sly'', %L)', ws, v)), 5));
  reset role;
  if got <> '42501/42501/42501/42501/42501/42501' then failures := failures || format('settings, pauses and whom a bot counts for are out of reach (%s)', got); end if;

  if cardinality(failures) > 0 then
    raise exception 'plan_limits: % of % checks FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'plan_limits: all % checks passed', checks;
end;
$test$;
rollback;
