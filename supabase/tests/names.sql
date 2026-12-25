-- Checks for 20261224051900_names.sql: who can change whose name, which names
-- are refused, and what bots and old messages show afterwards.
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "NAMES PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/names.sql
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
begin;

create temp table ids (k text primary key, id uuid not null default gen_random_uuid());
create temp table results (n int generated always as identity, name text, ok boolean, detail text);
create function pg_temp.id(p text) returns uuid language sql as $$ select id from ids where k = p $$;

-- Runs one statement as a role and gives 'ok:<rows>' or the SQLSTATE.
-- {name} in the statement becomes that fixture's uuid.
create function pg_temp.run(p_role text, p_who text, p_sql text) returns text language plpgsql as $$
declare r record; n int; s text := p_sql;
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', quote_literal(r.id)); end loop;
  begin
    perform set_config('request.jwt.claims', case when p_who is null then '{}' else
      json_build_object('sub', pg_temp.id(p_who), 'role', p_role)::text end, true);
    perform set_config('role', p_role, true);
    execute s;
    get diagnostics n = row_count;
    perform set_config('role', 'none', true);
    return 'ok:' || n;
  exception when others then
    return sqlstate;
  end;
end $$;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want)) $$;
create function pg_temp.rls(p_name text, p_who text, p_sql text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('authenticated', p_who, p_sql), p_want) $$;
-- As the api function calls the hub.
create function pg_temp.me(p_name text, p_who text, p_new text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('service_role', null, format('select public.hub_set_member_name({%s}, {ws}, %L)', p_who, p_new)), p_want) $$;
create function pg_temp.bot(p_name text, p_who text, p_bot text, p_new text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('service_role', null, format('select public.hub_rename_agent({%s}, {%s}, %L)', p_who, p_bot, p_new)), p_want) $$;
create function pg_temp.name_of(p text) returns text language sql as $$
  select coalesce((select display_name from public.workspace_members where user_id = pg_temp.id(p) and workspace_id = pg_temp.id('ws')),
                  (select display_name from public.agents where id = pg_temp.id(p))) $$;

-- ---- fixtures: workspace A with one of each, workspace B ------------------
insert into ids (k) values ('owner'), ('admin'), ('member'), ('member2'), ('b_owner'), ('b_admin');
insert into auth.users (id, email, aud, role)
select id, k || '@names.test.invalid', 'authenticated', 'authenticated' from ids;
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws') and name = 'general';
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'), (pg_temp.id('ws'), pg_temp.id('member'), 'member'),
  (pg_temp.id('ws'), pg_temp.id('member2'), 'member'), (pg_temp.id('ws_b'), pg_temp.id('b_admin'), 'admin');
insert into ids (k) values ('scout'), ('coder'), ('gone'), ('b_bot');
insert into public.agents (id, workspace_id, handle, display_name, created_by, archived_at, deleted_at, deleted_handle) values
  (pg_temp.id('scout'), pg_temp.id('ws'), 'scout', 'Scout', pg_temp.id('member'), null, null, null),
  (pg_temp.id('coder'), pg_temp.id('ws'), 'claude-test', 'Coder', pg_temp.id('owner'), null, null, null),
  (pg_temp.id('gone'), pg_temp.id('ws'), 'deleted-1', 'Old Bot', pg_temp.id('owner'), now(), now(), 'old'),
  (pg_temp.id('b_bot'), pg_temp.id('ws_b'), 'far', 'Far', pg_temp.id('b_owner'), null, null, null);
insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
select pg_temp.id('ws'), pg_temp.id('general'), 'agent', pg_temp.id(k), 'post' from (values ('scout'), ('coder')) b (k);
insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
values (pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id('member'), 'text', '@scout hello');
insert into ids select 'old_message', id from public.messages where workspace_id = pg_temp.id('ws') and body_text(messages) = '@scout hello';

-- ---- a person's own name --------------------------------------------------
create function pg_temp.sender(p_who text) returns text language sql as $$
  select s->>'display_name' || '|' || coalesce(s->>'name', '-') || '|' || coalesce(s->>'role', '-')
    from private.hub_sender(pg_temp.id('ws'), 'human', pg_temp.id(p_who), null, null) s $$;
