-- Checks for 20261227000000_no_executables.sql: programs and installers are refused when an upload slot is made and
-- when the message is written, for a bot and for a person; every other file goes through as before, and files that are
-- on messages already stay. Over HTTP, MCP and with the connector: http_no_executables.py. Runs in one transaction
-- that is rolled back. Every check that fails prints FAIL; the last line is "NO EXECUTABLES: n checks passed", or psql
-- exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/no_executables.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;
\o /dev/null

create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create temp table v (k text primary key, id text);
create function pg_temp.v(p text) returns text language sql as $$ select id from v where k = p $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
-- One statement's first value as text, or "SQLSTATE message".
create function pg_temp.run(p_role text, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.v('owner'), 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
  execute p_sql into r;
  perform set_config('role', 'none', true);
  return coalesce(r, 'null');
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

-- The four ways in: a slot and a message, by a bot and by a person.
create function pg_temp.slot(p_who text, p_name text, p_mime text default '', p_ch text default 'ch') returns text language sql as $$
  select case p_who
    when 'bot' then pg_temp.run('service_role', format('select public.hub_attachment_slot(%L, %L, null, %L, %L, 100)', pg_temp.v('token'), pg_temp.v(p_ch), p_name, p_mime))
    else pg_temp.run('authenticated', format('select public.attachment_slot_for_me(%L, %L, %L, 100)', pg_temp.v(p_ch), p_name, p_mime)) end $$;
-- Gives the file as the message has it.
create function pg_temp.send(p_who text, p_file jsonb) returns text language sql as $$
  select case p_who
    when 'bot' then pg_temp.run('service_role', format('select public.hub_send_message(%L, %L, ''x'', %L, null, ''text'', %L)->''attachments''->0',
      pg_temp.v('token'), pg_temp.v('ch'), gen_random_uuid(), jsonb_build_array(p_file)))
    else pg_temp.run('authenticated', format(
      'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments)
       values (%L, %L, ''human'', %L, ''x'', %L) returning attachments->0', pg_temp.v('ws'), pg_temp.v('ch'), pg_temp.v('owner'), jsonb_build_array(p_file))) end $$;
create function pg_temp.stored(p_path text, p_mime text) returns void language sql as $$
  insert into storage.objects (bucket_id, name, metadata) values ('attachments', p_path, jsonb_build_object('size', 100, 'mimetype', p_mime)) $$;
create function pg_temp.refusal(p_shown text) returns text language sql as $$
  select format('22023 file_blocked: programs and installers (%s) are not allowed. Don''t send this file again: leave it out, or post a link to where it can be downloaded', p_shown) $$;
-- Refused in all four ways, in the same words. The messages name a file that was uploaded under another name.
create function pg_temp.blocked(p_what text, p_name text, p_shown text, p_mime text default null) returns void language sql as $$
  select pg_temp.want(format('%s: slot, %s', p_what, w), pg_temp.slot(w, p_name, p_mime), pg_temp.refusal(p_shown)),
         pg_temp.want(format('%s: message, %s', p_what, w),
           pg_temp.send(w, jsonb_strip_nulls(jsonb_build_object('path', pg_temp.v('file'), 'name', p_name, 'mime', p_mime))), pg_temp.refusal(p_shown))
  from unnest(array['bot', 'person']) w $$;
-- Gets a slot, and once uploaded is on a message under the name it came with.
create function pg_temp.taken(p_name text, p_mime text default '') returns void language plpgsql as $$
declare w text; got text; f jsonb;
begin
  foreach w in array array['bot', 'person'] loop
    got := pg_temp.slot(w, p_name, p_mime);
    if got like '{%' then
      f := got::jsonb - 'max_size';
      perform pg_temp.stored(f->>'path', f->>'mime');
      got := pg_temp.send(w, f);
    end if;
    perform pg_temp.want(format('taken: %s (%s), %s', p_name, p_mime, w), case when got like '{%' then got::jsonb->>'name' else got end, p_name);
  end loop;
end $$;

insert into v values ('owner', gen_random_uuid()), ('token', 'bdl_test_' || gen_random_uuid());
insert into auth.users (id, email, aud, role) values (pg_temp.v('owner')::uuid, 'owner@programs.test.invalid', 'authenticated', 'authenticated');
insert into v select 'ws', public.hub_bootstrap(pg_temp.v('owner')::uuid)->'workspace'->>'id';
insert into v select 'ch', id from public.channels where workspace_id = pg_temp.v('ws')::uuid and name = 'general';
with a as (insert into public.agents (workspace_id, handle, display_name) values (pg_temp.v('ws')::uuid, 'sender', 'Sender') returning id)
insert into v select 'agent', id from a;
insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
values (pg_temp.v('ws')::uuid, pg_temp.v('ch')::uuid, 'agent', pg_temp.v('agent')::uuid, 'post');
with c as (insert into public.connectors (workspace_id, agent_id, mode, status) values (pg_temp.v('ws')::uuid, pg_temp.v('agent')::uuid, 'polling', 'connected') returning id)
insert into public.connector_credentials (connector_id, token_hash, token_prefix) select id, private.hub_sha256(pg_temp.v('token')), 'bdl_test' from c;

-- A message with a program on it, as from before the rule.
insert into v select 'old', format('%s/%s/%s-setup.exe', pg_temp.v('ws'), pg_temp.v('ch'), gen_random_uuid());
select pg_temp.stored(pg_temp.v('old'), 'application/octet-stream');
alter table public.messages disable trigger messages_check_attachments;
with m as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments)
  values (pg_temp.v('ws')::uuid, pg_temp.v('ch')::uuid, 'human', pg_temp.v('owner')::uuid, 'old',
          jsonb_build_array(jsonb_build_object('path', pg_temp.v('old'), 'name', 'setup.exe', 'mime', 'application/octet-stream', 'size', 100))) returning id)
insert into v select 'old message', id from m;
alter table public.messages enable trigger messages_check_attachments;

-- The file the refused messages name: its slot was asked for as notes.txt.
insert into v select 'file', pg_temp.slot('person', 'notes.txt')::jsonb->>'path';
select pg_temp.stored(pg_temp.v('file'), 'text/plain');

-- ---- refused by name -------------------------------------------------------
-- Written out here, so that one missing in the migration is noticed.
create temp table ext as select x from unnest(string_to_array(
  'exe com scr pif msi msp msix msixbundle appx appxbundle bat cmd vbs vbe jse wsf wsh hta cpl lnk reg dll msc ocx '
  'dmg pkg mpkg app command apk apks xapk aab ipa deb rpm appimage run jar jnlp iso img', ' ')) x;
select pg_temp.blocked('.' || x, 'setup.' || x, '.' || x), pg_temp.blocked('.' || upper(x), 'SETUP.' || upper(x), '.' || x) from ext;
select pg_temp.blocked(what, name, '.exe') from (values
  ('mixed case', 'Setup.eXe'), ('two extensions', '報告.pdf.exe'), ('only an extension', '.exe'),
  ('dot at the end', 'setup.exe.'), ('dots and spaces at the end', 'setup.exe . .. '),
  ('no-break space at the end', E'setup.exe\u00a0'), ('ideographic space at the end', E'setup.exe\u3000.'),
  ('line break at the end', E'setup.exe\r\n'),
  ('zero-width space at the end', E'setup.exe\u200b'), ('zero-width characters in it', E'setup.\u200be\u200dx\u2060e\ufeff'),
  ('soft hyphen in it', E'setup.e\u00adxe'), ('writing direction turned', E'invoice\u202Efdp.exe'),
  ('writing direction turned at the end', E'setup.exe\u202E'), ('direction isolates', E'setup.\u2066exe\u2069'),
  ('over 200 characters', repeat('a', 210) || '.exe'), ('.exe where the name is cut', repeat('a', 196) || '.exe.txt')) t(what, name);

-- ---- refused by type -------------------------------------------------------
select pg_temp.blocked('type ' || t, 'notes.txt', shown, t) from (values
  ('application/x-msdownload', 'application/x-msdownload'), ('application/x-msdownload; charset=binary', 'application/x-msdownload'),
  ('Application/X-MSDOWNLOAD', 'application/x-msdownload'), ('application/vnd.microsoft.portable-executable', 'application/vnd.microsoft.portable-executable'),
  ('application/x-apple-diskimage', 'application/x-apple-diskimage'), ('application/vnd.android.package-archive', 'application/vnd.android.package-archive'),
  ('application/vnd.debian.binary-package', 'application/vnd.debian.binary-package'), ('application/java-archive', 'application/java-archive'),
  ('application/x-iso9660-image', 'application/x-iso9660-image'), ('application/x-java-jnlp-file', 'application/x-java-jnlp-file')) x(t, shown);

-- ---- refused without a name: the one in the path counts --------------------
select pg_temp.want(format('message without a name (%s), %s', coalesce(name::text, 'none'), w),
    pg_temp.send(w, jsonb_strip_nulls(jsonb_build_object('path', pg_temp.v('old'), 'name', name))), pg_temp.refusal('.exe'))
  from unnest(array['bot', 'person']) w, unnest(array[null, '""', '"  "', '7']::jsonb[]) name;
select pg_temp.want('nothing refused is on a message', (select count(*)::text from public.messages where channel_id = pg_temp.v('ch')::uuid and attachments <> '[]'), '1');

-- ---- taken as before -------------------------------------------------------
select pg_temp.taken(name) from unnest(array['install.sh', 'deploy.ps1', 'main.py', 'app.js', 'Program.cs', 'notes.md', '報告.pdf', 'photo.PNG',
  'src.zip', 'a.7z', 'src.tar.gz', 'a.exe.zip', 'setup.exe.txt', 'exe', 'setup-exe', 'my.exercise', 'app.json', E'👩\u200d💻 notes.txt', E'❤\ufe0f.png', E'❤\ufe0f']) name;
select pg_temp.taken(name, mime) from (values ('install.sh', 'application/x-sh'), ('main.py', 'text/x-python'), ('app.js', 'text/javascript'),
  ('deploy.ps1', 'application/x-powershell'), ('src.zip', 'application/zip'), ('data.bin', 'application/octet-stream'), ('報告.pdf', 'application/pdf')) t(name, mime);
select pg_temp.want('a message without a name, of another file, ' || w, pg_temp.send(w, jsonb_build_object('path', pg_temp.v('file')))::jsonb->>'name', 'notes.txt')
  from unnest(array['bot', 'person']) w;

-- ---- the stored name follows the same rule ---------------------------------
select pg_temp.taken(name) from unnest(array['x.com 報價', repeat('a', 56) || '.app 說明']) name;
select pg_temp.want(format('stored name of %s, %s', name, w), substr(pg_temp.slot(w, name)::jsonb->>'path', 112), stored)
  from unnest(array['bot', 'person']) w, (values ('x.com 報價', 'x.com_'), (repeat('a', 56) || '.app 說明', repeat('a', 56) || '.ap_'),
    ('notes.txt', 'notes.txt'), ('報告 2.pdf', '2.pdf')) t(name, stored);

-- ---- files from before stay ------------------------------------------------
select pg_temp.want('a bot can still get it', pg_temp.run('service_role', format('select public.hub_bot_attachment(%L, %L)->>''name''', pg_temp.v('token'), pg_temp.v('old'))), 'setup.exe');
select pg_temp.want('the functions still find it to make a link', pg_temp.run('service_role',
  format('select public.hub_message_attachments(array[%L]::uuid[])->%L->0->>''path''', pg_temp.v('old message'), pg_temp.v('old message'))), pg_temp.v('old'));
select pg_temp.want('a person still sees it', pg_temp.run('authenticated',
  format('select attachments->0->>''name'' from public.messages where id = %L', pg_temp.v('old message'))), 'setup.exe');

-- ---- end-to-end encrypted channels, and who can call the functions ---------
with c as (insert into public.channels (workspace_id, name, visibility, created_by, e2e)
  values (pg_temp.v('ws')::uuid, 'vault', 'private', pg_temp.v('owner')::uuid, true) returning id)
insert into v select 'e2e', id from c;
alter table public.channel_members disable trigger channel_members_e2e; -- in without the signed list of members, which is not what this tests
insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
values (pg_temp.v('ws')::uuid, pg_temp.v('e2e')::uuid, 'agent', pg_temp.v('agent')::uuid, 'post');
alter table public.channel_members enable trigger channel_members_e2e;
select pg_temp.want(format('encrypted channel: no files yet (%s, %s)', name, w), pg_temp.slot(w, name, '', 'e2e'), '55000 e2e_not_yet: no files in an end-to-end encrypted channel yet')
  from unnest(array['bot', 'person']) w, unnest(array['setup.exe', 'notes.txt']) name;
select pg_temp.want('who may run ' || f, (select string_agg(r, ',') from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, f, 'execute')), who)
  from (values ('private.attachment_ext(text)', 'service_role'), ('private.attachment_blocked(text)', 'service_role'),
    ('private.attachment_type_blocked(text)', 'service_role'), ('private.attachment_no_program(text, text)', 'service_role'),
    ('private.attachment_slot(uuid, uuid, text, text, bigint)', 'service_role'), ('private.attachments_check(uuid, uuid, jsonb)', null)) x(f, who);

\o
select 'FAIL ' || name || ': ' || detail from results where ok is not true order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where ok is not true), count(*) into bad, total from results;
  if bad > 0 then raise exception 'NO EXECUTABLES: % of % checks failed', bad, total; end if;
  raise notice 'NO EXECUTABLES: % checks passed', total;
end $$;
rollback;
