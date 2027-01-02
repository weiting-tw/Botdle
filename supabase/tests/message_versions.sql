-- Checks for the message_versions migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
-- pg_temp.edit changes a message without asking whether it may be; hub_edit_message has checks of its own (edit_message.sql).
begin;
create temp table results (n serial, name text, ok boolean, detail text);

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want));
$$;
-- What one query gives as that database role, or the SQLSTATE. With a person: signed in as them.
create function pg_temp.as_role(p_role text, p_sql text, p_user uuid default null) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', p_role)::text end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into r;
  exception when others then
    r := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
-- 'ok', or the SQLSTATE and the constraint of a statement of the database owner.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare c text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics c = constraint_name;
  return concat_ws(' ', sqlstate, nullif(c, ''));
end;
$$;
-- A person says something, sent before everything that is said later.
create sequence pg_temp.said;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_reply uuid default null, p_root uuid default null, p_type text default 'text') returns uuid
language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, reply_to_id, thread_root_id, type, created_at)
  select c.workspace_id, c.id, 'human', p_user, p_body, p_reply, p_root, p_type::public.message_type,
         now() - interval '1 hour' + make_interval(secs => nextval('pg_temp.said'))
    from public.channels c where c.id = p_ch
  returning id;
$$;
-- The change itself, as hub_edit_message does it: what the message said goes to message_versions as it is kept, the new text in.
create function pg_temp.edit(p_msg uuid, p_body text) returns void language plpgsql as $$
declare k uuid := (select id from private.message_keys where active);
begin
  insert into private.message_versions (message_id, version, body, body_enc, body_key, mentioned_people, written_at)
  select id, version, body, body_enc, body_key, mentioned_people, coalesce(edited_at, created_at) from public.messages where id = p_msg;
  update public.messages
     set body = case when k is null then p_body else '' end,
         body_enc = case when k is not null then private.message_seal(p_body, k) end, body_key = k,
         mentioned_people = '[]', version = version + 1, edited_at = now()
   where id = p_msg;
end;
$$;
-- What a bot is handed now, all of it, called as the api does. Nothing when that fails.
create function pg_temp.events(p_tok text) returns jsonb language sql as $$
  select case when r like '[%' then r::jsonb else '[]' end
    from pg_temp.as_role('service_role', format('select public.hub_poll(%L, 0, 50, true)->''events''', p_tok)) r;
