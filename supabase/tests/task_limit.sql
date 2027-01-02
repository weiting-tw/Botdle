-- How many unfinished tasks an account may have by its plan (20261227075000_task_limit). Run as
-- the database owner on a scratch database that has every migration applied; everything is rolled
-- back. Runs every check, then raises if any failed. Two at the same moment: task_limit_race.py.
begin;

create temp table results (n int generated always as identity, name text, ok boolean, got text) on commit drop;
create function pg_temp.ok(p_name text, p_ok boolean, p_got text default null) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, coalesce(p_ok, false), p_got);
$$;
-- The value a statement gives, or 'ERROR <sqlstate> <message>', as that role.
create function pg_temp.run(p_role text, p_claims jsonb, p_sql text) returns text language plpgsql as $$
declare
  r text;
begin
  begin
    perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
    perform set_config('role', p_role, true);
    execute p_sql into r;
  exception when others then
    r := 'ERROR ' || sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.j(p text) returns jsonb language sql as $$
  select case when p like 'ERROR%' then jsonb_build_object('error', p) else p::jsonb end $$;
create function pg_temp.hub(p_sql text, variadic a text[] default '{}') returns text language sql as $$
  select pg_temp.run('service_role', '{"role":"service_role"}', format(p_sql, variadic a)) $$;
create function pg_temp.web(p_user uuid, p_sql text, variadic a text[] default '{}') returns text language sql as $$
  select pg_temp.run('authenticated', jsonb_build_object('sub', p_user, 'role', 'authenticated'), format(p_sql, variadic a)) $$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type text default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
  select workspace_id, id, 'human', p_user, p_type::public.message_type, p_body from public.channels where id = p_ch returning id $$;
create function pg_temp.add(p_user uuid, p_msg uuid, p_agent uuid default null) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_add(%L, %L, null, null, %L)', p_user::text, p_msg::text, p_agent::text) $$;
create function pg_temp.new(p_ch uuid, p_user uuid) returns uuid language sql as $$
  select (pg_temp.j(pg_temp.add(p_user, pg_temp.say(p_ch, p_user, 'look into it')))->>'task_id')::uuid $$;
create function pg_temp.end_all(p_owner uuid) returns void language sql as $$
  update public.tasks t set state = 'done', claimed_until = null, reason_code = null, reason = null, reason_enc = null,
         waiting_user_id = null, waiting_agent_id = null
    from public.workspaces w where w.id = t.workspace_id and w.owner_id = p_owner and t.state <> 'done' $$;
create function pg_temp.of(p_msg uuid) returns public.tasks language sql as $$ select * from public.tasks where source_message_id = p_msg $$;
create function pg_temp.a(p_msg uuid, p_agent uuid) returns public.task_assignments language sql as $$
  select * from public.task_assignments where message_id = p_msg and agent_id = p_agent $$;
create function pg_temp.ev(p_msg uuid, p_agent uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg and agent_id = p_agent $$;
create function pg_temp.listed(p_msg uuid) returns boolean language sql as $$ select task_listed from public.messages where id = p_msg $$;
create function pg_temp.quota(p_user uuid, p_ws uuid) returns text language sql as $$
  select pg_temp.web(p_user, 'select public.task_quota(%L)', p_ws::text) $$;
create function pg_temp.used(p_user uuid) returns int language sql as $$
  select (public.hub_plan_status(p_user)->'tasks'->>'used')::int $$;
-- This transaction holds the lock of this owner.
create function pg_temp.locked(p_owner uuid) returns boolean language sql as $$
  select exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.objsubid = 1
    and (l.classid::bigint << 32 | l.objid::bigint) = hashtextextended('botdle.tasks.' || p_owner, 0)) $$;

