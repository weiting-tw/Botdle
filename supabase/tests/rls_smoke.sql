-- Botdle P0 RLS tests.
-- Runs inside one transaction and ALWAYS ends by raising an exception, so
-- nothing it creates is kept. Read the result from the error message:
--   "RLS TESTS PASSED: n checks"  or  "RLS TESTS FAILED: ...".
-- Run with psql or the SQL editor against a database that has the
-- migrations applied.
do $test$
declare
  alice uuid := gen_random_uuid();   -- owner of workspace A
  bob   uuid := gen_random_uuid();   -- member of workspace A
  carol uuid := gen_random_uuid();   -- not in workspace A
  ws_a uuid; ch_general uuid; ch_finance uuid; ch_bob uuid;
  ag_hermes uuid; ag_jobs uuid; cn_hermes uuid; msg_human uuid; msg_agent uuid;
  msg_fin uuid; de_id bigint; appr_id uuid;
  n int; checks int := 0; failures text[] := '{}';
  ok boolean;
begin
  -- Fixtures (as the migration owner, outside RLS) -------------------------
  insert into auth.users (id, email, aud, role)
  values (alice, 'alice@test.invalid', 'authenticated', 'authenticated'),
         (bob,   'bob@test.invalid',   'authenticated', 'authenticated'),
         (carol, 'carol@test.invalid', 'authenticated', 'authenticated');

  -- Alice creates workspace A as herself (exercises insert policy + trigger)
  perform set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.workspaces (name, owner_id) values ('A', alice) returning id into ws_a;
  insert into public.channels (workspace_id, name, visibility, created_by)
    values (ws_a, 'general', 'public', alice) returning id into ch_general;
  insert into public.channels (workspace_id, name, visibility, created_by)
    values (ws_a, 'finance', 'private', alice) returning id into ch_finance;
  checks := checks + 1; ok := false;   -- not even the owner: people join by invite
  begin
    insert into public.workspace_members (workspace_id, user_id, role) values (ws_a, bob, 'member');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'alice added bob without an invite'::text; end if;
  reset role;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws_a, bob, 'member');
  set local role authenticated;
  insert into public.agents (workspace_id, handle, display_name, created_by)
    values (ws_a, 'hermes', 'Hermes', alice) returning id into ag_hermes;
  insert into public.agents (workspace_id, handle, display_name, created_by)
    values (ws_a, 'jobs', 'Jobs', alice) returning id into ag_jobs;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
    values (ws_a, ch_general, 'agent', ag_hermes, 'task', alice);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, mentioned_agent_ids)
    values (ws_a, ch_general, 'human', alice, '@hermes check in', array[ag_hermes]) returning id into msg_human;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
    values (ws_a, ch_finance, 'human', alice, 'private note') returning id into msg_fin;
  reset role;

  -- Server-side rows (service role path)
  insert into public.connectors (workspace_id, agent_id, mode, status, can_wake_session, paired_by)
    values (ws_a, ag_hermes, 'websocket', 'connected', true, alice) returning id into cn_hermes;
  insert into public.connector_credentials (connector_id, token_hash, token_prefix)
    values (cn_hermes, repeat('a', 64), 'bd_abcd');
  insert into public.pairing_codes (device_code_hash, user_code_hash)
    values (repeat('b', 64), repeat('c', 64));
  update public.connectors set last_event_seq = last_event_seq + 1 where id = cn_hermes;
  insert into public.delivery_events (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
    values (ws_a, ch_general, msg_human, cn_hermes, ag_hermes, 1) returning id into de_id;
  insert into public.message_state_log (workspace_id, channel_id, message_id, state, component)
    values (ws_a, ch_general, msg_human, 'published', 'hub');
  insert into public.message_state_log (workspace_id, channel_id, message_id, delivery_event_id, connector_id, state, component, attempt)
    values (ws_a, ch_general, msg_human, de_id, cn_hermes, 'dispatched', 'dispatcher', 1);
  insert into public.message_state_log (workspace_id, channel_id, message_id, state, component)
    values (ws_a, ch_finance, msg_fin, 'published', 'hub');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, reply_to_id)
    values (ws_a, ch_general, 'agent', ag_hermes, cn_hermes, 'approval_request', 'May I spend $5?', 1, 'k1', msg_human)
    returning id into msg_agent;
  insert into public.session_mappings (workspace_id, channel_id, agent_id, connector_id, session_id)
    values (ws_a, ch_general, ag_hermes, cn_hermes, 'sess-1');
  insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, action_summary)
    values (ws_a, ch_general, msg_agent, ag_hermes, 'Spend $5') returning id into appr_id;
  insert into public.audit_log (workspace_id, actor_kind, actor_user_id, action, target_type, target_id)
    values (ws_a, 'human', alice, 'connector.paired', 'connector', cn_hermes::text);

  -- ===================== Bob: member of A ==================================
  perform set_config('request.jwt.claims', json_build_object('sub', bob, 'role', 'authenticated')::text, true);
  set local role authenticated;

  checks := checks + 1;   -- in no channel yet: not even the public one
  select (select count(*) from public.channels) + (select count(*) from public.messages) into n;
  if n <> 0 then failures := failures || format('bob sees %s channels and messages before he is in a channel', n); end if;
  reset role;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws_a, ch_general, 'human', bob, 'post');
  set local role authenticated;

  checks := checks + 1; select count(*) into n from public.workspaces;
  if n <> 1 then failures := failures || format('bob workspaces=%s want 1', n); end if;
  checks := checks + 1; select count(*) into n from public.channels;
  if n <> 1 then failures := failures || format('bob channels=%s want 1 (general only)', n); end if;
  checks := checks + 1; select count(*) into n from public.messages;
  if n <> 2 then failures := failures || format('bob messages=%s want 2 (general only)', n); end if;
  -- The hub's message triggers add their own log rows (published, and failed
  -- for the @hermes mention with no live connector), so count by channel:
  -- bob sees every #general row and none from #finance.
  checks := checks + 1; select count(*) into n from public.message_state_log where channel_id <> ch_general;
  if n <> 0 then failures := failures || format('bob sees %s state_log rows outside #general', n); end if;
  checks := checks + 1; select count(*) into n from public.message_state_log where channel_id = ch_general;
  if n < 2 then failures := failures || format('bob state_log in #general=%s want at least the 2 fixture rows', n); end if;
  checks := checks + 1; select count(*) into n from public.delivery_events;
  if n <> 1 then failures := failures || format('bob delivery_events=%s want 1', n); end if;
  checks := checks + 1; select count(*) into n from public.connectors;
  if n <> 1 then failures := failures || format('bob connectors=%s want 1', n); end if;
  checks := checks + 1; select count(*) into n from public.audit_log;
  if n <> 0 then failures := failures || format('bob audit_log=%s want 0 (admin only)', n); end if;
  checks := checks + 1; select count(*) into n from public.approvals;
  if n <> 1 then failures := failures || format('bob approvals=%s want 1', n); end if;

  checks := checks + 1; ok := false;
  begin perform 1 from public.connector_credentials; exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob could read connector_credentials'::text; end if;
  checks := checks + 1; ok := false;
  begin perform 1 from public.pairing_codes; exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob could read pairing_codes'::text; end if;

  checks := checks + 1; ok := true;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
      values (ws_a, ch_general, 'human', bob, 'hi from bob');
  exception when others then ok := false; failures := failures || ('bob post general: ' || sqlerrm); end;

  checks := checks + 1; ok := false;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
      values (ws_a, ch_general, 'human', alice, 'spoofed as alice');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob posted as alice'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body)
      values (ws_a, ch_general, 'agent', ag_hermes, 'spoofed as hermes');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob posted as an agent'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
      values (ws_a, ch_finance, 'human', bob, 'into private');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob posted into private channel'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, hop)
      values (ws_a, ch_general, 'human', bob, 'hop', 3);
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob could set hop'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
      values (ws_a, ch_general, 'agent', ag_jobs, 'post', bob);
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob granted an agent channel access'::text; end if;

  checks := checks + 1; ok := false;   -- no UPDATE grant: hub_decide_approval decides
  begin
    update public.approvals set status = 'approved' where id = appr_id;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob approved an approval'::text; end if;

  checks := checks + 1; ok := false;   -- no UPDATE grant: roles change through hub_set_member_role
  begin
    update public.workspace_members set role = 'admin' where workspace_id = ws_a and user_id = bob;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'bob promoted himself'::text; end if;

  checks := checks + 1;
  delete from public.workspaces where id = ws_a;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures || 'bob deleted the workspace'::text; end if;

  -- Bob opens his own private channel and can see it.
  checks := checks + 1;
  begin
    insert into public.channels (workspace_id, name, visibility, created_by)
      values (ws_a, 'bob-notes', 'private', bob) returning id into ch_bob;
    select count(*) into n from public.channels where id = ch_bob;
    if n <> 1 then failures := failures || 'bob cannot see his own private channel'::text; end if;
  exception when others then failures := failures || ('bob create private channel: ' || sqlerrm); end;
  reset role;

  -- ===================== Carol: outsider ===================================
  perform set_config('request.jwt.claims', json_build_object('sub', carol, 'role', 'authenticated')::text, true);
  set local role authenticated;
  checks := checks + 1;
  select (select count(*) from public.workspaces) + (select count(*) from public.workspace_members)
       + (select count(*) from public.channels) + (select count(*) from public.channel_members)
       + (select count(*) from public.agents) + (select count(*) from public.connectors)
       + (select count(*) from public.messages) + (select count(*) from public.delivery_events)
       + (select count(*) from public.message_state_log) + (select count(*) from public.session_mappings)
       + (select count(*) from public.approvals) + (select count(*) from public.audit_log)
    into n;
  if n <> 0 then failures := failures || format('carol sees %s rows of workspace A', n); end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
      values (ws_a, ch_general, 'human', carol, 'outsider');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'carol posted into workspace A'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.workspace_members (workspace_id, user_id, role) values (ws_a, carol, 'member');
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'carol joined workspace A'::text; end if;

  checks := checks + 1; ok := false;
  begin
    insert into public.workspaces (name, owner_id) values ('fake', alice);
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'carol created a workspace owned by alice'::text; end if;
  reset role;

  -- ===================== anon ==============================================
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  set local role anon;
  checks := checks + 1; ok := false;
  begin perform 1 from public.messages; exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'anon could read messages'::text; end if;
  checks := checks + 1; ok := false;
  begin perform 1 from public.workspaces; exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'anon could read workspaces'::text; end if;
  checks := checks + 1; ok := false;
  begin perform private.is_workspace_member(ws_a); exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'anon could call private helpers'::text; end if;
  reset role;

  -- ===================== Alice: owner ======================================
  perform set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated')::text, true);
  set local role authenticated;
  checks := checks + 1; select count(*) into n from public.channels;
  if n <> 3 then failures := failures || format('alice channels=%s want 3 (owner sees all)', n); end if;
  checks := checks + 1; select count(*) into n from public.audit_log;
  if n <> 1 then failures := failures || format('alice audit_log=%s want 1', n); end if;
  checks := checks + 1; ok := false;   -- not even the owner, past the audit log
  begin
    update public.approvals set status = 'approved' where id = appr_id;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'alice approved in the table'::text; end if;
  checks := checks + 1; ok := false;
  begin
    update public.messages set body = 'edited' where id = msg_human;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'messages are editable by clients'::text; end if;
  reset role;

  -- ===================== Append-only and integrity =========================
  checks := checks + 1; ok := false;
  begin update public.message_state_log set component = 'owner' where message_id = msg_human;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'state log update allowed'::text; end if;
  checks := checks + 1; ok := false;
  begin delete from public.audit_log where workspace_id = ws_a;
  exception when insufficient_privilege then ok := true; end;
  if not ok then failures := failures || 'audit log delete allowed'::text; end if;

  checks := checks + 1; ok := false;   -- pairing code may not live longer than 5 minutes
  begin
    insert into public.pairing_codes (device_code_hash, user_code_hash, expires_at)
      values (repeat('d', 64), repeat('e', 64), now() + interval '10 minutes');
  exception when check_violation then ok := true; end;
  if not ok then failures := failures || 'pairing code with 10 min expiry accepted'::text; end if;

  checks := checks + 1; ok := false;   -- connector/agent from another workspace rejected
  declare ws_b uuid; ag_b uuid;
  begin
    insert into public.workspaces (name, owner_id) values ('B', carol) returning id into ws_b;
    insert into public.agents (workspace_id, handle, display_name) values (ws_b, 'grok', 'Grok') returning id into ag_b;
    begin
      insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (ws_a, ch_general, 'agent', ag_b);
    exception when foreign_key_violation then ok := true; end;
  end;
  if not ok then failures := failures || 'cross-workspace agent added to channel'::text; end if;

  checks := checks + 1;   -- cascade delete through append-only log still works
  begin
    delete from public.messages where id = msg_fin;
    select count(*) into n from public.message_state_log where message_id = msg_fin;
    if n <> 0 then failures := failures || 'state log rows not cascaded'::text; end if;
  exception when others then failures := failures || ('cascade delete: ' || sqlerrm); end;

  if cardinality(failures) = 0 then
    raise exception 'RLS TESTS PASSED: % checks', checks;
  else
    raise exception 'RLS TESTS FAILED (% of % checks): %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
end
$test$;
