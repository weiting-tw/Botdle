-- Checks for 20261226120000_files_r2.sql: nothing changes without a key; who can reach the keys
-- and functions; what a key in use changes; what a message may name. Files themselves are in
-- http_files_r2.py. Runs in one transaction that is rolled back. Every check prints PASS or
-- FAIL; the last line is "FILES R2 PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/files_r2.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create temp table v (k text primary key, id text);
create function pg_temp.v(p text) returns text language sql as $$ select id from v where k = p $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
-- One statement's first value as text, or the SQLSTATE.
create function pg_temp.run(p_role text, p_who text, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', coalesce(jsonb_build_object('sub', pg_temp.v(p_who), 'role', p_role)::text, '{}'), true);
  perform set_config('role', p_role, true);
  execute p_sql into r;
  perform set_config('role', 'none', true);
  return coalesce(r, 'null');
exception when others then
  return sqlstate;
end $$;
create function pg_temp.hub(p_sql text) returns text language sql as $$ select pg_temp.run('service_role', null, p_sql) $$;
create function pg_temp.own(p_sql text) returns text language sql as $$ select pg_temp.run('postgres', null, p_sql) $$;
-- A message of the owner's that names one file: 'ok' or the SQLSTATE.
create function pg_temp.say(p_path text, p_size int default 100) returns text language sql as $$
  select pg_temp.run('authenticated', 'owner', format(
    'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments)
     values (%L, %L, ''human'', %L, ''x'', %L) returning ''ok''', pg_temp.v('ws'), pg_temp.v('ch'), pg_temp.v('owner'),
     jsonb_build_array(jsonb_build_object('path', p_path, 'name', 'f.png', 'mime', 'image/png', 'size', p_size)))) $$;
create function pg_temp.path() returns text language sql volatile as $$
  select pg_temp.v('ws') || '/' || pg_temp.v('ch') || '/' || gen_random_uuid() || '-f.png' $$;
create function pg_temp.in_storage(p_path text, p_at timestamptz default clock_timestamp()) returns void language sql as $$
  insert into storage.objects (bucket_id, name, metadata, created_at) values ('attachments', p_path, '{"size": 100, "mimetype": "image/png"}', p_at) $$;
create function pg_temp.new_file(p_path text) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_file_new(''attachments'', %L, ''image/png'', 100)', p_path)) $$;

insert into v values ('owner', gen_random_uuid()), ('other', gen_random_uuid());
insert into auth.users (id, email, aud, role) select id::uuid, k || '@files.test.invalid', 'authenticated', 'authenticated' from v;
insert into v select 'ws', public.hub_bootstrap(pg_temp.v('owner')::uuid)->'workspace'->>'id';
insert into v select 'ws2', public.hub_bootstrap(pg_temp.v('other')::uuid)->'workspace'->>'id';
insert into v select 'ch', id from public.channels where workspace_id = pg_temp.v('ws')::uuid and name = 'general';
insert into v select k, pg_temp.path() from unnest(array['before', 'new', 'late', 'back', 'moved']) k;

-- ---- without a key ---------------------------------------------------------
select pg_temp.want('no key is in use after the migration', (select count(*)::text from private.file_keys), '0');
select pg_temp.want('a new file goes to Supabase Storage', pg_temp.new_file(pg_temp.v('before')), 'false');
select pg_temp.want('and nothing is noted', (select count(*)::text from private.files), '0');
select pg_temp.in_storage(pg_temp.v('before'), now() - interval '1 minute');
select pg_temp.want('a message can name it', pg_temp.say(pg_temp.v('before')), 'ok');
select pg_temp.want('but not with another size', pg_temp.say(pg_temp.v('before'), 99), '22023');
select pg_temp.want('nor one that is nowhere', pg_temp.say(pg_temp.path()), 'P0002');
select pg_temp.want('moving needs a key', pg_temp.own('select private.files_move(''r2'')'), '55000');

-- ---- keys ------------------------------------------------------------------
insert into v select 'k1', key_id from private.file_key_new();
insert into v select 'k2', key_id from private.file_key_new();
select pg_temp.want('a new key is not in use yet', pg_temp.new_file(pg_temp.path()), 'false');
select pg_temp.want('a key that does not exist can''t be used', pg_temp.own('select private.file_key_use(gen_random_uuid())'), '55000');
select private.file_key_use(pg_temp.v('k1')::uuid);
select pg_temp.want('one key is in use, and can be read', (select string_agg(active || ' ' || readable, ', ' order by active desc) from private.file_key_status()), 'true true, false true');
select pg_temp.want('the key is 256 bits', (select length(private.file_key_secret(pg_temp.v('k1')::uuid))::text), '64');
select pg_temp.want('two workspaces have two keys, neither the one in Vault', (select count(distinct x)::text from unnest(array[
  private.file_key_of(pg_temp.v('k1')::uuid, pg_temp.v('ws')), private.file_key_of(pg_temp.v('k1')::uuid, pg_temp.v('ws2')),
  private.file_key_of(pg_temp.v('k2')::uuid, pg_temp.v('ws')), private.file_key_secret(pg_temp.v('k1')::uuid)]) x where length(x) = 64), '4');

-- ---- who can reach them ----------------------------------------------------
select pg_temp.want(format('%s can''t read %s', r, t), pg_temp.run(r, 'owner', 'select count(*) from private.' || t), '42501')
  from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['file_keys', 'files', 'files_problems']) t;
select pg_temp.want('who may run ' || f.name, (select string_agg(r, ',' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, f.oid, 'execute')), f.who)
  from (select p.oid, n.nspname || '.' || p.proname as name,
          case when p.proname in ('icon_files_for_me') then 'authenticated' when p.proname = 'icon_place' then 'authenticated,service_role'
               when n.nspname = 'public' or p.proname = 'file_stored' then 'service_role' end as who
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private') and p.proname ~ '^(hub_files?_|hub_file$|file_|files_|icon_place|icon_files_for_me)') f;
select pg_temp.want('a person is told of no picture they may not see', pg_temp.run('authenticated', 'other', format('select public.icon_files_for_me(array[%L])', pg_temp.v('ws') || '/a/b.webp')), '{}');

-- ---- with a key ------------------------------------------------------------
select pg_temp.want('a new file goes to R2', pg_temp.new_file(pg_temp.v('new')), 'true');
select pg_temp.want('its place is given once', pg_temp.new_file(pg_temp.v('new')), '23505');
select pg_temp.want('no message can name it before it is there', pg_temp.say(pg_temp.v('new')), 'P0002');
select pg_temp.want('it can''t be read either', pg_temp.hub(format('select public.hub_file(''attachments'', %L, false)', pg_temp.v('new'))), 'null');
select pg_temp.want('the upload gets the workspace''s key', pg_temp.hub(format('select public.hub_file(''attachments'', %L, true)->>''key''', pg_temp.v('new'))),
  private.file_key_of(pg_temp.v('k1')::uuid, pg_temp.v('ws')));
