-- Botdle attachment checks (migrations 20261222030859_attachments and 20261222054639_general_files).
-- Runs inside one transaction and ALWAYS ends by raising an exception, so
-- nothing it creates is kept (Storage rows here are fake metadata rows, no
-- files). Read the result from the error message:
--   "ATTACHMENT TESTS PASSED: n checks"  or  "ATTACHMENT TESTS FAILED: ...".
-- Run with psql against a database that has the migrations applied, e.g.
--   docker exec -i supabase_db_botdle psql -U postgres -q < supabase/tests/attachments_smoke.sql
begin;

-- SQLSTATE of running a statement, or 'ok'.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

do $test$
declare
  alice uuid := gen_random_uuid();   -- owner of workspace A
  carol uuid := gen_random_uuid();   -- owner of workspace B
  ws_a uuid; ws_b uuid; ch_gen uuid; ch_dev uuid; ch_b uuid;
  ag_hermes uuid; ag_shot uuid; cn_hermes uuid; cn_shot uuid;
  tok_hermes text := 'bdl_test_hermes_' || gen_random_uuid();
  tok_shot text := 'bdl_test_shot_' || gen_random_uuid();
  slot jsonb; res jsonb; poll jsonb; ev jsonb; files jsonb;
  p_png text; p_mp4 text; p_dev text; p_b text; p_big text; p_html text; p_none text;
  msg_id uuid; ev_id bigint; ev_other bigint;
  got text; want text; nm text; n int; p_pdf text; p_zip text; checks int := 0; failures text[] := '{}';
  many jsonb := '[]'::jsonb;
  sweep_key text;
