-- Checks for the threads migration: what may be a thread, what bots are told and what wakes them, the numbers for
-- the page and how far a person has read, who gets any of it, and that without threads all is as before.
-- Run as the database owner on a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed. At the same moment: threads_race.py.
-- Taking the migration back: threads_migration.py.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.person(p_name text) returns uuid language sql as $$
  insert into auth.users (id, email, email_confirmed_at, aud, role, created_at)
  values (gen_random_uuid(), p_name || '-' || gen_random_uuid() || '@threads.example.test', now(), 'authenticated', 'authenticated', now()) returning id;
$$;
create function pg_temp.token(p_user uuid, p_client uuid default null) returns jsonb language sql as $$
  with s as (insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values (gen_random_uuid(), p_user, now(), now(), p_client) returning id)
  select jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'session_id', s.id, 'client_id', p_client)) from s;
$$;
-- What a statement answers under these claims, as this role; or SQLSTATE and message.
create function pg_temp.page(p_claims jsonb, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into got;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
create function pg_temp.news(p_claims jsonb, p_ws uuid) returns text language sql as $$
  select w->>'news' from jsonb_array_elements(pg_temp.page(p_claims, 'select public.my_workspaces()')::jsonb->'workspaces') w where w->>'id' = p_ws::text;
$$;
-- now() stands still in here, so a message says when it is from. The text is its name.
create function pg_temp.say(p_ch uuid, p_who uuid, p_body text, p_root uuid default null, p_at interval default '0', p_kind text default 'human') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, body, thread_root_id, created_at)
  select c.workspace_id, c.id, p_kind::public.sender_kind, case when p_kind = 'human' then p_who end, case when p_kind = 'agent' then p_who end, p_body, p_root, now() + p_at
    from public.channels c where c.id = p_ch returning id;
$$;
-- As the page does it: the columns it sends, under Row Level Security.
create function pg_temp.post(p_claims jsonb, p_ws uuid, p_ch uuid, p_body text, p_root uuid default null, p_reply uuid default null) returns text language sql as $$
  select pg_temp.page(p_claims, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, reply_to_id%s)
    values (%L, %L, ''human'', %L, ''text'', %L, %L%s) returning id', case when p_root is null then '' else ', thread_root_id' end,
    p_ws, p_ch, p_claims->>'sub', p_body, p_reply, case when p_root is null then '' else format(', %L', p_root) end));
