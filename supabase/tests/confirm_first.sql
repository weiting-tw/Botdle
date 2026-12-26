-- Checks for confirm_first_passkey: which sign-ins count as "confirmed that it is them", for how long, that every way in
-- which the question can't be answered ends in no passkey, the switch, and that nothing but INSERT asks. Run
-- on a scratch database that has every migration applied (e.g. `supabase start`); everything is rolled back. Runs every
-- check, then raises if any failed. With the real Auth: http_confirm_first.py.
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
create function pg_temp.person() returns uuid language sql as $$
  insert into auth.users (id, email, aud, role) values (gen_random_uuid(), gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id;
$$;
-- Signed in by p_how, p_ago ago.
create function pg_temp.sign_in(p_user uuid, p_how text, p_ago interval default '0', p_client uuid default null) returns uuid language plpgsql as $$
declare sid uuid := gen_random_uuid();
begin
  insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values (sid, p_user, now() - p_ago, now(), p_client);
  insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values (gen_random_uuid(), sid, now() - p_ago, now(), p_how);
  return sid;
end;
$$;
-- As Auth writes one: 'added', or SQLSTATE and message.
create function pg_temp.add(p_user uuid) returns text language plpgsql as $$
declare got text := 'added';
begin
  set local role supabase_auth_admin;
  begin
    insert into auth.webauthn_credentials (user_id, credential_id, public_key) values (p_user, gen_random_uuid()::text::bytea, '\x00');
  exception when others then got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  return got;
end;
$$;

do $test$
declare
  u uuid; other uuid; sid uuid; client uuid := gen_random_uuid(); got text; r record; n integer;
  no constant text := 'PT403 confirm_first: sign in with a mail first';
begin
  -- 1. Which sign-ins count, and for how long ----------------------------------------------------------
  for r in select * from (values ('otp', true), ('magiclink', true), ('recovery', true), ('invite', true), ('email/signup', true),
      ('password', false), ('passkey', false), ('oauth', false), ('email_change', false), ('token_refresh', false), ('anonymous', false),
      ('totp', false), ('mfa/phone', false), ('something new', false)) t(how, counts) loop
    u := pg_temp.person(); perform pg_temp.sign_in(u, r.how);
    got := pg_temp.add(u);
    perform pg_temp.ok(format('signed in now by %s: %s', r.how, case when r.counts then 'added' else 'confirm first' end), got = case when r.counts then 'added' else no end, got);
  end loop;
  u := pg_temp.person();
  got := pg_temp.add(u);
  perform pg_temp.ok('no sign-in at all: confirm first', got = no, got);
  sid := pg_temp.sign_in(u, 'otp', '10 minutes 1 second');
  got := pg_temp.add(u);
  perform pg_temp.ok('by mail more than 10 minutes ago: confirm first, though the token was renewed now', got = no, got);
  perform pg_temp.sign_in(u, 'password');
  got := pg_temp.add(u);
  perform pg_temp.ok('and a new sign-in without a mail does not help', got = no, got);
  other := pg_temp.person(); perform pg_temp.sign_in(other, 'otp');
  got := pg_temp.add(u);
  perform pg_temp.ok('nor does the mail of someone else', got = no, got);
  insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (client, 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none');
  perform pg_temp.sign_in(u, 'otp', '0', client);
  got := pg_temp.add(u);
  perform pg_temp.ok('nor the sign-in of an AI assistant', got = no, got);
  sid := pg_temp.sign_in(u, 'otp', '9 minutes 50 seconds');
  got := pg_temp.add(u);
  perform pg_temp.ok('by mail less than 10 minutes ago: added', got = 'added', got);
  delete from auth.sessions where id = sid;
  got := pg_temp.add(u);
  perform pg_temp.ok('that sign-in signed out: confirm first', got = no, got);

  -- 2. Only adding asks --------------------------------------------------------------------------------
  update auth.webauthn_credentials set friendly_name = 'Phone', sign_count = 7, last_used_at = now() where user_id = u;
  get diagnostics n = row_count;
  perform pg_temp.ok('renamed and used without asking', n = 1, n::text);
  delete from auth.webauthn_credentials where user_id = u;
  get diagnostics n = row_count;
  perform pg_temp.ok('deleted without asking', n = 1, n::text);
  select string_agg(format('%s %s %s', tgname, tgenabled, pg_get_triggerdef(oid)), '; ') into got from pg_trigger where tgfoid = 'private.confirm_first_passkey()'::regprocedure;
  perform pg_temp.ok('one trigger, on, before each new passkey and on nothing else', got = 'confirm_first O CREATE TRIGGER confirm_first BEFORE INSERT ON auth.webauthn_credentials FOR EACH ROW EXECUTE FUNCTION private.confirm_first_passkey()', got);

  -- 3. Nobody reaches the switch or the question --------------------------------------------------------
  foreach got in array array['anon', 'authenticated', 'service_role'] loop
    perform pg_temp.ok(got || ' may not touch the switch', not has_table_privilege(got, 'private.confirm_first', 'select, insert, update, delete'));
    perform pg_temp.ok(got || ' may not ask', not has_function_privilege(got, 'private.confirmed_lately(uuid)', 'execute'));
  end loop;

  -- 4. Auth changes its tables: no passkey, also for who has just confirmed. Each is undone by the exception that ends
  --    its block. The first line is the check itself: without a change they are let in.
  for r in select * from (values
      ('nothing changed', 'select 1', true),
      ('sessions.user_id has another name', 'alter table auth.sessions rename user_id to owner_id', false),
      ('sessions.oauth_client_id has another name', 'alter table auth.sessions rename oauth_client_id to client_id', false),
      ('sessions.oauth_client_id is gone', 'alter table auth.sessions drop column oauth_client_id cascade', false),
      ('sessions has another name', 'alter table auth.sessions rename to sign_ins', false),
      ('mfa_amr_claims.session_id has another name', 'alter table auth.mfa_amr_claims rename session_id to sid', false),
      ('mfa_amr_claims.created_at is gone', 'alter table auth.mfa_amr_claims drop column created_at', false),
      ('mfa_amr_claims.authentication_method has another name', 'alter table auth.mfa_amr_claims rename authentication_method to method', false),
      ('mfa_amr_claims is gone', 'drop table auth.mfa_amr_claims', false),
      ('the methods have other names', 'update auth.mfa_amr_claims set authentication_method = ''email_otp'' where authentication_method = ''otp''', false),
      ('webauthn_credentials.user_id has another name', 'alter table auth.webauthn_credentials rename user_id to owner_id', false)) t(what, change, added) loop
    begin
      u := pg_temp.person(); perform pg_temp.sign_in(u, 'otp');
      set local role supabase_auth_admin;
      execute r.change;
      begin
        if r.change like '%webauthn_credentials%' then
          execute 'insert into auth.webauthn_credentials (owner_id, credential_id, public_key) values ($1, ''x'', ''x'')' using u;
        else
          insert into auth.webauthn_credentials (user_id, credential_id, public_key) values (u, 'x', 'x');
        end if;
        got := 'added';
      exception when others then got := sqlstate || ' ' || sqlerrm;
      end;
      raise exception 'undo' using errcode = 'UNDO1';
    exception when sqlstate 'UNDO1' then null;
    end;
    reset role;
    perform pg_temp.ok(format('%s: %s', r.what, case when r.added then 'added' else 'no passkey' end), (got = 'added') = r.added, got);
  end loop;

  -- 5. The switch --------------------------------------------------------------------------------------
  u := pg_temp.person();
  update private.confirm_first set enabled = false where action = 'passkey';
  got := pg_temp.add(u);
  perform pg_temp.ok('switched off: added without asking', got = 'added', got);
  update private.confirm_first set enabled = true where action = 'passkey';
  got := pg_temp.add(u);
  perform pg_temp.ok('on again: confirm first', got = no, got);
  delete from private.confirm_first where action = 'passkey';
  got := pg_temp.add(u);
  perform pg_temp.ok('without its row the switch is on', got = no, got);
  begin
    drop table private.confirm_first;
    got := pg_temp.add(u);
    raise exception 'undo' using errcode = 'UNDO1';
  exception when sqlstate 'UNDO1' then null;
  end;
  perform pg_temp.ok('without the switch: no passkey', got <> 'added', got);

  -- 6. Waiting for a lock, and taking it back as postgres -----------------------------------------------
  select count(*) into n from pg_proc p where p.pronamespace = 'private'::regnamespace
     and p.proname in ('confirm_first_passkey', 'confirmed_lately') and 'lock_timeout=500ms' = any (p.proconfig);
  perform pg_temp.ok('neither the switch nor the tables of Auth are waited for longer than 0.5 s', n = 2, n::text);
  begin
    set local role postgres;
    drop function private.confirm_first_passkey() cascade;
    reset role;
    select count(*) into n from pg_trigger where tgname = 'confirm_first' and tgrelid = 'auth.webauthn_credentials'::regclass;
    got := pg_temp.add(u);
    raise exception 'undo' using errcode = 'UNDO1';
  exception when sqlstate 'UNDO1' then null;
  end;
  perform pg_temp.ok('postgres takes the trigger away with its function', n = 0 and got = 'added', got);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'confirm_first: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'confirm_first: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
