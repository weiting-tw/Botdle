-- Checks for deleting a task (20261228090000_task_delete). Run as the database owner on a scratch
-- database that has every migration applied; everything is rolled back. Runs every check, then
-- raises if any failed. Several at the same moment: task_claim_race.py.
begin;

create temp table results (n int generated always as identity, name text, ok boolean, got text) on commit drop;
create function pg_temp.ok(p_name text, p_ok boolean, p_got text default null) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, coalesce(p_ok, false), p_got);
$$;
create function pg_temp.run(p_role text, p_claims jsonb, p_sql text) returns text language plpgsql as $$
declare
  r text;
begin
  begin
    perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
    perform set_config('role', p_role, true);
    if p_sql ~* '^\s*select' then
      execute p_sql into r;
    else
      execute p_sql;
    end if;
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
create function pg_temp.each(p jsonb) returns setof jsonb language sql as $$
  select * from jsonb_array_elements(case jsonb_typeof(p) when 'array' then p else '[]' end) $$;
create function pg_temp.hub(p_sql text, variadic a text[] default '{}') returns text language sql as $$
  select pg_temp.run('service_role', '{"role":"service_role"}', format(p_sql, variadic a));
$$;
create function pg_temp.web(p_user uuid, p_sql text, variadic a text[] default '{}') returns text language sql as $$
  select pg_temp.run('authenticated', jsonb_build_object('sub', p_user, 'role', 'authenticated'), format(p_sql, variadic a));
$$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type text default 'text', p_due timestamptz default null)
returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_due_at)
  select workspace_id, id, 'human', p_user, p_type::public.message_type, p_body, p_due from public.channels where id = p_ch returning id;
$$;
create function pg_temp.t(p_task uuid) returns public.tasks language sql as $$ select * from public.tasks where id = p_task $$;
create function pg_temp.of(p_msg uuid) returns public.tasks language sql as $$ select * from public.tasks where source_message_id = p_msg $$;
create function pg_temp.a(p_msg uuid, p_agent uuid) returns public.task_assignments language sql as $$
  select * from public.task_assignments where message_id = p_msg and agent_id = p_agent $$;
create function pg_temp.ev(p_msg uuid, p_agent uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg and agent_id = p_agent $$;
create function pg_temp.add(p_user uuid, p_msg uuid, p_agent uuid default null, p_title text default null, p_goal uuid default null, p_due timestamptz default null)
returns text language sql as $$
  select pg_temp.hub('select public.hub_task_add(%L, %L, %L, %L, %L, %L)', p_user::text, p_msg::text, p_title, p_goal::text, p_agent::text, p_due::text) $$;
create function pg_temp.give(p_user uuid, p_task uuid, p_agent uuid, p_note text default null, p_due timestamptz default null) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_give(%L, %L, %L, %L, %L)', p_user::text, p_task::text, p_agent::text, p_note, p_due::text) $$;
create function pg_temp.decide(p_user uuid, p_task uuid, p_what text, p_note text default null) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_decide(%L, %L, %L, %L)', p_user::text, p_task::text, p_what, p_note) $$;
create function pg_temp.claim(p_token text, p_task uuid) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_claim(%L, %L)', p_token, p_task::text) $$;
create function pg_temp.report(p_token text, p_task uuid, p_state text, p_text text default null, p_on text default null) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_report(%L, %L, %L, %L, %L)', p_token, p_task::text, p_state, p_text, p_on) $$;
create function pg_temp.ask(p_token text, p_ch uuid, p_who uuid) returns text language sql as $$
  select pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)', p_token, p_ch::text, p_who::text) $$;
