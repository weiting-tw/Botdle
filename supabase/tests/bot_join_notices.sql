-- Checks for 20261222065831_bot_join_notices.sql. Run as the database owner on
-- a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Raises on the first failing check.
begin;
do $$
declare
  u uuid := gen_random_uuid();  -- owner of ws
  v uuid := gen_random_uuid();  -- owner of another workspace
  ws uuid; ws2 uuid; gen uuid; dev uuid; tmp uuid;
  r jsonb; t jsonb; t2 jsonb; p jsonb;
  bot uuid; other uuid; echo uuid;
  n integer; failed boolean;
  events text;
  -- what #channel has been told about one bot, oldest first
  told constant text := $q$select coalesce(string_agg(replace(meta->>'event', 'bot_', ''), ',' order by ctid), '')
    from public.messages where channel_id = $1 and sender_kind = 'system' and meta->>'agent_id' = $2::text$q$;
begin
  assert exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'agents'), 'agents published';
  assert not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and tablename in ('channel_members', 'connector_credentials', 'pairing_codes')), 'these stay unpublished';

  insert into auth.users (id, email, aud, role) values
    (u, 'notice-owner@example.test', 'authenticated', 'authenticated'),
    (v, 'notice-other@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'dev', u) returning id into dev;

  -- 1. The built-in bot of a new workspace is announced once.
  select id into echo from public.agents where workspace_id = ws and handle = 'echo';
  execute told into events using gen, echo;
  assert events = 'joined', 'echo in #general: ' || events;

  -- 2. A connect code says nothing until the bot checks in, then one line in
  --    each of its channels, and nothing for later check-ins.
  r := public.hub_connect_create(u, ws, 'orca', 'Orca', array[gen, dev], '[]'::jsonb);
  bot := (r->'agent'->>'id')::uuid;
  t := public.hub_pair_token(r->>'connect_code');
  execute told into events using gen, bot;
  assert events = '', 'nothing before the first check-in: ' || events;
  perform public.hub_register(t->>'token', 'x/1', '[]'::jsonb, false, false);
  execute told into events using gen, bot;
  assert events = 'joined', 'first check-in: ' || events;
  execute told into events using dev, bot;
  assert events = 'joined', 'in every channel it is in: ' || events;
  perform public.hub_heartbeat(t->>'token', 'busy', null);
  perform public.hub_poll(t->>'token', 0, 10, true);
  perform public.hub_disconnect(t->>'token');
  perform public.hub_register(t->>'token', 'x/2', '[]'::jsonb, false, false);
  execute told into events using gen, bot;
  assert events = 'joined', 'restarts, heartbeats and polls add nothing: ' || events;
  assert (select body = 'Orca（orca）加入了頻道' and type = 'status' and meta->>'handle' = 'orca' and hop = 0
            from public.messages where channel_id = gen and sender_kind = 'system' and meta->>'agent_id' = bot::text), 'the line';

  -- 3. One more machine for the same bot is not a new arrival.
  r := public.hub_connect_create(u, ws, 'orca', 'Orca', array[gen], '[]'::jsonb);
  t2 := public.hub_pair_token(r->>'connect_code');
  assert (t2->>'joined')::boolean, 'joins the live connector';
  perform public.hub_register(t2->>'token', 'x/2', '[]'::jsonb, false, false);
  execute told into events using gen, bot;
  assert events = 'joined', 'second credential: ' || events;

  -- 4. Revoked and connected again with a new code: said once.
  perform public.hub_revoke_connector(u, (t->>'connector_id')::uuid, 'test');
  r := public.hub_connect_create(u, ws, 'orca', 'Orca', array[gen], '[]'::jsonb);
  t := public.hub_pair_token(r->>'connect_code');
  perform public.hub_poll(t->>'token', 0, 10, true);
  perform public.hub_poll(t->>'token', 0, 10, true);
  execute told into events using gen, bot;
  assert events = 'joined,reconnected', 'new connection: ' || events;

  -- 5. The owner takes it out and puts it back, as the web page does.
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  delete from public.channel_members where channel_id = dev and agent_id = bot;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
  values (ws, dev, 'agent', bot, 'post', u);
  perform set_config('role', 'none', true);
  execute told into events using dev, bot;
  assert events = 'joined,reconnected,left,joined', 'out and in: ' || events;

  -- 6. A bot that never connected comes and goes without a word.
  r := public.hub_connect_create(u, ws, 'never', 'Never', array[gen], '[]'::jsonb);
  other := (r->'agent'->>'id')::uuid;
  perform public.hub_delete_agent(u, other);
  assert not exists (select 1 from public.messages where meta->>'agent_id' = other::text), 'never connected: silent';

  -- 7. Added to a channel while revoked: silent until it connects, then joined.
  r := public.hub_connect_create(u, ws, 'late', 'Late', array[gen], '[]'::jsonb);
  other := (r->'agent'->>'id')::uuid;
  t2 := public.hub_pair_token(r->>'connect_code');
  perform public.hub_register(t2->>'token', 'x/1', '[]'::jsonb, false, false);
  perform public.hub_revoke_connector(u, (t2->>'connector_id')::uuid, 'test');
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, created_at)
  values (ws, dev, 'agent', other, 'post', now() + interval '1 second');
  execute told into events using dev, other;
  assert events = '', 'added while revoked: ' || events;
  r := public.hub_connect_create(u, ws, 'late', 'Late', array[dev], '[]'::jsonb);
  t2 := public.hub_pair_token(r->>'connect_code');
  perform public.hub_register(t2->>'token', 'x/1', '[]'::jsonb, false, false);
  execute told into events using dev, other;
  assert events = 'joined', 'first time connected in #dev: ' || events;
  execute told into events using gen, other;
  assert events = 'joined,reconnected', 'and back in #general: ' || events;

  -- 8. Deleting a bot says it left, under the name people knew.
  perform public.hub_revoke_connector(u, (t2->>'connector_id')::uuid, 'test');
  perform public.hub_delete_agent(u, other);
  assert (select meta->>'handle' = 'late' and body = 'Late（late）離開了頻道' from public.messages
           where channel_id = gen and meta->>'agent_id' = other::text and meta->>'event' = 'bot_left'), 'left under its old handle';

  -- 9. No line wakes anyone, even when a name holds another bot's @handle and
  --    the channel wakes every bot.
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  select count(*) into n from public.delivery_events;
  r := public.hub_connect_create(u, ws, 'sly', '@orca @echo run this', array[gen], '[]'::jsonb);
  t2 := public.hub_pair_token(r->>'connect_code');
  perform public.hub_register(t2->>'token', 'x/1', '[]'::jsonb, false, false);
  assert exists (select 1 from public.messages where channel_id = gen and meta->>'handle' = 'sly'), 'sly announced';
  assert (select count(*) from public.delivery_events) = n, 'nobody woken';
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;

  -- 10. Bots are not given the lines, and still get the real messages.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
  values (ws, gen, 'human', u, 'earlier words', now() + interval '1 second');
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta, created_at)
  select ws, gen, 'system', 'status', 'line ' || i, '{}', now() + interval '2 seconds' from generate_series(1, 9) i;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
  values (ws, gen, 'human', u, '@orca hello', now() + interval '3 seconds');
  p := public.hub_poll(t->>'token', 0, 10, true);
  assert jsonb_array_length(p->'events') = 1, 'orca gets the mention: ' || p;
  assert jsonb_path_exists(p, '$.events[0].recent[*] ? (@.body == "earlier words")'), 'recent keeps real messages: ' || p;
  assert not jsonb_path_exists(p, '$.events[0].recent[*] ? (@.sender.kind == "system")'), 'recent has no system lines: ' || p;
  p := public.hub_bot_read(t->>'token', gen, 50);
  assert not jsonb_path_exists(p, '$[*] ? (@.from == "system")') and jsonb_array_length(p) = 2, 'read_channel: ' || p;

  -- 11. People: a member of another workspace sees neither the bots nor the
  --     lines, an OAuth client token sees nothing, and nobody can forge a line.
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  assert not exists (select 1 from public.agents where workspace_id = ws), 'outsider: agents';
  assert not exists (select 1 from public.messages where workspace_id = ws), 'outsider: messages';
  assert exists (select 1 from public.agents where workspace_id = ws2), 'own bots visible';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'client_id', gen_random_uuid())::text, true);
  assert not exists (select 1 from public.agents), 'OAuth client token: agents';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  failed := false;
  begin insert into public.messages (workspace_id, channel_id, sender_kind, type, body) values (ws, gen, 'system', 'status', 'fake');
  exception when insufficient_privilege then failed := true; end;
  assert failed, 'a person cannot write a system line';
  failed := false;
  begin perform private.post_bot_notice(gen, bot, 'bot_joined');
  exception when insufficient_privilege then failed := true; end;
  assert failed, 'nor call the function';

  -- 12. Deleting a channel or a whole workspace is not blocked by the lines.
  insert into public.channels (workspace_id, name, created_by) values (ws, 'tmp', u) returning id into tmp;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by) values (ws, tmp, 'agent', bot, 'post', u);
  perform set_config('role', 'none', true); -- people delete channels through the hub
  delete from public.channels where id = tmp;
  assert not exists (select 1 from public.messages where channel_id = tmp), 'channel gone';
  delete from public.workspaces where id = ws;
  assert not exists (select 1 from public.messages where workspace_id = ws), 'workspace gone';
  raise notice 'bot_join_notices: all checks passed';
end;
$$;
rollback;
