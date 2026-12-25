-- Checks for the human_only_bots migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

-- SQLSTATE of running a statement, or 'ok'.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (p_ws, p_ch, 'human', p_user, p_body) returning id;
$$;
create function pg_temp.events(p_msg uuid, p_agent uuid) returns bigint language sql as $$
  select count(*) from public.delivery_events where message_id = p_msg and agent_id = p_agent;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- owner of ws2, admin of ws
  p uuid := gen_random_uuid();   -- plain member of ws
  ws uuid; ws2 uuid; gen uuid; gen2 uuid;
  boss uuid; helper uuid; plain uuid; boss2 uuid; helper2 uuid;
  t_boss text; t_helper text; t_helper2 text;
  msg uuid; relay uuid; ev bigint; r jsonb; n int;
  q_human uuid; q_bot uuid; q_acked uuid; q_all uuid;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values
    (u, 'human-only-owner@example.test', 'authenticated', 'authenticated'),
    (v, 'human-only-admin@example.test', 'authenticated', 'authenticated'),
    (p, 'human-only-member@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';

  t_boss := public.hub_pair_token(public.hub_connect_create(u, ws, 'boss', null, array[gen], '[]')->>'connect_code')->>'token';
  t_helper := public.hub_pair_token(public.hub_connect_create(u, ws, 'helper', null, array[gen], '[]')->>'connect_code')->>'token';
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'plain', null, array[gen], '[]')->>'connect_code');
  perform public.hub_pair_token(public.hub_connect_create(v, ws2, 'boss', null, array[gen2], '[]')->>'connect_code');
  t_helper2 := public.hub_pair_token(public.hub_connect_create(v, ws2, 'helper', null, array[gen2], '[]')->>'connect_code')->>'token';
  select id into boss from public.agents where workspace_id = ws and handle = 'boss';
  select id into helper from public.agents where workspace_id = ws and handle = 'helper';
  select id into plain from public.agents where workspace_id = ws and handle = 'plain';
  select id into boss2 from public.agents where workspace_id = ws2 and handle = 'boss';
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post');
  update public.agents set audience = 'members' where workspace_id = ws;   -- a member wakes them too

  -- 1. Who may change the setting: the owner only -------------------------
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, true)', v, boss)) <> '42501' then
    failures := failures || 'an admin (owner of another workspace) must get 42501'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, true)', p, boss)) <> '42501' then
    failures := failures || 'a plain member must get 42501'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, true)', u, boss2)) <> '42501' then
    failures := failures || 'an outsider must get 42501'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, null)', u, boss)) <> '22023' then
    failures := failures || 'null must get 22023'::text; end if;
  checks := checks + 1;
  if exists (select 1 from public.agents where human_only and workspace_id in (ws, ws2)) then
    failures := failures || 'a refused call changed the setting'::text; end if;

  -- An admin cannot get around it through the tables.
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
  set local role authenticated;
  checks := checks + 1;
  if pg_temp.outcome(format('update public.agents set human_only = true where id = %L', boss)) <> '42501' then
    failures := failures || 'direct UPDATE of human_only must be refused'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.agents (workspace_id, handle, display_name, created_by, human_only)
       values (%L, ''sneaky'', ''x'', %L, true)', ws, v)) <> '42501' then
    failures := failures || 'direct INSERT with human_only must be refused'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.agents (workspace_id, handle, display_name, created_by)
       values (%L, ''normal'', ''x'', %L)', ws, v)) <> 'ok' then
    failures := failures || 'an ordinary INSERT must still work'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_set_human_only(%L, %L, true)', u, boss)) <> '42501' then
    failures := failures || 'signed-in users must not execute hub_set_human_only'::text; end if;
  reset role;

  -- 2. Turning it on fails what waits and would not be made now -----------
  q_acked := (public.hub_send_message(t_helper, gen, '@boss already taken', null, null, null)->>'message_id')::uuid;
  select id into ev from public.delivery_events where message_id = q_acked and agent_id = boss;
  perform public.hub_ack(t_boss, array[ev]);
  q_bot := (public.hub_send_message(t_helper, gen, '@boss queued by a bot', null, null, null)->>'message_id')::uuid;
  q_human := pg_temp.say(ws, gen, u, '@boss queued by a person');
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  q_all := pg_temp.say(ws, gen, u, 'queued without naming anyone');
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;
  checks := checks + 1;
  if pg_temp.events(q_bot, boss) <> 1 then
    failures := failures || 'an ordinary bot is woken by a bot'::text; end if;
  r := public.hub_set_human_only(u, boss, true);
  checks := checks + 1;
  if (r->>'failed_events')::int <> 2 or not (r->>'human_only')::boolean then
    failures := failures || ('turning it on: ' || r::text); end if;
  checks := checks + 1;
  if (select state from public.delivery_events where message_id = q_bot and agent_id = boss) <> 'failed' then
    failures := failures || 'a waiting event from a bot must fail'::text; end if;
  checks := checks + 1;
  if (select state from public.delivery_events where message_id = q_all and agent_id = boss) <> 'failed' then
    failures := failures || 'a waiting event that did not @mention it must fail'::text; end if;
  checks := checks + 1;
  if (select state from public.delivery_events where message_id = q_human and agent_id = boss) <> 'dispatched' then
    failures := failures || 'a waiting event from a person must stay'::text; end if;
  checks := checks + 1;
  if (select state from public.delivery_events where message_id = q_acked and agent_id = boss) <> 'delivered' then
    failures := failures || 'an ACKed event must stay'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from public.audit_log where action = 'agent.human_only_changed'
                 and target_id = boss::text and actor_user_id = u) then
    failures := failures || 'the change must be audited'::text; end if;

  -- 3. Who wakes a human-only bot -----------------------------------------
  msg := pg_temp.say(ws, gen, u, '@boss do it');
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 1 then failures := failures || 'owner @boss must make an event'::text; end if;
  msg := pg_temp.say(ws, gen, p, '@boss do it');
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 1 then failures := failures || 'member @boss must make an event'::text; end if;

  msg := (public.hub_send_message(t_helper, gen, '@boss @plain do it', null, null, null)->>'message_id')::uuid;
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 0 then failures := failures || 'bot @boss must make no event'::text; end if;
  checks := checks + 1;
  if pg_temp.events(msg, plain) <> 1 then failures := failures || 'the same message must still wake an ordinary bot'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from public.message_state_log where message_id = msg and state = 'failed'
                 and reason_code::text = 'human_only' and detail->>'agent_id' = boss::text) then
    failures := failures || 'the status chain must say human_only'::text; end if;

  -- A person's order passed on by a bot: origin is a person, still no event.
  msg := pg_temp.say(ws, gen, u, '@helper ask boss');
  select id into ev from public.delivery_events where message_id = msg and agent_id = helper;
  relay := (public.hub_send_message(t_helper, null, '@boss the owner says yes', null, ev, null)->>'message_id')::uuid;
  checks := checks + 1;
  if not (private.hub_origin(relay)->>'human_at_hop_0')::boolean or pg_temp.events(relay, boss) <> 0 then
    failures := failures || 'an order relayed by a bot must make no event'::text; end if;

  -- hop decides too, whoever the sender is.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body, hop)
  values (ws, gen, 'agent', helper, '@boss at hop 0', 0) returning id into msg;
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 0 then failures := failures || 'bot message at hop 0 must make no event'::text; end if;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, hop)
  values (ws, gen, 'human', u, '@boss at hop 1', 1) returning id into msg;
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 0 then failures := failures || 'human message at hop 1 must make no event'::text; end if;

  -- A channel that wakes every bot: only when @mentioned.
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  msg := pg_temp.say(ws, gen, u, 'hello everyone');
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 0 then failures := failures || 'all_agents without @boss must make no event'::text; end if;
  checks := checks + 1;
  if pg_temp.events(msg, plain) <> 1 then failures := failures || 'all_agents must still wake an ordinary bot'::text; end if;
  msg := pg_temp.say(ws, gen, u, '@boss hello');
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 1 then failures := failures || 'all_agents with @boss must make an event'::text; end if;
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;

  -- It still reads the channel, bot messages included.
  checks := checks + 1;
  if public.hub_bot_read(t_boss, gen, 50)::text not like '%the owner says yes%' then
    failures := failures || 'a human-only bot must still read the channel'::text; end if;

  -- 4. The other workspace's @boss is untouched ---------------------------
  msg := (public.hub_send_message(t_helper2, gen2, '@boss do it', null, null, null)->>'message_id')::uuid;
  checks := checks + 1;
  if pg_temp.events(msg, boss2) <> 1 or (select human_only from public.agents where id = boss2) then
    failures := failures || 'the same handle in another workspace must not change'::text; end if;

  -- 5. The setting stays when a new machine connects as the same bot; off again works.
  -- Only a bot's owner may connect it now; this is the older case of someone else doing it.
  update public.agents set created_by = v where id = boss;
  perform public.hub_connect_create(v, ws, 'boss', null, array[gen], '[]');
  update public.agents set created_by = u where id = boss;
  checks := checks + 1;
  if not (select human_only from public.agents where id = boss) then
    failures := failures || 'a new connect code must not turn it off'::text; end if;
  perform public.hub_set_human_only(u, boss, false);
  msg := (public.hub_send_message(t_helper, gen, '@boss again', null, null, null)->>'message_id')::uuid;
  checks := checks + 1;
  if pg_temp.events(msg, boss) <> 1 then failures := failures || 'turned off: a bot wakes it again'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'human_only_bots: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'human_only_bots: all % checks passed', checks;
end $test$;
rollback;
