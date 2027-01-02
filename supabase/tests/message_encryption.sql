-- Checks for the message_encryption migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- What a signed-in person gets from one query, through grants and RLS.
create function pg_temp.as_user(p_user uuid, p_sql text, p_claims jsonb default '{}') returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated') || p_claims)::text, true);
  set local role authenticated;
  begin
    execute p_sql into r;
  exception when others then
    r := sqlstate;
  end;
  reset role;
  return r;
end;
$$;
-- The web page's insert.
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_reply uuid default null) returns uuid language plpgsql as $$
declare k text := gen_random_uuid(); r text;
begin
  r := pg_temp.as_user(p_user, format(
    'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, reply_to_id, idempotency_key)
     values (%L, %L, ''human'', %L, %L, %L, %L) returning body', p_ws, p_ch, p_user, p_body, p_reply, k));
  return (select id from public.messages where idempotency_key = k);
end;
$$;

do $test$
declare
  u uuid := gen_random_uuid(); o uuid := gen_random_uuid();
  ws uuid; ws2 uuid; gen uuid; gen2 uuid; sid uuid;
  tok text; k1 uuid; k2 uuid; before_ uuid; m1 uuid; m2 uuid; m3 uuid; ev jsonb; r text; n int; name1 text; key1 text;
  row_ public.messages;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values
    (u, 'enc-a@example.test', 'authenticated', 'authenticated'), (o, 'enc-b@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';
  delete from public.channel_members where channel_id in (gen, gen2) and kind = 'agent';
  tok := public.hub_pair_token(public.hub_connect_create(u, ws, 'ann', null, array[gen], '[]')->>'connect_code')->>'token';
  perform public.hub_poll(tok, 0, 50, true);

  -- 1. The migration alone changes nothing ------------------------------------
  before_ := pg_temp.say(ws, gen, u, '開啟前的秘密計畫');
  checks := checks + 1;
  if (select body from public.messages where id = before_) is distinct from '開啟前的秘密計畫' then failures := failures || 'text changed with no key in use'::text; end if;

  -- 2. A key: made, not in use, then in use --------------------------------------
  select key_id, vault_name into k1, name1 from private.message_key_new();
  m1 := pg_temp.say(ws, gen, u, 'still plain');
  checks := checks + 1;
  if (select body_key from public.messages where id = m1) is not null then failures := failures || 'a new key is used before message_key_use'::text; end if;
  perform private.message_key_use(k1);
  m1 := pg_temp.say(ws, gen, u, '@ann 週五部署 Launch-Code-7F');
  select * into row_ from public.messages where id = m1;
  checks := checks + 1;
  if row_.body <> '' or row_.body_key is distinct from k1 or row_.body_enc is null then failures := failures || 'message not encrypted'::text; end if;
  checks := checks + 1;
  if row_.body_enc::text like '%' || encode(convert_to('Launch-Code-7F', 'UTF8'), 'hex') || '%' then failures := failures || 'text visible in body_enc'::text; end if;
  checks := checks + 1;
  if cardinality(row_.mentioned_agent_ids) <> 1 then failures := failures || '@mention lost'::text; end if;
  checks := checks + 1;
  if private.message_seal('same', k1) = private.message_seal('same', k1) then failures := failures || 'equal texts look equal'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('insert into public.messages (workspace_id, channel_id, sender_kind, body) values (%L, %L, ''system'', repeat(''x'', 32001))', ws, gen)) <> '23514' then
    failures := failures || 'text over 32000 accepted'::text; end if;
  m2 := pg_temp.say(ws, gen, u, '');
  checks := checks + 1;
  if (select body_key from public.messages where id = m2) is not null then failures := failures || 'empty body encrypted'::text; end if;

  -- 3. Bots still read it ---------------------------------------------------------
  -- One transaction, one now(): put what was said before in the past.
  update public.messages set created_at = created_at - case when id = before_ then interval '2 minutes' else interval '1 minute' end where channel_id = gen;
  m2 := pg_temp.say(ws, gen, u, '@ann 為什麼？', m1);
  select e into ev from jsonb_array_elements(public.hub_poll(tok, 0, 50, true)->'events') e where e->'message'->>'id' = m2::text;
  checks := checks + 1;
  if ev->'message'->>'body' is distinct from '@ann 為什麼？' then failures := failures || format('hub_poll body: %s', ev->'message'->>'body'); end if;
  checks := checks + 1;
  if ev->'message'->'reply_to'->>'body' is distinct from '@ann 週五部署 Launch-Code-7F' then failures := failures || format('reply_to: %s', ev->'message'->'reply_to'); end if;
  checks := checks + 1;
  if not exists (select 1 from jsonb_array_elements(ev->'recent') x where x->>'body' = '開啟前的秘密計畫')
     or not exists (select 1 from jsonb_array_elements(ev->'recent') x where x->>'body' = '@ann 週五部署 Launch-Code-7F') then
    failures := failures || format('recent: %s', ev->'recent'); end if;
  checks := checks + 1;
  if not exists (select 1 from jsonb_array_elements(public.hub_bot_read(tok, gen, 20)) x where x->>'text' = '@ann 週五部署 Launch-Code-7F') then
    failures := failures || 'hub_bot_read'::text; end if;
  perform public.hub_send_message(tok, null, '好，照計畫', 'reply:1', (ev->>'event_id')::bigint, 'text', '[]');
  checks := checks + 1;
  if not exists (select 1 from public.messages where sender_kind = 'agent' and channel_id = gen and body = '' and body_key = k1) then
    failures := failures || 'a bot''s answer is not encrypted'::text; end if;

  -- 4. The page: text by id, under RLS ----------------------------------------------
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', m1));
  if r is distinct from '@ann 週五部署 Launch-Code-7F' then failures := failures || format('body_text: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(o, format('select count(public.body_text(m)) from public.messages m where id = %L', m1));
  if r <> '0' then failures := failures || format('an outsider reads it: %s', r); end if;
  -- Someone with a stolen dump and an account: a row put together from the dump.
  checks := checks + 1;
  r := pg_temp.as_user(o, format('select public.body_text(jsonb_populate_record(null::public.messages, %L::jsonb))',
         jsonb_build_object('id', m1, 'workspace_id', ws2, 'channel_id', gen2, 'body', '', 'body_enc', row_.body_enc, 'body_key', k1)));
  if r is not null then failures := failures || format('a made-up row is decrypted: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(o, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, body_enc, body_key)
         values (%L, %L, ''human'', %L, '''', %L, %L)', ws2, gen2, o, row_.body_enc, k1));
  if r is distinct from '42501' then failures := failures || format('stolen ciphertext accepted: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', m1), '{"client_id": "some-oauth-app"}');
  if r is not null then failures := failures || format('an OAuth client reads the table: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(u, 'select count(*) from private.message_keys');
  if r <> '42501' then failures := failures || format('keys table open: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select private.message_open_strict(%L, %L)', row_.body_enc, k1));
  if r <> '42501' then failures := failures || format('strict open: %s', r); end if;

  checks := checks + 1;
  if has_function_privilege('service_role', 'public.body_text(public.messages)', 'execute')
     or has_function_privilege('service_role', 'public.search_messages(uuid, text[], uuid, integer, boolean)', 'execute')
     or has_function_privilege('anon', 'public.search_messages(uuid, text[], uuid, integer, boolean)', 'execute') then
    failures := failures || 'the page''s functions are open to others'::text; end if;

  -- 5. Search -------------------------------------------------------------------------
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select string_agg(id::text, '','') from public.search_messages(%L, array[''LAUNCH-code'', ''部署''])', ws));
  if r is distinct from m1::text then failures := failures || format('search: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select count(*) from public.search_messages(%L, array[''計畫''], %L)', ws, gen));
  if r <> '2' then failures := failures || format('search across plain and encrypted: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(o, format('select count(*) from public.search_messages(%L, array[''計畫''])', ws));
  if r <> '0' then failures := failures || format('an outsider searches: %s', r); end if;
  checks := checks + 1;
  r := pg_temp.as_user(u, format('select count(*) from public.search_messages(%L, array[''%%''])', ws));
  if r <> '0' then failures := failures || format('%% is not literal: %s', r); end if;

  -- 6. Failure texts are not kept ---------------------------------------------------------
  perform public.hub_report_status(tok, (select max(id) from public.delivery_events where message_id = m1), 'failed', 'other',
                                   '{"message": "partial answer Launch-Code-7F", "code": 3}');
  checks := checks + 1;
  if exists (select 1 from public.message_state_log where detail::text like '%Launch%')
     or exists (select 1 from public.delivery_events where last_error like '%Launch%')
     or not exists (select 1 from public.message_state_log where message_id = m1 and state = 'failed' and detail->>'code' = '3') then
    failures := failures || 'failure text kept, or more than it dropped'::text; end if;

  -- 7. Old messages, rotation, no plain text left -------------------------------------------
  checks := checks + 1;
  n := private.messages_seal(1);
  if n <> 1 then failures := failures || format('batch of one: %s', n); end if;
  loop exit when private.messages_seal() = 0; end loop;
  if exists (select 1 from public.messages where body <> '') then failures := failures || 'plain text left after messages_seal'::text; end if;
  select key_id into k2 from private.message_key_new();
  perform private.message_key_use(k2);
  m3 := pg_temp.say(ws, gen, u, 'new key');
  checks := checks + 1;
  if (select body_key from public.messages where id = m3) <> k2
     or pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', before_)) is distinct from '開啟前的秘密計畫' then
    failures := failures || 'two keys at once'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome(format('select private.message_key_drop(%L)', k1)) <> '55000' then failures := failures || 'a key still needed can be dropped'::text; end if;
  loop exit when private.messages_seal() = 0; end loop;
  select decrypted_secret into key1 from vault.decrypted_secrets where name = name1;
  perform private.message_key_drop(k1);
  checks := checks + 1;
  if exists (select 1 from vault.secrets where name = name1)
     or pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', m1)) is distinct from '@ann 週五部署 Launch-Code-7F' then
    failures := failures || 'after dropping the old key'::text; end if;

  -- 8. The key is lost, then put back from the saved copy --------------------------------------
  select secret_id into sid from private.message_keys where id = k2;
  select decrypted_secret into key1 from vault.decrypted_secrets where id = sid;
  perform vault.update_secret(sid, 'not the key');
  checks := checks + 1;
  if pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', m1)) not like '%無法解密%' then
    failures := failures || 'a lost key does not show'::text; end if;
  checks := checks + 1;
  if pg_temp.say(ws, gen, u, 'must not be stored') is not null or exists (select 1 from public.messages where body like '%must not%') then
    failures := failures || 'plain text stored when the key is lost'::text; end if;
  checks := checks + 1;
  if pg_temp.outcome('select private.message_key_stop(); select private.messages_unseal()') <> '55000'
     or exists (select 1 from public.messages where body like '%無法解密%') then
    failures := failures || 'the note about an unreadable message became its text'::text; end if;
  perform vault.create_secret('wrong', 'copy-wrong');
  perform vault.create_secret(key1 || E'\n', 'copy');
  checks := checks + 1;
  if private.message_key_relink(k2, 'copy-wrong') or private.message_key_relink(k2, 'no such name') then failures := failures || 'a wrong copy accepted'::text; end if;
  checks := checks + 1;
  if not private.message_key_relink(k2, 'copy')
     or pg_temp.as_user(u, format('select public.body_text(m) from public.messages m where id = %L', m1)) is distinct from '@ann 週五部署 Launch-Code-7F' then
    failures := failures || 'restore from the saved copy'::text; end if;

  -- 9. The way back -------------------------------------------------------------------------------
  perform private.message_key_use(k2);
  checks := checks + 1;
  if pg_temp.outcome('select private.messages_unseal()') <> '55000' then failures := failures || 'unseal while a key is in use'::text; end if;
  perform private.message_key_stop();
  loop exit when private.messages_unseal() = 0; end loop;
  checks := checks + 1;
  if exists (select 1 from public.messages where body_key is not null)
     or (select body from public.messages where id = m1) is distinct from '@ann 週五部署 Launch-Code-7F'
     or (select body from public.messages where id = before_) is distinct from '開啟前的秘密計畫' then
    failures := failures || 'not all text came back'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'MESSAGE ENCRYPTION: % of % checks failed: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'MESSAGE ENCRYPTION TESTS PASSED: % checks', checks;
end;
$test$;
rollback;
