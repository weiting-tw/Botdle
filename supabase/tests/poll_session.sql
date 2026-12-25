-- Checks for the poll_session migration: a connector that says which run it is
-- (header X-Botdle-Session) gets a message again after 3 seconds when it asks
-- from the cursor it was handed out to, and no other program does. Run as the
-- database owner on a scratch database that has every migration applied;
-- everything is rolled back. Runs every check, then raises if any failed.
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
  select c.workspace_id, c.id, 'human', c.created_by, '@sess ' || p_label
    from public.channels c join public.workspaces w on w.id = c.workspace_id
    join auth.users u on u.id = w.owner_id
   where u.email = 'sess@example.test' and c.name = 'general'
  returning id;
$$;
create function pg_temp.ev(p_msg uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg;
$$;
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
-- What was handed over, as 'label:attempt,...'; '' for nothing. p_ses is the
-- session header, null for none; 'raw:x' sets request.headers to x as it is.
create function pg_temp.poll(p_way text, p_tok text, p_cur bigint, p_ses text) returns text language plpgsql as $$
declare
  r jsonb;
begin
  perform set_config('request.headers', case when p_ses like 'raw:%' then substr(p_ses, 5)
    else json_build_object('x-botdle-session', p_ses)::text end, true);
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
-- private.poll_session() with request.headers as given: 'none', the id or the error.
create function pg_temp.session_of(p_headers text) returns text language plpgsql as $$
begin
  perform set_config('request.headers', p_headers, true);
  return coalesce(private.poll_session()::text, 'none');
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- A fresh start: the bot registers, gets and ACKs A0 (at cursor 0) and A (at
-- A0), then is handed B at A's cursor and says nothing. got must be
-- 'A0:1 A:1 B:1'. p_gap puts an ACKed event, gap, between A and B.
create function pg_temp.prime(p_way text, p_tok text, p_conn uuid, p_ses text, p_gap boolean default false,
  out older bigint, out cur bigint, out gap bigint, out a uuid, out b uuid, out got text) language plpgsql as $$
declare
  m uuid;
begin
  perform pg_temp.reset(p_conn);
  perform pg_temp.register(p_way, p_tok);
  perform pg_temp.age(p_conn, '1 second');
  m := pg_temp.say('A0');
  got := pg_temp.poll(p_way, p_tok, 0, p_ses);
  perform pg_temp.ack(p_way, p_tok, m);
  older := (pg_temp.ev(m)).event_seq;
  a := pg_temp.say('A');
  got := got || ' ' || pg_temp.poll(p_way, p_tok, older, p_ses);
  perform pg_temp.ack(p_way, p_tok, a);
  cur := (pg_temp.ev(a)).event_seq;
  if p_gap then
    m := pg_temp.say('G');
    update public.delivery_events set state = 'delivered' where message_id = m;
    gap := (pg_temp.ev(m)).event_seq;
  end if;
  b := pg_temp.say('B');
  got := got || ' ' || pg_temp.poll(p_way, p_tok, cur, p_ses);
end;
$$;
-- The log's `unreceived` of one delivery of a message.
create function pg_temp.unreceived(p_msg uuid, p_attempt integer) returns text language sql as $$
  select string_agg(coalesce(l.detail->>'unreceived', 'null'), ',') from public.message_state_log l
   where l.delivery_event_id = (pg_temp.ev(p_msg)).id and l.state = 'dispatched' and l.attempt = p_attempt;
$$;
-- Null when the check passed.
create function pg_temp.miss(p_what text, p_got text, p_want text) returns text language sql as $$
  select case when p_got is distinct from p_want
    then format('%s: got "%s", want "%s"', p_what, p_got, p_want) end;
$$;

do $test$
declare
  u uuid := gen_random_uuid(); ws uuid; gen uuid; conn uuid; tok text;
  s1 constant text := 'abcdef01-2345-4789-abcd-ef0123456789';
  s2 constant text := 'fedcba98-7654-4321-bcde-fa9876543210';
  way text; kind text; ses text; other text; t text;
  cur bigint; older bigint; at_cur bigint; a_msg uuid; b_msg uuid; l_msg uuid; n_msg uuid; m uuid; p record; i integer;
  -- One entry for each check, null when it passed.
  failures text[] := '{}'; checks integer;
begin
  -- 8. Before anything has set request.headers, and then what is no session.
  failures := failures || pg_temp.miss('8 never set', coalesce(private.poll_session()::text, 'none'), 'none');
  failures := failures || pg_temp.miss('8 valid', pg_temp.session_of(json_build_object('x-botdle-session', s1)::text), s1);
  foreach t in array array[
    '{"x-botdle-session":"not-a-uuid"}',
    json_build_object('x-botdle-session', upper(s1))::text,
    json_build_object('x-botdle-session', 'x' || s1)::text,
    json_build_object('x-botdle-session', s1 || 'x')::text,
    '{"x-botdle-session":""}',
    '{"x-botdle-session":null}',
    '{}',
    ''] loop
    failures := failures || pg_temp.miss('8 headers <' || t || '>', pg_temp.session_of(t), 'none');
  end loop;
  failures := failures || pg_temp.miss('8 anon', has_function_privilege('anon', 'private.poll_session()', 'execute')::text, 'false');
  failures := failures || pg_temp.miss('8 authenticated', has_function_privilege('authenticated', 'private.poll_session()', 'execute')::text, 'false');
  failures := failures || pg_temp.miss('8 service_role', has_function_privilege('service_role', 'private.poll_session()', 'execute')::text, 'true');

  insert into auth.users (id, email, aud, role) values (u, 'sess@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  tok := public.hub_pair_token(public.hub_connect_create(u, ws, 'sess', null, array[gen], '[]')->>'connect_code')->>'token';
  select k.id into conn from public.connectors k join public.agents g on g.id = k.agent_id where g.workspace_id = ws and g.handle = 'sess';

  foreach way in array array['hub_poll', 'connector_sync'] loop
    -- 1. The same session and cursor, where the cursor alone proves nothing.
    foreach kind in array array['cursor 0', 'registered since', 'cursor event waited'] loop
      if kind = 'cursor 0' then
        perform pg_temp.reset(conn);
        perform pg_temp.register(way, tok);
        perform pg_temp.age(conn, '1 second');
        cur := 0;
        b_msg := pg_temp.say('B');
        t := pg_temp.poll(way, tok, cur, s1);
        failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' setup', t, 'B:1');
      elsif kind = 'registered since' then
        perform pg_temp.reset(conn);
        a_msg := pg_temp.say('A');
        t := pg_temp.poll(way, tok, 0, s1);
        perform pg_temp.ack(way, tok, a_msg);
        cur := (pg_temp.ev(a_msg)).event_seq;
        perform pg_temp.age(conn, '1 second');
        perform pg_temp.register(way, tok);
        perform pg_temp.age(conn, '1 second');
        b_msg := pg_temp.say('B');
        t := t || ' ' || pg_temp.poll(way, tok, cur, s1);
        failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' setup', t || ' ' ||
          ((select registered_at from public.connectors where id = conn) > (pg_temp.ev(a_msg)).handed_at), 'A:1 B:1 true');
      else
        perform pg_temp.reset(conn);
        perform pg_temp.register(way, tok);
        perform pg_temp.age(conn, '1 second');
        a_msg := pg_temp.say('A');
        t := pg_temp.poll(way, tok, 0, s2);
        perform pg_temp.age(conn, '80 seconds');
        t := t || ' ' || pg_temp.poll(way, tok, 0, s1);
        perform pg_temp.ack(way, tok, a_msg);
        cur := (pg_temp.ev(a_msg)).event_seq;
        b_msg := pg_temp.say('B');
        t := t || ' ' || pg_temp.poll(way, tok, cur, s1);
        failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' setup',
          t || ' ' || (pg_temp.ev(a_msg)).handed_twice, 'A:1 A:2 B:1 true');
      end if;
      perform pg_temp.age(conn, '1 second');
      failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' after 1 s', pg_temp.poll(way, tok, cur, s1), '');
      perform pg_temp.age(conn, '3 seconds');
      failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' lease still running', ((pg_temp.ev(b_msg)).leased_until > now())::text, 'true');
      failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' after 4 s', pg_temp.poll(way, tok, cur, s1), 'B:2');
      failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' log', pg_temp.unreceived(b_msg, 2), 'true');
      failures := failures || pg_temp.miss(way || ' 1 ' || kind || ' not twice', (pg_temp.ev(b_msg)).handed_twice::text, 'false');
    end loop;

    -- 2. Another session waits for the lease, and then the message is its own.
    p := pg_temp.prime(way, tok, conn, s1);
    failures := failures || pg_temp.miss(way || ' 2 setup', p.got, 'A0:1 A:1 B:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 2 other after 4 s', pg_temp.poll(way, tok, p.cur, s2), '');
    perform pg_temp.age(conn, '26 seconds');
    failures := failures || pg_temp.miss(way || ' 2 other after 30 s', pg_temp.poll(way, tok, p.cur, s2), '');
    perform pg_temp.age(conn, '32 seconds');
    failures := failures || pg_temp.miss(way || ' 2 other after 62 s', pg_temp.poll(way, tok, p.cur, s2), 'B:2');
    failures := failures || pg_temp.miss(way || ' 2 log', pg_temp.unreceived(p.b, 2), 'false');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 2 first, no longer its own', pg_temp.poll(way, tok, p.cur, s1), '');
    failures := failures || pg_temp.miss(way || ' 2 second, its own', pg_temp.poll(way, tok, p.cur, s2), 'B:3');

    -- 3. Handed out with a session and asked without, and the other way round.
    -- The cursor alone would prove it: A was handed out once, after the register.
    foreach kind in array array['asked without', 'asked with'] loop
      ses := case kind when 'asked without' then s1 end;
      other := case kind when 'asked with' then s1 end;
      p := pg_temp.prime(way, tok, conn, ses);
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' setup', p.got || ' ' ||
        (not (pg_temp.ev(p.a)).handed_twice and (pg_temp.ev(p.a)).handed_at > (select registered_at from public.connectors where id = conn))
        || ' ' || coalesce((pg_temp.ev(p.b)).handed_session::text, 'none'), 'A0:1 A:1 B:1 true ' || coalesce(ses, 'none'));
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' after 4 s', pg_temp.poll(way, tok, p.cur, other), '');
      perform pg_temp.age(conn, '58 seconds');
      failures := failures || pg_temp.miss(way || ' 3 ' || kind || ' after 62 s', pg_temp.poll(way, tok, p.cur, other), 'B:2');
    end loop;

    -- 4. Without any session the old rule holds.
    p := pg_temp.prime(way, tok, conn, null);
    failures := failures || pg_temp.miss(way || ' 4 sole setup', p.got, 'A0:1 A:1 B:1');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 4 sole after 4 s', pg_temp.poll(way, tok, p.cur, null), 'B:2');
    failures := failures || pg_temp.miss(way || ' 4 sole log', pg_temp.unreceived(p.b, 2), 'true');
    p := pg_temp.prime(way, tok, conn, null);
    perform pg_temp.age(conn, '1 second');
    perform pg_temp.register(way, tok);
    failures := failures || pg_temp.miss(way || ' 4 registered setup', p.got || ' ' ||
      ((select registered_at from public.connectors where id = conn) > (pg_temp.ev(p.a)).handed_at), 'A0:1 A:1 B:1 true');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 4 registered after 4 s', pg_temp.poll(way, tok, p.cur, null), '');

    -- 5. The same session from another cursor waits. The newer one is still
    -- below B, or B's number alone would hold it back.
    foreach kind in array array['older cursor', 'cursor 0', 'newer cursor'] loop
      p := pg_temp.prime(way, tok, conn, s1, true);
      at_cur := case kind when 'older cursor' then p.older when 'cursor 0' then 0 else p.gap end;
      failures := failures || pg_temp.miss(way || ' 5 ' || kind || ' setup', p.got || ' ' ||
        (p.older < p.cur and p.cur < p.gap and p.gap < (pg_temp.ev(p.b)).event_seq), 'A0:1 A:1 B:1 true');
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 5 ' || kind || ' after 4 s', pg_temp.poll(way, tok, at_cur, s1), '');
      perform pg_temp.age(conn, '58 seconds');
      failures := failures || pg_temp.miss(way || ' 5 ' || kind || ' after 62 s', pg_temp.poll(way, tok, at_cur, s1), 'B:2');
    end loop;

    -- 6. L comes late: its number is below the cursor N that it was handed out
    -- to, so asking from N again says nothing about it.
    foreach kind in array array['sessions', 'no sessions'] loop
      ses := case kind when 'sessions' then s1 end;
      other := case kind when 'sessions' then s2 end;
      perform pg_temp.reset(conn);
      perform pg_temp.register(way, tok);
      perform pg_temp.age(conn, '1 second');
      l_msg := pg_temp.say('L');
      t := pg_temp.poll(way, tok, 0, other);
      n_msg := pg_temp.say('N');
      t := t || ' ' || pg_temp.poll(way, tok, (pg_temp.ev(l_msg)).event_seq, ses);
      perform pg_temp.ack(way, tok, n_msg);
      cur := (pg_temp.ev(n_msg)).event_seq;
      perform pg_temp.age(conn, '80 seconds');
      t := t || ' ' || pg_temp.poll(way, tok, cur, ses);
      failures := failures || pg_temp.miss(way || ' 6 ' || kind || ' setup', t || ' ' ||
        ((pg_temp.ev(l_msg)).event_seq < cur) || ' ' || ((pg_temp.ev(l_msg)).handed_cursor = cur) || ' ' ||
        (not (pg_temp.ev(n_msg)).handed_twice and (pg_temp.ev(n_msg)).handed_at > (select registered_at from public.connectors where id = conn))
        || ' ' || coalesce((pg_temp.ev(l_msg)).handed_session::text, 'none'),
        'L:1 N:1 L:2 true true true ' || coalesce(ses, 'none'));
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 6 ' || kind || ' after 4 s', pg_temp.poll(way, tok, cur, ses), '');
      perform pg_temp.age(conn, '62 seconds');
      failures := failures || pg_temp.miss(way || ' 6 ' || kind || ' after its lease', pg_temp.poll(way, tok, cur, ses), 'L:3');
    end loop;

    -- 7. What was ACKed never comes again.
    p := pg_temp.prime(way, tok, conn, s1);
    perform pg_temp.ack(way, tok, p.b);
    failures := failures || pg_temp.miss(way || ' 7 ack setup', p.got || ' ' || (pg_temp.ev(p.b)).state, 'A0:1 A:1 B:1 delivered');
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 7 ack after 4 s', pg_temp.poll(way, tok, p.cur, s1), '');
    perform pg_temp.age(conn, '58 seconds');
    failures := failures || pg_temp.miss(way || ' 7 ack after 62 s', pg_temp.poll(way, tok, p.cur, s1), '');
    -- Deliveries 2 to 4 come early, the 5th does not.
    p := pg_temp.prime(way, tok, conn, s1);
    failures := failures || pg_temp.miss(way || ' 7 cap setup', p.got, 'A0:1 A:1 B:1');
    for i in 2..4 loop
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 7 delivery ' || i, pg_temp.poll(way, tok, p.cur, s1), 'B:' || i);
    end loop;
    perform pg_temp.age(conn, '4 seconds');
    failures := failures || pg_temp.miss(way || ' 7 fifth after 4 s', pg_temp.poll(way, tok, p.cur, s1), '');
    -- 60 s of lease and 2 minutes of backoff.
    perform pg_temp.age(conn, '178 seconds');
    failures := failures || pg_temp.miss(way || ' 7 fifth after 182 s', pg_temp.poll(way, tok, p.cur, s1), 'B:5');

    -- 8. A header that is no session, through the whole call: as without one.
    foreach ses in array array[
      'not-a-uuid', upper(s1), '', 'raw:{}', 'raw:'] loop
      p := pg_temp.prime(way, tok, conn, ses);
      failures := failures || pg_temp.miss(way || ' 8 <' || ses || '> setup',
        p.got || ' ' || ((pg_temp.ev(p.b)).handed_session is null), 'A0:1 A:1 B:1 true');
      perform pg_temp.age(conn, '4 seconds');
      failures := failures || pg_temp.miss(way || ' 8 <' || ses || '> after 4 s', pg_temp.poll(way, tok, p.cur, ses), 'B:2');
    end loop;
  end loop;

  checks := cardinality(failures);
  failures := array_remove(failures, null);
  if cardinality(failures) > 0 then
    raise exception 'poll_session: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, '; ');
  end if;
  raise notice 'poll_session: all % checks passed', checks;
end;
$test$;

rollback;