select pg_temp.want('without a name, bots see the role as before', pg_temp.sender('owner'), 'owner|-|owner');
select pg_temp.me('the owner names themselves', 'owner', '  Weiting ' || chr(10) || ' Lin ', 'ok:1');
select pg_temp.want('... on one line, without the spaces around it', pg_temp.name_of('owner'), 'Weiting Lin');
select pg_temp.want('... and bots see the name and the role', pg_temp.sender('owner'), 'Weiting Lin（owner）|Weiting Lin|owner');
select pg_temp.me('a member names themselves', 'member', '小明', 'ok:1');
select pg_temp.want('... also bots, with their own role', pg_temp.sender('member'), '小明（member）|小明|member');
select pg_temp.me('an emoji made of several characters stays whole', 'member2', '👩‍💻', 'ok:1');
select pg_temp.want('... as it was typed', pg_temp.name_of('member2'), '👩‍💻');
select pg_temp.me('someone from another workspace cannot', 'b_owner', 'Eve', '42501');
select pg_temp.me('40 characters fit', 'admin', repeat('名', 40), 'ok:1');
select pg_temp.me('41 do not', 'admin', repeat('名', 41), '22023');
select pg_temp.me('only marks is no name', 'admin', '@ - _', '22023');
select pg_temp.me('the name of someone else is taken', 'admin', '小明', '55000');
select pg_temp.me('... in other letters too', 'admin', 'ＷＥＩＴＩＮＧ-lin', '55000');
select pg_temp.me('... and with hidden characters', 'admin', '小' || U&'\200B' || '明', '55000');
select pg_temp.me('the name of a bot is taken', 'admin', 'scout', '55000');
select pg_temp.me('... its handle too', 'admin', 'Claude Test', '55000');
select pg_temp.me('the name of a deleted bot is free', 'admin', 'Old Bot', 'ok:1');
select pg_temp.me('a name used in another workspace is free', 'admin', 'Far', 'ok:1');
select pg_temp.me('a role is no name', 'member', 'Owner', '22023');
select pg_temp.me('... also in Chinese', 'member', '管理員', '22023');
select pg_temp.me('... nor behind a name', 'member', '小明（Owner）', '22023');
select pg_temp.me('other brackets are fine', 'member', '小明（台中）', 'ok:1');
select pg_temp.me('one can write the own name in another way', 'member', '小 明（台中）', 'ok:1');
select pg_temp.me('an empty name takes it away', 'admin', '  ', 'ok:1');
select pg_temp.want('... and the role is back', pg_temp.sender('admin'), 'admin|-|admin');
select pg_temp.want('the audit log has the old and the new name, and who',
  (select string_agg(format('%s %s', actor_user_id = pg_temp.id('admin'), detail), ' ' order by id) from public.audit_log
    where workspace_id = pg_temp.id('ws') and action = 'member.renamed' and target_id = pg_temp.id('admin')::text and detail->>'to' is null),
  't {"to": null, "from": "Far"}');
select pg_temp.rls('nobody changes a name past the hub', 'owner', $$update public.workspace_members set display_name = 'x' where user_id = {owner}$$, '42501');
select pg_temp.rls('... or calls the hub as someone else', 'member', $$select public.hub_set_member_name({owner}, {ws}, 'x')$$, '42501');
delete from public.workspace_members where user_id = pg_temp.id('member2');
select pg_temp.rls('an admin cannot name the person they add', 'admin',
  $$insert into public.workspace_members (workspace_id, user_id, role, display_name) values ({ws}, {member2}, 'member', 'x')$$, '42501');
select pg_temp.rls('... nor add them without one: people join by invite', 'admin', $$insert into public.workspace_members (workspace_id, user_id, role) values ({ws}, {member2}, 'member')$$, '42501');
insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws'), pg_temp.id('member2'), 'member');
select pg_temp.rls('a member reads the names in their workspace', 'member', 'select 1 from public.workspace_members where display_name is not null', 'ok:2');
select pg_temp.rls('... nobody else does', 'b_owner', 'select 1 from public.workspace_members where workspace_id = {ws}', 'ok:0');

-- ---- a bot's name ---------------------------------------------------------
select pg_temp.bot('the owner of the bot renames it', 'member', 'scout', '找資料的', 'ok:1');
select pg_temp.want('... its handle stays', (select display_name || ' @' || handle from public.agents where id = pg_temp.id('scout')), '找資料的 @scout');
select pg_temp.bot('an admin renames it', 'admin', 'scout', 'Scout 2', 'ok:1');
select pg_temp.bot('the workspace owner renames it', 'owner', 'scout', 'Scout', 'ok:1');
select pg_temp.bot('a member cannot rename the bot of someone else', 'member', 'coder', 'Mine', '42501');
select pg_temp.bot('an admin of another workspace cannot', 'b_admin', 'scout', 'Mine', '42501');
select pg_temp.bot('a deleted bot cannot be renamed', 'owner', 'gone', 'Back', 'P0002');
select pg_temp.bot('a bot always has a name', 'owner', 'coder', ' ', '22023');
select pg_temp.bot('81 characters are too many', 'owner', 'coder', repeat('x', 81), '22023');
select pg_temp.bot('the name of a person is taken', 'owner', 'coder', 'weiting lin', '55000');
select pg_temp.bot('the name of another bot is taken', 'owner', 'coder', 'SCOUT', '55000');
select pg_temp.bot('its own handle is not', 'owner', 'coder', 'Claude Test', 'ok:1');
select pg_temp.bot('a role is no name for a bot', 'owner', 'coder', 'owner', '22023');
select pg_temp.want('the audit log has every change', (select count(*)::text from public.audit_log
  where workspace_id = pg_temp.id('ws') and action = 'agent.renamed'), '4');
select pg_temp.rls('nobody renames a bot past the hub', 'owner', $$update public.agents set display_name = 'x' where id = {scout}$$, '42501');
select pg_temp.rls('... or calls the hub as someone else', 'member', $$select public.hub_rename_agent({owner}, {coder}, 'x')$$, '42501');

-- ---- mentions after a rename ----------------------------------------------
select pg_temp.want('an old message still mentions the bot', (select (mentioned_agent_ids = array[pg_temp.id('scout')])::text from public.messages where id = pg_temp.id('old_message')), 'true');
insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
values (pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id('member'), 'text', '@claude-test hi @Coder');
select pg_temp.want('and the @handle keeps finding it', (select count(*)::text from public.messages
  where workspace_id = pg_temp.id('ws') and mentioned_agent_ids = array[pg_temp.id('coder')]), '1');

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'NAMES FAILED: % of % checks', bad, total; end if;
end $$;
select 'NAMES PASSED: ' || count(*) || ' checks' from results;
rollback;
