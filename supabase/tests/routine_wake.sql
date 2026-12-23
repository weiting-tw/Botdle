-- Checks for the test_bot_routine_wake migration. Run as the database owner;
-- everything is rolled back, so pg_net never sends the calls made here. Runs
-- every check, then raises if any failed.
begin;

create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (p_ws, p_ch, 'human', p_user, p_body) returning id;
$$;
create function pg_temp.calls() returns bigint language sql as $$
  select count(*) from private.routine_wake_calls where handle = 'wake-check';
$$;
-- now() stands still in a transaction, so time passes by moving rows back.
create function pg_temp.pass(p_conn uuid, p interval) returns void language sql as $$
  update private.routine_wake_calls set called_at = called_at - p where handle = 'wake-check';
  update public.delivery_events set created_at = created_at - p where connector_id = p_conn;
  update public.connectors set last_poll_at = last_poll_at - p where id = p_conn;
$$;

do $test$
declare
  u uuid := gen_random_uuid();
  url constant text := 'https://api.anthropic.com/v1/claude_code/routines/trig_test/fire';
  ws uuid; gen uuid; conn uuid; msg uuid; r jsonb; q record; n bigint; ev bigint; code text;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values (u, 'routine-wake@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  perform private.test_bot_pair('wake-check',
    public.hub_connect_create(u, ws, 'wake-check', null, array[gen], '[]')->>'connect_code');
  select connector_id into conn from private.test_bots where handle = 'wake-check';
  update public.connectors set last_poll_at = null where id = conn;

  -- 1. Off until it is set up ---------------------------------------------------
  perform pg_temp.say(ws, gen, u, '@wake-check no row');
  insert into private.routine_wakes (handle, fire_url, secret_name) values ('wake-check', url, 'wake_check_token');
  msg := pg_temp.say(ws, gen, u, '@wake-check no secret');
  checks := checks + 1;
  if pg_temp.calls() <> 0 then failures := failures || 'nothing may be called without a secret'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from public.delivery_events where message_id = msg) then
    failures := failures || 'the mention must be delivered without a secret'::text; end if;
  perform private.test_bot_poll('wake-check');
  perform pg_temp.pass(conn, '10 minutes');

  -- 2. One mention, one call --------------------------------------------------
  perform vault.create_secret(E' tok\n-abc ', 'wake_check_token');
  perform pg_temp.say(ws, gen, u, 'no mention');
  checks := checks + 1;
  if pg_temp.calls() <> 0 then failures := failures || 'a message without a mention must not call'::text; end if;
  msg := pg_temp.say(ws, gen, u, '@wake-check secret-body');
  checks := checks + 1;
  if pg_temp.calls() <> 1 then failures := failures || format('one mention, one call, got %s', pg_temp.calls()); end if;
  select h.* into q from net.http_request_queue h
  join private.routine_wake_calls c on c.request_id = h.id where c.handle = 'wake-check';
  checks := checks + 1;
  if q.url is distinct from url or q.headers->>'Authorization' is distinct from 'Bearer tok-abc'
     or q.headers->>'anthropic-version' is null then
    failures := failures || 'the request must carry the token (without spaces) and the version'::text; end if;
  checks := checks + 1;
  if convert_from(q.body, 'UTF8') like '%secret-body%' then
    failures := failures || 'the request must not carry the message'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.routine_wake_calls c where to_jsonb(c)::text like '%tok-abc%') then
    failures := failures || 'the token must not be in the call log'::text; end if;

  -- 3. A burst before the run polls is one call; after it polls, a new one ------
  perform pg_temp.pass(conn, '5 seconds');
  perform pg_temp.say(ws, gen, u, '@wake-check two');
  perform pg_temp.say(ws, gen, u, '@wake-check three');
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> 1 then failures := failures || format('a burst must be one call, got %s', pg_temp.calls()); end if;
  r := private.test_bot_poll('wake-check');
  checks := checks + 1;
  if jsonb_array_length(r) <> 3 then failures := failures || format('the run must get all three, got %s', r); end if;
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> 1 then failures := failures || 'nothing waiting, nothing to call'::text; end if;
  perform pg_temp.pass(conn, '1 second');
  perform pg_temp.say(ws, gen, u, '@wake-check after the poll');
  checks := checks + 1;
  if pg_temp.calls() <> 2 then failures := failures || 'a mention after the poll needs a new run'::text; end if;

  -- 4. A run that never polls: one more call, then the schedule -----------------
  perform pg_temp.pass(conn, '1 minute');
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> 2 then failures := failures || 'must wait two minutes for a run'::text; end if;
  perform pg_temp.pass(conn, '2 minutes');
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> 3 then failures := failures || 'must call once more after two minutes'::text; end if;
  perform pg_temp.pass(conn, '5 minutes');
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> 3 then failures := failures || 'at most two calls for one mention'::text; end if;
  -- The scheduled run still finds it.
  r := private.test_bot_poll('wake-check');
  checks := checks + 1;
  if jsonb_array_length(r) <> 1 then failures := failures || 'the scheduled run must still get it'::text; end if;

  -- 5. Results --------------------------------------------------------------------
  perform pg_temp.pass(conn, '10 minutes');
  perform pg_temp.say(ws, gen, u, '@wake-check refused');
  insert into net._http_response (id, status_code, content, timed_out, created)
  select request_id, 401, 'not kept', false, now() from private.routine_wake_calls
  where handle = 'wake-check' order by called_at desc, id desc limit 1;
  perform private.routine_wake_tick();
  checks := checks + 1;
  if not exists (select 1 from private.routine_wake_calls where handle = 'wake-check' and status_code = 401)
     or exists (select 1 from private.routine_wake_calls c where to_jsonb(c)::text like '%not kept%') then
    failures := failures || 'the status must be recorded, the answer not'::text; end if;
  checks := checks + 1;
  if (select error from private.routine_wake_calls where handle = 'wake-check' order by called_at, id limit 1) is distinct from 'no_answer' then
    failures := failures || 'a call that nothing answered must say so'::text; end if;
  r := private.test_bot_poll('wake-check');
  ev := (r->0->>'event_id')::bigint;
  perform private.test_bot_send('wake-check', 'done', ev, gen);
  checks := checks + 1;
  if not exists (select 1 from private.routine_wake_times t
                 where t.event_id = ev and t.polled_at is not null and t.replied_at is not null) then
    failures := failures || 'the times must be readable'::text; end if;

  -- 6. Limits -----------------------------------------------------------------------
  update private.routine_wakes set max_per_hour = pg_temp.calls() where handle = 'wake-check';
  n := pg_temp.calls();
  perform pg_temp.pass(conn, '3 minutes');
  perform pg_temp.say(ws, gen, u, '@wake-check over the hour');
  checks := checks + 1;
  if pg_temp.calls() <> n then failures := failures || 'the hourly limit must hold'::text; end if;
  perform pg_temp.pass(conn, '1 hour');
  update private.routine_wakes set max_per_hour = 20, max_per_day = n where handle = 'wake-check';
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> n then failures := failures || 'the daily limit must hold'::text; end if;
  update private.routine_wakes set max_per_day = 100, enabled = false where handle = 'wake-check';
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> n then failures := failures || 'switched off must not call'::text; end if;
  update private.routine_wakes set enabled = true where handle = 'wake-check';
  perform private.routine_wake_tick();
  checks := checks + 1;
  if pg_temp.calls() <> n + 1 then failures := failures || 'what waited must be called for once allowed'::text; end if;

  -- 7. A failing call never blocks the message ---------------------------------------
  perform private.test_bot_poll('wake-check');
  perform pg_temp.pass(conn, '3 minutes');
  alter table private.routine_wake_calls add constraint wake_check_fail check (id < 0) not valid;
  msg := pg_temp.say(ws, gen, u, '@wake-check broken');
  alter table private.routine_wake_calls drop constraint wake_check_fail;
  checks := checks + 1;
  if not exists (select 1 from public.delivery_events where message_id = msg) then
    failures := failures || 'the message must be saved when the call fails'::text; end if;

  -- 8. The token goes to Anthropic only, and nobody else gets in ----------------------
  checks := checks + 1;
  begin
    update private.routine_wakes set fire_url = 'https://example.test/trig_x/fire' where handle = 'wake-check';
    failures := failures || 'another address must be refused'::text;
  exception when check_violation then null;
  end;
  foreach code in array array['select * from private.routine_wakes', 'select * from private.routine_wake_calls',
                              'select * from private.routine_wake_times', 'select private.routine_wake(''wake-check'')',
                              'select private.routine_wake_tick()'] loop
    checks := checks + 1;
    begin
      set local role authenticated;
      execute code;
      reset role;
      failures := failures || format('signed-in users must not run: %s', code);
    exception when insufficient_privilege then
      reset role;
    end;
  end loop;

  if cardinality(failures) > 0 then
    raise exception 'routine_wake: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'routine_wake: all % checks passed', checks;
end $test$;
rollback;
