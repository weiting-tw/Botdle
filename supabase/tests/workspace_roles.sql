-- Checks for 20261224003130_workspace_roles.sql: what owner, admin, member and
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
-- A member sees and posts in a channel only when in it, public ones too.
select pg_temp.rls('member does not see a public channel they are not in', 'member', 'select 1 from public.channels where id = {general}', 'ok:0');
select pg_temp.rls('... nor post there', 'member', $$insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ({ws}, {general}, 'human', {member}, 'hi')$$, '42501');
insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
values (pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id('member'), 'post');
select pg_temp.rls('member sees the public channel they are in', 'member', 'select 1 from public.channels where id = {general}', 'ok:1');
select pg_temp.rls('member cannot change channel settings', 'member', 'update public.channels set hop_limit = 3 where id = {general}', 'ok:0');
select pg_temp.rls('admin changes channel settings', 'admin', 'update public.channels set hop_limit = 3 where id = {general}', 'ok:1');
select pg_temp.rls('owner changes channel settings', 'owner', 'update public.channels set hop_limit = 4 where id = {general}', 'ok:1');
-- Deciding goes through the hub, for everyone.
select pg_temp.rls('nobody approves in the table: ' || who, who, $$update public.approvals set status = 'approved' where request_message_id = {ask1}$$, '42501')
from unnest(array['member', 'admin', 'owner']) who;
select pg_temp.hub('member cannot approve', $$select public.hub_decide_approval({member}, (select id from public.approvals where request_message_id = {ask1}), 'approved', null)$$, '42501');
select pg_temp.hub('admin approves', $$select public.hub_decide_approval({admin}, (select id from public.approvals where request_message_id = {ask1}), 'approved', null)$$, 'ok:1');
select pg_temp.hub('owner approves', $$select public.hub_decide_approval({owner}, (select id from public.approvals where request_message_id = {ask2}), 'approved', null)$$, 'ok:1');
select pg_temp.rls('member sees no audit log', 'member', 'select 1 from public.audit_log', 'ok:0');
select pg_temp.rls('admin sees the audit log', 'admin', $$select 1 from public.audit_log where action = 'workspace.bootstrapped'$$, 'ok:1');
select pg_temp.rls('owner sees the audit log', 'owner', $$select 1 from public.audit_log where action = 'workspace.bootstrapped'$$, 'ok:1');
select pg_temp.rls('member does not see a private channel', 'member', 'select 1 from public.channels where id = {private}', 'ok:0');
select pg_temp.rls('admin sees a private channel', 'admin', 'select 1 from public.channels where id = {private}', 'ok:1');
select pg_temp.rls('member posts in a public channel', 'member', $$insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ({ws}, {general}, 'human', {member}, 'hi')$$, 'ok:1');
-- Renaming goes through the hub, for the owner only: workspace_rename.sql.
select pg_temp.rls('member cannot rename the workspace', 'member', $$update public.workspaces set name = 'x' where id = {ws}$$, '42501');
select pg_temp.rls('admin cannot rename the workspace', 'admin', $$update public.workspaces set name = 'x' where id = {ws}$$, '42501');
select pg_temp.rls('admin cannot delete the workspace', 'admin', 'delete from public.workspaces where id = {ws}', 'ok:0');
select pg_temp.hub('member cannot connect a bot', $$select public.hub_connect_create({member}, {ws}, 'm-bot', null, '{}', '[]')$$, '42501');
select pg_temp.hub('admin connects a bot', $$select public.hub_connect_create({admin}, {ws}, 'a-bot', null, '{}', '[]')$$, 'ok:1');

insert into ids select 'a_bot', id from public.agents where workspace_id = pg_temp.id('ws') and handle = 'a-bot';
select pg_temp.hub('member cannot change human-only', 'select public.hub_set_human_only({member}, {a_bot}, true)', '42501');
select pg_temp.hub('admin cannot change human-only', 'select public.hub_set_human_only({admin}, {a_bot}, true)', '42501');
select pg_temp.hub('the owner of another workspace cannot change human-only', 'select public.hub_set_human_only({b_owner}, {a_bot}, true)', '42501');
select pg_temp.hub('owner changes human-only', 'select public.hub_set_human_only({owner}, {a_bot}, true)', 'ok:1');
select pg_temp.rls('member cannot add a member', 'member', 'insert into public.workspace_members (workspace_id, user_id) values ({ws}, {b_member})', '42501');
select pg_temp.rls('admin cannot add a member either: people join by invite', 'admin', 'insert into public.workspace_members (workspace_id, user_id) values ({ws}, {b_owner})', '42501');
insert into public.workspace_members (workspace_id, user_id) values (pg_temp.id('ws'), pg_temp.id('b_owner'));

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
select pg_temp.hub('admin cannot make a member an admin', $$select public.hub_set_member_role({admin}, {ws}, {member2}, 'admin')$$, '42501');
select pg_temp.hub('owner makes a member an admin', $$select public.hub_set_member_role({owner}, {ws}, {member2}, 'admin')$$, 'ok:1');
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
select pg_temp.hub('A admin cannot approve in B', $$select public.hub_decide_approval({admin}, (select id from public.approvals where request_message_id = {b_ask}), 'approved', null)$$, 'P0002');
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
-- member2 was admin for a while and paired bots; so did others.
create temp table bots (k text primary key, token text);
create function pg_temp.code(p_ws text, p_who text, p_handle text) returns text language sql as $$
  select public.hub_connect_create(pg_temp.id(p_who), pg_temp.id(p_ws), p_handle, null, '{}', '[]')->>'connect_code' $$;