$$;
-- The same, and of it the event of one message.
create function pg_temp.event(p_tok text, p_msg uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(pg_temp.events(p_tok)) e
   where e->'message'->>'id' = p_msg::text;
$$;
-- The attempt and the text of an event, and the version the hub keeps for it.
create function pg_temp.got(p_tok text, p_msg uuid) returns text language plpgsql as $$
declare e jsonb := pg_temp.event(p_tok, p_msg);
begin
  return concat_ws('|', coalesce(e->>'attempt', 'nothing'), e->'message'->>'body',
    (select 'v' || d.handed_version from public.delivery_events d where d.id = (e->>'event_id')::bigint));
end;
$$;
-- The bot never said it got it, and its time is over.
create function pg_temp.lapse(p_msg uuid) returns void language sql as $$
  update public.delivery_events set leased_until = now() - interval '1 second', next_attempt_at = now() - interval '1 second',
         handed_at = now() - interval '5 minutes' where message_id = p_msg and attempt > 0;
$$;
-- What webhooks are sent of a message now: the attempt, the text, whether it was cut. One for each subscription.
create function pg_temp.claimed(p_msg uuid) returns text language sql as $$
  select string_agg(concat_ws('|', i->>'attempt', i->'data'->>'text', i->'data'->>'truncated'), ', ' order by i->>'subscription_id')
    from pg_temp.as_role('service_role', format('select public.hub_mcp_webhook_claim(%L, 50)',
           (select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'))) r
    cross join lateral jsonb_array_elements(case when r like '[%' then r::jsonb else '[]' end) i
   where i->'data'->>'message_id' = p_msg::text;
$$;
-- The versions kept with them.
create function pg_temp.sent(p_msg uuid) returns text language sql as $$
  select string_agg(w.version::text, ' ') from private.mcp_webhook_deliveries w join public.delivery_events d on d.id = w.event_id where d.message_id = p_msg;
$$;
create function pg_temp.due(p_msg uuid) returns void language sql as $$
  update private.mcp_webhook_deliveries set next_attempt_at = now() - interval '1 minute'
   where event_id in (select id from public.delivery_events where message_id = p_msg);
$$;
create function pg_temp.later(p_msg uuid) returns void language sql as $$
  update private.mcp_webhook_deliveries set next_attempt_at = now() + interval '1 hour'
   where event_id in (select id from public.delivery_events where message_id = p_msg);
$$;
-- A delivery, where it is stored and who locked it: any write or lock shows.
create function pg_temp.row_of(p_event bigint) returns text language sql as $$
  select concat_ws(' ', d.ctid, d.xmin, d.xmax, d::text) from public.delivery_events d where d.id = p_event;
$$;
-- A bot asks, on an event or in a channel. Returns the approval.
create function pg_temp.ask(p_tok text, p_ch uuid, p_event bigint default null) returns uuid language sql as $$
  select (pg_temp.as_role('service_role', format('select public.hub_request_approval(%L, null, %L, %L, ''May I?'', null, null, null)',
           p_tok, p_ch, p_event))::jsonb->>'approval_id')::uuid;
$$;
create function pg_temp.locked(p_approval uuid) returns text language sql as $$
  select coalesce(string_agg(private.message_text(m), ', ' order by m.created_at, m.id), 'nothing')
    from private.message_locks l join public.messages m on m.id = l.message_id where l.approval_id = p_approval;
$$;
create function pg_temp.event_id(p_msg uuid, p_agent uuid) returns bigint language sql as $$
  select id from public.delivery_events where message_id = p_msg and agent_id = p_agent;
$$;
create function pg_temp.set_state(p_msg uuid, p_state text) returns void language sql as $$
  update public.delivery_events set state = p_state::public.lifecycle_state where message_id = p_msg;
$$;
-- Everything a bot was given is answered, so that the next part starts clean.
create function pg_temp.settle(p_agent uuid) returns void language sql as $$
  update public.delivery_events set state = 'replied', handed_at = handed_at - interval '1 day' where agent_id = p_agent;
$$;
-- What a message said as of a version.
create function pg_temp.text_at(p_msg uuid, p_version int) returns text language sql as $$
  select private.message_text(private.message_at(m, p_version::smallint)) from public.messages m where id = p_msg;
$$;
create function pg_temp.texts(p_msg uuid) returns text language sql as $$
  select string_agg(pg_temp.text_at(p_msg, v), '|' order by v) from public.messages m, generate_series(1, m.version) v where m.id = p_msg;
$$;
create function pg_temp.counted(p_key uuid) returns bigint language sql as $$
  select messages from private.message_encryption_status() where key_id is not distinct from p_key;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; gen uuid; side uuid; one uuid; two uuid; t_one text; t_two text; t_hook text; hook uuid; echo uuid; room uuid;
  m uuid; m2 uuid; m3 uuid; root uuid; a uuid; b uuid; k1 uuid; k2 uuid; n bigint; ev jsonb; j jsonb; got text; tab text; who text;
  was public.messages;
  failed text;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'versions-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';   -- the built-in echo
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', 'Two', array[gen], '[]')->>'connect_code')->>'token';
  t_hook := public.hub_pair_token(public.hub_connect_create(u, ws, 'hook', 'Hook', array[gen], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into hook from public.agents where workspace_id = ws and handle = 'hook';
  perform public.hub_poll(t, 0, 50, true) from unnest(array[t_one, t_two, t_hook]) t;

  -- 1. Nothing is different yet ----------------------------------------------
  got := pg_temp.as_role('authenticated', format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
    values (%L, %L, ''human'', %L, ''@one hello'') returning id', ws, gen, u), u);
  m := got::uuid;
  perform pg_temp.want('a new message is version 1 and was never changed',
    (select concat_ws(' ', version, coalesce(edited_at::text, 'never')) from public.messages where id = m), '1 never');
  perform pg_temp.want('it keeps no earlier text', (select count(*)::text from private.message_versions where message_id = m), '0');
  foreach tab in array array['version', 'edited_at'] loop
    perform pg_temp.want(format('a person cannot send a message with %s', tab), pg_temp.as_role('authenticated', format(
      'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, %I) values (%L, %L, ''human'', %L, ''x'', default) returning id',
      tab, ws, gen, u), u), '42501');
  end loop;
  perform pg_temp.want('a person cannot change what they sent',
    pg_temp.as_role('authenticated', format('update public.messages set body = ''x'' where id = %L returning body', m), u), '42501');
  perform pg_temp.want('a person cannot change the version of it',
    pg_temp.as_role('authenticated', format('update public.messages set version = 2, edited_at = now() where id = %L returning body', m), u), '42501');
  perform pg_temp.want('a person cannot say which text a bot got',
    pg_temp.as_role('authenticated', format('update public.delivery_events set handed_version = 2 where message_id = %L returning id', m), u), '42501');
  perform public.hub_poll(t_one, 0, 50, true);
  got := format('select concat_ws('' '', m.version, coalesce(m.edited_at::text, ''never''), d.handed_version)
    from public.messages m join public.delivery_events d on d.message_id = m.id where m.id = %L', m);
  perform pg_temp.want('who is in the channel reads version, edited_at and handed_version', pg_temp.as_role('authenticated', got, u), '1 never 1');
  perform pg_temp.want('an outsider reads none of them', pg_temp.as_role('authenticated', got, x), null);
  foreach tab in array array['message_versions', 'message_locks', 'edit_settings'] loop
    foreach who in array array['anon', 'authenticated', 'service_role'] loop
      perform pg_temp.want(format('%s cannot read private.%s', who, tab),
        pg_temp.as_role(who, format('select count(*) from private.%I', tab), case when who = 'authenticated' then u end), '42501');
      perform pg_temp.want(format('%s has no right on private.%s', who, tab),
        has_table_privilege(who, 'private.' || tab, 'select, insert, update, delete, truncate, references, trigger')::text, 'false');
    end loop;
    perform pg_temp.want(format('row level security is on for private.%s', tab),
      (select relrowsecurity::text from pg_class where oid = ('private.' || tab)::regclass), 'true');
  end loop;
  foreach who in array array['anon', 'authenticated'] loop
    perform pg_temp.want(format('%s cannot call private.message_at', who),
      concat_ws(' ', has_function_privilege(who, 'private.message_at(public.messages, smallint)', 'execute')::text,
        pg_temp.as_role(who, 'select private.message_at(null::public.messages, 1::smallint)::text', case when who = 'authenticated' then u end)),
      'false 42501');
  end loop;
  perform pg_temp.want('changing messages is off, for 24 hours once on',
    (select string_agg(concat_ws(' ', enabled::text, time_limit, (since <= now())::text), ',') from private.edit_settings), 'false 24:00:00 true');
  perform pg_temp.want('there is only one row of settings', concat_ws(' ',
    pg_temp.outcome('insert into private.edit_settings (since) values (now())'), pg_temp.outcome('insert into private.edit_settings (one, since) values (false, now())')),
    '23505 edit_settings_pkey 23514 edit_settings_one_check');
  perform pg_temp.want('a time limit is more than nothing',
    pg_temp.outcome('update private.edit_settings set time_limit = ''0'''), '23514 edit_settings_time_limit_check');

  foreach got in array array['version = 2', 'edited_at = now()', 'version = 0, edited_at = now()'] loop
    perform pg_temp.want('a message cannot have only ' || got,
      pg_temp.outcome(format('update public.messages set %s where id = %L', got, m)), '23514 messages_version_check');
  end loop;
  got := format('update public.messages set body = '''', e2e = ''{"h": "h", "n": "n", "ct": "c", "s": "s"}'', version = %%s where id = %L', m);
  perform pg_temp.want('an end-to-end encrypted message as sent', pg_temp.outcome(format(got, '1')), 'ok');
  perform pg_temp.want('... is never another version', pg_temp.outcome(format(got, '2, edited_at = now()')), '23514 messages_version_check');
  perform pg_temp.want('an earlier text is not kept plain beside the encrypted one', pg_temp.outcome(format(
    'insert into private.message_versions (message_id, version, body, body_enc, written_at) values (%L, 9, ''x'', ''x'', now())', m)),
    '23514 message_versions_check');
  perform pg_temp.settle(one);

  -- 2. Which text hub_poll hands out --------------------------------------------
  m := pg_temp.say(gen, u, '@one @two first text');
  ev := pg_temp.event(t_one, m);
  perform pg_temp.want('the first hand-out notes version 1',
    (select handed_version::text from public.delivery_events where message_id = m and agent_id = one), '1');
  perform pg_temp.want('... and not for a bot that has not fetched it',
    (select coalesce(handed_version::text, 'none') from public.delivery_events where message_id = m and agent_id = two), 'none');
  perform pg_temp.want('an event has the fields it had', (select string_agg(key, ' ' order by key) from jsonb_object_keys(ev) key),
    'attempt channel channel_context event_id leased_until message origin reactions recent seq session_id you');
  perform pg_temp.want('the message of an event has the fields it had', (select string_agg(key, ' ' order by key) from jsonb_object_keys(ev->'message') key),
    'approval body created_at hop id reply_to reply_to_id sender task thread_root_id type');
  perform pg_temp.want('its body is a text', jsonb_typeof(ev->'message'->'body') || ' ' || (ev->'message'->>'body'), 'string @one @two first text');
  select * into was from public.messages where id = m;
  perform pg_temp.edit(m, '@one @two second text');
  perform pg_temp.lapse(m);
  perform pg_temp.want('handed out again after a change it is the same text', pg_temp.got(t_one, m), '2|@one @two first text|v1');
  perform pg_temp.want('a second bot first asks after the change and gets the new text', pg_temp.got(t_two, m), '1|@one @two second text|v2');
  perform pg_temp.edit(m, '@one @two third text');
  perform pg_temp.lapse(m);
  perform pg_temp.want('after two changes still the first text', pg_temp.got(t_one, m), '3|@one @two first text|v1');
  perform pg_temp.want('and for the second bot the one in between', pg_temp.got(t_two, m), '2|@one @two second text|v2');

  perform pg_temp.want('message_at finds every version', pg_temp.texts(m), '@one @two first text|@one @two second text|@one @two third text');
  perform pg_temp.want('message_at finds a version newer than the row it is given',
    (select concat_ws(' ', (r).body, (r).version) from private.message_at(was, 3::smallint) r), '@one @two third text 3');
  perform pg_temp.want('message_at with no version is the message itself', pg_temp.text_at(m, null), '@one @two third text');
  update private.message_versions set mentioned_people = '[{"was": 1}]', written_at = now() - interval '9 minutes' where message_id = m;
  perform pg_temp.want('message_at takes the names and the time of that version', (select string_agg(concat_ws(' ', r.version, r.mentioned_people,
      case when r.edited_at is null then 'as sent' when r.edited_at = now() - interval '9 minutes' then 'then' else 'now' end), ', ' order by r.version)
    from public.messages y, generate_series(1, 3) v, private.message_at(y, v::smallint) r where y.id = m),
    '1 [{"was": 1}] as sent, 2 [{"was": 1}] then, 3 [] now');

  m2 := pg_temp.say(gen, u, '@one next');
  delete from private.message_versions where message_id = m;
  perform pg_temp.lapse(m);
  select string_agg(e->'message'->>'body', ', ' order by (e->>'seq')::bigint) into got from jsonb_array_elements(pg_temp.events(t_one)) e;
  perform pg_temp.want('a version that is gone does not hold up the other events, and no other text stands in for it', got,
    '（這則訊息原本的內容找不到了，請到頻道看現在的內容。The text this was sent with is gone: read the channel for what it says now.）, @one next');

  m := pg_temp.say(gen, u, '@one typo');
  perform pg_temp.edit(m, '@one fixed');
  perform pg_temp.want('changed before it is handed out, a bot gets the new text', pg_temp.got(t_one, m), '1|@one fixed|v2');
  perform pg_temp.edit(m, '@one fixed twice');
  perform pg_temp.lapse(m);
  perform pg_temp.want('... and that one again', pg_temp.got(t_one, m), '2|@one fixed|v2');
  perform pg_temp.settle(one); perform pg_temp.settle(two);

  m := pg_temp.say(gen, u, '@one do this', null, null, 'task_request');
  perform pg_temp.want('a task is handed out as it was', pg_temp.got(t_one, m), '1|@one do this|v1');
  perform pg_temp.edit(m, '@one do that');
  perform public.hub_reassign_task(u, (select id from public.task_assignments where message_id = m and agent_id = one), two, null);
  got := '（任務改派：這件事原本交給 ＠one，現在由你負責，請處理並回覆結果。）' || chr(10) || '@one do that|v2';
  perform pg_temp.want('the bot a task is given to next gets the text it has now', pg_temp.got(t_two, m), '1|' || got);
  perform pg_temp.edit(m, '@one do neither');
  perform pg_temp.lapse(m);
  perform pg_temp.want('... and again the same, with the line above it', pg_temp.got(t_two, m), '2|' || got);
  perform pg_temp.settle(one); perform pg_temp.settle(two);

  -- The built-in echo bot, which reads the text by itself.
  insert into public.channels (workspace_id, name, created_by) values (ws, 'echo-room', u) returning id into room;
  select c.agent_id, v.decrypted_secret into echo, got from private.hosted_connectors h join public.connectors c on c.id = h.connector_id
    join vault.decrypted_secrets v on v.id = h.secret_id where c.workspace_id = ws;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, room, 'agent', echo, 'post') on conflict do nothing;
  m := pg_temp.say(room, u, '@echo old words');
  perform public.hub_poll(got, 0, 50, true);
  perform pg_temp.edit(m, '@echo new words');
  perform pg_temp.lapse(m);
  m2 := pg_temp.say(room, u, '@echo typo');
  perform pg_temp.edit(m2, '@echo fixed');
  perform private.hosted_echo_run();
  perform pg_temp.want('the echo bot answers with the text it was handed', (select string_agg(split_part(y.body, ': ', 2), ', ' order by q.created_at)
    from public.messages y join public.messages q on q.id = y.reply_to_id where y.reply_to_id in (m, m2)), '＠echo old words, ＠echo fixed');

  -- 3. What a webhook is sent --------------------------------------------------------
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  select 'sub_versions', c.id, 'mention.created', '{}', 'https://hook.example.test/in', vault.create_secret('whsec_test', 'versions-test'), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = hook;
  m := pg_temp.say(gen, u, '@hook ' || repeat('old ', 100));
  m2 := pg_temp.say(gen, u, '@hook typo');
  m3 := pg_temp.say(gen, u, '@hook fetched first');
  perform pg_temp.edit(m2, '@hook fixed');
  perform pg_temp.later(m2), pg_temp.later(m3);
  who := pg_temp.row_of(pg_temp.event_id(m, hook));
  perform pg_temp.want('a webhook is sent the start of the text', pg_temp.claimed(m), '1|' || left('@hook ' || repeat('old ', 100), 280) || '|true');
  perform pg_temp.want('... and version 1 is noted with the webhook', pg_temp.sent(m), '1');
  perform pg_temp.want('... and the delivery is not touched, nor locked', pg_temp.row_of(pg_temp.event_id(m, hook)), who);
  perform pg_temp.edit(m, '@hook new');
  perform pg_temp.due(m);
  perform pg_temp.want('a webhook sent again after a change has the same text', pg_temp.claimed(m),
    '2|' || left('@hook ' || repeat('old ', 100), 280) || '|true');
  perform pg_temp.want('the bot then fetches the whole of what the webhook was sent', pg_temp.got(t_hook, m), '1|@hook ' || repeat('old ', 100) || '|v1');
  perform pg_temp.due(m2);
  perform pg_temp.want('changed before any hand-out, a webhook is sent the new text', pg_temp.claimed(m2) || ' ' || pg_temp.sent(m2), '1|@hook fixed|false 2');
  -- m3 was fetched above, with m. Its webhook comes after that and a change.
  perform pg_temp.edit(m3, '@hook changed');
  perform pg_temp.due(m3);
  perform pg_temp.want('a webhook after the bot fetched it has the text the bot has', pg_temp.claimed(m3) || ' ' || pg_temp.sent(m3), '1|@hook fetched first|false 1');
  m := pg_temp.say(gen, u, '@hook not allowed');
  update private.mcp_webhook_deliveries set attempt = 5 where event_id = pg_temp.event_id(m, hook);
  perform pg_temp.want('a webhook that is given up is sent nothing and notes nothing', concat_ws(' ', coalesce(pg_temp.claimed(m), 'nothing'), coalesce(pg_temp.sent(m), 'none')), 'nothing none');

  -- Two subscriptions for one event: all channels, and this one.
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, channel_id, url, secret_id, verified_at, expires_at)
  select 'sub_versions_2', c.id, 'mention.created', '{}', gen, 'https://hook.example.test/two', vault.create_secret('whsec_test2', 'versions-test-2'), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = hook;
  m := pg_temp.say(gen, u, '@hook for both');
  perform pg_temp.want('two subscriptions are each sent it, once', pg_temp.claimed(m) || ' ' || pg_temp.sent(m), '1|@hook for both|false, 1|@hook for both|false 1 1');
  perform pg_temp.edit(m, '@hook for both, changed');
  perform pg_temp.due(m);
  perform pg_temp.want('... and each once when tried again, the same text', pg_temp.claimed(m) || ' ' || pg_temp.sent(m), '2|@hook for both|false, 2|@hook for both|false 1 1');
  m := pg_temp.say(gen, u, '@hook fetched, then both');
  perform public.hub_poll(t_hook, 0, 50, true);
  perform pg_temp.edit(m, '@hook fetched, changed');
  perform pg_temp.want('the same when the bot fetched it first', pg_temp.claimed(m) || ' ' || pg_temp.sent(m), '1|@hook fetched, then both|false, 1|@hook fetched, then both|false 1 1');
  perform pg_temp.due(m);
  perform pg_temp.want('... and when that is tried again', pg_temp.claimed(m) || ' ' || pg_temp.sent(m), '2|@hook fetched, then both|false, 2|@hook fetched, then both|false 1 1');
  m := pg_temp.say(gen, u, '@hook one after the other');
  update private.mcp_webhook_deliveries set next_attempt_at = now() + interval '1 hour' where event_id = pg_temp.event_id(m, hook) and subscription_id = 'sub_versions_2';
  perform pg_temp.claimed(m);
  perform pg_temp.edit(m, '@hook one after the other, changed');
  perform pg_temp.later(m);
  update private.mcp_webhook_deliveries set next_attempt_at = now() where event_id = pg_temp.event_id(m, hook) and subscription_id = 'sub_versions_2';
  perform pg_temp.want('the second one, sent after a change, has the text of the first', pg_temp.claimed(m) || ' ' || pg_temp.sent(m), '1|@hook one after the other|false 1 1');
  delete from private.mcp_subscriptions where id = 'sub_versions_2';
  perform pg_temp.settle(hook);

  -- 4. What an approval rests on -----------------------------------------------------
  update private.edit_settings set since = now() - interval '2 hours';   -- before all that is said here
  delete from public.tasks where workspace_id = ws;   -- what the bots still have to do from above is locked too
  m := pg_temp.say(gen, u, '@one delete the old site');
  perform public.hub_poll(t_one, 0, 50, true);
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('what the request answers is locked', pg_temp.locked(a), '@one delete the old site');
  perform pg_temp.settle(one);
  perform pg_temp.want('the lock stays when the bot has answered', pg_temp.locked(a), '@one delete the old site');
  perform public.hub_decide_approval(u, a, 'approved', null);
  perform pg_temp.want('the lock stays once it is approved', (select status::text from public.approvals where id = a) || ' ' || pg_temp.locked(a), 'approved @one delete the old site');
  perform public.hub_poll(t_one, 0, 50, true);
  perform pg_temp.settle(one);

  -- Person -> one -> two, and two asks, once it has answered: all that leads to the person is what the request names.
  -- What one wrote is no person's.
  m := pg_temp.say(gen, u, '@one ask the other bot');
  perform public.hub_poll(t_one, 0, 50, true);
  m2 := (public.hub_send_message(t_one, null, '@two please do it', 'versions:1', pg_temp.event_id(m, one), 'text')->>'message_id')::uuid;
  perform public.hub_poll(t_two, 0, 50, true);
  perform pg_temp.settle(two);
  b := pg_temp.ask(t_two, null, pg_temp.event_id(m2, two));
  perform pg_temp.want('what a person said is locked through the bots between, and only that', pg_temp.locked(b), '@one ask the other bot');
  perform public.hub_cancel_approval(t_two, null, b);
  perform pg_temp.want('the lock stays once it is cancelled', (select status::text from public.approvals where id = b) || ' ' || pg_temp.locked(b), 'cancelled @one ask the other bot');
  perform pg_temp.settle(one); perform pg_temp.settle(two);

  root := pg_temp.say(gen, u, 'the thread is about this');
  perform pg_temp.say(gen, u, 'an aside in it', null, root);
  m2 := pg_temp.say(gen, u, 'the plan', null, root);
  m := pg_temp.say(gen, u, '@one go ahead', m2, root);
  perform public.hub_poll(t_one, 0, 50, true);
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('in a thread: what it answers, what that answers, and the start of the thread',
    pg_temp.locked(a), 'the thread is about this, the plan, @one go ahead');
  perform pg_temp.settle(one);

  -- A request on one event, while the bot has others.
  perform pg_temp.say(gen, u, '@one answered');
  perform pg_temp.say(side, u, '@one in another channel');
  m2 := pg_temp.say(gen, u, '@one at work on');
  m3 := pg_temp.say(gen, u, '@one timed out');
  root := pg_temp.say(gen, u, '@one went wrong');
  perform pg_temp.say(gen, u, '@two of the other bot');
  m := pg_temp.say(gen, u, '@one asked about');
  perform public.hub_poll(t_one, 0, 50, true);
  perform public.hub_poll(t_two, 0, 50, true);
  perform pg_temp.set_state(id, 'replied') from public.messages where channel_id = gen and body = '@one answered';
  perform pg_temp.set_state(m2, 'processing');
  perform pg_temp.set_state(m3, 'timeout');
  perform pg_temp.set_state(root, 'failed');
  perform pg_temp.say(gen, u, '@one not handed out');
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('with it all the bot has here and has not answered: none answered, failed, not handed out, of another channel or bot',
    pg_temp.locked(a), '@one at work on, @one timed out, @one asked about');
  b := pg_temp.ask(t_two, gen);
  perform pg_temp.want('the other bot''s request locks what that bot has', pg_temp.locked(b), '@two of the other bot');

  -- On an event that is answered, when a later one is too.
  perform pg_temp.settle(one);
  update public.delivery_events set handed_at = now() where message_id = m2 and agent_id = one;
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('a request that names its message does not lock the last one handed out', pg_temp.locked(a), '@one asked about');
  a := pg_temp.ask(t_one, gen);
  perform pg_temp.want('a request that names none locks the last one handed out here, answered or not', pg_temp.locked(a), '@one at work on');

  -- Only the webhook had it: that is handed out too.
  delete from public.delivery_events where agent_id = hook;   -- what it was given before
  m := pg_temp.say(gen, u, '@hook by webhook only');
  perform pg_temp.say(gen, u, '@hook not sent');
  update private.mcp_webhook_deliveries set next_attempt_at = now() + interval '1 hour' where event_id <> pg_temp.event_id(m, hook);
  perform pg_temp.claimed(m);
  a := pg_temp.ask(t_hook, gen);
  perform pg_temp.want('what only a webhook was sent is locked as well', pg_temp.locked(a), '@hook by webhook only');
  m2 := pg_temp.say(gen, u, '@hook polled before');
  update private.mcp_webhook_deliveries set next_attempt_at = now() + interval '1 hour' where event_id = pg_temp.event_id(m2, hook);
  update public.delivery_events set state = 'replied', attempt = 1, handed_version = 1, handed_at = now() - interval '1 day'
   where id = pg_temp.event_id(m2, hook);
  perform pg_temp.set_state(m, 'replied');
  a := pg_temp.ask(t_hook, gen);
  perform pg_temp.want('the last one handed out may be one that only a webhook was sent', pg_temp.locked(a), '@hook by webhook only');

  -- A task from the list has no delivery.
  m := pg_temp.say(gen, u, 'tidy the folder');
  j := public.hub_task_add(u, m, null);
  a := pg_temp.ask(t_two, gen);
  perform pg_temp.want('a task that nobody took locks nothing', (position('tidy' in pg_temp.locked(a)))::text, '0');
  perform public.hub_task_claim(t_two, (j->>'task_id')::uuid);
  a := pg_temp.ask(t_two, gen);
  perform pg_temp.want('the message of a task the bot took is locked', (position('tidy the folder' in pg_temp.locked(a)) > 0)::text, 'true');
  a := pg_temp.ask(t_one, gen);
  perform pg_temp.want('but not for another bot', (position('tidy' in pg_temp.locked(a)))::text, '0');
  perform public.hub_task_delete(u, (j->>'task_id')::uuid);
  delete from public.approvals where requested_by_agent_id = two and id <> b;

  -- Nothing from before the migration can change, so none of it is locked.
  perform pg_temp.settle(one);
  root := pg_temp.say(gen, u, 'before');
  m := pg_temp.say(gen, u, '@one right then', root);
  m2 := pg_temp.say(gen, u, '@one afterwards');
  perform public.hub_poll(t_one, 0, 50, true);
  update private.edit_settings set since = (select created_at from public.messages where id = m);
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('only what was sent since the migration is locked', pg_temp.locked(a), '@one right then, @one afterwards');
  update public.delivery_events set created_at = (select since - interval '1 second' from private.edit_settings) where message_id = m2;
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('a delivery from before it does not count as handed out', pg_temp.locked(a), '@one right then');
  update private.edit_settings set since = now() - interval '2 hours';
  a := pg_temp.ask(t_one, null, pg_temp.event_id(m, one));
  perform pg_temp.want('the same request when all of it came later', pg_temp.locked(a), 'before, @one right then, @one afterwards');
  perform pg_temp.settle(one);

  a := (public.hub_request_approval(null, u, gen, null, 'I ask myself', null, null, null)->>'approval_id')::uuid;
  perform pg_temp.want('a request of a person locks nothing', (a is not null)::text || ' ' || pg_temp.locked(a), 'true nothing');

  -- b has one lock, on one message.
  select message_id into m from private.message_locks where approval_id = b;
  a := pg_temp.ask(t_two, gen);
  perform pg_temp.want('two requests lock the same message, each for itself',
    (select count(*)::text from private.message_locks where message_id = m), '2');
  delete from public.approvals where id = a;
  perform pg_temp.want('a lock goes with its request, and only that one',
    (select string_agg(approval_id::text, ',') from private.message_locks where message_id = m), b::text);
  perform pg_temp.edit(m, 'changed');
  delete from public.messages where id = m;
  perform pg_temp.want('locks and earlier texts go with the message', concat_ws(' ', (select count(*) from private.message_locks where message_id = m),
    (select count(*) from private.message_versions where message_id = m), (select count(*) from public.approvals where id = b)), '0 0 1');
  perform pg_temp.settle(a_) from unnest(array[one, two, hook]) a_;

  -- 5. Keys -----------------------------------------------------------------------------
  m := pg_temp.say(gen, u, '@one plain once');
  perform public.hub_poll(t_one, 0, 50, true);
  select key_id into k1 from private.message_key_new();
  perform private.message_key_use(k1);
  n := pg_temp.counted(null);
  perform pg_temp.edit(m, '@one sealed since');
  perform pg_temp.want('an earlier text that is plain counts as plain', (pg_temp.counted(null) - n)::text, '0');
  m2 := pg_temp.say(gen, u, '@one Launch-Code-7F');
  perform public.hub_poll(t_one, 0, 50, true);
  perform pg_temp.edit(m2, '@one no code');
  perform pg_temp.want('an encrypted text is kept encrypted', (select concat_ws(' ', body = '', body_key = k1,
      position(convert_to('Launch-Code-7F', 'UTF8') in body_enc)) from private.message_versions where message_id = m2), 't t 0');
  perform pg_temp.want('the key counts messages and earlier texts', pg_temp.counted(k1)::text, '3');
  perform pg_temp.lapse(m); perform pg_temp.lapse(m2);
  ev := pg_temp.events(t_one);
  perform pg_temp.want('with a key in use a bot is handed the same text again', (select string_agg(e->'message'->>'body', ', ' order by (e->>'seq')::bigint)
    from jsonb_array_elements(ev) e where e->'message'->>'id' in (m::text, m2::text)), '@one plain once, @one Launch-Code-7F');

  select key_id into k2 from private.message_key_new();
  perform private.message_key_use(k2);
  perform pg_temp.edit(m2, '@one under the next key');
  perform pg_temp.want('three texts, two keys', pg_temp.texts(m2), '@one Launch-Code-7F|@one no code|@one under the next key');
  while exists (select 1 from public.messages where body_key = k1) loop perform private.messages_seal(); end loop;
  perform pg_temp.want('a key that only earlier texts need is counted', pg_temp.counted(k1)::text, '2');
  perform pg_temp.want('... and cannot be dropped', pg_temp.outcome(format('select private.message_key_drop(%L)', k1)), '55000');
  perform pg_temp.want('every text while they have different keys', pg_temp.texts(m) || ', ' || pg_temp.texts(m2),
    '@one plain once|@one sealed since, @one Launch-Code-7F|@one no code|@one under the next key');
  loop
    n := (select count(*) from private.message_versions where body_key is distinct from k2);
    exit when private.messages_seal(1) = 0;
    -- One at a time, once it is the earlier texts' turn.
    if n > (select count(*) from private.message_versions where body_key is distinct from k2) + 1 then failed := 'more than one'; end if;
  end loop;
  perform pg_temp.want('messages_seal takes earlier texts along, no more than asked', coalesce(failed, 'one at a time') || ' ' ||
    (select count(*) from private.message_versions where body <> '' or body_key is distinct from k2), 'one at a time 0');
  perform pg_temp.want('nothing counts as plain then', pg_temp.counted(null)::text, '0');
  perform pg_temp.want('nothing needs the old key, and it can be dropped',
    pg_temp.counted(k1) || ' ' || pg_temp.outcome(format('select private.message_key_drop(%L)', k1)), '0 ok');
  perform pg_temp.want('every text with the new key', pg_temp.texts(m) || ', ' || pg_temp.texts(m2),
    '@one plain once|@one sealed since, @one Launch-Code-7F|@one no code|@one under the next key');
  perform pg_temp.lapse(m2);
  perform pg_temp.want('a bot is handed the same text with the new key', pg_temp.got(t_one, m2), '3|@one Launch-Code-7F|v1');

  perform private.message_key_stop();
  loop exit when private.messages_unseal() = 0; end loop;
  perform pg_temp.want('messages_unseal leaves no earlier text encrypted',
    (select count(*) || ' ' || pg_temp.counted(k2) from private.message_versions where body_key is not null or body_enc is not null), '0 0');
  perform pg_temp.want('every text plain again', pg_temp.texts(m) || ', ' || (select string_agg(body, '|' order by version) from private.message_versions where message_id = m2),
    '@one plain once|@one sealed since, @one Launch-Code-7F|@one no code');

  select string_agg(format('%s (%s)', r.name, r.detail), E'\n  ' order by r.n) into failed from results r where not r.ok;
  if failed is not null then
    raise exception E'MESSAGE VERSIONS: % of % checks failed:\n  %', (select count(*) from results where not ok), (select count(*) from results), failed;
  end if;
  raise notice 'MESSAGE VERSIONS: all % checks passed', (select count(*) from results);
end;
$test$;
rollback;
