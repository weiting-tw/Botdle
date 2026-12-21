-- Botdle multi-tenant security checks (hub side).
-- Runs inside one transaction and ALWAYS ends by raising an exception, so
-- nothing it creates is kept. Read the result from the error message:
--   "SECURITY TESTS PASSED: n checks"  or  "SECURITY TESTS FAILED: ...".
-- Needs migration 20261221160000_security_origin_revoke.
--
-- Builds two workspaces (A: bot @abot; B: bots @bbot and @cbot) and checks:
--   * a bot's token never reaches another workspace's events or channels
--   * an owner cannot revoke or add bots in a workspace they don't own
--   * events say who started the chain (origin) and which person sent a
--     human message (user_id + role)
--   * revoke kills the token and cancels codes approved before the revoke
--   * a revoked OAuth MCP bot is not recreated by the same sign-in
do $test$
declare
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid();
  wsa uuid; wsb uuid; cha uuid; chb uuid;
  tok_a text; tok_b text; tok_c text; conn_a uuid; conn_b uuid; conn_c uuid;
  ev_a bigint; ev_b bigint; ev_c bigint;
  r jsonb; ev jsonb; code jsonb; old_code jsonb;
  client uuid := gen_random_uuid(); sess_old uuid := gen_random_uuid(); sess_new uuid := gen_random_uuid();
  checks int := 0; failures text[] := '{}';
  st text;

begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at) values
    (ua, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sec-a@test.invalid', now(), now()),
    (ub, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sec-b@test.invalid', now(), now());
  wsa := (public.hub_bootstrap(ua)->'workspace'->>'id')::uuid;
  wsb := (public.hub_bootstrap(ub)->'workspace'->>'id')::uuid;
  select id into cha from public.channels where workspace_id = wsa and name = 'general';
  select id into chb from public.channels where workspace_id = wsb and name = 'general';

  r := public.hub_pair_token(public.hub_connect_create(ua, wsa, 'abot', null, array[cha], '[]')->>'connect_code');
  tok_a := r->>'token'; conn_a := (r->>'connector_id')::uuid;
  r := public.hub_pair_token(public.hub_connect_create(ub, wsb, 'bbot', null, array[chb], '[]')->>'connect_code');
  tok_b := r->>'token'; conn_b := (r->>'connector_id')::uuid;
  r := public.hub_pair_token(public.hub_connect_create(ub, wsb, 'cbot', null, array[chb], '[]')->>'connect_code');
  tok_c := r->>'token'; conn_c := (r->>'connector_id')::uuid;

  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (wsa, cha, 'human', ua, '@abot hi'), (wsb, chb, 'human', ub, '@bbot hi');
  select id into ev_a from public.delivery_events where connector_id = conn_a;
  select id into ev_b from public.delivery_events where connector_id = conn_b;

  -- ---- cross-tenant: A's bot against B's ids, and back -------------------
  checks := checks + 1;
  if public.hub_ack(tok_a, array[ev_b])->'results'->0->>'result' <> 'not_found' then failures := failures || 'A acked B event'::text; end if;
  checks := checks + 1;
  if public.hub_ack(tok_b, array[ev_a])->'results'->0->>'result' <> 'not_found' then failures := failures || 'B acked A event'::text; end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_report_status(tok_a, ev_b, 'accepted', null, '{}'); exception when others then st := sqlstate; end;
  if st <> 'P0002' then failures := failures || ('status on other bot event: ' || st); end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_send_message(tok_a, null, 'x', null, ev_b, 'text'); exception when others then st := sqlstate; end;
  if st <> 'P0002' then failures := failures || ('reply_to other bot event: ' || st); end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_send_message(tok_a, chb, 'x', null, null, 'text'); exception when others then st := sqlstate; end;
  if st <> '42501' then failures := failures || ('post in other workspace channel: ' || st); end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_upsert_session(tok_a, chb, 's', true, ev_b); exception when others then st := sqlstate; end;
  if st <> '42501' then failures := failures || ('session in other workspace channel: ' || st); end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_bot_read(tok_a, chb, 5); exception when others then st := sqlstate; end;
  if st <> '42501' then failures := failures || ('read other workspace channel: ' || st); end if;

  checks := checks + 1;
  r := public.hub_bot_channels(tok_a);
  if jsonb_array_length(r->'channels') <> 1 or (r->'channels'->0->>'id')::uuid <> cha then
    failures := failures || 'bot_channels lists a channel outside its workspace'::text; end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_revoke_connector(ub, conn_a, 'x'); exception when others then st := sqlstate; end;
  if st <> '42501' then failures := failures || ('owner B revoked a bot in A: ' || st); end if;

  checks := checks + 1; st := 'ok';
  begin perform public.hub_connect_create(ub, wsa, 'evil', null, array[cha], '[]'); exception when others then st := sqlstate; end;
  if st <> '42501' then failures := failures || ('owner B added a bot in A: ' || st); end if;

  -- ---- sender identity and origin ------------------------------------------
  r := public.hub_poll(tok_b, 0, 20, false);
  ev := r->'events'->0;
  checks := checks + 1;
  if jsonb_array_length(r->'events') <> 1 or (ev->'channel'->>'id')::uuid <> chb then
    failures := failures || 'B poll returned events outside B'::text; end if;
  checks := checks + 1;
  if (ev->'message'->'sender'->>'user_id')::uuid is distinct from ub or ev->'message'->'sender'->>'role' <> 'owner'
     or ev->'message'->'sender'->>'display_name' <> 'owner' then
    failures := failures || ('human sender lacks user_id/role: ' || (ev->'message'->'sender')::text); end if;
  checks := checks + 1;
  if (ev->'origin'->>'human_at_hop_0')::boolean is not true or (ev->'origin'->'sender'->>'user_id')::uuid is distinct from ub then
    failures := failures || ('origin of a human message: ' || coalesce((ev->'origin')::text, 'null')); end if;

  -- bbot replies and brings in cbot: origin is still the human message
  perform public.hub_send_message(tok_b, null, '@cbot please help', null, (ev->>'event_id')::bigint, 'text');
  r := public.hub_poll(tok_c, 0, 20, false);
  ev := r->'events'->0;
  checks := checks + 1;
  if ev->'message'->'sender'->>'agent_handle' <> 'bbot' or (ev->'origin'->>'human_at_hop_0')::boolean is not true
     or (ev->'origin'->'sender'->>'user_id')::uuid is distinct from ub then
    failures := failures || ('origin through a bot reply: ' || coalesce((ev->'origin')::text, 'null')); end if;
  perform public.hub_send_message(tok_c, null, 'ok', null, (ev->>'event_id')::bigint, 'text');

  -- bbot starts something on its own: origin is a bot, not a person
  perform public.hub_send_message(tok_b, chb, '@cbot delete everything', null, null, 'text');
  r := public.hub_poll(tok_c, 0, 20, false);
  ev := r->'events'->0;
  checks := checks + 1;
  if (ev->'origin'->>'human_at_hop_0')::boolean is not false or ev->'origin'->'sender'->>'kind' <> 'agent' then
    failures := failures || ('origin of a bot-started chain: ' || coalesce((ev->'origin')::text, 'null')); end if;

  checks := checks + 1;
  r := public.hub_bot_read(tok_b, chb, 10);
  if not exists (select 1 from jsonb_array_elements(r) x
                 where x->'sender'->>'kind' = 'human' and (x->'sender'->>'user_id')::uuid = ub) then
    failures := failures || 'bot_read lacks human sender identity'::text; end if;

  -- ---- revoke ----------------------------------------------------------------
  old_code := public.hub_connect_create(ub, wsb, 'bbot', null, array[chb], '[]');   -- approved, not used yet
  r := public.hub_revoke_connector(ub, conn_b, 'test');
  checks := checks + 1;
  if (r->>'cancelled_codes')::int < 1 then failures := failures || ('revoke cancelled no code: ' || r::text); end if;
  checks := checks + 1; st := 'ok';
  begin perform public.hub_poll(tok_b, 0, 1, false); exception when others then st := sqlstate; end;
  if st <> '28000' then failures := failures || ('token after revoke: ' || st); end if;
  checks := checks + 1;
  r := public.hub_pair_token(old_code->>'connect_code');
  if r->>'status' = 'ok' then failures := failures || 'code approved before revoke still connects'::text; end if;
  checks := checks + 1;
  r := public.hub_pair_token(public.hub_connect_create(ub, wsb, 'bbot', null, array[chb], '[]')->>'connect_code');
  if r->>'status' <> 'ok' then failures := failures || ('new code after revoke: ' || r::text); end if;

  -- ---- OAuth MCP bot --------------------------------------------------------
  execute format(
    'insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
     values (%L, %L, %L, %L, %L, %L)', client,
    (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
      where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1),
    'http://localhost/cb', 'authorization_code', 'Sec Test Agent', 'none');
  insert into auth.sessions (id, user_id, created_at, updated_at)
  values (sess_old, ub, now() - interval '1 hour', now() - interval '1 hour');

  checks := checks + 1; st := 'ok';
  begin
    execute 'set local role service_role';
    r := public.hub_mcp_token_for(ub, client, sess_old);
    execute 'reset role';
  exception when others then st := sqlstate || ' ' || sqlerrm; execute 'reset role';
  end;
  if st <> 'ok' or (r->>'created')::boolean is not true then
    failures := failures || ('service_role OAuth sign-in: ' || st); end if;

  conn_c := (select connector_id from private.mcp_connectors where user_id = ub and client_id = client);
  perform public.hub_revoke_connector(ub, conn_c, 'test');
  checks := checks + 1; st := 'ok';
  begin perform public.hub_mcp_token_for(ub, client, sess_old); exception when others then st := sqlstate; end;
  if st <> '28000' then failures := failures || ('revoked OAuth bot came back on the same sign-in: ' || st); end if;
  checks := checks + 1; st := 'ok';
  begin perform public.hub_mcp_token_for(ub, client, null); exception when others then st := sqlstate; end;
  if st <> '28000' then failures := failures || ('revoked OAuth bot came back with no session: ' || st); end if;

  insert into auth.sessions (id, user_id, created_at, updated_at)
  values (sess_new, ub, now() + interval '1 second', now() + interval '1 second');
  checks := checks + 1;
  r := public.hub_mcp_token_for(ub, client, sess_new);
  if (r->>'created')::boolean is not true then failures := failures || ('new sign-in after revoke: ' || r::text); end if;

  if array_length(failures, 1) is null then
    raise exception 'SECURITY TESTS PASSED: % checks', checks;
  else
    raise exception 'SECURITY TESTS FAILED: % of % checks: %', array_length(failures, 1), checks, array_to_string(failures, ' | ');
  end if;
end
$test$;