select public.hub_file_arrived('attachments', pg_temp.v('new'));
select pg_temp.want('then it can be named', pg_temp.say(pg_temp.v('new')), 'ok');
select pg_temp.want('and is not taken again', pg_temp.hub(format('select public.hub_file(''attachments'', %L, true)', pg_temp.v('new'))), 'null');
select pg_temp.want('a file from before the key can still be named', pg_temp.say(pg_temp.v('before')), 'ok');
select pg_temp.in_storage(pg_temp.v('late'));
select pg_temp.want('one stored in the clear since then can''t', pg_temp.say(pg_temp.v('late')), 'P0002');

-- ---- the key is wrong or gone ----------------------------------------------
select vault.update_secret(secret_id, repeat('0', 64)) from private.file_keys where id = pg_temp.v('k1')::uuid;
select pg_temp.want('a wrong key: no new file', pg_temp.new_file(pg_temp.path()), '55000');
select pg_temp.want('and no key for what is there', pg_temp.hub(format('select public.hub_file(''attachments'', %L, false)', pg_temp.v('new'))), '55000');
select pg_temp.want('nor can it be put in use', pg_temp.own(format('select private.file_key_use(%L)', pg_temp.v('k1'))), '55000');
delete from vault.secrets where id = (select secret_id from private.file_keys where id = pg_temp.v('k1')::uuid);
select pg_temp.want('no key: no new file', pg_temp.new_file(pg_temp.path()), '55000');
select pg_temp.want('a key that files need is not dropped', pg_temp.own(format('select private.file_key_drop(%L)', pg_temp.v('k1'))), '55000');

