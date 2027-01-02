-- Checks for the edit_message migration: who can change what a message says, when not, and what stays as it was.
-- Run as the database owner on a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;
set local client_min_messages = error;   -- each message to a webhook, and a version that is gone, warn
create temp table results (n serial, name text, ok boolean, detail text);

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want));
$$;
-- What one query gives, or the SQLSTATE and the word before the colon; the whole of it for what is not found.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare r text;
begin
  execute p_sql into r;
  return r;
exception when others then
  return concat_ws(' ', sqlstate, case when sqlerrm ~ '^[a-z0-9_]+:' then split_part(sqlerrm, ':', 1) when sqlstate = 'P0002' then sqlerrm end);
end;
$$;

update private.dm_settings set enabled = true;

-- People, each signed in.
create temp table who (name text primary key, id uuid not null, login uuid not null);
create function pg_temp.u(p_name text) returns uuid language sql stable as $$ select id from who where name = p_name $$;
create function pg_temp.person(p_name text) returns uuid language plpgsql as $$
declare u uuid := gen_random_uuid(); s uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role) values (u, 'edit-' || u || '@example.test', 'authenticated', 'authenticated');
  insert into auth.sessions (id, user_id, created_at, updated_at) values (s, u, now(), now());
  insert into who values (p_name, u, s);
  return u;
end;
$$;
-- What a query gives as that role; with a person, as their page asks it. p_claims: what is different in their token.
create function pg_temp.as_role(p_role text, p_sql text, p_name text default null, p_claims jsonb default '{}') returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', coalesce((select (jsonb_build_object('sub', id, 'role', p_role, 'session_id', login) || p_claims)::text
    from who where name = p_name), ''), true);
  execute format('set local role %I', p_role);
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;

-- Somebody says something, by default a minute ago, one after the other. The triggers of a new message see it.
create sequence pg_temp.said;
create function pg_temp.say(p_ch uuid, p_name text, p_body text, p_type text default 'text', p_at timestamptz default null) returns uuid
language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type, created_at)
  select c.workspace_id, c.id, 'human', pg_temp.u(p_name), p_body, p_type::public.message_type,
         coalesce(p_at, now() - interval '1 minute' + make_interval(secs => nextval('pg_temp.said') / 1000.0))
    from public.channels c where c.id = p_ch
  returning id;
$$;
-- The change, as the api asks for it: what it says now, as {"version", "edited_at"}, or why not. Without a version: the one it has.
create function pg_temp.ask_edit(p_name text, p_msg uuid, p_text text, p_version int default null) returns text language sql as $$
  select pg_temp.as_role('service_role', format('select public.hub_edit_message(%L, %L, %L, %s)', pg_temp.u(p_name), p_msg, p_text,
    coalesce(p_version, (select version from public.messages where id = p_msg), 1)));
$$;
create function pg_temp.edit(p_name text, p_msg uuid, p_text text, p_version int default null) returns text language sql as $$
  select case when r like '{%' then 'v' || (r::jsonb->>'version') else r end from pg_temp.ask_edit(p_name, p_msg, p_text, p_version) r;
$$;
-- All there is of a message: its row, its earlier texts, and what is in the log of the workspace.
create function pg_temp.all_of(p_msg uuid) returns text language sql as $$
  select concat_ws(' ', (select m::text from public.messages m where id = p_msg),
    (select string_agg(v::text, ' ' order by version) from private.message_versions v where message_id = p_msg),
    (select count(*) from public.audit_log where target_id = p_msg::text));
$$;
-- Refused, and nothing is any different.
create function pg_temp.refused(p_what text, p_name text, p_msg uuid, p_text text, p_want text, p_version int default null) returns void
language plpgsql as $$
declare was text := pg_temp.all_of(p_msg); got text := pg_temp.edit(p_name, p_msg, p_text, p_version);
begin
  perform pg_temp.want(p_what, got || case when pg_temp.all_of(p_msg) is distinct from was then ', and it was changed' else '' end, p_want);
end;
$$;
-- What it says, and each place where it calls somebody: who, and the words that stand there.
create function pg_temp.says(p_msg uuid) returns text language sql as $$
  select private.message_text(m) || ' | ' || coalesce((select string_agg(w.name || '=' || substr(private.message_text(m), (e->>'at')::int + 1, (e->>'len')::int), ' ' order by n)
    from jsonb_array_elements(m.mentioned_people) with ordinality x (e, n) left join who w on w.id::text = e->>'id'), 'nobody')
    from public.messages m where m.id = p_msg;
$$;
-- The changes of the last minute are longer ago.
create function pg_temp.calm() returns void language sql as $$
  update public.messages set edited_at = edited_at - interval '61 seconds' where version > 1;
  update private.message_versions set written_at = written_at - interval '61 seconds';
$$;
-- What the page reads of these messages.
create function pg_temp.edits(p_name text, p_ids uuid[], p_what text default 'concat_ws('' '', e.version, e.edited_at is not null, e.blocked, e.until - m.created_at)') returns text language sql as $$
  select pg_temp.as_role('authenticated', format('select string_agg(%s, '', '' order by m.created_at) from public.message_edits(%L) e join public.messages m on m.id = e.message_id', p_what, p_ids), p_name);
$$;
create function pg_temp.versions(p_name text, p_msg uuid) returns text language sql as $$
  select pg_temp.as_role('authenticated', format('select string_agg(version || '' '' || body, ''; '') from public.message_versions(%L)', p_msg), p_name);
$$;

-- What a bot is handed of a message now: the attempt, the text, and the version the hub keeps for it.
create function pg_temp.got(p_tok text, p_msg uuid) returns text language plpgsql as $$
declare e jsonb;
begin
  select x into e from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') x where x->'message'->>'id' = p_msg::text;
  return concat_ws('|', coalesce(e->>'attempt', 'nothing'), e->'message'->>'body',
    (select 'v' || d.handed_version from public.delivery_events d where d.id = (e->>'event_id')::bigint));