$$;
-- The event a bot gets for a message, and the texts of what came before it.
create function pg_temp.event(p_tok text, p_msg uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') e where e->'message'->>'id' = p_msg::text;
$$;
create function pg_temp.texts(p jsonb, p_key text) returns text language sql as $$
  select coalesce(string_agg(x->>p_key, ' ' order by n), '') from jsonb_array_elements(p) with ordinality t (x, n);
$$;
create function pg_temp.told(p_tok text, p_msg uuid) returns text language sql as $$ select pg_temp.texts(pg_temp.event(p_tok, p_msg)->'recent', 'body') $$;
create function pg_temp.woken(p_msg uuid) returns text language sql as $$
  select coalesce(string_agg(a.handle, ' ' order by a.handle), '') from public.delivery_events d join public.agents a on a.id = d.agent_id where d.message_id = p_msg;
$$;
-- "root: replies/unread seen", one for each of these messages that has answers.
create function pg_temp.threads(p_claims jsonb, p_ch uuid, p_roots uuid[]) returns jsonb language sql as $$
  select coalesce(nullif(pg_temp.page(p_claims, format('select coalesce(jsonb_object_agg(root_id, to_jsonb(t) - ''root_id''), ''{}'') from public.channel_threads(%L, %L) t', p_ch, p_roots)), ''), '{}')::jsonb;
$$;
create function pg_temp.n(p_claims jsonb, p_ch uuid, p_root uuid) returns text language sql as $$
  select concat_ws('/', t->>'replies', t->>'unread') from (select pg_temp.threads(p_claims, p_ch, array[p_root])->p_root::text) x (t);
$$;
create function pg_temp.seen(p_claims jsonb, p_msg uuid) returns text language sql as $$
  select coalesce(nullif(pg_temp.page(p_claims, format('select public.thread_seen(%L)', p_msg)), ''), 'ok');
$$;

do $test$
declare
  o uuid := pg_temp.person('owner'); m uuid := pg_temp.person('member'); n uuid := pg_temp.person('not-in-it'); x uuid := pg_temp.person('stranger');
  po jsonb := pg_temp.token(o); pm jsonb := pg_temp.token(m); pn jsonb := pg_temp.token(n); px jsonb := pg_temp.token(x);
  helper jsonb;
  ws uuid; gen uuid; side uuid; wx uuid; genx uuid; code jsonb; one uuid; two uuid; k1 text; k2 text;
  root uuid; other uuid; a uuid; b uuid; c uuid; d uuid; sys uuid; msg uuid; got text; j jsonb; ev jsonb; audits bigint; f record; i integer;
begin
  ws := (public.hub_own_workspace(o)->'workspace'->>'id')::uuid;
  wx := (public.hub_own_workspace(x)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into genx from public.channels where workspace_id = wx and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role, created_at) values (ws, m, 'member', now() - interval '1 day'), (ws, n, 'member', now() - interval '1 day');
  update public.workspace_members set created_at = now() - interval '1 day' where workspace_id = ws and user_id = o;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', o) returning id into side;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id)
  select ws, ch, 'human', u from unnest(array[gen, side]) ch, unnest(array[o, m]) u on conflict do nothing;
  delete from public.channel_members where channel_id = side and user_id = n;
  code := public.hub_pair_token(public.hub_connect_create(o, ws, 'one', null, array[gen, side], '[]')->>'connect_code'); k1 := code->>'token';
  code := public.hub_pair_token(public.hub_connect_create(o, ws, 'two', null, array[gen, side], '[]')->>'connect_code'); k2 := code->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  update public.agents set audience = 'members' where workspace_id = ws;

  -- 1. Without threads: the calls of the page, the connector and MCP that are out there --------------------
  perform pg_temp.say(side, m, 'c1', null, '-50 min');
  perform pg_temp.say(side, o, 'c2', null, '-40 min');
  perform pg_temp.say(side, null, 'joined', null, '-39 min', 'system');
  got := pg_temp.post(pm, ws, side, '@one first');
  perform pg_temp.ok('the page posts, and the bot is woken', got ~ '^[0-9a-f-]{36}$' and pg_temp.woken(got::uuid) = 'one', got);
  msg := got::uuid;
  ev := pg_temp.event(k1, msg);
  perform pg_temp.ok('a bot is told what was said before', pg_temp.texts(ev->'recent', 'body') = 'c1 c2', ev->>'recent');
  j := public.hub_send_message(p_token => k1, p_channel_id => null, p_body => 'answer', p_idempotency_key => 'reply:1', p_reply_to_event_id => (ev->>'event_id')::bigint, p_type => 'text');
  select to_jsonb(r) into j from public.messages r where r.id = (j->>'message_id')::uuid;
  perform pg_temp.ok('its answer is in the channel, to that message', j->>'thread_root_id' is null and j->>'reply_to_id' = msg::text and j->>'body' = 'answer', j::text);
  j := public.hub_send_message(p_token => k1, p_channel_id => side, p_body => 'on its own', p_idempotency_key => null, p_reply_to_event_id => null, p_type => 'text', p_attachments => '[]');
  perform pg_temp.ok('and what it says on its own', (select thread_root_id is null and reply_to_id is null from public.messages where id = (j->>'message_id')::uuid), j::text);
  j := public.hub_bot_read(p_token => k1, p_channel_id => side, p_limit => 20);
  perform pg_temp.ok('read_channel, called as it always was', jsonb_array_length(j) = 5 and pg_temp.texts(j, 'text') like 'c1 c2 %' and pg_temp.texts(j, 'text') not like '%joined%', j::text);
  got := pg_temp.post(pm, ws, side, 'a reply on the page', null, msg);
  perform pg_temp.ok('a reply on the page stays in the channel', (select thread_root_id is null and reply_to_id = msg from public.messages where id = got::uuid), got);
  update public.channels set human_wake_policy = 'all_agents' where id = side;
  got := pg_temp.post(pm, ws, side, 'everyone');
  perform pg_temp.ok('a channel that wakes every bot wakes them', pg_temp.woken(got::uuid) = 'one two', pg_temp.woken(got::uuid));
  update public.channels set human_wake_policy = 'mentions_only' where id = side;
  delete from public.messages where channel_id = side;

  -- 2. What may be a thread --------------------------------------------------------------------------------
  root := pg_temp.say(side, m, 'root', null, '-60 min');
  got := pg_temp.post(pm, ws, side, 'r', root);
  perform pg_temp.ok('a person answers in a thread', got ~ '^[0-9a-f-]{36}$', got);
  a := got::uuid;
  got := pg_temp.post(pm, ws, side, 'r', a);
  perform pg_temp.ok('no thread in a thread', got like '23514 thread_root:%', got);
  got := pg_temp.outcome(format('select pg_temp.say(%L, %L, ''r'', %L)', side, o, a));
  perform pg_temp.ok('... nor for the owner of the database', got like '23514 thread_root:%', got);
  got := pg_temp.post(po, ws, gen, 'r', root);
  perform pg_temp.ok('not from another channel', got like '23514 thread_root:%', got);
  got := pg_temp.outcome(format('select pg_temp.say(%L, %L, ''r'', %L)', gen, o, root));
  perform pg_temp.ok('... nor directly', got like '23514 thread_root:%', got);
  got := pg_temp.post(po, ws, side, 'r', gen_random_uuid());
  perform pg_temp.ok('not from a message that is not there', got like '23514 thread_root:%', got);
  got := pg_temp.outcome(format('insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body, thread_root_id) values (%1$L, %2$L, %3$L, ''human'', %4$L, ''r'', %1$L)', gen_random_uuid(), ws, side, o));
  perform pg_temp.ok('not from itself', got like '23514 thread_root:%', got);
  perform pg_temp.ok('who can''t read the channel hears the same whether the message is there or not',
    pg_temp.post(px, ws, side, 'r', root) = pg_temp.post(px, ws, side, 'r', gen_random_uuid()), pg_temp.post(px, ws, side, 'r', root));
  other := pg_temp.say(side, o, 'other', null, '-55 min');
  got := pg_temp.outcome(format('update public.messages set thread_root_id = %L where id = %L', other, a));
  perform pg_temp.ok('a message does not change threads', got like '23514 thread_root: a message stays%', got);
  got := pg_temp.outcome(format('update public.messages set thread_root_id = %L where id = %L', other, root));
  perform pg_temp.ok('... nor what a thread hangs from into one', got like '23514 thread_root: a message stays%', got);
  got := pg_temp.outcome(format('update public.messages set thread_root_id = null where id = %L', a));
  perform pg_temp.ok('... nor out into the channel', got like '23514 thread_root: a message stays%', got);
  got := pg_temp.outcome(format('update public.messages set thread_root_id = thread_root_id, body = ''edited'' where id = %L', a));
  perform pg_temp.ok('but it can be edited', got = 'ok', got);
  perform pg_temp.ok('🔒 channels go on refusing threads', (select pg_get_constraintdef(oid) like '%thread_root_id IS NULL%' and convalidated from pg_constraint
    where conrelid = 'public.messages'::regclass and conname = 'messages_e2e_check'));
  delete from public.messages where id = a;

  -- 3. What bots are told ----------------------------------------------------------------------------------
  -- Times: the root 60 minutes ago, the other thread 55, the rest after.
  for i in 1..9 loop perform pg_temp.say(side, m, 't' || i, root, make_interval(mins => i - 50)); end loop;
  perform pg_temp.say(side, m, 'o1', other, '-30 min');
  perform pg_temp.say(side, null, 'system', root, '-29 min', 'system');
  perform pg_temp.say(side, m, 'chat', null, '-28 min');
  msg := pg_temp.say(side, m, '@one in the thread', root);
  got := pg_temp.told(k1, msg);
  perform pg_temp.ok('in a thread: what it hangs from and the latest 7 of the same', got = 'root t3 t4 t5 t6 t7 t8 t9', got);
  b := pg_temp.say(side, m, '@one in the channel');
  got := pg_temp.told(k1, b);
  perform pg_temp.ok('in the channel: nothing out of a thread', got = 'root other chat', got);
  j := public.hub_bot_read(k1, side, 50);
  perform pg_temp.ok('reading the channel: nothing out of a thread', pg_temp.texts(j, 'text') = 'root other chat @one in the channel', pg_temp.texts(j, 'text'));
  j := public.hub_bot_read(k1, side, null, root);
  perform pg_temp.ok('reading a thread: what it hangs from and the latest 7', pg_temp.texts(j, 'text') = 'root t4 t5 t6 t7 t8 t9 @one in the thread', pg_temp.texts(j, 'text'));
  j := public.hub_bot_read(k1, side, 3, other);
  perform pg_temp.ok('... of that thread only', pg_temp.texts(j, 'text') = 'other o1', pg_temp.texts(j, 'text'));
  j := public.hub_bot_read(k1, side, 1, root);
  perform pg_temp.ok('... and no more than asked for', pg_temp.texts(j, 'text') = 'root', pg_temp.texts(j, 'text'));
  got := pg_temp.outcome(format('select public.hub_bot_read(%L, %L, 5, %L)', k1, gen, root));
  perform pg_temp.ok('not by way of another channel', got like 'P0002 no such thread%', got);
  got := pg_temp.outcome(format('select public.hub_bot_read(%L, %L, 5, (select id from public.messages where body = ''o1'' and channel_id = %L))', k1, side, side));
  perform pg_temp.ok('an answer is not a thread', got like 'P0002 no such thread%', got);
  -- Its answer goes into the thread by itself: neither the connector nor MCP says where.
  ev := (select to_jsonb(e) from public.delivery_events e where e.message_id = msg and e.agent_id = one);
  j := public.hub_send_message(p_token => k1, p_channel_id => null, p_body => 'botanswer', p_idempotency_key => 'reply:2', p_reply_to_event_id => (ev->>'id')::bigint, p_type => 'text');
  c := (j->>'message_id')::uuid;
  perform pg_temp.ok('a bot answers in the thread it was asked in', (select thread_root_id = root and reply_to_id = msg from public.messages where id = c), j::text);
  update public.messages set created_at = now() - interval '20 min' where id = c;
  perform pg_temp.say(side, m, 'after', root, '-10 min');
  got := pg_temp.told(k1, pg_temp.say(side, m, '@one again', root));
  perform pg_temp.ok('what it has not seen yet starts after its last answer in that thread, and what it hangs from stays', got = 'root after', got);
  got := pg_temp.told(k1, pg_temp.say(side, m, '@one channel again'));
  perform pg_temp.ok('an answer in a thread does not count as one in the channel', got = 'root other chat', got);
  got := pg_temp.told(k1, pg_temp.say(side, m, '@one over there', other));
  perform pg_temp.ok('... nor in another thread', got = 'other o1', got);
  perform pg_temp.say(side, one, 'botchannel', null, '-9 min', 'agent');
  got := pg_temp.told(k1, pg_temp.say(side, m, '@one once more', root));
  perform pg_temp.ok('... and one in the channel not as one in a thread', got = 'root after', got);
  got := pg_temp.told(k1, pg_temp.say(side, m, '@one and here'));
  perform pg_temp.ok('... but in the channel', got = '', got);

  -- 4. What wakes bots -------------------------------------------------------------------------------------
  update public.channels set human_wake_policy = 'all_agents' where id = side;
  perform pg_temp.ok('a channel that wakes every bot: not for a message in a thread', pg_temp.woken(pg_temp.say(side, m, 'just talking', root)) = '');
  perform pg_temp.ok('... only who is mentioned', pg_temp.woken(pg_temp.say(side, m, '@two look', root)) = 'two');
  perform pg_temp.ok('... and in the channel all of them, as before', pg_temp.woken(pg_temp.say(side, m, 'all')) = 'one two');
  update public.channels set human_wake_policy = 'mentions_only' where id = side;

  -- 5. The numbers, and how far somebody has read ------------------------------------------------------------
  delete from public.messages where channel_id = side;
  select count(*) into audits from public.audit_log;
  root := pg_temp.say(side, m, 'root', null, '-60 min');
  other := pg_temp.say(side, o, 'other', null, '-55 min');
  msg := pg_temp.say(side, o, 'alone', null, '-54 min');
  a := pg_temp.say(side, o, 't1', root, '-50 min');
  b := pg_temp.say(side, m, 't2', root, '-40 min');
  c := pg_temp.say(side, one, 't3', root, '-30 min', 'agent');
  sys := pg_temp.say(side, null, 'system', root, '-20 min', 'system');
  d := pg_temp.say(side, m, 'o1', other, '-10 min');
  j := pg_temp.threads(po, side, array[root, other, msg]);
  perform pg_temp.ok('many threads at once: only those with answers', (select count(*) from jsonb_object_keys(j)) = 2 and not j ? msg::text, j::text);
  perform pg_temp.ok('how many, not counting what the system says', j->root::text->>'replies' = '3' and j->other::text->>'replies' = '1', j::text);
  perform pg_temp.ok('when the last was', (j->root::text->>'last_at')::timestamptz = now() - interval '30 min', j::text);
  perform pg_temp.ok('who, the latest first', j->root::text->'people' = jsonb_build_array(jsonb_build_object('agent_id', one), jsonb_build_object('user_id', m), jsonb_build_object('user_id', o)), j::text);
  perform pg_temp.ok('new: what others wrote', j->root::text->>'unread' = '2' and j->root::text->'seen_at' = 'null', j::text);
  perform pg_temp.ok('a message that is an answer has none of its own', pg_temp.threads(po, side, array[a]) = '{}');
  perform pg_temp.ok('not by way of another channel', pg_temp.threads(po, gen, array[root]) = '{}');
  got := pg_temp.seen(po, b);
  perform pg_temp.ok('seen up to one message: what came later is still new', got = 'ok' and pg_temp.n(po, side, root) = '3/1', got || pg_temp.n(po, side, root));
  perform pg_temp.ok('... for that person only', pg_temp.n(pm, side, root) = '3/2', pg_temp.n(pm, side, root));
  perform pg_temp.ok('... and that thread only', pg_temp.n(po, side, other) = '1/1');
  perform pg_temp.seen(po, c);
  perform pg_temp.ok('seen to the end', pg_temp.n(po, side, root) = '3/0');
  got := pg_temp.seen(po, a);
  perform pg_temp.ok('an older message, from another device: never goes back', got = 'ok' and pg_temp.n(po, side, root) = '3/0'
    and (select seen_at = now() - interval '30 min' from private.thread_reads where root_id = root and user_id = o), pg_temp.n(po, side, root));
  perform pg_temp.ok('the other device sees the same', pg_temp.n(pg_temp.token(o), side, root) = '3/0');
  perform pg_temp.ok('one row for a person and a thread', (select count(*) = 1 from private.thread_reads where root_id = root));
  perform pg_temp.say(side, m, 't4', root, '-5 min');
  perform pg_temp.ok('the next answer is new', pg_temp.n(po, side, root) = '4/1');
  got := pg_temp.seen(po, msg);
  perform pg_temp.ok('a message that is in no thread', got like '42501 no such message%', got);
  update public.workspace_members set created_at = now() - interval '7 min' where workspace_id = ws and user_id = m;
  perform pg_temp.say(side, o, 't5', root, '-4 min');
  perform pg_temp.ok('what was there before somebody joined is not new to them', pg_temp.n(pm, side, root) = '5/1', pg_temp.n(pm, side, root));
  perform pg_temp.ok('nothing of it is in the audit log', (select count(*) from public.audit_log) = audits);
  perform pg_temp.page(po, format('select public.workspace_seen(%L)', ws));
  update private.workspace_visits set seen_at = now() - interval '1 min' where workspace_id = ws and user_id = o;
  perform pg_temp.ok('nothing new in the workspace', pg_temp.news(po, ws) = 'false', pg_temp.news(po, ws));
  perform pg_temp.say(side, m, 't6', root);
  perform pg_temp.ok('my_workspaces: something new in a thread is something new', pg_temp.news(po, ws) = 'true', pg_temp.news(po, ws));
  for i in 1..7 loop
    msg := pg_temp.person('talks');
    insert into public.workspace_members (workspace_id, user_id, role) values (ws, msg, 'member');
    perform pg_temp.say(side, msg, 'x', other);
  end loop;
  j := pg_temp.threads(po, side, array[other])->other::text;
  perform pg_temp.ok('at most 5 people, and all answers', jsonb_array_length(j->'people') = 5 and j->>'replies' = '8', j::text);
  got := pg_temp.page(po, format('select count(*) from public.channel_threads(%L, array(select gen_random_uuid() from generate_series(1, 501)))', side));
  perform pg_temp.ok('at most 500 messages at once', got like '22023 at most 500%', got);

  -- 6. Who gets any of it ----------------------------------------------------------------------------------
  perform pg_temp.ok('who can read the messages gets the numbers', pg_temp.n(pm, side, root) like '6/%');
  for f in select * from (values ('not in the channel', pn), ('in another workspace', px)) t (who, claims) loop
    got := pg_temp.page(f.claims, format('select count(*) from public.messages where channel_id = %L', side));
    perform pg_temp.ok(f.who || ': reads no message, and gets no number', got = '0' and pg_temp.threads(f.claims, side, array[root, other]) = '{}', got);
    got := pg_temp.seen(f.claims, a);
    perform pg_temp.ok(f.who || ': is told of a message what somebody is told of none', got like '42501 no such message%' and got = pg_temp.seen(f.claims, gen_random_uuid()), got);
  end loop;
  perform pg_temp.ok('and nothing is kept for them', not exists (select 1 from private.thread_reads where user_id in (n, x)));
  perform pg_temp.seen(pm, a);
  delete from public.channel_members where channel_id = side and user_id = m;
  perform pg_temp.ok('taken out of the channel: no number any more', pg_temp.threads(pm, side, array[root]) = '{}' and pg_temp.seen(pm, c) like '42501%');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, side, 'human', m);
  perform pg_temp.ok('... and back in it, as it was', pg_temp.n(pm, side, root) like '6/%' and exists (select 1 from private.thread_reads where user_id = m));
  helper := pg_temp.token(o);
  helper := helper || jsonb_build_object('client_id', gen_random_uuid());
  for f in select * from (values ('channel_threads', format('select count(*) from public.channel_threads(%L, array[%L]::uuid[])', side, root)), ('thread_seen', format('select public.thread_seen(%L)', a))) t (name, sql) loop
    got := pg_temp.page(helper, f.sql);
    perform pg_temp.ok(f.name || ': not an OAuth client', got = '42501 sign in on the web page', got);
    got := pg_temp.page(po || jsonb_build_object('session_id', gen_random_uuid()), f.sql);
    perform pg_temp.ok(f.name || ': not a device that is signed out', got like '28000 signed_out%', got);
    got := pg_temp.page(null, f.sql, 'anon');
    perform pg_temp.ok(f.name || ': not without signing in', got like '42501 permission denied%', got);
  end loop;
  perform pg_temp.ok('nobody reads or writes the table but through these two', not exists (
    select 1 from unnest(array['anon', 'authenticated', 'service_role']) role where has_table_privilege(role, 'private.thread_reads', 'select, insert, update, delete'))
    and (select relrowsecurity from pg_class where oid = 'private.thread_reads'::regclass));
  perform pg_temp.ok('each function only for whom it is, with a fixed search_path', not exists (
    select 1 from (values ('public.channel_threads(uuid,uuid[])', 'authenticated'), ('public.thread_seen(uuid)', 'authenticated'),
                          ('public.hub_bot_read(text,uuid,integer,uuid)', 'service_role'), ('private.message_thread_root()', null)) t (fn, may)
      join pg_proc p on p.oid = t.fn::regprocedure, unnest(array['anon', 'authenticated', 'service_role']) role
     where has_function_privilege(role, p.oid, 'execute') is distinct from (role is not distinct from t.may) or p.proconfig is distinct from array['search_path=""']));
  perform pg_temp.ok('one hub_bot_read', (select count(*) = 1 from pg_proc where proname = 'hub_bot_read'));

  -- 7. What goes with what ---------------------------------------------------------------------------------
  perform pg_temp.seen(pm, d);
  delete from public.workspace_members where workspace_id = ws and user_id = m;
  perform pg_temp.ok('who leaves the workspace: how far they had read goes', not exists (select 1 from private.thread_reads where user_id = m) and exists (select 1 from private.thread_reads where user_id = o));
  perform pg_temp.ok('... and they get nothing', pg_temp.threads(pm, side, array[root]) = '{}' and pg_temp.seen(pm, a) like '42501%');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, n, 'member') on conflict do nothing;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, side, 'human', n);
  perform pg_temp.seen(pn, a);
  perform pg_temp.ok('(somebody has read it)', exists (select 1 from private.thread_reads where user_id = n));
  delete from auth.users where id = n;
  perform pg_temp.ok('an account goes: so does that', not exists (select 1 from private.thread_reads where user_id = n));
  delete from public.messages where id = root;
  perform pg_temp.ok('the message a thread hangs from goes: all of the thread', not exists (select 1 from public.messages where thread_root_id = root or id = root)
    and not exists (select 1 from private.thread_reads where root_id = root));
  perform pg_temp.seen(po, d);
  perform pg_temp.ok('(the other thread is read)', exists (select 1 from private.thread_reads where root_id = other));
  delete from public.channels where id = side;
  perform pg_temp.ok('the channel goes: all of it', not exists (select 1 from private.thread_reads where root_id = other));
end;
$test$;

do $$
declare bad text; n bigint;
begin
  select string_agg(what, E'\n' order by fails.n) into bad from pg_temp.fails;
  select count(*) into n from pg_temp.ran;
  if bad is not null then raise exception E'% of % threads checks failed:\n%', (select count(*) from pg_temp.fails), n, bad; end if;
  raise notice 'all % threads checks passed', n;
end;
$$;
rollback;