-- ---- another key, and none -------------------------------------------------
select private.file_key_use(pg_temp.v('k2')::uuid);
select pg_temp.want('another key can be used', pg_temp.new_file(pg_temp.v('moved')), 'true');
select pg_temp.want('files with the old key are left to move', (select count(*)::text from private.files_left('r2') where path = pg_temp.v('new')), '1');
select pg_temp.want('no way back while a key is in use', pg_temp.own('select private.files_move(''supabase'')'), '55000');
select private.file_key_stop();
select pg_temp.want('stopped: new files go to Supabase Storage', pg_temp.new_file(pg_temp.v('back')), 'false');
select pg_temp.in_storage(pg_temp.v('back'));
select pg_temp.want('and can be named', pg_temp.say(pg_temp.v('back')), 'ok');
select pg_temp.want('the job''s functions need its key', pg_temp.hub('select public.hub_file_move_next(''wrong'', ''supabase'')') || pg_temp.hub('select public.hub_file_orphans(''wrong'')'), '2800028000');

-- ---- moving, one file at a time --------------------------------------------
-- The key of the job is made up here, and goes with the rest.
delete from vault.secrets where name = 'botdle_attachment_sweep_key';
select vault.create_secret('files-r2-test', 'botdle_attachment_sweep_key') is not null as made \gset
-- Files that are there already are out of the way, and two are there to move.
update private.files set read_from = 'supabase' where read_from = 'r2';
insert into private.files (bucket, path, mime, size, key_id, created_at, stored_at)
select 'attachments', pg_temp.v('ws') || '/' || pg_temp.v('ch') || '/' || n, 'image/png', 100, pg_temp.v('k2')::uuid, now() - interval '1 day' + n * interval '1 minute', now()
from generate_series(1, 2) n;
create function pg_temp.next() returns text language sql volatile as $$
  select right(pg_temp.hub('select public.hub_file_move_next(''files-r2-test'', ''supabase'')->>''path'''), 2) $$;
create function pg_temp.at(p_n int) returns text language sql as $$ select pg_temp.v('ws') || '/' || pg_temp.v('ch') || '/' || p_n $$;
select pg_temp.want('the oldest file is moved first', pg_temp.next(), '/1');
select pg_temp.want('another round gets none meanwhile', pg_temp.next(), 'll');
update private.files set moving_at = now() - interval '8 minutes' where moving_at is not null;
select pg_temp.want('a round was stopped at it: later the others go first', pg_temp.next(), '/2');
select pg_temp.want('one is moved', pg_temp.hub(format('select public.hub_file_moved(''attachments'', %L, ''supabase'', ''x'', null)', pg_temp.at(2))), 'true');
select pg_temp.want('then that one again', pg_temp.next(), '/1');
select pg_temp.hub(format('select public.hub_file_problem(''attachments'', %L, ''x'')', pg_temp.at(1))) as said \gset
select pg_temp.want('a problem ends its turn', (select count(*)::text from private.files where moving_at is not null), '0');
select pg_temp.want('and it is left out', pg_temp.next(), 'll');

select case when ok then 'PASS ' || name else 'FAIL ' || name || ': ' || detail end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where ok is not true), count(*) into bad, total from results;
  if bad > 0 then raise exception 'FILES R2: % of % checks failed', bad, total; end if;
end $$;
select 'FILES R2 PASSED: ' || count(*) || ' checks' from results;
rollback;
