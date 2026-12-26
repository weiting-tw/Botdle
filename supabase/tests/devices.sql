-- Checks for the devices migration: a person sees and ends their own sign-ins, nobody else's, and
-- AI assistants apart from devices. Run as the database owner on a scratch database that has
-- every migration applied (e.g. `supabase start`); everything is rolled back. Runs every check,
-- then raises if any failed. Two at the same time, and Auth itself: http_devices.py.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
grant all on pg_temp.fails, pg_temp.ran to public;
grant usage on sequence pg_temp.fails_n_seq to public;
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
-- What a statement answers to a person on the web page, signed in as p_session; or SQLSTATE and message.
create function pg_temp.page(p_user uuid, p_session uuid, p_sql text, p_more jsonb default '{}', p_role text default 'authenticated') returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', p_role, 'session_id', p_session) || p_more)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into got;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
create function pg_temp.mine(p_user uuid, p_session uuid) returns jsonb language sql as $$
  select pg_temp.page(p_user, p_session, 'select public.my_sign_ins()')::jsonb;
$$;
create function pg_temp.out(p_user uuid, p_session uuid, p_which uuid) returns text language sql as $$
  select pg_temp.page(p_user, p_session, format('select public.sign_out_device(%L)', p_which));
$$;
create function pg_temp.others(p_user uuid, p_session uuid) returns text language sql as $$
  select pg_temp.page(p_user, p_session, 'select public.sign_out_other_devices()');
$$;
create function pg_temp.sign_in(p_user uuid, p_ago interval, p_client uuid default null, p_agent text default 'Browser', p_refreshed interval default null) returns uuid language sql as $$
  insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, user_agent, ip, oauth_client_id)
  values (gen_random_uuid(), p_user, now() - p_ago, now() - p_ago, (now() - p_refreshed) at time zone 'utc', p_agent, '203.0.113.77', p_client)
  returning id;
