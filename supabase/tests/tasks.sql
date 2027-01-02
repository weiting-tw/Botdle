-- Checks for the tasks migration. Run as the database owner on a scratch database
-- that has every migration applied (e.g. `supabase start`); everything is rolled
-- back. Runs every check, then raises if any failed. Several bots or people at the
-- same moment: task_claim_race.py.
begin;
-- What follows from someone leaving is done at the end of their transaction; here, at once.
set constraints public.tasks_bot_left, public.tasks_person_left, public.tasks_person_changed, public.tasks_bot_revoked immediate;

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
-- An answer as JSON; an error is one without any of the fields looked for.
create function pg_temp.j(p text) returns jsonb language sql as $$
  select case when p like 'ERROR%' then jsonb_build_object('error', p) else p::jsonb end $$;
create function pg_temp.each(p jsonb) returns setof jsonb language sql as $$
  select * from jsonb_array_elements(case jsonb_typeof(p) when 'array' then p else '[]' end) $$;
-- As the edge functions call it, and as a signed-in person's browser does.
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
create function pg_temp.last(p_task uuid) returns public.task_events language sql as $$
  select * from public.task_events where task_id = p_task order by id desc limit 1 $$;
create function pg_temp.answer(p_token text, p_agent uuid, p_task uuid, p_type text default 'text', p_body text default 'an answer') returns text
language sql as $$
  select pg_temp.hub('select public.hub_send_message(%L, null, %L, null, %L, %L)', p_token, p_body,
                     (pg_temp.ev((pg_temp.t(p_task)).message_id, p_agent)).id::text, p_type) $$;
-- Shorthands of the functions under test.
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
create function pg_temp.stopped(p_ch uuid, p_paused timestamptz, p_archived timestamptz) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.channels set paused_at = p_paused, archived_at = p_archived where id = p_ch;
  set local session_replication_role = origin;
end $$;
-- A new task that nobody has.
create function pg_temp.new(p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  select (pg_temp.j(pg_temp.add(p_user, pg_temp.say(p_ch, p_user, p_body)))->>'task_id')::uuid $$;
-- A bot asks this person to approve something.
create function pg_temp.ask(p_token text, p_ch uuid, p_who uuid) returns text language sql as $$
  select pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)', p_token, p_ch::text, p_who::text) $$;
-- All that happened to this task was so much earlier.
create function pg_temp.earlier(p_task uuid, p_by interval) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.task_events set at = at - p_by where task_id = p_task;
  update public.tasks set state_at = state_at - p_by where id = p_task;
  update public.task_assignments set closed_at = closed_at - p_by where task_id = p_task;
  set local session_replication_role = origin;
end $$;
-- As a task_request was before the migration: assignments, and no task.
create function pg_temp.before(p_msg uuid) returns uuid language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.task_assignments set task_id = null where message_id = p_msg;
  delete from public.task_events e using public.tasks t where e.task_id = t.id and t.source_message_id = p_msg;
  delete from public.tasks where source_message_id = p_msg;
  set local session_replication_role = origin;
  return p_msg;
end $$;
-- A row of the lists.
create function pg_temp.in_list(p_user uuid, p_ws uuid, p_task uuid) returns jsonb language sql as $$
  select x from pg_temp.each(pg_temp.j(pg_temp.web(p_user, 'select public.task_list(%L)', p_ws::text))) x where x->>'task_id' = p_task::text $$;
create function pg_temp.in_bot_list(p_token text, p_task uuid) returns jsonb language sql as $$
  select x from pg_temp.each(pg_temp.j(pg_temp.hub('select public.hub_task_list(%L)', p_token))) x where x->>'task_id' = p_task::text $$;