begin
  -- Fixtures --------------------------------------------------------------
  insert into auth.users (id, email, aud, role)
  values (alice, 'alice-att@test.invalid', 'authenticated', 'authenticated'),
         (carol, 'carol-att@test.invalid', 'authenticated', 'authenticated');
  insert into public.workspaces (name, owner_id) values ('A', alice) returning id into ws_a;
  insert into public.workspaces (name, owner_id) values ('B', carol) returning id into ws_b;
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws_a, 'general', 'public', alice) returning id into ch_gen;
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws_a, 'dev', 'public', alice) returning id into ch_dev;
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws_b, 'general', 'public', carol) returning id into ch_b;
  insert into public.agents (workspace_id, handle, display_name) values (ws_a, 'hermes', 'Hermes') returning id into ag_hermes;
  insert into public.agents (workspace_id, handle, display_name) values (ws_a, 'shot', 'Shot') returning id into ag_shot;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
  values (ws_a, ch_gen, 'agent', ag_hermes, 'post'), (ws_a, ch_gen, 'agent', ag_shot, 'post'), (ws_a, ch_dev, 'agent', ag_shot, 'post');
  insert into public.connectors (workspace_id, agent_id, mode, status) values (ws_a, ag_hermes, 'polling', 'connected') returning id into cn_hermes;
  insert into public.connectors (workspace_id, agent_id, mode, status) values (ws_a, ag_shot, 'polling', 'connected') returning id into cn_shot;
  insert into public.connector_credentials (connector_id, token_hash, token_prefix)
  values (cn_hermes, private.hub_sha256(tok_hermes), 'bdl_test'), (cn_shot, private.hub_sha256(tok_shot), 'bdl_test');

  -- Upload slots (bot), as the api function calls them ---------------------
  set local role service_role;
  checks := checks + 1;
  slot := public.hub_attachment_slot(tok_shot, ch_gen, null, '畫面 Screen Shot.PNG', 'image/png', 1234);
  if slot->>'path' !~ ('^' || ws_a || '/' || ch_gen || '/[0-9a-f-]{36}-screen-shot\.png$')
     or slot->>'name' <> '畫面 Screen Shot.PNG' or (slot->>'max_size')::bigint <> 10485760 then
    failures := failures || format('slot shape: %s', slot);
  end if;
  p_png := slot->>'path';
  p_mp4 := (public.hub_attachment_slot(tok_shot, ch_gen, null, 'demo.mp4', 'video/mp4', 40000000))->>'path';
  p_dev := (public.hub_attachment_slot(tok_shot, ch_dev, null, 'dev.png', 'image/png', 10))->>'path';
  p_big := (public.hub_attachment_slot(tok_shot, ch_gen, null, 'big.png', 'image/png', 10))->>'path';
  p_html := (public.hub_attachment_slot(tok_shot, ch_gen, null, 'x.png', 'image/png', 10))->>'path';
  p_pdf := (public.hub_attachment_slot(tok_shot, ch_gen, null, '報告.pdf', '', 2000))->>'path';
  p_zip := (public.hub_attachment_slot(tok_shot, ch_gen, null, 'src.zip', '', 3000))->>'path';
  p_none := (public.hub_attachment_slot(tok_shot, ch_gen, null, 'never.png', 'image/png', 10))->>'path';
  p_b := ws_b || '/' || ch_b || '/' || gen_random_uuid() || '-b.png';

  -- PDF, text and general files: the type each is stored as.
  for want, nm in select * from (values
      ('application/pdf|application/pdf', '報告.pdf'), ('|application/pdf', 'scan.PDF'),
      ('text/markdown|text/plain', 'notes.md'), ('video/mp2t|text/plain', 'index.ts'), ('|text/plain', 'data.csv'),
      ('text/html|text/plain', 'page.html'), ('image/svg+xml|text/plain', 'logo.svg'),
      ('text/plain; charset=utf-8|text/plain', 'readme'),
      ('application/zip|application/octet-stream', 'a.zip'), ('|application/octet-stream', 'noext'),
      ('application/vnd.openxmlformats-officedocument.wordprocessingml.document|application/octet-stream', '合約.docx'),
      ('image/png|image/png', 'x.html'),
      ('video/quicktime|video/quicktime', 'IMG_1.MOV'), ('|video/quicktime', 'IMG_2.MOV'), ('video/x-m4v|video/mp4', 'a.m4v'),
      ('video/3gpp|video/3gpp', 'a.3gp'), ('|video/x-matroska', 'a.mkv'), ('|video/mp4', 'a.mp4'),
      ('audio/x-m4a|audio/mp4', '錄音.m4a'), ('|audio/mpeg', 'a.mp3'), ('audio/x-wav|audio/wav', 'a.wav'), ('application/ogg|audio/ogg', 'a.ogg'),
      ('audio/webm; codecs=opus|audio/webm', 'voice.webm'), ('audio/flac|audio/flac', 'a.flac'),
      ('image/heif|image/heic', 'IMG_3.HEIC'), ('application/octet-stream|image/heic', 'IMG_4.HEIC'), ('|image/avif', 'a.avif'),
      ('image/bmp|image/bmp', 'a.bmp'), ('|image/jpeg', 'a.jpg'),
      ('video/x-msvideo|application/octet-stream', 'a.avi'), ('image/tiff|application/octet-stream', 'a.tif'),
      ('audio/x-evil|application/octet-stream', 'x'), ('image/svg+xml|text/plain', 'x.png')) v loop
    checks := checks + 1;
    slot := public.hub_attachment_slot(tok_shot, ch_gen, null, nm, split_part(want, '|', 1), 100);
    if slot->>'mime' <> split_part(want, '|', 2) or slot->>'name' <> nm
       or (slot->>'max_size')::bigint <> (case when slot->>'mime' in ('image/png', 'image/jpeg') then 10485760
                                                    when slot->>'mime' like 'video/%' then 52428800 else 26214400 end) then
      failures := failures || format('stored type of %s (%s): %s', nm, want, slot);
    end if;
  end loop;
  foreach nm in array array['setup.exe', 'Setup.EXE. ', 'app.apk', 'x.msi', 'a.pdf.scr', 'run.jar', E'invoice\u202Efdp.exe'] loop
    checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, 100)', tok_shot, ch_gen, nm, 'application/pdf'));
    if got <> '22023' then failures := failures || format('slot for %s: %s', nm, got); end if;
  end loop;
  checks := checks + 1; slot := public.hub_attachment_slot(tok_shot, ch_gen, null, E'a\u202Efdp.zip\n', '', 100);
  if slot->>'name' <> 'afdp.zip' then failures := failures || format('name not cleaned: %s', slot); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.pdf', 'application/pdf', 26214401));
  if got <> '22023' then failures := failures || format('slot PDF over 25 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.zip', '', 26214401));
  if got <> '22023' then failures := failures || format('slot zip over 25 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.png', 'image/png', 10485761));
  if got <> '22023' then failures := failures || format('slot image over 10 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.webm', 'video/webm', 52428801));
  if got <> '22023' then failures := failures || format('slot video over 50 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.mov', '', 52428801));
  if got <> '22023' then failures := failures || format('slot mov over 50 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, %s)', tok_shot, ch_gen, 'a.mp3', '', 26214401));
  if got <> '22023' then failures := failures || format('slot audio over 25 MB: %s', got); end if;
  -- Every type the hub may pick is one the bucket takes, and the other way round.
  checks := checks + 1;
  if exists (select 1 from storage.buckets b, unnest(b.allowed_mime_types) t where b.id = 'attachments'
             and (private.attachment_max_size(t) is null or private.attachment_type(t, 'x') <> t
                  or private.attachment_max_size(t) > b.file_size_limit)) then
    failures := failures || 'the bucket and attachment_type disagree'::text;
  end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, 100)', tok_hermes, ch_dev, 'a.png', 'image/png'));
  if got <> '42501' then failures := failures || format('slot in a channel the bot is not in: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, 100)', tok_hermes, ch_b, 'a.png', 'image/png'));
  if got <> '42501' then failures := failures || format('slot in another workspace: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, null, null, %L, %L, 100)', 'bdl_wrong', 'a.png', 'image/png'));
  if got <> '28000' then failures := failures || format('slot with a bad token: %s', got); end if;

  -- What Storage holds (metadata the way Storage writes it) ---------------
  reset role;
  insert into storage.objects (bucket_id, name, metadata) values
    ('attachments', p_png, '{"size": 1234, "mimetype": "image/png"}'),
    ('attachments', p_mp4, '{"size": 40000000, "mimetype": "video/mp4"}'),
    ('attachments', p_dev, '{"size": 10, "mimetype": "image/png"}'),
    ('attachments', p_big, '{"size": 10485761, "mimetype": "image/png"}'),
    ('attachments', p_html, '{"size": 10, "mimetype": "text/html"}'),
    ('attachments', p_pdf, '{"size": 2000, "mimetype": "application/pdf"}'),
    ('attachments', p_zip, '{"size": 3000, "mimetype": "application/octet-stream"}'),
    ('attachments', p_b, '{"size": 10, "mimetype": "image/png"}');

  -- Sending (bot) ---------------------------------------------------------
  set local role service_role;
  checks := checks + 1;
  res := public.hub_send_message(tok_shot, ch_gen, '截圖', 'k1', null, 'text',
    jsonb_build_array(jsonb_build_object('path', p_png, 'name', '畫面 Screen Shot.PNG', 'mime', 'image/png', 'size', 1234),
                      jsonb_build_object('path', p_mp4, 'extra', 'dropped')));
  if res->'attachments' <> jsonb_build_array(
       jsonb_build_object('path', p_png, 'name', '畫面 Screen Shot.PNG', 'mime', 'image/png', 'size', 1234),
       jsonb_build_object('path', p_mp4, 'name', 'demo.mp4', 'mime', 'video/mp4', 'size', 40000000)) then
    failures := failures || format('stored attachments: %s', res->'attachments');
  end if;
  msg_id := (res->>'message_id')::uuid;

  -- (rolled back, so the counts below stay as they are)
  checks := checks + 1;
  begin
    res := public.hub_send_message(tok_shot, ch_gen, '檔案', 'k-files', null, 'text',
      jsonb_build_array(jsonb_build_object('path', p_pdf, 'name', E'報\u202E告.pdf', 'mime', 'application/pdf', 'size', 2000),
                        jsonb_build_object('path', p_zip)));
    raise exception using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then
    if res->'attachments' <> jsonb_build_array(
         jsonb_build_object('path', p_pdf, 'name', '報告.pdf', 'mime', 'application/pdf', 'size', 2000),
         jsonb_build_object('path', p_zip, 'name', 'src.zip', 'mime', 'application/octet-stream', 'size', 3000)) then
      failures := failures || format('stored files: %s', res->'attachments');
    end if;
  when others then failures := failures || format('sending a PDF and a zip: %s %s', sqlstate, sqlerrm);
  end;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_zip, 'name', 'setup.exe'))));
  if got <> '22023' then failures := failures || format('file renamed to .exe in the message: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_b))));
  if got <> '42501' then failures := failures || format('path from another workspace: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_dev))));
  if got <> '42501' then failures := failures || format('path from another channel: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_none))));
  if got <> 'P0002' then failures := failures || format('object never uploaded: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_big))));
  if got <> '22023' then failures := failures || format('stored image over 10 MB: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_html))));
  if got <> '22023' then failures := failures || format('stored as text/html: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_png, 'mime', 'image/gif'))));
  if got <> '22023' then failures := failures || format('declared type differs: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', p_png, 'size', 999))));
  if got <> '22023' then failures := failures || format('declared size differs: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', jsonb_build_array(jsonb_build_object('path', ws_a || '/' || ch_gen || '/../' || ch_dev || '/x.png'))));
  if got <> '22023' then failures := failures || format('path with ..: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', '{"path": "x"}'));
  if got <> '22023' then failures := failures || format('attachments not a list: %s', got); end if;
  for n in 1..11 loop many := many || jsonb_build_array(jsonb_build_object('path', p_png)); end loop;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, 'x', many));
  if got <> '22023' then failures := failures || format('11 attachments: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null, %L)', tok_shot, ch_gen, ' ', jsonb_build_array(jsonb_build_object('path', p_png))));
  if got <> 'ok' then failures := failures || format('attachment without text refused: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, %L, null, null, null)', tok_shot, ch_gen, ' '));
  if got <> '22023' then failures := failures || format('empty message accepted: %s', got); end if;

  -- One transaction has one now(): date the bot's posts earlier so they count
  -- as "recent" for the next message.
  reset role;
  update public.messages set created_at = now() - interval '1 minute' where sender_agent_id = ag_shot;

  -- People (direct insert under RLS) and their upload slot -----------------
  perform set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated')::text, true);
  set local role authenticated;
  checks := checks + 1;
  begin
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments)
    values (ws_a, ch_gen, 'human', alice, '@hermes 看這張', jsonb_build_array(jsonb_build_object('path', p_png, 'name', 'mine.png')));
  exception when others then failures := failures || format('person attaching a file: %s %s', sqlstate, sqlerrm); end;
  checks := checks + 1; got := pg_temp.outcome(format(
    'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments) values (%L, %L, %L, %L, %L, %L)',
    ws_a, ch_gen, 'human', alice, 'x', jsonb_build_array(jsonb_build_object('path', p_b))));
  if got <> '42501' then failures := failures || format('person attaching another workspace''s file: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.attachment_slot_for_me(%L, %L, %L, 100)', ch_gen, 'a.webp', 'image/webp'));
  if got <> 'ok' then failures := failures || format('owner slot: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.attachment_slot_for_me(%L, %L, %L, 100)', ch_b, 'a.png', 'image/png'));
  if got <> '42501' then failures := failures || format('slot in someone else''s workspace: %s', got); end if;
  checks := checks + 1; select count(*) into n from storage.objects where bucket_id = 'attachments';
  if n <> 0 then failures := failures || format('signed-in person sees %s Storage rows directly', n); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, %L, null, %L, %L, 100)', tok_shot, ch_gen, 'a.png', 'image/png'));
  if got <> '42501' then failures := failures || format('person calling the bot slot: %s', got); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated', 'client_id', gen_random_uuid())::text, true);
  checks := checks + 1; got := pg_temp.outcome(format('select public.attachment_slot_for_me(%L, %L, %L, 100)', ch_gen, 'a.png', 'image/png'));
  if got <> '42501' then failures := failures || format('OAuth client slot: %s', got); end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- Reading ----------------------------------------------------------------
  set local role service_role;
  checks := checks + 1;
  poll := public.hub_poll(tok_hermes, 0, 10, true);
  ev := poll->'events'->0;
  ev_id := (ev->>'event_id')::bigint;
  -- The functions add files to hub_poll's messages by id.
  files := public.hub_message_attachments(array[(ev->'message'->>'id')::uuid]);
  if files->(ev->'message'->>'id')->0->>'name' is distinct from 'mine.png'
     or files->(ev->'message'->>'id')->0->>'path' is distinct from p_png then
    failures := failures || format('event message attachments: %s', files);
  end if;
  checks := checks + 1;
  files := public.hub_message_attachments(array(select (r->>'id')::uuid from jsonb_array_elements(ev->'recent') r));
  if not exists (select 1 from jsonb_each(files) f where jsonb_array_length(f.value) = 2) then
    failures := failures || format('recent attachments: %s from %s', files, ev->'recent');
  end if;
  checks := checks + 1; res := public.hub_event_attachments(tok_hermes, ev_id);
  if jsonb_array_length(res->'attachments') <> 1 then failures := failures || format('event attachments: %s', res); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_event_attachments(%L, %s)', tok_shot, ev_id));
  if got <> 'P0002' then failures := failures || format('another connector''s event attachments: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_attachment_slot(%L, null, %s, %L, %L, 100)', tok_shot, ev_id, 'a.png', 'image/png'));
  if got <> 'P0002' then failures := failures || format('slot for another connector''s event: %s', got); end if;
  checks := checks + 1; res := public.hub_attachment_slot(tok_hermes, null, ev_id, 'reply.gif', 'image/gif', 100);
  if res->>'channel_id' <> ch_gen::text then failures := failures || format('reply slot channel: %s', res); end if;
  checks := checks + 1; res := public.hub_bot_read(tok_hermes, ch_gen, 10);
  files := public.hub_message_attachments(array(select (r->>'id')::uuid from jsonb_array_elements(res) r));
  if not exists (select 1 from jsonb_each(files) f where jsonb_array_length(f.value) = 2) then
    failures := failures || format('read_channel attachments: %s', files);
  end if;
  checks := checks + 1;
  if exists (select 1 from jsonb_array_elements(res) r
             where files ? (r->>'id') and (select jsonb_array_length(m.attachments) from public.messages m where m.id = (r->>'id')::uuid) = 0) then
    failures := failures || format('message without files listed: %s', files);
  end if;
  checks := checks + 1; res := public.hub_bot_attachment(tok_hermes, p_mp4);
  if res->>'mime' <> 'video/mp4' then failures := failures || format('bot attachment: %s', res); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes, p_dev));
  if got <> '42501' then failures := failures || format('bot attachment from a channel it is not in: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes, p_big));
  if got <> 'P0002' then failures := failures || format('bot attachment never sent: %s', got); end if;

  -- Malformed ids are a bad request; well-formed ones that don't exist are
  -- answered as before.
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes,
    ws_a || '/' || repeat('-', 36) || '/' || gen_random_uuid() || '-x.png'));
  if got <> '22023' then failures := failures || format('channel id of dashes: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes,
    ws_a || '/' || repeat('a', 36) || '/' || gen_random_uuid() || '-x.png'));
  if got <> '22023' then failures := failures || format('channel id without dashes: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes,
    ws_a || '/' || gen_random_uuid() || '/' || gen_random_uuid() || '-x.png'));
  if got <> '42501' then failures := failures || format('channel that does not exist: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome(format('select public.hub_bot_attachment(%L, %L)', tok_hermes,
    ws_a || '/' || ch_gen || '/' || gen_random_uuid() || '-x.png'));
  if got <> 'P0002' then failures := failures || format('file that does not exist: %s', got); end if;

  -- Clean-up: only files over 24 hours old that are on no message ----------
  reset role;
  select s.decrypted_secret into sweep_key from vault.decrypted_secrets s where s.name = 'botdle_attachment_sweep_key';
  update storage.objects set created_at = now() - interval '25 hours' where bucket_id = 'attachments' and name in (p_png, p_big);
  update storage.objects set created_at = now() - interval '23 hours' where bucket_id = 'attachments' and name = p_html;
  set local role service_role;
  res := public.hub_attachment_orphans(sweep_key);
  checks := checks + 1; if not res ? p_big then failures := failures || 'old file on no message is not cleaned up'::text; end if;
  checks := checks + 1; if res ? p_png then failures := failures || 'old file on a message would be deleted'::text; end if;
  checks := checks + 1; if res ? p_html then failures := failures || 'file within 24 hours would be deleted'::text; end if;
  checks := checks + 1; got := pg_temp.outcome('select public.hub_attachment_orphans(''wrong'')');
  if got <> '28000' then failures := failures || format('clean-up with a wrong key: %s', got); end if;
  checks := checks + 1; got := pg_temp.outcome('select public.hub_attachment_orphans(null)');
  if got <> '28000' then failures := failures || format('clean-up without a key: %s', got); end if;

  -- A stored path outside the message's own folder (the trigger refuses it;
  -- forced in here with triggers off) is never handed out.
  reset role;
  checks := checks + 1;
  set local session_replication_role = replica;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, attachments)
  values (ws_a, ch_gen, 'human', alice, 'forced',
          jsonb_build_array(jsonb_build_object('path', p_b, 'name', 'b.png', 'mime', 'image/png', 'size', 10)))
  returning id into msg_id;
  set local session_replication_role = origin;
  set local role service_role;
  files := public.hub_message_attachments(array[msg_id]);
  if files <> '{}'::jsonb then failures := failures || format('path outside the message''s folder returned: %s', files); end if;

  -- Grants -----------------------------------------------------------------
  reset role;
  checks := checks + 1;
  if has_function_privilege('authenticated', 'public.hub_attachment_slot(text, uuid, bigint, text, text, bigint)', 'execute')
     or has_function_privilege('anon', 'public.hub_send_message(text, uuid, text, text, bigint, text, jsonb, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.attachment_slot_for_me(uuid, text, text, bigint)', 'execute')
     or has_function_privilege('authenticated', 'public.hub_bot_attachment(text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.hub_message_attachments(uuid[])', 'execute')
     or has_function_privilege('authenticated', 'public.hub_attachment_orphans(text)', 'execute') then
    failures := failures || 'hub attachment functions executable by anon/authenticated'::text;
  end if;
  checks := checks + 1;
  if not exists (select 1 from storage.buckets where id = 'attachments' and not public and file_size_limit = 52428800) then
    failures := failures || 'bucket missing or public'::text;
  end if;
  checks := checks + 1;
  if (select allowed_mime_types from storage.buckets where id = 'attachments') && array['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml'] then
    failures := failures || 'bucket takes a type that runs in a browser'::text;
  end if;
  checks := checks + 1; select count(*) into n from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'
    and ((coalesce(qual, '') || coalesce(with_check, '')) ilike '%attachments%'
         or (coalesce(qual, '') || coalesce(with_check, '')) not ilike '%bucket_id%');
  if n <> 0 then failures := failures || format('%s Storage policies could open the bucket', n); end if;

  if cardinality(failures) = 0 then
    raise exception 'ATTACHMENT TESTS PASSED: % checks', checks;
  else
    raise exception 'ATTACHMENT TESTS FAILED (% of % checks): %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
end
$test$;

rollback;
