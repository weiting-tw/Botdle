-- Checks for the redeliver_unreceived migration: a poll from the cursor that a
-- message was handed out to gets it again after 3 seconds, when only one program
-- can have that cursor. Run as the database owner on a scratch database that has
-- every migration applied; everything is rolled back. Runs every check, then
-- raises if any failed.
--
-- All of it is one transaction, so now() stands still: time passes by moving the
-- bot's own timestamps back (pg_temp.age).
begin;

create function pg_temp.age(p_conn uuid, p_by interval) returns void language sql as $$
  update public.delivery_events
     set handed_at = handed_at - p_by, leased_until = leased_until - p_by, next_attempt_at = next_attempt_at - p_by
   where connector_id = p_conn;
  update public.connectors set registered_at = registered_at - p_by where id = p_conn;
$$;
-- Ends what earlier checks left open, and forgets that the bot ever registered.
create function pg_temp.reset(p_conn uuid) returns void language sql as $$
  update public.delivery_events set state = 'delivered', leased_until = null, next_attempt_at = null
   where connector_id = p_conn and state in ('dispatched', 'accepted', 'processing');
  update public.connectors set registered_at = null where id = p_conn;
  delete from private.connector_sync_calls where connector_id = p_conn;
$$;
create function pg_temp.say(p_label text) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  select c.workspace_id, c.id, 'human', c.created_by, '@redo ' || p_label
    from public.channels c join public.workspaces w on w.id = c.workspace_id
    join auth.users u on u.id = w.owner_id
   where u.email = 'redo@example.test' and c.name = 'general'
  returning id;