$$;
create function pg_temp.there(p_session uuid) returns boolean language sql as $$ select exists (select 1 from auth.sessions where id = p_session) $$;
create function pg_temp.client(p_name text) returns uuid language plpgsql as $$
declare id uuid := gen_random_uuid();
begin
  execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (%L, ''dynamic'', ''http://localhost/cb'', ''authorization_code'', %L, ''none'')', id, p_name);
  return id;
end;
$$;
-- What push will have: a row per device that belongs to its sign-in.
create table private.devices_test_push (session_id uuid not null references auth.sessions (id) on delete cascade);

do $test$
declare
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  here uuid; phone uuid; old_ uuid; over_ uuid; bobs uuid; long_ uuid;
  claude uuid; gone uuid; back_ uuid; unused uuid;
  s_claude uuid; s_claude2 uuid; s_gone uuid; s_back uuid; s_back2 uuid; s_unused uuid; s_unused2 uuid; s_bob uuid;
  j jsonb; x jsonb; got text; ws uuid; c_claude uuid; f text;
begin
  insert into auth.users (id, email, aud, role) values
    (a, a || '@example.test', 'authenticated', 'authenticated'), (b, b || '@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(a)->'workspace'->>'id')::uuid;
  here := pg_temp.sign_in(a, '9 days', p_agent => 'Here');
  phone := pg_temp.sign_in(a, '8 days', p_agent => 'Phone', p_refreshed => '2 hours');
  old_ := pg_temp.sign_in(a, '7 days', p_agent => null);
  over_ := pg_temp.sign_in(a, '6 days', p_agent => 'Over');
  update auth.sessions set not_after = now() - interval '1 minute' where id = over_;
  bobs := pg_temp.sign_in(b, '1 day', p_agent => 'Bob');

  -- 1. The devices ------------------------------------------------------------------
  j := pg_temp.mine(a, here);
  perform pg_temp.ok('the devices of the person: this one first, then the one used last',
    (select array_agg(d->>'id' order by n) from jsonb_array_elements(j->'devices') with ordinality v (d, n)) = array[here, phone, old_]::text[], j::text);
  perform pg_temp.ok('only this one is the current one', (select array_agg(d->>'id') from jsonb_array_elements(j->'devices') d where (d->>'current')::boolean) = array[here::text], j::text);
  x := j->'devices'->1;
  perform pg_temp.ok('with what it is and since when', x->>'user_agent' = 'Phone' and (x->>'signed_in_at')::timestamptz = now() - interval '8 days', x::text);
  perform pg_temp.ok('last used is when its token was renewed', (x->>'last_used_at')::timestamptz = now() - interval '2 hours', x::text);
  perform pg_temp.ok('or when it signed in', (j->'devices'->2->>'last_used_at')::timestamptz = now() - interval '7 days' and j->'devices'->2->'user_agent' = 'null', j::text);
  perform pg_temp.ok('no address, and nothing that is not listed here', j::text not like '%203.0.113%'
    and (select array_agg(k order by k) from jsonb_object_keys(x) k) = array['current', 'id', 'last_used_at', 'signed_in_at', 'user_agent'], x::text);
  set local timezone = 'Asia/Taipei';
  perform pg_temp.ok('the same time wherever the database is', (pg_temp.mine(a, here)->'devices'->1->>'last_used_at')::timestamptz = now() - interval '2 hours', '');
  set local timezone = 'UTC';
  perform pg_temp.ok('the other person sees only theirs', pg_temp.mine(b, bobs)->'devices'->0->>'id' = bobs::text and jsonb_array_length(pg_temp.mine(b, bobs)->'devices') = 1, pg_temp.mine(b, bobs)::text);
  long_ := pg_temp.sign_in(b, '2 days', p_agent => repeat('x', 5000));
  perform pg_temp.ok('a long name of a browser is cut', length(pg_temp.mine(b, bobs)->'devices'->1->>'user_agent') = 500, '');

  -- 2. Who may ask --------------------------------------------------------------------
  foreach f in array array['select public.my_sign_ins()', format('select public.sign_out_device(%L)', phone), 'select public.sign_out_other_devices()'] loop
    perform pg_temp.ok('nobody: ' || f, pg_temp.page(null, null, f, p_role => 'anon') like '42501 permission denied%', pg_temp.page(null, null, f, p_role => 'anon'));
    perform pg_temp.ok('not the service role: ' || f, pg_temp.page(null, null, f, p_role => 'service_role') like '42501 permission denied%', '');
    perform pg_temp.ok('an AI assistant with the token of the person: ' || f, pg_temp.page(a, here, f, jsonb_build_object('client_id', gen_random_uuid())) like '42501 sign in on%', '');
    perform pg_temp.ok('a token without a sign-in: ' || f, pg_temp.page(a, null, f) like '28000 signed_out%', pg_temp.page(a, null, f));
    perform pg_temp.ok('one that is no id: ' || f, pg_temp.page(a, null, f, '{"session_id": "x"}') like '28000 signed_out%', '');
    perform pg_temp.ok('a sign-in that is over: ' || f, pg_temp.page(a, gen_random_uuid(), f) like '28000 signed_out%', '');
    perform pg_temp.ok('one past its time: ' || f, pg_temp.page(a, over_, f) like '28000 signed_out%', '');
    perform pg_temp.ok('the sign-in of someone else: ' || f, pg_temp.page(a, bobs, f) like '28000 signed_out%', '');
  end loop;
  perform pg_temp.ok('and none of that ended anything', pg_temp.there(here) and pg_temp.there(phone) and pg_temp.there(old_) and pg_temp.there(bobs));
  perform pg_temp.ok('the table itself stays closed', pg_temp.page(a, here, 'select count(*) from auth.sessions') like '42501%', pg_temp.page(a, here, 'select count(*) from auth.sessions'));
  perform pg_temp.ok('and what the functions use', not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated', 'service_role']) r
    where p.pronamespace = 'private'::regnamespace and p.proname in ('signed_in_now', 'sign_ins_begin', 'end_sign_ins', 'assistant_sign_ins') and has_function_privilege(r, p.oid, 'execute')));
  if exists (select 1 from pg_temp.fails) then
    raise exception 'devices: FAILED, and the rest needs these: %', (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;

  -- 3. Signing one out ------------------------------------------------------------------
  insert into private.devices_test_push values (here), (phone), (old_), (bobs);
  perform pg_temp.ok('someone else''s: nothing', pg_temp.out(a, here, bobs) = '{"signed_out": 0}' and pg_temp.there(bobs), pg_temp.out(a, here, bobs));
  perform pg_temp.ok('one that never was: the same answer', pg_temp.out(a, here, gen_random_uuid()) = '{"signed_out": 0}');
  perform pg_temp.ok('none: the same answer', pg_temp.out(a, here, null) = '{"signed_out": 0}', pg_temp.out(a, here, null));
  got := pg_temp.out(a, here, here);
  perform pg_temp.ok('not the one that asks', got like '22023 this device%' and pg_temp.there(here), got);
  got := pg_temp.out(a, here, phone);
  perform pg_temp.ok('another one of theirs', got = '{"signed_out": 1}' and not pg_temp.there(phone), got);
  perform pg_temp.ok('pressed twice', pg_temp.out(a, here, phone) = '{"signed_out": 0}');
  perform pg_temp.ok('the rest stays', pg_temp.there(here) and pg_temp.there(old_));
  perform pg_temp.ok('what belongs to that sign-in went with it, and only that',
    (select array_agg(session_id order by session_id) from private.devices_test_push) = (select array_agg(v order by v) from unnest(array[here, old_, bobs]) v));
  got := pg_temp.out(a, phone, here);
  perform pg_temp.ok('who was signed out can''t sign out the others', got like '28000 signed_out%' and pg_temp.there(here), got);
  if exists (select 1 from pg_temp.fails) then
    raise exception 'devices: FAILED, and the rest needs these: %', (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;

  -- 4. The AI assistants --------------------------------------------------------------------
  claude := pg_temp.client('Claude'); gone := pg_temp.client('Gone'); back_ := pg_temp.client('Back'); unused := pg_temp.client('Unused');
  s_claude := pg_temp.sign_in(a, '5 days', claude, 'python-httpx', '1 hour'); s_gone := pg_temp.sign_in(a, '5 days', gone); s_back := pg_temp.sign_in(a, '5 days', back_);
  perform pg_temp.ok('the sign-in of an assistant is no device, also when its token does not say so', pg_temp.page(a, s_claude, 'select public.my_sign_ins()') like '28000 signed_out%', '');
  s_unused := pg_temp.sign_in(a, '4 days', unused); s_unused2 := pg_temp.sign_in(a, '3 days', unused); s_bob := pg_temp.sign_in(b, '3 days', unused);
  s_claude2 := pg_temp.sign_in(a, '2 days', claude);
  perform public.hub_mcp_token_for(a, claude, s_claude), public.hub_mcp_token_for(a, gone, s_gone), public.hub_mcp_token_for(a, back_, s_back);
  select connector_id into c_claude from private.mcp_connectors where user_id = a and client_id = claude;
  perform public.hub_revoke_connector(a, m.connector_id, 'test') from private.mcp_connectors m where m.user_id = a and m.client_id in (gone, back_);
  s_back2 := pg_temp.sign_in(a, '-1 minute', back_);
  j := pg_temp.mine(a, here)->'assistants';
  perform pg_temp.ok('each assistant once; not one whose bot was revoked, unless it signed in again',
    (select array_agg(v->>'name' order by v->>'name') from jsonb_array_elements(j) v) = array['Back', 'Claude', 'Unused'], j::text);
  select v into x from jsonb_array_elements(j) v where v->>'name' = 'Claude';
  perform pg_temp.ok('with the bot that stands for it', x->>'connector_id' = c_claude::text and x->>'workspace_id' = ws::text and x->>'handle' = 'claude'
    and x->>'workspace' = (select name from public.workspaces where id = ws), x::text);
  perform pg_temp.ok('its newest sign-in, and its last use of any', x->>'session_id' = s_claude2::text and (x->>'last_used_at')::timestamptz = now() - interval '1 hour', x::text);
  perform pg_temp.ok('the ones without a connected bot say so', (select bool_and(v->'connector_id' = 'null' and v->'handle' = 'null' and v->'workspace' = 'null') from jsonb_array_elements(j) v where v->>'name' <> 'Claude'), j::text);
  perform pg_temp.ok('the one that signed in again is there by that sign-in', exists (select 1 from jsonb_array_elements(j) v where v->>'session_id' = s_back2::text), j::text);
  perform pg_temp.ok('no address there either', j::text not like '%203.0.113%');
  perform pg_temp.ok('they are not among the devices', jsonb_array_length(pg_temp.mine(a, here)->'devices') = 2, pg_temp.mine(a, here)::text);

  got := pg_temp.out(a, here, s_claude2);
  perform pg_temp.ok('one whose bot is connected is not ended here', got = '{"signed_out": 0}' and pg_temp.there(s_claude) and pg_temp.there(s_claude2), got);
  got := pg_temp.out(a, here, s_unused2);
  perform pg_temp.ok('one without: all its sign-ins', got = '{"signed_out": 2}' and not pg_temp.there(s_unused) and not pg_temp.there(s_unused2), got);
  perform pg_temp.ok('not that of someone else with the same assistant', pg_temp.there(s_bob));
  perform pg_temp.ok('someone else''s assistant', pg_temp.out(a, here, s_bob) = '{"signed_out": 0}' and pg_temp.there(s_bob));

  -- 5. All the others ---------------------------------------------------------------------------
  phone := pg_temp.sign_in(a, '1 hour');
  got := pg_temp.others(a, here);
  perform pg_temp.ok('all other devices, one past its time too', got = '{"signed_out": 3}' and not pg_temp.there(phone) and not pg_temp.there(old_) and not pg_temp.there(over_), got);
  perform pg_temp.ok('this one stays', pg_temp.there(here));
  perform pg_temp.ok('so do the assistants', pg_temp.there(s_claude) and pg_temp.there(s_claude2) and pg_temp.there(s_back2));
  perform pg_temp.ok('and the bots', (select status from public.connectors where id = c_claude) <> 'revoked');
  perform pg_temp.ok('and other people', pg_temp.there(bobs) and pg_temp.there(long_));
  perform pg_temp.ok('pressed twice: none left', pg_temp.others(a, here) = '{"signed_out": 0}');
  perform pg_temp.ok('what belongs to those sign-ins went with them', (select count(*) from private.devices_test_push where session_id in (here, bobs)) = 2 and (select count(*) from private.devices_test_push) = 2);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'devices: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'devices: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
