-- Checks for 20261226010000_account_deletion.sql, the database's part. Run as the database
-- owner on a scratch database with every migration applied; everything is rolled back.
-- scripts/delete-account.py with Auth and Storage: http_account_deletion.py.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.person(p_name text) returns uuid language sql as $$
  insert into auth.users (id, email, email_confirmed_at, aud, role)
  values (gen_random_uuid(), p_name || '@deletion.example.test', now(), 'authenticated', 'authenticated') returning id;
$$;
create function pg_temp.ws(p_user uuid) returns uuid language sql as $$
  select (public.hub_bootstrap(p_user)->'workspace'->>'id')::uuid;
$$;
create function pg_temp.general(p_ws uuid) returns uuid language sql as $$
  select id from public.channels where workspace_id = p_ws and name = 'general';
$$;
create function pg_temp.joins(p_ws uuid, p_user uuid, p_role text) returns void language sql as $$
  insert into public.workspace_members (workspace_id, user_id, role) values (p_ws, p_user, p_role::public.workspace_role);
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (p_ws, pg_temp.general(p_ws), 'human', p_user);
$$;

do $test$
declare
  checks integer := 0;
  o uuid := pg_temp.person('owner');    -- stays
  a uuid := pg_temp.person('ann');      -- goes
  b uuid := pg_temp.person('ben');      -- stays; also changed their name
  c uuid := pg_temp.person('cat');      -- owns a workspace with other people in it
  e uuid := pg_temp.person('eve');      -- has 🔒 keys
  ws uuid := pg_temp.ws(o); wa uuid := pg_temp.ws(a); wc uuid := pg_temp.ws(c);
  gen uuid := pg_temp.general(ws);
  code jsonb; tok text; msg uuid; r jsonb; x text; n bigint;
  client uuid := gen_random_uuid(); code_id uuid;
  tbl record;