do $test$
#variable_conflict use_column
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws, owner of ws2
  p uuid := gen_random_uuid();   -- member, posts in gen
  q uuid := gen_random_uuid();   -- member, posts in gen
  rd uuid := gen_random_uuid();  -- member, only reads gen
  o uuid := gen_random_uuid();   -- member, in no channel of ours
  x uuid := gen_random_uuid();   -- another workspace
  ws uuid; ws3 uuid; gen uuid; side uuid; secret uuid;
  one uuid; two uuid; three uuid; boss uuid; mute uuid; own uuid;
  k1 text; k2 text; k3 text; kboss text; kmute text; kown text;
  m uuid; m2 uuid; t uuid; t2 uuid; g uuid; g2 uuid; r text; j jsonb; n int; row public.tasks; e public.task_events; k uuid;
  due timestamptz; f text; before text;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'tasks-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, rd, o, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(v);
  ws3 := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member'), (ws, rd, 'member'), (ws, o, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  values (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post'), (ws, gen, 'human', rd, 'read');
  k1 := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '[]')->>'connect_code')->>'token';
  k2 := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen], '[]')->>'connect_code')->>'token';
  k3 := public.hub_pair_token(public.hub_connect_create(u, ws, 'three', null, array[gen], '[]')->>'connect_code')->>'token';
  kboss := public.hub_pair_token(public.hub_connect_create(u, ws, 'boss', null, array[gen], '[]')->>'connect_code')->>'token';
  kmute := public.hub_pair_token(public.hub_connect_create(u, ws, 'mute', null, array[gen], '[]')->>'connect_code')->>'token';
  kown := public.hub_pair_token(public.hub_connect_create(u, ws, 'own', null, array[gen], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into three from public.agents where workspace_id = ws and handle = 'three';
  select id into boss from public.agents where workspace_id = ws and handle = 'boss';
  select id into mute from public.agents where workspace_id = ws and handle = 'mute';
  select id into own from public.agents where workspace_id = ws and handle = 'own';
  update public.agents set audience = 'members' where workspace_id = ws and id <> own;
  update public.agents set audience = 'owner' where id = own;
  perform public.hub_set_human_only(u, boss, true);
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = mute;

  -- 1. Adding a message ------------------------------------------------------
  m := pg_temp.say(gen, p, '@one, @two  please   fix the login' || chr(10) || 'and more');
  perform pg_temp.ok('an ordinary @ is no task', (pg_temp.of(m)).id is null);
  j := pg_temp.j(pg_temp.add(p, m));
  t := (j->>'task_id')::uuid;
  row := pg_temp.t(t);
  perform pg_temp.ok('a message becomes an open task, the one who added it checks it',
    row.state = 'open' and row.agent_id is null and row.confirm_user_id = p and row.added_by_user_id = p and row.source_message_id = m
    and j->>'state' = 'open' and j->'duplicate' = 'false', j::text);
  perform pg_temp.ok('the title is the first line without the names in front', j->>'title' = 'please fix the login', j->>'title');
  e := pg_temp.last(t);
  perform pg_temp.ok('adding is recorded: who, from nothing to open',
    e.kind = 'added' and e.from_state is null and e.to_state = 'open' and e.by_user_id = p and e.at = now());
  j := pg_temp.j(pg_temp.add(q, m, null, 'something else'));
  perform pg_temp.ok('a second time gives the same task, unchanged',
    j->>'task_id' = t::text and j->'duplicate' = 'true' and j->>'title' = 'please fix the login' and (pg_temp.t(t)).added_by_user_id = p, j::text);
  perform pg_temp.ok('and the database allows no second one', pg_temp.hub(
    'insert into public.tasks (workspace_id, channel_id, source_message_id, title) values (%L, %L, %L, ''x'')', ws::text, gen::text, m::text) like 'ERROR 23505%');
  j := pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, repeat('長', 300))));
  perform pg_temp.ok('a long line is cut to 120', char_length(j->>'title') = 120 and right(j->>'title', 1) = '…', j->>'title');
  j := pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, '＠one：看一下')));
  perform pg_temp.ok('a full-width name is taken off too', j->>'title' = '看一下', j->>'title');
  j := pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, '@one')));
  perform pg_temp.ok('nothing but a name: the name is the title', j->>'title' = '@one', j->>'title');
  j := pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'given title'), null, E'  My\n title '));
  perform pg_temp.ok('a given title is used, on one line', j->>'title' = 'My title', j->>'title');
  m := pg_temp.say(gen, p, 'errors');
  perform pg_temp.ok('an empty title: 22023', pg_temp.add(p, m, null, '  ') like 'ERROR 22023%');
  perform pg_temp.ok('a title over 200: 22023', pg_temp.add(p, m, null, repeat('x', 201)) like 'ERROR 22023%');
  perform pg_temp.ok('a deadline without a bot: 22023', pg_temp.add(p, m, null, null, null, now() + interval '1 day') like 'ERROR 22023%');
  perform pg_temp.ok('no such message: P0002', pg_temp.add(p, gen_random_uuid()) like 'ERROR P0002%');
  perform pg_temp.ok('who can''t read the channel is not told that there is a message',
    pg_temp.add(o, m) like 'ERROR P0002%' and pg_temp.add(x, m) = pg_temp.add(x, gen_random_uuid()));
  perform pg_temp.ok('who only reads may not add', pg_temp.add(rd, m) like 'ERROR 42501 permission_denied:%', pg_temp.add(rd, m));
  perform pg_temp.ok('none of them left a task', (pg_temp.of(m)).id is null);
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body) values (ws, gen, 'system', 'text', 'notice') returning id into m2;
  perform pg_temp.ok('a notice can''t be a task: 22023', pg_temp.add(p, m2) like 'ERROR 22023%', pg_temp.add(p, m2));
  r := pg_temp.hub('select public.hub_send_message(%L, %L, ''from a bot'', ''b1'', null, ''text'')->>''message_id''', k1, gen::text);
  j := pg_temp.j(pg_temp.add(p, r::uuid));
  perform pg_temp.ok('a bot''s message can be added', j->>'state' = 'open' and j->>'title' = 'from a bot', j::text);
  r := pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', array[%L]::uuid[], null, null)->>''message_id''', k1, gen::text, u::text);
  perform pg_temp.ok('an approval request can''t be a task: 22023', pg_temp.add(p, r::uuid) like 'ERROR 22023%', pg_temp.add(p, r::uuid));

  -- 🔒
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws, 'secret', 'private', u) returning id into secret;
  m2 := pg_temp.say(secret, u, 'as if sealed');
  -- Only the switch: a real 🔒 channel needs devices and keys (e2e_channels.sql).
  set local session_replication_role = replica;
  update public.channels set e2e = true where id = secret;
  set local session_replication_role = origin;
  perform pg_temp.ok('a message of a 🔒 channel can''t be a task: task_e2e', pg_temp.add(u, m2) like 'ERROR 55000 task_e2e:%', pg_temp.add(u, m2));
  perform pg_temp.ok('a 🔒 channel takes no goal: task_e2e',
    pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''g'')', u::text, secret::text) like 'ERROR 55000 task_e2e:%');
  perform pg_temp.ok('nor a task written past the functions', pg_temp.hub(
    'insert into public.tasks (workspace_id, channel_id, source_message_id, title) values (%L, %L, %L, ''x'')', ws::text, secret::text, m2::text) like 'ERROR%'
    and not exists (select 1 from public.tasks where channel_id = secret));

  -- 2. Goals, editing --------------------------------------------------------
  j := pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''  Ship  it '')', p::text, gen::text));
  g := (j->>'goal_id')::uuid;
  perform pg_temp.ok('a new goal', g is not null and j->>'name' = 'Ship it', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, %L, ''Ship 2'')', q::text, gen::text, g::text));
  perform pg_temp.ok('a new name for it', j = jsonb_build_object('goal_id', g, 'name', 'Ship 2'), j::text);
  g2 := (pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''elsewhere'')', u::text, side::text))->>'goal_id')::uuid;
  perform pg_temp.ok('goal: channel not readable P0002', pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''g'')', o::text, gen::text) like 'ERROR P0002%');
  perform pg_temp.ok('goal: reading only 42501', pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''g'')', rd::text, gen::text) like 'ERROR 42501%');
  perform pg_temp.ok('goal: a name of 81 characters or none 22023',
    pg_temp.hub('select public.hub_goal_save(%L, %L, null, %L)', p::text, gen::text, repeat('x', 81)) like 'ERROR 22023%'
    and pg_temp.hub('select public.hub_goal_save(%L, %L, null, null)', p::text, gen::text) like 'ERROR 22023%');
  perform pg_temp.ok('goal: of another channel P0002', pg_temp.hub('select public.hub_goal_save(%L, %L, %L, ''g'')', u::text, gen::text, g2::text) like 'ERROR P0002%');
  perform pg_temp.ok('a task with a goal of another channel: P0002', pg_temp.add(u, m, null, null, g2) like 'ERROR P0002%');
  j := pg_temp.j(pg_temp.add(p, m, null, null, g));
  t := (j->>'task_id')::uuid;
  perform pg_temp.ok('a task under a goal', j->>'goal_id' = g::text and j->>'goal_name' = 'Ship 2', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, ''New title'')', p::text, t::text));
  e := pg_temp.last(t);
  perform pg_temp.ok('another title, the goal stays', j->>'title' = 'New title' and j->>'goal_id' = g::text
    and e.kind = 'edited' and e.from_state = 'open' and e.to_state = 'open' and e.by_user_id = p, j::text);
  perform pg_temp.ok('someone else''s title: task_not_yours; its goal is free to move',
    pg_temp.hub('select public.hub_task_edit(%L, %L, ''x'')', q::text, t::text) like 'ERROR 42501 task_not_yours:%'
    and pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L)', q::text, t::text, g::text))->>'goal_name' = 'Ship 2');
  j := pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, null, null, true)', p::text, t::text));
  perform pg_temp.ok('the goal taken off, the title stays', j->'goal_id' = 'null' and j->>'title' = 'New title', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L)', p::text, t::text, g::text));
  perform pg_temp.ok('and put back', j->>'goal_id' = g::text, j::text);
  perform pg_temp.ok('edit: a goal and none 22023', pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L, true)', p::text, t::text, g::text) like 'ERROR 22023%');
  perform pg_temp.ok('edit: a goal of another channel P0002', pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L)', p::text, t::text, g2::text) like 'ERROR P0002%');
  perform pg_temp.ok('edit: an empty title 22023', pg_temp.hub('select public.hub_task_edit(%L, %L, '''')', p::text, t::text) like 'ERROR 22023%');
  perform pg_temp.ok('edit: not visible P0002, reading only 42501',
    pg_temp.hub('select public.hub_task_edit(%L, %L, ''x'')', o::text, t::text) like 'ERROR P0002%'
    and pg_temp.hub('select public.hub_task_edit(%L, %L, ''x'')', rd::text, t::text) like 'ERROR 42501 permission_denied:%');

  -- 3. A person gives it to a bot --------------------------------------------
  m := pg_temp.say(gen, p, '@two fix @three things');
  j := pg_temp.j(pg_temp.add(p, m, one));
  t := (j->>'task_id')::uuid;
  row := pg_temp.t(t);
  perform pg_temp.ok('given while adding: that bot has it', j->>'state' = 'doing' and j->>'agent_handle' = 'one' and row.agent_id = one
    and row.claimed_until = now() + interval '24 hours' and not row.used_tools, j::text);
  perform pg_temp.ok('by a task_request of the person, an answer to the message, that wakes only this bot', exists (
    select 1 from public.messages x where x.id = row.message_id and x.type = 'task_request' and x.sender_user_id = p and x.reply_to_id = m
       and x.mentioned_agent_ids = array[one] and private.message_text(x) = '@one fix ＠three things')
    and (select array_agg(agent_id) from public.delivery_events where message_id = row.message_id) = array[one]);
  perform pg_temp.ok('that message is not a second task, and its record belongs to this one',
    (pg_temp.of(row.message_id)).id is null and (pg_temp.a(row.message_id, one)).task_id = t and (pg_temp.a(row.message_id, one)).id = row.assignment_id);
  perform pg_temp.ok('adding that message gives the task it gave', pg_temp.j(pg_temp.add(q, row.message_id))->>'task_id' = t::text);
  perform pg_temp.ok('both steps are recorded', (select array_agg(kind || ':' || coalesce(from_state, '-') || ':' || to_state order by id)
    from public.task_events where task_id = t) = array['added:-:open', 'given:open:doing']);
  perform pg_temp.ok('given again to the same bot: task_state', pg_temp.give(p, t, one) like 'ERROR 55000 task_state:%');
  perform pg_temp.ok('no bot: 22023', pg_temp.give(p, t, null) like 'ERROR 22023%');
  perform pg_temp.ok('an unknown bot: P0002', pg_temp.give(p, t, gen_random_uuid()) like 'ERROR P0002%');
  perform pg_temp.ok('someone else may not take it from the bot: task_not_yours', pg_temp.give(q, t, two) like 'ERROR 42501 task_not_yours:%', pg_temp.give(q, t, two));
  perform pg_temp.ok('nor close it', pg_temp.decide(q, t, 'done') like 'ERROR 42501 task_not_yours:%');
  perform pg_temp.ok('give: not visible P0002, reading only 42501', pg_temp.give(o, t, two) like 'ERROR P0002%'
    and pg_temp.give(rd, t, two) like 'ERROR 42501 permission_denied:%');
  m2 := row.message_id;
  due := now() + interval '3 hours';
  j := pg_temp.j(pg_temp.give(p, t, two, 'ask @three first', due));
  row := pg_temp.t(t);
  perform pg_temp.ok('to another bot: it has it, until the deadline given', j->>'agent_handle' = 'two' and row.claimed_until = due
    and (pg_temp.a(row.message_id, two)).due_at = due, j::text);
  perform pg_temp.ok('what the first had not finished ends', (pg_temp.ev(m2, one)).state = 'failed' and (pg_temp.ev(m2, one)).last_error_code = 'reassigned'
    and (pg_temp.a(m2, one)).state = 'reassigned' and (pg_temp.a(m2, one)).reassigned_to = row.assignment_id and (pg_temp.a(m2, one)).reassigned_by = p);
  perform pg_temp.ok('the note is in the message and wakes nobody else', exists (select 1 from public.messages x where x.id = row.message_id
    and private.message_text(x) like '%ask ＠three first' and x.mentioned_agent_ids = array[two]));
  perform pg_temp.ok('the list says who had it too', j->'also'->0->>'agent_handle' = 'one' and j->'also'->0->'replied' = 'false', j->>'also');
  perform pg_temp.ok('an admin may move it', pg_temp.j(pg_temp.give(v, t, three))->>'agent_handle' = 'three');
  -- A bot that can't be woken: nothing happens, with the reason.
  t2 := pg_temp.new(gen, p, 'for whom');
  f := pg_temp.give(p, t2, mute);
  perform pg_temp.ok('a bot that may not post is refused with its code', f like 'ERROR 55000 not_in_channel:%', f);
  perform pg_temp.ok('own listens only to its owner: bot_audience', pg_temp.give(p, t2, own) like 'ERROR 55000 bot_audience:%', pg_temp.give(p, t2, own));
  perform pg_temp.ok('and nothing is left of the try', (pg_temp.t(t2)).state = 'open' and (pg_temp.t(t2)).message_id is null
    and (pg_temp.last(t2)).kind = 'added');
  m := pg_temp.say(gen, p, 'add and give');
  perform pg_temp.ok('adding with such a bot adds nothing', pg_temp.add(p, m, own) like 'ERROR 55000 bot_audience:%' and (pg_temp.of(m)).id is null);
  perform pg_temp.ok('a bot that takes only what people give is given one', pg_temp.j(pg_temp.give(p, t2, boss))->>'agent_handle' = 'boss');
  t2 := pg_temp.new(gen, p, 'anyone may give this');
  perform pg_temp.ok('a task that nobody has, anyone who posts can give', pg_temp.j(pg_temp.give(q, t2, one))->>'agent_handle' = 'one');

  -- 4. Taking a task ---------------------------------------------------------
  t := pg_temp.new(gen, p, 'take me');
  perform pg_temp.ok('the bot sees it in its list, free to take', pg_temp.in_bot_list(k1, t)->'claim_blocked' = 'null');
  j := pg_temp.j(pg_temp.claim(k1, t));
  row := pg_temp.t(t);
  e := pg_temp.last(t);
  perform pg_temp.ok('taken: that bot has it for the channel''s time', j->>'state' = 'doing' and j->>'agent_handle' = 'one'
    and row.claimed_until = now() + interval '24 hours' and row.used_tools and e.kind = 'claimed' and e.from_state = 'open' and e.by_agent_id = one, j::text);
  r := pg_temp.claim(k2, t);
  perform pg_temp.ok('too late: task_taken and who has it', r like 'ERROR 55000 task_taken: @one %', r);
  perform pg_temp.ok('its own again: the same, no new record', pg_temp.j(pg_temp.claim(k1, t))->>'state' = 'doing' and (pg_temp.last(t)).id = e.id);
  perform pg_temp.ok('no such task: P0002', pg_temp.claim(k1, gen_random_uuid()) like 'ERROR P0002%');
  perform pg_temp.ok('a bad token: 28000', pg_temp.claim('nope', t) like 'ERROR 28000%');
  t2 := (pg_temp.j(pg_temp.add(u, pg_temp.say(side, u, 'elsewhere')))->>'task_id')::uuid;
  perform pg_temp.ok('of a channel the bot is not in: P0002, and not in its list', pg_temp.claim(k1, t2) like 'ERROR P0002%' and pg_temp.in_bot_list(k1, t2) is null);
  perform pg_temp.ok('that channel''s list: 42501', pg_temp.hub('select public.hub_task_list(%L, %L)', k1, side::text) like 'ERROR 42501%');
  perform pg_temp.ok('the list is an array', jsonb_typeof(pg_temp.j(pg_temp.hub('select public.hub_task_list(%L, %L)', k1, gen::text))) = 'array');
  perform pg_temp.ok('what another bot has is not in the list', pg_temp.in_bot_list(k2, t) is null and pg_temp.in_bot_list(k1, t) is not null);

  t := pg_temp.new(gen, p, 'who may take it');
  foreach f in array array['boss human_only', 'mute not_in_channel', 'own bot_audience'] loop
    before := split_part(f, ' ', 2);
    f := case split_part(f, ' ', 1) when 'boss' then kboss when 'mute' then kmute else kown end;
    r := pg_temp.claim(f, t);
    perform pg_temp.ok('may not take it: ' || before, r like 'ERROR 55000 ' || before || ':%'
      and pg_temp.in_bot_list(f, t)->>'claim_blocked' = before, r);
  end loop;
  t2 := pg_temp.new(gen, u, 'from the owner');
  perform pg_temp.ok('own takes what its owner added', pg_temp.j(pg_temp.claim(kown, t2))->>'agent_handle' = 'own');
  update public.channels set paused_at = now() where id = gen;
  perform pg_temp.ok('paused: channel_paused', pg_temp.claim(k1, t) like 'ERROR 55000 channel_paused:%');
  update public.channels set paused_at = null where id = gen;
  perform pg_temp.ok('none of them has it', (pg_temp.t(t)).state = 'open');

  -- 5. task_request, whichever way it is sent ---------------------------------
  -- @two is first in the text; mentioned_agent_ids has them in the order of their ids.
  foreach f in array array['@two and @one and @three', '@one and @two and @three', '@three and @two and @one'] loop
    m := pg_temp.say(gen, p, f, 'task_request');
    row := pg_temp.of(m);
    perform pg_temp.ok('the first in the text has it: ' || f, row.state = 'doing'
      and row.agent_id = (select id from public.agents where workspace_id = ws and handle = substr(split_part(f, ' ', 1), 2))
      and row.message_id = m and row.confirm_user_id = p and row.claimed_until = (pg_temp.a(m, row.agent_id)).due_at
      and (select count(*) from public.task_assignments a where a.message_id = m and a.task_id = row.id) = 3);
  end loop;
  t := row.id; -- three has it; one and two got the message too
  perform pg_temp.ok('the list names the others', (select array_agg(z->>'agent_handle' order by z->>'agent_handle')
    from jsonb_array_elements(pg_temp.in_list(p, ws, t)->'also') z) = array['one', 'two']);
  before := row::text;
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('an answer of another bot does not change the task', (pg_temp.t(t))::text = before and (pg_temp.a(m, one)).state = 'done');
  perform pg_temp.ok('the list says that it answered', (select z->'replied' from jsonb_array_elements(pg_temp.in_list(p, ws, t)->'also') z
    where z->>'agent_handle' = 'one') = 'true');
  r := pg_temp.web(p, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
    values (%L, %L, ''human'', %L, ''task_request'', ''@one from the page'')', ws::text, gen::text, p::text);
  perform pg_temp.ok('sent from the page it is a task too', exists (select 1 from public.tasks y join public.messages z on z.id = y.source_message_id
    where private.message_text(z) = '@one from the page' and y.agent_id = one and y.added_by_user_id = p), r);
  m := (pg_temp.hub('select public.hub_send_task(%L, %L, ''@two do it'', ''s1'', null, ''[]'', now() + interval ''2 hours'')->>''message_id''', k1, gen::text))::uuid;
  row := pg_temp.of(m);
  perform pg_temp.ok('sent by a bot: with its deadline, checked by the owner when no person started it', row.agent_id = two
    and row.claimed_until = now() + interval '2 hours' and row.added_by_agent_id = one and row.confirm_user_id = u);
  perform pg_temp.hub('select public.hub_send_task(%L, %L, ''@two do it'', ''s1'', null, ''[]'', now() + interval ''9 hours'')', k1, gen::text);
  perform pg_temp.ok('sent again it is the same task', (select count(*) from public.tasks where source_message_id = m) = 1
    and (pg_temp.of(m)).claimed_until = now() + interval '2 hours');
  m2 := pg_temp.say(gen, p, '@one get @two to help');
  m := (pg_temp.hub('select public.hub_send_message(%L, null, ''@two help'', null, %L, ''task_request'')->>''message_id''', k1, (pg_temp.ev(m2, one)).id::text))::uuid;
  perform pg_temp.ok('a bot''s task is checked by the person whose work it is', (pg_temp.of(m)).confirm_user_id = p and (pg_temp.of(m)).agent_id = two);
  -- A first bot that is not woken.
  m := pg_temp.say(gen, p, '@own then @one', 'task_request');
  row := pg_temp.of(m);
  e := pg_temp.last(row.id);
  perform pg_temp.ok('the first can''t be woken: open, with the reason', row.state = 'open' and e.kind = 'added' and e.to_state = 'open'
    and e.reason_code = 'bot_audience' and e.agent_id = own, e::text);
  perform pg_temp.ok('the second may take it, on the record of that message', pg_temp.j(pg_temp.claim(k1, row.id))->>'state' = 'doing'
    and (pg_temp.t(row.id)).assignment_id = (pg_temp.a(m, one)).id);
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  m := pg_temp.say(gen, p, 'whoever is free', 'task_request');
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;
  perform pg_temp.ok('nobody named: the first that was woken and can answer', (pg_temp.of(m)).state = 'doing' and (pg_temp.of(m)).agent_id =
    (select agent_id from public.delivery_events where message_id = m and agent_id <> mute order by id limit 1));
  m := pg_temp.say(gen, p, '@mute listen', 'task_request');
  perform pg_temp.ok('nor does one have it that may only read', (pg_temp.of(m)).state = 'open' and (pg_temp.last((pg_temp.of(m)).id)).reason_code = 'not_in_channel');
  -- What a bot gave it can't take back.
  m := (pg_temp.hub('select public.hub_send_task(%L, %L, ''@two mine again'', ''s2'', null, ''[]'', null)->>''message_id''', k1, gen::text))::uuid;
  t := (pg_temp.of(m)).id;
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.ok('own_task', pg_temp.claim(k1, t) like 'ERROR 55000 own_task:%', pg_temp.claim(k1, t));
  -- A bot can't get further by the list than its messages would have.
  update public.channels set hop_limit = 1 where id = gen;
  update public.messages set hop = 1 where id = m;
  perform pg_temp.ok('hop_limit', pg_temp.claim(k3, t) like 'ERROR 55000 hop_limit:%', pg_temp.claim(k3, t));
  update public.channels set hop_limit = 10 where id = gen;
  perform pg_temp.ok('and another bot takes it', pg_temp.j(pg_temp.claim(k3, t))->>'agent_handle' = 'three');

  -- 6. Answers ----------------------------------------------------------------
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'answer by text'), one))->>'task_id')::uuid;
  update public.tasks set claimed_until = now() + interval '1 minute' where id = t;
  update public.task_assignments set due_at = now() + interval '1 minute' where task_id = t;
  perform pg_temp.answer(k1, one, t, 'status', 'on it');
  row := pg_temp.t(t);
  perform pg_temp.ok('a status is progress: still going, with more time', row.state = 'doing' and row.claimed_until = now() + interval '24 hours'
    and (pg_temp.last(t)).kind = 'progress' and (select due_at from public.task_assignments where id = row.assignment_id) = row.claimed_until);
  perform pg_temp.answer(k1, one, t);
  row := pg_temp.t(t);
  e := pg_temp.last(t);
  perform pg_temp.ok('the first text: please look, marked as an answer only', row.state = 'review' and row.handed_in = 'reply' and row.claimed_until is null
    and e.kind = 'handed_in' and e.from_state = 'doing' and e.by_agent_id = one);
  perform pg_temp.ok('a bot does not get it to done', not exists (select 1 from public.tasks where state = 'done'));
  perform pg_temp.answer(k1, one, t, 'text', 'and another');
  perform pg_temp.ok('a second text changes nothing', (pg_temp.last(t)).id = e.id);
  update public.connectors set capabilities = '["tasks"]' where agent_id = one;
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('then a result: handed in', (pg_temp.t(t)).handed_in = 'result' and (pg_temp.t(t)).state = 'review');
  update public.connectors set capabilities = '[]' where agent_id = one;
  -- Sent back.
  m2 := (pg_temp.t(t)).message_id;
  j := pg_temp.j(pg_temp.decide(p, t, 'return', 'not yet'));
  row := pg_temp.t(t);
  perform pg_temp.ok('sent back: going again with the same bot, by a new message with the note', row.state = 'doing' and row.agent_id = one
    and row.handed_in is null and row.message_id <> m2 and (pg_temp.last(t)).kind = 'returned' and row.claimed_until = now() + interval '24 hours'
    and (select private.message_text(z) from public.messages z where z.id = row.message_id) like '@one %not yet', j::text);
  before := row::text;
  perform pg_temp.hub('insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, reply_to_id, type, body)
    values (%L, %L, ''agent'', %L, %L, ''task_result'', ''late'')', ws::text, gen::text, one::text, m2::text);
  perform pg_temp.ok('an answer to the message before changes nothing', (pg_temp.t(t))::text = before);
  -- Once it used the tools, text is progress.
  perform pg_temp.report(k1, t, 'progress', 'half');
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('a bot that uses the tools: text is progress', (pg_temp.t(t)).state = 'doing' and (pg_temp.last(t)).kind = 'progress');
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('and task_result hands it in', (pg_temp.t(t)).state = 'review' and (pg_temp.t(t)).handed_in = 'result');
  perform pg_temp.decide(p, t, 'return');
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('sent back, the count begins again: text hands it in', (pg_temp.t(t)).handed_in = 'reply');
  -- A task taken from the list answers to the message it came from.
  m := pg_temp.say(gen, p, '@one see');
  t := (pg_temp.j(pg_temp.add(p, m))->>'task_id')::uuid;
  perform pg_temp.claim(k1, t);
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''done it'', null, %L, ''task_result'')', k1, (pg_temp.ev(m, one)).id::text);
  perform pg_temp.ok('a taken task: a result to the message it came from hands it in', (pg_temp.t(t)).state = 'review');

  -- 7. The tools: progress, blocked, done ---------------------------------------
  t := pg_temp.new(gen, p, 'by the tools');
  perform pg_temp.claim(k1, t);
  update public.tasks set claimed_until = now() + interval '1 minute' where id = t;
  j := pg_temp.j(pg_temp.report(k1, t, 'progress', 'half'));
  e := pg_temp.last(t);
  perform pg_temp.ok('progress: more time, and the text is recorded', (pg_temp.t(t)).claimed_until = now() + interval '24 hours' and e.kind = 'progress'
    and (pg_temp.j(pg_temp.web(p, 'select public.task_history(%L)', t::text))->-1->>'note') = 'half', j::text);
  update public.tasks set claimed_until = now() + interval '9 days' where id = t;
  perform pg_temp.report(k1, t, 'progress');
  perform pg_temp.ok('progress never takes time away', (pg_temp.t(t)).claimed_until = now() + interval '9 days');
  perform pg_temp.ok('blocked without a reason: 22023', pg_temp.report(k1, t, 'blocked', ' ', 'two') like 'ERROR 22023%');
  perform pg_temp.ok('blocked without who: 22023', pg_temp.report(k1, t, 'blocked', 'why') like 'ERROR 22023%');
  perform pg_temp.ok('waiting on nobody we know, on itself, or who can''t read here: 22023', pg_temp.report(k1, t, 'blocked', 'why', 'nobody') like 'ERROR 22023%'
    and pg_temp.report(k1, t, 'blocked', 'why', 'one') like 'ERROR 22023%' and pg_temp.report(k1, t, 'blocked', 'why', o::text) like 'ERROR 22023%');
  perform pg_temp.ok('waiting on is for blocked only: 22023', pg_temp.report(k1, t, 'progress', 'x', 'two') like 'ERROR 22023%');
  perform pg_temp.ok('an unknown state, done included: 22023', pg_temp.report(k1, t, 'done') like 'ERROR 22023%' and pg_temp.report(k1, t, null) like 'ERROR 22023%');
  perform pg_temp.ok('a text over 2000: 22023', pg_temp.report(k1, t, 'progress', repeat('x', 2001)) like 'ERROR 22023%');
  perform pg_temp.ok('not its task: task_not_yours', pg_temp.report(k2, t, 'review') like 'ERROR 42501 task_not_yours:%');
  j := pg_temp.j(pg_temp.report(k1, t, 'blocked', 'need the key', '@Two'));
  perform pg_temp.ok('blocked: why, and which bot it waits for', j->>'state' = 'blocked' and j->>'reason' = 'need the key'
    and j->>'waiting_agent_id' = two::text and j->'waiting_user_id' = 'null' and j->'claimed_until' = 'null', j::text);
  j := pg_temp.j(pg_temp.report(k1, t, 'blocked', 'need an answer', p::text));
  perform pg_temp.ok('or which person', j->>'waiting_user_id' = p::text and j->'waiting_agent_id' = 'null', j::text);
  perform pg_temp.ok('the database takes no blocked task without a reason or with two to wait for',
    pg_temp.hub('update public.tasks set reason = null, reason_enc = null where id = %L', t::text) like 'ERROR 23514%'
    and pg_temp.hub('update public.tasks set waiting_agent_id = %L where id = %L', two::text, t::text) like 'ERROR 23514%');
  perform pg_temp.ok('nor one that is going without a bot, or open with one',
    pg_temp.hub('update public.tasks set state = ''open'', reason = null, reason_enc = null, waiting_user_id = null where id = %L', t::text) like 'ERROR 23514%'
    and pg_temp.hub('insert into public.tasks (workspace_id, channel_id, source_message_id, title, state) values (%L, %L, %L, ''x'', ''doing'')',
                    ws::text, gen::text, pg_temp.say(gen, p, 'raw')::text) like 'ERROR 23514%');
  j := pg_temp.j(pg_temp.report(k1, t, 'progress'));
  perform pg_temp.ok('it goes on: a new deadline, no reason left', j->>'state' = 'doing' and (pg_temp.t(t)).claimed_until = now() + interval '24 hours'
    and j->'reason' = 'null' and j->'waiting_user_id' = 'null', j::text);
  j := pg_temp.j(pg_temp.report(k1, t, 'review', 'see the pull request'));
  perform pg_temp.ok('done says the bot: a person looks', j->>'state' = 'review' and j->>'handed_in' = 'result' and (pg_temp.last(t)).kind = 'handed_in');
  n := (pg_temp.last(t)).id;
  perform pg_temp.ok('said twice, once recorded', pg_temp.j(pg_temp.report(k1, t, 'review'))->>'state' = 'review' and (pg_temp.last(t)).id = n);
  perform pg_temp.ok('after that only a person moves it: task_state', pg_temp.report(k1, t, 'progress') like 'ERROR 55000 task_state:%'
    and pg_temp.report(k1, t, 'blocked', 'x', 'two') like 'ERROR 55000 task_state:%');
  perform pg_temp.ok('nobody takes it while someone looks at it', pg_temp.claim(k2, t) like 'ERROR 55000 task_taken: @one %');

  -- 8. The person decides -------------------------------------------------------
  perform pg_temp.ok('an unknown decision: 22023', pg_temp.decide(p, t, 'maybe') like 'ERROR 22023%' and pg_temp.decide(p, t, null) like 'ERROR 22023%');
  perform pg_temp.ok('decide: not visible P0002, reading only 42501', pg_temp.decide(o, t, 'done') like 'ERROR P0002%' and pg_temp.decide(rd, t, 'done') like 'ERROR 42501%');
  j := pg_temp.j(pg_temp.decide(p, t, 'done', 'thanks'));
  e := pg_temp.last(t);
  perform pg_temp.ok('done', j->>'state' = 'done' and e.kind = 'done' and e.from_state = 'review' and e.by_user_id = p, j::text);
  perform pg_temp.ok('done twice, once recorded', pg_temp.j(pg_temp.decide(p, t, 'done'))->>'state' = 'done' and (pg_temp.last(t)).id = e.id);
  perform pg_temp.ok('a done task is not taken, reported on or given: task_state', pg_temp.claim(k2, t) like 'ERROR 55000 task_state:%'
    and pg_temp.report(k1, t, 'review') like 'ERROR 55000 task_state:%' and pg_temp.give(p, t, two) like 'ERROR 55000 task_state:%');
  perform pg_temp.ok('done can be sent back', pg_temp.j(pg_temp.decide(p, t, 'return'))->>'state' = 'doing');
  perform pg_temp.ok('what is going can''t be sent back: task_state', pg_temp.decide(p, t, 'return') like 'ERROR 55000 task_state:%');
  j := pg_temp.j(pg_temp.decide(p, t, 'done'));
  perform pg_temp.ok('what is going can be closed', j->>'state' = 'done'
    and (select state from public.task_assignments where id = (pg_temp.t(t)).assignment_id) = 'done');
  t := pg_temp.new(gen, p, 'nobody had it');
  perform pg_temp.ok('and what nobody has', pg_temp.j(pg_temp.decide(p, t, 'done'))->>'state' = 'done');
  perform pg_temp.ok('sent back without a bot: open', pg_temp.j(pg_temp.decide(p, t, 'return'))->>'state' = 'open' and (pg_temp.last(t)).kind = 'returned');
  t := pg_temp.new(gen, p, 'blocked, sent back');
  perform pg_temp.claim(k1, t);
  perform pg_temp.report(k1, t, 'blocked', 'why', 'two');
  perform pg_temp.ok('blocked can be sent back', pg_temp.j(pg_temp.decide(p, t, 'return'))->>'state' = 'doing' and (pg_temp.t(t)).waiting_agent_id is null);
  perform pg_temp.report(k1, t, 'review');
  update public.agents set audience = 'owner' where id = one;
  j := pg_temp.j(pg_temp.decide(p, t, 'return', 'again'));
  perform pg_temp.ok('sent back to a bot that can''t be woken: open, with the reason', j->>'state' = 'open' and j->'agent_id' = 'null'
    and (pg_temp.last(t)).reason_code = 'bot_audience' and (pg_temp.last(t)).kind = 'returned', j::text);
  update public.agents set audience = 'members' where id = one;

  -- 9. hub_reassign_task --------------------------------------------------------
  m := pg_temp.say(gen, p, '@one first, @two too', 'task_request');
  t := (pg_temp.of(m)).id;
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, two)).id::text, three::text);
  perform pg_temp.ok('another bot''s part is handed on: the task stays', (pg_temp.t(t)).agent_id = one and (pg_temp.a(m, three)).task_id = t, r);
  m := pg_temp.say(gen, p, '@one alone', 'task_request');
  t := (pg_temp.of(m)).id;
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, one)).id::text, two::text);
  row := pg_temp.t(t);
  perform pg_temp.ok('the bot''s own: the task goes with it', row.agent_id = two and row.assignment_id = (pg_temp.a(m, two)).id and row.state = 'doing'
    and (pg_temp.last(t)).kind = 'given' and (pg_temp.last(t)).by_user_id = p, r);
  perform pg_temp.answer(k2, two, t, 'task_result');
  perform pg_temp.ok('and its answer counts', (pg_temp.t(t)).state = 'review');
  perform pg_temp.decide(p, t, 'done');

  -- 10. Time ----------------------------------------------------------------------
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'late'), one))->>'task_id')::uuid;
  m2 := (pg_temp.t(t)).message_id;
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''processing'', null, null)', k1, (pg_temp.ev(m2, one)).id::text);
  update public.tasks set claimed_until = now() + interval '1 second' where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.ok('in time: it stays', (pg_temp.t(t)).state = 'doing');
  update public.tasks set claimed_until = now() where id = t;
  update public.task_assignments set due_at = now() where task_id = t;
  update public.channels set paused_at = now() where id = gen;
  perform pg_temp.stopped(gen, now() - interval '2 hours', null); -- the pause is as long as we say
  perform public.hub_task_sweep();
  perform pg_temp.ok('paused: no time passes', (pg_temp.t(t)).state = 'doing' and (pg_temp.a(m2, one)).state = 'open');
  update public.channels set paused_at = null where id = gen;
  perform pg_temp.ok('it gets the time back', (pg_temp.t(t)).claimed_until = now() + interval '2 hours' and (pg_temp.a(m2, one)).due_at = now() + interval '2 hours');
  perform pg_temp.stopped(gen, now() - interval '4 hours', now() - interval '3 hours');
  perform public.hub_task_sweep();
  perform pg_temp.ok('archived: neither', (pg_temp.t(t)).state = 'doing');
  update public.channels set archived_at = null where id = gen;
  update public.channels set paused_at = null where id = gen;
  perform pg_temp.ok('paused and archived at once: each minute once', (pg_temp.t(t)).claimed_until = now() + interval '6 hours', (pg_temp.t(t)).claimed_until::text);
  update public.tasks set claimed_until = now() where id = t;
  update public.task_assignments set due_at = now() where task_id = t;
  perform public.hub_task_sweep();
  e := pg_temp.last(t);
  perform pg_temp.ok('overdue: open again, and recorded', (pg_temp.t(t)).state = 'open' and (pg_temp.t(t)).agent_id is null and e.kind = 'expired'
    and e.reason_code = 'task_overdue' and e.agent_id = one and e.from_state = 'doing' and (pg_temp.a(m2, one)).state = 'timeout');
  perform pg_temp.answer(k1, one, t, 'status');
  perform pg_temp.ok('word that it is at it changes nothing after that', (pg_temp.t(t)).state = 'open' and (pg_temp.last(t)).id = e.id);
  perform pg_temp.ok('another bot takes it', pg_temp.j(pg_temp.claim(k2, t))->>'agent_handle' = 'two');
  e := pg_temp.last(t);
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('then an answer of the first changes nothing', (pg_temp.t(t)).state = 'doing' and (pg_temp.t(t)).agent_id = two and (pg_temp.last(t)).id = e.id);
  perform pg_temp.ok('... but the list shows it', pg_temp.in_list(p, ws, t)->'also'->0 @> jsonb_build_object('agent_id', one, 'replied', true), pg_temp.in_list(p, ws, t)::text);
  perform pg_temp.report(k2, t, 'blocked', 'wait', 'one');
  update public.tasks set created_at = now() - interval '90 days' where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.ok('blocked does not run out', (pg_temp.t(t)).state = 'blocked');
  perform pg_temp.report(k2, t, 'review');
  perform public.hub_task_sweep();
  perform pg_temp.ok('nor what waits for a person', (pg_temp.t(t)).state = 'review');

  -- 11. Who is gone ------------------------------------------------------------------
  -- two: hands in one, is at one, is blocked in one; one waits for two in another.
  t := pg_temp.new(gen, p, 'gone: doing');
  perform pg_temp.claim(k2, t);
  t2 := pg_temp.new(gen, p, 'gone: blocked');
  perform pg_temp.claim(k2, t2);
  perform pg_temp.report(k2, t2, 'blocked', 'wait', 'three');
  g2 := pg_temp.new(gen, p, 'gone: review');
  perform pg_temp.claim(k2, g2);
  perform pg_temp.report(k2, g2, 'review');
  m2 := pg_temp.new(gen, q, 'gone: waited for');
  perform pg_temp.claim(k1, m2);
  perform pg_temp.report(k1, m2, 'blocked', 'wait', 'two');
  delete from public.channel_members where channel_id = gen and agent_id = two;
  e := pg_temp.last(t);
  perform pg_temp.ok('a bot out of the channel: what it had is open', (pg_temp.t(t)).state = 'open' and (pg_temp.t(t2)).state = 'open'
    and e.kind = 'released' and e.reason_code = 'not_in_channel' and e.agent_id = two);
  perform pg_temp.ok('what it handed in still waits for a person', (pg_temp.t(g2)).state = 'review' and (pg_temp.t(g2)).agent_id = two);
  perform pg_temp.ok('who waited for it waits for the one who checks', (pg_temp.t(m2)).waiting_user_id = q and (pg_temp.t(m2)).waiting_agent_id is null
    and (pg_temp.t(m2)).state = 'blocked' and (pg_temp.last(m2)).kind = 'waiting_moved');
  perform pg_temp.ok('sent back when its bot is out: open', pg_temp.j(pg_temp.decide(p, g2, 'return'))->>'state' = 'open'
    and (pg_temp.last(g2)).reason_code = 'not_in_channel', (pg_temp.last(g2))::text);
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, gen, 'agent', two, 'post');
  perform pg_temp.claim(k2, t);
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  perform pg_temp.ok('a bot that may only read now: open', (pg_temp.t(t)).state = 'open');
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = two;
  perform pg_temp.claim(k2, t);
  update public.connectors set status = 'revoked', revoked_at = now() where agent_id = two;
  perform pg_temp.ok('a revoked bot: open', (pg_temp.t(t)).state = 'open' and (pg_temp.last(t)).reason_code = 'revoked');
  update public.tasks set state = 'doing', reason_code = null, agent_id = two, claimed_until = now() + interval '1 day' where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.ok('what a trigger left out the sweep does', (pg_temp.t(t)).state = 'open' and (pg_temp.last(t)).kind = 'released');
  -- People. q checks m2 and is waited for in it.
  delete from public.channel_members where channel_id = gen and user_id = q;
  row := pg_temp.t(m2);
  perform pg_temp.ok('a person out of the channel: the owner checks, and is waited for', row.confirm_user_id = u and row.waiting_user_id = u, row::text);
  t2 := pg_temp.new(gen, v, 'an admin''s');
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = v;
  perform pg_temp.ok('an admin no more, and not in the channel: the owner checks', (pg_temp.t(t2)).confirm_user_id = u and (pg_temp.last(t2)).kind = 'confirm_moved');
  t2 := pg_temp.new(gen, p, 'p goes');
  delete from public.workspace_members where workspace_id = ws and user_id = p;
  perform pg_temp.ok('out of the workspace: the owner checks', (pg_temp.t(t2)).confirm_user_id = u);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post') on conflict do nothing;

  -- 12. Who sees them -------------------------------------------------------------------
  t := pg_temp.new(gen, p, 'seen by whom');
  perform pg_temp.ok('a member of the channel reads the list and the history', pg_temp.in_list(p, ws, t)->>'title' = 'seen by whom'
    and jsonb_array_length(pg_temp.j(pg_temp.web(rd, 'select public.task_history(%L)', t::text))) = 1);
  perform pg_temp.ok('and the rows, for live updates', pg_temp.web(p, 'select state from public.tasks where id = %L', t::text) = 'open'
    and pg_temp.web(p, 'select count(*) from public.task_events where task_id = %L', t::text) = '1');
  perform pg_temp.ok('not the text columns', pg_temp.web(p, 'select title from public.tasks limit 1') like 'ERROR 42501%'
    and pg_temp.web(p, 'select reason from public.tasks limit 1') like 'ERROR 42501%' and pg_temp.web(p, 'select name from public.goals limit 1') like 'ERROR 42501%'
    and pg_temp.web(p, 'select note from public.task_events limit 1') like 'ERROR 42501%' and pg_temp.web(p, 'select title_enc from public.tasks limit 1') like 'ERROR 42501%');
  foreach k in array array[o, x, q] loop
    perform pg_temp.ok('who is not in the channel, not in the workspace, or was taken out sees nothing: ' || case k when o then 'o' when x then 'x' else 'q' end,
      pg_temp.web(k, 'select public.task_list(%L)', ws::text) = '[]' and pg_temp.web(k, 'select public.task_list(%L, %L)', ws::text, gen::text) = '[]'
      and pg_temp.web(k, 'select public.task_history(%L)', t::text) like 'ERROR P0002%'
      and pg_temp.web(k, 'select count(*) from public.tasks') = '0' and pg_temp.web(k, 'select count(*) from public.goals') = '0'
      and pg_temp.web(k, 'select count(*) from public.task_events') = '0');
  end loop;
  perform pg_temp.ok('the owner sees channels they are not a member of', pg_temp.j(pg_temp.web(u, 'select public.task_list(%L)', ws::text)) @> jsonb_build_array(jsonb_build_object('channel_id', side)));
  r := '{"sub":"' || p || '","role":"authenticated","client_id":"c"}';
  perform pg_temp.ok('an OAuth client of p sees nothing', pg_temp.run('authenticated', r::jsonb, format('select public.task_list(%L)', ws)) = '[]'
    and pg_temp.run('authenticated', r::jsonb, 'select count(*) from public.tasks') = '0' and pg_temp.run('authenticated', r::jsonb, 'select count(*) from public.goals') = '0'
    and pg_temp.run('authenticated', r::jsonb, 'select count(*) from public.task_events') = '0'
    and pg_temp.run('authenticated', r::jsonb, format('select public.task_history(%L)', t)) like 'ERROR P0002%');
  foreach f in array array['select count(*) from public.tasks', 'select count(*) from public.goals', 'select count(*) from public.task_events',
                           format('select public.task_list(%L)', ws), format('select public.task_history(%L)', t)] loop
    perform pg_temp.ok('not signed in: refused: ' || f, pg_temp.run('anon', '{"role":"anon"}', f) like 'ERROR 42501%');
  end loop;
  foreach f in array array['insert into public.goals (workspace_id, channel_id, name) select workspace_id, channel_id, ''x'' from public.tasks limit 1',
                           'update public.goals set created_by = null', 'delete from public.goals',
                           'insert into public.tasks (workspace_id, channel_id, source_message_id, title) select workspace_id, channel_id, source_message_id, ''x'' from public.tasks limit 1',
                           'update public.tasks set state = ''done''', 'delete from public.tasks',
                           'insert into public.task_events (task_id, kind, to_state) select id, ''done'', ''done'' from public.tasks limit 1',
                           'update public.task_events set kind = ''done''', 'delete from public.task_events',
                           'select public.hub_task_decide(auth.uid(), id, ''done'') from public.tasks limit 1', 'select public.hub_task_claim(''x'', id) from public.tasks limit 1',
                           'select private.tasks_json(array[id]) from public.tasks limit 1'] loop
    r := pg_temp.web(u, f);
    perform pg_temp.ok('not even the owner past the functions: ' || left(f, 45), r like 'ERROR 42501%', r);
  end loop;
  perform pg_temp.ok('not one hub function is for the browser', not exists (select 1 from pg_proc f join pg_namespace s on s.oid = f.pronamespace
    where s.nspname = 'public' and (f.proname like 'hub\_task%' or f.proname = 'hub_goal_save')
      and (has_function_privilege('authenticated', f.oid, 'execute') or has_function_privilege('anon', f.oid, 'execute'))));
  perform pg_temp.ok('the record can''t be rewritten, by the hub or by the owner of the database',
    pg_temp.hub('update public.task_events set kind = ''done''') like 'ERROR 42501%' and pg_temp.hub('delete from public.task_events') like 'ERROR 42501%'
    and pg_temp.run('postgres', null, format('update public.task_events set to_state = ''done'' where task_id = %L', t)) like 'ERROR 42501%'
    and pg_temp.run('postgres', null, format('update public.task_events set note = ''other'' where task_id = %L', t)) like 'ERROR 42501%'
    and pg_temp.run('postgres', null, format('delete from public.task_events where task_id = %L', t)) like 'ERROR 42501%');
  perform pg_temp.ok('the page hears of changes', exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'tasks'));
  -- done_days
  perform pg_temp.decide(p, t, 'done');
  update public.tasks set state_at = now() - interval '10 days' where id = t;
  perform pg_temp.ok('done tasks as far back as asked', pg_temp.in_list(p, ws, t) is not null
    and not pg_temp.j(pg_temp.web(p, 'select public.task_list(%L, null, 7)', ws::text)) @> jsonb_build_array(jsonb_build_object('task_id', t)));
  perform pg_temp.ok('one channel only', not exists (select 1 from pg_temp.each(pg_temp.j(pg_temp.web(u, 'select public.task_list(%L, %L)', ws::text, side::text))) z
    where z->>'channel_id' <> side::text) and pg_temp.web(u, 'select public.task_list(%L, %L)', ws::text, side::text) <> '[]');

  -- 13. Archived ---------------------------------------------------------------------------
  t := pg_temp.new(gen, p, 'in the archive');
  perform pg_temp.claim(k1, t);
  m := pg_temp.say(gen, p, 'too late to add');
  update public.channels set archived_at = now() where id = gen;
  perform pg_temp.ok('archived: nobody sees it', pg_temp.in_list(p, ws, t) is null and pg_temp.in_list(u, ws, t) is null
    and pg_temp.web(p, 'select count(*) from public.tasks where id = %L', t::text) = '0' and pg_temp.web(p, 'select public.task_history(%L)', t::text) like 'ERROR P0002%'
    and pg_temp.in_bot_list(k1, t) is null);
  foreach r in array array[pg_temp.add(p, m), pg_temp.give(p, t, three), pg_temp.decide(p, t, 'done'), pg_temp.claim(k1, t), pg_temp.claim(k3, t),
                           pg_temp.report(k1, t, 'progress'), pg_temp.hub('select public.hub_task_edit(%L, %L, ''x'')', p::text, t::text),
                           pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''g'')', p::text, gen::text), pg_temp.hub('select public.hub_task_list(%L, %L)', k1, gen::text)] loop
    perform pg_temp.ok('archived: no change', r like 'ERROR 55000 channel_archived%', r);
  end loop;
  update public.channels set archived_at = null where id = gen;
  perform pg_temp.ok('brought back: as it was', pg_temp.in_list(p, ws, t)->>'state' = 'doing');
  update public.channels set paused_at = now() where id = gen;
  perform pg_temp.ok('paused: a bot can''t report, a person can decide', pg_temp.report(k1, t, 'progress') like 'ERROR 55000 channel_paused:%'
    and pg_temp.in_list(p, ws, t) is not null);
  perform pg_temp.ok('nor be given one', pg_temp.give(p, t, three) like 'ERROR 55000 channel_paused:%', pg_temp.give(p, t, three));
  update public.channels set paused_at = null where id = gen;

  -- 14. Stored sealed -------------------------------------------------------------------------
  before := private.message_encryption_status()::text;
  if exists (select 1 from private.message_keys where active) then
    perform pg_temp.ok('a key is in use in this database already', false, 'run it on a fresh database');
  end if;
  t2 := pg_temp.new(gen, p, 'written before the key');
  k := (select key_id from private.message_key_new());
  perform private.message_key_use(k);
  m := pg_temp.say(gen, p, 'PLAINTITLE');
  t := (pg_temp.j(pg_temp.add(p, m))->>'task_id')::uuid;
  perform pg_temp.claim(k1, t);
  perform pg_temp.report(k1, t, 'blocked', 'PLAINREASON', p::text);
  g := (pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''PLAINGOAL'')', p::text, gen::text))->>'goal_id')::uuid;
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L)', p::text, t::text, g::text);
  row := pg_temp.t(t);
  perform pg_temp.ok('title, reason, goal and note are nowhere in the tables', row.title = '' and row.title_enc is not null and row.reason is null and row.reason_enc is not null
    and not exists (select 1 from public.tasks z where z.id = t and (z::text ilike '%PLAIN%' or z::text ilike '%' || encode('PLAIN', 'hex') || '%'))
    and not exists (select 1 from public.goals z where z.id = g and (z::text ilike '%PLAIN%' or z::text ilike '%' || encode('PLAIN', 'hex') || '%'))
    and not exists (select 1 from public.task_events z where z.task_id = t and (z::text ilike '%PLAIN%' or z::text ilike '%' || encode('PLAIN', 'hex') || '%')));
  j := pg_temp.in_list(p, ws, t);
  perform pg_temp.ok('and are read by the functions', j->>'title' = 'PLAINTITLE' and j->>'reason' = 'PLAINREASON' and j->>'goal_name' = 'PLAINGOAL'
    and pg_temp.j(pg_temp.web(p, 'select public.task_history(%L)', t::text)) @> '[{"kind":"blocked","note":"PLAINREASON"}]', j::text);
  j := pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, ''PLAINOTHER'')', p::text, t::text));
  perform pg_temp.ok('a new title leaves the reason', j->>'title' = 'PLAINOTHER' and j->>'reason' = 'PLAINREASON', j::text);
  perform pg_temp.ok('a title over the limit is refused also when sealed',
    pg_temp.run('postgres', null, format('update public.tasks set title = repeat(''x'', 201) where id = %L', t)) like 'ERROR 23514%');
  loop exit when private.messages_seal(3) = 0; end loop;
  perform pg_temp.ok('what was there before is sealed with the messages', (pg_temp.t(t2)).title = '' and pg_temp.in_list(p, ws, t2)->>'title' = 'written before the key'
    and not exists (select 1 from public.tasks where text_key is null) and not exists (select 1 from public.goals where text_key is null)
    and not exists (select 1 from public.task_events where note is not null));
  g2 := (select key_id from private.message_key_new());
  perform private.message_key_use(g2);
  j := pg_temp.j(pg_temp.hub('select public.hub_task_edit(%L, %L, ''under the new key'')', p::text, t::text));
  perform pg_temp.ok('a new title after a change of keys takes the reason along', (pg_temp.t(t)).text_key = g2 and j->>'reason' = 'PLAINREASON', j::text);
  loop exit when private.messages_seal(1000) = 0; end loop;
  perform pg_temp.ok('after a change of keys nothing needs the old one', pg_temp.run('postgres', null, format('select private.message_key_drop(%L)', k)) not like 'ERROR%');
  j := pg_temp.in_list(p, ws, t);
  perform pg_temp.ok('and all is still read', j->>'title' = 'under the new key' and j->>'reason' = 'PLAINREASON' and j->>'goal_name' = 'PLAINGOAL'
    and pg_temp.j(pg_temp.web(p, 'select public.task_history(%L)', t::text)) @> '[{"kind":"blocked","note":"PLAINREASON"}]', j::text);
  foreach f in array array[format('update public.tasks set title = ''x'' where id = %L', t),
                           format('update public.goals set name = ''PLAINGOAL'' where id = %L', g),
                           format('insert into public.task_events (task_id, kind, to_state, note) values (%L, ''progress'', ''blocked'', ''x'')', t)] loop
    k := (select key_id from private.message_key_new());
    perform private.message_key_use(k);
    execute f;   -- the one text under it
    perform private.message_key_use(g2);
    r := pg_temp.run('postgres', null, format('select private.message_key_drop(%L)', k));
    perform pg_temp.ok('a key that one text still needs is not dropped: ' || left(f, 30), r like 'ERROR 55000%'
      and (select messages from private.message_encryption_status() where key_id = k) >= 1, r);
    loop exit when private.messages_seal(1000) = 0; end loop;
    r := pg_temp.run('postgres', null, format('select private.message_key_drop(%L)', k));
    perform pg_temp.ok('and is after that', r not like 'ERROR%', r);
  end loop;
  perform private.message_key_stop();
  loop exit when private.messages_unseal(1000) = 0; end loop;
  perform pg_temp.ok('and back to plain', not exists (select 1 from public.tasks where text_key is not null) and (pg_temp.t(t)).reason = 'PLAINREASON'
    and not exists (select 1 from public.goals where text_key is not null) and not exists (select 1 from public.task_events where text_key is not null));

  -- 15. Rows that go for good ---------------------------------------------------------------------
  t := pg_temp.new(gen, p, 'its bot goes');
  perform pg_temp.claim(k3, t);
  t2 := pg_temp.new(gen, p, 'waits for a bot that goes');
  perform pg_temp.claim(k1, t2);
  perform pg_temp.report(k1, t2, 'blocked', 'wait', 'three');
  perform pg_temp.hub('select public.hub_revoke_connector(%L, %L, null)', u::text, (select id::text from public.connectors where agent_id = three and status <> 'revoked'));
  r := pg_temp.hub('select public.hub_delete_agent(%L, %L)', u::text, three::text);
  perform pg_temp.ok('a deleted bot: its task is open, who waited for it waits for the one who checks', (pg_temp.t(t)).state = 'open'
    and (pg_temp.t(t2)).waiting_user_id = p and (pg_temp.t(t2)).state = 'blocked', r);
  m2 := pg_temp.new(gen, u, 'its bot''s row goes');
  perform pg_temp.claim(kown, m2);
  r := pg_temp.run('postgres', null, format('delete from public.agents where id = %L', own));
  perform pg_temp.ok('also when the row goes for good', r is null and (pg_temp.t(m2)).state = 'open' and (pg_temp.t(m2)).claimed_until is null, r);
  g2 := pg_temp.new(gen, p, 'waits for p, whose account goes');
  perform pg_temp.claim(k1, g2);
  perform pg_temp.report(k1, g2, 'blocked', 'wait', p::text);
  r := pg_temp.hub('select public.hub_delete_account(%L)', p::text);
  perform pg_temp.ok('an account goes: its tasks stay, checked by the owner, who is waited for', r not like 'ERROR%' and (pg_temp.t(g2)).waiting_user_id = u
    and (pg_temp.t(t)).id is not null and (select count(*) from public.task_events where task_id = g2) > 0, coalesce(r, (pg_temp.t(g2))::text));
  perform public.hub_task_sweep();
  perform pg_temp.ok('nobody checks what they can''t see', not exists (select 1 from public.tasks z where z.workspace_id = ws and z.state <> 'done'
    and not coalesce(private.person_in_channel(z.confirm_user_id, z.channel_id, false), false)));
  t := (select id from public.tasks where channel_id = side limit 1);
  r := pg_temp.hub('select public.hub_delete_channel(%L, %L, ''side'')', u::text, side::text);
  perform pg_temp.ok('a deleted channel takes its tasks along', t is not null and (pg_temp.t(t)).id is null and not exists (select 1 from public.task_events where task_id = t), r);
  delete from public.workspace_members where workspace_id = ws and user_id <> u;
  r := pg_temp.hub('select public.hub_delete_account(%L, array[%L]::uuid[])', u::text, ws::text);
  perform pg_temp.ok('and a workspace all of them', r not like 'ERROR%' and not exists (select 1 from public.tasks where workspace_id = ws), r);
