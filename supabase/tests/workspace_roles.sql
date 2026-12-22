-- Checks for 20261222070000_workspace_roles.sql: what owner, admin, member and
-- people outside the workspace can and cannot do, and the last-owner guard.
-- Runs in one transaction that is rolled back. Every check prints PASS or FAIL;
-- the last line is "WORKSPACE ROLES PASSED: n checks", or psql exits non-zero.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/workspace_roles.sql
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
-- As a signed-in person, straight at the tables (RLS).
create function pg_temp.rls(p_name text, p_who text, p_sql text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('authenticated', p_who, p_sql), p_want) $$;
-- As the api function calls the hub.
create function pg_temp.hub(p_name text, p_sql text, p_want text) returns void language sql as $$
  select pg_temp.want(p_name, pg_temp.run('service_role', null, p_sql), p_want) $$;
create function pg_temp.role_of(p_ws text, p_who text) returns text language sql as $$
  select role::text from public.workspace_members where workspace_id = pg_temp.id(p_ws) and user_id = pg_temp.id(p_who) $$;

-- ---- fixtures: workspace A with one of each, workspace B ------------------
insert into ids (k) values ('owner'), ('admin'), ('admin2'), ('member'), ('member2'), ('b_owner'), ('b_admin'), ('b_member'), ('client');
insert into auth.users (id, email, aud, role)
select id, k || '@roles.test.invalid', 'authenticated', 'authenticated' from ids where k <> 'client';
insert into ids select 'ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid;
insert into ids select 'ws_b', (public.hub_bootstrap(pg_temp.id('b_owner'))->'workspace'->>'id')::uuid;
insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws') and name = 'general';
insert into ids select 'b_general', id from public.channels where workspace_id = pg_temp.id('ws_b') and name = 'general';
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('ws'), pg_temp.id('admin'), 'admin'), (pg_temp.id('ws'), pg_temp.id('admin2'), 'admin'),
  (pg_temp.id('ws_b'), pg_temp.id('b_admin'), 'admin'), (pg_temp.id('ws_b'), pg_temp.id('b_member'), 'member');
insert into public.workspace_members (workspace_id, user_id) values
  (pg_temp.id('ws'), pg_temp.id('member')), (pg_temp.id('ws'), pg_temp.id('member2'));
insert into ids (k) values ('private'), ('b_private'), ('ask1'), ('ask2'), ('b_ask');
insert into public.channels (id, workspace_id, name, visibility, created_by) values
  (pg_temp.id('private'), pg_temp.id('ws'), 'private', 'private', pg_temp.id('owner')),
  (pg_temp.id('b_private'), pg_temp.id('ws_b'), 'private', 'private', pg_temp.id('b_owner'));
insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body) values
  (pg_temp.id('ask1'), pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id('owner'), 'one'),
  (pg_temp.id('ask2'), pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id('owner'), 'two'),
  (pg_temp.id('b_ask'), pg_temp.id('ws_b'), pg_temp.id('b_general'), 'human', pg_temp.id('b_owner'), 'b');
insert into public.approvals (workspace_id, channel_id, request_message_id, action_summary) values
  (pg_temp.id('ws'), pg_temp.id('general'), pg_temp.id('ask1'), 'one'),
  (pg_temp.id('ws'), pg_temp.id('general'), pg_temp.id('ask2'), 'two'),
  (pg_temp.id('ws_b'), pg_temp.id('b_general'), pg_temp.id('b_ask'), 'b');

select pg_temp.want('creating a workspace makes the creator owner', pg_temp.role_of('ws', 'owner'), 'owner');
select pg_temp.want('a new member row defaults to member', pg_temp.role_of('ws', 'member'), 'member');