begin
  perform pg_temp.joins(ws, a, 'admin');
  perform pg_temp.joins(ws, b, 'member');
  perform pg_temp.joins(wc, b, 'member');
  perform public.hub_set_member_name(a, ws, 'Ann Oldname');
  perform public.hub_set_member_name(a, ws, 'Ann Newname');
  perform public.hub_set_member_name(b, ws, 'Ben Oldname');
  perform public.hub_set_member_name(b, ws, 'Ben Newname');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, gen, 'human', a, 'said') returning id into msg;
  insert into public.message_reactions (workspace_id, channel_id, message_id, user_id, emoji)
    select ws, gen, msg, a, emoji from (values ('👍')) v (emoji);
  code := public.hub_connect_create(a, ws, 'anns-bot', 'Bot', array[gen], '[]'::jsonb);
  tok := public.hub_pair_token(code->>'connect_code')->>'token';
  assert pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', tok)) = 'ok', 'the bot works before';
  insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (client, 'dynamic', 'http://localhost/cb', 'authorization_code', 'Agent', 'none');
  perform private.mcp_token_for(a, client);
  insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at) values ('test-deletion', 'T', 'trial', 9, now() + interval '1 day') returning id into code_id;
  insert into private.invite_redemptions (code_id, user_id, kind, email, email_normalized) values (code_id, a, 'trial', 'ann@deletion.example.test', 'ann@deletion.example.test');

  insert into auth.audit_log_entries (id, payload, created_at)
    select gen_random_uuid(), p::json, now() from (values
      (jsonb_build_object('action', 'login', 'actor_id', a, 'actor_username', 'ann@deletion.example.test')),
      (jsonb_build_object('action', 'user_deleted', 'actor_id', gen_random_uuid(), 'traits', jsonb_build_object('user_id', a, 'user_email', 'ann@deletion.example.test'))),
      (jsonb_build_object('action', 'login', 'actor_id', b, 'actor_username', 'ben@deletion.example.test'))) v (p);

  -- The log is as closed as before.
  x := pg_temp.outcome(format('delete from auth.users where id = %L', b));
  assert x like '42501 audit_log is append-only%', 'an account not being deleted stays: ' || x; checks := checks + 1;

  -- What has to be named.
  x := pg_temp.outcome(format('select public.hub_delete_account(%L)', a));
  assert x like '55000 workspace_owned%', 'an owned workspace is not deleted unasked: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account(%L, array[%L, %L]::uuid[])', a, wa, ws));
  assert x like '22023 not_theirs%', 'nor someone else''s: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account(%L, array[%L]::uuid[])', c, wc));
  assert x like '55000 workspace_shared%', 'other people in it: has to be said: ' || x; checks := checks + 1;
  assert exists (select 1 from public.workspaces where id = wc) and not exists (select 1 from private.account_deletions where user_id in (a, c)), 'and nothing happened'; checks := checks + 1;
  insert into public.e2e_identities (user_id, enc, sig) values (e, 'BA' || repeat('A', 85), 'BA' || repeat('B', 85));
  x := pg_temp.outcome(format('select public.hub_delete_account(%L)', e));
  assert x like '55000 e2e_account%', 'an account with 🔒 keys waits for a person: ' || x; checks := checks + 1;

  -- Looking.
  r := public.hub_delete_account_look('ANN@deletion.example.test');
  assert (r->>'user_id')::uuid = a and r->'owns'->0->>'id' = wa::text and r->'member_of'->0->>'bots' = '1' and r->>'messages_kept' = '1', 'the look: ' || r; checks := checks + 1;
  assert pg_temp.outcome($q$select public.hub_delete_account_look('nobody@deletion.example.test')$q$) like 'P0002%', 'an unknown address'; checks := checks + 1;

  -- The database's part, twice.
  select count(*) into n from vault.secrets where name like 'botdle_mcp_%';
  r := public.hub_delete_account(a, array[wa]);
  assert r->'deleted_workspaces' = to_jsonb(array[wa]) and r->>'left_workspaces' = '1', 'the result: ' || r; checks := checks + 1;
  assert (select count(*) from vault.secrets where name like 'botdle_mcp_%') = n - 1, 'its OAuth agent''s token leaves Vault'; checks := checks + 1;
  r := public.hub_delete_account(a);
  assert r->>'left_workspaces' = '0', 'again: nothing left to do'; checks := checks + 1;
  assert pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', tok)) like '28000%', 'the bot is refused'; checks := checks + 1;

  -- Meanwhile the log lets go of nothing else.
  x := pg_temp.outcome(format('update public.audit_log set actor_user_id = null where actor_user_id = %L', a));
  assert x like '42501%', 'by hand: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('update public.audit_log set action = ''x.y'' where actor_user_id = %L', a));
  assert x like '42501%', 'another column: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format($q$update public.audit_log set detail = '{"from": "x"}' where action = 'member.renamed' and target_id = %L$q$, a));
  assert x like '42501%', 'other names: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format($q$update public.audit_log set detail = '{"erased": true}' where action = 'member.renamed' and target_id = %L$q$, b));
  assert x like '42501%', 'someone else''s names: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('delete from auth.users where id = %L', b));
  assert x like '42501 audit_log is append-only%', 'someone else''s account: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('delete from public.audit_log where actor_user_id = %L', a));
  assert x like '42501%', 'a delete: ' || x; checks := checks + 1;
  x := pg_temp.outcome('update public.message_state_log set detail = ''{}''');
  assert x = 'ok' and not exists (select 1 from public.message_state_log) or x like '42501%', 'the other log: ' || x; checks := checks + 1;
  assert pg_temp.outcome(format('select public.hub_delete_account_done(%L)', a)) like '55000 account_left%', 'not done yet'; checks := checks + 1;

  -- The account. Auth does this with a role of its own: http_account_deletion.py.
  delete from auth.users where id = a;
  assert not exists (select 1 from auth.users where id = a), 'the account is gone'; checks := checks + 1;
  x := pg_temp.outcome(format('insert into storage.objects (bucket_id, name) values (''attachments'', %L); select public.hub_delete_account_done(%L)', wa || '/x/left.png', a));
  assert x like '55000 files_left%', 'not done while a file is left: ' || x; checks := checks + 1;
  assert public.hub_delete_account_done(a)->>'state' = 'done', 'done'; checks := checks + 1;
  assert (select count(*) from auth.audit_log_entries where payload::text like '%ben@deletion%') = 1, 'Ben''s line in Auth''s log stays'; checks := checks + 1;
  -- Done: the log is closed for this person too, also when a backup brings the account back.
  x := pg_temp.outcome(format($q$update public.audit_log set detail = '{"erased": true}' where action = 'member.renamed' and target_id = %L$q$, a));
  assert x like '42501%', 'the names, after it is done: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format($q$insert into auth.users (id, email, aud, role) values (%1$L, 'back@deletion.example.test', 'authenticated', 'authenticated');
    select private.hub_audit(%2$L, 'human', %1$L, null, null, 'member.left', 'user', %1$L, '{}'::jsonb);
    delete from auth.users where id = %1$L$q$, a, ws));
  assert x like '42501 audit_log is append-only%', 'who did it, after it is done: ' || x; checks := checks + 1;
  assert (select sender_user_id is null and body = 'said' from public.messages where id = msg), 'the message stays, without a name'; checks := checks + 1;
  assert not exists (select 1 from public.message_reactions where message_id = msg), 'the reaction goes'; checks := checks + 1;
  assert exists (select 1 from public.audit_log where workspace_id = ws and action = 'member.removed' and target_id = a::text and actor_user_id is null), 'the log stays, without who'; checks := checks + 1;
  assert (select bool_and(detail = '{"erased": true}') from public.audit_log where action = 'member.renamed' and target_id = a::text), 'without the names'; checks := checks + 1;
  assert (select count(*) from public.audit_log where action = 'member.renamed' and target_id = b::text and detail::text like '%Ben%') = 2, 'and Ben''s are there'; checks := checks + 1;

  -- No table has the address or the name any more.
  for tbl in select n.nspname, k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace
              where n.nspname in ('public', 'private', 'auth') and k.relkind = 'r' loop
    execute format('select count(*) from %I.%I t where t::text ~* ''ann@deletion|Ann (Old|New)name''', tbl.nspname, tbl.relname) into n;
    assert n = 0, format('%s.%s still has it', tbl.nspname, tbl.relname);
  end loop;
  checks := checks + 1;

  -- One trial per address, also now; another address has its own.
  a := pg_temp.person('ann');
  x := pg_temp.outcome(format('insert into private.invite_redemptions (code_id, user_id, kind, email_normalized) values (%L, %L, ''trial'', ''ann@deletion.example.test'')', code_id, a));
  assert x like '23505%', 'no second trial: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('insert into private.invite_redemptions (code_id, user_id, kind, email_normalized) values (%L, %L, ''trial'', ''ben@deletion.example.test'')', code_id, b));
  assert x = 'ok', 'a first one: ' || x; checks := checks + 1;

  -- A workspace with other people, named as such.
  r := public.hub_delete_account(c, '{}', array[wc]);
  assert not exists (select 1 from public.workspaces where id = wc) and exists (select 1 from auth.users where id = b), 'their workspace goes, the others stay'; checks := checks + 1;

  -- Only the service role.
  assert not exists (select 1 from pg_proc p where p.proname like 'hub_delete_account%'
                      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 'closed to pages'; checks := checks + 1;
  assert not has_table_privilege('service_role', 'private.account_deletions', 'insert, update'), 'nobody marks an account but the function'; checks := checks + 1;

  raise notice 'account_deletion: % checks passed', checks;
end;
$test$;
rollback;