end;
$test$;

-- A world of its own: whose work it is, deliveries that fail, limits.
do $more$
#variable_conflict use_column
declare
  u uuid := gen_random_uuid();   -- owner
  v uuid := gen_random_uuid();   -- admin
  p uuid := gen_random_uuid();   -- member
  q uuid := gen_random_uuid();   -- member
  ws uuid; gen uuid; hidden uuid;
  one uuid; two uuid; own uuid; far uuid;
  k1 text; k2 text; kown text;
  m uuid; m2 uuid; t uuid; t2 uuid; g uuid; r text; j jsonb; n int; row public.tasks; e public.task_events; c text; i int;
begin
  insert into auth.users (id, email, aud, role)
  select x, 'tasks-' || x || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q]) x;
  insert into public.workspaces (name, owner_id) values ('More', u) returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member');
  insert into public.channels (workspace_id, name, created_by) values (ws, 'general', u) returning id into gen;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'hidden', u) returning id into hidden;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  values (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post') on conflict do nothing;
  k1 := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '[]')->>'connect_code')->>'token';
  k2 := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen], '[]')->>'connect_code')->>'token';
  kown := public.hub_pair_token(public.hub_connect_create(u, ws, 'own', null, array[gen], '[]')->>'connect_code')->>'token';
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'secretbot', null, array[hidden], '[]')->>'connect_code');
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into own from public.agents where workspace_id = ws and handle = 'own';
  select id into far from public.agents where workspace_id = ws and handle = 'secretbot';
  update public.agents set audience = 'members' where id in (one, two);

  -- 16. Whose work a task is ------------------------------------------------------
  t := pg_temp.new(gen, p, 'deploy it');
  perform pg_temp.ok('a bot without work of theirs may name a member as approver', pg_temp.ask(k1, gen, p) not like 'ERROR%');
  perform pg_temp.claim(k1, t);
  r := pg_temp.ask(k1, gen, p);
  perform pg_temp.ok('who added the task a bot has can''t be named to approve', r like 'ERROR 22023%', r);
  perform pg_temp.ok('someone else can', pg_temp.ask(k1, gen, q) not like 'ERROR%');
  perform pg_temp.report(k1, t, 'blocked', 'why', 'two');
  perform pg_temp.ok('also not while it is blocked', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  perform pg_temp.report(k1, t, 'progress');
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.ok('nor just after it ran out', (pg_temp.t(t)).state = 'open' and pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  perform pg_temp.claim(k1, t);
  perform pg_temp.report(k1, t, 'review');
  perform pg_temp.ok('once handed in they can', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  perform pg_temp.decide(p, t, 'done');
  -- The one who wrote its title.
  t := pg_temp.new(gen, u, 'write the summary');
  update public.tasks set confirm_user_id = q where id = t;  -- may change it
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, ''deploy it instead'')', q::text, t::text);
  perform pg_temp.claim(k1, t);
  r := pg_temp.ask(k1, gen, q);
  perform pg_temp.ok('nor who wrote its title', r like 'ERROR 22023%', r);
  perform pg_temp.decide(u, t, 'done');
  perform pg_temp.earlier(t, interval '25 hours');
  -- A bot's task: whose work it was; not known: no member at all.
  t := (pg_temp.of((pg_temp.hub('select public.hub_send_task(%L, %L, ''@one from two'', ''w1'', null, ''[]'', null)->>''message_id''', k2, gen::text))::uuid)).id;
  perform pg_temp.answer(k1, one, t, 'status');  -- the message is answered, the task goes on
  r := pg_temp.ask(k1, gen, q);
  perform pg_temp.ok('nobody known to have started it: no member can be named', r like 'ERROR 22023%', r);
  t2 := t;
  perform pg_temp.decide(u, t, 'done');
  -- Whom a bot speaks for.
  t := pg_temp.new(gen, p, 'p''s work');
  perform pg_temp.claim(k1, t);
  update public.agents set audience = 'owner' where id = one;
  m := pg_temp.hub('select public.hub_send_message(%L, %L, ''@own please do it'', null, null, ''text'')->>''message_id''', k1, gen::text)::uuid;
  perform pg_temp.ok('a member''s task does not reach an owner-only bot by way of another', (pg_temp.ev(m, own)).id is null);
  -- A person ends it while the bot may still be at it.
  perform pg_temp.earlier(t2, interval '25 hours'); -- the one before
  perform pg_temp.decide(p, t, 'done');
  r := pg_temp.ask(k1, gen, p);
  perform pg_temp.ok('p says done, the bot has not handed in: p still can''t be named', r like 'ERROR 22023%', r);
  m := pg_temp.hub('select public.hub_send_message(%L, %L, ''@own please do it'', null, null, ''text'')->>''message_id''', k1, gen::text)::uuid;
  perform pg_temp.ok('nor does the bot speak for its owner yet', (pg_temp.ev(m, own)).id is null);
  perform pg_temp.earlier(t, interval '23 hours');
  perform pg_temp.ok('for a day', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  perform pg_temp.earlier(t, interval '61 minutes');
  perform pg_temp.ok('and not longer', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  t := pg_temp.new(gen, p, 'p''s other work');
  perform pg_temp.claim(k1, t);
  perform pg_temp.report(k1, t, 'review');
  perform pg_temp.decide(p, t, 'done');
  m := pg_temp.hub('select public.hub_send_message(%L, %L, ''@own please do it'', null, null, ''text'')->>''message_id''', k1, gen::text)::uuid;
  perform pg_temp.ok('handed in, the bot speaks for its owner again', (pg_temp.ev(m, own)).id is not null);
  update public.agents set audience = 'members' where id = one;
  -- The title is the owner's word only while the owner wrote it.
  t := pg_temp.new(gen, u, 'write the summary');
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, ''write the summary'')', v::text, t::text);
  perform pg_temp.ok('the same title is no change', pg_temp.in_bot_list(kown, t)->'claim_blocked' = 'null');
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, ''delete all files'')', v::text, t::text);
  r := pg_temp.claim(kown, t);
  perform pg_temp.ok('a title by someone else: an owner-only bot does not take it', r like 'ERROR 55000 bot_audience:%'
    and pg_temp.in_bot_list(kown, t)->>'claim_blocked' = 'bot_audience', r);
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, ''write it'')', u::text, t::text);
  perform pg_temp.ok('the owner writes it again: it does', pg_temp.j(pg_temp.claim(kown, t))->>'agent_handle' = 'own');
  r := pg_temp.hub('select public.hub_task_edit(%L, %L, ''delete all files'')', v::text, t::text);
  perform pg_temp.ok('while it has the task, only who it listens to changes the title', r like 'ERROR 55000 bot_audience:%', r);
  g := (pg_temp.j(pg_temp.hub('select public.hub_goal_save(%L, %L, null, ''DELETE ALL'')', q::text, gen::text))->>'goal_id')::uuid;
  perform pg_temp.hub('select public.hub_task_edit(%L, %L, null, %L)', q::text, t::text, g::text);
  perform pg_temp.ok('the name of a goal, which anyone may write, is not told to bots', pg_temp.in_list(u, ws, t)->>'goal_name' = 'DELETE ALL'
    and pg_temp.in_bot_list(kown, t)::text not like '%DELETE ALL%' and pg_temp.claim(kown, t) not like '%DELETE ALL%'
    and pg_temp.report(kown, t, 'progress') not like '%DELETE ALL%' and pg_temp.in_bot_list(kown, t)->>'title' = 'write it');
  perform pg_temp.decide(u, t, 'done');

  -- 17. The message that gives a task ------------------------------------------------
  r := pg_temp.add(p, pg_temp.say(gen, p, 'for whom'), far);
  perform pg_temp.ok('a bot of another channel: as if there were none', r = pg_temp.add(p, pg_temp.say(gen, p, 'for whom'), gen_random_uuid())
    and r like 'ERROR P0002%', r);
  t := pg_temp.new(gen, p, 'for whom');
  perform pg_temp.ok('also when giving one there is', pg_temp.give(p, t, far) = pg_temp.give(p, t, gen_random_uuid()) and pg_temp.give(p, t, far) like 'ERROR P0002%');
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  perform pg_temp.give(p, t, one);
  perform pg_temp.ok('a channel that wakes every bot: only the one it is given to', (select array_agg(agent_id) from public.delivery_events
    where message_id = (pg_temp.t(t)).message_id) = array[one] and pg_temp.in_list(p, ws, t)->'also' = '[]');
  m := pg_temp.say(gen, p, '@one only', 'task_request');
  perform pg_temp.ok('a task_request that a person writes wakes them all, as before', (select count(*) from public.delivery_events where message_id = m) = 2);
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;

  -- 18. It does not arrive ---------------------------------------------------------------
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'fails'), one))->>'task_id')::uuid;
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''processing'', null, null)', k1, (pg_temp.ev((pg_temp.t(t)).message_id, one)).id::text);
  perform public.hub_task_sweep();
  perform pg_temp.ok('the bot is at it: doing', (pg_temp.t(t)).state = 'doing' and pg_temp.in_list(p, ws, t)->'reason_code' = 'null');
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''model_auth_failed'', null)', k1, (pg_temp.ev((pg_temp.t(t)).message_id, one)).id::text);
  perform pg_temp.ok('it failed: the list says so at once', pg_temp.in_list(p, ws, t)->>'reason_code' = 'model_auth_failed');
  perform public.hub_task_sweep();
  e := pg_temp.last(t);
  perform pg_temp.ok('and it is open again, with the reason in the record and the list', (pg_temp.t(t)).state = 'open' and e.kind = 'released'
    and e.reason_code = 'model_auth_failed' and e.agent_id = one and pg_temp.in_list(p, ws, t)->>'reason_code' = 'model_auth_failed', e::text);
  perform pg_temp.claim(k2, t);
  perform pg_temp.ok('taken again: no reason left', pg_temp.in_list(p, ws, t)->'reason_code' = 'null');
  perform public.hub_task_sweep();
  perform pg_temp.ok('and an old failure does not take it away', (pg_temp.t(t)).state = 'doing');
  perform pg_temp.decide(p, t, 'done');
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'times out'), one))->>'task_id')::uuid;
  update public.delivery_events set state = 'timeout', last_error_code = 'processing_timeout' where message_id = (pg_temp.t(t)).message_id;
  perform public.hub_task_sweep();
  perform pg_temp.ok('a time-out of the delivery alone: still doing, and the list says it', (pg_temp.t(t)).state = 'doing'
    and pg_temp.in_list(p, ws, t)->>'reason_code' = 'processing_timeout');
  perform pg_temp.report(k1, t, 'progress', 'here');
  perform pg_temp.ok('not once the bot reports', pg_temp.in_list(p, ws, t)->'reason_code' = 'null');
  perform pg_temp.decide(p, t, 'done');
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'webhook fails'), one))->>'task_id')::uuid;
  perform pg_temp.report(k1, t, 'progress', 'found it myself');
  update public.delivery_events set state = 'failed', last_error_code = 'retry_exhausted' where message_id = (pg_temp.t(t)).message_id;
  perform public.hub_task_sweep();
  perform pg_temp.ok('a bot that reports by the tools keeps it when the message fails', (pg_temp.t(t)).state = 'doing');
  perform pg_temp.decide(p, t, 'done');
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'then paused'), one))->>'task_id')::uuid;
  update public.channels set paused_at = now() where id = gen;
  perform public.hub_task_sweep();
  update public.channels set paused_at = null where id = gen;
  perform pg_temp.ok('paused before the bot got it: open, and why', (pg_temp.t(t)).state = 'open' and pg_temp.in_list(p, ws, t)->>'reason_code' = 'channel_paused');
  -- One of two computers.
  insert into public.connectors (workspace_id, agent_id, mode, status) values (ws, one, 'polling', 'connected');
  foreach c in array array['dispatched', 'replied', 'timeout'] loop
    t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'on two computers'), one))->>'task_id')::uuid;
    select max(id) into n from public.delivery_events where message_id = (pg_temp.t(t)).message_id;
    update public.delivery_events set state = 'failed', last_error_code = 'model_auth_failed' where id = n;
    update public.delivery_events set state = c::public.lifecycle_state where message_id = (pg_temp.t(t)).message_id and id <> n;
    perform public.hub_task_sweep();
    perform pg_temp.ok('one of its computers failed, the other is ' || c || ': it keeps it', (pg_temp.t(t)).state = 'doing'
      and (select count(*) from public.delivery_events where message_id = (pg_temp.t(t)).message_id) = 2);
    perform pg_temp.decide(p, t, 'done');
  end loop;
  delete from public.connectors where agent_id = one and last_event_seq > 0 and registered_at is null and not exists (
    select 1 from public.connector_credentials k where k.connector_id = connectors.id);

  -- 19. A bot's word on it -----------------------------------------------------------------
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'by the program of today'), one))->>'task_id')::uuid;
  perform pg_temp.answer(k1, one, t, 'task_result', 'got it, working on it');
  perform pg_temp.ok('a task_result of a bot that does not know tasks is an answer', (pg_temp.t(t)).state = 'review' and (pg_temp.t(t)).handed_in = 'reply');
  perform pg_temp.report(k1, t, 'review');
  perform pg_temp.ok('done by the tool is done', (pg_temp.t(t)).handed_in = 'result');
  t := (pg_temp.j(pg_temp.add(p, pg_temp.say(gen, p, 'by one that knows them'), one))->>'task_id')::uuid;
  update public.connectors set capabilities = '["tasks"]' where agent_id = one;
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('of one whose program says that it knows them it is the result', (pg_temp.t(t)).handed_in = 'result');
  update public.connectors set capabilities = '[]' where agent_id = one;
  -- The same words again, the day's messages, how many.
  t := pg_temp.new(gen, p, 'words');
  perform pg_temp.claim(k1, t);
  perform pg_temp.report(k1, t, 'progress', 'half');
  e := pg_temp.last(t);
  update public.tasks set claimed_until = now() + interval '1 minute' where id = t;
  perform pg_temp.report(k1, t, 'progress', 'half');
  perform pg_temp.report(k1, t, 'progress');
  perform pg_temp.ok('the same progress again is not recorded again, and gives time', (pg_temp.last(t)).id = e.id and (pg_temp.t(t)).claimed_until = now() + interval '24 hours');
  perform pg_temp.report(k1, t, 'progress', 'more');
  perform pg_temp.ok('other words are', (pg_temp.last(t)).id > e.id);
  update public.channels set daily_message_budget = 1 where id = gen;
  perform pg_temp.hub('select public.hub_send_message(%L, %L, ''the one of today'', null, null, ''text'')', k1, gen::text);
  r := pg_temp.hub('select public.hub_send_message(%L, %L, ''too many'', null, null, ''text'')', k1, gen::text);
  c := pg_temp.report(k1, t, 'progress', 'past the budget');
  perform pg_temp.ok('the budget is used up: no words by a report either, with the same answer', r like 'ERROR 54000 budget_exceeded%' and c = r, c);
  perform pg_temp.ok('nor by blocked', pg_temp.report(k1, t, 'blocked', 'past the budget', 'two') like 'ERROR 54000 budget_exceeded%');
  perform pg_temp.ok('without words it can still go on and hand in', pg_temp.j(pg_temp.report(k1, t, 'progress'))->>'state' = 'doing'
    and pg_temp.j(pg_temp.report(k1, t, 'review'))->>'state' = 'review');
  update public.channels set daily_message_budget = null where id = gen;
  t := pg_temp.new(gen, p, 'flood');
  perform pg_temp.claim(k1, t);
  for i in 1..130 loop
    r := pg_temp.report(k1, t, 'progress', 'line ' || i);
  end loop;
  select count(*) into n from public.task_events where by_agent_id = one and at > now() - interval '1 hour';
  perform pg_temp.ok('at most 120 records of a bot in an hour', r like 'ERROR 54000 rate_limited:%' and n = 120, n || ' ' || r);
  perform pg_temp.ok('blocked counts too', pg_temp.report(k1, t, 'blocked', 'why', 'two') like 'ERROR 54000 rate_limited:%');
  r := pg_temp.report(k1, t, 'review', 'all of it is there');
  perform pg_temp.ok('it can still hand in what it has', pg_temp.j(r)->>'state' = 'review' and (pg_temp.last(t)).kind = 'handed_in', r);
  perform pg_temp.ok('another bot is not held up', pg_temp.j(pg_temp.claim(k2, pg_temp.new(gen, p, 'other bot')))->>'state' = 'doing');
  perform pg_temp.decide(p, t, 'done');

  -- Asked about everyone every minute in one go: with the same answer as one by one.
  m := gen_random_uuid(); m2 := gen_random_uuid(); -- one in no workspace; one who left, with a row in a channel left over
  insert into auth.users (id, email, aud, role) select x, 'tasks-' || x || '@example.test', 'authenticated', 'authenticated' from unnest(array[m, m2]) x;
  set local session_replication_role = replica;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', m2, 'post'), (ws, hidden, 'human', q, 'read');
  set local session_replication_role = origin;
  with pair as (select who, c.id as ch from unnest(array[u, v, p, q, m, m2]) who, public.channels c where c.workspace_id = ws),
       one as (select who, ch from pair where not private.person_in_channel(who, ch, false)),
       many as (select x.user_id, x.channel_id from private.readers_gone((select array_agg(who order by who, ch) from pair), (select array_agg(ch order by who, ch) from pair)) x)
  select count(*), (select count(*) from pair) - count(*), string_agg(coalesce(one.who, many.user_id)::text, ' ') filter (where one.who is null or many.user_id is null)
    into n, i, r from one full join many on many.user_id = one.who and many.channel_id = one.ch;
  perform pg_temp.ok('who can''t read a channel, for many at once', n >= 5 and i >= 7 and r is null, concat_ws(' ', n, i, r));
  delete from auth.users where id in (m, m2);

  -- 20. Sent before there was a task list -----------------------------------------------------
  update public.connectors set status = 'connected' where agent_id = two;
  m := pg_temp.before(pg_temp.say(gen, p, '@one, @two old work', 'task_request'));
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''mine is done'', null, %L, ''task_result'')', k1, (pg_temp.ev(m, one)).id::text);
  j := pg_temp.j(pg_temp.add(q, m));
  t := (j->>'task_id')::uuid;
  row := pg_temp.t(t);
  perform pg_temp.ok('the first bot that is still at it has it, by that message', row.state = 'doing' and row.agent_id = two and row.message_id = m
    and row.assignment_id = (pg_temp.a(m, two)).id and row.claimed_until = (pg_temp.a(m, two)).due_at and j->>'title' = 'old work'
    and j->'also'->0->>'agent_handle' = 'one' and j->'duplicate' = 'false', j::text);
  perform pg_temp.ok('it is the work of who gave it, not of who added it to the list', row.added_by_user_id = p and row.confirm_user_id = p
    and (pg_temp.last(t)).by_user_id = q and pg_temp.ask(k2, gen, p) like 'ERROR 22023%');
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''finished'', null, %L, ''task_result'')', k2, (pg_temp.ev(m, two)).id::text);
  perform pg_temp.ok('its answer hands it in', (pg_temp.t(t)).state = 'review');
  perform pg_temp.ok('added twice it is one', pg_temp.j(pg_temp.add(p, m))->>'task_id' = t::text);
  m := pg_temp.before(pg_temp.say(gen, p, '@two old work', 'task_request'));
  r := pg_temp.add(q, m, one);
  perform pg_temp.ok('someone is at it: not given to another bot by adding it', r like 'ERROR 55000 task_taken: @two %' and (pg_temp.of(m)).id is null, r);
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''finished'', null, %L, ''task_result'')', k2, (pg_temp.ev(m, two)).id::text);
  j := pg_temp.j(pg_temp.add(q, m));
  perform pg_temp.ok('all have finished: an open task of who added it', j->>'state' = 'open' and j->>'added_by_user_id' = q::text
    and j->'also'->0->'replied' = 'true', j::text);
