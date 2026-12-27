-- Checks for the e2e_passkeys migration: who may keep a copy of their keys for a passkey, what is taken, how
-- many, and what makes them go. Run as postgres on a scratch database that has every migration applied (e.g.
-- `supabase start`); everything is rolled back. Runs every check, then raises if any failed. Keys, locks and
-- passkeys are made up here: the server can't tell. With the real Auth, and two at once: http_e2e_passkeys.py.
begin;
-- The passkeys below are written directly, without a mail first (confirm_first.sql is about that).
update private.confirm_first set enabled = false where action = 'passkey';

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok ' || n;
exception when others then
  return sqlstate || ' ' || split_part(sqlerrm, ':', 1);
end;
$$;
-- As a signed-in person; p_client: through an OAuth client (an AI assistant).
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'client_id', p_client))::text, true);
  set local role authenticated;
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.as_role(p_role text, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('role', p_role, true);
  r := pg_temp.outcome(p_sql);
  reset role;
  return r;
end;
$$;
create function pg_temp.b64(p bytea) returns text language sql as $$
  select translate(encode(p, 'base64'), E'+/=\n', '-_');
$$;
create function pg_temp.pk() returns text language sql as $$
  select pg_temp.b64('\x04'::bytea || sha256(gen_random_uuid()::text::bytea) || sha256(gen_random_uuid()::text::bytea));
$$;
create function pg_temp.rnd(n int) returns text language sql as $$
  select left(repeat(replace(gen_random_uuid()::text, '-', 'A'), n / 36 + 1), n);
$$;
create function pg_temp.backup(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('v', 1, 'user', p_user, 'salt', pg_temp.rnd(22), 'n', pg_temp.rnd(16), 'ct', pg_temp.rnd(600));
$$;
create function pg_temp.person() returns uuid language sql as $$
  insert into auth.users (id, email, aud, role) values (gen_random_uuid(), gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id;
$$;
create function pg_temp.passkey(p_user uuid, p_credential bytea default sha256(gen_random_uuid()::text::bytea)) returns uuid language sql as $$
  insert into auth.webauthn_credentials (user_id, credential_id, public_key) values (p_user, p_credential, '\x00') returning id;
$$;
-- New keys, in place of the ones there are.
create function pg_temp.identity(p_user uuid) returns uuid language plpgsql as $$
declare r text;
begin
  r := pg_temp.as_user(p_user, format('select public.e2e_set_identity(%L, %L, %L, %L)', pg_temp.pk(), pg_temp.pk(), pg_temp.backup(p_user),
    (select i.id from public.e2e_identities i where i.user_id = p_user and i.retired_at is null)));
  if r <> 'ok 1' then raise exception 'identity: %', r; end if;
  return (select i.id from public.e2e_identities i where i.user_id = p_user and i.retired_at is null);
end;
$$;
-- A copy for that passkey; p_edit changes it.
create function pg_temp.copy(p_user uuid, p_passkey uuid, p_edit jsonb default '{}') returns jsonb language sql as $$
  select pg_temp.backup(p_user) || jsonb_build_object('passkey', pg_temp.b64(c.credential_id)) || p_edit from auth.webauthn_credentials c where c.id = p_passkey;
$$;
create function pg_temp.add(p_user uuid, p_identity uuid, p_copy jsonb, p_replaces uuid default null, p_client text default null) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select public.e2e_add_passkey_backup(%L, %L, %L)', p_identity, p_copy, p_replaces), p_client);
$$;
create function pg_temp.copies(p_passkey uuid) returns uuid[] language sql as $$
  select coalesce(array_agg(b.id order by b.created_at), '{}') from public.e2e_passkey_backups b where b.passkey_id = p_passkey;
$$;

do $test$
declare
  a uuid := pg_temp.person(); b uuid := pg_temp.person(); out_ uuid := pg_temp.person(); new_ uuid := pg_temp.person();
  a_keys uuid; b_keys uuid; old_keys uuid; phone uuid; laptop uuid; b_phone uuid; out_phone uuid; short uuid; long uuid;
  x text; r record; was uuid[]; ids uuid[]; n int; good jsonb; recovery jsonb;
begin
  insert into private.e2e_people (user_id) values (a), (b), (out_);
  phone := pg_temp.passkey(a); laptop := pg_temp.passkey(a); b_phone := pg_temp.passkey(b); out_phone := pg_temp.passkey(out_);
  a_keys := pg_temp.identity(a); b_keys := pg_temp.identity(b); old_keys := pg_temp.identity(out_);
  delete from private.e2e_people where user_id = out_; -- has keys, but is not on the list any more; new_ has neither

  -- 1. Who ---------------------------------------------------------------------------------------------
  x := pg_temp.add(new_, old_keys, pg_temp.copy(new_, pg_temp.passkey(new_)));
  perform pg_temp.ok('no plan, not on the list, never had keys: refused', x = '42501 e2e_off', x);
  x := pg_temp.add(out_, old_keys, pg_temp.copy(out_, out_phone));
  perform pg_temp.ok('off the list, with keys: added all the same', x = 'ok 1' and cardinality(pg_temp.copies(out_phone)) = 1, x);
  x := pg_temp.as_user(out_, 'select 1 from public.e2e_passkey_backups');
  perform pg_temp.ok('... and read by them', x = 'ok 1', x);
  delete from auth.webauthn_credentials where id = out_phone;
  perform pg_temp.ok('... and gone with the passkey, as for everyone', not exists (select 1 from public.e2e_passkey_backups where user_id = out_));
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, phone), null, 'client');
  perform pg_temp.ok('an AI assistant adds none', x = '42501 sign in on the web page', x);
  x := pg_temp.as_role('authenticated', format('select public.e2e_add_passkey_backup(%L, %L)', a_keys, pg_temp.copy(a, phone)));
  perform pg_temp.ok('nor does a request without a person', x = '42501 sign in on the web page', x);
  foreach x in array array['anon', 'service_role'] loop
    perform pg_temp.ok(x || ' may not call it', not has_function_privilege(x, 'public.e2e_add_passkey_backup(uuid, jsonb, uuid)', 'execute'));
    perform pg_temp.ok(x || ' may not touch the table', not has_table_privilege(x, 'public.e2e_passkey_backups', 'select, insert, update, delete, truncate'));
  end loop;
  perform pg_temp.ok('nobody calls the trigger''s function', not has_function_privilege('authenticated', 'private.e2e_drop_passkey_backups()', 'execute'));
  perform pg_temp.ok('nothing was kept so far', not exists (select 1 from public.e2e_passkey_backups));

  -- 2. For which keys and which passkey ------------------------------------------------------------------
  x := pg_temp.add(a, b_keys, pg_temp.copy(a, phone));
  perform pg_temp.ok('someone else''s keys: refused', x = '55000 e2e_identity_changed', x);
  x := pg_temp.add(a, gen_random_uuid(), pg_temp.copy(a, phone));
  perform pg_temp.ok('unknown keys: refused', x = '55000 e2e_identity_changed', x);
  x := pg_temp.add(a, null, pg_temp.copy(a, phone));
  perform pg_temp.ok('no keys named: refused', x = '55000 e2e_identity_changed', x);
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, b_phone));
  perform pg_temp.ok('someone else''s passkey: refused', x = '55000 e2e_passkey_gone', x);
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, phone, jsonb_build_object('passkey', pg_temp.b64(sha256('nobody')))));
  perform pg_temp.ok('a passkey nobody has: the same answer', x = '55000 e2e_passkey_gone', x);

  -- 3. What it looks like ----------------------------------------------------------------------------------
  good := pg_temp.copy(a, phone);
  for r in select * from (values
      ('null', null::jsonb), ('a list', jsonb_build_array(good)), ('a text', '"x"'), ('a number', '1'), ('a json null', 'null'), ('empty', '{}'),
      ('without the passkey', good - 'passkey'), ('one field too many', good || '{"more":1}'), ('without a salt', good - 'salt'),
      ('another version', good || '{"v":2}'), ('version as text', good || '{"v":"1"}'),
      ('for someone else', good || jsonb_build_object('user', b)),
      ('a short salt', good || '{"salt":"abc"}'), ('a short nonce', good || '{"n":"abc"}'), ('short content', good || '{"ct":"abc"}'),
      ('too much content', good || jsonb_build_object('ct', repeat('A', 2001))),
      ('the passkey as a number', good || '{"passkey":5}'), ('the passkey empty', good || '{"passkey":""}'), ('the passkey null', good || '{"passkey":null}'),
      ('the passkey padded', good || jsonb_build_object('passkey', (good->>'passkey') || '=')),
      ('the passkey in the other base64', good || '{"passkey":"ab+/"}'),
      ('the passkey not in its one way of writing', good || '{"passkey":"AB"}'),
      ('the passkey with a length that can''t be', good || '{"passkey":"AAAAA"}'),
      ('the passkey longer than 1023 bytes', good || jsonb_build_object('passkey', pg_temp.b64(decode(repeat('ab', 1024), 'hex'))))) t(what, copy) loop
    x := pg_temp.add(a, a_keys, r.copy);
    perform pg_temp.ok('refused: ' || r.what, x = '22023 e2e_malformed', x);
  end loop;
  perform pg_temp.ok('still nothing was kept', not exists (select 1 from public.e2e_passkey_backups));

  -- 4. Added, and seen by its owner only ---------------------------------------------------------------------
  x := pg_temp.add(a, a_keys, good);
  perform pg_temp.ok('one''s own keys and passkey: added', x = 'ok 1', x);
  select * into r from public.e2e_passkey_backups;
  perform pg_temp.ok('kept as it came, with its passkey', r.user_id = a and r.identity_id = a_keys and r.passkey_id = phone and r.backup = good, r::text);
  short := pg_temp.passkey(a, '\x07'); long := pg_temp.passkey(a, decode(repeat('ab', 1023), 'hex'));
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, short)) || ', ' || pg_temp.add(a, a_keys, pg_temp.copy(a, long));
  perform pg_temp.ok('the shortest and the longest id of a passkey', x = 'ok 1, ok 1', x);
  delete from auth.webauthn_credentials where id in (short, long);
  x := pg_temp.add(b, b_keys, pg_temp.copy(b, b_phone));
  perform pg_temp.ok('and one of someone else', x = 'ok 1', x);
  x := concat_ws(', ', pg_temp.as_user(a, 'select 1 from public.e2e_passkey_backups'), pg_temp.as_user(out_, 'select 1 from public.e2e_passkey_backups'),
    pg_temp.as_user(b, format('select 1 from public.e2e_passkey_backups where user_id = %L', a)), pg_temp.as_user(a, 'select 1 from public.e2e_passkey_backups', 'client'));
  perform pg_temp.ok('each sees their own; nobody else''s, and an AI assistant none', x = 'ok 1, ok 0, ok 0, ok 0', x);
  x := pg_temp.as_role('anon', 'select 1 from public.e2e_passkey_backups');
  perform pg_temp.ok('nor who is not signed in', x like '42501%', x);
  foreach x in array array[
      format('insert into public.e2e_passkey_backups (user_id, identity_id, passkey_id, backup) values (%L, %L, %L, %L)', a, a_keys, phone, good),
      'update public.e2e_passkey_backups set backup = ''{}''', 'delete from public.e2e_passkey_backups', 'truncate public.e2e_passkey_backups'] loop
    perform pg_temp.ok('not directly: ' || split_part(x, ' ', 1), pg_temp.as_user(a, x) like '42501%', pg_temp.as_user(a, x));
  end loop;
  perform pg_temp.ok('RLS is on, with the policy against AI assistants', (select c.relrowsecurity from pg_class c where c.oid = 'public.e2e_passkey_backups'::regclass)
    and exists (select 1 from pg_policies p where p.tablename = 'e2e_passkey_backups' and p.policyname = 'no_oauth_clients' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'));
  perform pg_temp.ok('not sent live', not exists (select 1 from pg_publication_tables p where p.tablename = 'e2e_passkey_backups'));

  -- 5. Five for each passkey -----------------------------------------------------------------------------------
  was := pg_temp.copies(phone);
  x := pg_temp.add(a, a_keys, good, was[1]);
  perform pg_temp.ok('nothing is replaced while there is room', x = '22023 e2e_malformed' and pg_temp.copies(phone) = was, x);
  for i in 2..4 loop perform pg_temp.add(a, a_keys, pg_temp.copy(a, phone)); end loop;
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, phone));
  perform pg_temp.ok('the fifth', x = 'ok 1' and cardinality(pg_temp.copies(phone)) = 5, x);
  was := pg_temp.copies(phone);
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, phone));
  perform pg_temp.ok('no sixth, and none goes unasked', x = '54000 e2e_limit' and pg_temp.copies(phone) = was, x);
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, laptop));
  perform pg_temp.ok('another passkey has five of its own', x = 'ok 1', x);
  foreach r.id in array array[was[2], was[5], (pg_temp.copies(laptop))[1], (pg_temp.copies(b_phone))[1], gen_random_uuid()] loop
    x := pg_temp.add(a, a_keys, pg_temp.copy(a, phone), r.id);
    perform pg_temp.ok('only the oldest is replaced', x = '54000 e2e_limit' and pg_temp.copies(phone) = was, x);
  end loop;
  perform pg_temp.ok('and the others are still there', cardinality(pg_temp.copies(laptop)) = 1 and cardinality(pg_temp.copies(b_phone)) = 1);
  good := pg_temp.copy(a, phone);
  x := pg_temp.add(a, a_keys, good, was[1]);
  ids := pg_temp.copies(phone);
  perform pg_temp.ok('the oldest, when it is named: it goes and the new one is the last', x = 'ok 1' and cardinality(ids) = 5 and ids[1:4] = was[2:5]
    and (select e.backup from public.e2e_passkey_backups e where e.id = ids[5]) = good, x);
  x := pg_temp.add(a, a_keys, good, was[1]);
  perform pg_temp.ok('the same call again replaces no other', x = '54000 e2e_limit' and pg_temp.copies(phone) = ids, x);

  -- 6. What makes them go ----------------------------------------------------------------------------------------
  select jsonb_agg(to_jsonb(e) order by e.id) into recovery from public.e2e_backups e;
  delete from auth.webauthn_credentials where id = phone;
  perform pg_temp.ok('the passkey deleted: its copies go, the other''s stay', pg_temp.copies(phone) = '{}' and cardinality(pg_temp.copies(laptop)) = 1 and cardinality(pg_temp.copies(b_phone)) = 1);
  perform pg_temp.ok('the recovery backups stay as they were', recovery = (select jsonb_agg(to_jsonb(e) order by e.id) from public.e2e_backups e));
  x := pg_temp.add(a, a_keys, good);
  perform pg_temp.ok('and it takes no new one', x = '55000 e2e_passkey_gone', x);
  old_keys := a_keys;
  a_keys := pg_temp.identity(a);
  perform pg_temp.ok('new keys: the copies of the ones before go, someone else''s stay', pg_temp.copies(laptop) = '{}' and cardinality(pg_temp.copies(b_phone)) = 1);
  perform pg_temp.ok('the recovery backups stay, with one more', (select count(*) from public.e2e_backups) = jsonb_array_length(recovery) + 1);
  x := pg_temp.add(a, old_keys, pg_temp.copy(a, laptop));
  perform pg_temp.ok('the keys before take none', x = '55000 e2e_identity_changed' and pg_temp.copies(laptop) = '{}', x);
  x := pg_temp.add(a, a_keys, pg_temp.copy(a, laptop));
  perform pg_temp.ok('the new ones do', x = 'ok 1', x);
  delete from auth.users where id = a;
  perform pg_temp.ok('the account deleted: its copies go, someone else''s stay', (select count(*) from public.e2e_passkey_backups) = 1 and cardinality(pg_temp.copies(b_phone)) = 1);

  -- 7. How it is made ----------------------------------------------------------------------------------------------
  -- The hosted project's postgres has no more rights than this.
  perform pg_temp.ok('postgres, who made it, is no superuser and does not own the passkeys', current_user = 'postgres' and not (select rolsuper from pg_roles where rolname = 'postgres')
    and (select c.relowner <> 'postgres'::regrole from pg_class c where c.oid = 'auth.webauthn_credentials'::regclass), current_user);
  select string_agg(format('%s %s', c.confrelid::regclass, c.confdeltype), ', ' order by c.confrelid::regclass::text) into x
    from pg_constraint c where c.conrelid = 'public.e2e_passkey_backups'::regclass and c.contype = 'f' and c.convalidated;
  perform pg_temp.ok('goes with the account, the passkey and the keys', x = 'auth.users c, auth.webauthn_credentials c, e2e_identities c', x);
  select count(*) into n from pg_constraint c where c.conrelid = 'public.e2e_passkey_backups'::regclass and c.contype = 'f'
     and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]);
  perform pg_temp.ok('an index for each', n = 0, n::text);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'e2e_passkeys: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'e2e_passkeys: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