-- ---- the table in the PR: what each role can do ---------------------------
select pg_temp.rls('member cannot change channel settings', 'member', 'update public.channels set hop_limit = 3 where id = {general}', 'ok:0');
select pg_temp.rls('admin changes channel settings', 'admin', 'update public.channels set hop_limit = 3 where id = {general}', 'ok:1');
select pg_temp.rls('owner changes channel settings', 'owner', 'update public.channels set hop_limit = 4 where id = {general}', 'ok:1');
select pg_temp.rls('member cannot approve', 'member', $$update public.approvals set status = 'approved' where request_message_id = {ask1}$$, 'ok:0');
select pg_temp.rls('admin approves', 'admin', $$update public.approvals set status = 'approved' where request_message_id = {ask1}$$, 'ok:1');
select pg_temp.rls('owner approves', 'owner', $$update public.approvals set status = 'approved' where request_message_id = {ask2}$$, 'ok:1');
select pg_temp.rls('member sees no audit log', 'member', 'select 1 from public.audit_log', 'ok:0');
select pg_temp.rls('admin sees the audit log', 'admin', $$select 1 from public.audit_log where action = 'workspace.bootstrapped'$$, 'ok:1');
select pg_temp.rls('owner sees the audit log', 'owner', $$select 1 from public.audit_log where action = 'workspace.bootstrapped'$$, 'ok:1');
select pg_temp.rls('member does not see a private channel', 'member', 'select 1 from public.channels where id = {private}', 'ok:0');
select pg_temp.rls('admin sees a private channel', 'admin', 'select 1 from public.channels where id = {private}', 'ok:1');
select pg_temp.rls('member posts in a public channel', 'member', $$insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ({ws}, {general}, 'human', {member}, 'hi')$$, 'ok:1');
select pg_temp.rls('member cannot rename the workspace', 'member', $$update public.workspaces set name = 'x' where id = {ws}$$, 'ok:0');
select pg_temp.rls('admin renames the workspace', 'admin', $$update public.workspaces set name = 'x' where id = {ws}$$, 'ok:1');
select pg_temp.rls('admin cannot delete the workspace', 'admin', 'delete from public.workspaces where id = {ws}', 'ok:0');
select pg_temp.hub('member cannot connect a bot', $$select public.hub_connect_create({member}, {ws}, 'm-bot', null, '{}', '[]')$$, '42501');
select pg_temp.hub('admin connects a bot', $$select public.hub_connect_create({admin}, {ws}, 'a-bot', null, '{}', '[]')$$, 'ok:1');

insert into ids select 'a_bot', id from public.agents where workspace_id = pg_temp.id('ws') and handle = 'a-bot';
select pg_temp.hub('member cannot change human-only', 'select public.hub_set_human_only({member}, {a_bot}, true)', '42501');
select pg_temp.hub('admin cannot change human-only', 'select public.hub_set_human_only({admin}, {a_bot}, true)', '42501');
select pg_temp.hub('the owner of another workspace cannot change human-only', 'select public.hub_set_human_only({b_owner}, {a_bot}, true)', '42501');
select pg_temp.hub('owner changes human-only', 'select public.hub_set_human_only({owner}, {a_bot}, true)', 'ok:1');
select pg_temp.rls('member cannot add a member', 'member', 'insert into public.workspace_members (workspace_id, user_id) values ({ws}, {b_member})', '42501');
select pg_temp.rls('admin adds a member', 'admin', 'insert into public.workspace_members (workspace_id, user_id) values ({ws}, {b_owner})', 'ok:1');

-- ---- changing roles --------------------------------------------------------
select pg_temp.hub('member cannot promote himself', $$select public.hub_set_member_role({member}, {ws}, {member}, 'admin')$$, '42501');
select pg_temp.hub('member cannot change another member', $$select public.hub_set_member_role({member}, {ws}, {member2}, 'admin')$$, '42501');
select pg_temp.hub('member cannot demote an admin', $$select public.hub_set_member_role({member}, {ws}, {admin}, 'member')$$, '42501');
select pg_temp.hub('admin cannot demote the owner', $$select public.hub_set_member_role({admin}, {ws}, {owner}, 'member')$$, '42501');
select pg_temp.hub('admin cannot make an owner', $$select public.hub_set_member_role({admin}, {ws}, {member}, 'owner')$$, '22023');
select pg_temp.hub('owner cannot make a second owner', $$select public.hub_set_member_role({owner}, {ws}, {member}, 'owner')$$, '22023');
select pg_temp.hub('unknown role is refused', $$select public.hub_set_member_role({owner}, {ws}, {member}, 'boss')$$, '22023');
select pg_temp.hub('no role is refused', $$select public.hub_set_member_role({owner}, {ws}, {member}, null)$$, '22023');
select pg_temp.hub('someone who is not a member is not found', $$select public.hub_set_member_role({owner}, {ws}, {b_member}, 'admin')$$, 'P0002');
select pg_temp.hub('no caller is refused', $$select public.hub_set_member_role(null, {ws}, {member}, 'admin')$$, '42501');
select pg_temp.hub('admin promotes a member', $$select public.hub_set_member_role({admin}, {ws}, {member2}, 'admin')$$, 'ok:1');
select pg_temp.want('the promoted member is admin', pg_temp.role_of('ws', 'member2'), 'admin');
select pg_temp.hub('admin demotes an admin', $$select public.hub_set_member_role({admin}, {ws}, {member2}, 'member')$$, 'ok:1');
select pg_temp.want('the demoted admin is member', pg_temp.role_of('ws', 'member2'), 'member');
select pg_temp.hub('owner promotes a member', $$select public.hub_set_member_role({owner}, {ws}, {member2}, 'admin')$$, 'ok:1');
select pg_temp.hub('owner demotes an admin', $$select public.hub_set_member_role({owner}, {ws}, {member2}, 'member')$$, 'ok:1');
select pg_temp.hub('setting the same role again is fine', $$select public.hub_set_member_role({owner}, {ws}, {member2}, 'member')$$, 'ok:1');
select pg_temp.want('each real change is in the audit log, once', count(*)::text, '4') from public.audit_log
  where workspace_id = pg_temp.id('ws') and action = 'member.role_changed' and target_id = pg_temp.id('member2')::text;

