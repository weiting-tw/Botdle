-- Checks for 20261230110000_thread_notifications.sql: who is told of a message in a thread, what counts as seen,
-- the thread_root_id of search_messages and waiting_on_me, and who may call. What is as before: push.sql.
-- Run as the database owner on a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create temp table results (n serial, name text, ok boolean, got text) on commit drop;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, p_got is not distinct from p_want, coalesce(p_got, '(null)') || '  want ' || coalesce(p_want, '(null)'));
$$;
create temp table who (name text primary key, id uuid not null, login uuid not null) on commit drop;
create function pg_temp.u(p_name text) returns uuid language sql stable as $$ select id from who where name = p_name $$;
create function pg_temp.login(p_name text) returns uuid language sql stable as $$ select login from who where name = p_name $$;
-- What one query answers as this person, or SQLSTATE and the refusal up to the colon.
create function pg_temp.as_user(p_name text, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.u(p_name), 'role', 'authenticated', 'session_id', pg_temp.login(p_name))::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into r;
  exception when others then
    r := sqlstate || ' ' || split_part(sqlerrm, ':', 1);
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.person(p_name text) returns uuid language plpgsql as $$
declare
  u uuid := gen_random_uuid(); s uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role) values (u, p_name || '@tn.example.test', 'authenticated', 'authenticated');
  insert into auth.sessions (id, user_id, created_at, updated_at) values (s, u, now(), now());
  insert into who values (p_name, u, s);
  return u;
end;
$$;
create function pg_temp.k() returns text language sql stable as $$ select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_key' $$;
create function pg_temp.subscribes(p_name text, p_device text) returns void language sql as $$
  select public.hub_push_subscribe(pg_temp.u(p_name), pg_temp.login(p_name), 'https://fcm.googleapis.com/fcm/send/' || p_device,
    'B' || repeat('d', 86), repeat('a', 22), 'B' || repeat('P', 86), 'https://app.botdle.com', 'en');
$$;
-- What a claim really hands out: device:kind:count.
create function pg_temp.takes() returns text language sql as $$
  select coalesce(string_agg(split_part(i->'subscription'->>'endpoint', '/send/', 2) || ':' || (i->>'kind') || ':' || (i->>'count'), ' '
           order by i->'subscription'->>'endpoint', i->>'kind'), '') from jsonb_array_elements(public.hub_push_claim(pg_temp.k(), 50)->'items') i;
$$;
create function pg_temp.pass(p interval) returns void language sql as $$
  update private.push_deliveries set created_at = created_at - p, next_attempt_at = next_attempt_at - p, sent_at = sent_at - p;
  update private.push_presence set seen_at = seen_at - p;
$$;
create function pg_temp.clear() returns void language sql as $$ delete from private.push_deliveries; delete from private.push_presence; $$;
create function pg_temp.states(p_message uuid) returns text language sql as $$
  select string_agg(state || coalesce('/' || last_error, ''), ' ' order by id) from private.push_deliveries where message_id = p_message;
$$;

-- Counted after what stands before it in the same expression: a plain subquery would not see that.
create function pg_temp.noted() returns text language plpgsql volatile as $$
begin
  return (select count(*) || ':' || count(thread_root_id) from private.push_presence);
end;
$$;

create temp table t (ws uuid, gen uuid, side uuid, codex uuid, hermes uuid) on commit drop;
create function pg_temp.says(p_sender text, p_root uuid default null, p_reply uuid default null, p_body text default 'words',
                             p_channel uuid default null, p_type text default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, body, thread_root_id, reply_to_id, type)
  select t.ws, coalesce(p_channel, t.gen),
         case when p_sender = 'system' then 'system' when p_sender in ('codex', 'hermes') then 'agent' else 'human' end::public.sender_kind,
         pg_temp.u(p_sender), case p_sender when 'codex' then t.codex when 'hermes' then t.hermes end, p_body, p_root, p_reply, p_type::public.message_type
    from t returning id;
$$;
create function pg_temp.at(p_name text) returns text language sql stable as $$ select '<@' || pg_temp.u(p_name) || '>' $$;
-- A message that is in no one's way: written, and what it queued forgotten.
create function pg_temp.quiet(p_sender text, p_root uuid default null, p_body text default 'words', p_channel uuid default null) returns uuid language plpgsql as $$
declare m uuid := pg_temp.says(p_sender, p_root, null, p_body, p_channel);
begin
  perform pg_temp.clear();
  return m;
