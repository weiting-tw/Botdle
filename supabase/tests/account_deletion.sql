-- Checks for 20261226115000_account_deletion.sql, the database's part. Run as the database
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

-- Tries one statement and takes it back: ok, or the refusal with the write it stopped
-- (`42501 account_deleting insert public.workspaces`), so that one trigger can't stand in for another.
create function pg_temp.tries(p_sql text, p_as uuid default null) returns text language plpgsql as $$
declare
  j jsonb; ctx text; res text;
begin
  if p_as is not null then -- as a page does
    perform set_config('request.jwt.claims', json_build_object('sub', p_as, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  if p_sql like 'select %' then execute p_sql into j; else execute p_sql; end if;
  res := case when j ? 'code' or j->>'status' <> 'ok' then 'answered ' || j::text else 'ok' end;
  raise exception 'undo';
exception when others then
  if res is not null then return res; end if;
  get stacked diagnostics ctx = pg_exception_context;
  return sqlstate || ' ' || case when sqlerrm like 'account_deleting:%'
    then 'account_deleting ' || array_to_string(regexp_match(lower(ctx), 'sql statement "\s*(insert|update)(?: into)? ([a-z0-9_.]+)'), ' ')
    else sqlerrm end;
end;
$$;
-- What a person can't do while their account is being deleted. %1$L is the person. The write that is
-- refused: for someone who is in no workspace any more, and for an admin of one. Null: not tried.
create temp table new_things (what text, alone text, admin text, page boolean, sql text) on commit drop;
create function pg_temp.wrong(p_user uuid, p_admin boolean, p_refused boolean) returns text language sql volatile as $$
  select string_agg(what || ': ' || got, '; ') from (
    select t.what, t.want, pg_temp.tries(format(t.sql, p_user), case when t.page then p_user end) as got
      from (select what, page, sql, case when p_admin then admin else alone end as want from new_things) t
     where t.want is not null offset 0) x
   where got is distinct from case when p_refused then '42501 account_deleting ' || want else 'ok' end;
$$;

do $test$
declare
  checks integer := 0;
  o uuid := pg_temp.person('owner');    -- stays
  a uuid := pg_temp.person('ann');      -- goes
  b uuid := pg_temp.person('ben');      -- stays; also changed their name
  c uuid := pg_temp.person('cat');      -- owns a workspace with other people in it
  e uuid := pg_temp.person('eve');      -- has 🔒 keys
  f uuid := pg_temp.person('fay');      -- an admin, marked by hand
  h uuid := pg_temp.person('hugo');     -- has three workspaces
  g uuid[];
  ws uuid := pg_temp.ws(o); wa uuid := pg_temp.ws(a); wc uuid := pg_temp.ws(c);
  gen uuid := pg_temp.general(ws);
  code jsonb; tok text; msg uuid; r jsonb; x text; n bigint;
  client uuid := gen_random_uuid(); code_id uuid;
  bot uuid; conn uuid; cats uuid; anns uuid; stray uuid;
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
      (jsonb_build_object('action', 'deleted_by_auth', 'actor_id', '00000000-0000-0000-0000-000000000000', 'traits', jsonb_build_object('user_id', a, 'user_email', 'ann@deletion.example.test'))),
      (jsonb_build_object('action', 'ann_to_ben', 'actor_id', a, 'actor_username', 'ann@deletion.example.test', 'actor_name', 'Ann Newname', 'traits', jsonb_build_object('user_id', b, 'user_email', 'ben@deletion.example.test', 'user_phone', '1'))),
      (jsonb_build_object('action', 'ben_to_ann', 'actor_id', b, 'actor_username', 'ben@deletion.example.test', 'actor_name', 'Ben Newname', 'traits', jsonb_build_object('user_id', a, 'user_email', 'ann@deletion.example.test', 'user_phone', '2'))),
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
  x := pg_temp.tries(format('select public.hub_delete_account(%L) || ''{"status": "ok"}''', e));
  assert x = 'ok', 'an account with 🔒 keys can go too, see e2e_account_deletion.sql: ' || x; checks := checks + 1;

  x := pg_temp.outcome(format('insert into private.invite_settings (admin_user_id) values (%1$L) on conflict (only_row) do update set admin_user_id = excluded.admin_user_id; select public.hub_delete_account(%1$L)', b));
  assert x like '55000 invite_admin%', 'who manages the invite codes hands that over first: ' || x; checks := checks + 1;

  -- Looking.
  r := public.hub_delete_account_look('ANN@deletion.example.test');
  assert (r->>'user_id')::uuid = a and r->'owns'->0->>'id' = wa::text and r->'member_of'->0->>'bots' = '1' and r->>'messages_kept' = '1', 'the look: ' || r; checks := checks + 1;
  assert pg_temp.outcome($q$select public.hub_delete_account_look('nobody@deletion.example.test')$q$) like 'P0002%', 'an unknown address'; checks := checks + 1;

  -- For what comes next: a bot of the owner's, and codes that are approved and not used yet. One of
  -- Ann's is in a workspace Ann is not in, so leaving does not end it.
  perform pg_temp.joins(ws, f, 'admin');
  conn := (public.hub_pair_token(public.hub_connect_create(o, ws, 'owners-bot', 'Bot', array[gen], '[]')->>'connect_code')->>'connector_id')::uuid;
  select agent_id into bot from public.connectors where id = conn;
  perform public.hub_connect_create(a, ws, 'anns-next', 'Bot', array[gen], '[]');
  select id into anns from public.pairing_codes where approved_by = a and status = 'approved';
  perform public.hub_connect_create(c, wc, 'cats-bot', 'Bot', '{}', '[]');
  select id into cats from public.pairing_codes where approved_by = c and status = 'approved';
  perform public.hub_connect_create(c, wc, 'cats-other', 'Bot', '{}', '[]');
  select id into stray from public.pairing_codes where approved_by = c and status = 'approved' and id <> cats;
  update public.pairing_codes set approved_by = a where id = stray;
  insert into public.pairing_codes (device_code_hash, user_code_hash, workspace_id, agent_id, approved_by, approved_at)
    select repeat(v.k, 64), repeat(v.k, 64), ws, bot, v.id, now() from (values ('1', a), ('2', f)) v (k, id);
  insert into new_things values
    ('accept an invite', 'insert public.workspace_members', 'insert public.workspace_members', false,
      format('select public.hub_workspace_invite_accept(%%1$L, %L)', public.hub_workspace_invite_create(c, wc, 'member', array[pg_temp.general(wc)], 9, 7)->>'token')),
    ('be put in a workspace', 'update public.workspace_members', 'update public.workspace_members', false,
      format('update public.workspace_members set user_id = %%1$L where workspace_id = %L and user_id = %L', wc, b)),
    ('change their name', null, 'update public.workspace_members', false, format('select public.hub_set_member_name(%%1$L, %L, ''Fay'')', ws)),
    ('make a workspace on the page', 'insert public.workspaces', 'insert public.workspaces', true, 'insert into public.workspaces (name, owner_id) values (''New'', %1$L)'),
    ('make their own', 'insert public.workspaces', 'insert public.workspaces', false, 'select public.hub_own_workspace(%1$L)'),
    ('make one more', 'insert public.workspaces', 'insert public.workspaces', false, 'select public.hub_create_workspace(%1$L, ''New'', gen_random_uuid())'),
    ('sign in', 'insert public.workspaces', null, false, 'select public.hub_bootstrap(%1$L)'),
    ('be given a workspace', 'update public.workspaces', 'update public.workspaces', false, format('update public.workspaces set owner_id = %%1$L where id = %L', ws)),
    ('connect an OAuth agent', 'insert public.workspaces', 'update public.pairing_codes', false, format('select private.mcp_token_for(%%1$L, %L)', client)),
    ('make a connect code', null, 'update public.pairing_codes', false, format('select public.hub_connect_create(%%1$L, %L, ''new'', ''Bot'', array[%L]::uuid[], ''[]'')', ws, gen)),
    ('approve a code', null, 'update public.pairing_codes', false, format('select public.hub_pair_approve(%%1$L, public.hub_pair_start(''new'', ''polling'', ''[]'', ''1'')->>''user_code'', %L, ''new'', ''Bot'', array[%L]::uuid[])', ws, gen)),
    ('a code approved from the start', 'insert public.pairing_codes', 'insert public.pairing_codes', false,
      format('insert into public.pairing_codes (device_code_hash, user_code_hash, status, workspace_id, agent_id, approved_by, approved_at) values (repeat(''3'', 64), repeat(''3'', 64), ''approved'', %L, %L, %%1$L, now())', ws, bot)),
    ('take over an approved code', 'update public.pairing_codes', 'update public.pairing_codes', false, format('update public.pairing_codes set approved_by = %%1$L where id = %L', cats)),
    ('a code that has their name, approved now', 'update public.pairing_codes', 'update public.pairing_codes', false, 'update public.pairing_codes set status = ''approved'' where approved_by = %1$L and status = ''pending'''),
    ('connect a bot', 'insert public.connectors', 'insert public.connectors', false, format('insert into public.connectors (workspace_id, agent_id, mode, paired_by) values (%L, %L, ''polling'', %%1$L)', ws, bot)),
    ('take over a bot', 'update public.connectors', 'update public.connectors', false, format('update public.connectors set paired_by = %%1$L where id = %L', conn)),
    ('🔒 keys', 'insert public.e2e_identities', 'insert public.e2e_identities', false, format('insert into public.e2e_identities (user_id, enc, sig) values (%%1$L, %L, %L)', 'BA' || repeat('C', 85), 'BA' || repeat('D', 85))),
    ('a 🔒 channel', 'insert public.channels', 'insert public.channels', false, format('insert into public.channels (workspace_id, name, visibility, created_by, e2e) values (%L, ''vault'', ''private'', %%1$L, true)', ws)),
    ('use a code', 'insert private.invite_redemptions', 'insert private.invite_redemptions', false, format('insert into private.invite_redemptions (code_id, user_id, kind) values (%L, %%1$L, ''free'')', code_id));

  -- The database's part, twice.
  select count(*) into n from vault.secrets where name like 'botdle_mcp_%';
  r := public.hub_delete_account(a, array[wa]);
  assert r->'deleted_workspaces' = to_jsonb(array[wa]) and r->>'left_workspaces' = '1', 'the result: ' || r; checks := checks + 1;
  assert (select count(*) from vault.secrets where name like 'botdle_mcp_%') = n - 1, 'its OAuth agent''s token leaves Vault'; checks := checks + 1;
  r := public.hub_delete_account(a, array[wa]);
  assert r->>'left_workspaces' = '0' and r->'deleted_workspaces' = '[]', 'the same again: nothing left to do'; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account(%L, array[%L, %L]::uuid[])', a, wa, wc));
  assert x like '22023 not_theirs%', 'but still no one else''s workspace: ' || x; checks := checks + 1;
  assert pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', tok)) like '28000%', 'the bot is refused'; checks := checks + 1;

  -- Codes approved and not used end with it.
  assert (select status = 'cancelled' and cancelled_at is not null from public.pairing_codes where id = anns), 'a code in a workspace that was left is cancelled'; checks := checks + 1;
  assert (select status = 'cancelled' and cancelled_at is not null from public.pairing_codes where id = stray), 'and one anywhere else'; checks := checks + 1;
  assert (select status = 'approved' from public.pairing_codes where id = cats), 'someone else''s is not'; checks := checks + 1;

  -- The account gets nothing new while it is being deleted. Others do.
  x := pg_temp.wrong(a, false, true);
  assert x is null, 'nothing new for Ann: ' || x; checks := checks + 1;
  assert exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and mode = 'ShareLock' and objsubid = 1
                  and (classid::bigint << 32 | objid::bigint) = private.account_deletion_key(f)), 'joining and a deletion wait for each other'; checks := checks + 1;
  x := pg_temp.wrong(f, true, false);
  assert x is null, 'Fay is not affected: ' || x; checks := checks + 1;
  x := pg_temp.tries(format('insert into public.workspaces (name, owner_id) values (''New'', %L)', a), b);
  assert x like '42501 new row violates row-level security%', 'nor does anyone else learn of it: ' || x; checks := checks + 1;
  insert into private.account_deletions (user_id) values (f);
  x := pg_temp.wrong(f, true, true);
  assert x is null, 'nothing new for an admin: ' || x; checks := checks + 1;
  assert pg_temp.tries(format('update public.workspace_members set role = ''member'' where workspace_id = %L and user_id = %L', ws, f)) = 'ok', 'other people can still change what is there'; checks := checks + 1;

  -- Cancelled: all of it works again, and the log is closed again.
  insert into auth.sessions (id, user_id, oauth_client_id) values (gen_random_uuid(), f, client), (gen_random_uuid(), f, null), (gen_random_uuid(), b, client);
  assert public.hub_delete_account_cancel(f)->>'state' = 'cancelled', 'cancelled'; checks := checks + 1;
  assert (select count(*) = 1 and bool_and(oauth_client_id is null) from auth.sessions where user_id = f) and exists (select 1 from auth.sessions where user_id = b),
    'their agents sign in again, they do not'; checks := checks + 1;
  x := pg_temp.wrong(f, true, false);
  assert x is null, 'Fay can do it all again: ' || x; checks := checks + 1;
  perform public.hub_delete_account_cancel(a);
  x := pg_temp.wrong(a, false, false);
  assert x is null, 'and so can Ann: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('delete from auth.users where id = %L', a));
  assert x like '42501 audit_log is append-only%', 'the account stays after a cancel: ' || x; checks := checks + 1;
  assert (select state = 'cancelled' and done_at is null and workspace_ids = array[wa] from private.account_deletions where user_id = a), 'its deleted workspaces are still known'; checks := checks + 1;
  begin
    insert into storage.objects (bucket_id, name) values ('attachments', wa || '/x/left.png');
    r := public.hub_delete_account_files(a);
    raise exception 'undo';
  exception when raise_exception then null;
  end;
  assert r->'names' = to_jsonb(array[wa || '/x/left.png']), 'and their files are found: ' || coalesce(r::text, 'none'); checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account_cancel(%L)', a));
  assert x like 'P0002 this account is not being deleted%', 'a second cancel: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account_cancel(%L)', b));
  assert x like 'P0002 this account is not being deleted%', 'nothing to cancel: ' || x; checks := checks + 1;
  perform public.hub_delete_account(a);
  assert (select state = 'running' and workspace_ids = array[wa] from private.account_deletions where user_id = a), 'and it can start again'; checks := checks + 1;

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
  x := pg_temp.outcome(format('select public.hub_delete_account_cancel(%L)', a));
  assert x like '55000 account_gone%', 'too late to cancel: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('insert into storage.objects (bucket_id, name) values (''attachments'', %L); select public.hub_delete_account_done(%L)', wa || '/x/left.png', a));
  assert x like '55000 files_left%', 'not done while a file is left: ' || x; checks := checks + 1;
  assert public.hub_delete_account_done(a)->>'state' = 'done', 'done'; checks := checks + 1;
  assert (select count(*) from auth.audit_log_entries where payload->>'action' = 'login' and payload->>'actor_username' = 'ben@deletion.example.test') = 1, 'Ben''s line in Auth''s log stays'; checks := checks + 1;
  select payload into r from auth.audit_log_entries where payload->>'action' = 'ann_to_ben';
  assert r = jsonb_build_object('action', 'ann_to_ben', 'actor_id', a, 'traits', jsonb_build_object('user_id', b, 'user_email', 'ben@deletion.example.test', 'user_phone', '1')), 'what Ann did to Ben, without Ann''s address: ' || coalesce(r::text, 'gone'); checks := checks + 1;
  select payload into r from auth.audit_log_entries where payload->>'action' = 'ben_to_ann';
  assert r = jsonb_build_object('action', 'ben_to_ann', 'actor_id', b, 'actor_username', 'ben@deletion.example.test', 'actor_name', 'Ben Newname', 'traits', jsonb_build_object('user_id', a)), 'and the other way round: ' || coalesce(r::text, 'gone'); checks := checks + 1;
  assert not exists (select 1 from auth.audit_log_entries where payload->>'action' = 'login' and payload->>'actor_id' = a::text), 'a line about Ann alone goes'; checks := checks + 1;
  assert not exists (select 1 from auth.audit_log_entries where payload->>'action' = 'deleted_by_auth'), 'also one Auth wrote itself'; checks := checks + 1;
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

  -- Several workspaces of one's own: each is listed and has to be named, and all go.
  g := array[pg_temp.ws(h), (public.hub_create_workspace(h, 'Tea house', gen_random_uuid())->'workspace'->>'id')::uuid,
             (public.hub_create_workspace(h, 'Book club', gen_random_uuid())->'workspace'->>'id')::uuid];
  for i in 1..3 loop update public.workspaces set created_at = now() + make_interval(mins => i) where id = g[i]; end loop;
  perform pg_temp.joins(g[2], b, 'member');
  perform set_config('request.jwt.claims', json_build_object('sub', h, 'role', 'authenticated', 'session_id', gen_random_uuid())::text, true);
  insert into auth.sessions (id, user_id, created_at, updated_at) values ((auth.jwt()->>'session_id')::uuid, h, now(), now());
  perform public.workspace_seen(w) from unnest(g) w;
  perform set_config('request.jwt.claims', '', true);
  r := public.hub_delete_account_look('hugo@deletion.example.test');
  assert jsonb_path_query_array(r, '$.owns[*].name') = '["My workspace", "Tea house", "Book club"]' and jsonb_path_query_array(r, '$.owns[*].id') = to_jsonb(g)
    and jsonb_path_query_array(r, '$.owns[*].others') = '[0, 1, 0]', 'the look has every one: ' || r; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account(%L, array[%L]::uuid[], array[%L]::uuid[])', h, g[1], g[2]));
  assert x = format('55000 workspace_owned: this account owns workspace %s (Book club)', g[3]), 'one left out is named: ' || x; checks := checks + 1;
  x := pg_temp.outcome(format('select public.hub_delete_account(%L, array[%L, %L, %L]::uuid[])', h, g[1], g[2], g[3]));
  assert x = format('55000 workspace_shared: other people are in workspace %s (Tea house)', g[2]), 'and the one with other people: ' || x; checks := checks + 1;
  assert (select count(*) = 3 from public.workspaces where owner_id = h) and not exists (select 1 from private.account_deletions where user_id = h), 'nothing went yet'; checks := checks + 1;
  assert exists (select 1 from private.workspace_requests where user_id = h) and exists (select 1 from private.workspace_visits where user_id = h), 'set up: which requests, and when seen'; checks := checks + 1;
  r := public.hub_delete_account(h, array[g[1], g[3]], array[g[2]]);
  assert (select count(*) from jsonb_array_elements_text(r->'deleted_workspaces') d where d::uuid = any (g)) = 3 and r->>'left_workspaces' = '0'
    and not exists (select 1 from public.workspaces where id = any (g)), 'all three go: ' || r; checks := checks + 1;
  assert not exists (select 1 from private.workspace_requests where user_id = h or workspace_id = any (g))
    and not exists (select 1 from private.workspace_visits where user_id = h or workspace_id = any (g)), 'with what was kept about them, of others too'; checks := checks + 1;
  delete from auth.users where id = h;
  assert public.hub_delete_account_done(h)->>'state' = 'done', 'and the account'; checks := checks + 1;

  -- Only the service role.
  assert not exists (select 1 from pg_proc p where p.proname like 'hub_delete_account%'
                      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 'closed to pages'; checks := checks + 1;
  assert not has_table_privilege('service_role', 'private.account_deletions', 'insert, update'), 'nobody marks an account but the function'; checks := checks + 1;

  raise notice 'account_deletion: % checks passed', checks;
end;
$test$;
rollback;