-- ---- the last owner --------------------------------------------------------
select pg_temp.hub('the last owner cannot step down', $$select public.hub_set_member_role({owner}, {ws}, {owner}, 'member')$$, '55000');
select pg_temp.hub('the last owner cannot leave', $$select public.hub_remove_member({owner}, {ws}, {owner})$$, '55000');
select pg_temp.hub('server code cannot demote the last owner either', $$update public.workspace_members set role = 'admin' where workspace_id = {ws} and user_id = {owner}$$, '55000');
select pg_temp.hub('server code cannot delete the last owner either', $$delete from public.workspace_members where workspace_id = {ws} and user_id = {owner}$$, '55000');
select pg_temp.want('the owner is still owner', pg_temp.role_of('ws', 'owner'), 'owner');

-- ---- another workspace -----------------------------------------------------
select pg_temp.hub('A admin cannot promote a B member', $$select public.hub_set_member_role({admin}, {ws_b}, {b_member}, 'admin')$$, '42501');
select pg_temp.hub('A owner cannot demote a B admin', $$select public.hub_set_member_role({owner}, {ws_b}, {b_admin}, 'member')$$, '42501');
select pg_temp.hub('A admin cannot remove a B member', $$select public.hub_remove_member({admin}, {ws_b}, {b_member})$$, '42501');
select pg_temp.hub('A admin cannot reach a B member through A', $$select public.hub_remove_member({admin}, {ws}, {b_member})$$, 'P0002');
select pg_temp.hub('A admin cannot connect a bot in B', $$select public.hub_connect_create({admin}, {ws_b}, 'x-bot', null, '{}', '[]')$$, '42501');
select pg_temp.rls('A admin sees no B rows', 'admin', 'select 1 from public.workspace_members where workspace_id = {ws_b} union all select 1 from public.channels where workspace_id = {ws_b} union all select 1 from public.messages where workspace_id = {ws_b} union all select 1 from public.audit_log where workspace_id = {ws_b} union all select 1 from public.approvals where workspace_id = {ws_b}', 'ok:0');
select pg_temp.rls('A admin cannot change B channel settings', 'admin', 'update public.channels set hop_limit = 1 where id = {b_general}', 'ok:0');
select pg_temp.rls('A admin cannot approve in B', 'admin', $$update public.approvals set status = 'approved' where request_message_id = {b_ask}$$, 'ok:0');
select pg_temp.rls('A admin cannot join B', 'admin', $$insert into public.workspace_members (workspace_id, user_id, role) values ({ws_b}, {admin}, 'member')$$, '42501');
select pg_temp.want('B roles are untouched', pg_temp.role_of('ws_b', 'b_owner') || pg_temp.role_of('ws_b', 'b_admin') || pg_temp.role_of('ws_b', 'b_member'), 'owneradminmember');

-- ---- only through the hub --------------------------------------------------
select pg_temp.rls('admin cannot update member rows directly', 'admin', $$update public.workspace_members set role = 'admin' where user_id = {member}$$, '42501');
select pg_temp.rls('admin cannot delete member rows directly', 'admin', 'delete from public.workspace_members where user_id = {member}', '42501');
select pg_temp.rls('admin cannot insert an owner', 'admin', $$insert into public.workspace_members (workspace_id, user_id, role) values ({ws}, {b_member}, 'owner')$$, '42501');
select pg_temp.rls('signed-in people cannot call hub_set_member_role', 'owner', $$select public.hub_set_member_role({owner}, {ws}, {member}, 'admin')$$, '42501');
select pg_temp.rls('signed-in people cannot call hub_remove_member', 'owner', $$select public.hub_remove_member({owner}, {ws}, {member})$$, '42501');
select pg_temp.rls('signed-in people cannot ask for another person''s role', 'owner', $$select private.has_workspace_role({b_owner}, {ws_b}, 'owner')$$, '42501');