do $test$
declare
  u uuid := gen_random_uuid();  -- owns ws and ws2
  p uuid := gen_random_uuid();  -- member of ws
  x uuid := gen_random_uuid();  -- owns wsx
  y uuid := gen_random_uuid();  -- gets ws2
  ws uuid; ws2 uuid; wsx uuid; gen uuid; side uuid; far uuid; other uuid;
  one uuid; two uuid; k1 text; k2 text; had uuid[]; full_error text; full_only constant text := 'ERROR 55000 task_limit: the task list is full'; code text;
  m uuid; m2 uuid; t uuid; t2 uuid; r text; j jsonb; n int; ev bigint;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'task-limit-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, p, x, y]) i;
  update private.plans set workspaces_owned = null where id = 'free';  -- several each: this is about the tasks in them
  insert into public.workspaces (name, owner_id) values ('One', u) returning id into ws;
  insert into public.workspaces (name, owner_id) values ('Two', u) returning id into ws2;
  insert into public.workspaces (name, owner_id) values ('Another', x) returning id into wsx;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member');
  insert into public.channels (workspace_id, name, created_by) values (ws, 'general', u) returning id into gen;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channels (workspace_id, name, created_by) values (ws2, 'general', u) returning id into far;
  insert into public.channels (workspace_id, name, created_by) values (wsx, 'general', x) returning id into other;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post')
    on conflict do nothing;
  k1 := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen, side], '[]')->>'connect_code')->>'token';
  k2 := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen, side], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  update public.agents set audience = 'members' where workspace_id = ws;
  update private.plan_settings set human_messages_per_minute = 1000, bot_messages_per_hour = 1000;

  perform pg_temp.ok('the owner''s place is the first thing a message asks for', (select g.tgname = 'messages_a_a_task_limit' from pg_trigger g
    where g.tgrelid = 'public.messages'::regclass and not g.tgisinternal and g.tgtype & 7 = 7 order by g.tgname limit 1)); -- before, insert, each row

  -- 1. Off, as it comes ---------------------------------------------------------
  perform pg_temp.ok('two on the free plan, no limit on Pro', (select jsonb_object_agg(id, tasks_at_once) from private.plans where id in ('free', 'pro'))
    = '{"free": 2, "pro": null}');
  for i in 1..3 loop had := had || pg_temp.new(gen, u); end loop;
  m := pg_temp.say(gen, u, '@one do it', 'task_request');
  had := had || (pg_temp.of(m)).id;
  perform pg_temp.ok('off: as many as you like', cardinality(array_remove(had, null)) = 4);
  perform pg_temp.ok('... nothing is marked, nothing is shown', pg_temp.listed(m) is null and pg_temp.quota(u, ws) is null
    and public.hub_plan_status(u) = '{"enforced": false}');
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, ''@two do it'', null, null, ''task_request'')', k1, gen::text));
  perform pg_temp.ok('... a bot is told nothing about it either', j ? 'message_id' and not j ? 'task_listed', j::text);
  perform pg_temp.ok('... and there is no lock', not pg_temp.locked(u));

  -- 2. Without a limit on the plan --------------------------------------------------
  update private.plan_settings set enforce = true;
  insert into private.account_plans (user_id, plan_id) values (u, 'pro');
  t := pg_temp.new(gen, u);
  m := pg_temp.say(gen, u, '@one more', 'task_request');
  perform pg_temp.ok('Pro: as many as you like, nothing is marked, no lock', t is not null and (pg_temp.of(m)).id is not null and pg_temp.listed(m) is null
    and pg_temp.quota(u, ws) is null and not pg_temp.locked(u));
  j := public.hub_plan_status(u);
  perform pg_temp.ok('... the plan says how many there are, and no limit', j->'tasks' = '{"used": 7, "limit": null}', j->>'tasks');
  perform pg_temp.ok('... and what each plan gives', (select jsonb_object_agg(e->>'id', e->'tasks') from jsonb_array_elements(j->'plans') e where e->>'id' in ('free', 'pro'))
    = '{"free": 2, "pro": null}', j->>'plans');

  -- 3. Back on the free plan with seven --------------------------------------------------
  delete from private.account_plans where user_id = u;
  perform pg_temp.ok('all of them stay', pg_temp.used(u) = 7 and pg_temp.j(pg_temp.quota(u, ws)) = '{"used": 7, "limit": 2, "plan": "Free"}', pg_temp.quota(u, ws));
  perform pg_temp.ok('others than the owner only see whether it is full', pg_temp.j(pg_temp.quota(p, ws)) = '{"full": true}', pg_temp.quota(p, ws));
  perform pg_temp.ok('who is not in the workspace is told nothing', pg_temp.quota(x, ws) is null and pg_temp.quota(p, ws2) is null
    and pg_temp.quota(u, gen_random_uuid()) is null);
  perform pg_temp.ok('... nor is an OAuth client, or who is not signed in',
    pg_temp.run('authenticated', jsonb_build_object('sub', u, 'role', 'authenticated', 'client_id', 'c'), format('select public.task_quota(%L)', ws)) is null
    and pg_temp.run('anon', '{"role":"anon"}', format('select public.task_quota(%L)', ws)) like 'ERROR 42501%');
  perform pg_temp.ok('the pieces are not for the page', pg_temp.web(u, 'select private.tasks_used(%L)', u::text) like 'ERROR 42501%'
    and pg_temp.web(u, 'select private.tasks_full(%L, 2)', u::text) like 'ERROR 42501%'
    and pg_temp.web(u, 'select private.task_limit(%L)', ws::text) like 'ERROR 42501%');

  m := pg_temp.say(gen, u, 'one more');
  full_error := pg_temp.add(u, m);
  perform pg_temp.ok('no more are added: how many, on which plan', full_error = 'ERROR 55000 task_limit: at most 2 unfinished tasks at a time, on the plan Free'
    and (pg_temp.of(m)).id is null, full_error);
  select count(*) into n from public.messages where channel_id = gen;
  r := pg_temp.add(u, m, one);
  perform pg_temp.ok('nor added and given at once: the bot gets nothing', r = full_error and (select count(*) from public.messages where channel_id = gen) = n, r);
  update private.plans set name = 'Small', tasks_at_once = 3 where id = 'free';
  r := pg_temp.add(u, m);
  perform pg_temp.ok('the number and the name are settings', r like '%at most 3 %on the plan Small' and pg_temp.j(pg_temp.quota(u, ws)) @> '{"limit": 3, "plan": "Small"}'
    and pg_temp.j(pg_temp.quota(p, ws)) = '{"full": true}', r);
  update private.plans set name = 'Free', tasks_at_once = 2 where id = 'free';
  perform pg_temp.ok('one that is there already is found, not refused', pg_temp.j(pg_temp.add(u, (select source_message_id from public.tasks where id = had[1])))
    @> jsonb_build_object('task_id', had[1], 'duplicate', true));

  -- 4. What is there goes on, over the limit ------------------------------------------------
  t := had[1];
  r := pg_temp.hub('select public.hub_task_claim(%L, %L)->>''state''', k1, t::text);
  perform pg_temp.ok('taken', r = 'doing', r);
  r := pg_temp.hub('select public.hub_task_report(%L, %L, ''progress'', ''half'')->>''state''', k1, t::text);
  perform pg_temp.ok('reported on', r = 'doing', r);
  r := pg_temp.hub('select public.hub_task_give(%L, %L, %L)->>''agent_handle''', u::text, t::text, two::text);
  m := (select message_id from public.tasks where id = t);
  perform pg_temp.ok('given to another bot, by a message that is not marked', r = 'two' and pg_temp.listed(m) is null and (pg_temp.ev(m, two)).id is not null, r);
  r := pg_temp.hub('select public.hub_task_report(%L, %L, ''review'', ''here'')->>''state''', k2, t::text);
  perform pg_temp.ok('handed in', r = 'review', r);
  r := pg_temp.hub('select public.hub_task_decide(%L, %L, ''return'')->>''state''', u::text, t::text);
  perform pg_temp.ok('sent back', r = 'doing', r);
  r := pg_temp.hub('select public.hub_task_decide(%L, %L, ''done'')->>''state''', u::text, t::text);
  perform pg_temp.ok('ended', r = 'done' and pg_temp.used(u) = 6, r);
  r := pg_temp.hub('select public.hub_task_decide(%L, %L, ''return'')->>''state''', u::text, t::text);
  perform pg_temp.ok('a done one sent back, though it makes one more', r = 'doing' and pg_temp.used(u) = 7, r);

  -- A task_request on the list: handed on, run out, answered late.
  t := had[4];
  m := (select source_message_id from public.tasks where id = t);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %L, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('handed on with the message it came from', (pg_temp.of(m)).agent_id = two and (pg_temp.of(m)).state = 'doing'
    and (pg_temp.a(m, two)).task_id = t and pg_temp.used(u) = 7, r);
  update public.tasks set claimed_until = now() - interval '1 second' where id = t;
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = m and agent_id = two;
  perform public.hub_task_sweep();
  perform pg_temp.ok('run out: anyone''s again', (pg_temp.of(m)).state = 'open' and pg_temp.used(u) = 7, (pg_temp.of(m)).state);
  r := pg_temp.hub('select public.hub_send_message(%L, null, ''late, but here'', null, %L, ''text'')', k2, (pg_temp.ev(m, two)).id::text);
  perform pg_temp.ok('a late answer hands it in', (pg_temp.of(m)).state = 'review' and (pg_temp.of(m)).agent_id = two and pg_temp.used(u) = 7, r);
  t := had[2];
  perform pg_temp.hub('select public.hub_task_claim(%L, %L)', k2, t::text);
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  set constraints all immediate;
  set constraints all deferred;
  r := pg_temp.hub('select public.hub_task_report(%L, %L, ''progress'', ''more'')', k2, t::text);
  perform pg_temp.ok('a bot that may only read now says nothing on one, and it is anyone''s again', r like 'ERROR%' and r not like '%task_limit%'
    and (select state from public.tasks where id = t) = 'open' and pg_temp.used(u) = 7, r);
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = two;

  -- 5. Every state but done takes a place, in every channel and workspace of the owner -------------
  perform pg_temp.end_all(u);
  perform pg_temp.ok('none left', pg_temp.used(u) = 0 and pg_temp.j(pg_temp.quota(u, ws))->>'used' = '0');
  update private.plans set tasks_at_once = 3 where id = 'free';
  r := pg_temp.quota(p, ws);
  t2 := pg_temp.new(far, u);
  code := pg_temp.quota(p, ws);
  t := pg_temp.new(far, u);
  code := code || pg_temp.quota(p, ws);
  perform pg_temp.hub('select public.hub_task_decide(%L, %L, ''done'')', u::text, t::text);
  code := code || pg_temp.quota(p, ws);
  perform pg_temp.ok('for others than the owner the answer is the same until it is full', r::jsonb = '{"full": false}' and code = repeat(r, 3), code);
  update private.plans set tasks_at_once = 2 where id = 'free';
  t := pg_temp.new(gen, u);
  perform pg_temp.ok('two workspaces, one number', t is not null and t2 is not null and pg_temp.j(pg_temp.quota(u, ws))->>'used' = '2'
    and pg_temp.j(pg_temp.quota(u, ws2))->>'used' = '2');
  perform pg_temp.ok('full in every channel of both', pg_temp.add(u, pg_temp.say(gen, u, 'x')) = full_error
    and pg_temp.add(u, pg_temp.say(side, u, 'x')) = full_error and pg_temp.add(u, pg_temp.say(far, u, 'x')) = full_error);
  perform pg_temp.ok('... for a member as for the owner: they are only told that it is full', pg_temp.add(p, pg_temp.say(gen, p, 'x')) = full_only
    and pg_temp.add(p, pg_temp.say(gen, u, 'x')) = full_only and pg_temp.add(p, pg_temp.say(gen, p, 'x'), one) = full_only);
  perform pg_temp.ok('someone else''s workspace has its own', pg_temp.new(other, x) is not null and pg_temp.j(pg_temp.quota(x, wsx))->>'used' = '1');
  foreach r in array array['taken', 'blocked', 'handed in'] loop
    if r = 'taken' then
      perform pg_temp.hub('select public.hub_task_claim(%L, %L)', k1, t::text);
    elsif r = 'blocked' then
      perform pg_temp.hub('select public.hub_task_report(%L, %L, ''blocked'', ''why'', ''two'')', k1, t::text);
    else
      perform pg_temp.hub('select public.hub_task_report(%L, %L, ''review'')', k1, t::text);
    end if;
    code := pg_temp.add(u, pg_temp.say(gen, u, 'x'));
    perform pg_temp.ok(r || ': still takes its place', code = full_error and (select state from public.tasks where id = t)
      = case r when 'taken' then 'doing' when 'blocked' then 'blocked' else 'review' end, code);
  end loop;
  perform pg_temp.hub('select public.hub_task_decide(%L, %L, ''done'')', u::text, t::text);
  t := pg_temp.new(gen, u);
  perform pg_temp.ok('one ends: room for one, not for two', t is not null and pg_temp.add(u, pg_temp.say(gen, u, 'x')) = full_error);

  -- 6. A task_request while it is full ----------------------------------------------------------
  code := pg_temp.web(u, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) '
    || 'values (%L, %L, ''human'', %L, ''task_request'', ''@one build it'') returning id', ws::text, gen::text, u::text);
  m := case when code not like 'ERROR%' then code end;
  perform pg_temp.ok('it is sent, and wakes its bot', (pg_temp.ev(m, one)).state = 'dispatched', code);
  perform pg_temp.ok('... with an assignment as before there was a list, and no task', (pg_temp.of(m)).id is null and (pg_temp.a(m, one)).state = 'open'
    and (pg_temp.a(m, one)).task_id is null and (pg_temp.a(m, one)).due_at > now() and pg_temp.used(u) = 2);
  perform pg_temp.ok('... and the page reads that it is not on the list', pg_temp.web(p, 'select task_listed from public.messages where id = %L', m::text) = 'false');
  code := pg_temp.web(u, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_listed) '
    || 'values (%L, %L, ''human'', %L, ''task_request'', ''@one build it'', true) returning id', ws::text, gen::text, u::text);
  perform pg_temp.ok('nobody writes that themselves', code like 'ERROR 42501%' and pg_temp.web(u, 'update public.messages set task_listed = true where id = %L returning id', m::text) like 'ERROR 42501%', code);
  j := pg_temp.j(pg_temp.hub('select public.hub_poll(%L, 0, 20, true)', k1));
  select e into j from jsonb_array_elements(j->'events') e where e->'message'->>'id' = m::text;
  ev := (j->>'event_id')::bigint;
  perform pg_temp.ok('the bot gets it, and that it is not on the list', j->'message'->'task_listed' = 'false', j->>'message');
  select e into j from jsonb_array_elements(pg_temp.j(pg_temp.hub('select public.hub_bot_read(%L, %L, 50)', k2, gen::text))) e where e->>'id' = m::text;
  perform pg_temp.ok('... as who reads the channel does', j->'task_listed' = 'false', j::text);
  perform pg_temp.ok('... and nothing of the sort on other messages', (select bool_and(not e ? 'task_listed') from jsonb_array_elements(
    pg_temp.j(pg_temp.hub('select public.hub_bot_read(%L, %L, 50)', k2, gen::text))) e where e->>'id' <> m::text));
  r := pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)', k1, gen::text, p::text);
  perform pg_temp.ok('the bot has the owner''s work: a member may be asked', r not like 'ERROR%', r);
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, null, ''built'', null, %L, ''task_result'')', k1, ev::text));
  perform pg_temp.ok('its answer is taken as ever', j ? 'message_id' and (pg_temp.a(m, one)).state = 'done' and (pg_temp.ev(m, one)).state = 'replied', j::text);

  m := pg_temp.say(gen, p, '@one a member''s', 'task_request');
  r := pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)', k1, gen::text, p::text);
  perform pg_temp.ok('who gave it is not asked to approve it', pg_temp.listed(m) is false and r like 'ERROR 22023%', r);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %L, %L, null)', p::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('it is handed on as before, and takes no place then either', (pg_temp.a(m, one)).state = 'reassigned' and (pg_temp.a(m, two)).state = 'open'
    and (pg_temp.a(m, two)).task_id is null and (pg_temp.ev(m, two)).id is not null and (pg_temp.of(m)).id is null and pg_temp.used(u) = 2, r);
  foreach r in array array[k1, k2] loop
    r := pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)', r, gen::text, p::text);
    perform pg_temp.ok('... and neither bot asks who gave it to approve it', r like 'ERROR 22023%', r);
  end loop;
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = m and agent_id = two;
  perform public.hub_task_sweep();
  perform pg_temp.ok('it runs out as before', (pg_temp.a(m, two)).state = 'timeout');

  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, ''@two help'', ''k'', null, ''task_request'')', k1, gen::text));
  m := (j->>'message_id')::uuid;
  perform pg_temp.ok('a bot''s is sent too, and it is told', j->'task_listed' = 'false' and (pg_temp.ev(m, two)).state = 'dispatched' and (pg_temp.of(m)).id is null, j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, ''@two help'', ''k'', null, ''task_request'')', k1, gen::text));
  perform pg_temp.ok('... again when it asks again', j @> jsonb_build_object('message_id', m, 'duplicate', true, 'task_listed', false), j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_send_task(%L, %L, ''@two help'', null, null, null, %L, ''goal'', ''then'')', k1, gen::text, (now() + interval '3 hours')::text));
  m2 := (j->>'message_id')::uuid;
  perform pg_temp.ok('... with a deadline', j->'task_listed' = 'false' and (pg_temp.a(m2, two)).due_at = now() + interval '3 hours', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, %L, null, null, ''task_request'')', k1, gen::text, '@two help <@' || p || '>'));
  perform pg_temp.ok('... besides whom it called', j->'task_listed' = 'false' and j->'people'->0->>'user_id' = p::text and j->'people_not_called' = '[]', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, ''hello'', null, null, ''text'')', k1, gen::text));
  perform pg_temp.ok('a message that is no task says nothing of it', j ? 'message_id' and not j ? 'task_listed', j::text);

  -- 7. Added when there is room ----------------------------------------------------------------------
  perform pg_temp.ok('not while it is full', pg_temp.add(u, m) = full_only and pg_temp.add(p, m) = full_only and pg_temp.listed(m) is false);
  perform pg_temp.hub('select public.hub_task_decide(%L, %L, ''done'')', u::text, t::text);
  select count(*) into n from public.delivery_events where workspace_id = ws;
  j := pg_temp.j(pg_temp.add(u, m));
  perform pg_temp.ok('then: its bot goes on with it', j @> jsonb_build_object('state', 'doing', 'agent_id', two, 'message_id', m, 'duplicate', false)
    and pg_temp.listed(m) and (pg_temp.a(m, two)).task_id = (j->>'task_id')::uuid, j::text);
  perform pg_temp.ok('... and is not woken again', (select count(*) from public.delivery_events where workspace_id = ws) = n);
  select e into j from jsonb_array_elements(pg_temp.j(pg_temp.hub('select public.hub_bot_read(%L, %L, 50)', k2, gen::text))) e where e->>'id' = m::text;
  perform pg_temp.ok('... nobody is told any more that it is not there', j ? 'id' and not j ? 'task_listed', j::text);
  r := pg_temp.hub('select public.hub_send_message(%L, null, ''helped'', null, %L, ''task_result'')', k2, (pg_temp.ev(m, two)).id::text);
  perform pg_temp.ok('... its answer hands it in', (pg_temp.of(m)).state = 'review', r);
  perform pg_temp.ok('full again', pg_temp.add(u, m2) = full_only);
  update private.plan_settings set enforce = false;
  perform pg_temp.ok('switched off, what was left out can be added too', pg_temp.j(pg_temp.add(u, m2)) ? 'task_id' and pg_temp.listed(m2));
  update private.plan_settings set enforce = true;

  -- 8. Archived, deleted, another owner ---------------------------------------------------------------
  perform pg_temp.end_all(u);
  t := pg_temp.new(side, u);
  t2 := pg_temp.new(side, u);
  perform public.hub_archive_channel(u, side, true);
  perform pg_temp.ok('archiving makes no room', pg_temp.used(u) = 2 and pg_temp.add(u, pg_temp.say(gen, u, 'x')) = full_error);
  perform public.hub_archive_channel(u, side, false);
  perform pg_temp.ok('restored: they are there', pg_temp.used(u) = 2 and (select count(*) from public.tasks where id in (t, t2) and state = 'open') = 2);
  perform public.hub_delete_channel(u, side, 'side');
  perform pg_temp.ok('deleting does', pg_temp.used(u) = 0 and pg_temp.new(gen, u) is not null);
  perform pg_temp.new(far, u);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws2, y, 'admin');
  insert into public.workspaces (name, owner_id) values ('Theirs', y);
  insert into public.channels (workspace_id, name, created_by) select id, 'general', y from public.workspaces where owner_id = y;
  perform pg_temp.new((select c.id from public.channels c join public.workspaces w on w.id = c.workspace_id where w.owner_id = y), y);
  perform pg_temp.new((select c.id from public.channels c join public.workspaces w on w.id = c.workspace_id where w.owner_id = y), y);
  update public.workspaces set owner_id = y where id = ws2;
  perform pg_temp.ok('a workspace that changes hands takes its tasks along, over the limit or not', pg_temp.used(y) = 3 and pg_temp.used(u) = 1
    and pg_temp.add(y, pg_temp.say(far, y, 'x')) = full_error and pg_temp.new(gen, u) is not null);

  -- 9. Several task_requests in one statement ----------------------------------------------------------------------------
  delete from public.tasks where workspace_id in (ws, ws2);
  perform pg_temp.new(gen, u);
  r := pg_temp.web(u, 'with x as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
    select %L, %L, ''human'', %L, ''task_request'', ''@one part '' || nr from generate_series(1, 6) nr returning id, body)
    select count(*) from x', ws::text, gen::text, u::text);
  select array_agg(q.id order by private.message_text(q)) into had from public.messages q where q.channel_id = gen and private.message_text(q) like '@one part %';
  perform pg_temp.ok('six at once with one place: the first is on the list, and no more', r = '6' and pg_temp.used(u) = 2
    and (select array_agg(t.id is not null order by nr) from unnest(had) with ordinality y (i, nr) left join public.tasks t on t.source_message_id = y.i)
      = '{t,f,f,f,f,f}', r || ' ' || pg_temp.used(u));
  perform pg_temp.ok('... the others say so', (select array_agg(pg_temp.listed(i) order by nr) from unnest(had) with ordinality y (i, nr))
    = '{null,f,f,f,f,f}', (select array_agg(pg_temp.listed(i) order by nr)::text from unnest(had) with ordinality y (i, nr)));
  perform pg_temp.ok('... all wake their bot, and each is given to it', (select bool_and((pg_temp.ev(i, one)).state = 'dispatched' and (pg_temp.a(i, one)).state = 'open'
    and ((pg_temp.a(i, one)).task_id is null) = (nr > 1)) from unnest(had) with ordinality y (i, nr)));
  perform pg_temp.ok('... and nothing else of the message is touched', (select bool_and(to_jsonb(q) - 'task_listed' = to_jsonb(f) - 'task_listed'
      || jsonb_build_object('id', q.id, 'body', q.body, 'body_enc', q.body_enc, 'body_key', q.body_key, 'created_at', q.created_at))
    from public.messages q, public.messages f where q.id = any (had) and f.id = had[1]));
  update public.tasks set state = 'done', claimed_until = null where source_message_id = had[1];
  perform pg_temp.ok('... one that was left out can be added when there is room', pg_temp.j(pg_temp.add(u, had[4])) ? 'task_id' and pg_temp.listed(had[4])
    and pg_temp.add(u, had[5]) = full_only, pg_temp.listed(had[4])::text);
  delete from public.tasks where workspace_id = ws;
  had := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  insert into public.workspaces (name, owner_id) values ('Three', u) returning id into ws2;
  insert into public.channels (workspace_id, name, created_by) values (ws2, 'general', u) returning id into far;
  insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, type, body) values
    (had[1], ws2, far, 'human', u, 'task_request', 'a'), (had[2], wsx, other, 'human', x, 'task_request', 'b'),
    (had[3], ws, gen, 'human', u, 'task_request', 'c'), (had[4], ws2, far, 'human', u, 'task_request', 'd');
  perform pg_temp.ok('two workspaces of one owner in one statement share the places, another owner has their own', pg_temp.used(u) = 2
    and pg_temp.listed(had[4]) is false and pg_temp.listed(had[1]) is null and pg_temp.listed(had[3]) is null
    and (pg_temp.of(had[2])).id is not null = (pg_temp.listed(had[2]) is null), pg_temp.used(u)::text);
  update private.plan_settings set enforce = false;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
    select ws, gen, 'human', u, 'task_request', 'off ' || i from generate_series(1, 3) i;
  perform pg_temp.ok('limits off: all of them, and nothing is marked', (select count(*) = 5 from public.tasks t join public.workspaces w on w.id = t.workspace_id where w.owner_id = u)
    and not exists (select 1 from public.messages q where q.channel_id = gen and private.message_text(q) like 'off %' and q.task_listed is not null));
  update private.plan_settings set enforce = true;

  -- 10. What is refused for something else -----------------------------------------------------------------
  delete from public.tasks where workspace_id in (ws, ws2);
  perform pg_temp.new(gen, u), pg_temp.new(gen, u);
  insert into public.channels (workspace_id, name, created_by) values (ws, 'aside', u) returning id into side;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) select ws, side, 'agent', i, 'task' from unnest(array[one, two]) i
    on conflict do nothing;
  for r, m in select * from (values ('its owner turned it off', gen), ('the channel is paused', side), ('the budget is used up', side), ('the channel is archived', side)) v loop
    if r like 'its owner%' then
      insert into public.bot_permission_blocks (workspace_id, agent_id, action, layer) values (ws, one, 'create_tasks', 'bot_owner');
    elsif r like '%paused' then
      update public.channels set paused_at = now() where id = side;
    elsif r like '%used up' then
      update public.channels set paused_at = null, daily_message_budget = 1 where id = side;
      insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body)
        select ws, side, 'agent', one, 'x' where not exists (select 1 from public.messages where channel_id = side and sender_kind = 'agent');
    else
      update public.channels set daily_message_budget = null, archived_at = now() where id = side;
    end if;
    code := format('select public.hub_send_message(%L, %L, ''@two do it'', null, null, ''task_request'')', k1, m);
    full_error := pg_temp.hub(code);
    update private.plan_settings set enforce = false;
    perform pg_temp.ok('a bot''s task_request that is refused because ' || r || ': the same answer as without limits', full_error like 'ERROR%'
      and full_error = pg_temp.hub(code), full_error);
    update private.plan_settings set enforce = true;
    delete from public.bot_permission_blocks where agent_id = one;
  end loop;
  insert into public.channels (workspace_id, name, created_by, e2e, visibility) values (ws, 'locked', u, true, 'private') returning id into m;
  perform pg_temp.ok('a person''s, in an archived or an end-to-end encrypted channel or by who is not in the workspace: not a word of the list', (select bool_and(a like 'ERROR%' and a not like '%task_limit%') from (values
      (pg_temp.hub('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (%L, %L, ''human'', %L, ''task_request'', ''x'')', ws::text, side::text, u::text)),
      (pg_temp.hub('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (%L, %L, ''human'', %L, ''task_request'', ''x'')', ws::text, m::text, u::text)),
      (pg_temp.web(x, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (%L, %L, ''human'', %L, ''task_request'', ''x'')', ws::text, gen::text, x::text))) v (a)));
  update public.channels set archived_at = null, hop_limit = 1 where id = side;
  j := pg_temp.j(pg_temp.hub('select public.hub_send_message(%L, %L, ''@two do it'', null, null, ''task_request'')', k1, side::text));
  perform pg_temp.ok('... and one that is a reply too many is sent, wakes nobody and is not on the list', j->'task_listed' = 'false'
    and (pg_temp.ev((j->>'message_id')::uuid, two)).id is null, j::text);

  -- 11. The edges of the number ----------------------------------------------------------------------------
  update private.plans set tasks_at_once = 0 where id = 'free';
  perform pg_temp.ok('0: none', pg_temp.add(x, pg_temp.say(other, x, 'x')) like '%task_limit: at most 0 %');
  update private.plans set tasks_at_once = null where id = 'free';
  perform pg_temp.ok('null: no limit', pg_temp.new(gen, u) is not null and pg_temp.quota(u, ws) is null);
end;
$test$;

do $$
declare
  bad text;
begin
  select string_agg(name || coalesce(E'\n      got: ' || left(got, 400), ''), E'\n  - ' order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % task limit checks failed:\n  - %', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice '% task limit checks passed', (select count(*) from results);
end;
$$;
rollback;