end;
$$;
create function pg_temp.asks(p_root uuid, p_approver text) returns uuid language plpgsql as $$
declare m uuid := pg_temp.says('codex', p_root, null, 'may I?', null, 'approval_request');
begin
  insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, approver_ids)
  select x.workspace_id, x.channel_id, m, x.sender_agent_id, array[pg_temp.u(p_approver)] from public.messages x where x.id = m;
  return m;
end;
$$;
-- push_seen as the page calls it.
create function pg_temp.seen(p_name text, p_channel uuid, p_root uuid default null) returns text language sql as $$
  select coalesce(nullif(pg_temp.as_user(p_name, format('select public.push_seen(p_channel_id => %L%s)', p_channel,
    case when p_root is null then '' else format(', p_thread_root_id => %L', p_root) end)), ''), 'ok');
$$;
-- A look that only the claim can notice: push_seen itself would settle what waits.
create function pg_temp.looks(p_name text, p_channel uuid, p_root uuid default null) returns void language sql as $$
  insert into private.push_presence (session_id, user_id, channel_id, thread_root_id, seen_at)
  values (pg_temp.login(p_name), pg_temp.u(p_name), p_channel, p_root, now())
  on conflict (session_id) do update set channel_id = excluded.channel_id, thread_root_id = excluded.thread_root_id, seen_at = excluded.seen_at;
$$;

do $test$
declare
  o uuid := pg_temp.person('owner'); ann uuid := pg_temp.person('ann'); ben uuid := pg_temp.person('ben'); cat uuid := pg_temp.person('cat');
  dan uuid := pg_temp.person('dan'); eve uuid := pg_temp.person('eve'); fay uuid := pg_temp.person('fay'); x uuid := pg_temp.person('stranger');
  w uuid; g uuid; s uuid; wx uuid; gx uuid; b1 uuid; b2 uuid; n text;
  root uuid; other uuid; quoted uuid; botroot uuid; ownroot uuid; second uuid; far uuid; sideroot uuid; insideroot uuid;
  m uuid; m2 uuid; q uuid; task uuid; given uuid;