create function pg_temp.pair(p_k text, p_ws text, p_who text, p_handle text) returns void language sql as $$
  insert into bots select p_k, public.hub_pair_token(pg_temp.code(p_ws, p_who, p_handle))->>'token' $$;
create function pg_temp.bot(p_name text, p_k text, p_want text) returns void language sql as $$
  select pg_temp.hub(p_name, format('select public.hub_heartbeat(%L, ''idle'', null)', (select token from bots where k = p_k)), p_want) $$;
-- Only a bot's owner may connect it now. A bot that several people are connected
-- to comes from before: make p_who its creator for the call, then switch back.
create function pg_temp.code_of_other(p_ws text, p_who text, p_handle text) returns text language plpgsql as $$
declare was uuid; got text;
begin
  select created_by into was from public.agents where workspace_id = pg_temp.id(p_ws) and handle = p_handle;
  update public.agents set created_by = pg_temp.id(p_who) where workspace_id = pg_temp.id(p_ws) and handle = p_handle;
  got := pg_temp.code(p_ws, p_who, p_handle);
  update public.agents set created_by = was where workspace_id = pg_temp.id(p_ws) and handle = p_handle;
  return got;
end $$;

update public.workspace_members set role = 'admin' where user_id in (pg_temp.id('member'), pg_temp.id('member2'));
insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws_b'), pg_temp.id('member2'), 'admin');
insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
values (pg_temp.id('ws'), pg_temp.id('private'), 'human', pg_temp.id('member2'), 'admin');
do $$ begin
  perform pg_temp.pair('connector', 'ws', 'member2', 'team-bot');
  perform pg_temp.pair('mcp', 'ws', 'member2', 'own-mcp');
  perform pg_temp.pair('elsewhere', 'ws_b', 'member2', 'b-bot');
  perform pg_temp.pair('leaver', 'ws', 'member', 'leaver-bot');
  perform pg_temp.pair('admin', 'ws', 'admin', 'admin-bot');
  perform pg_temp.pair('owner', 'ws', 'owner', 'owner-bot');
  -- One bot, two people: the second code joins the connector of the first.
  perform pg_temp.pair('shared1 admin', 'ws', 'admin', 'shared1');
  insert into bots select 'shared1 member2', public.hub_pair_token(pg_temp.code_of_other('ws', 'member2', 'shared1'))->>'token';
  perform pg_temp.pair('shared2 member2', 'ws', 'member2', 'shared2');
  insert into bots select 'shared2 admin', public.hub_pair_token(pg_temp.code_of_other('ws', 'admin', 'shared2'))->>'token';
end $$;
select pg_temp.code('ws', 'member2', 'unused') as unused \gset
select pg_temp.code_of_other('ws', 'admin', 'team-bot') as admin_code \gset
insert into private.mcp_connectors (user_id, client_id, connector_id, secret_id)
select pg_temp.id('member2'), pg_temp.id('client'), c.id, vault.create_secret((select token from bots where k = 'mcp'))
from public.connectors c join public.agents a on a.id = c.agent_id
where a.handle = 'own-mcp' and a.workspace_id = pg_temp.id('ws');
update public.workspace_members set role = 'member'
 where workspace_id = pg_temp.id('ws') and user_id in (pg_temp.id('member'), pg_temp.id('member2'));
-- Webhooks on the shared bots, and on one of their own bots elsewhere.
select public.hub_mcp_subscribe(token, 'mention.created', '{}', 'https://hook.test.invalid/' || replace(k, ' ', '-'), 'whsec_x', 3600, true)
from bots where k in ('shared1 member2', 'shared2 member2', 'elsewhere', 'admin') \g /dev/null
create function pg_temp.hooks(p_ws text) returns text language sql as $$
  select coalesce(string_agg(s.url, ' ' order by s.url), 'none') from private.mcp_subscriptions s
  join public.connectors c on c.id = s.connector_id where c.workspace_id = pg_temp.id(p_ws) $$;
