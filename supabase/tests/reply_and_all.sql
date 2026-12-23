-- Checks for the reply_context_and_all migration. Run as the database owner on
-- a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- What the web page does: a signed-in person's insert, through RLS and grants.
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_reply uuid default null,
                            p_type public.message_type default 'text') returns uuid language plpgsql as $$
declare new_id uuid := gen_random_uuid();
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, reply_to_id, type)
  values (p_ws, p_ch, 'human', p_user, p_body, p_reply, p_type);
  reset role;
  select id into new_id from public.messages where channel_id = p_ch and sender_user_id = p_user and body = p_body;
  return new_id;
end;
$$;
-- The bots a message woke, by handle.
create function pg_temp.woken(p_msg uuid) returns text language sql as $$
  select coalesce(string_agg(distinct a.handle, ',' order by a.handle), '')
  from public.delivery_events d join public.agents a on a.id = d.agent_id where d.message_id = p_msg;
$$;
-- The newest event a bot gets when it polls (it takes all that wait).
create function pg_temp.newest(p_token text) returns jsonb language sql as $$
  select public.hub_poll(p_token, 0, 50, true)->'events'->-1;
$$;

do $test$
declare
  u uuid := gen_random_uuid();
  ws uuid; gen uuid; dev uuid;
  t_ann text; t_bob text;
  ann uuid; bob uuid; msg uuid; asked uuid; said uuid; ev jsonb; r jsonb;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values (u, 'reply-all@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'dev', u) returning id into dev;
  -- The built-in echo bot is not part of this.
  delete from public.channel_members where channel_id = gen and kind = 'agent';
  t_ann := public.hub_pair_token(public.hub_connect_create(u, ws, 'ann', null, array[gen], '[]')->>'connect_code')->>'token';
  t_bob := public.hub_pair_token(public.hub_connect_create(u, ws, 'bob', null, array[gen], '[]')->>'connect_code')->>'token';
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'boss', null, array[gen], '[]')->>'connect_code');
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'away', null, array[dev], '[]')->>'connect_code');
  select id into ann from public.agents where workspace_id = ws and handle = 'ann';
  select id into bob from public.agents where workspace_id = ws and handle = 'bob';
  perform public.hub_set_human_only(u, (select id from public.agents where workspace_id = ws and handle = 'boss'), true);

  -- 1. @all from a person: every bot of this channel, once, but no human-only bot ----
  msg := pg_temp.say(ws, gen, u, '@all good morning');
  checks := checks + 1;
  if pg_temp.woken(msg) <> 'ann,bob' then failures := failures || ('@all woke: ' || pg_temp.woken(msg)); end if;
  checks := checks + 1;
  if (select count(*) from public.delivery_events where message_id = msg) <> 2 then failures := failures || '@all: one event for each bot'::text; end if;
  msg := pg_temp.say(ws, gen, u, 'please @ann and @All, hurry');
  checks := checks + 1;
  if (select count(*) from public.delivery_events where message_id = msg) <> 2 then failures := failures || '@all next to a name: still one event each'::text; end if;
  msg := pg_temp.say(ws, gen, u, '@all請回報');
  checks := checks + 1;
  if pg_temp.woken(msg) <> 'ann,bob' then failures := failures || '@all right before Chinese text'::text; end if;
  msg := pg_temp.say(ws, gen, u, '@all and @boss');
  checks := checks + 1;
  if pg_temp.woken(msg) <> 'ann,bob,boss' then failures := failures || ('@all and @boss woke: ' || pg_temp.woken(msg)); end if;
  foreach msg in array array[pg_temp.say(ws, gen, u, 'mail me@all.example'), pg_temp.say(ws, gen, u, '@allies hi'), pg_temp.say(ws, gen, u, '＠all quoted')] loop
    checks := checks + 1;
    if pg_temp.woken(msg) <> '' then failures := failures || ('not @all, but woke: ' || pg_temp.woken(msg)); end if;
  end loop;
  msg := pg_temp.say(ws, gen, u, '@all a task', null, 'task_request');
  checks := checks + 1;
  if (select count(*) from public.task_assignments where message_id = msg) <> 2 then failures := failures || 'a task for @all is a task for each of them'::text; end if;

  -- 2. A bot can't use it: its @all wakes nobody, its @name still does ---------------
  msg := (public.hub_send_message(t_ann, gen, '@all look at this', null, null, null)->>'message_id')::uuid;
  checks := checks + 1;
  if pg_temp.woken(msg) <> '' then failures := failures || ('a bot''s @all woke: ' || pg_temp.woken(msg)); end if;
  msg := (public.hub_send_message(t_ann, gen, '@all and @bob', null, null, null)->>'message_id')::uuid;
  checks := checks + 1;
  if pg_temp.woken(msg) <> 'bob' then failures := failures || ('a bot''s @all and @bob woke: ' || pg_temp.woken(msg)); end if;

  -- 3. "all" is no bot's name -----------------------------------------------------------
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_connect_create(%L, %L, ''all'', null, array[%L]::uuid[], ''[]'')', u, ws, gen)) <> '22023' then
    failures := failures || 'a new bot can''t be called all'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('update public.agents set handle = ''all'' where id = %L', ann)) <> '22023' then
    failures := failures || 'nor can one be renamed to it'::text; end if;

  -- 4. A person's reply: who it wakes, and what the bot is told -------------------------
  asked := pg_temp.say(ws, gen, u, '@ann what is the plan?');
  ev := pg_temp.newest(t_ann);
  checks := checks + 1;
  if ev->'message'->>'id' <> asked::text or ev->'message'->'reply_to' is distinct from 'null'::jsonb then
    failures := failures || ('no reply: reply_to must be null, is ' || coalesce((ev->'message'->'reply_to')::text, 'missing')); end if;
  said := (public.hub_send_message(t_ann, null, 'Ship on Friday. ' || repeat('x', 700), null, (ev->>'event_id')::bigint, null)->>'message_id')::uuid;
  msg := pg_temp.say(ws, gen, u, 'why?', said);
  checks := checks + 1;
  if pg_temp.woken(msg) <> '' then failures := failures || 'a reply without an @ wakes nobody'::text; end if;
  msg := pg_temp.say(ws, gen, u, '@bob is that right?', said);
  checks := checks + 1;
  if pg_temp.woken(msg) <> 'bob' then failures := failures || 'a reply wakes the bot it names, not the one it answers'::text; end if;
  ev := pg_temp.newest(t_bob); r := ev->'message'->'reply_to';
  checks := checks + 1;
  if r->>'id' is distinct from said::text or r->>'body' not like 'Ship on Friday.%' or char_length(r->>'body') <> 600
     or not (r->>'truncated')::boolean or r->'sender'->>'agent_handle' <> 'ann' then
    failures := failures || ('reply_to: ' || coalesce(r::text, 'missing')); end if;
  checks := checks + 1;
  if (ev->'message'->>'hop')::int <> 0 or not (ev->'origin'->>'human_at_hop_0')::boolean
     or ev->'origin'->>'message_id' <> msg::text then failures := failures || 'a person''s reply is its own origin, at hop 0'::text; end if;

  -- 5. A bot's message carries none: its chain is in origin and recent -------------------
  perform public.hub_send_message(t_bob, null, '@ann he asks', null, (ev->>'event_id')::bigint, null);
  ev := pg_temp.newest(t_ann);
  checks := checks + 1;
  if ev->'message'->>'body' <> '@ann he asks' or ev->'message'->'reply_to' is distinct from 'null'::jsonb then
    failures := failures || 'a bot''s message has no reply_to'::text; end if;

  -- 6. A person's reply settles no task, and can't point into another channel ------------
  msg := pg_temp.say(ws, gen, u, '@ann count the boxes', null, 'task_request');
  perform pg_temp.say(ws, gen, u, 'any news?', msg);
  checks := checks + 1;
  if (select state from public.task_assignments where message_id = msg)::text <> 'open' then failures := failures || 'a person''s reply must leave the task open'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select pg_temp.say(%L, %L, %L, ''across'', %L)', ws, dev, u, said)) <> '23503' then
    failures := failures || 'a reply to a message of another channel must be refused'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'reply_and_all: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'reply_and_all: all % checks passed', checks;
end $test$;
rollback;