begin
  if not exists (select 1 from vault.secrets where name = 'botdle_api_url') then
    perform vault.create_secret('http://127.0.0.1:9/functions/v1/api', 'botdle_api_url');
  end if;
  w := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  wx := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  select id into g from public.channels where workspace_id = w and name = 'general';
  select id into gx from public.channels where workspace_id = wx and name = 'general';
  insert into public.channels (workspace_id, name, visibility) values (w, 'side', 'private') returning id into s;
  insert into public.workspace_members (workspace_id, user_id, role) select w, id, 'member' from who where name not in ('owner', 'stranger');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select w, g, 'human', id from who where name not in ('owner', 'stranger') on conflict do nothing;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, s, 'human', ann);
  insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (w, 'codex', 'Codex', o, 'members') returning id into b1;
  insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (w, 'hermes', 'Hermes', o, 'members') returning id into b2;
  insert into t values (w, g, s, b1, b2);
  perform private.push_start();
  perform public.hub_push_keys_save(pg_temp.k(), 'B' || repeat('P', 86), repeat('s', 43));
  update private.push_setup set enabled = true, open_to_all = true;
  foreach n in array array['ann', 'ben', 'cat', 'dan', 'eve', 'fay'] loop
    perform pg_temp.subscribes(n, n);
  end loop;

  -- ann begins the thread and ben writes in it. cat is only quoted, dan only called, eve writes elsewhere, fay nothing.
  root := pg_temp.quiet('ann');
  perform pg_temp.quiet('ben', root);
  quoted := pg_temp.quiet('cat');
  other := pg_temp.quiet('dan');
  perform pg_temp.quiet('eve', other);
  perform pg_temp.quiet('eve');

  -- 1. Who is told -------------------------------------------------------------
  perform pg_temp.says('codex', root);
  perform pg_temp.want('a bot in a thread: who began it and who wrote in it, nobody else', pg_temp.takes(), 'ann:reply:1 ben:reply:1');
  perform pg_temp.clear();
  perform pg_temp.says('ben', root);
  perform pg_temp.want('who writes is not told: a writer', pg_temp.takes(), 'ann:reply:1');
  perform pg_temp.clear();
  perform pg_temp.says('ann', root);
  perform pg_temp.want('who writes is not told: who began it', pg_temp.takes(), 'ben:reply:1');
  perform pg_temp.clear();
  perform pg_temp.says('codex', root, quoted);
  perform pg_temp.want('who is answered is told too', pg_temp.takes(), 'ann:reply:1 ben:reply:1 cat:reply:1');
  perform pg_temp.clear();
  perform pg_temp.says('codex', root, null, 'see ' || pg_temp.at('dan'));
  perform pg_temp.want('who is called is told too', pg_temp.takes(), 'ann:reply:1 ben:reply:1 dan:mention:1');

  -- A thread of a bot, with only bots in it.
  botroot := pg_temp.quiet('hermes');
  m := pg_temp.says('codex', botroot);
  perform pg_temp.want('only bots in a thread: nobody, and the message is there', concat((select count(*) from public.messages where id = m), pg_temp.takes()), '1');
  perform pg_temp.quiet('fay', botroot);
  perform pg_temp.says('codex', botroot);
  perform pg_temp.want('a thread of a bot tells who wrote in it', pg_temp.takes(), 'fay:reply:1');

  perform pg_temp.clear();
  perform pg_temp.says('system', root);
  perform pg_temp.want('a system message in a thread: nobody', pg_temp.takes(), '');
  perform pg_temp.asks(root, 'dan');
  perform pg_temp.want('an approval request in a thread: only who decides', pg_temp.takes(), 'dan:approval:1');
  perform pg_temp.clear();
  m := pg_temp.asks(root, 'dan');
  perform pg_temp.clear();
  perform public.hub_decide_approval(dan, id, 'approved', null) from public.approvals where request_message_id = m;
  perform pg_temp.want('a decision in a thread: written there, tells nobody', (select string_agg(thread_root_id::text, ' ') from public.messages where reply_to_id = m) || pg_temp.takes(), root::text);
  perform pg_temp.says('codex', root);
  perform pg_temp.want('... and who decided has not written in the thread', pg_temp.takes(), 'ann:reply:1 ben:reply:1');
  perform pg_temp.clear();
  perform pg_temp.says('codex');
  perform pg_temp.want('neither thread nor reply: nobody', pg_temp.takes(), '');
  perform pg_temp.says('codex', null, quoted);
  perform pg_temp.want('a reply in the channel: only who is answered', pg_temp.takes(), 'cat:reply:1');

  -- 2. Once ---------------------------------------------------------------------
  perform pg_temp.subscribes('ann', 'ann2');
  perform pg_temp.clear();
  select id into q from public.messages where thread_root_id = root and sender_user_id = ben limit 1;
  perform pg_temp.quiet('ann', root);
  select id into m2 from public.messages where thread_root_id = root and sender_user_id = ann limit 1;
  m := pg_temp.says('codex', root, m2, pg_temp.at('ann'));
  perform pg_temp.want('began, wrote, answered and called: one for each device', pg_temp.takes(), 'ann:mention:1 ann2:mention:1 ben:reply:1');
  perform pg_temp.want('... and one row each', (select count(*) || ' ' || count(distinct subscription_id) from private.push_deliveries where message_id = m), '3 3');
  perform public.hub_push_unsubscribe(ann, 'https://fcm.googleapis.com/fcm/send/ann2');

  -- 3. Who is left out ------------------------------------------------------------
  perform pg_temp.clear();
  perform public.hub_push_mute(ann, pg_temp.login('ann'), g, true);
  perform pg_temp.says('codex', root);
  perform pg_temp.want('muted: not told', pg_temp.takes(), 'ben:reply:1');
  perform public.hub_push_mute(ann, pg_temp.login('ann'), g, false);
  perform pg_temp.clear();
  update private.push_setup set open_to_all = false;
  insert into private.push_people values (ben);
  perform pg_temp.says('codex', root);
  perform pg_temp.want('not offered notifications: not told', pg_temp.takes(), 'ben:reply:1');
  delete from private.push_people where user_id = ben;
  update private.push_setup set open_to_all = true;
  perform pg_temp.clear();
  perform public.hub_push_unsubscribe(ann, 'https://fcm.googleapis.com/fcm/send/ann');
  perform pg_temp.says('codex', root);
  perform pg_temp.want('unsubscribed: not told', pg_temp.takes(), 'ben:reply:1');
  perform pg_temp.subscribes('ann', 'ann');
  perform pg_temp.clear();
  delete from public.channel_members where user_id = ann and channel_id = g;
  perform pg_temp.says('codex', root);
  perform pg_temp.want('left the channel: not told', pg_temp.takes(), 'ben:reply:1');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', ann);
  perform pg_temp.clear();
  delete from public.workspace_members where user_id = ann and workspace_id = w;
  perform pg_temp.says('codex', root);
  perform pg_temp.want('left the workspace: not told', pg_temp.takes(), 'ben:reply:1');
  insert into public.workspace_members (workspace_id, user_id, role) values (w, ann, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', ann), (w, s, 'human', ann) on conflict do nothing;

  -- 4. Seen ---------------------------------------------------------------------------
  ownroot := pg_temp.quiet('ann');  -- only ann is told of an answer here
  second := pg_temp.quiet('ann');

  m := pg_temp.says('codex', ownroot);
  perform pg_temp.seen('ann', g, ownroot);
  perform pg_temp.want('looking at the thread: settled at once', pg_temp.states(m), 'dropped/seen');
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('... stays so when the page turns to the channel', pg_temp.states(m), 'dropped/seen');
  perform pg_temp.seen('ann', null);
  perform pg_temp.pass('2 minutes');
  perform pg_temp.want('... and when it closes', pg_temp.takes() || pg_temp.states(m), 'dropped/seen');
  perform pg_temp.clear();
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.looks('ann', g, ownroot);
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('the claim sees a look at the thread', pg_temp.takes() || pg_temp.states(m), 'dropped/seen');

  perform pg_temp.clear();
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('the channel is not the thread: push_seen leaves it', pg_temp.states(m), 'pending');
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('... and so does the claim', pg_temp.takes(), 'ann:reply:1');
  perform pg_temp.clear();
  perform pg_temp.seen('ann', g);
  perform pg_temp.pass('30 seconds');
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.want('in the channel just before: not at once', pg_temp.takes() || pg_temp.states(m), 'pending');
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('... a minute later', pg_temp.takes(), 'ann:reply:1');

  perform pg_temp.clear();
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.seen('ann', g, second);
  perform pg_temp.want('another thread: push_seen leaves it', pg_temp.states(m), 'pending');
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('... and it is sent', pg_temp.takes(), 'ann:reply:1');

  perform pg_temp.clear();
  q := pg_temp.quiet('ann');
  m := pg_temp.says('codex', null, q);
  perform pg_temp.seen('ann', g, ownroot);
  perform pg_temp.want('looking at a thread only: a channel message waits', pg_temp.states(m), 'pending');
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('... and is sent', pg_temp.takes(), 'ann:reply:1');
  perform pg_temp.clear();
  m := pg_temp.says('codex', null, q);
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('a channel message, looking at the channel: settled', pg_temp.states(m), 'dropped/seen');
  perform pg_temp.clear();
  m := pg_temp.says('codex', null, q);
  perform pg_temp.looks('ann', g);
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('... the claim too', pg_temp.takes() || pg_temp.states(m), 'dropped/seen');

  perform pg_temp.clear();
  perform pg_temp.seen('ann', g, ownroot);
  perform pg_temp.pass('5 seconds');
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('what came after the look is not seen', pg_temp.takes(), 'ann:reply:1');

  perform pg_temp.clear();
  m := pg_temp.asks(ownroot, 'ann');
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('an approval in a thread is not seen in the channel', pg_temp.states(m), 'pending');
  perform pg_temp.seen('ann', g, ownroot);
  perform pg_temp.want('... but in the thread', pg_temp.states(m), 'dropped/seen');

  -- 6. push_seen ---------------------------------------------------------------------
  perform pg_temp.clear();
  sideroot := pg_temp.quiet('ann', null, 'words', s);
  insideroot := pg_temp.quiet('ann', ownroot);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (wx, gx, 'human', x, 'theirs') returning id into far;
  perform pg_temp.want('no such thread', pg_temp.seen('ann', g, gen_random_uuid()), '42501 push_thread');
  perform pg_temp.want('a thread of another channel', pg_temp.seen('ann', g, sideroot), '42501 push_thread');
  perform pg_temp.want('a thread of another workspace', pg_temp.seen('ann', g, far), '42501 push_thread');
  perform pg_temp.want('a message that is in a thread', pg_temp.seen('ann', g, insideroot), '42501 push_thread');
  perform pg_temp.want('a channel one is not in', pg_temp.seen('ben', s, sideroot), '42501 push_channel');
  perform pg_temp.want('the channel of another workspace', pg_temp.seen('ann', gx, far), '42501 push_channel');
  perform pg_temp.want('nothing was noted', (select count(*)::text from private.push_presence), '0');
  perform pg_temp.want('the old call with a channel', pg_temp.seen('ann', g)
    || pg_temp.noted(), 'ok1:0');
  perform pg_temp.seen('ann', g, ownroot);
  perform pg_temp.want('the thread is noted', (select thread_root_id::text from private.push_presence), ownroot::text);
  perform pg_temp.want('the old call with null', coalesce(nullif(pg_temp.as_user('ann', 'select public.push_seen(p_channel_id => null)'), ''), 'ok')
    || pg_temp.noted(), 'ok0:0');

  -- 7. Tasks ----------------------------------------------------------------------------
  insert into public.connectors (workspace_id, agent_id, mode, status) values (w, b1, 'polling', 'connected');
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (w, g, 'agent', b1) on conflict do nothing;
  select id into q from public.messages where thread_root_id = root and sender_user_id = ben order by id limit 1;
  perform pg_temp.clear();
  task := (public.hub_task_add(o, q, null, null, b1, null)->>'task_id')::uuid;
  select message_id into given from public.tasks where id = task;
  perform pg_temp.want('a task from a thread is given in that thread', (select concat_ws(' ', thread_root_id = root, reply_to_id = q, type) from public.messages where id = given), 't t task_request');
  perform pg_temp.want('... and tells nobody', pg_temp.takes(), '');
  perform pg_temp.says('ann', root, null, '@codex do this', null, 'task_request');
  perform pg_temp.want('a task_request a person writes in a thread tells as before', pg_temp.takes(), 'ben:reply:1');

  -- 8. search_messages and waiting_on_me ---------------------------------------------------
  insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (w, 'ghost', 'Ghost', o, 'members');
  m := pg_temp.quiet('ann', ownroot, '@ghost needle in a thread');
  m2 := pg_temp.quiet('ann', null, '@ghost needle in the channel');
  q := pg_temp.asks(ownroot, 'ann');
  perform pg_temp.quiet('ann', sideroot, 'needle aside', s);
  perform pg_temp.want('search: the thread, or null in the channel', pg_temp.as_user('ann', format(
    $q$select string_agg(body || '=' || coalesce(thread_root_id::text, 'null'), ', ' order by body) from public.search_messages(%L, array['needle'], %L)$q$, w, g)),
    '@ghost needle in a thread=' || ownroot || ', @ghost needle in the channel=null');
  perform pg_temp.want('search: not a channel one is not in', pg_temp.as_user('ben', format(
    $q$select count(*) || ' ' || count(*) filter (where channel_id = %L) from public.search_messages(%L, array['needle'])$q$, s, w)), '2 0');
  perform pg_temp.want('search: nothing from another workspace', pg_temp.as_user('stranger', format(
    $q$select count(*) from public.search_messages(%L, array['needle'])$q$, w)), '0');
  perform pg_temp.want('search: nor by the channel', pg_temp.as_user('stranger', format(
    $q$select count(*) from public.search_messages(%L, array['needle'], %L)$q$, w, g)), '0');
  perform pg_temp.want('waiting: the thread, or null in the channel', pg_temp.as_user('ann', format(
    $q$select string_agg(kind || ' ' || message_id || '=' || coalesce(thread_root_id::text, 'null'), ', ' order by kind, message_id = %L) from public.waiting_on_me(%L) where message_id in (%L, %L, %L)$q$,
    m, w, m, m2, q)), format('approval %s=%s, message %s=null, message %s=%s', q, ownroot, m2, m, ownroot));
  perform pg_temp.want('waiting: nothing for another workspace', pg_temp.as_user('stranger', format('select count(*) from public.waiting_on_me(%L)', w)), '0');
  delete from public.channel_members where user_id = ann and channel_id = g;
  perform pg_temp.want('waiting: nothing of a channel one left', pg_temp.as_user('ann', format('select count(*) from public.waiting_on_me(%L) where channel_id = %L', w, g)), '0');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', ann);
  perform pg_temp.want('search: the columns, the new one last', pg_get_function_result('public.search_messages(uuid,text[],uuid,integer,boolean)'::regprocedure),
    'TABLE(id uuid, channel_id uuid, sender_kind sender_kind, sender_user_id uuid, sender_agent_id uuid, body text, created_at timestamp with time zone, thread_root_id uuid)');
  perform pg_temp.want('waiting: the columns, the new one last', pg_get_function_result('public.waiting_on_me(uuid)'::regprocedure),
    'TABLE(kind text, message_id uuid, channel_id uuid, created_at timestamp with time zone, at timestamp with time zone, body text, files jsonb, bots jsonb, thread_root_id uuid)');

  -- 5. What a thread hangs from goes -------------------------------------------------------
  -- No page or bot deletes one message; they go with their channel or workspace.
  perform pg_temp.want('a page can''t delete a message', has_table_privilege('authenticated', 'public.messages', 'delete')::text, 'false');
  perform pg_temp.clear();
  m := pg_temp.says('codex', ownroot);
  perform pg_temp.seen('ann', g, second);
  perform pg_temp.looks('ann', g, ownroot);
  delete from public.messages where id = ownroot;
  perform pg_temp.want('the thread and its queue go with it', concat_ws(' ', (select count(*) from public.messages where thread_root_id = ownroot),
    (select count(*) from private.push_deliveries where message_id = m)), '0 0');
  perform pg_temp.want('looking at what is gone is refused', pg_temp.seen('ann', g, ownroot), '42501 push_thread');
  q := (select id from public.messages where channel_id = g and thread_root_id is null and sender_user_id = ann and id not in (root, second) limit 1);
  m := pg_temp.says('codex', null, q);
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('a page left on it has not seen the channel', pg_temp.takes(), 'ann:reply:1');
  perform pg_temp.want('... and can go to the channel', pg_temp.seen('ann', g)
    || pg_temp.noted(), 'ok1:0');

  -- The account of who began a thread is gone: the message stays, without a person.
  perform pg_temp.clear();
  set local session_replication_role = replica;
  update public.messages set sender_user_id = null where id = root;
  set local session_replication_role = origin;
  perform pg_temp.says('codex', root);
  perform pg_temp.want('who began it is gone: the others are told', pg_temp.takes(), 'ann:reply:1 ben:reply:1');

  perform pg_temp.clear();
  m := pg_temp.says('codex', sideroot, null, 'words', s);
  perform pg_temp.seen('ann', s, sideroot);
  perform public.hub_delete_channel(o, s, 'side');
  perform pg_temp.want('a channel with a thread can be deleted', (select count(*)::text from public.messages where channel_id = s), '0');
end;
$test$;

-- 9. Who may call ------------------------------------------------------------------------
do $$
declare
  f record;
begin
  for f in select * from (values
    ('public.push_seen(uuid,uuid)', 'authenticated', true),
    ('public.search_messages(uuid,text[],uuid,integer,boolean)', 'authenticated', false),
    ('public.waiting_on_me(uuid)', 'authenticated', false),
    ('private.push_on_message()', '', true),
    ('private.push_why_not(private.push_deliveries)', '', true)) v (sig, callers, definer)
  loop
    perform pg_temp.want('who may run ' || f.sig, (select coalesce(string_agg(r, ' ' order by r), '') from unnest(array['anon', 'authenticated', 'service_role']) r
      where has_function_privilege(r, f.sig, 'execute')), f.callers);
    perform pg_temp.want('not public: ' || f.sig, (select count(*)::text from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = f.sig::regprocedure and a.grantee = 0), '0');
    perform pg_temp.want('definer and search_path of ' || f.sig, (select concat_ws(' ', p.prosecdef, p.proconfig::text) from pg_proc p where p.oid = f.sig::regprocedure),
      concat_ws(' ', f.definer, '{"search_path=\"\""}'));
  end loop;
end;
$$;

do $$
declare
  bad text;
begin
  select string_agg('FAIL ' || name || ': ' || got, chr(10) order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % thread notification checks failed\n%', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice 'thread notifications: all % checks passed', (select count(*) from results);
end;
$$;
rollback;
