-- Rolled-back RLS test: a second logged-in web user (B) tries to read and
-- change workspace A's data through RLS as role authenticated. Ends with
-- RAISE so nothing is kept. Run in Supabase SQL editor or execute_sql.
-- 2026-12-22 result: B sees 0 rows of A in every table; all writes to A
-- refused (42501) or 0 rows; credentials and pairing codes unreadable;
-- A still sees own messages and 0 of B's.
do $$
declare
  ua uuid; ub uuid := gen_random_uuid();
  wsa uuid; wsb uuid; chb uuid; cha uuid;
  out text := ''; r jsonb; n bigint; t text;
  tabs text[] := array['agents','approvals','audit_log','channel_members','channels','connectors','delivery_events','message_state_log','messages','session_mappings','workspace_members'];
begin
  select owner_id, id into ua, wsa from public.workspaces limit 1;
  select id into cha from public.channels where workspace_id = wsa and name = 'general';
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  values (ub, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-test@example.invalid', now(), now());
  r := public.hub_bootstrap(ub);
  wsb := (r->'workspace'->>'id')::uuid;
  select id into chb from public.channels where workspace_id = wsb and name = 'general';
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (wsb, chb, 'human', ub, 'B own msg');
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  out := out || 'B reads A rows: ';
  foreach t in array tabs loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using wsa;
    out := out || t || '=' || n || ' ';
  end loop;
  select count(*) into n from public.workspaces where id = wsa; out := out || 'workspaces=' || n || '; ';
  select count(*) into n from public.messages where workspace_id = wsb; out := out || 'B sees own msgs=' || n || '; ';
  begin select count(*) into n from public.connector_credentials; out := out || 'creds readable=' || n || '; ';
  exception when others then out := out || 'creds:' || sqlstate || '; '; end;
  begin select count(*) into n from public.pairing_codes; out := out || 'pairing_codes readable=' || n || '; ';
  exception when others then out := out || 'pairing_codes:' || sqlstate || '; '; end;
  begin insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (wsa, cha, 'human', ub, 'x'); out := out || 'B insert A msg: ALLOWED; ';
  exception when others then out := out || 'B insert A msg:' || sqlstate || '; '; end;
  begin insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (wsb, cha, 'human', ub, 'x'); out := out || 'B insert into A channel w/ B ws: ALLOWED; ';
  exception when others then out := out || 'B insert A ch(B ws):' || sqlstate || '; '; end;
  begin update public.channels set name = 'hacked' where workspace_id = wsa; get diagnostics n = row_count; out := out || 'B update A channels rows=' || n || '; ';
  exception when others then out := out || 'B update A ch:' || sqlstate || '; '; end;
  begin delete from public.messages where workspace_id = wsa; get diagnostics n = row_count; out := out || 'B delete A msgs rows=' || n || '; ';
  exception when others then out := out || 'B delete A msgs:' || sqlstate || '; '; end;
  begin insert into public.workspace_members (workspace_id, user_id) values (wsa, ub); out := out || 'B join A ws: ALLOWED; ';
  exception when others then out := out || 'B join A ws:' || sqlstate || '; '; end;
  begin insert into public.channel_members (workspace_id, channel_id, user_id) values (wsa, cha, ub); out := out || 'B join A channel: ALLOWED; ';
  exception when others then out := out || 'B join A ch:' || sqlstate || '; '; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select count(*) into n from public.messages where workspace_id = wsa; out := out || 'A sees own msgs=' || n || '; ';
  select count(*) into n from public.messages where workspace_id = wsb; out := out || 'A sees B msgs=' || n || '; ';
  raise exception 'RESULT %', out;
end $$;
