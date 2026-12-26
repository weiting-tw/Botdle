-- Checks for the sign_out_now migration: what private.sign_in_ended() answers for every kind of token,
-- that every table sent live and storage.objects ask it, that PostgREST does, the switch, and that
-- a fault in it locks nobody out. Run as the database owner on a scratch database that has every
-- migration applied (e.g. `supabase start`); everything is rolled back. Runs every check, then
-- raises if any failed. Over HTTP, live and with files: http_sign_out_now.py.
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
-- What a statement answers under these claims, as this role; or SQLSTATE and message.
create function pg_temp.page(p_claims jsonb, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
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
-- The answer itself, asked as the owner: only the claims count.
create function pg_temp.ended(p_claims jsonb) returns text language sql as $$
  select pg_temp.page(p_claims, 'select private.sign_in_ended()', 'postgres');
$$;
create function pg_temp.checked(p_claims jsonb, p_role text default 'authenticated') returns text language sql as $$
  select pg_temp.page(p_claims, 'select ''let in'' from public.check_sign_in()', p_role);
$$;
create function pg_temp.token(p_user uuid, p_session uuid, p_more jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('sub', p_user, 'role', 'authenticated', 'session_id', p_session) || p_more;
$$;
create function pg_temp.sign_in(p_user uuid, p_not_after timestamptz default null, p_client uuid default null) returns uuid language sql as $$
  insert into auth.sessions (id, user_id, created_at, updated_at, not_after, oauth_client_id)
  values (gen_random_uuid(), p_user, now(), now(), p_not_after, p_client) returning id;
$$;

do $test$
declare
  a uuid := gen_random_uuid(); client uuid := gen_random_uuid();
  ws uuid; ch uuid; live jsonb; later jsonb; gone jsonb; past jsonb; helper jsonb; nameless jsonb;
  reads text; says text; got text; t record; r text; n integer := 0; plan json; rows numeric[] := '{}';
  no constant text := 'PT401 signed_out: this device is signed out';
begin
  insert into auth.users (id, email, aud, role) values (a, a || '@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(a)->'workspace'->>'id')::uuid;
  select id into ch from public.channels where workspace_id = ws and name = 'general';
  insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (client, 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none');
  live := pg_temp.token(a, pg_temp.sign_in(a));
  later := pg_temp.token(a, pg_temp.sign_in(a, now() + interval '1 minute'));
  past := pg_temp.token(a, pg_temp.sign_in(a, now() - interval '1 second'));
  helper := pg_temp.token(a, pg_temp.sign_in(a, p_client => client), jsonb_build_object('client_id', client));
  gone := pg_temp.token(a, gen_random_uuid());
  nameless := live - 'session_id';

  -- 1. Who asks ---------------------------------------------------------------------------------
  for t in select schemaname, tablename from pg_publication_tables where pubname = 'supabase_realtime'
           union all select 'storage', 'objects' loop
    n := n + 1;
    perform pg_temp.ok(format('%s.%s has the policy: restrictive, for everything, for the signed-in', t.schemaname, t.tablename), exists (
      select 1 from pg_policies p where p.schemaname = t.schemaname and p.tablename = t.tablename and p.policyname = 'sign_in_not_ended'
         and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL' and p.roles = '{authenticated}'
         and p.qual ~ 'NULLIF.*sign_in_ended.*IS NOT NULL' and p.with_check = p.qual));
    perform pg_temp.ok(format('%s.%s has RLS on', t.schemaname, t.tablename),
      (select c.relrowsecurity from pg_class c where c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass));
  end loop;
  perform pg_temp.ok('there are tables sent live', n > 5, n::text);
  select string_agg(c, ', ') into got from pg_db_role_setting s, unnest(s.setconfig) c where c like 'pgrst.db\_pre\_request=%';
  perform pg_temp.ok('PostgREST asks before every request', got = 'pgrst.db_pre_request=public.check_sign_in', got);
  perform pg_temp.ok('by the role it signs in with', exists (select 1 from pg_db_role_setting s
    where s.setrole = 'authenticator'::regrole and s.setdatabase = 0 and 'pgrst.db_pre_request=public.check_sign_in' = any (s.setconfig)));

  -- 2. The answer ---------------------------------------------------------------------------------
  perform pg_temp.ok('a sign-in that is there', pg_temp.ended(live) = 'false', pg_temp.ended(live));
  perform pg_temp.ok('one with an end still to come', pg_temp.ended(later) = 'false', pg_temp.ended(later));
  perform pg_temp.ok('an AI assistant that is signed in', pg_temp.ended(helper) = 'false', pg_temp.ended(helper));
  perform pg_temp.ok('no claims', pg_temp.ended(null) = 'false', pg_temp.ended(null));
  perform pg_temp.ok('the publishable key', pg_temp.ended('{"role": "anon"}') = 'false');
  perform pg_temp.ok('service_role', pg_temp.ended('{"role": "service_role"}') = 'false');
  perform pg_temp.ok('a token that names no sign-in', pg_temp.ended(nameless) = 'false');
  perform pg_temp.ok('a sign-in that is gone', pg_temp.ended(gone) = 'true', pg_temp.ended(gone));
  perform pg_temp.ok('one past its end', pg_temp.ended(past) = 'true', pg_temp.ended(past));

  -- 3. PostgREST's question --------------------------------------------------------------------------
  perform pg_temp.ok('refused with 401: gone', pg_temp.checked(gone) = no, pg_temp.checked(gone));
  perform pg_temp.ok('refused with 401: past its end', pg_temp.checked(past) = no, pg_temp.checked(past));
  perform pg_temp.ok('let in: this one', pg_temp.checked(live) = 'let in', pg_temp.checked(live));
  perform pg_temp.ok('let in: the assistant', pg_temp.checked(helper) = 'let in', pg_temp.checked(helper));
  perform pg_temp.ok('let in: no sign-in named', pg_temp.checked(nameless) = 'let in', pg_temp.checked(nameless));
  foreach r in array array['anon', 'service_role'] loop
    perform pg_temp.ok('let in: ' || r, pg_temp.checked(jsonb_build_object('role', r), r) = 'let in', pg_temp.checked(jsonb_build_object('role', r), r));
  end loop;

  -- 4. RLS alone, as Realtime and Storage have it ----------------------------------------------------
  reads := format('select count(*) from public.messages where channel_id = %L', ch);
  says := format('with x as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (%L, %L, ''human'', %L, ''hi'') returning 1) select count(*) from x', ws, ch, a);
  perform pg_temp.ok('this one writes', pg_temp.page(live, says) = '1', pg_temp.page(live, says));
  perform pg_temp.ok('and reads', pg_temp.page(live, reads)::int >= 1, pg_temp.page(live, reads));
  perform pg_temp.ok('the one that is gone reads nothing', pg_temp.page(gone, reads) = '0', pg_temp.page(gone, reads));
  got := pg_temp.page(gone, says);
  perform pg_temp.ok('and writes nothing', got like '42501 new row violates row-level security policy "sign_in_not_ended"%', got);
  insert into storage.objects (bucket_id, name) values ('attachments', 'sign-out-now');
  create policy test_all on storage.objects for all to authenticated using (true) with check (true);
  reads := 'select count(*) from storage.objects where name = ''sign-out-now''';
  perform pg_temp.ok('files: this one reads', pg_temp.page(live, reads) = '1', pg_temp.page(live, reads));
  perform pg_temp.ok('the one that is gone does not, whatever other policies say', pg_temp.page(gone, reads) = '0', pg_temp.page(gone, reads));
  got := pg_temp.page(gone, 'insert into storage.objects (bucket_id, name) values (''attachments'', ''x'') returning name');
  perform pg_temp.ok('nor puts one there', got like '42501 %', got);

  -- 5. Who may look ------------------------------------------------------------------------------
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    perform pg_temp.ok(r || ' may run check_sign_in', has_function_privilege(r, 'public.check_sign_in()', 'execute'));
    perform pg_temp.ok(r || ' may not touch the switch', not has_table_privilege(r, 'private.sign_in_check', 'select, insert, update, delete'));
  end loop;
  perform pg_temp.ok('authenticated is refused at the switch', pg_temp.page(live, 'select enabled from private.sign_in_check') like '42501 %');
  perform pg_temp.ok('anon may not ask by itself', not has_function_privilege('anon', 'private.sign_in_ended()', 'execute')
    and pg_temp.page('{"role": "anon"}', 'select private.sign_in_ended()', 'anon') like '42501 %');

  -- 6. The switch -----------------------------------------------------------------------------------
  reads := format('select count(*) from public.messages where channel_id = %L', ch);
  update private.sign_in_check set enabled = false;
  perform pg_temp.ok('off: nobody has ended', pg_temp.ended(gone) = 'false' and pg_temp.ended(past) = 'false');
  perform pg_temp.ok('off: let in', pg_temp.checked(gone) = 'let in', pg_temp.checked(gone));
  perform pg_temp.ok('off: reads', pg_temp.page(gone, reads)::int >= 1, pg_temp.page(gone, reads));
  update private.sign_in_check set enabled = true;
  perform pg_temp.ok('on again: refused', pg_temp.ended(gone) = 'true' and pg_temp.checked(gone) = no and pg_temp.page(gone, reads) = '0');

  -- How many rows Postgres expects decides how it reads a big channel: the policy may not change it.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, idempotency_key)
    select ws, ch, 'human', a, 'x', 'n' || i from generate_series(1, 2000) i;
  analyze public.messages;
  for t in select * from (values ('with', 'select 1'), ('without', 'drop policy sign_in_not_ended on public.messages')) x (how, first) loop
    begin
      execute t.first;
      perform set_config('request.jwt.claims', live::text, true);
      set local role authenticated;
      execute format('explain (format json) select id from public.messages where channel_id = %L', ch) into plan;
      rows := rows || (plan->0->'Plan'->>'Plan Rows')::numeric;
      raise exception 'undo' using errcode = 'UNDO1';
    exception when sqlstate 'UNDO1' then null;
    end;
  end loop;
  perform pg_temp.ok('Postgres expects as many rows as without the policy', rows[1] >= 0.9 * rows[2] and rows[2] > 1, rows::text);

  -- 7. A fault in it locks nobody out; each is undone by the exception that ends its block ---------------
  got := pg_temp.ended(live || '{"session_id": "x"}');
  perform pg_temp.ok('a sign-in id that is none: no error', got = 'false', got);
  perform pg_temp.ok('and let in', pg_temp.checked(live || '{"session_id": "x"}') = 'let in');
  begin
    drop table private.sign_in_check;
    got := concat_ws(', ', pg_temp.ended(gone), pg_temp.checked(gone), pg_temp.checked(live), pg_temp.page(live, reads)::int >= 1);
    raise exception 'undo' using errcode = 'UNDO1';
  exception when sqlstate 'UNDO1' then null;
  end;
  perform pg_temp.ok('without the switch', got = 'false, let in, let in, t', got);
  begin
    -- Run by a role that may not read auth.sessions.
    grant usage, create on schema private to authenticated;
    alter function private.sign_in_ended() owner to authenticated;
    got := concat_ws(', ', pg_temp.ended(live), pg_temp.ended(gone), pg_temp.checked(live), pg_temp.page(live, reads)::int >= 1);
    raise exception 'undo' using errcode = 'UNDO1';
  exception when sqlstate 'UNDO1' then null;
  end;
  perform pg_temp.ok('when auth.sessions may not be read', got = 'false, false, let in, t', got);
  begin
    alter function private.sign_in_ended() rename to sign_in_ended_gone;
    got := concat_ws(', ', pg_temp.checked(live), pg_temp.checked(gone), pg_temp.checked('{"role": "anon"}', 'anon'),
      pg_temp.checked('{"role": "service_role"}', 'service_role'));
    raise exception 'undo' using errcode = 'UNDO1';
  exception when sqlstate 'UNDO1' then null;
  end;
  perform pg_temp.ok('without the question', got = 'let in, let in, let in, let in', got);
  perform pg_temp.ok('and all is back', pg_temp.ended(gone) = 'true' and pg_temp.checked(gone) = no and pg_temp.ended(live) = 'false');

  if exists (select 1 from pg_temp.fails) then
    raise exception 'sign_out_now: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'sign_out_now: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
