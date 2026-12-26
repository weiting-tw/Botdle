-- Checks for must_confirm: what the page is told before it adds a passkey is what the trigger would do (confirm_first.sql),
-- and only a person on the web page is told, about themselves. Run on a scratch database that has every migration applied
-- (e.g. `supabase start`); everything is rolled back. Runs every check, then raises if any failed.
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

do $test$
declare
  u uuid; other uuid; sid uuid; mail uuid; gone uuid := gen_random_uuid(); got text;
  ask constant text := 'select public.must_confirm(''passkey'')';
begin
  insert into auth.users (id, email, aud, role) values (gen_random_uuid(), gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id into u;
  insert into auth.users (id, email, aud, role) values (gen_random_uuid(), gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id into other;
  sid := gen_random_uuid(); mail := gen_random_uuid();
  insert into auth.sessions (id, user_id, created_at, updated_at) values (sid, u, now(), now()), (mail, u, now(), now());
  insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values (gen_random_uuid(), sid, now(), now(), 'passkey');

  got := pg_temp.page(u, sid, ask);
  perform pg_temp.ok('without a sign-in by mail: confirm first', got = 'true', got);
  insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values (gen_random_uuid(), mail, now(), now(), 'otp');
  got := pg_temp.page(u, sid, ask);
  perform pg_temp.ok('with one, also in another sign-in of theirs: no need', got = 'false', got);
  update auth.mfa_amr_claims set created_at = now() - interval '11 minutes' where session_id = mail;
  got := pg_temp.page(u, sid, ask);
  perform pg_temp.ok('11 minutes later: again', got = 'true', got);
  update private.confirm_first set enabled = false where action = 'passkey';
  got := pg_temp.page(u, sid, ask);
  perform pg_temp.ok('switched off: no need', got = 'false', got);
  update private.confirm_first set enabled = true where action = 'passkey';

  got := pg_temp.page(u, gone, ask);
  perform pg_temp.ok('who was signed out is told nothing', got like '28000 signed_out%', got);
  got := pg_temp.page(other, sid, ask);
  perform pg_temp.ok('nor is someone else', got like '28000 signed_out%', got);
  got := pg_temp.page(u, sid, ask, '{"client_id": "x"}');
  perform pg_temp.ok('nor an AI assistant', got like '42501 %', got);
  got := pg_temp.page(null, null, ask, '{}', 'anon');
  perform pg_temp.ok('nor who is not signed in', got like '42501 permission denied%', got);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'must_confirm: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by n) from pg_temp.fails);
  end if;
  raise notice 'must_confirm: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