-- ---- removing members ------------------------------------------------------
-- member2 was admin for a while: a private channel, a team bot, an unused
-- connect code and a bot signed in with OAuth.
update public.workspace_members set role = 'admin' where workspace_id = pg_temp.id('ws') and user_id = pg_temp.id('member2');
insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
values (pg_temp.id('ws'), pg_temp.id('private'), 'human', pg_temp.id('member2'), 'admin');
select public.hub_pair_token(public.hub_connect_create(pg_temp.id('member2'), pg_temp.id('ws'), 'team-bot', null, '{}', '[]')->>'connect_code') is null as x \gset
select public.hub_connect_create(pg_temp.id('member2'), pg_temp.id('ws'), 'unused', null, '{}', '[]')->>'connect_code' as unused \gset
select public.hub_pair_token(public.hub_connect_create(pg_temp.id('member2'), pg_temp.id('ws'), 'own-mcp', null, '{}', '[]')->>'connect_code')->>'token' as mcp_token \gset
insert into private.mcp_connectors (user_id, client_id, connector_id, secret_id)
select pg_temp.id('member2'), pg_temp.id('client'), c.id, vault.create_secret(:'mcp_token')
from public.connectors c join public.agents a on a.id = c.agent_id
where a.handle = 'own-mcp' and a.workspace_id = pg_temp.id('ws');
update public.workspace_members set role = 'member' where workspace_id = pg_temp.id('ws') and user_id = pg_temp.id('member2');

select pg_temp.hub('member cannot remove another member', $$select public.hub_remove_member({member}, {ws}, {member2})$$, '42501');
select pg_temp.hub('member cannot remove an admin', $$select public.hub_remove_member({member}, {ws}, {admin})$$, '42501');
select pg_temp.hub('admin cannot remove the owner', $$select public.hub_remove_member({admin}, {ws}, {owner})$$, '42501');
select pg_temp.hub('admin removes a member', $$select public.hub_remove_member({admin}, {ws}, {member2})$$, 'ok:1');
select pg_temp.want('the member is gone', coalesce(pg_temp.role_of('ws', 'member2'), 'none'), 'none');
select pg_temp.rls('a removed member sees nothing', 'member2', 'select 1 from public.workspaces union all select 1 from public.channels union all select 1 from public.messages', 'ok:0');
select pg_temp.want('their channel memberships are gone', count(*)::text, '0') from public.channel_members where user_id = pg_temp.id('member2');
select pg_temp.hub('their OAuth bot is cut off', format('select public.hub_heartbeat(%L, ''idle'', null)', :'mcp_token'), '28000');
select pg_temp.hub('their OAuth sign-in cannot bring the bot back', 'select public.hub_mcp_token_for({member2}, {client}, gen_random_uuid())', '28000');
select pg_temp.hub('their unused connect code is dead', format('select public.hub_pair_token(%L)->''token''', :'unused'), 'ok:1');
select pg_temp.want('... and gave no connector', count(*)::text, '0') from public.connectors c join public.agents a on a.id = c.agent_id
  where a.workspace_id = pg_temp.id('ws') and a.handle = 'unused';
select pg_temp.want('the team bot they paired keeps running', count(*)::text, '1') from public.connectors c join public.agents a on a.id = c.agent_id
  where a.workspace_id = pg_temp.id('ws') and a.handle = 'team-bot' and c.status <> 'revoked';
select pg_temp.want('the audit log says who removed whom, and what is left',
  (select format('%s %s', actor_user_id = pg_temp.id('admin'), detail) from public.audit_log
    where workspace_id = pg_temp.id('ws') and action = 'member.removed' and target_id = pg_temp.id('member2')::text),
  't {"left": false, "role": "member", "cancelled_codes": 1, "kept_connectors": 1, "revoked_connectors": 1}');
select pg_temp.hub('admin removes an admin', $$select public.hub_remove_member({admin}, {ws}, {admin2})$$, 'ok:1');
select pg_temp.hub('a member can leave', $$select public.hub_remove_member({member}, {ws}, {member})$$, 'ok:1');
select pg_temp.hub('someone outside cannot "leave"', $$select public.hub_remove_member({b_member}, {ws}, {b_member})$$, '42501');
select pg_temp.hub('owner removes an admin', $$select public.hub_remove_member({owner}, {ws}, {admin})$$, 'ok:1');
select pg_temp.rls('owner deletes the workspace, last owner included', 'owner', 'delete from public.workspaces where id = {ws}', 'ok:1');
select pg_temp.want('no member rows are left', count(*)::text, '0') from public.workspace_members where workspace_id = pg_temp.id('ws');

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'WORKSPACE ROLES FAILED: % of % checks', bad, total; end if;
end $$;
select 'WORKSPACE ROLES PASSED: ' || count(*) || ' checks' from results;
rollback;
