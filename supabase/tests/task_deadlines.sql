-- Checks for the task_deadlines migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

-- 'ok', or SQLSTATE and message of running a statement.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.task(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_due timestamptz default null) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_due_at)
  values (p_ws, p_ch, 'human', p_user, 'task_request', p_body, p_due) returning id;
$$;
create function pg_temp.a(p_msg uuid, p_agent uuid) returns public.task_assignments language sql as $$
  select * from public.task_assignments where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.ev(p_msg uuid, p_agent uuid) returns bigint language sql as $$
  select id from public.delivery_events where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.reassign(p_user uuid, p_msg uuid, p_from uuid, p_to uuid) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', p_user, (pg_temp.a(p_msg, p_from)).id, p_to));
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws, owner of ws2
  p uuid := gen_random_uuid();   -- member of ws
  q uuid := gen_random_uuid();   -- another member of ws
  x uuid := gen_random_uuid();   -- owner of ws3 only
  ws uuid; ws2 uuid; gen uuid; side uuid;
  one uuid; two uuid; three uuid; boss uuid; away uuid; off uuid;
  t_one text; t_two text; t_three text;
  msg uuid; m2 uuid; r jsonb; got text; n int; late uuid; good uuid;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select i, 'task-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post');

  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen], '[]')->>'connect_code')->>'token';
  t_three := public.hub_pair_token(public.hub_connect_create(u, ws, 'three', null, array[gen], '[]')->>'connect_code')->>'token';
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'boss', null, array[gen], '[]')->>'connect_code');
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'away', null, array[side], '[]')->>'connect_code');
  perform public.hub_connect_create(u, ws, 'off', null, array[gen], '[]');
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into three from public.agents where workspace_id = ws and handle = 'three';
  select id into boss from public.agents where workspace_id = ws and handle = 'boss';
  select id into away from public.agents where workspace_id = ws and handle = 'away';
  select id into off from public.agents where workspace_id = ws and handle = 'off';
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id)
  values (ws, gen, 'agent', off) on conflict do nothing;
  perform public.hub_set_human_only(u, boss, true);
  update public.agents set audience = 'members' where workspace_id = ws;   -- members give them tasks

  -- 1. Deadlines ------------------------------------------------------------
  msg := pg_temp.task(ws, gen, u, '@one default');
  checks := checks + 1;
  if (pg_temp.a(msg, one)).due_at is distinct from now() + interval '24 hours'
     or (select task_due_at from public.messages where id = msg) is distinct from now() + interval '24 hours' then
    failures := failures || 'no deadline given: 24 hours'::text; end if;
  update public.channels set task_deadline_seconds = 3600 where id = gen;
  msg := pg_temp.task(ws, gen, u, '@one channel default');
  checks := checks + 1;
  if (pg_temp.a(msg, one)).due_at is distinct from now() + interval '1 hour' then
    failures := failures || 'the channel default must be used'::text; end if;
  msg := pg_temp.task(ws, gen, u, '@one @two mine', now() + interval '5 minutes');
  checks := checks + 1;
  if (select count(*) from public.task_assignments where message_id = msg and due_at = now() + interval '5 minutes') <> 2 then
    failures := failures || 'a given deadline must reach every bot of the task'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select pg_temp.task(%L, %L, %L, ''@one x'', now() - interval ''1 minute'')', ws, gen, u)) not like '22023%' then
    failures := failures || 'a deadline in the past must be refused'::text; end if;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (ws, gen, 'human', u, '@one just talk') returning id into msg;
  checks := checks + 1;
  if (pg_temp.a(msg, one)).id is not null then failures := failures || 'plain text is not a task'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, task_due_at)
       values (%L, %L, ''human'', %L, ''x'', now() + interval ''1 day'')', ws, gen, u)) not like '23514%' then
    failures := failures || 'plain text cannot have a deadline'::text; end if;
  -- A channel that wakes every bot: each one it wakes has the task.
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  msg := pg_temp.task(ws, gen, u, 'whoever is free');
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;
  checks := checks + 1;
  if (pg_temp.a(msg, one)).id is null or (pg_temp.a(msg, two)).id is null or (pg_temp.a(msg, boss)).id is not null then
    failures := failures || 'every bot woken without a mention has the task, a human-only one does not'::text; end if;
  r := public.hub_send_task(t_one, gen, '@two from a bot', 'k1', null, '[]', now() + interval '2 hours');
  msg := (r->>'message_id')::uuid;
  checks := checks + 1;
  if (pg_temp.a(msg, two)).due_at is distinct from now() + interval '2 hours'
     or (r->>'task_due_at')::timestamptz is distinct from now() + interval '2 hours' then
    failures := failures || 'a bot can set a deadline'::text; end if;
  r := public.hub_send_task(t_one, gen, '@two from a bot', 'k1', null, '[]', now() + interval '9 hours');
  checks := checks + 1;
  if not (r->>'duplicate')::boolean or (pg_temp.a(msg, two)).due_at is distinct from now() + interval '2 hours' then
    failures := failures || 'a resend must not move the deadline'::text; end if;

  -- 2. Time-outs --------------------------------------------------------------
  -- now() stands still in here, so move due_at instead of waiting.
  msg := pg_temp.task(ws, gen, u, '@one @two @three due');
  perform public.hub_send_message(t_two, null, 'result in time', null, pg_temp.ev(msg, two), 'text');
  perform public.hub_send_message(t_three, null, 'still working', null, pg_temp.ev(msg, three), 'status');
  m2 := pg_temp.task(ws, gen, u, '@one not due yet');
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = msg;
  update public.task_assignments set due_at = now() + interval '1 second' where message_id = m2;
  perform public.hub_task_sweep();
  checks := checks + 1;
  if (pg_temp.a(msg, one)).state <> 'timeout' then failures := failures || 'an overdue task must time out'::text; end if;
  checks := checks + 1;
  if (pg_temp.a(msg, two)).state <> 'done' or (pg_temp.a(msg, two)).result_message_id is null then
    failures := failures || 'a task answered in time must stay done'::text; end if;
  checks := checks + 1;
  if (pg_temp.a(msg, three)).state <> 'timeout' then failures := failures || 'a status reply is not a result'::text; end if;
  checks := checks + 1;
  if (pg_temp.a(m2, one)).state <> 'open' then failures := failures || 'a task before its deadline must stay open'::text; end if;
  perform public.hub_task_sweep();
  select count(*) into n from public.message_state_log
  where message_id = msg and state = 'timeout' and reason_code::text = 'task_overdue';
  checks := checks + 1;
  if n <> 2 then failures := failures || ('one log row per overdue bot, got ' || n); end if;
  perform public.hub_send_message(t_one, null, 'late but nobody took it over', null, pg_temp.ev(msg, one), 'task_result');
  checks := checks + 1;
  if (pg_temp.a(msg, one)).state <> 'done' then failures := failures || 'a late result counts while the task is still this bot''s'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from cron.job where jobname = 'botdle-task-sweep' and schedule = '* * * * *' and active) then
    failures := failures || 'the sweep must be scheduled'::text; end if;

  -- 3. Who may reassign ---------------------------------------------------------
  msg := pg_temp.task(ws, gen, p, '@one from a member');
  got := pg_temp.reassign(q, msg, one, two);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('another member: ' || got); end if;
  got := pg_temp.reassign(x, msg, one, two);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('another workspace''s owner: ' || got); end if;
  update public.channel_members set permission = 'read' where channel_id = gen and user_id = p;
  got := pg_temp.reassign(p, msg, one, two);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('the sender, now read-only: ' || got); end if;
  delete from public.channel_members where channel_id = gen and user_id = p;
  got := pg_temp.reassign(p, msg, one, two);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('the sender, taken out of the channel: ' || got); end if;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');
  checks := checks + 1;
  if (pg_temp.a(msg, one)).state <> 'open' or pg_temp.ev(msg, two) is not null then
    failures := failures || 'a refused call changed something'::text; end if;
  got := pg_temp.reassign(p, msg, one, two);
  checks := checks + 1;
  if got <> 'ok' then failures := failures || ('the sender: ' || got); end if;
  got := pg_temp.reassign(v, msg, two, three);
  checks := checks + 1;
  if got <> 'ok' then failures := failures || ('an admin: ' || got); end if;
  msg := pg_temp.task(ws, gen, p, '@one again');
  got := pg_temp.reassign(u, msg, one, two);
  checks := checks + 1;
  if got <> 'ok' then failures := failures || ('the owner: ' || got); end if;
  msg := pg_temp.task(ws, gen, p, '@one and leave');
  delete from public.workspace_members where workspace_id = ws and user_id = p;
  got := pg_temp.reassign(p, msg, one, two);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('the sender, no longer a member: ' || got); end if;
  msg := (public.hub_send_message(t_one, gen, '@two bot task', null, null, 'task_request')->>'message_id')::uuid;
  got := pg_temp.reassign(q, msg, two, three);
  checks := checks + 1;
  if got not like '42501%' then failures := failures || ('a member, a bot''s task: ' || got); end if;
  got := pg_temp.reassign(u, msg, two, one);
  checks := checks + 1;
  if got not like '55000%' then failures := failures || ('to the bot that sent it: ' || got); end if;
  got := pg_temp.reassign(u, msg, two, three);
  checks := checks + 1;
  if got <> 'ok' then failures := failures || ('the owner, a bot''s task: ' || got); end if;

  -- 4. What reassigning does, and results in either order -------------------------
  msg := pg_temp.task(ws, gen, u, '@one write it');
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = msg;
  perform public.hub_task_sweep();
  got := pg_temp.reassign(u, msg, one, two);
  checks := checks + 1;
  if got <> 'ok' or (pg_temp.a(msg, one)).state <> 'reassigned'
     or (pg_temp.a(msg, one)).reassigned_to is distinct from (pg_temp.a(msg, two)).id
     or (pg_temp.a(msg, two)).state <> 'open' or (pg_temp.a(msg, two)).due_at is distinct from now() + interval '1 hour' then
    failures := failures || ('an overdue task can be reassigned, with a new deadline: ' || got); end if;
  checks := checks + 1;
  if (select state::text || last_error_code from public.delivery_events where id = pg_temp.ev(msg, one)) is distinct from 'failedreassigned' then
    failures := failures || 'the former bot''s event must be closed'::text; end if;
  select e->'message'->>'body' into got from jsonb_array_elements(public.hub_poll(t_two, 0, 50, true)->'events') e
  where e->'message'->>'id' = msg::text;
  checks := checks + 1;
  if got is null or got not like '%＠one%' || chr(10) || '@one write it' then
    failures := failures || ('the new bot must get the task and be told it is its own: ' || coalesce(got, 'nothing')); end if;
  checks := checks + 1;
  if public.hub_poll(t_one, 0, 50, true)::text like '%' || msg::text || '%' then
    failures := failures || 'the former bot must not get it any more'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from public.audit_log where action = 'task.reassigned' and target_id = msg::text and actor_user_id = u) then
    failures := failures || 'reassigning must be audited'::text; end if;
  -- former bot first
  late := (public.hub_send_message(t_one, null, 'late result', null, pg_temp.ev(msg, one), 'task_result')->>'message_id')::uuid;
  checks := checks + 1;
  if (pg_temp.a(msg, one)).state <> 'reassigned' or (pg_temp.a(msg, one)).result_message_id is distinct from late then
    failures := failures || 'a late result must be marked as not used'::text; end if;
  checks := checks + 1;
  if (pg_temp.a(msg, two)).state <> 'open' or (pg_temp.a(msg, two)).result_message_id is not null then
    failures := failures || 'a late result must not finish the new bot''s task'::text; end if;
  good := (public.hub_send_message(t_two, null, 'the result', null, pg_temp.ev(msg, two), 'text')->>'message_id')::uuid;
  checks := checks + 1;
  if (pg_temp.a(msg, two)).state <> 'done' or (pg_temp.a(msg, two)).result_message_id is distinct from good then
    failures := failures || 'the new bot''s result must count'::text; end if;
  -- new bot first
  msg := pg_temp.task(ws, gen, u, '@one write another');
  perform pg_temp.reassign(u, msg, one, two);
  good := (public.hub_send_message(t_two, null, 'the result', null, pg_temp.ev(msg, two), 'text')->>'message_id')::uuid;
  perform public.hub_send_message(t_one, null, 'late result', null, pg_temp.ev(msg, one), 'text');
  checks := checks + 1;
  if (pg_temp.a(msg, two)).state <> 'done' or (pg_temp.a(msg, two)).result_message_id is distinct from good
     or (pg_temp.a(msg, one)).state <> 'reassigned' then
    failures := failures || 'a late result must not replace the new one'::text; end if;
  got := pg_temp.reassign(u, msg, two, three);
  checks := checks + 1;
  if got not like '55000%' then failures := failures || ('a finished task: ' || got); end if;
  got := pg_temp.reassign(u, msg, one, three);
  checks := checks + 1;
  if got not like '55000%' then failures := failures || ('a task already reassigned: ' || got); end if;
  msg := pg_temp.task(ws, gen, u, '@one back and forth');
  perform pg_temp.reassign(u, msg, one, two);
  got := pg_temp.reassign(u, msg, two, one);
  checks := checks + 1;
  if got not like '55000%already has or had%' then failures := failures || ('back to a former bot: ' || got); end if;

  -- 5. The rules for waking a bot apply -------------------------------------------
  msg := pg_temp.task(ws, gen, u, '@one rules');
  got := pg_temp.reassign(u, msg, one, boss);
  checks := checks + 1;
  if got not like '55000 human_only%' then failures := failures || ('a human-only bot: ' || got); end if;
  got := pg_temp.reassign(u, msg, one, away);
  checks := checks + 1;
  if got not like '55000 not_in_channel%' then failures := failures || ('a bot in another channel: ' || got); end if;
  got := pg_temp.reassign(u, msg, one, off);
  checks := checks + 1;
  if got not like '55000 agent_not_running%' then failures := failures || ('a bot with no connector: ' || got); end if;
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  got := pg_temp.reassign(u, msg, one, two);
  checks := checks + 1;
  if got not like '55000 not_in_channel%' then failures := failures || ('a read-only bot: ' || got); end if;
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = two;
  update public.channels set paused_at = now() where id = gen;
  got := pg_temp.reassign(u, msg, one, two);
  checks := checks + 1;
  if got not like '55000 channel_paused%' then failures := failures || ('a paused channel: ' || got); end if;
  update public.channels set paused_at = null, daily_message_budget = 1 where id = gen;
  got := pg_temp.reassign(u, msg, one, two);
  checks := checks + 1;
  if got not like '55000 budget_exceeded%' then failures := failures || ('over the budget: ' || got); end if;
  update public.channels set daily_message_budget = null, hop_limit = 3 where id = gen;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, type, body, hop)
  values (ws, gen, 'agent', three, 'task_request', '@one deep', 3) returning id into m2;
  got := pg_temp.reassign(u, m2, one, two);
  checks := checks + 1;
  if got not like '55000 hop_limit%' then failures := failures || ('at the hop limit: ' || got); end if;
  checks := checks + 1;
  if (pg_temp.a(msg, one)).state <> 'open' or (pg_temp.a(m2, one)).state <> 'open'
     or (select count(*) from public.task_assignments where message_id in (msg, m2)) <> 2
     or (select count(*) from public.delivery_events where message_id in (msg, m2)) <> 1 then
    failures := failures || 'a refused reassignment must change nothing'::text; end if;

  -- 6. Who sees assignments -----------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', q, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.task_assignments where message_id = msg;
  checks := checks + 1;
  if n <> 1 then failures := failures || 'a member of the workspace must see them'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome('update public.task_assignments set state = ''done''') not like '42501%'
     or pg_temp.outcome('select public.hub_task_sweep()') not like '42501%'
     or pg_temp.outcome(format('select public.hub_reassign_task(%L, 1, %L, null)', u, two)) not like '42501%' then
    failures := failures || 'signed-in users must not change them directly'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', x, 'role', 'authenticated')::text, true);
  select count(*) into n from public.task_assignments where message_id = msg;
  checks := checks + 1;
  if n <> 0 then failures := failures || 'an outsider must not see them'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', q, 'role', 'authenticated', 'client_id', 'c')::text, true);
  select count(*) into n from public.task_assignments where message_id = msg;
  checks := checks + 1;
  if n <> 0 then failures := failures || 'an OAuth client must not see them'::text; end if;
  reset role;

  if cardinality(failures) > 0 then
    raise exception 'task_deadlines: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'task_deadlines: all % checks passed', checks;
end $test$;
rollback;