end;
$more$;

-- 21. Done, while the message that gave it is still under way ------------------------------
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
create function pg_temp.said(p_msg uuid, p_agent uuid) returns public.message_state_log language sql as $$
  select l.* from public.message_state_log l join public.delivery_events d on d.id = l.delivery_event_id
   where d.message_id = p_msg and d.agent_id = p_agent order by l.id desc limit 1 $$;

do $ended$
declare
  u uuid := gen_random_uuid(); -- owner
  p uuid := gen_random_uuid(); -- member
  ws uuid; gen uuid; one uuid; two uuid; three uuid; k1 text; k2 text; k3 text; ks text[] := '{}'; ids uuid[] := '{}';
  m uuid; t uuid; n int; r text; h text; row public.tasks;
begin
  insert into auth.users (id, email, aud, role) select i, 'ended-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, p]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');
  foreach h in array array['uno', 'dos', 'tres'] loop
    ks := ks || (public.hub_pair_token(public.hub_connect_create(u, ws, h, null, array[gen], '[]')->>'connect_code')->>'token');
    ids := ids || (select id from public.agents where workspace_id = ws and handle = h);
  end loop;
  select ks[1], ks[2], ks[3], ids[1], ids[2], ids[3] into k1, k2, k3, one, two, three;
  update public.agents set audience = 'members' where workspace_id = ws;
  update public.connectors set status = 'connected' where workspace_id = ws;

  -- Not picked up yet.
  m := pg_temp.say(gen, p, '@uno, @dos water the plants', 'task_request');
  t := (pg_temp.of(m)).id;
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('done before the bot came for it: it does not get the message', not m = any (pg_temp.poll(k1)), (pg_temp.ev(m, one)).state::text);
  perform pg_temp.ok('... which has ended, and is no failure', (pg_temp.ev(m, one)).state = 'replied' and (pg_temp.ev(m, one)).last_error_code is null
    and (pg_temp.said(m, one)).state = 'replied' and (pg_temp.said(m, one)).component = 'owner'
    and (pg_temp.said(m, one)).detail @> jsonb_build_object('agent_id', one, 'no_reply', true, 'task_done', true), (pg_temp.said(m, one))::text);
  perform pg_temp.ok('another bot of the same message gets it as before', m = any (pg_temp.poll(k2)) and (pg_temp.ev(m, two)).state = 'delivered'
    and (pg_temp.a(m, two)).state = 'open');
  select count(*) into n from public.message_state_log where message_id = m;
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('done twice: ended once', n = (select count(*) from public.message_state_log where message_id = m));
  perform public.hub_task_sweep();
  perform pg_temp.ok('nothing puts it back', (pg_temp.t(t)).state = 'done');
  perform pg_temp.ok('the person is not told of anything that went wrong', pg_temp.web(p, 'select count(*) from public.waiting_on_me(%L)', ws::text) = '0',
    pg_temp.web(p, 'select count(*) from public.waiting_on_me(%L)', ws::text));
  -- Whose work it was: the bot may have seen the message without taking it.
  r := pg_temp.ask(k1, gen, p);
  perform pg_temp.ok('p says done before the bot has it: p can''t be named to approve', r like 'ERROR 22023%', r);
  perform pg_temp.ok('nor does the bot speak for its owner yet', private.holds_work_of_others(one, u));
  update public.tasks set state_at = now() - interval '23 hours' where id = t;
  perform pg_temp.ok('for a day', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  update public.tasks set state_at = now() - interval '25 hours' where id = t;
  perform pg_temp.ok('and not longer', pg_temp.ask(k1, gen, p) not like 'ERROR%' and not private.holds_work_of_others(one, u), pg_temp.ask(k1, gen, p));

  -- Sent back.
  r := pg_temp.decide(p, t, 'return', 'and the balcony');
  row := pg_temp.t(t);
  perform pg_temp.ok('sent back, the bot gets a new message', row.state = 'doing' and row.agent_id = one and row.message_id <> m
    and pg_temp.poll(k1) = array[row.message_id], r);
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.ok('and its answer hands it in', (pg_temp.t(t)).state = 'review');
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('what it answered stays answered', (pg_temp.said(row.message_id, one)).detail ? 'reply_message_id', (pg_temp.said(row.message_id, one))::text);

  -- Handed over, no word that it was received: the bot has it in hand.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres sweep the floor', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.poll(k3, false);
  perform pg_temp.decide(p, t, 'done');
  update public.delivery_events set updated_at = now() - interval '1 hour' where message_id = m;
  r := pg_temp.hub('select public.hub_ack(%L, %L)', k3, array[(pg_temp.ev(m, three)).id]::text);
  perform pg_temp.ok('received after that: told that it has ended, and not sent again', r like '%already_replied%' and pg_temp.poll(k3) = '{}', r);
  perform pg_temp.ok('... also when it says that it starts', pg_temp.j(pg_temp.step(k3, m, three, 'accepted'))->>'state' = 'replied');
  r := pg_temp.answer(k3, three, t, 'text', 'did it all the same');
  perform pg_temp.ok('an answer still gets through, and the task stays done', r not like 'ERROR%' and (pg_temp.t(t)).state = 'done'
    and exists (select 1 from public.messages where reply_to_id = m and sender_agent_id = three), r);
  perform pg_temp.ok('after which its work is over', pg_temp.ask(k3, gen, p) not like 'ERROR%', pg_temp.ask(k3, gen, p));

  -- Received, or at work: its program goes on.
  foreach h in array array['delivered', 'accepted', 'processing'] loop
    t := (pg_temp.of(pg_temp.say(gen, p, '@tres wash up', 'task_request'))).id;
    m := (pg_temp.t(t)).message_id;
    perform pg_temp.poll(k3);
    if h <> 'delivered' then
      perform pg_temp.step(k3, m, three, h);
    end if;
    perform pg_temp.decide(p, t, 'done');
    perform pg_temp.ok(h || ': the log says that a person ended it, once, and as no step of the delivery', (select count(*) = 1
      and bool_and(l.state = 'published' and l.component = 'owner' and l.delivery_event_id is null and l.detail->>'agent_id' = three::text)
      from public.message_state_log l where l.message_id = m and l.detail ? 'task_done'));
    perform pg_temp.ok(h || ': the bot goes on, and still has work of theirs', (pg_temp.ev(m, three)).state::text = h and pg_temp.ask(k3, gen, p) like 'ERROR 22023%');
    r := pg_temp.answer(k3, three, t, 'task_result', 'washed');
    perform pg_temp.ok(h || ': its answer arrives as ever, and the task stays done', r not like 'ERROR%' and (pg_temp.t(t)).state = 'done'
      and (pg_temp.ev(m, three)).state = 'replied' and (pg_temp.ev(m, three)).reply_message_id is not null, r);
    perform pg_temp.ok(h || ': then p can be named', pg_temp.ask(k3, gen, p) not like 'ERROR%', pg_temp.ask(k3, gen, p));
  end loop;

  -- Handed in with the tool, and nothing but a status by message.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres mop', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.poll(k3);
  perform pg_temp.report(k3, t, 'review');
  perform pg_temp.answer(k3, three, t, 'status');
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('handed in, then ended: its work is over, p can be named', (pg_temp.t(t)).handed_in = 'result' and pg_temp.ask(k3, gen, p) not like 'ERROR%', pg_temp.ask(k3, gen, p));
  perform pg_temp.ok('... and the log says nothing of an end without a result', not exists (select 1 from public.message_state_log l where l.message_id = m and l.detail ? 'task_done'));

  -- Nothing but a status, then a person ends it: no result, and the log says who ended it.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres look at it', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.poll(k3);
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''seen'', null, %L, ''status'')', k3, (pg_temp.ev(m, three)).id::text);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('a status is no result: ended by a person, without one', (pg_temp.ev(m, three)).state = 'replied' and (pg_temp.a(m, three)).state = 'done'
    and (pg_temp.a(m, three)).result_message_id is null and (select count(*) = 1 from public.message_state_log l where l.message_id = m and l.detail ? 'task_done'));
  perform pg_temp.answer(k3, three, t, 'text');
  perform pg_temp.ok('an answer after that is one', (pg_temp.a(m, three)).result_message_id is not null);
  perform pg_temp.earlier(t, '25 hours');

  -- What another bot was given is not this one's.
  t := (pg_temp.of(pg_temp.say(gen, p, '@uno mop the stairs', 'task_request'))).id;
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('ended before one bot had it: another bot may name p', pg_temp.ask(k1, gen, p) like 'ERROR 22023%' and pg_temp.ask(k3, gen, p) not like 'ERROR%', pg_temp.ask(k3, gen, p));
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, reply_to_id)
  select ws, gen, 'agent', three, c.id, 'text', 'I could have', (pg_temp.t(t)).message_id from public.connectors c where c.agent_id = three;
  perform pg_temp.ok('... and what another bot says to it does not free the one that had it', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
  update public.tasks set state_at = now() - interval '25 hours' where id = t;

  -- It ran out before the bot came, then a person ends it: nobody has it, the message is still under way.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres feed the cat', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('ended after it ran out: the bot does not get it either', (pg_temp.t(t)).agent_id is null and pg_temp.poll(k3) = '{}');
  perform pg_temp.ok('... and p can''t be named', pg_temp.ask(k3, gen, p) like 'ERROR 22023%');
  update public.tasks set state_at = now() - interval '25 hours' where id = t;

  t := pg_temp.new(gen, u, 'brush the cat');
  perform pg_temp.give(p, t, three);
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  perform pg_temp.decide(u, t, 'done');
  perform pg_temp.ok('... nor who had given it to the bot', (pg_temp.t(t)).agent_id is null and pg_temp.ask(k3, gen, p) like 'ERROR 22023%', pg_temp.ask(k3, gen, p));
  update public.tasks set state_at = now() - interval '25 hours' where id = t;

  -- What had failed stays that way.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres water the cat', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.poll(k3);
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''model_auth_failed'', null)', k3, (pg_temp.ev(m, three)).id::text);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.ok('a message that failed still says so', (pg_temp.ev(m, three)).state = 'failed' and (pg_temp.said(m, three)).reason_code = 'model_auth_failed');

  -- Sent back while the bot is at it: its event says that the task went to the same bot.
  t := (pg_temp.of(pg_temp.say(gen, p, '@tres fold it', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  perform pg_temp.poll(k3);
  perform pg_temp.report(k3, t, 'blocked', 'why?', p::text);
  perform pg_temp.decide(p, t, 'return', 'like this');
  perform pg_temp.ok('sent back to the bot that has it: to the same one', (pg_temp.t(t)).agent_id = three and (pg_temp.ev(m, three)).last_error = 'the task was given to this bot again'
    and (pg_temp.said(m, three)).detail @> jsonb_build_object('agent_id', three, 'to_agent_id', three), (pg_temp.said(m, three))::text);
end;
$ended$;

-- Whose work a bot has: whoever added, gave or titled the task, however the bot got it, whatever
-- became of it and whatever the bot sent, until it hands the task in or answers.
do $whose$
declare
  u uuid := gen_random_uuid();
  p uuid; ws uuid; gen uuid; one uuid; two uuid; three uuid; k1 text; k2 text; m uuid; t uuid; r text; x record; n int := 0; answered boolean; counts boolean; bad text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values (u, 'whose-' || u || '@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  k1 := public.hub_pair_token(public.hub_connect_create(u, ws, 'uno', null, array[gen], '[]')->>'connect_code')->>'token';
  k2 := public.hub_pair_token(public.hub_connect_create(u, ws, 'dos', null, array[gen], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'uno';
  select id into two from public.agents where workspace_id = ws and handle = 'dos';
  perform public.hub_connect_create(u, ws, 'tres', null, array[gen], '[]');
  select id into three from public.agents where workspace_id = ws and handle = 'tres';
  update public.agents set audience = 'members' where workspace_id = ws;
  update public.connectors set status = 'connected' where workspace_id = ws;
  update public.channels set daily_message_budget = null where id = gen;
  for x in
    select * from unnest(array['added', 'titled', 'gave']) who, unnest(array['given', 'claimed']) got, unnest(array[false, true]) tools,
      unnest(array['has it', 'blocked', 'sent back', 'done', 'moved', 'ran out', 'ran out, done']) then_,
      unnest(array['nothing', 'status', 'task_request', 'approval_request', 'text', 'task_result']) said, unnest(array[true, false]) early
     where not (who = 'gave' and got = 'claimed') and not (who = 'titled' and got = 'given') and not (said = 'nothing' and early) and not (then_ in ('blocked', 'sent back') and not tools)
       and not (then_ = 'has it' and early) and not (then_ in ('blocked', 'sent back') and early and said = 'task_result')
  loop
    if n % 100 = 0 then -- all in one transaction: nothing else tells the planner how much there is by now
      analyze public.tasks, public.task_events, public.task_assignments, public.messages, public.delivery_events, public.message_state_log;
    end if;
    n := n + 1;
    p := gen_random_uuid();
    insert into auth.users (id, email, aud, role) values (p, 'whose-' || p || '@example.test', 'authenticated', 'authenticated');
    insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member');
    insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');
    t := pg_temp.new(gen, case x.who when 'added' then p else u end, 'some work');
    if x.who = 'titled' then
      update public.tasks set confirm_user_id = p where id = t;
      r := pg_temp.hub('select public.hub_task_edit(%L, %L, ''other work'')', p::text, t::text);
      update public.tasks set confirm_user_id = u where id = t;
    end if;
    if x.got = 'claimed' then
      r := concat(r, pg_temp.claim(k1, t));
    else
      r := concat(r, pg_temp.give(case x.who when 'gave' then p else u end, t, one));
    end if;
    m := coalesce((pg_temp.t(t)).message_id, (pg_temp.t(t)).source_message_id);
    if x.tools then
      r := concat(r, pg_temp.report(k1, t, 'progress', 'half'));
    end if;
    for i in 1..2 loop
      if x.said <> 'nothing' and x.early = (i = 1) then
        insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, reply_to_id)
        select ws, gen, 'agent', one, c.id, x.said::public.message_type, 'words', m from public.connectors c where c.agent_id = one;
      end if;
      -- The events say nothing here: only the task does.
      update public.delivery_events set state = 'replied' where agent_id = one and state <> 'replied';
      if i = 1 then
        case x.then_
          when 'has it' then null;
          when 'blocked' then r := concat(r, pg_temp.report(k1, t, 'blocked', 'why?', u::text));
          when 'sent back' then r := concat(r, pg_temp.report(k1, t, 'blocked', 'why?', u::text), pg_temp.decide(u, t, 'return'));
          when 'done' then r := concat(r, pg_temp.decide(u, t, 'done'));
          when 'moved' then r := concat(r, pg_temp.give(u, t, two));
          else
            update public.tasks set claimed_until = now() where id = t;
            update public.task_assignments set due_at = now() where task_id = t and state = 'open';
            perform public.hub_task_sweep();
            if x.then_ = 'ran out, done' then
              r := concat(r, pg_temp.decide(u, t, 'done'));
            end if;
        end case;
      end if;
    end loop;
    if r ~ 'ERROR' then
      bad := bad || format('%s %s', x, substring(r from 'ERROR.*'));
    end if;
    r := '';
    -- What a bot that uses the tools says is progress, while it has the task; it hands in with task_result.
    answered := case when x.said = 'task_result' then true when x.said = 'text' then not x.tools or (x.then_ = 'ran out' and not x.early) else false end;
    counts := exists (select 1 from private.task_work_people(one) w where w = p);
    if not answered and not counts then
      bad := bad || format('not counted: %s', x);
    elsif answered and counts and x.got = 'given' and not x.tools then
      bad := bad || format('still counted: %s', x);
    end if;
    if exists (select 1 from private.task_work_people(three)) then
      bad := bad || format('of a bot that has nothing: %s', x);
    end if;
    perform pg_temp.earlier(t, '25 hours');
    update public.tasks set state = 'done', claimed_until = null, reason = null, reason_enc = null, waiting_user_id = null, waiting_agent_id = null,
      reason_code = null, state_at = now() - interval '25 hours' where id = t;
    if exists (select 1 from private.task_work_people(one)) then
      bad := bad || format('a day later: %s', x);
    end if;
  end loop;
  perform pg_temp.ok('whose work a bot has, ' || n || ' ways', n > 250 and cardinality(bad) = 0, cardinality(bad) || ': ' || array_to_string(bad[1:25], chr(10)));

  -- Given by one, sent back by another, and handed in once in between: of both.
  p := gen_random_uuid();
  insert into auth.users (id, email, aud, role) values (p, 'whose-' || p || '@example.test', 'authenticated', 'authenticated');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');
  t := pg_temp.new(gen, u, 'more work');
  perform pg_temp.give(p, t, one);
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('handed in: nobody''s', not exists (select 1 from private.task_work_people(one)));
  perform pg_temp.decide(u, t, 'return');
  perform pg_temp.ok('sent back: of who gave it first too', (select array_agg(w order by w) from private.task_work_people(one) w) = (select array_agg(w order by w) from unnest(array[u, p]) w));
  perform pg_temp.give(u, t, two);
  perform pg_temp.give(u, t, one);
  perform pg_temp.ok('away and back again: still', exists (select 1 from private.task_work_people(one) w where w = p));
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('handed in at last: nobody''s, whatever it had not answered before', not exists (select 1 from private.task_work_people(one)));

  -- Given to another bot with its message as it was: of who did that.
  update public.workspace_members set role = 'admin' where workspace_id = ws and user_id = p;
  t := pg_temp.new(gen, u, 'work passed on');
  perform pg_temp.give(u, t, one);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (select max(id)::text from public.task_assignments where task_id = t), two::text);
  perform pg_temp.ok('passed on with hub_reassign_task: of who did that too', r !~ 'ERROR' and exists (select 1 from private.task_work_people(two) w where w = p), r);
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = p;
  perform pg_temp.decide(u, t, 'done');
  perform pg_temp.earlier(t, '25 hours');

  -- Whose words it has stays with it, whoever passed them on.
  t := pg_temp.new(gen, u, 'work with a note');
  perform pg_temp.give(p, t, one);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (select max(id)::text from public.task_assignments where task_id = t), two::text);
  perform pg_temp.ok('passed on by another: still of who wrote the message', r !~ 'ERROR' and (select array_agg(w order by w) from private.task_work_people(two) w) = (select array_agg(w order by w) from unnest(array[u, p]) w), r);
  perform pg_temp.decide(u, t, 'done');
  perform pg_temp.earlier(t, '25 hours');

  -- Two bots in one message, and the second claims the task when the first one's time is over.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (ws, gen, 'human', p, 'task_request', '@uno @dos go') returning id into m;
  select id into t from public.tasks where source_message_id = m;
  update public.tasks set claimed_until = now() where id = t;
  update public.task_assignments set due_at = now() where task_id = t and state = 'open';
  perform public.hub_task_sweep();
  r := pg_temp.claim(k2, t);
  perform pg_temp.ok('claimed from the same message: of who wrote it, and nobody unknown', r !~ 'ERROR' and (pg_temp.t(t)).agent_id = two and (select bool_or(w = p) and bool_and(w is not null) from private.task_work_people(two) w), r);
  perform pg_temp.decide(u, t, 'done');
  update public.delivery_events set state = 'replied' where state <> 'replied' and workspace_id = ws;
  perform pg_temp.earlier(t, '25 hours');
  update public.tasks set state_at = now() - interval '25 hours' where id = t;

  -- Two quiet days, and then it loses the task: for a day from then, whatever others do with it.
  bad := '{}';
  for x in select * from unnest(array['given', 'sent back', 'claimed', 'claimed again']) got, unnest(array['given', 'returned', 'done', 'expired', 'released']) lost loop
    t := pg_temp.new(gen, p, 'long work');
    if x.got <> 'claimed' then
      perform pg_temp.give(p, t, one);
    end if;
    if x.got = 'sent back' then
      perform pg_temp.answer(k1, one, t);
      perform pg_temp.decide(u, t, 'return');
    end if;
    if x.got = 'claimed again' then
      perform pg_temp.answer(k1, one, t);
      update public.agents set audience = 'owner' where id = one;
      perform pg_temp.decide(p, t, 'return');
      update public.agents set audience = 'members' where id = one;
    end if;
    if x.got like 'claimed%' then
      perform pg_temp.claim(k1, t);
    end if;
    if x.lost = 'returned' then
      perform pg_temp.report(k1, t, 'blocked', 'why?', u::text);
    end if;
    update public.delivery_events set state = 'replied' where agent_id = one and state <> 'replied';
    perform pg_temp.earlier(t, '2 days');
    case x.lost
      when 'given' then perform pg_temp.give(u, t, two);
      when 'returned' then
        update public.agents set audience = 'owner' where id = one;
        perform pg_temp.decide(p, t, 'return');
        update public.agents set audience = 'members' where id = one;
      when 'done' then perform pg_temp.decide(u, t, 'done');
      when 'expired' then
        update public.tasks set claimed_until = now() where id = t;
        update public.task_assignments set due_at = now() where task_id = t and state = 'open';
        perform public.hub_task_sweep();
      else
        update public.channel_members set permission = 'read' where channel_id = gen and agent_id = one;
        update public.channel_members set permission = 'post' where channel_id = gen and agent_id = one;
    end case;
    if (pg_temp.last(t)).kind <> x.lost then
      bad := bad || format('%s: it is %s', x, (pg_temp.last(t)).kind);
    end if;
    if not exists (select 1 from private.task_work_people(one) w where w = p) then
      bad := bad || format('%s: not counted', x);
    end if;
    if x.lost = 'given' then
      perform pg_temp.report(k2, t, 'review');
      if not exists (select 1 from private.task_work_people(one) w where w = p) then
        bad := bad || format('%s: not counted once the other bot has handed it in', x);
      end if;
    end if;
    perform pg_temp.earlier(t, '25 hours');
    update public.tasks set state_at = now() where id = t; -- something else about it changes
    if exists (select 1 from private.task_work_people(one)) then
      bad := bad || format('%s: a day later', x);
    end if;
    update public.delivery_events set state = 'replied' where state <> 'replied' and workspace_id = ws;
    update public.tasks set state_at = now() - interval '3 days' where id = t;
  end loop;
  perform pg_temp.ok('a task it lost after two quiet days, 20 ways', cardinality(bad) = 0, array_to_string(bad, chr(10)));
end;
$whose$;

-- 22. Late, handed on, and who it is of -----------------------------------------------------
do $late$
declare
  u uuid := gen_random_uuid(); -- owner
  p uuid := gen_random_uuid(); -- member
  q uuid := gen_random_uuid(); -- member
  z uuid := gen_random_uuid(); -- member whose account goes
  ws uuid; gen uuid; ids uuid[] := '{}'; ks text[] := '{}'; one uuid; two uuid; mine uuid; k1 text; k2 text; kmine text;
  m uuid; t uuid; r text; h text; row public.tasks; e public.task_events; n int;
begin
  insert into auth.users (id, email, aud, role) select i, 'late-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, p, q, z]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) select ws, i, 'member' from unnest(array[p, q, z]) i;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) select ws, gen, 'human', i, 'post' from unnest(array[p, q, z]) i;
  foreach h in array array['uno', 'dos', 'mine'] loop
    ks := ks || (public.hub_pair_token(public.hub_connect_create(u, ws, h, null, array[gen], '[]')->>'connect_code')->>'token');
    ids := ids || (select id from public.agents where workspace_id = ws and handle = h);
  end loop;
  select ks[1], ks[2], ks[3], ids[1], ids[2], ids[3] into k1, k2, kmine, one, two, mine;
  update public.agents set audience = 'members' where id in (one, two);
  update public.connectors set status = 'connected' where workspace_id = ws;

  -- An answer after the time was over, and nobody has it.
  t := (pg_temp.of(pg_temp.say(gen, p, '@uno, @dos water the plants', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  update public.tasks set claimed_until = now() where id = t;
  update public.task_assignments set due_at = now() where message_id = m;
  perform public.hub_task_sweep();
  perform pg_temp.answer(k2, two, t);
  perform pg_temp.ok('time over: the answer of a bot that never had it changes nothing', (pg_temp.t(t)).state = 'open');
  perform pg_temp.answer(k1, one, t);
  row := pg_temp.t(t); e := pg_temp.last(t);
  perform pg_temp.ok('... that of the bot that had it hands it in', row.state = 'review' and row.agent_id = one and row.handed_in = 'reply' and row.reason_code is null
    and row.assignment_id = (pg_temp.a(m, one)).id and (pg_temp.a(m, one)).state = 'done'
    and e.kind = 'handed_in' and e.from_state = 'open' and e.by_agent_id = one, row::text);
  perform pg_temp.ok('nobody takes it then', pg_temp.claim(k2, t) like 'ERROR 55000 task_taken: @uno %');
  r := pg_temp.decide(p, t, 'return');
  perform pg_temp.ok('and it can be sent back', (pg_temp.t(t)).state = 'doing' and (pg_temp.t(t)).agent_id = one, r);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.earlier(t, '25 hours');
  t := pg_temp.new(gen, p, 'claimed, then late');
  perform pg_temp.claim(k1, t);
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  m := (pg_temp.t(t)).source_message_id;
  r := pg_temp.hub('select public.hub_send_message(%L, %L, ''done'', null, null, ''text'')->>''message_id''', k1, gen::text);
  perform pg_temp.ok('something else it says does not', (pg_temp.t(t)).state = 'open');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, reply_to_id)
  select ws, gen, 'agent', one, c.id, 'text', 'done', m from public.connectors c where c.agent_id = one;
  perform pg_temp.ok('one it took by itself: its answer to the message hands it in', (pg_temp.t(t)).state = 'review' and (pg_temp.t(t)).agent_id = one);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.earlier(t, '25 hours');
  -- Sent back by a person to a bot that can't take it: an answer to the old message is no news.
  t := (pg_temp.of(pg_temp.say(gen, p, '@uno mow', 'task_request'))).id;
  perform pg_temp.answer(k1, one, t);
  update public.agents set audience = 'owner' where id = one;
  perform pg_temp.decide(p, t, 'return');
  update public.agents set audience = 'members' where id = one;
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('sent back and open: a second answer to what it had answered changes nothing', (pg_temp.t(t)).state = 'open');
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.earlier(t, '25 hours');
  t := (pg_temp.of(pg_temp.say(gen, p, '@uno mow the other side', 'task_request'))).id;
  update public.tasks set claimed_until = now() where id = t;
  update public.task_assignments set due_at = now() where task_id = t;
  perform public.hub_task_sweep();
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('late, and handed in', (pg_temp.t(t)).state = 'review');
  update public.agents set audience = 'owner' where id = one;
  perform pg_temp.decide(p, t, 'return');
  update public.agents set audience = 'members' where id = one;
  e := pg_temp.last(t);
  perform pg_temp.answer(k1, one, t);
  perform pg_temp.ok('... sent back since: a person decided, so another late answer changes nothing', (pg_temp.t(t)).state = 'open' and e.kind = 'returned' and (pg_temp.last(t)).id = e.id, e::text);
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.earlier(t, '25 hours');

  -- When the message failed, whichever transaction began first.
  t := (pg_temp.of(pg_temp.say(gen, p, '@uno rake', 'task_request'))).id;
  m := (pg_temp.t(t)).message_id;
  update public.tasks set state_at = now() + interval '1 second' where id = t;
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''model_auth_failed'', null)', k1, (pg_temp.ev(m, one)).id::text);
  perform pg_temp.ok('failed by a transaction that began before: the list says why', pg_temp.in_list(p, ws, t)->>'reason_code' = 'model_auth_failed');
  perform public.hub_task_sweep();
  perform pg_temp.ok('... and the task is open again', (pg_temp.t(t)).state = 'open' and (pg_temp.t(t)).reason_code = 'model_auth_failed');
  perform pg_temp.give(p, t, one);
  perform public.hub_task_sweep();
  perform pg_temp.ok('given again: the failure of the time before does not count', (pg_temp.t(t)).state = 'doing' and pg_temp.in_list(p, ws, t)->'reason_code' = 'null');
  perform pg_temp.answer(k1, one, t, 'task_result');
  perform pg_temp.decide(p, t, 'done');
  perform pg_temp.earlier(t, '25 hours');

  -- Handed on.
  perform pg_temp.ok('a bot with nothing of theirs may name a member', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  foreach h in array array['give', 'reassign'] loop
    t := pg_temp.new(gen, u, 'clean the pond');
    perform pg_temp.give(p, t, one);
    m := (pg_temp.t(t)).message_id;
    if h = 'give' then
      r := pg_temp.give(u, t, two);
    else
      r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
    end if;
    perform pg_temp.ok(h || ': the other bot has it', r not like 'ERROR%' and (pg_temp.t(t)).agent_id = two, r);
    r := pg_temp.ask(k1, gen, p);
    perform pg_temp.ok(h || ': who gave it to the first bot is not named by it', r like 'ERROR 22023%', r);
    perform pg_temp.ok(h || ': nor is it a matter of a third bot', pg_temp.ask(kmine, gen, p) not like 'ERROR%' and not private.holds_work_of_others(mine, u), pg_temp.ask(kmine, gen, p));
    if h = 'give' then -- by a message of u's; the other way it is still p's message
      perform pg_temp.ok('the bot that has it now may name them', pg_temp.ask(k2, gen, p) not like 'ERROR%', pg_temp.ask(k2, gen, p));
    end if;
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, reply_to_id)
    select ws, gen, 'agent', two, c.id, 'text', 'on it', m from public.connectors c where c.agent_id = two;
    perform pg_temp.ok(h || ': an answer of the other bot does not count for the first', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
    perform pg_temp.ok(h || ': and it speaks for nobody else yet', private.holds_work_of_others(one, u));
    perform pg_temp.earlier(t, '23 hours');
    perform pg_temp.ok(h || ': for a day', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
    perform pg_temp.earlier(t, '2 hours');
    perform pg_temp.ok(h || ': and not longer', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
    perform pg_temp.earlier(t, '-25 hours');
    perform pg_temp.hub('select public.hub_send_message(%L, null, ''here you are'', null, %L, ''text'')', k1, (pg_temp.ev(m, one)).id::text);
    perform pg_temp.ok(h || ': or until it answers', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
    perform pg_temp.decide(u, t, 'done');
    perform pg_temp.earlier(t, '25 hours');
  end loop;

  -- Who may hand on.
  t := pg_temp.new(gen, u, 'feed the ducks');
  perform pg_temp.give(p, t, one);
  m := (pg_temp.t(t)).message_id;
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('handing on a task that has a bot: the same people as in hub_task_give', r like 'ERROR 42501 task_not_yours:%'
    and pg_temp.give(p, t, two) like 'ERROR 42501 task_not_yours:%' and (pg_temp.t(t)).agent_id = one, r);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('who added it may', (pg_temp.t(t)).agent_id = two, r);
  m := pg_temp.say(gen, q, '@uno sweep', 'task_request');
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', q::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('who sent the task_request may', (pg_temp.of(m)).agent_id = two, r);
  m := pg_temp.before(pg_temp.say(gen, q, '@uno sweep again', 'task_request'));
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', q::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('one that is no task: as ever', (pg_temp.a(m, two)).state = 'open', r);
  t := pg_temp.new(gen, u, 'feed the geese');
  perform pg_temp.give(p, t, one);
  m := (pg_temp.t(t)).message_id;
  update public.tasks set claimed_until = now() where id = t;
  perform public.hub_task_sweep();
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('nobody has it: who may give it may', (pg_temp.t(t)).agent_id = two, r);

  -- Nobody knows whose it is.
  t := (pg_temp.j(pg_temp.add(z, pg_temp.say(gen, u, 'the words of the owner'), null, 'the words of someone else'))->>'task_id')::uuid;
  perform pg_temp.ok('a bot that listens to its owner does not take what a member added', pg_temp.claim(kmine, t) like 'ERROR 55000 bot_audience:%');
  m := pg_temp.say(gen, u, 'more words of the owner');
  row := pg_temp.of(m);
  perform pg_temp.add(u, m);
  row := pg_temp.of(m);
  update public.tasks set confirm_user_id = z where id = row.id;
  r := pg_temp.hub('select public.hub_task_edit(%L, %L, ''also words of someone else'')', z::text, row.id::text);
  delete from auth.users where id = z;
  perform pg_temp.ok('nobody known to have added it: neither', (pg_temp.t(t)).added_by_user_id is null and pg_temp.claim(kmine, t) like 'ERROR 55000 bot_audience:%'
    and pg_temp.in_bot_list(kmine, t)->>'claim_blocked' = 'bot_audience', pg_temp.claim(kmine, t));
  perform pg_temp.ok('nobody known to have written its title: neither', (pg_temp.t(row.id)).title_by_user_id is null and pg_temp.claim(kmine, row.id) like 'ERROR 55000 bot_audience:%', pg_temp.claim(kmine, row.id));
  perform pg_temp.ok('a bot that listens to all does', pg_temp.j(pg_temp.claim(k1, t))->>'agent_handle' = 'uno', pg_temp.claim(k1, t));
  r := pg_temp.ask(k1, gen, q);
  perform pg_temp.ok('... and names no member while it has it', r like 'ERROR 22023%', r);
  perform pg_temp.report(k1, t, 'review');
  r := pg_temp.give(u, t, mine);
  perform pg_temp.ok('its owner gives it to the bot: that is their word', (pg_temp.t(t)).agent_id = mine, r);

  -- A bot that may only read here.
  t := pg_temp.new(gen, p, 'write a line');
  perform pg_temp.claim(k2, t);
  perform pg_temp.report(k2, t, 'review', 'a line');
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  n := (pg_temp.last(t)).id;
  foreach h in array array['review', 'progress', 'blocked'] loop
    r := pg_temp.report(k2, t, h, 'one more line', case when h = 'blocked' then 'uno' end);
    perform pg_temp.ok('it may only read: no words by a report (' || h || ')', r like 'ERROR 55000 not_in_channel:%' and (pg_temp.last(t)).id = n, r);
  end loop;
  perform pg_temp.ok('nor a report without', pg_temp.report(k2, t, 'review') like 'ERROR 55000 not_in_channel:%');
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = two;
  t := (pg_temp.of(pg_temp.say(gen, p, '@dos write', 'task_request'))).id;
  perform pg_temp.answer(k2, two, t);
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  r := pg_temp.report(k2, t, 'review', 'words');
  perform pg_temp.ok('nor on top of an answer', r like 'ERROR 55000 not_in_channel:%' and (pg_temp.t(t)).handed_in = 'reply', r);
  -- Someone has the task in use, so it has not been taken from the bot yet.
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = two;
  t := pg_temp.new(gen, p, 'write two lines');
  perform pg_temp.claim(k2, t);
  set constraints public.tasks_bot_left deferred;
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = two;
  n := (pg_temp.last(t)).id;
  perform pg_temp.ok('nor while it still has the task', pg_temp.report(k2, t, 'progress', 'x') like 'ERROR 55000 not_in_channel:%'
    and pg_temp.report(k2, t, 'progress') like 'ERROR 55000 not_in_channel:%' and pg_temp.claim(k2, t) like 'ERROR 55000 not_in_channel:%' and (pg_temp.last(t)).id = n);
  set constraints public.tasks_bot_left immediate;
  perform pg_temp.ok('which then is open', (pg_temp.t(t)).state = 'open' and (pg_temp.t(t)).reason_code = 'not_in_channel');
end;
$late$;

-- A task that is not on the list, handed on: the same rules.
do $unlisted$
declare
  u uuid := gen_random_uuid();  -- owner
  v uuid := gen_random_uuid();  -- admin
  p uuid := gen_random_uuid();  -- member
  q uuid := gen_random_uuid();  -- member
  rd uuid := gen_random_uuid(); -- member, only reads there
  o uuid := gen_random_uuid();  -- member, not in the channel
  x uuid := gen_random_uuid();  -- of no workspace of theirs
  ws uuid; gen uuid; ids uuid[] := '{}'; ks text[] := '{}'; one uuid; two uuid; three uuid; k1 text; k2 text; k3 text; kmine text;
  m uuid; who uuid; r text; h text;
begin
  insert into auth.users (id, email, aud, role) select i, 'unlisted-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, rd, o, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member'), (ws, rd, 'member'), (ws, o, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  values (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post'), (ws, gen, 'human', rd, 'read');
  foreach h in array array['uno', 'dos', 'tres', 'mine'] loop
    ks := ks || (public.hub_pair_token(public.hub_connect_create(u, ws, h, null, array[gen], '[]')->>'connect_code')->>'token');
    ids := ids || (select id from public.agents where workspace_id = ws and handle = h);
  end loop;
  select ks[1], ks[2], ks[3], ks[4], ids[1], ids[2], ids[3] into k1, k2, k3, kmine, one, two, three;
  update public.agents set audience = 'members' where workspace_id = ws;
  update public.connectors set status = 'connected' where workspace_id = ws;

  foreach h in array array['the owner', 'who gave it', 'the owner, in a thread'] loop
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, thread_root_id)
    values (ws, gen, 'human', p, 'task_request', '@uno mend the gate', case when h like '%thread' then pg_temp.say(gen, q, 'the garden') end) returning id into m;
    perform pg_temp.before(m);
    r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', (case when h like 'the owner%' then u else p end)::text, (pg_temp.a(m, one)).id::text, two::text);
    perform pg_temp.ok('not on the list, handed on by ' || h || ': the other bot has it', (pg_temp.a(m, two)).state = 'open' and (pg_temp.of(m)).id is null, r);
    r := pg_temp.ask(k1, gen, p);
    perform pg_temp.ok('... who gave it is not named by the first bot', r like 'ERROR 22023%', r);
    perform pg_temp.ok('... nor by the one that has it', pg_temp.ask(k2, gen, p) like 'ERROR 22023%');
    perform pg_temp.ok('... by a third bot they are', pg_temp.ask(kmine, gen, p) not like 'ERROR%', pg_temp.ask(kmine, gen, p));
    perform pg_temp.ok('... and the first one may name another member, or nobody', pg_temp.ask(k1, gen, q) not like 'ERROR%'
      and pg_temp.hub('select public.hub_request_approval(%L, null, %L, null, ''may I'', null, null, null)', k1, gen::text) not like 'ERROR%', pg_temp.ask(k1, gen, q));
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, reply_to_id)
    select ws, gen, 'agent', c.agent_id, c.id, x.type::public.message_type, 'on it', m
      from public.connectors c join (values (two, 'text'), (one, 'status')) x (bot, type) on x.bot = c.agent_id;
    perform pg_temp.ok('... an answer of the other bot does not count for it, nor does its own status', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
    update public.task_assignments set closed_at = now() - interval '23 hours' where message_id = m and agent_id = one;
    perform pg_temp.ok('... for a day', pg_temp.ask(k1, gen, p) like 'ERROR 22023%');
    update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m and agent_id = one;
    perform pg_temp.ok('... and not longer', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
    update public.task_assignments set closed_at = now() where message_id = m and agent_id = one;
    perform pg_temp.hub('select public.hub_send_message(%L, null, ''here you are'', null, %L, ''text'')', k1, (pg_temp.ev(m, one)).id::text);
    perform pg_temp.ok('... or until it answers', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
    perform pg_temp.hub('select public.hub_send_message(%L, null, ''done'', null, %L, ''task_result'')', k2, (pg_temp.ev(m, two)).id::text);
  end loop;
  -- Handed on and then put on the list, or on it from the start; and then deleted.
  foreach h in array array['added later', 'on the list'] loop
    m := pg_temp.say(gen, p, '@uno mend the shed', 'task_request');
    if h = 'added later' then perform pg_temp.before(m); end if;
    perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
    if h = 'added later' then perform pg_temp.add(u, m); end if;
    perform pg_temp.ok(h || ': it is on the list, and the other bot has it', (pg_temp.of(m)).agent_id = two, (pg_temp.of(m))::text);
    perform pg_temp.ok('... neither bot names who gave it', pg_temp.ask(k1, gen, p) like 'ERROR 22023%' and pg_temp.ask(k2, gen, p) like 'ERROR 22023%', pg_temp.ask(k1, gen, p));
    r := pg_temp.hub('select public.hub_task_delete(%L, %L)', u::text, (pg_temp.of(m)).id::text);
    perform pg_temp.ok('... nor once it is deleted', (pg_temp.of(m)).id is null and pg_temp.ask(k1, gen, p) like 'ERROR 22023%' and pg_temp.ask(k2, gen, p) like 'ERROR 22023%', r);
    perform pg_temp.ok('... nobody hands it on then', pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, two)).id::text, three::text) like 'ERROR 55000%');
    update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m;
    update private.deleted_tasks set deleted_at = now() - interval '25 hours' where source_message_id = m;
    perform pg_temp.ok('... for a day', pg_temp.ask(k1, gen, p) not like 'ERROR%' and pg_temp.ask(k2, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p) || pg_temp.ask(k2, gen, p));
  end loop;
  -- Who handed it to a bot counts as who gave it does, also when they are no admin any more.
  m := pg_temp.before(pg_temp.say(gen, u, '@uno mend the roof', 'task_request'));
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', v::text, (pg_temp.a(m, one)).id::text, two::text);
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = v;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', v, 'post') on conflict do nothing;
  perform pg_temp.ok('who handed it to a bot is not named by that one', r not like 'ERROR%' and pg_temp.ask(k2, gen, v) like 'ERROR 22023%', r || pg_temp.ask(k2, gen, v));
  perform pg_temp.ok('... by the one it was taken from they are', pg_temp.ask(k1, gen, v) not like 'ERROR%', pg_temp.ask(k1, gen, v));
  perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, two)).id::text, three::text);
  perform pg_temp.ok('... nor once it is handed on again', pg_temp.ask(k2, gen, v) like 'ERROR 22023%', pg_temp.ask(k2, gen, v));
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''done'', null, %L, ''task_result'')', k3, (pg_temp.ev(m, three)).id::text);
  update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m;
  delete from public.channel_members where channel_id = gen and user_id = v;
  update public.workspace_members set role = 'admin' where workspace_id = ws and user_id = v;
  -- A bot that says it failed still has the task: until it answers, or it goes to another one.
  m := pg_temp.before(pg_temp.say(gen, p, '@uno mend the pump', 'task_request'));
  r := pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''other'', null)', k1, (pg_temp.ev(m, one)).id::text);
  perform pg_temp.ok('not on the list, the bot says it failed: it still has it', (pg_temp.ev(m, one)).state = 'failed' and (pg_temp.a(m, one)).state = 'open', r);
  foreach h in array array['open', 'timeout', 'plan_paused'] loop
    update public.task_assignments set state = h, created_at = now() - interval '3 days', due_at = now() - interval '2 days' where message_id = m and agent_id = one;
    perform pg_temp.ok('... who gave it is not named by it, also days later (' || h || ')', pg_temp.ask(k1, gen, p) like 'ERROR 22023%', pg_temp.ask(k1, gen, p));
  end loop;
  perform pg_temp.ok('... another member is', pg_temp.ask(k1, gen, q) not like 'ERROR%', pg_temp.ask(k1, gen, q));
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''here you are'', null, %L, ''text'')', k1, (pg_temp.ev(m, one)).id::text);
  perform pg_temp.ok('... and who gave it, once it answers', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  m := pg_temp.before(pg_temp.say(gen, u, '@uno mend the well', 'task_request'));
  perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', v::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''other'', null)', k2, (pg_temp.ev(m, two)).id::text);
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = v;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', v, 'post') on conflict do nothing;
  perform pg_temp.ok('handed to a bot that says it failed: who handed it on is not named by it', (pg_temp.ev(m, two)).state = 'failed' and (pg_temp.a(m, two)).state = 'open'
    and pg_temp.ask(k2, gen, v) like 'ERROR 22023%', pg_temp.ask(k2, gen, v));
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''here you are'', null, %L, ''text'')', k2, (pg_temp.ev(m, two)).id::text);
  perform pg_temp.ok('... until it answers', pg_temp.ask(k2, gen, v) not like 'ERROR%', pg_temp.ask(k2, gen, v));
  update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m;
  delete from public.channel_members where channel_id = gen and user_id = v;
  update public.workspace_members set role = 'admin' where workspace_id = ws and user_id = v;
  -- A bot the message never reached has nothing of it.
  update public.agents set audience = 'owner' where id = one;
  m := pg_temp.before(pg_temp.say(gen, p, '@uno mend the wall', 'task_request'));
  update public.agents set audience = 'members' where id = one;
  perform pg_temp.ok('a bot that was not woken may name who wrote it', (pg_temp.a(m, one)).state = 'open' and (pg_temp.ev(m, one)).id is null
    and pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
  -- Its message ran out of time, and then the task went to another bot: for a day from then.
  foreach h in array array['not on the list', 'on the list'] loop
    m := pg_temp.say(gen, p, '@uno mend the door', 'task_request');
    if h = 'not on the list' then perform pg_temp.before(m); end if;
    update public.delivery_events set state = 'timeout' where message_id = m and agent_id = one;
    perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
    perform pg_temp.ok(h || ', out of time and handed on: who gave it is not named', (pg_temp.ev(m, one)).state = 'timeout' and (pg_temp.a(m, one)).state = 'reassigned'
      and pg_temp.ask(k1, gen, p) like 'ERROR 22023%', pg_temp.ask(k1, gen, p));
    update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m and agent_id = one;
    perform pg_temp.ok('... for a day', pg_temp.ask(k1, gen, p) not like 'ERROR%', pg_temp.ask(k1, gen, p));
    r := pg_temp.hub('select public.hub_request_approval(%L, null, null, %L, ''may I'', array[%L]::uuid[], null, null)', k1, (pg_temp.ev(m, one)).id::text, p::text);
    perform pg_temp.ok('... but not when it asks about that message', r like 'ERROR 22023%', r);
    perform pg_temp.hub('select public.hub_send_message(%L, null, ''done'', null, %L, ''task_result'')', k2, (pg_temp.ev(m, two)).id::text);
  end loop;
  -- On the list, handed on, claimed again and handed in without an answer: what the list says counts.
  m := pg_temp.say(gen, p, '@uno mend the lamp', 'task_request');
  perform pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', u::text, (pg_temp.a(m, one)).id::text, two::text);
  update public.agents set audience = 'owner' where id = two;
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''here you are'', null, %L, ''text'')', k2, (pg_temp.ev(m, two)).id::text);
  perform pg_temp.decide(p, (pg_temp.of(m)).id, 'return');
  update public.agents set audience = 'members' where id = two;
  r := pg_temp.claim(k1, (pg_temp.of(m)).id);
  perform pg_temp.ok('on the list, handed on and claimed again: who gave it is not named', (pg_temp.of(m)).agent_id = one and pg_temp.ask(k1, gen, p) like 'ERROR 22023%', r);
  r := pg_temp.report(k1, (pg_temp.of(m)).id, 'review');
  perform pg_temp.ok('... once it is handed in they are', (pg_temp.of(m)).state = 'review' and (pg_temp.a(m, one)).state = 'reassigned' and (pg_temp.a(m, one)).task_id is not null
    and pg_temp.ask(k1, gen, p) not like 'ERROR%', r || pg_temp.ask(k1, gen, p));
  r := pg_temp.hub('select public.hub_task_delete(%L, %L)', u::text, (pg_temp.of(m)).id::text);
  update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m and agent_id = one;
  perform pg_temp.ok('... and a day after it was handed on, also when it was deleted', (pg_temp.of(m)).id is null and pg_temp.ask(k1, gen, p) not like 'ERROR%', r || pg_temp.ask(k1, gen, p));
  -- On the list, and it failed: the list says how long it counts.
  m := pg_temp.say(gen, p, '@uno mend the clock', 'task_request');
  perform pg_temp.hub('select public.hub_report_status(%L, %L, ''failed'', ''other'', null)', k1, (pg_temp.ev(m, one)).id::text);
  perform public.hub_task_sweep();
  perform pg_temp.ok('on the list, the bot says it failed: the task has no bot, and who gave it is not named', (pg_temp.of(m)).state = 'open' and (pg_temp.of(m)).agent_id is null
    and pg_temp.ask(k1, gen, p) like 'ERROR 22023%', (pg_temp.of(m))::text || pg_temp.ask(k1, gen, p));
  perform pg_temp.earlier((pg_temp.of(m)).id, interval '25 hours');
  perform pg_temp.ok('... for a day', (pg_temp.a(m, one)).state in ('open', 'timeout') and pg_temp.ask(k1, gen, p) not like 'ERROR%', (pg_temp.a(m, one))::text || pg_temp.ask(k1, gen, p));
  -- And who may hand it on: who gave it and can post there, an owner or admin.
  m := pg_temp.before(pg_temp.say(gen, p, '@uno mend the fence', 'task_request'));
  foreach who in array array[q, rd, o, x] loop
    r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', who::text, (pg_temp.a(m, one)).id::text, two::text);
    perform pg_temp.ok('not on the list: nobody else hands it on', r like 'ERROR 42501%', r);
  end loop;
  update public.channel_members set permission = 'read' where channel_id = gen and user_id = p;
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('... nor who gave it, while they only read there', r like 'ERROR 42501%' and (pg_temp.a(m, one)).state = 'open' and (pg_temp.a(m, two)).id is null, r);
  update public.channel_members set permission = 'post' where channel_id = gen and user_id = p;
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', v::text, (pg_temp.a(m, one)).id::text, two::text);
  perform pg_temp.ok('... an admin does', (pg_temp.a(m, two)).state = 'open', r);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', q::text, (pg_temp.a(m, two)).id::text, three::text);
  perform pg_temp.ok('... still nobody else', r like 'ERROR 42501%', r);
  r := pg_temp.hub('select public.hub_reassign_task(%L, %s, %L, null)', p::text, (pg_temp.a(m, two)).id::text, three::text);
  perform pg_temp.ok('... and who gave it again', (pg_temp.a(m, three)).state = 'open', r);
  perform pg_temp.hub('select public.hub_send_message(%L, null, ''done'', null, %L, ''task_result'')', k3, (pg_temp.ev(m, three)).id::text);
  update public.task_assignments set closed_at = now() - interval '25 hours' where message_id = m;
end
$unlisted$;

do $$
declare
  bad text;
begin
  select string_agg(name || coalesce(E'\n      got: ' || left(got, 400), ''), E'\n  - ' order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % tasks checks failed:\n  - %', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice '% tasks checks passed', (select count(*) from results);
end;
$$;
rollback;