$$;
create function pg_temp.ev(p_msg uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg;
$$;
-- The three calls of a bot, through either way in.
create function pg_temp.register(p_way text, p_tok text) returns void language plpgsql as $$
begin
  if p_way = 'hub_poll' then
    perform public.hub_register(p_tok, null, null, null, null);
  else
    perform public.connector_sync(p_tok, p_register => '{}', p_poll => false);
  end if;
end;
$$;
create function pg_temp.ack(p_way text, p_tok text, p_msg uuid) returns void language plpgsql as $$
begin
  if p_way = 'hub_poll' then
    perform public.hub_ack(p_tok, array[(pg_temp.ev(p_msg)).id]);
  else
    perform public.connector_sync(p_tok, p_ack => array[(pg_temp.ev(p_msg)).id], p_poll => false);
  end if;
end;
$$;
-- What was handed over, as 'label:attempt,...'; '' for nothing.
create function pg_temp.poll(p_way text, p_tok text, p_cur bigint) returns text language plpgsql as $$
declare
  r jsonb;
begin
  if p_way = 'hub_poll' then
    r := public.hub_poll(p_tok, p_cur, 20, true);
  else
    r := public.connector_sync(p_tok, p_cursor => p_cur);
  end if;
  return coalesce((select string_agg(split_part(e->'message'->>'body', ' ', 2) || ':' || (e->>'attempt'), ',' order by (e->>'seq')::bigint)
                     from jsonb_array_elements(r->'events') e), '');
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- A fresh start: the bot gets and ACKs A0 (at cursor 0) and A (at A0), then is
-- handed B at A's cursor and says nothing. got must be 'A0:1 A:1 B:1'.
create function pg_temp.prime(p_way text, p_tok text, p_conn uuid, p_register boolean default true,
  out older bigint, out cur bigint, out b uuid, out got text) language plpgsql as $$
declare
  m uuid;
begin
  perform pg_temp.reset(p_conn);
  if p_register then
    perform pg_temp.register(p_way, p_tok);
    perform pg_temp.age(p_conn, '1 second');
  end if;
  m := pg_temp.say('A0');
  got := pg_temp.poll(p_way, p_tok, 0);
  perform pg_temp.ack(p_way, p_tok, m);
  older := (pg_temp.ev(m)).event_seq;
  m := pg_temp.say('A');
  got := got || ' ' || pg_temp.poll(p_way, p_tok, older);
  perform pg_temp.ack(p_way, p_tok, m);
  cur := (pg_temp.ev(m)).event_seq;
  b := pg_temp.say('B');
  got := got || ' ' || pg_temp.poll(p_way, p_tok, cur);
end;
$$;
-- Null when the check passed.
create function pg_temp.miss(p_what text, p_got text, p_want text) returns text language sql as $$
  select case when p_got is distinct from p_want
    then format('%s: got "%s", want "%s"', p_what, p_got, p_want) end;
$$;

do $test$
declare
  u uuid := gen_random_uuid(); ws uuid; gen uuid; conn uuid; tok text;
  way text; kind text; other bigint; next_cur bigint; c_msg uuid; d_msg uuid; p record; i integer;
  -- One entry for each check, null when it passed.
  failures text[] := '{}'; checks integer;
begin
  insert into auth.users (id, email, aud, role) values (u, 'redo@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  tok := public.hub_pair_token(public.hub_connect_create(u, ws, 'redo', null, array[gen], '[]')->>'connect_code')->>'token';
  select k.id into conn from public.connectors k join public.agents a on a.id = k.agent_id where a.workspace_id = ws and a.handle = 'redo';

  foreach way in array array['hub_poll', 'connector_sync'] loop
    -- 1. The answer with B got lost: the same cursor gets it after 3 seconds.
    p := pg_temp.prime(way, tok, conn);
    failures := failures || pg_temp.miss(way || ' 1 setup', p.got, 'A0:1 A:1 B:1');
    perform pg_temp.age(conn, '1 second');
    failures := failures || pg_temp.miss(way || ' 1 after 1 s', pg_temp.poll(way, tok, p.cur), '');
    perform pg_temp.age(conn, '3 seconds');
    failures := failures || pg_temp.miss(way || ' 1 lease still running', ((pg_temp.ev(p.b)).leased_until > now())::text, 'true');
    failures := failures || pg_temp.miss(way || ' 1 after 4 s', pg_temp.poll(way, tok, p.cur), 'B:2');
    failures := failures || pg_temp.miss(way || ' 1 log', (select string_agg(l.detail->>'unreceived', ',') from public.message_state_log l
      where l.delivery_event_id = (pg_temp.ev(p.b)).id and l.state = 'dispatched' and l.attempt = 2), 'true');
    failures := failures || pg_temp.miss(way || ' 1 log, handed out before', (select (now() - (l.detail->>'handed_before')::timestamptz)::text
      from public.message_state_log l where l.delivery_event_id = (pg_temp.ev(p.b)).id and l.attempt = 2 and l.detail ? 'handed_before'), '00:00:04');

    -- 2. An early redelivery does not cost the trust: C, lost at B's cursor.
    perform pg_temp.ack(way, tok, p.b);
    next_cur := (pg_temp.ev(p.b)).event_seq;
    c_msg := pg_temp.say('C');
    failures := failures || pg_temp.miss(way || ' 2 setup', pg_temp.poll(way, tok, next_cur), 'C:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 2 after 4 s', pg_temp.poll(way, tok, next_cur), 'C:2');

    -- One that had to wait for its lease does: C went to another program (cursor
    -- 0), and the first may have it too. So D, at C's cursor, may be in work.
    perform pg_temp.age(conn, '80 seconds');
    failures := failures || pg_temp.miss(way || ' 2 lease ended', pg_temp.poll(way, tok, 0), 'C:3');
    perform pg_temp.ack(way, tok, c_msg);
    next_cur := (pg_temp.ev(c_msg)).event_seq;
    d_msg := pg_temp.say('D');
    failures := failures || pg_temp.miss(way || ' 2 D', pg_temp.poll(way, tok, next_cur), 'D:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 2 D after 4 s', pg_temp.poll(way, tok, next_cur), '');
    -- The next message, handed out once, brings the trust back.
    perform pg_temp.ack(way, tok, d_msg);
    next_cur := (pg_temp.ev(d_msg)).event_seq;
    c_msg := pg_temp.say('E');
    failures := failures || pg_temp.miss(way || ' 2 E', pg_temp.poll(way, tok, next_cur), 'E:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 2 E after 4 s', pg_temp.poll(way, tok, next_cur), 'E:2');

    -- A bot that has not registered since registered_at is there is trusted.
    p := pg_temp.prime(way, tok, conn, false);
    failures := failures || pg_temp.miss(way || ' never registered setup',
      p.got || ' ' || ((select registered_at from public.connectors where id = conn) is null), 'A0:1 A:1 B:1 true');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' never registered', pg_temp.poll(way, tok, p.cur), 'B:2');

    -- 3. It may be another program: B waits for its lease and backoff.
    foreach kind in array array['older cursor', 'cursor 0', 'newer cursor', 'registered since'] loop
      p := pg_temp.prime(way, tok, conn);
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' setup', p.got, 'A0:1 A:1 B:1');
      other := case kind when 'older cursor' then p.older when 'cursor 0' then 0
                         when 'newer cursor' then (pg_temp.ev(p.b)).event_seq else p.cur end;
      if kind = 'registered since' then
        perform pg_temp.age(conn, '1 second');
        perform pg_temp.register(way, tok);
      end if;
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' after 4 s', pg_temp.poll(way, tok, other), '');
      perform pg_temp.age(conn, '26 seconds');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' after 30 s', pg_temp.poll(way, tok, other), '');
      perform pg_temp.age(conn, '32 seconds');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' after 62 s', pg_temp.poll(way, tok, other), 'B:2');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' log', (select string_agg(l.detail->>'unreceived', ',') from public.message_state_log l
        where l.delivery_event_id = (pg_temp.ev(p.b)).id and l.state = 'dispatched' and l.attempt = 2), 'false');
    end loop;

    -- 4. What the bot has ACKed or is working on never goes out again.
    foreach kind in array array['delivered', 'accepted', 'processing'] loop
      p := pg_temp.prime(way, tok, conn);
      if kind = 'delivered' then
        perform pg_temp.ack(way, tok, p.b);
      else
        update public.delivery_events set state = kind::public.lifecycle_state where id = (pg_temp.ev(p.b)).id;
      end if;
      failures := failures || pg_temp.miss(way || ' 4 ' || kind || ' setup',
        p.got || ' ' || (pg_temp.ev(p.b)).state, 'A0:1 A:1 B:1 ' || kind);
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 4 ' || kind || ' after 4 s', pg_temp.poll(way, tok, p.cur), '');
      perform pg_temp.age(conn, '58 seconds');
      failures := failures || pg_temp.miss(way || ' 4 ' || kind || ' after 62 s', pg_temp.poll(way, tok, p.cur), '');
    end loop;

    -- 5. Deliveries 2 to 4 come early, the 5th does not.
    p := pg_temp.prime(way, tok, conn);
    failures := failures || pg_temp.miss(way || ' 5 setup', p.got, 'A0:1 A:1 B:1');
    for i in 2..4 loop
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 5 delivery ' || i, pg_temp.poll(way, tok, p.cur), 'B:' || i);
    end loop;
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 5 fifth after 4 s', pg_temp.poll(way, tok, p.cur), '');
    -- 60 s of lease and 2 minutes of backoff.
    perform pg_temp.age(conn, '178 seconds');
    failures := failures || pg_temp.miss(way || ' 5 fifth after 182 s', pg_temp.poll(way, tok, p.cur), 'B:5');

    -- 6. Trust comes back with the next message received after a register.
    p := pg_temp.prime(way, tok, conn);
    failures := failures || pg_temp.miss(way || ' 6 setup', p.got, 'A0:1 A:1 B:1');
    perform pg_temp.age(conn, '1 second');
    perform pg_temp.register(way, tok);
    perform pg_temp.age(conn, '1 second');
    c_msg := pg_temp.say('C');
    failures := failures || pg_temp.miss(way || ' 6 next message', pg_temp.poll(way, tok, p.cur), 'C:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 6 not yet trusted', pg_temp.poll(way, tok, p.cur), '');
    perform pg_temp.ack(way, tok, c_msg);
    next_cur := (pg_temp.ev(c_msg)).event_seq;
    d_msg := pg_temp.say('D');
    failures := failures || pg_temp.miss(way || ' 6 D', pg_temp.poll(way, tok, next_cur), 'D:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 6 trusted again', pg_temp.poll(way, tok, next_cur), 'D:2');

    -- 7. B was handed out before the migration: it has no handed_at or cursor.
    p := pg_temp.prime(way, tok, conn);
    update public.delivery_events set handed_at = null, handed_cursor = null where id = (pg_temp.ev(p.b)).id;
    failures := failures || pg_temp.miss(way || ' 7 setup',
      p.got || ' ' || (pg_temp.ev(p.b)).attempt || ' ' || ((pg_temp.ev(p.b)).leased_until > now()), 'A0:1 A:1 B:1 1 true');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 7 after 4 s', pg_temp.poll(way, tok, p.cur), '');
    perform pg_temp.age(conn, '58 seconds');
    failures := failures || pg_temp.miss(way || ' 7 after 62 s', pg_temp.poll(way, tok, p.cur), 'B:2');

    -- 8. B is lost, C arrives and moves the cursor past B. B then comes late: the
    -- cursor stays where it is, so asking from there again says nothing about B.
    p := pg_temp.prime(way, tok, conn);
    c_msg := pg_temp.say('C');
    failures := failures || pg_temp.miss(way || ' 8 setup', p.got || ' ' || pg_temp.poll(way, tok, p.cur), 'A0:1 A:1 B:1 C:1');
    perform pg_temp.ack(way, tok, c_msg);
    next_cur := (pg_temp.ev(c_msg)).event_seq;
    perform pg_temp.age(conn, '62 seconds');
    failures := failures || pg_temp.miss(way || ' 8 B late', pg_temp.poll(way, tok, next_cur), 'B:2');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 8 after 4 s', pg_temp.poll(way, tok, next_cur), '');
    perform pg_temp.age(conn, '62 seconds');
    failures := failures || pg_temp.miss(way || ' 8 after its lease', pg_temp.poll(way, tok, next_cur), 'B:3');
  end loop;

  checks := cardinality(failures);
  failures := array_remove(failures, null);
  if cardinality(failures) > 0 then
    raise exception 'redeliver_unreceived: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, '; ');
  end if;
  raise notice 'redeliver_unreceived: all % checks passed', checks;
end;
$test$;

rollback;
