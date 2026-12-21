-- Checks for 20261221153000_connect_joins_existing_bot.sql. Run as the
-- database owner on a scratch database that has every migration applied;
-- everything is rolled back. Raises on the first failing check. Uses its own
-- handle (join-check) so it never touches a real bot's Vault secret.
begin;
do $$
declare
  u uuid;
  ws uuid;
  gen uuid;
  r1 jsonb; r2 jsonb; r3 jsonb; t2 jsonb; t2b jsonb; tp jsonb;
  agent uuid;
  conn1 uuid;
  vault_tok text;
  n integer;
  ok boolean;
begin
  insert into auth.users (id, email) values (gen_random_uuid(), 'owner@example.test') returning id into u;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';

  -- A brand-new bot: no connector yet, so the code does not join anything.
  r1 := public.hub_connect_create(u, ws, 'join-check', 'Join Check', array[gen], '[]'::jsonb);
  assert (r1->>'joins_existing')::boolean = false, 'new bot must not join: ' || r1;
  tp := private.test_bot_pair('join-check', r1->>'connect_code');   -- token kept in Vault
  assert tp->>'status' = 'ok', 'test bot pair: ' || tp;
  agent := (tp->'agent'->>'id')::uuid;
  conn1 := (tp->>'connector_id')::uuid;
  vault_tok := private.test_bot_token('join-check');

  -- Same handle again (e.g. to run it on a Mac): the code joins conn1.
  r2 := public.hub_connect_create(u, ws, 'join-check', 'Join Check', array[gen], '[]'::jsonb);
  assert (r2->>'joins_existing')::boolean, 'existing bot must join: ' || r2;
  t2 := public.hub_pair_token(r2->>'connect_code');
  assert t2->>'status' = 'ok' and (t2->>'joined')::boolean, 'exchange: ' || t2;
  assert (t2->>'connector_id')::uuid = conn1, 'joined the same connector';
  select count(*) into n from public.connectors where agent_id = agent and status <> 'revoked';
  assert n = 1, 'still one live connector, got ' || n;
  assert (private.hub_connector(vault_tok)).id = conn1, 'Vault token still works';
  assert (private.hub_connector(t2->>'token')).id = conn1, 'new token works';
  assert exists (select 1 from public.audit_log where action = 'connector.credential_added'), 'audit entry';

  -- A @mention is delivered once, not once per machine.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (ws, gen, 'human', u, '@join-check 你好');
  select count(*) into n from public.delivery_events where agent_id = agent;
  assert n = 1, 'one delivery for the bot, got ' || n;
  assert jsonb_array_length(public.hub_poll(t2->>'token', 0, 10, true)->'events') = 1, 'Mac token polls it';

  -- The exchange answer got lost and is retried: only that code's token is
  -- replaced; the Vault token keeps working.
  t2b := public.hub_pair_token(r2->>'connect_code');
  assert t2b->>'status' = 'ok' and (t2b->>'reissued')::boolean, 'reissue: ' || t2b;
  assert (private.hub_connector(vault_tok)).id = conn1, 'Vault token survives a reissue';
  assert (private.hub_connector(t2b->>'token')).id = conn1, 'reissued token works';
  ok := false;
  begin
    perform private.hub_connector(t2->>'token');
  exception when others then ok := true;
  end;
  assert ok, 'the lost token is revoked';

  -- Revoking the connector cuts every machine off; the next code starts fresh.
  update public.connectors set status = 'revoked', revoked_at = now() where id = conn1;
  r3 := public.hub_connect_create(u, ws, 'join-check', 'Join Check', array[gen], '[]'::jsonb);
  assert (r3->>'joins_existing')::boolean = false, 'revoked connector is not joined: ' || r3;
  assert (public.hub_pair_token(r3->>'connect_code')->>'connector_id')::uuid <> conn1, 'new connector after revoke';

  raise notice 'connect_joins_existing_bot: all checks passed';
end;
$$;
rollback;
