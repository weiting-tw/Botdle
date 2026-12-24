-- Checks for the connector_sync migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

-- 'ok', or SQLSTATE and message of running a statement as the public key's role.
create function pg_temp.outcome(p_sql text, p_role text default 'anon') returns text language plpgsql as $$
declare
  got text := 'ok';
begin
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  return got;
end;
$$;
-- What a connector gets: connector_sync called by the public key's role.
create function pg_temp.sync(p_token text, p_more text default '') returns jsonb language plpgsql as $$
declare
  r jsonb;
begin
  set local role anon;
  execute format('select public.connector_sync(%L%s)', p_token, p_more) into r;
  reset role;
  return r;
end;
$$;
create function pg_temp.refused(p_token text, p_more text default '') returns text language sql as $$
  select pg_temp.outcome(format('select public.connector_sync(%L%s)', p_token, p_more));
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_files jsonb default '[]', p_reply uuid default null, p_at interval default '0')
returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments, reply_to_id, created_at)
  values (p_ws, p_ch, 'human', p_user, p_body, p_files, p_reply, now() + p_at) returning id;
$$;
create function pg_temp.ev(p_msg uuid, p_agent uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.file(p_ws uuid, p_ch uuid) returns jsonb language plpgsql as $$
declare
  p text := p_ws || '/' || p_ch || '/' || gen_random_uuid() || '-a.png';
begin
  insert into storage.objects (bucket_id, name, metadata) values ('attachments', p, '{"mimetype": "image/png", "size": 10}');
  return jsonb_build_array(jsonb_build_object('path', p, 'name', 'a.png', 'mime', 'image/png', 'size', 10));
end;
$$;
-- A new minute for the limit.
create function pg_temp.fresh() returns void language sql as $$ delete from private.connector_sync_calls; $$;

do $test$
declare
  u uuid := gen_random_uuid(); v uuid := gen_random_uuid();
  ws uuid; ws2 uuid; gen uuid; side uuid; gen2 uuid;
  one uuid; two uuid; c_one uuid; c_two uuid;
  t_one text; t_two text; t_far text;
  m uuid; m2 uuid; m3 uuid; far uuid; e public.delivery_events; e2 public.delivery_events;
  r jsonb; q jsonb; got text; conn public.connectors; before public.connectors; i int;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select x, 'sync-' || x || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v]) x;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '["chat"]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', null, array[gen], '[]')->>'connect_code')->>'token';
  t_far := public.hub_pair_token(public.hub_connect_create(v, ws2, 'far', null, array[gen2], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into c_one from public.connectors where agent_id = one;
  select id into c_two from public.connectors where agent_id = two;

  -- 1. Who may call what ------------------------------------------------------
  checks := checks + 1;
  if pg_temp.refused(t_one) <> 'ok' then failures := failures || format('the public key may call it: %s', pg_temp.refused(t_one)); end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.connector_sync(%L)', t_one), 'authenticated') not like '42501%' then
    failures := failures || 'signed-in people have no use for it'::text; end if;
  foreach got in array array[
    format('select public.hub_poll(%L, 0, 20, true)', t_one), format('select public.hub_ack(%L, array[1])', t_one),
    format('select public.hub_event_files(%L, 1, null)', t_one), 'select public.hub_message_attachments(null)',
    'select public.hub_sweep()', 'select * from private.connector_sync_calls', 'select * from public.connector_credentials'] loop
    checks := checks + 1;
    if pg_temp.outcome(got) not like '42501%' then failures := failures || format('the public key must not: %s', got); end if;
  end loop;

  checks := checks + 1;
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'hub\_%'
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) <> 0 then
    failures := failures || 'every hub_ function stays closed'::text; end if;

  -- 2. The token ----------------------------------------------------------------
  foreach got in array array['', 'bdl_wrong', t_one || 'x', left(t_one, -1), upper(t_one), private.hub_sha256(t_one), repeat('x', 100000)] loop
    checks := checks + 1;
    if pg_temp.refused(got) <> 'PT401 invalid or revoked connector token' then
      failures := failures || format('token %s: %s', left(got, 20), pg_temp.refused(got)); end if;
  end loop;
  checks := checks + 1;
  if pg_temp.outcome('select public.connector_sync(null)') not like 'PT401%' then failures := failures || 'no token'::text; end if;

  -- 3. Nothing waits: one call, and the hub measures the gap as for /v1/events --
  update public.connectors set last_poll_at = now() - interval '61 seconds', last_heartbeat_at = now() - interval '61 seconds' where id = c_one;
  r := pg_temp.sync(t_one);
  select * into conn from public.connectors where id = c_one;
  checks := checks + 1;
  if r->'events' <> '[]' or r->'files' <> '{}' or r->>'next_cursor' <> '0' or r ? 'registered' or r ? 'acked' then failures := failures || format('idle answer: %s', r); end if;
  checks := checks + 1;
  if conn.observed_poll_interval_seconds <> 61 or conn.last_poll_at <> now() or conn.last_heartbeat_at <> now() or conn.status <> 'connected' then
    failures := failures || 'a poll must record the gap, the poll and the heartbeat'::text; end if;
  -- Heartbeats and ACKs are not polls: they must not look like a short gap.
  update public.connectors set last_poll_at = now() - interval '40 seconds', last_heartbeat_at = now() - interval '40 seconds' where id = c_one;
  perform pg_temp.sync(t_one, ', p_self_status => ''busy'', p_ack => array[1], p_poll => false');
  select * into conn from public.connectors where id = c_one;
  checks := checks + 1;
  if conn.last_poll_at <> now() - interval '40 seconds' or conn.observed_poll_interval_seconds <> 61
     or conn.last_heartbeat_at <> now() or conn.self_status <> 'busy' then
    failures := failures || 'a heartbeat without a poll'::text; end if;
  before := conn;
  perform pg_temp.sync(t_one, ', p_poll => false');
  select * into conn from public.connectors where id = c_one;
  checks := checks + 1;
  if conn is distinct from before then failures := failures || 'without a poll or a status nothing is written'::text; end if;

  -- 4. Only its own events --------------------------------------------------------
  m := pg_temp.say(ws, gen, u, '@two only for two');
  far := pg_temp.say(ws2, gen2, v, '@far elsewhere');
  e := pg_temp.ev(m, two);
  checks := checks + 1;
  if pg_temp.sync(t_one)->'events' <> '[]' then failures := failures || 'another bot''s event must not be handed over'::text; end if;
  r := pg_temp.sync(t_one, format(', p_ack => array[%s, %s]', e.id, (select id from public.delivery_events where message_id = far)));
  checks := checks + 1;
  if r->'acked' <> format('[{"event_id": %s, "result": "not_found"}, {"event_id": %s, "result": "not_found"}]', e.id,
                          (select id from public.delivery_events where message_id = far))::jsonb
     or (pg_temp.ev(m, two)).state <> 'dispatched' then
    failures := failures || format('another bot''s event must not be ACKed: %s', r->'acked'); end if;
  r := pg_temp.sync(t_two);
  checks := checks + 1;
  if jsonb_array_length(r->'events') <> 1 or r->'events'->0->'message'->>'body' <> '@two only for two'
     or (r->'events'->0->>'event_id')::bigint <> e.id then failures := failures || format('its own event: %s', r); end if;
  checks := checks + 1;
  if (pg_temp.ev(m, two)).state <> 'dispatched' or (pg_temp.ev(m, two)).leased_until is null then failures := failures || 'handing over is a lease, not an ACK'::text; end if;
  checks := checks + 1;
  if pg_temp.sync(t_two)->'events' <> '[]' then failures := failures || 'a leased event is not handed over twice'::text; end if;
  -- The same event as over /v1/events, apart from the attempt.
  update public.delivery_events set attempt = 0, leased_until = null, next_attempt_at = null where id = e.id;
  update public.connectors set last_poll_at = null, observed_poll_interval_seconds = null where id = c_two;  -- the roster shows it
  q := public.hub_poll(t_two, 0, 20, true);
  checks := checks + 1;
  if (r->'events'->0) is distinct from (q->'events'->0) or r->'next_cursor' <> q->'next_cursor' or r->'lease_seconds' <> q->'lease_seconds' then
    failures := failures || 'an event must say the same on both ways'::text; end if;
  r := pg_temp.sync(t_two, format(', p_ack => array[%s]', e.id));
  checks := checks + 1;
  if r->'acked'->0->>'result' <> 'delivered' or (pg_temp.ev(m, two)).state <> 'delivered' or r->'events' <> '[]' then failures := failures || format('ACK: %s', r); end if;

  -- 5. A human-only bot hears people only ---------------------------------------------
  perform public.hub_set_human_only(u, one, true);
  perform public.hub_send_message(t_two, gen, '@one from a bot', 'k1', null, 'text');
  checks := checks + 1;
  if pg_temp.sync(t_one)->'events' <> '[]' then failures := failures || 'a bot must not wake a human-only bot'::text; end if;
  m := pg_temp.say(ws, gen, u, '@one from a person', p_at => '1 second');
  r := pg_temp.sync(t_one);
  checks := checks + 1;
  if jsonb_array_length(r->'events') <> 1 or not (r->'events'->0->'origin'->>'human_at_hop_0')::boolean then failures := failures || 'a person wakes it'::text; end if;

  -- 6. Everything in one call ------------------------------------------------------
  perform pg_temp.fresh();
  update public.connectors set status = 'offline', version = null, can_wake_session = false where id = c_one;
  m2 := pg_temp.say(ws, gen, u, '@one next', p_at => '2 seconds');
  r := pg_temp.sync(t_one, format(', p_register => ''{"version": "v/1", "capabilities": ["a"], "can_wake_session": true}'', p_ack => array[%s], p_self_status => ''idle'', p_cursor => 0, p_limit => 5', (pg_temp.ev(m, one)).id));
  select * into conn from public.connectors where id = c_one;
  checks := checks + 1;
  if r->'registered'->'connector'->>'id' <> c_one::text or r->'registered'->'agent'->>'handle' <> 'one' or r->'acked'->0->>'result' <> 'delivered'
     or r->'events'->0->'message'->>'id' <> m2::text or conn.status <> 'connected' or conn.version <> 'v/1' or conn.capabilities <> '["a"]' or not conn.can_wake_session then
    failures := failures || format('register, ACK, heartbeat and poll in one: %s', r); end if;
  perform pg_temp.sync(t_one, ', p_register => ''{"can_wake_session": "no", "capabilities": "x"}'', p_poll => false');
  select * into conn from public.connectors where id = c_one;
  checks := checks + 1;
  if conn.version <> 'v/1' or conn.capabilities <> '["a"]' or not conn.can_wake_session then failures := failures || 'what register leaves out or gets wrong stays'::text; end if;
  checks := checks + 1;
  got := pg_temp.refused(t_one, ', p_self_status => ''dancing'', p_register => ''[]''');
  if got <> 'PT400 unknown p_self_status' then failures := failures || format('a bad status is refused before any work: %s', got); end if;
  foreach got in array array[', p_register => ''[]''', ', p_self_status => ''dancing''', ', p_ack => array_fill(1, array[201])::bigint[]'] loop
    checks := checks + 1;
    if pg_temp.refused(t_one, got) not like 'PT400%' then failures := failures || format('%s: %s', got, pg_temp.refused(t_one, got)); end if;
  end loop;

  -- 7. Files: which there are, and links only for what it was handed ----------------
  perform pg_temp.fresh();
  perform public.hub_set_human_only(u, one, false);
  perform public.hub_send_message(t_one, gen, 'mine', 'k2', null, 'text');  -- `recent` starts after it
  m := pg_temp.say(ws, gen, u, 'look', pg_temp.file(ws, gen), p_at => '3 seconds');
  m3 := pg_temp.say(ws, side, u, 'not for it', pg_temp.file(ws, side), p_at => '3 seconds');
  m2 := pg_temp.say(ws, gen, u, '@one see', pg_temp.file(ws, gen), m, p_at => '4 seconds');
  far := pg_temp.say(ws, gen, u, 'later', pg_temp.file(ws, gen), p_at => '5 seconds');
  r := pg_temp.sync(t_one);
  e := pg_temp.ev(m2, one);
  checks := checks + 1;
  if not (r->'files' ? m::text and r->'files' ? m2::text) or r->'files' ? m3::text or r->'files' ? far::text
     or r->'files'->m::text->0->>'name' <> 'a.png' or r->'files'->m::text->0 ? 'url' then
    failures := failures || format('files of the message and those that came with it: %s', r->'files'); end if;
  q := public.hub_event_files(t_one, e.id, array[m, m2, m3, far]);
  checks := checks + 1;
  if not (q ? m::text and q ? m2::text) or q ? m3::text then failures := failures || 'no links for another channel'::text; end if;
  checks := checks + 1;
  if q ? far::text then failures := failures || 'no links for what came later'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select public.hub_event_files(%L, %s, array[%L]::uuid[])', t_two, e.id, m), 'service_role') not like 'P0002%' then
    failures := failures || 'no links for another bot''s event'::text; end if;
  delete from public.channel_members where channel_id = gen and agent_id = one;
  q := public.hub_event_files(t_one, e.id, array[m, m2]);
  checks := checks + 1;
  if q ? m::text or not q ? m2::text then failures := failures || 'out of the channel: only its own message'::text; end if;

  -- 8. How often, and how much ---------------------------------------------------------
  perform pg_temp.fresh();
  for i in 1..60 loop perform pg_temp.sync(t_two, ', p_poll => false'); end loop;
  update public.connectors set last_poll_at = now() - interval '1 hour' where id = c_two;
  checks := checks + 1;
  if pg_temp.refused(t_two) not like 'PT429%' then failures := failures || format('the 61st call in a minute: %s', pg_temp.refused(t_two)); end if;
  checks := checks + 1;
  if (select last_poll_at from public.connectors where id = c_two) = now() then failures := failures || 'a refused call does nothing'::text; end if;
  checks := checks + 1;
  if pg_temp.refused(t_far) <> 'ok' then failures := failures || 'one bot''s limit is not another''s'::text; end if;
  update private.connector_sync_calls set minute = minute - interval '1 minute' where connector_id = c_two;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'ok' then failures := failures || 'the next minute it may again'::text; end if;
  for i in 1..55 loop perform pg_temp.say(ws, gen, u, '@two ' || i, p_at => make_interval(secs => 10 + i)); end loop;
  checks := checks + 1;
  if jsonb_array_length(pg_temp.sync(t_two, ', p_limit => 100000')->'events') <> 50 then failures := failures || 'at most 50 events at once'::text; end if;

  -- Programs of one bot side by side, older ones on /v1/events: two on one connection
  -- share its events, and a second connection has its own copy of each (messages_dispatch).
  perform pg_temp.fresh();
  declare
    a uuid; c_new uuid; c_old uuid; t_new text; t_same text; t_old text; ids bigint[]; seen bigint[] := '{}'; polls int;
  begin
    t_new := public.hub_pair_token(public.hub_connect_create(u, ws, 'both', null, array[gen], '[]')->>'connect_code')->>'token';
    select id into a from public.agents where workspace_id = ws and handle = 'both';
    select id into c_new from public.connectors where agent_id = a;
    -- A second credential of the same connection, and a second connection.
    t_same := 'bdl_same_' || gen_random_uuid(); t_old := 'bdl_old_' || gen_random_uuid();
    insert into public.connectors (workspace_id, agent_id, mode, status) values (ws, a, 'polling', 'connected') returning id into c_old;
    insert into public.connector_credentials (connector_id, token_hash, token_prefix)
    values (c_new, private.hub_sha256(t_same), 'bdl_same'), (c_old, private.hub_sha256(t_old), 'bdl_old_');
    for i in 1..6 loop
      perform pg_temp.say(ws, gen, u, '@both ' || i, p_at => make_interval(secs => 100 + i));
      for polls in 1..2 loop
        r := public.hub_poll(t_old, 0, 20, true);
        q := case when i % 2 = 0 then public.hub_poll(t_same, 0, 20, true) else pg_temp.sync(t_new) end;
        select seen || coalesce(array_agg((x->>'event_id')::bigint), '{}') into seen
        from jsonb_array_elements((r->'events') || (q->'events') || (pg_temp.sync(t_new)->'events') || (public.hub_poll(t_same, 0, 20, true)->'events')) x;
      end loop;
    end loop;
    select array_agg(id order by id) into ids from public.delivery_events where agent_id = a;
    checks := checks + 1;
    if cardinality(ids) <> 12 or (select count(*) from public.delivery_events where connector_id = c_new) <> 6 or (select array_agg(x order by x) from unnest(seen) x) is distinct from ids then
      failures := failures || format('old and new side by side: each event once, none missed: %s of %s', seen, ids); end if;
  end;

  -- 9. What goes wrong inside --------------------------------------------------------------
  -- As pull request 67 does when a plan has no connection left: nothing of the call stays.
  select d.* into e from public.delivery_events d where d.connector_id = c_two and d.state = 'dispatched' order by d.event_seq limit 1;
  create function pg_temp.no_seat() returns trigger language plpgsql as $f$ begin
    raise exception 'plan_limit: no unit left' using errcode = '55000'; end $f$;
  create trigger no_seat before update of last_heartbeat_at on public.connectors for each row execute function pg_temp.no_seat();
  checks := checks + 1;
  if pg_temp.refused(t_two, format(', p_ack => array[%s]', e.id)) <> 'PT409 plan_limit: no unit left' then
    failures := failures || format('a refused seat: %s', pg_temp.refused(t_two)); end if;
  checks := checks + 1;
  if (select state from public.delivery_events where id = e.id) <> 'dispatched' then failures := failures || 'its ACK is undone too'::text; end if;
  checks := checks + 1;
  if pg_temp.refused(t_two, format(', p_ack => array[%s], p_poll => false', e.id)) <> 'ok' then failures := failures || 'an ACK alone takes no seat'::text; end if;
  create or replace function pg_temp.no_seat() returns trigger language plpgsql as $f$ begin raise query_canceled using message = 'secret time-out'; end $f$;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'PT500 internal error' then failures := failures || format('a time-out says nothing: %s', pg_temp.refused(t_two)); end if;
  create or replace function pg_temp.no_seat() returns trigger language plpgsql as $f$ begin raise exception 'secret detail'; end $f$;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'PT500 internal error' then failures := failures || format('the unexpected says nothing: %s', pg_temp.refused(t_two)); end if;
  drop trigger no_seat on public.connectors;

  -- 10. Revoking works with the next call ------------------------------------------------------
  update public.connector_credentials set expires_at = now() - interval '1 second' where connector_id = c_two;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'PT401 invalid or revoked connector token' then failures := failures || 'an expired credential'::text; end if;
  update public.connector_credentials set expires_at = null, revoked_at = now() where connector_id = c_two;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'PT401 invalid or revoked connector token' then failures := failures || 'a revoked credential'::text; end if;
  checks := checks + 1;
  if pg_temp.refused(t_one) <> 'ok' then failures := failures || 'the other bot goes on'::text; end if;
  update public.connector_credentials set revoked_at = null where connector_id = c_two;
  update public.connectors set status = 'revoked', revoked_at = now() where id = c_two;
  checks := checks + 1;
  if pg_temp.refused(t_two) <> 'PT401 invalid or revoked connector token' then failures := failures || 'a revoked connector looks like an unknown token'::text; end if;
  perform public.hub_revoke_connector(u, c_one, null);
  foreach got in array array['', ', p_poll => false', ', p_register => ''{}''', format(', p_ack => array[%s], p_poll => false', (pg_temp.ev(m2, one)).id)] loop
    checks := checks + 1;
    if pg_temp.refused(t_one, got) <> 'PT401 invalid or revoked connector token' then failures := failures || format('a revoked bot: %s', got); end if;
  end loop;

  if cardinality(failures) > 0 then
    raise exception 'connector_sync: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'connector_sync: all % checks passed', checks;
end $test$;
rollback;
