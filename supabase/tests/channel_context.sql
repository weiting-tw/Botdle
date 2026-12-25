-- Checks for the channel_context migration. Run as the database owner on a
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
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (p_ws, p_ch, 'human', p_user, p_body) returning id;
$$;
-- The event of a message, as the bot's connector gets it.
create function pg_temp.event(p_tok text, p_msg uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') e where e->'message'->>'id' = p_msg::text;
$$;
create function pg_temp.bot(p_roster jsonb, p_handle text) returns jsonb language sql as $$
  select b from jsonb_array_elements(p_roster) b where b->>'handle' = p_handle;
$$;
create function pg_temp.brief(p_user uuid, p_ch uuid, p_brief jsonb, p_version int default null) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_set_channel_brief(%L, %L, %L, %L)', p_user, p_ch, p_brief, p_version));
$$;
create function pg_temp.duty(p_user uuid, p_agent uuid, p_ch uuid, p_duty text) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_set_bot_duty(%L, %L, %L, %L)', p_user, p_agent, p_ch, p_duty));
$$;
create function pg_temp.act_as(p_user uuid, p_client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member of ws, admin of the channel `side`
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; gen uuid; side uuid; secret uuid; mine uuid;
  one uuid; two uuid; three uuid; far uuid; idle uuid;
  t_one text; t_two text; t_three text; t_far text;
  msg uuid; ev jsonb; ctx jsonb; r jsonb; b jsonb; got text; n int; k uuid;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select i, 'context-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'secret', u, 'private') returning id into secret;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, side, 'human', p, 'admin');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');

  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(v, ws, 'two', 'Two', array[gen], '[]')->>'connect_code')->>'token';
  t_three := public.hub_pair_token(public.hub_connect_create(u, ws, 'three', 'Three', array[gen], '["mcp"]')->>'connect_code')->>'token';
  t_far := public.hub_pair_token(public.hub_connect_create(u, ws, 'far', 'Far', array[side], '[]')->>'connect_code')->>'token';
  perform public.hub_connect_create(u, ws, 'idle', 'Idle', array[gen], '[]');
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into three from public.agents where workspace_id = ws and handle = 'three';
  select id into far from public.agents where workspace_id = ws and handle = 'far';
  select id into idle from public.agents where workspace_id = ws and handle = 'idle';
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (ws, gen, 'agent', idle) on conflict do nothing;
  update public.agents set audience = 'members' where workspace_id = ws;   -- u wakes v's bot, and bots each other

  -- 1. Who may write a brief ------------------------------------------------
  msg := pg_temp.say(ws, gen, u, '@one before any brief');
  ev := pg_temp.event(t_one, msg);
  checks := checks + 1;
  if not ev ? 'channel_context' or jsonb_typeof(ev->'channel_context') <> 'null' then
    failures := failures || ('without a brief the event says null: ' || coalesce(ev->>'channel_context', '(no key)')); end if;
  checks := checks + 1;
  if pg_temp.brief(p, gen, '{"goal": "mine"}') not like '42501%' then
    failures := failures || 'a member must not write a brief'::text; end if;
  checks := checks + 1;
  if pg_temp.brief(p, side, '{"goal": "mine"}') not like '42501%' then
    failures := failures || 'a channel admin who is only a workspace member must not either'::text; end if;
  checks := checks + 1;
  if pg_temp.brief(x, gen, '{"goal": "mine"}') not like '42501%' then
    failures := failures || 'an outsider must not write a brief'::text; end if;
  checks := checks + 1;
  if pg_temp.brief(null, gen, '{"goal": "mine"}') not like '42501%' then
    failures := failures || 'nobody must not write a brief'::text; end if;
  checks := checks + 1;
  if pg_temp.brief(u, gen_random_uuid(), '{}') not like 'P0002%' then
    failures := failures || 'an unknown channel must get P0002'::text; end if;
  checks := checks + 1;
  if exists (select 1 from public.channel_briefs where workspace_id = ws) then
    failures := failures || 'a refused call wrote a brief'::text; end if;

  -- Limits: at them, over them, and what is no text.
  foreach r in array array['{"f": "goal", "n": 500}', '{"f": "scope", "n": 1000}', '{"f": "done_when", "n": 1000}', '{"f": "notes", "n": 2000}']::jsonb[] loop
    checks := checks + 1;
    got := pg_temp.brief(u, side, jsonb_build_object(r->>'f', repeat('字', (r->>'n')::int + 1)));
    if got not like '22023 ' || (r->>'f') || '%' || (r->>'n') || '%' then failures := failures || ('over the limit: ' || got); end if;
    checks := checks + 1;
    got := pg_temp.brief(u, side, jsonb_build_object(r->>'f', repeat('字', (r->>'n')::int)));
    if got <> 'ok' then failures := failures || ('at the limit: ' || got); end if;
  end loop;
  foreach got in array array['{"rules": "x"}', '{"goal": {"a": 1}}', '[]', 'null'] loop
    checks := checks + 1;
    if pg_temp.brief(u, gen, got::jsonb) not like '22023%' then failures := failures || ('must be refused: ' || got); end if;
  end loop;

  -- 2. Versions, author, audit ----------------------------------------------
  r := public.hub_set_channel_brief(u, gen, '{"goal": " Ship the page ", "scope": "Web only", "done_when": "It is live", "notes": "Ask @two"}', 0);
  ctx := r->'channel_context';
  checks := checks + 1;
  if ctx->>'version' <> '1' or ctx->>'goal' <> 'Ship the page' or ctx->'is_instruction' <> 'false'
     or ctx->'author'->>'user_id' <> u::text or ctx->'author'->>'role' <> 'owner' or ctx->>'updated_at' is null then
    failures := failures || ('the first version: ' || ctx::text); end if;
  checks := checks + 1;
  r := public.hub_set_channel_brief(v, gen, '{"goal": "Ship the page", "scope": "Web only", "done_when": "It is live", "notes": "Ask @two"}');
  if r->'changed' <> '[]' or r->'channel_context' <> ctx then
    failures := failures || ('saving the same text makes no version: ' || r::text); end if;
  checks := checks + 1;
  r := public.hub_set_channel_brief(v, gen, '{"goal": "Ship the page", "scope": "Web and phone", "done_when": "It is live"}', 1);
  if r->'changed' <> '["scope", "notes"]' or r->'channel_context'->>'version' <> '2' or r->'channel_context'->>'notes' <> ''
     or r->'channel_context'->'author'->>'role' <> 'admin' then
    failures := failures || ('an admin''s change: ' || r::text); end if;
  checks := checks + 1;
  if pg_temp.brief(u, gen, '{"goal": "stale"}', 1) not like '55000%version 2%' then
    failures := failures || 'a change made on an old version must be refused'::text; end if;
  checks := checks + 1;
  if (select jsonb_agg(jsonb_build_array(l.actor_user_id, l.detail->'version', l.detail->'changed', l.detail->'scope') order by l.id)
        from public.audit_log l where l.action = 'channel.brief_changed' and l.target_id = gen::text)
     is distinct from jsonb_build_array(jsonb_build_array(u, 1, '["goal", "scope", "done_when", "notes"]'::jsonb, 'Web only'),
                                        jsonb_build_array(v, 2, '["scope", "notes"]'::jsonb, 'Web and phone')) then
    failures := failures || 'each change, and only those, must be in the audit log'::text; end if;

  -- 3. Straight to the tables: read with the channel, never write -----------
  perform public.hub_set_channel_brief(u, secret, '{"goal": "hush"}');
  perform pg_temp.act_as(v);
  set local role authenticated;
  foreach got in array array[
    format('insert into public.channel_briefs (channel_id, workspace_id, version) values (%L, %L, 1)', side, ws),
    'update public.channel_briefs set goal = ''x''', 'delete from public.channel_briefs',
    format('select public.hub_set_channel_brief(%L, %L, ''{}'')', u, gen),
    format('select public.hub_set_bot_duty(%L, %L, null, ''x'')', u, one),
    'update public.agents set duty = ''x''', 'update public.channel_members set duty = ''x''',
    format('insert into public.agents (workspace_id, handle, display_name, created_by, duty) values (%L, ''n'', ''n'', %L, ''x'')', ws, v),
    format('insert into public.channel_members (workspace_id, channel_id, kind, agent_id, added_by, duty) values (%L, %L, ''agent'', %L, %L, ''x'')', ws, side, two, v),
    'update public.messages set task_goal = ''x''',
    format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_enc) values (%L, %L, ''human'', %L, ''task_request'', ''x'', ''\x00'')', ws, gen, v)] loop
    checks := checks + 1;
    if pg_temp.outcome(got) not like '42501%' then failures := failures || ('an admin must not: ' || got); end if;
  end loop;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.agents (workspace_id, handle, display_name, created_by) values (%L, ''n'', ''n'', %L)', ws, v)) <> 'ok' then
    failures := failures || 'an ordinary bot can still be added'::text; end if;
  perform pg_temp.act_as(p);
  checks := checks + 1;
  if (select count(*) from public.channel_briefs where channel_id = gen) <> 1 or (select count(*) from public.channel_briefs where channel_id = secret) <> 0 then
    failures := failures || 'a member reads the briefs of the channels they can read, and only those'::text; end if;
  checks := checks + 1;
  if jsonb_array_length(public.channel_roster(gen)) < 4 or pg_temp.outcome(format('select public.channel_roster(%L)', secret)) not like 'P0002%' then
    failures := failures || 'the roster goes with the channel too'::text; end if;
  -- Whoever made a private channel reads its row only in the transaction that
  -- made it (channels_select), and after leaving nothing of it.
  reset role;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'mine', p, 'private') returning id into mine;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, mine, 'human', p, 'post')
    on conflict do nothing;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, mine, 'agent', one, 'post');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
  values (ws, mine, 'human', u, 'task_request', '@one hidden plan') returning id into msg;
  got := pg_temp.brief(u, mine, '{"goal": "hidden goal"}');
  perform pg_temp.act_as(p);
  set local role authenticated;
  checks := checks + 1;
  if public.channel_roster(mine)::text not like '%hidden plan%' then failures := failures || 'whoever is in a private channel reads its roster'::text; end if;
  reset role;
  delete from public.channel_members where channel_id = mine and user_id = p;
  update public.channels set created_at = now() - interval '1 minute' where id = mine;   -- now() stands still here
  set local role authenticated;
  checks := checks + 1;
  if (select count(*) from public.channels where id = mine) <> 0 or pg_temp.outcome(format('select public.channel_roster(%L)', mine)) not like 'P0002%'
     or exists (select 1 from public.channel_briefs where channel_id = mine) or exists (select 1 from public.messages where channel_id = mine)
     or exists (select 1 from public.channel_members where channel_id = mine)
     or public.task_spec(jsonb_populate_record(null::public.messages, jsonb_build_object('id', msg))) is not null then
    failures := failures || 'the maker of a private channel reads nothing of it after leaving'::text; end if;
  reset role;
  -- A bot taken out of a channel still gets the message that was waiting for it,
  -- without what the channel says now.
  msg := pg_temp.say(ws, mine, u, '@one before');
  delete from public.channel_members where channel_id = mine and agent_id = one;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, mine, 'agent', two, 'post');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (ws, mine, 'human', u, 'task_request', '@two written after');
  ev := pg_temp.event(t_one, msg);
  checks := checks + 1;
  if ev is null or ev->'channel_context' <> 'null' or ev->'channel'->'bots' <> '[]' then
    failures := failures || ('a bot that is out of the channel gets neither brief nor roster: ' || coalesce(ev::text, 'no event')); end if;
  delete from public.channels where id = mine;
  perform pg_temp.act_as(u, 'some-agent');
  set local role authenticated;
  checks := checks + 1;
  if (select count(*) from public.channel_briefs) <> 0 or pg_temp.outcome(format('select public.channel_roster(%L)', gen)) not like 'P0002%' then
    failures := failures || 'an OAuth client must read neither'::text; end if;
  reset role;

  -- 4. What bots are given ----------------------------------------------------
  msg := pg_temp.say(ws, gen, u, '@one hello');
  ev := pg_temp.event(t_one, msg);
  checks := checks + 1;
  if ev->'channel_context' is distinct from private.channel_context(gen) or ev->'channel_context'->>'version' <> '2' then
    failures := failures || ('hub_poll must carry the brief: ' || coalesce(ev->>'channel_context', '(none)')); end if;
  checks := checks + 1;
  if ev->'message'->>'body' <> '@one hello' or ev->'channel'->>'topic' like '%Ship%' then
    failures := failures || 'the brief must not be in the message'::text; end if;
  checks := checks + 1;
  -- What the connector and the api function from before read.
  if not (ev ?& array['event_id', 'seq', 'attempt', 'leased_until', 'channel', 'you', 'recent', 'session_id', 'origin', 'message'])
     or not (ev->'channel' ?& array['id', 'name', 'topic', 'hop_limit', 'bots'])
     or not (pg_temp.bot(ev->'channel'->'bots', 'two') ?& array['handle', 'display_name', 'you', 'online'])
     or not (pg_temp.bot(ev->'channel'->'bots', 'one')->>'you')::boolean or (pg_temp.bot(ev->'channel'->'bots', 'two')->>'you')::boolean then
    failures := failures || ('no key from before may be missing: ' || ev::text); end if;
  r := (select c from jsonb_array_elements(public.hub_bot_channels(t_one)->'channels') c where c->>'name' = 'general');
  checks := checks + 1;
  if r->'channel_context' is distinct from private.channel_context(gen) or r->'bots' <> '["echo", "idle", "three", "two"]'
     or jsonb_array_length(r->'roster') <> 5 then
    failures := failures || ('hub_bot_channels: brief, roster, and bots as before: ' || r::text); end if;
  checks := checks + 1;
  if public.hub_set_channel_brief(u, gen, '{}')->'channel_context'->>'version' <> '3'
     or pg_temp.event(t_one, pg_temp.say(ws, gen, u, '@one emptied'))->'channel_context'->>'goal' <> '' then
    failures := failures || 'an emptied brief must reach the bot as a new, empty version'::text; end if;

  -- 5. Duties -----------------------------------------------------------------
  checks := checks + 1;
  if pg_temp.duty(v, one, null, 'mine now') not like '42501%' or pg_temp.duty(p, one, null, 'x') not like '42501%'
     or pg_temp.duty(u, two, null, 'x') not like '42501%' then
    failures := failures || 'only the owner of a bot sets its default duty, not even the workspace owner'::text; end if;
  checks := checks + 1;
  if pg_temp.duty(p, one, side, 'x') not like '42501%' or pg_temp.duty(x, one, gen, 'x') not like '42501%' then
    failures := failures || 'only a workspace owner or admin sets one for a channel'::text; end if;
  checks := checks + 1;
  if pg_temp.duty(u, far, gen, 'x') not like 'P0002%' or pg_temp.duty(u, one, null, repeat('x', 121)) not like '22023%' then
    failures := failures || 'not for a bot outside the channel, and at most 120 characters'::text; end if;
  perform public.hub_set_bot_duty(u, one, null, E' looks things\n up ');
  perform public.hub_set_bot_duty(v, one, gen, 'writes the page');
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->'duty' <> '{"text": "writes the page", "set_by": "workspace", "is_verified": false}'
     or pg_temp.bot(private.channel_roster(side), 'one')->'duty' <> '{"text": "looks things up", "set_by": "bot_owner", "is_verified": false}' then
    failures := failures || ('the channel''s duty counts there, the default elsewhere: ' || private.channel_roster(gen)::text); end if;
  perform public.hub_set_bot_duty(v, one, gen, ' ');
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->'duty'->>'text' <> 'looks things up' then
    failures := failures || 'taking the channel''s away brings the default back'::text; end if;
  checks := checks + 1;
  if (select count(*) from public.audit_log where action = 'agent.duty_changed' and target_id = one::text) <> 3 then
    failures := failures || 'each change of a duty must be in the audit log'::text; end if;
  -- Whoever added the bot has left: it is the workspace owner's.
  checks := checks + 1;
  if private.bot_owner(two) <> v then failures := failures || 'the owner is who added the bot'::text; end if;
  delete from public.workspace_members where workspace_id = ws and user_id = v;
  checks := checks + 1;
  if private.bot_owner(two) <> u or pg_temp.duty(v, two, null, 'x') not like '42501%' then
    failures := failures || 'someone who left the workspace owns no bot in it'::text; end if;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin');

  -- 6. The roster: what the hub knows -----------------------------------------
  perform public.hub_set_human_only(u, one, true);
  b := pg_temp.bot(private.channel_roster(gen, two), 'one');
  checks := checks + 1;
  if b->'owner'->>'user_id' <> u::text or b->'owner'->>'role' <> 'owner' or not (b->>'human_only')::boolean or (b->>'you')::boolean
     or (b->>'last_seen_at')::timestamptz is distinct from now() or b->'connection'->>'kind' <> 'connector' or b->'connection'->>'replies' <> 'at_once' then
    failures := failures || ('a bot with a running connector: ' || b::text); end if;
  perform public.hub_set_human_only(u, one, false);
  update public.connectors set observed_poll_interval_seconds = 900 where agent_id = one;
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->'connection' <> '{"kind": "connector", "replies": "when_it_checks", "checks_every_seconds": 900}' then
    failures := failures || 'one that checks every 15 minutes'::text; end if;
  update public.connectors set version = 'my-cloud-job/1' where agent_id = one;
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->'connection'->>'kind' <> 'schedule' then failures := failures || 'one that comes by itself'::text; end if;
  update public.connectors set version = 'botdle-py/0.6.0', observed_poll_interval_seconds = 25 where agent_id = one;

  perform public.hub_poll(t_three, 0, 1, true);
  checks := checks + 1;
  b := pg_temp.bot(private.channel_roster(gen), 'three');
  if b->'connection'->>'kind' <> 'mcp' or b->'connection'->>'replies' <> 'when_it_runs' then failures := failures || ('an MCP bot: ' || b::text); end if;
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, channel_id, url, secret_id, verified_at, expires_at)
  select 'sub-' || c.id, c.id, 'mention.created', '{}', side, 'https://example.test/', gen_random_uuid(), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = three;
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'three')->'connection'->>'kind' <> 'mcp' then
    failures := failures || 'a webhook for another channel does not count'::text; end if;
  update private.mcp_subscriptions set channel_id = null;
  checks := checks + 1;
  b := pg_temp.bot(private.channel_roster(gen), 'three');
  if b->'connection'->>'kind' <> 'mcp_webhook' or b->'connection'->>'replies' <> 'at_once' then failures := failures || ('an MCP bot with a webhook: ' || b::text); end if;
  update private.mcp_subscriptions set expires_at = now();
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'three')->'connection'->>'kind' <> 'mcp' then failures := failures || 'an expired webhook does not count'::text; end if;
  checks := checks + 1;
  b := pg_temp.bot(private.channel_roster(gen), 'idle');
  if b->'connection'->>'replies' <> 'not_connected' or (b->>'online')::boolean or b->>'last_seen_at' is not null then
    failures := failures || ('a bot that never connected: ' || b::text); end if;
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'far') is not null then failures := failures || 'a bot of another channel is not listed'::text; end if;

  -- 7. Tasks: goal, when it is done, and whose they are ------------------------
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_goal, task_done_when)
  values (ws, gen, 'human', u, 'task_request', '@one write it, ask @two', ' A page @all can read ', 'It is live') returning id into msg;
  checks := checks + 1;
  ev := pg_temp.event(t_one, msg);
  if ev->'message'->'task' <> '{"goal": "A page @all can read", "done_when": "It is live"}' or ev->'message'->>'body' <> '@one write it, ask @two' then
    failures := failures || ('the bot gets a task''s goal and when it is done: ' || (ev->'message')::text); end if;
  b := pg_temp.bot(private.channel_roster(gen), 'one');
  checks := checks + 1;
  if b->>'open_task_count' <> '1' or b->'open_tasks'->0->>'title' <> 'A page ＠all can read'
     or b->'open_tasks'->0->>'state' <> 'open' then
    failures := failures || ('its open task: ' || b::text); end if;
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(side), 'one')->>'open_task_count' <> '0' then failures := failures || 'tasks of another channel don''t count'::text; end if;
  update public.task_assignments set due_at = now() - interval '1 minute' where message_id = msg and agent_id = one;
  perform public.hub_task_sweep();
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->'open_tasks'->0->>'state' <> 'timeout' then failures := failures || 'an overdue task is still on it'::text; end if;
  perform public.hub_send_message(t_one, null, 'here', null, (ev->>'event_id')::bigint, 'text');
  checks := checks + 1;
  if pg_temp.bot(private.channel_roster(gen), 'one')->>'open_task_count' <> '0' then failures := failures || 'a finished task is not'::text; end if;
  for n in 1..7 loop
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (ws, gen, 'human', u, 'task_request', '@one no. ' || n);
  end loop;
  b := pg_temp.bot(private.channel_roster(gen), 'one');
  checks := checks + 1;
  if b->>'open_task_count' <> '7' or jsonb_array_length(b->'open_tasks') <> 5 then failures := failures || ('seven tasks: ' || b::text); end if;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, task_goal) values (%L, %L, ''human'', %L, ''x'', ''y'')', ws, gen, u)) not like '23514%' then
    failures := failures || 'only a task has a goal'::text; end if;

  -- A bot's task, also the way the api function from before asks for it.
  r := public.hub_send_task(p_token => t_two, p_channel_id => gen, p_body => '@one old way', p_idempotency_key => null, p_reply_to_event_id => null,
                            p_attachments => '[]', p_due_at => now() + interval '1 hour');
  checks := checks + 1;
  if (r->>'task_due_at')::timestamptz <> now() + interval '1 hour' then failures := failures || ('hub_send_task without the new arguments: ' || r::text); end if;
  r := public.hub_send_task(t_two, gen, '@one new way', 'k1', null, '[]', null, 'the goal', null);
  perform public.hub_send_task(t_two, gen, '@one new way', 'k1', null, '[]', null, 'another goal', null);
  checks := checks + 1;
  if private.task_spec((select m from public.messages m where m.id = (r->>'message_id')::uuid)) <> '{"goal": "the goal", "done_when": null}'
     or (r->>'task_due_at')::timestamptz <> now() + interval '24 hours' then
    failures := failures || ('a goal and no deadline, and a resend changes nothing: ' || r::text); end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_send_task(%L, %L, ''@one x'', null, null, ''[]'', null, %L, null)', t_two, gen, repeat('x', 501))) not like '22023%' then
    failures := failures || 'a goal that is too long'::text; end if;

  -- 8. Encrypted when the text of messages is ----------------------------------
  select key_id into k from private.message_key_new();
  perform private.message_key_use(k);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, task_goal)
  values (ws, gen, 'human', u, 'task_request', '@one sealed', 'hidden goal') returning id into msg;
  perform public.hub_send_task(t_two, gen, '@one sealed too', 'k2', null, '[]', null, 'hidden goal', 'hidden end');
  perform private.messages_seal(5000);
  checks := checks + 1;
  if exists (select 1 from public.messages m where m.workspace_id = ws and (m.task_goal is not null or m.task_done_when is not null)) then
    failures := failures || 'no goal may stay in plain text'::text; end if;
  checks := checks + 1;
  if private.task_spec((select m from public.messages m where m.id = msg)) <> '{"goal": "hidden goal", "done_when": null}'
     or (select count(*) from public.messages m where m.workspace_id = ws and private.task_spec(m)->>'goal' = 'the goal') <> 1 then
    failures := failures || 'both new and older ones are read as before'::text; end if;
  perform pg_temp.act_as(p);
  set local role authenticated;
  checks := checks + 1;
  if (select public.task_spec(m)->>'goal' from public.messages m where m.id = msg) is distinct from 'hidden goal' then failures := failures || 'the web page reads it'::text; end if;
  perform pg_temp.act_as(x);
  checks := checks + 1;
  if public.task_spec(jsonb_populate_record(null::public.messages, jsonb_build_object('id', msg))) is not null then
    failures := failures || 'an outsider does not'::text; end if;
  reset role;
  select key_id into k from private.message_key_new();
  perform private.message_key_use(k);
  perform private.messages_seal(5000);
  checks := checks + 1;
  if private.task_spec((select m from public.messages m where m.id = msg))->>'goal' <> 'hidden goal'
     or exists (select 1 from public.messages where body_key <> k) then failures := failures || 'a new key takes over'::text; end if;
  perform private.message_key_stop();
  perform private.messages_unseal(5000);
  checks := checks + 1;
  if (select task_goal from public.messages where id = msg) is distinct from 'hidden goal'
     or exists (select 1 from public.messages where task_enc is not null) then failures := failures || 'turning it off writes them back'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'channel_context: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'channel_context: all % checks passed', checks;
end $test$;
rollback;