end;
$$;
create function pg_temp.lapse(p_msg uuid) returns void language sql as $$
  update public.delivery_events set leased_until = now() - interval '1 second', next_attempt_at = now() - interval '1 second',
         handed_at = now() - interval '5 minutes' where message_id = p_msg and attempt > 0;
  update private.mcp_webhook_deliveries set next_attempt_at = now() - interval '1 minute'
   where event_id in (select id from public.delivery_events where message_id = p_msg);
$$;
create function pg_temp.claimed(p_msg uuid) returns text language sql as $$
  select string_agg(concat_ws('|', i->>'attempt', i->'data'->>'text'), ', ')
    from public.hub_mcp_webhook_claim((select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'), 50) r
    cross join lateral jsonb_array_elements(r) i where i->'data'->>'message_id' = p_msg::text;
$$;
-- What sending a message can set off. Nothing of it may move when one is changed.
create function pg_temp.set_off() returns text language sql as $$
  select concat_ws(' ', (select count(*) from public.delivery_events), (select count(*) from public.message_state_log),
    (select count(*) from private.push_deliveries), (select count(*) from private.mcp_webhook_deliveries), (select count(*) from public.messages),
    (select count(*) from net.http_request_queue), (select sum(last_event_seq) from public.connectors),
    (select md5(string_agg(d::text, ' ' order by id)) from public.delivery_events d));
$$;

do $test$
declare
  ws uuid; gen uuid; side uuid; dm uuid; locked uuid; t_one text; t_two text; t_hook text; one uuid; two uuid; hook uuid;
  m uuid; m2 uuid; m3 uuid; a uuid; k1 uuid; k2 uuid; k3 uuid; ids uuid[]; j jsonb;
  got text; was text; fn text; role_ text; n int; t0 timestamptz; failed text;
  was_row public.messages;
begin
  perform pg_temp.person(p) from unnest(array['owner', 'admin', 'amy', 'bob', 'carol', 'dan', 'out']) p;
  ws := (public.hub_bootstrap(pg_temp.u('owner'))->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(pg_temp.u('out'));
  insert into public.workspace_members (workspace_id, user_id, role, display_name)
  select ws, pg_temp.u(x), case x when 'admin' then 'admin' else 'member' end::public.workspace_role, initcap(x) from unnest(array['admin', 'amy', 'bob', 'carol', 'dan']) x;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen;   -- the built-in echo, and who is in it by default
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', pg_temp.u('owner')) returning id into side;
  -- amy writes, bob too, carol only reads; dan is in the workspace, not in the channel.
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select ws, gen, 'human', pg_temp.u(x), case x when 'carol' then 'read' else 'post' end::public.channel_permission from unnest(array['amy', 'bob', 'carol']) x;
  t_one := public.hub_pair_token(public.hub_connect_create(pg_temp.u('owner'), ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(pg_temp.u('owner'), ws, 'two', 'Two', array[gen], '[]')->>'connect_code')->>'token';
  t_hook := public.hub_pair_token(public.hub_connect_create(pg_temp.u('owner'), ws, 'hook', 'Hook', array[gen], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into hook from public.agents where workspace_id = ws and handle = 'hook';
  update public.agents set audience = 'members' where workspace_id = ws;
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  select 'sub_edit', c.id, 'mention.created', '{}', 'https://hook.example.test/in', vault.create_secret('whsec_test', 'edit-test'), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = hook;
  -- bob's and carol's phones get a notification when someone calls them.
  update private.push_setup set enabled = true, open_to_all = true, public_key = 'B' || repeat('P', 86);
  insert into private.push_subscriptions (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang)
  select id, login, 'https://fcm.googleapis.com/fcm/send/' || name, 'x', 'x', 'B' || repeat('P', 86), 'x', 'en' from who where name in ('bob', 'carol');

  -- 1. Off ---------------------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', 'helo');
  perform pg_temp.refused('as it comes, nobody can change a message', 'amy', m, 'hello', '55000 edit_off');
  perform pg_temp.refused('... and somebody else hears the same', 'out', m, 'hello', '55000 edit_off');
  perform pg_temp.want('... and so does the page', pg_temp.edits('amy', array[m]), '1 f edit_off');
  was := (select s::text from private.edit_settings s);
  delete from private.edit_settings;
  perform pg_temp.refused('without the row of settings nobody can', 'amy', m, 'hello', '55000 edit_off');
  perform pg_temp.want('... the page hears the same', pg_temp.edits('amy', array[m]), '1 f edit_off');
  insert into private.edit_settings (enabled, since) values (true, now() - interval '30 hours');
  perform pg_temp.want('the time limit, unless it is set otherwise', (select time_limit::text from private.edit_settings), '24:00:00');

  -- 2. What a change does ------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', '@one helo <@' || pg_temp.u('bob') || '>');
  update public.messages set idempotency_key = 'the-key', attachments = '[{"name": "a.txt"}]' where id = m;
  insert into private.message_summaries (message_id, lang, body) values (m, 'en', 'It says helo.');
  select * into was_row from public.messages where id = m;
  perform pg_temp.want('as sent', pg_temp.says(m), '@one helo @Bob | bob=@Bob');
  perform pg_temp.want('... and bob is notified of that', (select string_agg(w.name, ' ') from private.push_deliveries d join who w on w.id = d.user_id where d.message_id = m), 'bob');
  was := pg_temp.set_off();
  t0 := clock_timestamp();
  j := pg_temp.ask_edit('amy', m, '@one hello <@' || pg_temp.u('bob') || '>')::jsonb;
  perform pg_temp.want('changed: the answer has the version and the time, and nothing else', concat_ws(' ', j->>'version',
    (select j->>'edited_at' = to_jsonb(edited_at)#>>'{}' and edited_at between t0 and clock_timestamp() from public.messages where id = m),
    (select string_agg(x, ',' order by x) from jsonb_object_keys(j) x)), '2 t edited_at,version');
  perform pg_temp.want('the new text, and the same person is called', pg_temp.says(m), '@one hello @Bob | bob=@Bob');
  perform pg_temp.want('the earlier text is kept, written when it was sent',
    (select string_agg(concat_ws('|', v.version, v.body, v.mentioned_people, v.written_at = was_row.created_at), ' ') from private.message_versions v where message_id = m),
    '1|@one helo @Bob|' || was_row.mentioned_people::text || '|t');
  perform pg_temp.want('all else of the message is as it was', (select (to_jsonb(x) - '{body,version,edited_at,mentioned_people}'::text[])::text from public.messages x where id = m),
    (to_jsonb(was_row) - '{body,version,edited_at,mentioned_people}'::text[])::text);
  perform pg_temp.want('... which is: the bot it called, the file, the key, the time', (select concat_ws(' ', mentioned_agent_ids = array[one], attachments->0->>'name', idempotency_key, created_at = was_row.created_at)
    from public.messages where id = m), 't a.txt the-key t');
  perform pg_temp.want('nothing is delivered, logged for the message, queued or called', pg_temp.set_off(), was);
  perform pg_temp.want('what it said in short is gone', (select count(*)::text from private.message_summaries where message_id = m), '0');
  perform pg_temp.want('the log of the workspace says who, and not what', (select string_agg(concat_ws(' ', l.action, l.actor_kind, l.actor_user_id = pg_temp.u('amy'),
      l.target_type, l.target_id = m::text, l.detail, l.workspace_id = ws, l::text ~ 'hel+o'), ', ') from public.audit_log l where l.target_id = m::text),
    'message.edited human t message t {"version": 2} t f');
  select edited_at into t0 from public.messages where id = m;
  perform pg_temp.want('a second change', pg_temp.edit('amy', m, '@one hallo'), 'v3');
  perform pg_temp.want('the text in between was written when it was changed',
    (select string_agg(concat_ws('|', version, body, written_at = t0), ' ' order by version) from private.message_versions where message_id = m), '1|@one helo @Bob|f 2|@one hello @Bob|t');
  perform pg_temp.want('nobody is called any more', pg_temp.says(m), '@one hallo | nobody');

  was := pg_temp.all_of(m);
  perform pg_temp.want('the same text again changes nothing and is no mistake', pg_temp.edit('amy', m, '@one hallo'), 'v3');
  perform pg_temp.want('... nor with the version from before: the answer was lost', pg_temp.ask_edit('amy', m, '@one hallo', 2),
    (select jsonb_build_object('version', 3, 'edited_at', edited_at)::text from public.messages where id = m));
  perform pg_temp.want('... and nothing was written', pg_temp.all_of(m), was);
  perform pg_temp.refused('another text with the version from before', 'amy', m, 'mine', '55000 edit_conflict', 2);
  perform pg_temp.refused('... with one that is not there yet', 'amy', m, 'mine', '55000 edit_conflict', 4);
  perform pg_temp.want('... and with none', pg_temp.as_role('service_role', format('select public.hub_edit_message(%L, %L, ''mine'', null)', pg_temp.u('amy'), m)), '55000 edit_conflict');

  -- 3. Who can not, and what can't be changed -----------------------------------------------
  m := pg_temp.say(gen, 'amy', 'mine');
  perform pg_temp.refused('the owner can''t change what someone else wrote', 'owner', m, 'x', '42501 edit_not_yours');
  perform pg_temp.refused('nor an admin', 'admin', m, 'x', '42501 edit_not_yours');
  perform pg_temp.refused('nor someone who writes here too', 'bob', m, 'x', '42501 edit_not_yours');
  perform pg_temp.refused('nor someone who only reads', 'carol', m, 'x', '42501 edit_not_yours');
  perform pg_temp.refused('who is not in the channel does not hear that it is there', 'dan', m, 'x', 'P0002 message not found');
  perform pg_temp.refused('nor someone from elsewhere', 'out', m, 'x', 'P0002 message not found');
  perform pg_temp.refused('nor nobody', 'nobody', m, 'x', 'P0002 message not found');
  perform pg_temp.want('the same for a message that is not there', pg_temp.edit('amy', gen_random_uuid(), 'x'), 'P0002 message not found');

  m2 := (public.hub_send_message(t_one, gen, 'a bot says this', 'edit:1', null, 'text')->>'message_id')::uuid;
  perform pg_temp.refused('what a bot wrote, not by its owner either', 'owner', m2, 'x', '42501 edit_not_yours');
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body) values (ws, gen, 'system', 'text', 'a notice') returning id into m2;
  perform pg_temp.refused('a notice of the hub', 'owner', m2, 'x', '42501 edit_not_yours');
  m2 := pg_temp.say(gen, 'amy', '@one do it', 'task_request');
  delete from public.tasks where source_message_id = m2;   -- its kind alone is enough
  perform pg_temp.refused('a message that gives a task', 'amy', m2, 'x', '55000 edit_kind');
  a := (public.hub_request_approval(null, pg_temp.u('amy'), gen, null, 'May I?', null, null, null)->>'message_id')::uuid;
  perform pg_temp.refused('a request for approval', 'amy', a, 'x', '55000 edit_kind');
  perform public.hub_decide_approval(pg_temp.u('owner'), (select id from public.approvals where request_message_id = a), 'approved', 'fine');
  select id into m2 from public.messages where reply_to_id = a and type = 'status';
  perform pg_temp.refused('the answer to one', 'owner', m2, '已拒絕', '55000 edit_kind');

  -- It is a task, until that is deleted.
  m := pg_temp.say(gen, 'amy', 'tidy the foldr');
  perform pg_temp.want('changed first', pg_temp.edit('amy', m, 'tidy the folder'), 'v2');
  j := public.hub_task_add(pg_temp.u('amy'), m, null);
  perform pg_temp.want('the task has the text of now', j->>'title', 'tidy the folder');
  perform pg_temp.refused('a message that is a task', 'amy', m, 'x', '55000 edit_task');
  perform pg_temp.want('... on the page', pg_temp.edits('amy', array[m]), '2 t edit_task');
  update public.tasks set state = 'done' where id = (j->>'task_id')::uuid;
  perform pg_temp.refused('... also when it is done', 'amy', m, 'x', '55000 edit_task');
  perform public.hub_task_delete(pg_temp.u('owner'), (j->>'task_id')::uuid);
  perform pg_temp.want('with the task deleted it can be changed again', pg_temp.edit('amy', m, 'tidy the drawer'), 'v3');
  perform pg_temp.want('... and the next task has that text', public.hub_task_add(pg_temp.u('amy'), m, null)->>'title', 'tidy the drawer');
  delete from public.tasks where workspace_id = ws;

  -- A request for approval rests on it.
  m := pg_temp.say(gen, 'amy', '@one delete the old site');
  perform public.hub_poll(t_one, 0, 50, true);
  a := (public.hub_request_approval(t_one, null, null, (select id from public.delivery_events where message_id = m), 'May I?', null, null, null)->>'approval_id')::uuid;
  perform pg_temp.refused('what a request for approval rests on', 'amy', m, 'x', '55000 edit_approval');
  perform pg_temp.want('... on the page', pg_temp.edits('amy', array[m]), '1 f edit_approval');
  perform public.hub_decide_approval(pg_temp.u('owner'), a, 'approved', null);
  perform pg_temp.refused('... also once it is decided', 'amy', m, 'x', '55000 edit_approval');

  -- The channel.
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, side, 'human', pg_temp.u('amy'));
  m := pg_temp.say(side, 'amy', 'in the channel');
  perform public.hub_archive_channel(pg_temp.u('owner'), side, true);
  perform pg_temp.refused('in an archived channel', 'amy', m, 'x', '55000 channel_archived');
  perform pg_temp.want('... on the page', pg_temp.edits('amy', array[m]), '1 f channel_archived');
  perform public.hub_archive_channel(pg_temp.u('owner'), side, false);
  perform pg_temp.want('... and when it is back', pg_temp.edit('amy', m, 'in the channel again'), 'v2');
  update public.channels set paused_at = now() where id = side;
  perform pg_temp.want('in a paused channel people still write', pg_temp.edit('amy', m, 'while it is paused'), 'v3');
  update public.channels set paused_at = null where id = side;
  update public.channel_members set permission = 'read' where channel_id = side and user_id = pg_temp.u('amy');
  perform pg_temp.refused('who may only read by now', 'amy', m, 'x', '42501 permission_denied');
  perform pg_temp.want('... on the page', pg_temp.edits('amy', array[m]), '3 t permission_denied');
  delete from public.channel_members where channel_id = side and user_id = pg_temp.u('amy');
  perform pg_temp.refused('who left the channel', 'amy', m, 'x', 'P0002 message not found');
  m2 := pg_temp.say(gen, 'owner', 'of the owner');
  perform pg_temp.want('the owner, who is not in the channel''s list, changes their own', pg_temp.edit('owner', m2, 'of the owner, changed'), 'v2');

  -- End-to-end encrypted: the message, and the channel it is in. Written past the triggers, which want real keys.
  insert into public.channels (workspace_id, name, visibility, created_by, e2e) values (ws, 'locked', 'private', pg_temp.u('amy'), true) returning id into locked;
  set local session_replication_role = replica;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, e2e) values (ws, locked, 'human', pg_temp.u('amy'), '', '{"h": "h", "n": "n", "ct": "c", "s": "s"}') returning id into m2;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, locked, 'human', pg_temp.u('amy'), 'plain') returning id into m3;
  set local session_replication_role = origin;
  perform pg_temp.refused('an end-to-end encrypted message', 'amy', m2, 'x', '55000 edit_e2e');
  perform pg_temp.refused('... and anything else in such a channel', 'amy', m3, 'x', '55000 edit_e2e');

  -- A direct message.
  insert into public.channels (workspace_id, name, visibility, kind) values (ws, 'dm-1', 'private', 'dm') returning id into dm;
  set local session_replication_role = replica;   -- past the trigger: nobody can be put in one yet
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, dm, 'human', pg_temp.u(x) from unnest(array['amy', 'bob']) x;
  set local session_replication_role = origin;
  m2 := pg_temp.say(dm, 'amy', 'for bob only');
  perform pg_temp.want('a direct message is changed like any other', pg_temp.edit('amy', m2, 'for you, <@' || pg_temp.u('bob') || '>, and not <@' || pg_temp.u('admin') || '>'), 'v2');
  perform pg_temp.want('... and who is not in it gets no name there', pg_temp.says(m2), 'for you, @Bob, and not <@' || pg_temp.u('admin') || '> | nobody');
  perform pg_temp.want('... and the log of the workspace, which its owner and admins read, does not say so',
    (select count(*)::text from public.audit_log where target_id = m2::text), '0');
  perform pg_temp.refused('... not by the other one', 'bob', m2, 'x', '42501 edit_not_yours');
  perform pg_temp.refused('... and the owner does not hear that it is there', 'owner', m2, 'x', 'P0002 message not found');
  perform pg_temp.want('... who is in it reads what it said', pg_temp.versions('bob', m2), '1 for bob only; 2 for you, @Bob, and not <@' || pg_temp.u('admin') || '>');
  perform pg_temp.want('... the owner does not', pg_temp.versions('owner', m2) || ' ' || coalesce(pg_temp.edits('owner', array[m2]), 'nothing'), 'P0002 message not found nothing');
  -- Off, for everyone or for this workspace: it can be read, and nobody writes in it.
  update private.dm_settings set enabled = false;
  perform pg_temp.refused('direct messages are off: it is not changed', 'amy', m2, 'x', '55000 dm_off');
  perform pg_temp.want('... the page is told why', pg_temp.edits('amy', array[m2]), '2 t dm_off');
  perform pg_temp.want('... what it said can still be read', pg_temp.versions('bob', m2), '1 for bob only; 2 for you, @Bob, and not <@' || pg_temp.u('admin') || '>');
  perform pg_temp.refused('... who did not write it is told that first', 'bob', m2, 'x', '42501 edit_not_yours');
  m3 := pg_temp.say(gen, 'amy', 'in a channel');
  perform pg_temp.want('... a message in a channel is changed as before', pg_temp.edit('amy', m3, 'in a channel, changed'), 'v2');
  update private.dm_settings set enabled = true, workspaces = '{}';
  perform pg_temp.refused('on, but not for this workspace: the same', 'amy', m2, 'x', '55000 dm_off');
  update private.dm_settings set workspaces = array[ws];
  perform pg_temp.want('on for this workspace: it is changed again', pg_temp.edit('amy', m2, 'for bob again'), 'v3');
  update private.dm_settings set workspaces = null;
  delete from public.channel_members where channel_id = dm and user_id = pg_temp.u('bob');
  perform pg_temp.refused('... nor once the other one is gone', 'amy', m2, 'x', '42501 permission_denied');

  -- 4. How long, how often, how much ----------------------------------------------------------
  m := pg_temp.say(gen, 'amy', 'a day ago', p_at => now() - interval '23 hours 59 minutes');
  perform pg_temp.want('just within 24 hours', pg_temp.edit('amy', m, 'a day ago, changed'), 'v2');
  perform pg_temp.want('... the page is told until when', pg_temp.edits('amy', array[m]), '2 t 1 day');
  m := pg_temp.say(gen, 'amy', 'a day ago', p_at => now() - interval '24 hours');
  perform pg_temp.refused('after 24 hours', 'amy', m, 'x', '55000 edit_late');
  perform pg_temp.want('... the page is told, without a time', pg_temp.edits('amy', array[m]), '1 f edit_late');
  update private.edit_settings set time_limit = interval '25 hours';
  perform pg_temp.want('the time limit is a setting', pg_temp.edit('amy', m, 'a day ago, changed'), 'v2');
  update private.edit_settings set time_limit = interval '24 hours', since = now() - interval '2 hours';
  m := pg_temp.say(gen, 'amy', 'the first one', p_at => now() - interval '2 hours');
  perform pg_temp.want('sent the moment the hub began to keep note', pg_temp.edit('amy', m, 'the first one, changed'), 'v2');
  m := pg_temp.say(gen, 'amy', 'before it', p_at => now() - interval '2 hours 1 microsecond');
  perform pg_temp.refused('sent before that', 'amy', m, 'x', '55000 edit_late');
  perform pg_temp.calm();

  m := pg_temp.say(gen, 'amy', 'text 0');
  select string_agg(pg_temp.edit('amy', m, 'text ' || i), ' ' order by i) into got from (select i from generate_series(1, 20) i order by i) x;
  perform pg_temp.want('a message is changed 20 times', got, (select string_agg('v' || i, ' ' order by i) from generate_series(2, 21) i));
  m2 := pg_temp.say(gen, 'amy', 'another');
  perform pg_temp.refused('20 changes within a minute, and one more of another message', 'amy', m2, 'x', '54000 edit_rate');
  perform pg_temp.want('the same text is no change', pg_temp.edit('amy', m2, 'another'), 'v1');
  m3 := pg_temp.say(gen, 'bob', 'of bob');
  perform pg_temp.want('someone else has a minute of their own', pg_temp.edit('bob', m3, 'of bob, changed'), 'v2');
  update private.message_versions set written_at = written_at - interval '61 seconds' where message_id = m and version = 2;
  perform pg_temp.want('with one of them longer ago there is one more', pg_temp.edit('amy', m2, 'another, changed'), 'v2');
  perform pg_temp.refused('... and not two', 'amy', m2, 'x', '54000 edit_rate');
  perform pg_temp.calm();
  perform pg_temp.refused('the 21st change of a message, also later', 'amy', m, 'x', '55000 edit_often');
  perform pg_temp.want('... on the page', pg_temp.edits('amy', array[m]), '21 t edit_often');
  perform pg_temp.want('... all it said can be read', pg_temp.versions('carol', m), (select string_agg(i + 1 || ' text ' || i, '; ' order by i) from generate_series(0, 20) i));
  -- Sent a day ago and changed just in time: it counts a minute longer.
  update public.messages set created_at = now() - interval '24 hours 30 seconds', edited_at = now() where id = m;
  update private.message_versions set written_at = now() where message_id = m and version > 1;
  perform pg_temp.refused('changes of a message that is too old by now count as well', 'amy', m2, 'x', '54000 edit_rate');
  perform pg_temp.calm();

  m := pg_temp.say(gen, 'amy', 'words');
  perform pg_temp.refused('no text is left', 'amy', m, '', '22023 edit_empty');
  perform pg_temp.refused('... or only blanks', 'amy', m, E' \n\t　', '22023 edit_empty');
  perform pg_temp.want('... or null', pg_temp.as_role('service_role', format('select public.hub_edit_message(%L, %L, null, 1)', pg_temp.u('amy'), m)), '22023 edit_empty');
  update public.messages set attachments = '[{"name": "a.txt"}]' where id = m;
  perform pg_temp.want('with a file the text can go', pg_temp.edit('amy', m, '') || ' ' || pg_temp.says(m), 'v2  | nobody');
  perform pg_temp.want('... and come back', pg_temp.edit('amy', m, 'words again') || ' ' || pg_temp.says(m), 'v3 words again | nobody');
  perform pg_temp.refused('32001 characters', 'amy', m, repeat('字', 32001), '22023 edit_long');
  perform pg_temp.want('32000 characters', pg_temp.edit('amy', m, repeat('字', 32000)), 'v4');
  perform pg_temp.want('32000 with the name in place of its id, which is longer', pg_temp.edit('amy', m, repeat('x', 31996) || '<@' || pg_temp.u('bob') || '>'), 'v5');
  perform pg_temp.want('... as it stands there', (select char_length(body) || ' ' || right(body, 5) from public.messages where id = m), '32000 x@Bob');
  perform pg_temp.refused('32001 that way', 'amy', m, repeat('x', 31997) || '<@' || pg_temp.u('bob') || '>', '22023 edit_long');
  update public.workspace_members set display_name = repeat('B', 40) where workspace_id = ws and user_id = pg_temp.u('bob');
  perform pg_temp.refused('less as written, 32001 with a long name', 'amy', m, repeat('x', 31959) || ' <@' || pg_temp.u('bob') || '>', '22023 edit_long');
  update public.workspace_members set display_name = 'Bob' where workspace_id = ws and user_id = pg_temp.u('bob');
  perform pg_temp.calm();

  -- 5. Who is called ------------------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', '漢字😀 <@' || pg_temp.u('bob') || '> 👩‍👩‍👧 <@' || pg_temp.u('carol') || '> <@' || pg_temp.u('owner') || '>.');
  perform pg_temp.want('as sent', pg_temp.says(m), '漢字😀 @Bob 👩‍👩‍👧 @Carol @owner. | bob=@Bob carol=@Carol owner=@owner');
  update public.workspace_members set display_name = '鮑伯@home😀' where workspace_id = ws and user_id = pg_temp.u('bob');
  was := pg_temp.set_off();
  perform pg_temp.want('changed', pg_temp.edit('amy', m, '😀😀字<@' || pg_temp.u('carol') || '>👩‍👩‍👧<@' || upper(pg_temp.u('bob')::text) || '>漢 <@' || pg_temp.u('bob') || '> <@'
    || pg_temp.u('admin') || '>'), 'v2');
  perform pg_temp.want('whom it called before still is, by the name that stood there, in the right places; someone new is only a name',
    pg_temp.says(m), '😀😀字@Carol👩‍👩‍👧@Bob漢 @Bob @Admin | carol=@Carol bob=@Bob bob=@Bob');
  perform pg_temp.want('... the places are counted in characters', (select jsonb_path_query_array(mentioned_people, '$[*].at')::text || jsonb_path_query_array(mentioned_people, '$[*].len') from public.messages where id = m), '[3, 14, 20][6, 4, 4]');
  perform pg_temp.want('... who is new gets no notification', pg_temp.set_off(), was);
  perform pg_temp.want('once more: who was left out before is not called again', pg_temp.edit('amy', m, 'a <@' || pg_temp.u('owner') || '> <@' || pg_temp.u('carol') || '> <@' || pg_temp.u('bob') || '>')
    || ' ' || pg_temp.says(m), 'v3 a @owner @Carol @Bob | carol=@Carol bob=@Bob');
  m := pg_temp.say(gen, 'amy', 'hi');
  was := pg_temp.set_off();
  perform pg_temp.want('a name of now, without a half-width @ in it', pg_temp.edit('amy', m, 'hi <@' || pg_temp.u('bob') || '>') || ' ' || pg_temp.says(m), 'v2 hi @鮑伯＠home😀 | nobody');
  got := 'hi <@' || pg_temp.u('dan') || '> <@' || upper(pg_temp.u('out')::text) || '> <@' || gen_random_uuid() || '> <@owner> <@x>';
  perform pg_temp.want('who can''t read the channel, is not there or is no id: as it was written', pg_temp.edit('amy', m, got) || ' ' || pg_temp.says(m), 'v3 ' || got || ' | nobody');
  m := pg_temp.say(gen, 'amy', 'hi <@' || pg_temp.u('carol') || '>');
  delete from public.channel_members where channel_id = gen and user_id = pg_temp.u('carol');
  perform pg_temp.want('whom it called keeps the name that stands there, also when they have left', pg_temp.edit('amy', m, 'oh <@' || pg_temp.u('carol') || '>') || ' ' || pg_temp.says(m),
    'v2 oh @Carol | carol=@Carol');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', pg_temp.u('carol'), 'read');
  perform pg_temp.want('101 places are 100, as when sending', pg_temp.edit('amy', m, repeat('<@' || pg_temp.u('carol') || '>', 101)), 'v3');
  perform pg_temp.want('... and every name', (select jsonb_array_length(mentioned_people) || ' ' || (body = repeat('@Carol', 101)) from public.messages where id = m), '100 true');
  update public.workspace_members set display_name = 'Bob' where workspace_id = ws and user_id = pg_temp.u('bob');

  was := pg_temp.set_off();
  m2 := pg_temp.say(gen, 'amy', 'nobody yet');
  perform pg_temp.want('(a new message does set something off)', (pg_temp.set_off() <> was)::text, 'true');
  was := pg_temp.set_off();
  perform pg_temp.want('a bot that is added', pg_temp.edit('amy', m2, '@one @two @all look') || ' ' || pg_temp.says(m2), 'v2 @one @two @all look | nobody');
  perform pg_temp.want('... is not woken', pg_temp.set_off(), was);
  perform pg_temp.want('... nor called', (select mentioned_agent_ids::text from public.messages where id = m2), '{}');
  perform pg_temp.want('... and is handed nothing', pg_temp.got(t_two, m2), 'nothing');
  perform pg_temp.calm();

  -- 6. Bots and webhooks -----------------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', '@one @two @hook typo');
  perform pg_temp.want('a bot fetches it before the change', pg_temp.got(t_one, m), '1|@one @two @hook typo|v1');
  perform pg_temp.want('the change', pg_temp.edit('amy', m, '@one @two @hook fixed'), 'v2');
  perform pg_temp.want('a bot that had not fetched it gets the new text', pg_temp.got(t_two, m), '1|@one @two @hook fixed|v2');
  perform pg_temp.want('a webhook that was not sent gets the new text', pg_temp.claimed(m), '1|@one @two @hook fixed');
  perform pg_temp.want('a second change', pg_temp.edit('amy', m, 'no bot is named here'), 'v3');
  perform pg_temp.lapse(m);
  perform pg_temp.want('the first bot is handed what it had', pg_temp.got(t_one, m), '2|@one @two @hook typo|v1');
  perform pg_temp.want('the second one too', pg_temp.got(t_two, m), '2|@one @two @hook fixed|v2');
  perform pg_temp.want('the webhook too', pg_temp.claimed(m), '2|@one @two @hook fixed');
  perform pg_temp.want('the page sees which text each has, the webhook''s as well', pg_temp.as_role('authenticated', format(
    'select string_agg(a.handle || '' '' || (b->>''version''), '', '' order by a.handle) from public.message_edits(array[%L]::uuid[]) e, jsonb_array_elements(e.bots) b join public.agents a on a.id = (b->>''agent_id'')::uuid', m), 'carol'),
    'hook 2, one 1, two 2');
  m2 := pg_temp.say(gen, 'amy', '@one @two later');
  perform pg_temp.got(t_one, m2);
  perform pg_temp.want('a bot that was given nothing yet is not listed', pg_temp.edits('carol', array[m2], 'e.bots::text'), format('[{"version": 1, "agent_id": "%s"}]', one));
  update public.delivery_events set handed_version = null where message_id = m2;   -- as handed out before there were versions
  perform pg_temp.want('handed out before there were versions: the first', pg_temp.edits('carol', array[m2], 'e.bots::text'), format('[{"version": 1, "agent_id": "%s"}]', one));
  delete from private.message_versions where message_id = m and version = 1;
  perform pg_temp.lapse(m);
  perform pg_temp.want('a version that is gone: that is said, and no other text given for it', pg_temp.got(t_one, m),
    '3|（這則訊息原本的內容找不到了，請到頻道看現在的內容。The text this was sent with is gone: read the channel for what it says now.）|v1');
  perform pg_temp.want('... and the other bot has its own', pg_temp.got(t_two, m), '3|@one @two @hook fixed|v2');
  perform pg_temp.calm();

  -- 7. What the page is told -----------------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', 'hers <@' || pg_temp.u('bob') || '>');
  m2 := pg_temp.say(gen, 'bob', 'his');
  m3 := pg_temp.say(side, 'owner', 'elsewhere');
  perform pg_temp.edit('amy', m, 'hers, changed');
  perform pg_temp.want('amy can change hers, and not his; what she can''t read is left out', pg_temp.edits('amy', array[m, m2, m3, gen_random_uuid()]), '2 t 1 day, 1 f edit_not_yours');
  perform pg_temp.want('the owner sees all three', pg_temp.edits('owner', array[m, m2, m3]), '2 t edit_not_yours, 1 f edit_not_yours, 1 f 1 day');
  perform pg_temp.want('... and it is not only the message''s own row that is hidden', pg_temp.as_role('authenticated', format(
    'select string_agg(message_id::text, '' '') from public.message_edits(array[%L, %L]::uuid[])', m, m3), 'amy'), m::text);
  perform pg_temp.want('someone else sees none', coalesce(pg_temp.edits('out', array[m, m2, m3]), 'nothing'), 'nothing');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
  select ws, gen, 'human', pg_temp.u('owner'), 'many ' || i, now() - interval '3 hours' - make_interval(secs => i) from generate_series(1, 201) i;
  select array_agg(id order by created_at desc) into ids from public.messages where channel_id = gen and body like 'many %';
  perform pg_temp.want('at most 200, the first of those asked for', pg_temp.as_role('authenticated', format(
    'select count(*) || '' '' || bool_or(message_id = %L) || '' '' || bool_or(message_id = %L) from public.message_edits(%L)', ids[200], ids[201], ids), 'amy'), '200 true false');
  perform pg_temp.want('... also when they come in rows', pg_temp.as_role('authenticated', format(
    'select count(*)::text from public.message_edits(array[%L::uuid[], %L::uuid[], %L::uuid[]])', ids[1:100], ids[101:200], ids[102:201]), 'amy'), '200');
  perform pg_temp.want('nothing asked, nothing told', coalesce(pg_temp.edits('amy', '{}'), 'nothing') || ' ' || coalesce(pg_temp.edits('amy', null), 'nothing'), 'nothing nothing');

  perform pg_temp.want('who reads the channel reads every text, the last one with them', pg_temp.as_role('authenticated', format(
    'select string_agg(concat_ws(''|'', v.version, v.body, jsonb_array_length(v.mentioned_people), v.written_at = m.created_at, v.written_at = m.edited_at), ''; '') from public.message_versions(%L) v join public.messages m on m.id = %L', m, m), 'carol'),
    '1|hers @Bob|1|t|f; 2|hers, changed|0|f|t');
  perform pg_temp.want('one that was never changed has one', pg_temp.versions('carol', m2), '1 his');
  perform pg_temp.want('who does not is told it is not there', concat_ws(', ', pg_temp.versions('dan', m), pg_temp.versions('out', m), pg_temp.versions('amy', gen_random_uuid())), 'P0002 message not found, P0002 message not found, P0002 message not found');
  update private.edit_settings set enabled = false;
  perform pg_temp.want('both answer while changing is off', pg_temp.versions('bob', m) || ', ' || pg_temp.edits('amy', array[m]), '1 hers @Bob; 2 hers, changed, 2 t edit_off');
  update private.edit_settings set enabled = true;

  -- 8. Who may call what ---------------------------------------------------------------------------------
  foreach fn in array array['public.hub_edit_message(uuid, uuid, text, integer)', 'private.edit_block(public.messages, uuid)', 'public.message_edits(uuid[])', 'public.message_versions(uuid)'] loop
    perform pg_temp.want('who may call ' || fn, (select string_agg(r, ' ' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, fn, 'execute')),
      case when fn like '%hub_edit%' then 'service_role' when fn like 'public.%' then 'authenticated' end);
    perform pg_temp.want('... and not everybody', (select bool_or(x.grantee = 0)::text from pg_proc p, aclexplode(p.proacl) x where p.oid = fn::regprocedure), 'false');
  end loop;
  was := pg_temp.all_of(m);
  perform pg_temp.want('a page can''t call the change itself, also not for its own person',
    pg_temp.as_role('authenticated', format('select public.hub_edit_message(%L, %L, ''x'', 2)', pg_temp.u('amy'), m), 'amy'), '42501');
  perform pg_temp.want('... nor ask edit_block', pg_temp.as_role('authenticated', format('select private.edit_block(m, %L) from public.messages m where id = %L', pg_temp.u('amy'), m), 'amy'), '42501');
  foreach fn in array array['body = ''x''', 'version = 3, edited_at = now()', 'mentioned_people = ''[]''', 'created_at = now()'] loop
    perform pg_temp.want('... nor write ' || fn, pg_temp.as_role('authenticated', format('update public.messages set %s where id = %L returning id', fn, m), 'amy'), '42501');
  end loop;
  foreach fn in array array[format('select public.hub_edit_message(%L, %L, ''x'', 2)', pg_temp.u('amy'), m), format('select public.message_versions(%L)', m), format('select public.message_edits(array[%L]::uuid[])', m)] loop
    perform pg_temp.want('without signing in: ' || split_part(fn, '(', 1), pg_temp.as_role('anon', fn), '42501');
    continue when fn like '%hub_edit%';
    perform pg_temp.want('a program that signed in through OAuth: ' || split_part(fn, '(', 1), pg_temp.as_role('authenticated', fn, 'amy', '{"client_id": "x"}'), '42501');
    perform pg_temp.want('a sign-in that has ended: ' || split_part(fn, '(', 1), pg_temp.as_role('authenticated', fn, 'amy', jsonb_build_object('session_id', gen_random_uuid())), '28000 signed_out');
  end loop;
  perform pg_temp.want('the message is as it was', pg_temp.all_of(m), was);

  -- 9. Encrypted ------------------------------------------------------------------------------------------
  m := pg_temp.say(gen, 'amy', 'plain once');
  select key_id into k1 from private.message_key_new();
  perform private.message_key_use(k1);
  m2 := pg_temp.say(gen, 'amy', '@one Launch-Code-7F');
  perform pg_temp.got(t_one, m2);
  perform pg_temp.want('with a key in use', concat_ws(' ', pg_temp.edit('amy', m, 'Launch-Code-8G'), pg_temp.edit('amy', m2, '@one Launch-Code-9H')), 'v2 v2');
  perform pg_temp.want('no text is stored that can be read, neither in the row nor as bytes', (select count(*)::text from (
      select body, body_enc, x::text as t from public.messages x where id in (m, m2) union all select body, body_enc, x::text from private.message_versions x where message_id = m2
      union all select '', null, l::text from public.audit_log l where workspace_id = ws) y
    where y.body <> '' or y.t ~ 'Launch' or position('Launch' in y.body_enc) > 0), '0');
  perform pg_temp.want('... each with the key', (select string_agg(distinct body_key::text, ' ') from (select body_key from public.messages where id in (m, m2)
    union all select body_key from private.message_versions where message_id = m2) y), k1::text);
  perform pg_temp.want('a text from before the key is kept as it was stored', (select concat_ws(' ', body, body_key is null, body_enc is null) from private.message_versions where message_id = m), 'plain once t t');
  perform pg_temp.want('the page reads all of them', pg_temp.versions('bob', m) || ', ' || pg_temp.versions('bob', m2), '1 plain once; 2 Launch-Code-8G, 1 @one Launch-Code-7F; 2 @one Launch-Code-9H');
  perform pg_temp.lapse(m2);
  perform pg_temp.want('the bot is handed what it had', pg_temp.got(t_one, m2), '2|@one Launch-Code-7F|v1');
  perform pg_temp.want('the same text is seen to be the same', pg_temp.edit('amy', m2, '@one Launch-Code-9H', 1), 'v2');
  update public.messages set attachments = '[{"name": "a.txt"}]' where id = m;
  perform pg_temp.want('an empty text', pg_temp.edit('amy', m, ''), 'v3');
  perform pg_temp.want('... no key', (select concat_ws(' ', body_key is null, body_enc is null) from public.messages where id = m), 't t');
  perform pg_temp.want('... changed', pg_temp.edit('amy', m, 'back'), 'v4');

  select key_id into k2 from private.message_key_new();
  perform private.message_key_use(k2);
  perform pg_temp.want('changed under the next key', pg_temp.edit('amy', m2, '@one the third') || ' ' || pg_temp.versions('bob', m2), 'v3 1 @one Launch-Code-7F; 2 @one Launch-Code-9H; 3 @one the third');
  perform pg_temp.want('... the new text has the new one, the earlier texts theirs', (select (select body_key from public.messages where id = m2) = k2 and bool_and(body_key = k1) from private.message_versions where message_id = m2)::text, 'true');
  loop exit when private.messages_seal() = 0; end loop;
  perform private.message_key_drop(k1);
  perform pg_temp.want('with the old key gone every text is there', pg_temp.versions('bob', m) || ', ' || pg_temp.versions('bob', m2),
    '1 plain once; 2 Launch-Code-8G; 3 ; 4 back, 1 @one Launch-Code-7F; 2 @one Launch-Code-9H; 3 @one the third');

  -- A key that does not work: the one of the text that is there, then the one in use.
  select key_id into k3 from private.message_key_new();
  perform private.message_key_use(k3);
  m3 := pg_temp.say(gen, 'amy', 'under the third key');
  perform vault.update_secret((select secret_id from private.message_keys where id = k2), 'not the key');
  perform pg_temp.refused('what it says can''t be read: no change, nothing stored', 'amy', m2, 'x', '55000');
  perform pg_temp.want('... the page is told so for each', pg_temp.versions('bob', m2), '1 （這則訊息無法解密）; 2 （這則訊息無法解密）; 3 （這則訊息無法解密）');
  perform pg_temp.want('a message with a key that works', pg_temp.edit('amy', m3, 'changed'), 'v2');
  perform vault.update_secret((select secret_id from private.message_keys where id = k3), 'nor this');
  set local session_replication_role = replica;   -- written plain: it can be read
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, gen, 'human', pg_temp.u('amy'), 'plain') returning id into m;
  set local session_replication_role = origin;
  perform pg_temp.refused('the key in use does not work: no change, and nothing stored plain', 'amy', m, 'Launch', '55000');

  select string_agg(format('%s (%s)', r.name, r.detail), E'\n  ' order by r.n) into failed from results r where not r.ok;
  if failed is not null then
    raise exception E'EDIT MESSAGE: % of % checks failed:\n  %', (select count(*) from results where not ok), (select count(*) from results), failed;
  end if;
  set local client_min_messages = notice;
  raise notice 'EDIT MESSAGE: all % checks passed', (select count(*) from results);
end;
$test$;
rollback;