create function pg_temp.new(p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  select (pg_temp.j(pg_temp.add(p_user, pg_temp.say(p_ch, p_user, p_body)))->>'task_id')::uuid $$;
create function pg_temp.in_list(p_user uuid, p_ws uuid, p_task uuid) returns jsonb language sql as $$
  select x from pg_temp.each(pg_temp.j(pg_temp.web(p_user, 'select public.task_list(%L)', p_ws::text))) x where x->>'task_id' = p_task::text $$;
create function pg_temp.in_bot_list(p_token text, p_task uuid) returns jsonb language sql as $$
  select x from pg_temp.each(pg_temp.j(pg_temp.hub('select public.hub_task_list(%L)', p_token))) x where x->>'task_id' = p_task::text $$;
create function pg_temp.poll(p_token text, p_ack boolean default true) returns uuid[] language plpgsql as $$
declare
  j jsonb := pg_temp.hub('select public.hub_poll(%L, 0, 50, true)', p_token)::jsonb;
begin
  if p_ack then
    perform pg_temp.hub('select public.hub_ack(%L, %L)', p_token, array(select (x->>'event_id')::bigint from pg_temp.each(j->'events') x)::text);
  end if;
  return array(select (x->'message'->>'id')::uuid from pg_temp.each(j->'events') x);
end $$;
create function pg_temp.step(p_token text, p_msg uuid, p_agent uuid, p_state text) returns text language sql as $$
  select pg_temp.hub('select public.hub_report_status(%L, %L, %L, null, null)', p_token, (pg_temp.ev(p_msg, p_agent)).id::text, p_state) $$;
create function pg_temp.del(p_user uuid, p_task uuid) returns text language sql as $$
  select pg_temp.hub('select public.hub_task_delete(%L, %L)', p_user::text, p_task::text) $$;
create function pg_temp.answer_to(p_token text, p_msg uuid, p_agent uuid, p_type text default 'task_result') returns text language sql as $$
  select pg_temp.hub('select public.hub_send_message(%L, null, ''an answer'', null, %L, %L)', p_token, (pg_temp.ev(p_msg, p_agent)).id::text, p_type) $$;
create function pg_temp.used(p_user uuid) returns int language sql as $$ select private.tasks_used(p_user) $$;
create function pg_temp.open_of(p_ch uuid, p_agent uuid) returns int language sql as $$
  select (x->>'open_task_count')::int from pg_temp.each(private.channel_roster(p_ch)) x where x->>'agent_id' = p_agent::text $$;
create function pg_temp.waiting(p_user uuid, p_ws uuid, p_msg uuid) returns boolean language sql as $$
  select pg_temp.web(p_user, 'select exists (select 1 from public.waiting_on_me(%L) w where w.message_id = %L)', p_ws::text, p_msg::text)::boolean $$;

do $test$
#variable_conflict use_column
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member, posts in gen
  q uuid := gen_random_uuid();   -- member, posts in gen
  rd uuid := gen_random_uuid();  -- member, only reads gen
  o uuid := gen_random_uuid();   -- member, not in the private channel
  x uuid := gen_random_uuid();   -- another workspace
  ws uuid; wsx uuid; gen uuid; secret uuid; side uuid;
  one uuid; two uuid; three uuid; far uuid;
  k1 text; k2 text; k3 text; kfar text; kx text;
  m uuid; m2 uuid; t uuid; t2 uuid; g uuid; r text; r2 text; j jsonb; n int; k uuid; h text; s text; used int; events int[];
begin
  insert into auth.users (id, email, aud, role)
  select i, 'task-delete-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, rd, o, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  wsx := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member'), (ws, rd, 'member'), (ws, o, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  values (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post'), (ws, gen, 'human', rd, 'read');
  k1 := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '[]')->>'connect_code')->>'token';
  k2 := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen], '[]')->>'connect_code')->>'token';
  k3 := public.hub_pair_token(public.hub_connect_create(u, ws, 'three', null, array[gen], '[]')->>'connect_code')->>'token';
  kfar := public.hub_pair_token(public.hub_connect_create(u, ws, 'far', null, array[side], '[]')->>'connect_code')->>'token';
  kx := public.hub_pair_token(public.hub_connect_create(x, wsx, 'stranger', null,
    array(select id from public.channels where workspace_id = wsx), '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into three from public.agents where workspace_id = ws and handle = 'three';
  update public.agents set audience = 'members' where workspace_id = ws;
  update public.connectors set status = 'connected' where workspace_id = ws;
  update private.plan_settings set human_messages_per_minute = 1000, bot_messages_per_hour = 1000;

  -- 1. Who may --------------------------------------------------------------------------------
  t := pg_temp.new(gen, p, 'whose it is');
  update public.tasks set confirm_user_id = q where id = t;
  update public.channel_members set permission = 'post' where channel_id = gen and user_id = rd;
  r := pg_temp.del(rd, t);
  update public.channel_members set permission = 'read' where channel_id = gen and user_id = rd;
  r2 := pg_temp.del(rd, t);
  perform pg_temp.ok('who may not end it may not delete it', r like 'ERROR 42501 task_not_yours:%' and r2 like 'ERROR 42501 permission_denied:%'
    and pg_temp.del(x, t) like 'ERROR P0002 task not found' and pg_temp.del(one, t) like 'ERROR P0002 task not found'
    and pg_temp.del(gen_random_uuid(), t) like 'ERROR P0002 task not found' and (pg_temp.t(t)).id = t, concat_ws(' | ', r, r2, pg_temp.del(x, t)));
  -- Each of the four who may end it.
  r := '';
  foreach k in array array[p, q, u, v] loop
    t2 := pg_temp.new(gen, p, 'for each who may');
    update public.tasks set confirm_user_id = q where id = t2;
    r := r || (pg_temp.del(k, t2)::jsonb = jsonb_build_object('task_id', t2, 'deleted', true))::text || ' ';
  end loop;
  perform pg_temp.ok('who added it, who checks it, an owner and an admin may', r = 'true true true true ', r);
  t2 := pg_temp.new(gen, p, 'added, then may only read');
  update public.channel_members set permission = 'read' where channel_id = gen and user_id = p;
  r := pg_temp.del(p, t2);
  update public.channel_members set permission = 'post' where channel_id = gen and user_id = p;
  perform pg_temp.ok('nor who added it and may only read now', r like 'ERROR 42501 permission_denied:%' and (pg_temp.t(t2)).id = t2, r);
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws, 'secret', 'private', u) returning id into secret;
  t2 := pg_temp.new(secret, u, 'behind a door');
  r := pg_temp.del(o, t2);
  perform pg_temp.ok('a member who can''t see the channel is told there is no such task', r = 'ERROR P0002 task not found' and (pg_temp.t(t2)).id = t2, r);
  perform pg_temp.hub('select public.hub_archive_channel(%L, %L, true)', u::text, secret::text);
  r := pg_temp.del(u, t2);
  perform pg_temp.ok('not in an archived channel', r like 'ERROR 55000 channel_archived:%' and (pg_temp.t(t2)).id = t2, r);
  perform pg_temp.ok('the page can''t call it, or the pieces behind it',
    pg_temp.web(p, 'select public.hub_task_delete(%L, %L)', p::text, t::text) like 'ERROR 42501%'
    and pg_temp.run('anon', '{"role":"anon"}', format('select public.hub_task_delete(%L, %L)', p, t)) like 'ERROR 42501%'
    and pg_temp.web(u, 'select private.task_delete(x, %L) from public.tasks x where x.id = %L', u::text, t::text) like 'ERROR 42501%'
    and pg_temp.web(u, 'select private.task_work(%L)', one::text) like 'ERROR 42501%'
    and pg_temp.web(u, 'select private.task_was_deleted(%L)', t::text) like 'ERROR 42501%');
  perform pg_temp.ok('nor read what stays of a deleted one',
    pg_temp.web(u, 'select count(*) from private.deleted_tasks') like 'ERROR 42501%'
    and pg_temp.web(u, 'select count(*) from private.deleted_task_people') like 'ERROR 42501%'
    and pg_temp.hub('select count(*) from private.deleted_tasks') like 'ERROR 42501%');
  -- A bot's calls are the functions that take its token.
  perform pg_temp.ok('bots have no function for it', not exists (select 1 from pg_proc f join pg_namespace n on n.oid = f.pronamespace
    where n.nspname = 'public' and f.proargnames[1] = 'p_token' and f.prosrc ~ 'task_delete\M'));

  -- 2. In every state ------------------------------------------------------------------------
  foreach s in array array['open', 'doing', 'blocked', 'review', 'done'] loop
    m := pg_temp.say(gen, p, 'delete me when ' || s);
    g := (pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, null, %L)', p::text, gen::text, 'goal of ' || s))->>'goal_id')::uuid;
    t := (pg_temp.j(pg_temp.add(p, m, null, 'SECRETTITLE ' || s, g))->>'task_id')::uuid;
    if s <> 'open' then
      perform pg_temp.give(p, t, one);
      m2 := (pg_temp.t(t)).message_id;
      perform pg_temp.poll(k1);
    end if;
    if s = 'blocked' then
      perform pg_temp.report(k1, t, 'blocked', 'SECRETREASON', p::text);
    elsif s = 'review' then
      perform pg_temp.report(k1, t, 'review', 'SECRETNOTE');
    elsif s = 'done' then
      perform pg_temp.decide(p, t, 'done');
    end if;
    perform pg_temp.ok(s || ': (it is so before)', (pg_temp.t(t)).state = s and pg_temp.in_list(p, ws, t) is not null, (pg_temp.t(t)).state);
    used := pg_temp.used(u);
    select count(*) into n from public.messages where channel_id = gen;
    r := pg_temp.del(p, t);
    perform pg_temp.ok(s || ': deleted', pg_temp.j(r) = jsonb_build_object('task_id', t, 'deleted', true) and (pg_temp.t(t)).id is null
      and not exists (select 1 from public.task_events where task_id = t), r);
    perform pg_temp.ok(s || ': gone from the list and from the bot''s', pg_temp.in_list(p, ws, t) is null and pg_temp.in_bot_list(k1, t) is null
      and pg_temp.web(p, 'select count(*) from public.task_history(%L)', t::text) in ('0', 'ERROR P0002 task not found'));
    perform pg_temp.ok(s || ': gone from the roster', pg_temp.open_of(gen, one) = 0
      and not exists (select 1 from public.task_assignments where message_id in (m, m2) and state in ('open', 'timeout', 'plan_paused')),
      pg_temp.open_of(gen, one)::text);
    perform pg_temp.ok(s || ': its place is free at once', pg_temp.used(u) = used - case when s = 'done' then 0 else 1 end, used || ' -> ' || pg_temp.used(u));
    perform pg_temp.ok(s || ': messages stay, and none is added', (select count(*) from public.messages where channel_id = gen) = n
      and exists (select 1 from public.messages where id = m) and exists (select 1 from public.goals where id = g));
    perform pg_temp.ok(s || ': one line in the audit log, without the title', (select count(*) = 1
      and bool_and(l.actor_kind = 'human' and l.actor_user_id = p and l.target_type = 'task'
        and l.detail = jsonb_build_object('channel_id', gen, 'message_id', m, 'state', s))
      from public.audit_log l where l.action = 'task.deleted' and l.target_id = t::text)
      and not exists (select 1 from public.audit_log l where l.workspace_id = ws and l.detail::text ~ 'SECRET(TITLE|REASON|NOTE)'));
    perform pg_temp.ok(s || ': the log of the message says so', exists (select 1 from public.message_state_log l
      where l.message_id = m and l.detail @> '{"task_deleted": true}' and l.component = 'owner' and l.state = 'published'));
    perform pg_temp.ok(s || ': a second time there is no such task', pg_temp.del(p, t) = 'ERROR P0002 task not found');
    r := pg_temp.add(q, m);
    t2 := (pg_temp.j(r)->>'task_id')::uuid;
    perform pg_temp.ok(s || ': the message can be added again, with nothing from before', t2 <> t and pg_temp.j(r)->>'state' = 'open'
      and pg_temp.j(r)->'duplicate' = 'false' and (pg_temp.t(t2)).agent_id is null and (pg_temp.t(t2)).message_id is null
      and (pg_temp.t(t2)).added_by_user_id = q and (select string_agg(kind, ' ') from public.task_events where task_id = t2) = 'added', r);
    perform pg_temp.del(q, t2);
    update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
  end loop;

  -- 3. What no program has received is not sent ------------------------------------------------
  m := pg_temp.say(gen, p, '@one, @two, @three water the plants', 'task_request');
  t := (pg_temp.of(m)).id;
  perform pg_temp.ok('(three bots, none has it yet)', (select count(*) from public.delivery_events where message_id = m and state = 'dispatched') = 3);
  perform pg_temp.del(p, t);
  perform pg_temp.ok('deleted before any bot came for it: none of them gets the message', pg_temp.poll(k1) = '{}' and pg_temp.poll(k2) = '{}'
    and pg_temp.poll(k3) = '{}' and (select bool_and(state = 'replied' and last_error_code is null) from public.delivery_events where message_id = m),
    (select string_agg(state::text, ' ') from public.delivery_events where message_id = m));
  perform pg_temp.ok('... each event ends in the log, as deleted and no failure', (select count(*) = 3 from public.message_state_log l
    where l.message_id = m and l.delivery_event_id is not null and l.state = 'replied' and l.component = 'owner'
      and l.detail @> '{"no_reply": true, "task_done": true, "task_deleted": true}'));
  perform pg_temp.ok('... and their assignments are closed', (select bool_and(state = 'done' and closed_at is not null and task_id is null)
    from public.task_assignments where message_id = m));

  -- Given on to another bot: the message of the first one is not sent either.
  t := pg_temp.new(gen, p, 'passed on before anyone looked');
  perform pg_temp.give(p, t, one);
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.give(p, t, two);
  m2 := (pg_temp.t(t)).message_id;
  perform pg_temp.del(p, t);
  perform pg_temp.ok('nor to a bot that had it before', pg_temp.poll(k1) = '{}' and pg_temp.poll(k2) = '{}'
    and not exists (select 1 from public.delivery_events where message_id in (m, m2) and state = 'dispatched'));

  -- Received already: its program goes on, and what it says is a message like any other.
  foreach h in array array['delivered', 'processing'] loop
    t := pg_temp.new(gen, p, 'wash up, ' || h);
    perform pg_temp.give(p, t, three);
    m := (pg_temp.t(t)).message_id;
    perform pg_temp.poll(k3);
    if h = 'processing' then
      perform pg_temp.step(k3, m, three, h);
    end if;
    perform pg_temp.del(p, t);
    perform pg_temp.ok(h || ': its event is left as it is', (pg_temp.ev(m, three)).state::text = h, (pg_temp.ev(m, three)).state::text);
    used := pg_temp.used(u);
    r := pg_temp.answer_to(k3, m, three);
    perform pg_temp.ok(h || ': its answer is posted, and brings no task back', r not like 'ERROR%' and (pg_temp.ev(m, three)).state = 'replied'
      and exists (select 1 from public.messages where reply_to_id = m and sender_agent_id = three)
      and not exists (select 1 from public.tasks where source_message_id = m or message_id = m) and pg_temp.used(u) = used, r);
  end loop;

  -- 4. A bot that is still at it ----------------------------------------------------------------
  m := pg_temp.say(gen, p, 'claimed, then deleted');
  t := (pg_temp.j(pg_temp.add(p, m))->>'task_id')::uuid;
  perform pg_temp.claim(k1, t);
  perform pg_temp.del(p, t);
  r := pg_temp.claim(k1, t);
  perform pg_temp.ok('claim: task_deleted', r like 'ERROR P0002 task_deleted: %', r);
  foreach s in array array['progress', 'blocked', 'review'] loop
    select count(*) into n from public.messages where channel_id = gen;
    r := pg_temp.report(k1, t, s, 'some words', case when s = 'blocked' then p::text end);
    perform pg_temp.ok('report ' || s || ': task_deleted, and nothing is posted', r like 'ERROR P0002 task_deleted: %'
      and (select count(*) from public.messages where channel_id = gen) = n and not exists (select 1 from public.tasks where source_message_id = m), r);
  end loop;
  perform pg_temp.ok('so is another bot of the channel', pg_temp.claim(k2, t) like 'ERROR P0002 task_deleted: %', pg_temp.claim(k2, t));
  r := pg_temp.claim(kfar, t);
  r2 := pg_temp.report(kx, t, 'progress');
  perform pg_temp.ok('a bot that can''t see the channel only that there is no such task', r = 'ERROR P0002 task not found' and r2 = r
    and pg_temp.report(kfar, t, 'progress') = r and pg_temp.claim(kx, t) = r, r || ' | ' || r2);
  perform pg_temp.ok('one that never was is just not found', pg_temp.claim(k1, gen_random_uuid()) = 'ERROR P0002 task not found');

  -- A late answer to the old message, when it has been added again.
  t := pg_temp.new(gen, p, 'at it, deleted, added again');
  perform pg_temp.give(p, t, one);
  m := (pg_temp.t(t)).message_id;
  m2 := (pg_temp.t(t)).source_message_id;
  perform pg_temp.poll(k1);
  perform pg_temp.del(p, t);
  t2 := (pg_temp.j(pg_temp.add(p, m2))->>'task_id')::uuid;
  r := pg_temp.answer_to(k1, m, one);
  perform pg_temp.ok('the old bot''s late answer does not hand the new task in', r not like 'ERROR%' and (pg_temp.t(t2)).state = 'open'
    and (pg_temp.t(t2)).agent_id is null, concat_ws(' ', r, (pg_temp.t(t2)).state));

  -- A task_request added again, while a bot still has the message.
  m := pg_temp.say(gen, p, '@one mow the lawn', 'task_request');
  t := (pg_temp.of(m)).id;
  perform pg_temp.poll(k1);
  perform pg_temp.del(p, t);
  r := pg_temp.add(p, m);
  t2 := (pg_temp.j(r)->>'task_id')::uuid;
  perform pg_temp.answer_to(k1, m, one);
  perform pg_temp.ok('a task_request added again: nobody has it, also after the late answer', t2 <> t and pg_temp.j(r)->>'state' = 'open'
    and (pg_temp.t(t2)).state = 'open' and (pg_temp.t(t2)).agent_id is null and (select string_agg(kind, ' ') from public.task_events where task_id = t2) = 'added',
    concat_ws(' ', r, (pg_temp.t(t2)).state));
  perform pg_temp.del(p, t2);

  -- 5. No time runs any more ---------------------------------------------------------------------
  t := pg_temp.new(gen, p, 'due soon');
  perform pg_temp.give(p, t, one, null, now() + interval '1 hour');
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.del(p, t);
  update public.task_assignments set due_at = now() - interval '1 second' where message_id = m;
  select count(*) into n from public.message_state_log where message_id = m;
  perform public.hub_task_sweep();
  perform pg_temp.ok('when its time is over: not overdue, and nothing in the log', (pg_temp.a(m, one)).state = 'done'
    and (select count(*) from public.message_state_log where message_id = m) = n, (pg_temp.a(m, one)).state);

  -- 6. Waiting on me ----------------------------------------------------------------------------
  m := pg_temp.say(gen, p, '@one are you there');
  perform pg_temp.poll(k1, false);
  r := pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''model_auth_failed'', null)', k1, (pg_temp.ev(m, one)).id::text);
  perform pg_temp.ok('(a message that failed waits on its sender)', pg_temp.waiting(p, ws, m), r);
  t := (pg_temp.j(pg_temp.add(p, m))->>'task_id')::uuid;
  perform pg_temp.ok('(not while it is a task)', not pg_temp.waiting(p, ws, m));
  perform pg_temp.del(p, t);
  perform pg_temp.ok('deleting the task does not bring the message back there', not pg_temp.waiting(p, ws, m));

  -- 7. Whose work a bot had ---------------------------------------------------------------------
  update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
  delete from private.deleted_tasks;
  update public.task_assignments set closed_at = now() - interval '25 hours' where workspace_id = ws and state = 'reassigned'; -- handed on above
  perform pg_temp.ok('(nobody''s work to begin with)', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  t := pg_temp.new(gen, p, 'claimed, so in no event');
  perform pg_temp.claim(k1, t);
  r := pg_temp.ask(k1, gen, p);
  perform pg_temp.del(u, t);
  r2 := pg_temp.ask(k1, gen, p);
  perform pg_temp.ok('deleted while a bot is at it: who added it can''t be named to approve', r like 'ERROR 22023%' and r2 like 'ERROR 22023%'
    and private.holds_work_of_others(one, u), r || ' | ' || r2);
  perform pg_temp.ok('... that bot''s only', pg_temp.ask(k2, gen, p) not like 'ERROR%', pg_temp.ask(k2, gen, p));
  update private.deleted_tasks set deleted_at = now() - interval '23 hours' where task_id = t;
  perform pg_temp.ok('... for a day', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  update private.deleted_tasks set deleted_at = now() - interval '25 hours' where task_id = t;
  perform pg_temp.ok('... and not longer', pg_temp.ask(k1, gen, p) not like 'ERROR%' and not private.holds_work_of_others(one, u), pg_temp.ask(k1, gen, p));
  t := pg_temp.new(gen, p, 'done before the bot came for it');
  perform pg_temp.give(p, t, one);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.del(p, t);
  perform pg_temp.ok('deleted right after done: still counted', pg_temp.ask(k1, gen, p) like 'ERROR 22023%', pg_temp.ask(k1, gen, p));
  update private.deleted_tasks set deleted_at = now() - interval '25 hours' where task_id = t;
  t := pg_temp.new(gen, p, 'passed on, then deleted');
  perform pg_temp.claim(k1, t);
  perform pg_temp.give(u, t, two);
  perform pg_temp.del(u, t);
  perform pg_temp.ok('who had it before another bot is counted too', pg_temp.ask(k1, gen, p) like 'ERROR 22023%', pg_temp.ask(k1, gen, p));

  -- Another bot of the same message has read it and not said so yet. Ending its event must not
  -- leave it free to name who wrote it.
  foreach s in array array['deleted', 'done and then deleted'] loop
    update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
    delete from private.deleted_tasks;
    update public.tasks set state_at = now() - interval '3 days' where workspace_id = ws;
    m := pg_temp.say(gen, p, '@one, @two sweep the floor', 'task_request');
    t := (pg_temp.of(m)).id;
    perform pg_temp.poll(k2, false);
    r := pg_temp.ask(k2, gen, p);
    if s <> 'deleted' then
      perform pg_temp.decide(p, t, 'done');
    end if;
    perform pg_temp.del(p, t);
    r2 := pg_temp.ask(k2, gen, p);
    perform pg_temp.ok(s || ': a bot that read it without saying so still can''t name who sent it', r like 'ERROR 22023%' and r2 like 'ERROR 22023%'
      and private.holds_work_of_others(two, u) and (pg_temp.ev(m, two)).state = 'replied', r || ' | ' || r2);
    update private.deleted_tasks set deleted_at = now() - interval '25 hours' where task_id = t;
    perform pg_temp.ok(s || ': a day later it can', pg_temp.ask(k2, gen, p) not like 'ERROR%' and not private.holds_work_of_others(two, u), pg_temp.ask(k2, gen, p));
  end loop;
  -- The same when a bot sent the message while it was at a person's: the work is still theirs.
  update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
  delete from private.deleted_tasks;
  update public.tasks set state_at = now() - interval '3 days' where workspace_id = ws;
  m2 := pg_temp.say(gen, p, '@one get the others to help');
  perform pg_temp.poll(k1);
  r := pg_temp.hub('select public.hub_send_task(%L, %L, ''@two, @three help out'', null, %L, ''[]'', null)->>''message_id''',
                   k1, gen::text, (pg_temp.ev(m2, one)).id::text);
  m := r::uuid;
  perform pg_temp.poll(k3, false);
  r := pg_temp.ask(k3, gen, p);
  perform pg_temp.del(u, (pg_temp.of(m)).id);
  r2 := pg_temp.ask(k3, gen, p);
  perform pg_temp.ok('nor who the sending bot was working for', r like 'ERROR 22023%' and r2 like 'ERROR 22023%'
    and (pg_temp.ev(m, three)).state = 'replied', r || ' | ' || r2);

  -- A bot that says something by itself: nobody is known to have started it, and ending the event keeps that.
  update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
  delete from private.deleted_tasks;
  update public.tasks set state_at = now() - interval '3 days' where workspace_id = ws;
  m := pg_temp.hub('select public.hub_send_task(%L, %L, ''@two, @three tidy up'', null, null, ''[]'', null)->>''message_id''', k1, gen::text)::uuid;
  perform pg_temp.poll(k3, false);
  r := pg_temp.ask(k3, gen, p);
  perform pg_temp.del(u, (pg_temp.of(m)).id);
  r2 := pg_temp.ask(k3, gen, p);
  perform pg_temp.ok('nobody known to have started it: still no member is named', r like 'ERROR 22023%' and r2 like 'ERROR 22023%'
    and (pg_temp.ev(m, three)).state = 'replied', r || ' | ' || r2);
  -- Who passed a message on is not who wrote it: both stay out.
  update public.delivery_events set state = 'replied' where workspace_id = ws and state <> 'replied';
  delete from private.deleted_tasks;
  update public.tasks set state_at = now() - interval '3 days' where workspace_id = ws;
  m2 := pg_temp.say(gen, p, '@two paint the fence', 'task_request');
  perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m2, two)).id::text, one::text);
  perform pg_temp.poll(k1);
  m := pg_temp.hub('select public.hub_send_task(%L, %L, ''@two, @three lend a hand'', null, %L, ''[]'', null)->>''message_id''',
                   k1, gen::text, (pg_temp.ev(m2, one)).id::text)::uuid;
  perform pg_temp.poll(k3, false);
  r := pg_temp.ask(k3, gen, p);
  perform pg_temp.del(u, (pg_temp.of(m)).id);
  r2 := pg_temp.ask(k3, gen, p);
  perform pg_temp.ok('the author of a message that was passed on is still not named', r like 'ERROR 22023%' and r2 like 'ERROR 22023%'
    and private.started_by(m) = u, concat_ws(' | ', r, r2, private.started_by(m)::text));

  -- 8. Sealed -----------------------------------------------------------------------------------
  if exists (select 1 from private.message_keys where active) then
    perform pg_temp.ok('a key is in use in this database already', false, 'run it on a fresh database');
  end if;
  k := (select key_id from private.message_key_new());
  perform private.message_key_use(k);
  m := pg_temp.say(gen, p, 'PLAINTITLE');
  t := (pg_temp.j(pg_temp.add(p, m))->>'task_id')::uuid;
  perform pg_temp.claim(k1, t);
  r := pg_temp.del(p, t);
  perform pg_temp.ok('with message encryption on it is deleted the same', r not like 'ERROR%' and (pg_temp.t(t)).id is null, r);
  perform pg_temp.ok('... and no title is kept, sealed or not', not exists (select 1 from information_schema.columns c
      where c.table_schema = 'private' and c.table_name like 'deleted\_%' and c.data_type not in ('uuid', 'timestamp with time zone'))
    and not exists (select 1 from public.audit_log l where l.workspace_id = ws and l.detail::text like '%PLAINTITLE%')
    and not exists (select 1 from public.message_state_log l where l.workspace_id = ws and l.detail::text like '%PLAINTITLE%'));
  perform private.message_key_stop();

  -- 9. The number of the free plan ----------------------------------------------------------------
  update public.tasks set state = 'done', claimed_until = null, reason_code = null, reason = null, reason_enc = null,
    waiting_user_id = null, waiting_agent_id = null where workspace_id = ws and state <> 'done';
  update private.plan_settings set enforce = true;
  t := pg_temp.new(gen, p, 'first of two');
  t2 := pg_temp.new(gen, p, 'second of two');
  m := pg_temp.say(gen, p, 'a third');
  r := pg_temp.add(p, m);
  perform pg_temp.del(p, t);
  r2 := pg_temp.add(p, m);
  perform pg_temp.ok('a full list takes one more as soon as one is deleted', r like 'ERROR 55000 task_limit:%' and r2 not like 'ERROR%'
    and pg_temp.used(u) = 2 and pg_temp.j(pg_temp.web(u, 'select public.task_quota(%L)', ws::text))->>'used' = '2', r || ' | ' || r2);
  update private.plan_settings set enforce = false;

  -- 10. Nothing that stays holds up a delete ------------------------------------------------------
  t := pg_temp.new(side, u, 'in a channel that goes');
  perform pg_temp.give(u, t, (select id from public.agents where workspace_id = ws and handle = 'far'));
  perform pg_temp.del(u, t);
  perform pg_temp.ok('(something stays of it)', exists (select 1 from private.deleted_tasks where task_id = t)
    and exists (select 1 from private.deleted_task_people where task_id = t));
  r := pg_temp.hub('select public.hub_delete_channel(%L, %L, ''side'')', u::text, side::text);
  perform pg_temp.ok('its channel can be deleted, and that goes with it', r not like 'ERROR%' and not exists (select 1 from private.deleted_tasks where task_id = t)
    and not exists (select 1 from private.deleted_task_people where task_id = t), r);
  t := pg_temp.new(gen, q, 'of someone who leaves');
  perform pg_temp.claim(k2, t);
  perform pg_temp.del(q, t);
  r := pg_temp.hub('select public.hub_delete_account(%L)', q::text);
  delete from auth.users where id = q; -- as the api function does after it
  perform pg_temp.ok('who it was of can delete their account', r not like 'ERROR%' and not exists (select 1 from auth.users where id = q)
    and exists (select 1 from private.task_work_people(two) x where x is null), r);
  perform pg_temp.ok('... then nobody knows whose it was: no member is named', pg_temp.ask(k2, gen, p) like 'ERROR 22023%', pg_temp.ask(k2, gen, p));

  -- The nightly clean-up: people after a day, the rest after 30.
  select command into s from cron.job where jobname = 'botdle-cron-history';
  update private.deleted_tasks set deleted_at = now() - interval '23 hours' where task_id = t;
  execute s;
  perform pg_temp.ok('the nightly clean-up leaves whose work it was for a day', exists (select 1 from private.deleted_task_people where task_id = t));
  update private.deleted_tasks set deleted_at = now() - interval '25 hours' where task_id = t;
  execute s;
  perform pg_temp.ok('... then it goes, and that there was a task stays', not exists (select 1 from private.deleted_task_people where task_id = t)
    and exists (select 1 from private.deleted_tasks where task_id = t));
  update private.deleted_tasks set deleted_at = now() - interval '29 days' where task_id = t;
  execute s;
  perform pg_temp.ok('... for 30 days', exists (select 1 from private.deleted_tasks where task_id = t));
  update private.deleted_tasks set deleted_at = now() - interval '31 days' where task_id = t;
  execute s;
  perform pg_temp.ok('... and not longer', not exists (select 1 from private.deleted_tasks where task_id = t));
  t := pg_temp.new(gen, p, 'gone with the workspace');
  perform pg_temp.del(p, t);
  r := pg_temp.hub('select public.hub_delete_account(%L, ''{}'', array[%L]::uuid[])', u::text, ws::text);
  perform pg_temp.ok('the owner can delete the account and the workspace', r not like 'ERROR%' and not exists (select 1 from public.workspaces where id = ws)
    and not exists (select 1 from private.deleted_tasks d where d.task_id = t), r);
end;
$test$;

do $$
declare
  bad text;
begin
  select string_agg(name || coalesce(E'\n      got: ' || left(got, 400), ''), E'\n  - ' order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % task delete checks failed:\n  - %', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice '% task delete checks passed', (select count(*) from results);
end;
$$;
rollback;
