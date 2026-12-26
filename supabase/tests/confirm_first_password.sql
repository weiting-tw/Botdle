-- Checks for confirm_first_password: when a password may be written, that the sign-in which stores the hash of the same
-- password anew is never stopped, that a change in Auth's tables ends in no new password, and the switch. Run on a
-- scratch database that has every migration applied (e.g. `supabase start`); everything is rolled back. Which sign-ins
-- count and for how long: confirm_first.sql. With the real Auth: http_confirm_first.py.
-- The tables of Auth can only be changed by Auth, and only this role can act as it.
\setenv PGPASSWORD postgres
\connect - supabase_admin
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create function pg_temp.person(p_how text, p_password text default 'old', p_confirmed timestamptz default now()) returns uuid language plpgsql as $$
declare u uuid := gen_random_uuid(); sid uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role, encrypted_password, email_confirmed_at) values (u, u || '@example.test', 'authenticated', 'authenticated', p_password, p_confirmed);
  insert into auth.sessions (id, user_id, created_at, updated_at) values (sid, u, now(), now());
  insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values (gen_random_uuid(), sid, now(), now(), p_how);
  return u;
end;
$$;
-- A write to the account as Auth does it: 'done', or SQLSTATE and message.
create function pg_temp.put(p_user uuid, p_set text) returns text language plpgsql as $$
declare got text := 'done';
begin
  set local role supabase_auth_admin;
  begin
    execute format('update auth.users set %s where id = %L', p_set, p_user);
  exception when others then got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  return got;
end;
$$;

-- 1. A sign-in stores the hash of the same password anew. The statement is looked at, so it is sent by itself, as Auth
--    writes it (auth, internal/models/user.go, ReEncryptPassword). An error here ends the run.
select pg_temp.person('password') as again \gset
set local role supabase_auth_admin;
UPDATE auth.users SET encrypted_password = 'new hash', updated_at = '2026-12-26 12:00:00+00' WHERE id = :'again' AND encrypted_password = 'old';
reset role;
select pg_temp.ok('a sign-in stores the hash anew', encrypted_password = 'new hash', encrypted_password) from auth.users where id = :'again';
savepoint other;
\set ON_ERROR_STOP off
UPDATE auth.users SET encrypted_password = 'changed', updated_at = now(), recovery_token = '' WHERE id = :'again';
\set refused :SQLSTATE
rollback to savepoint other;
\set ON_ERROR_STOP on
select pg_temp.ok('no other statement passes for that', :'refused' = 'PT403', :'refused');

do $test$
declare
  u uuid; mailed uuid; got text; r record;
  no constant text := 'PT403 confirm_first: sign in with a mail first';
  change constant text := 'encrypted_password = ''changed'', recovery_token = ''''';
begin
  -- 2. When it is asked --------------------------------------------------------------------------------
  u := pg_temp.person('password');
  got := pg_temp.put(u, change);
  perform pg_temp.ok('signed in without a mail: confirm first', got = no, got);
  got := pg_temp.put(pg_temp.person('password', null), change);
  perform pg_temp.ok('also for a first password', got = no, got);
  got := pg_temp.put(pg_temp.person('password', ''), change);
  perform pg_temp.ok('and when the one before is empty', got = no, got);
  got := pg_temp.put(pg_temp.person('otp'), change);
  perform pg_temp.ok('after a mail: changed', got = 'done', got);
  got := pg_temp.put(pg_temp.person('otp', null), change);
  perform pg_temp.ok('after a mail: a first one', got = 'done', got);
  got := pg_temp.put(u, 'encrypted_password = null');
  perform pg_temp.ok('taken away without asking', got = 'done', got);
  got := pg_temp.put(pg_temp.person('password', null, null), change);
  perform pg_temp.ok('an address that was never confirmed, as with an invitation: without asking', got = 'done', got);
  got := pg_temp.put(pg_temp.person('password'), 'encrypted_password = ''old'', last_sign_in_at = now()');
  perform pg_temp.ok('the same value: without asking', got = 'done', got);
  got := pg_temp.put(pg_temp.person('password'), 'last_sign_in_at = now(), recovery_token = ''x'', raw_user_meta_data = ''{}''');
  perform pg_temp.ok('everything else: without asking', got = 'done', got);
  select string_agg(format('%s %s', tgenabled, pg_get_triggerdef(oid)), '; ') into got from pg_trigger where tgfoid = 'private.confirm_first_password()'::regprocedure;
  perform pg_temp.ok('one trigger, on, for this column only', got = 'O CREATE TRIGGER confirm_first BEFORE UPDATE OF encrypted_password ON auth.users FOR EACH ROW EXECUTE FUNCTION private.confirm_first_password()', got);

  -- 3. Auth changes its tables: no new password, also after a mail, and the rest of the account is written ---
  for r in select * from (values
      ('nothing changed', 'select 1', 'encrypted_password', true),
      ('users.encrypted_password has another name', 'alter table auth.users rename encrypted_password to password_hash', 'password_hash', false),
      ('users.email_confirmed_at has another name', 'alter table auth.users rename email_confirmed_at to confirmed_on', 'encrypted_password', false),
      ('sessions.user_id has another name', 'alter table auth.sessions rename user_id to owner_id', 'encrypted_password', false),
      ('mfa_amr_claims is gone', 'drop table auth.mfa_amr_claims', 'encrypted_password', false)) t(what, change, col, done) loop
    begin
      mailed := pg_temp.person('otp');
      set local role supabase_auth_admin;
      execute r.change;
      reset role;
      got := pg_temp.put(mailed, r.col || ' = ''changed''') || ' / ' || pg_temp.put(mailed, 'last_sign_in_at = now()');
      raise exception 'undo' using errcode = 'UNDO1';
    exception when sqlstate 'UNDO1' then null;
    end;
    reset role;
    perform pg_temp.ok(format('%s: %s', r.what, case when r.done then 'changed' else 'no new password' end), (got like 'done /%') = r.done, got);
    perform pg_temp.ok(r.what || ': the rest is written', got like '%/ done', got);
  end loop;

  -- 4. The switch, apart from the one for passkeys -------------------------------------------------------
  u := pg_temp.person('password');
  update private.confirm_first set enabled = false where action = 'passkey';
  got := pg_temp.put(u, change);
  perform pg_temp.ok('the switch for passkeys is not the one for passwords', got = no, got);
  update private.confirm_first set enabled = false where action = 'password';
  got := pg_temp.put(u, change);
  perform pg_temp.ok('switched off: changed without asking', got = 'done', got);
  delete from private.confirm_first where action = 'password';
  got := pg_temp.put(u, 'encrypted_password = ''again''');
  perform pg_temp.ok('without its row the switch is on', got = no, got);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'confirm_first_password: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'confirm_first_password: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
