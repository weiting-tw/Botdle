-- Checks for 20261221154000_connect_code_single_use.sql and
-- 20261221154100_mcp_bot_check.sql: a connect code or pairing code is
-- exchanged once, expiry works as before, and a revoked connector's token is
-- refused by every hub function the `api` and `mcp` functions call. Run as the database owner on a scratch database that
-- has every migration applied (e.g. `supabase start`); everything is rolled
-- back. Raises on the first failing check. Concurrent exchanges:
-- connect_code_race.sh.
begin;
do $$
declare
  u uuid := gen_random_uuid();
  ws uuid;
  gen uuid;
  r jsonb; r2 jsonb; t1 jsonb; t2 jsonb; tj jsonb; ps jsonb;
  code1 text;
  conn uuid;
  tok text;
  n integer;
  failed boolean;
  q text;
begin
  insert into auth.users (id, email, aud, role)
  values (u, 'single-use@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';

  -- 1. A connect code works once. The second try fails with 55000 (HTTP 409)
  --    and leaves the first token alone.
  r := public.hub_connect_create(u, ws, 'once-check', 'Once Check', array[gen], '[]'::jsonb);
  code1 := r->>'connect_code';
  t1 := public.hub_pair_token(code1);
  assert t1->>'status' = 'ok', 'first exchange: ' || t1;
  conn := (t1->>'connector_id')::uuid;
  failed := false;
  begin
    t2 := public.hub_pair_token(code1);
  exception when sqlstate '55000' then
    failed := sqlerrm like '%already used%';
  end;
  assert failed, 'second exchange must fail with 55000 "already used", got ' || coalesce(t2::text, 'another error');
  assert (private.hub_connector(t1->>'token')).id = conn, 'first token still works';
  select count(*) into n from public.connector_credentials where connector_id = conn;
  assert n = 1, 'one credential issued, got ' || n;
  assert (select status = 'consumed' and connector_id = conn and consumed_at is not null
            from public.pairing_codes where device_code_hash = private.hub_sha256(code1)),
         'code is consumed';

  -- 2. Same for a code that joins the bot's live connector: its second try
  --    does not touch the joined token or the bot's other token.
  r2 := public.hub_connect_create(u, ws, 'once-check', 'Once Check', array[gen], '[]'::jsonb);
  tj := public.hub_pair_token(r2->>'connect_code');
  assert tj->>'status' = 'ok' and (tj->>'joined')::boolean, 'join exchange: ' || tj;
  failed := false;
  begin
    perform public.hub_pair_token(r2->>'connect_code');
  exception when sqlstate '55000' then failed := true;
  end;
  assert failed, 'second exchange of a joining code must fail';
  assert (private.hub_connector(t1->>'token')).id = conn, 'first machine still works';
  assert (private.hub_connector(tj->>'token')).id = conn, 'joined machine still works';

  -- 3. Device-flow pairing codes are single use too.
  ps := public.hub_pair_start('Pair Once', 'polling', '[]'::jsonb, 'test');
  assert public.hub_pair_token(ps->>'device_code')->>'status' = 'authorization_pending', 'pending before approval';
  perform public.hub_pair_approve(u, ps->>'user_code', ws, 'pair-once', null, array[gen]);
  assert public.hub_pair_token(ps->>'device_code')->>'status' = 'ok', 'pairing exchange';
  failed := false;
  begin
    perform public.hub_pair_token(ps->>'device_code');
  exception when sqlstate '55000' then failed := true;
  end;
  assert failed, 'second pairing exchange must fail';

  -- 4. Expiry and the other answers are as before.
  failed := false;
  begin
    perform public.hub_pair_token('bdd_nope');
  exception when sqlstate 'P0002' then failed := true;
  end;
  assert failed, 'unknown code: P0002 (HTTP 404)';
  r := public.hub_connect_create(u, ws, 'late-check', null, array[gen], '[]'::jsonb);
  update public.pairing_codes   -- created 40 minutes ago, approved 35 minutes ago
     set created_at = now() - interval '40 minutes', expires_at = now() - interval '36 minutes',
         approved_at = now() - interval '35 minutes'
   where device_code_hash = private.hub_sha256(r->>'connect_code');
  t2 := public.hub_pair_token(r->>'connect_code');
  assert t2->>'status' = 'expired', 'approved 35 minutes ago: ' || t2;
  assert public.hub_pair_token(r->>'connect_code')->>'status' = 'expired', 'stays expired';
  r := public.hub_connect_create(u, ws, 'late-check', null, array[gen], '[]'::jsonb);
  update public.pairing_codes   -- approved 25 minutes ago: still inside the 30 minutes
     set created_at = now() - interval '26 minutes', expires_at = now() - interval '22 minutes',
         approved_at = now() - interval '25 minutes'
   where device_code_hash = private.hub_sha256(r->>'connect_code');
  r2 := public.hub_connect_create(u, ws, 'late-check', null, array[gen], '[]'::jsonb);
  assert public.hub_pair_token(r->>'connect_code')->>'status' = 'cancelled', 'replaced by a newer code';
  update public.pairing_codes
     set created_at = now() - interval '26 minutes', expires_at = now() - interval '22 minutes',
         approved_at = now() - interval '25 minutes'
   where device_code_hash = private.hub_sha256(r2->>'connect_code');
  assert public.hub_pair_token(r2->>'connect_code')->>'status' = 'ok', 'approved 25 minutes ago still works';
  ps := public.hub_pair_start('Too Slow', 'polling', '[]'::jsonb, 'test');
  update public.pairing_codes
     set created_at = now() - interval '6 minutes', expires_at = now() - interval '1 minute'
   where device_code_hash = private.hub_sha256(ps->>'device_code');
  assert public.hub_pair_token(ps->>'device_code')->>'status' = 'expired', 'pending past 5 minutes';

  -- 5. Revoking the connector: every call the connector API and the MCP
  --    tools make with its token is refused (28000 = HTTP 401), and its
  --    used code does not come back.
  perform public.hub_bot_check(t1->>'token');   -- the mcp function's check passes while live
  perform public.hub_revoke_connector(u, conn, 'test');
  foreach tok in array array[t1->>'token', tj->>'token'] loop
    assert tok like 'bdl\_%', 'a real token to check';
    foreach q in array array[
      -- connector API (functions/api)
      format('select public.hub_register(%L, null, null, null, null)', tok),
      format('select public.hub_heartbeat(%L, null, null)', tok),
      format('select public.hub_poll(%L, 0, 10, true)', tok),
      format('select public.hub_ack(%L, array[1]::bigint[])', tok),
      format('select public.hub_report_status(%L, 1, %L, null, %L::jsonb)', tok, 'accepted', '{}'),
      format('select public.hub_send_message(%L, %L, %L, null, null, %L)', tok, gen, 'hi', 'text'),
      format('select public.hub_upsert_session(%L, %L, %L, false, null)', tok, gen, 's1'),
      format('select public.hub_disconnect(%L)', tok),
      -- MCP (functions/mcp): the token check on every request, and the tools
      -- besides hub_poll / hub_ack / hub_report_status / hub_send_message
      format('select public.hub_bot_check(%L)', tok),
      format('select public.hub_bot_channels(%L)', tok),
      format('select public.hub_bot_read(%L, %L, 10)', tok, gen)
    ] loop
      failed := false;
      begin
        execute q;
      exception when sqlstate '28000' then failed := true;
      end;
      assert failed, 'revoked token accepted: ' || split_part(q, '(', 1);
    end loop;
  end loop;
  failed := false;
  begin
    perform public.hub_pair_token(code1);
  exception when sqlstate '55000' then failed := true;
  end;
  assert failed, 'a used code stays used after revoke';
  r := public.hub_connect_create(u, ws, 'once-check', 'Once Check', array[gen], '[]'::jsonb);
  assert (r->>'joins_existing')::boolean = false, 'a revoked connector is not joined';

  raise notice 'connect_code_single_use: all checks passed';
end;
$$;
rollback;