select pg_temp.bot('before: ' || k || ' works', k, 'ok:1') from (select k from bots order by k) b;

select pg_temp.hub('member cannot remove another member', $$select public.hub_remove_member({member}, {ws}, {member2})$$, '42501');
select pg_temp.hub('member cannot remove an admin', $$select public.hub_remove_member({member}, {ws}, {admin})$$, '42501');
select pg_temp.hub('admin cannot remove the owner', $$select public.hub_remove_member({admin}, {ws}, {owner})$$, '42501');
select pg_temp.hub('the last owner still cannot be removed', $$select public.hub_remove_member({owner}, {ws}, {owner})$$, '55000');
select pg_temp.bot('... and their bot was not touched', 'owner', 'ok:1');
select pg_temp.hub('admin removes a member', $$select public.hub_remove_member({admin}, {ws}, {member2})$$, 'ok:1');
select pg_temp.want('the member is gone', coalesce(pg_temp.role_of('ws', 'member2'), 'none'), 'none');
select pg_temp.rls('a removed member sees nothing of the workspace', 'member2', 'select 1 from public.workspaces where id = {ws} union all select 1 from public.channels where workspace_id = {ws} union all select 1 from public.messages where workspace_id = {ws}', 'ok:0');
select pg_temp.want('their channel memberships are gone', count(*)::text, '0') from public.channel_members where user_id = pg_temp.id('member2') and workspace_id = pg_temp.id('ws');
select pg_temp.bot('their connector bot is cut off', 'connector', '28000');
select pg_temp.bot('their OAuth bot is cut off', 'mcp', '28000');
select pg_temp.want('both show as revoked', count(*)::text, '2') from public.connectors c join public.agents a on a.id = c.agent_id
  where a.workspace_id = pg_temp.id('ws') and a.handle in ('team-bot', 'own-mcp') and c.status = 'revoked';
select pg_temp.hub('their OAuth sign-in cannot bring the bot back', 'select public.hub_mcp_token_for({member2}, {client}, gen_random_uuid())', '28000');
select pg_temp.hub('their unused connect code is answered', format('select public.hub_pair_token(%L)', :'unused'), 'ok:1');
select pg_temp.want('... and gave no connector', count(*)::text, '0') from public.connectors c join public.agents a on a.id = c.agent_id
  where a.workspace_id = pg_temp.id('ws') and a.handle = 'unused';
select pg_temp.bot('their credential on a bot of someone else is cut off', 'shared1 member2', '28000');
select pg_temp.bot('... and that bot keeps running', 'shared1 admin', 'ok:1');
select pg_temp.bot('their credential on a bot someone else joined is cut off', 'shared2 member2', '28000');
select pg_temp.bot('... and the other person stays connected', 'shared2 admin', 'ok:1');
select pg_temp.want('webhooks of the bots they shared are gone, others stay', pg_temp.hooks('ws'), 'https://hook.test.invalid/admin');
select pg_temp.want('... also in the other workspace', pg_temp.hooks('ws_b'), 'https://hook.test.invalid/elsewhere');
select pg_temp.bot('the bot of an admin keeps running', 'admin', 'ok:1');
select pg_temp.bot('the bot of the owner keeps running', 'owner', 'ok:1');
select pg_temp.bot('the bot of another member keeps running', 'leaver', 'ok:1');
select pg_temp.bot('their bot in another workspace keeps running', 'elsewhere', 'ok:1');
select pg_temp.want('a code someone else approved for the same bot still works',
  public.hub_pair_token(:'admin_code')->>'status', 'ok');
select pg_temp.want('the audit log says who removed whom, and what went with them',
  (select format('%s %s', actor_user_id = pg_temp.id('admin'), detail) from public.audit_log
    where workspace_id = pg_temp.id('ws') and action = 'member.removed' and target_id = pg_temp.id('member2')::text),
  't {"left": false, "role": "member", "cancelled_codes": 1, "revoked_connectors": 2, "revoked_credentials": 2}');
select pg_temp.hub('admin removes an admin', $$select public.hub_remove_member({admin}, {ws}, {admin2})$$, 'ok:1');
select pg_temp.hub('a member can leave', $$select public.hub_remove_member({member}, {ws}, {member})$$, 'ok:1');
select pg_temp.bot('... and their bot goes with them', 'leaver', '28000');
select pg_temp.hub('someone outside cannot "leave"', $$select public.hub_remove_member({b_member}, {ws}, {b_member})$$, '42501');
select pg_temp.hub('owner removes an admin', $$select public.hub_remove_member({owner}, {ws}, {admin})$$, 'ok:1');
select pg_temp.bot('... and a shared bot nobody else is on goes too', 'shared2 admin', '28000');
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
