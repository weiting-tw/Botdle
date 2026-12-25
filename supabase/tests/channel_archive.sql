-- Checks for the channel_archive migration: archiving, restoring and deleting a
-- channel. Run as the database owner on a scratch database that has every
-- migration applied (e.g. `supabase start`); everything is rolled back. Runs
-- every check, then raises if any failed.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
grant all on pg_temp.fails, pg_temp.ran to public;
grant usage on sequence pg_temp.fails_n_seq to public;
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
-- 'ok:<rows>', or SQLSTATE and message of running a statement.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
  set local role authenticated;
  got := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
-- What a hub function returns, called as the Edge Functions call it.
create function pg_temp.value(p_sql text) returns text language plpgsql as $$
declare got text;
begin
  execute p_sql into got;
  return got;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.hub(p_sql text) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  set local role service_role;
  got := pg_temp.value(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
-- That as jsonb; null when it is an error.
create function pg_temp.j(p_text text) returns jsonb language sql as $$
  select case when p_text like '{%' then p_text::jsonb end;
$$;
create function pg_temp.archive(p_user uuid, p_ch uuid, p_on boolean default true) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_archive_channel(%L, %L, %L)', p_user, p_ch, p_on));
$$;
create function pg_temp.remove(p_user uuid, p_ch uuid, p_name text) returns text language sql as $$
  select pg_temp.hub(format('select public.hub_delete_channel(%L, %L, %L)', p_user, p_ch, p_name));
$$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type text default 'text', p_files jsonb default '[]') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type, attachments)
  select workspace_id, id, 'human', p_user, p_body, p_type::public.message_type, p_files from public.channels where id = p_ch returning id;
$$;
-- A person posts from the web page.
create function pg_temp.post(p_user uuid, p_ws uuid, p_ch uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format(
    'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (%L, %L, ''human'', %L, ''hi'')', p_ws, p_ch, p_user));
$$;
create function pg_temp.bot_post(p_tok text, p_ch uuid, p_body text, p_event bigint default null, p_type text default 'text') returns text language sql as $$
  select pg_temp.hub(format('select public.hub_send_message(%L, %L, %L, null, %L, %L)', p_tok, p_ch, p_body, p_event, p_type));
$$;
create function pg_temp.event(p_msg uuid, p_agent uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg and agent_id = p_agent order by id desc limit 1;
$$;
create function pg_temp.polled(p_tok text, p_msg uuid) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') e where e->'message'->>'id' = p_msg::text);
$$;
-- The bot fetches the message and has it in hand; the event's id.
create function pg_temp.take(p_tok text, p_msg uuid, p_agent uuid) returns bigint language plpgsql as $$
declare id bigint;
begin
  perform public.hub_poll(p_tok, 0, 50, true);
  id := (pg_temp.event(p_msg, p_agent)).id;
  perform public.hub_ack(p_tok, array[id]);
  return id;
end;
$$;
create function pg_temp.audits(p_ch uuid, p_action text) returns bigint language sql as $$
  select count(*) from public.audit_log where target_id = p_ch::text and action = p_action;
$$;
create function pg_temp.archived(p_ch uuid) returns boolean language sql as $$
  select archived_at is not null from public.channels where id = p_ch;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member of ws who made the channel `side`
  q uuid := gen_random_uuid();   -- member of ws
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; gen uuid; side uuid; secret uuid; ws2 uuid; c1 uuid; c2 uuid; one uuid; two uuid;
  t_one text; t_two text; hook_key text; sweep_key text; path text; got text;
  waiting uuid; hand uuid; hand2 uuid; hand3 uuid; task uuid; liked uuid; msg uuid; asked uuid;
  ev bigint; ev2 bigint; ev3 bigint; ev_task bigint; e public.delivery_events; row_ public.audit_log; r jsonb; n bigint; n_messages bigint;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'archive-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', p) returning id into side;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'secret', u, 'private') returning id into secret;
  -- A member sees a public channel only when they are in it (20261225010000_channel_access).
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', q, 'post'), (ws, side, 'human', q, 'post');
  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(v, ws, 'two', 'Two', array[gen, side], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  perform public.hub_register(t_one, 'test', '[]', true, false), public.hub_register(t_two, 'test', '[]', true, false);
  select decrypted_secret into hook_key from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key';
  select decrypted_secret into sweep_key from vault.decrypted_secrets where name = 'botdle_attachment_sweep_key';

  -- 1. What the table itself takes ------------------------------------------------
  perform pg_temp.ok('the channel a workspace starts with is its default one', (select is_default from public.channels where id = gen)
    and not (select is_default from public.channels where id = side));
  got := pg_temp.as_user(q, format('insert into public.channels (workspace_id, name, created_by, is_default) values (%L, ''q-one'', %L, true)', ws, q));
  perform pg_temp.ok('is_default is not the client''s to say', got = 'ok:1'
    and not (select is_default from public.channels where workspace_id = ws and name = 'q-one'), got);
  got := pg_temp.as_user(u, format('insert into public.channels (workspace_id, name, created_by, archived_at) values (%L, ''u-one'', %L, now())', ws, u));
  perform pg_temp.ok('no channel starts archived', got like '42501%', got);
  got := pg_temp.as_user(u, format('insert into public.channels (workspace_id, name, created_by, archived_by) values (%L, ''u-two'', %L, %L)', ws, u, u));
  perform pg_temp.ok('nor names who archived it', got like '42501%', got);
  foreach got in array array['archived_at = now()', 'archived_by = null', 'is_default = false'] loop
    perform pg_temp.ok('the owner cannot set ' || got || ' directly', pg_temp.as_user(u, format('update public.channels set %s where id = %L', got, side)) like '42501%');
  end loop;
  foreach msg in array array[u, v, p] loop
    got := pg_temp.as_user(msg, format('delete from public.channels where id = %L', side));
    perform pg_temp.ok('no channel is deleted directly', got like '42501%', got);
  end loop;

  -- 2. Who may, through the hub -----------------------------------------------------
  foreach got in array array['select public.hub_archive_channel(%L, %L, true)', 'select public.hub_delete_channel(%L, %L, ''side'')'] loop
    perform pg_temp.ok('a signed-in person cannot call ' || got, pg_temp.as_user(u, format(got, u, side)) like '42501%');
    perform pg_temp.ok('nor an OAuth client ' || got, pg_temp.as_user(u, format(got, u, side), 'client') like '42501%');
    set local role anon;
    perform pg_temp.ok('nor anon ' || got, pg_temp.outcome(format(got, u, side)) like '42501%');
    reset role;
  end loop;
  got := pg_temp.archive(q, side);
  perform pg_temp.ok('a member who does not manage it cannot archive', got like '42501%', got);
  got := pg_temp.remove(q, side, 'side');
  perform pg_temp.ok('nor delete', got like '42501%', got);
  got := pg_temp.archive(x, side);
  perform pg_temp.ok('to an outsider there is no such channel', got like 'P0002%' and got = pg_temp.archive(x, gen_random_uuid()), got);
  got := pg_temp.archive(q, secret);
  perform pg_temp.ok('nor a private one to a member who is not in it', got like 'P0002%', got);
  got := pg_temp.remove(q, secret, 'secret');
  perform pg_temp.ok('nor to delete', got like 'P0002%', got);
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, secret, 'human', q, 'post');
  got := pg_temp.archive(q, secret);
  perform pg_temp.ok('in it, but not its admin: refused', got like '42501%', got);
  perform pg_temp.ok('nothing changed', not pg_temp.archived(side) and not pg_temp.archived(secret)
    and pg_temp.audits(side, 'channel.archived') + pg_temp.audits(secret, 'channel.archived') = 0);
  got := pg_temp.hub(format('select public.hub_archive_channel(%L, %L, null)', u, side));
  perform pg_temp.ok('archived is true or false', got like '22023%', got);
  perform pg_temp.ok('an admin archives a private channel', pg_temp.j(pg_temp.archive(v, secret))->>'changed' = 'true' and pg_temp.archived(secret));
  perform pg_temp.ok('and restores it', pg_temp.j(pg_temp.archive(v, secret, false))->>'changed' = 'true' and not pg_temp.archived(secret));
  -- secret stays archived from here on; bot one is not in it.
  perform pg_temp.archive(u, secret);

  -- 3. The default channel and the last one ----------------------------------------
  got := pg_temp.archive(u, gen);
  perform pg_temp.ok('the default channel is not archived', got like '55000 default_channel:%', got);
  got := pg_temp.remove(u, gen, 'general');
  perform pg_temp.ok('nor deleted', got like '55000 default_channel:%', got);
  update public.channels set name = 'lobby' where id = gen;
  got := pg_temp.archive(u, gen);
  perform pg_temp.ok('also under another name', got like '55000 default_channel:%', got);
  update public.channels set is_default = false where id = gen;
  perform pg_temp.ok('it stays the default one', (select is_default from public.channels where id = gen));
  insert into public.channels (workspace_id, name, created_by) values (ws, 'general', u) returning id into c1;
  got := pg_temp.archive(u, c1);
  perform pg_temp.ok('a new #general is one too', got like '55000 default_channel:%', got);

  insert into public.workspaces (name, owner_id) values ('Bare', x) returning id into ws2;
  insert into public.channels (workspace_id, name, created_by) values (ws2, 'first', x) returning id into c1;
  insert into public.channels (workspace_id, name, created_by) values (ws2, 'second', x) returning id into c2;
  perform pg_temp.ok('one of two is archived', pg_temp.j(pg_temp.archive(x, c2))->>'changed' = 'true');
  got := pg_temp.archive(x, c1);
  perform pg_temp.ok('the last one is not', got like '55000 last_channel:%' and not pg_temp.archived(c1), got);
  got := pg_temp.remove(x, c1, 'first');
  perform pg_temp.ok('nor deleted', got like '55000 last_channel:%', got);
  got := pg_temp.remove(x, c2, 'second');
  perform pg_temp.ok('an archived one can be deleted beside it', pg_temp.j(got)->>'deleted' = 'true', got);

  -- 4. Archiving ----------------------------------------------------------------------
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  select 'archive-test', c.id, 'mention.created', '{}', 'https://hook.example.test/', vault.create_secret('whsec_x'), now(), now() + interval '1 hour'
    from public.connectors c where c.agent_id = one;
  -- Four that the bot has in hand, then one that waits.
  hand := pg_temp.say(side, u, '@one answer me');
  hand2 := pg_temp.say(side, u, '@one just an emoji');
  hand3 := pg_temp.say(side, u, '@one with a file');
  task := pg_temp.say(side, u, '@one a task', 'task_request');
  ev := pg_temp.take(t_one, hand, one);
  ev2 := (pg_temp.event(hand2, one)).id;
  ev3 := (pg_temp.event(hand3, one)).id;
  ev_task := (pg_temp.event(task, one)).id;
  perform public.hub_ack(t_one, array[ev2, ev3, ev_task]);
  waiting := pg_temp.say(side, u, '@one waiting');
  path := ws || '/' || side || '/' || gen_random_uuid() || '-notes.txt';
  insert into storage.objects (bucket_id, name, metadata) values ('attachments', path, '{"size": 10, "mimetype": "text/plain"}');
  liked := pg_temp.say(side, u, 'look', 'text', jsonb_build_array(jsonb_build_object('path', path, 'name', 'notes.txt', 'mime', 'text/plain', 'size', 10)));
  perform pg_temp.ok('open: a member posts, reacts and uploads', pg_temp.post(q, ws, side) = 'ok:1'
    and pg_temp.as_user(q, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''👍'', %L)', liked, q)) = 'ok:1'
    and pg_temp.as_user(q, format('select public.attachment_slot_for_me(%L, ''a.txt'', ''text/plain'', 10)', side)) = 'ok:1');
  perform pg_temp.ok('open: a bot gets the files of an event', pg_temp.hub(format('select public.hub_event_attachments(%L, %s)', t_one, ev3)) like '{%'
    and pg_temp.hub(format('select public.hub_event_files(%L, %s, array[%L]::uuid[])', t_one, ev3, liked)) like '%notes.txt%');
  asked := (public.hub_request_approval(t_one, null, side, null, 'May I?', null, null, null)->>'approval_id')::uuid;
  perform pg_temp.ok('open: a bot reads, sees the channel and its file', jsonb_typeof(public.hub_bot_read(t_one, side, 5)) = 'array'
    and public.hub_bot_channels(t_one)->'channels' @> jsonb_build_array(jsonb_build_object('id', side))
    and pg_temp.hub(format('select public.hub_bot_attachment(%L, %L)', t_one, path)) like '%notes.txt%');

  got := pg_temp.archive(p, side);
  r := pg_temp.j(got);
  perform pg_temp.ok('the member who made the channel archives it', r->>'changed' = 'true' and r->>'archived' = 'true' and r->>'archived_at' is not null, got);
  perform pg_temp.ok('with who and when', (select archived_at = now() and archived_by = p from public.channels where id = side));
  got := pg_temp.archive(u, side);
  perform pg_temp.ok('again: nothing changes', pg_temp.j(got)->>'changed' = 'false' and (select archived_by = p from public.channels where id = side), got);
  select * into row_ from public.audit_log where target_id = side::text and action = 'channel.archived';
  perform pg_temp.ok('one audit entry, with the name and what was closed', pg_temp.audits(side, 'channel.archived') = 1 and row_.actor_user_id = p
    and row_.actor_kind = 'human' and row_.target_type = 'channel' and row_.workspace_id = ws and row_.detail = '{"name": "side", "failed_events": 1}', row_.detail::text);
  e := pg_temp.event(waiting, one);
  perform pg_temp.ok('what waited ends, with the reason', e.state = 'failed' and e.last_error_code = 'channel_archived', e.state::text);
  perform pg_temp.ok('what a bot has in hand stays', (pg_temp.event(hand, one)).state = 'delivered');

  -- People: reading only.
  perform pg_temp.ok('people still read it', pg_temp.as_user(q, format('select 1 from public.messages where id = %L', liked)) = 'ok:1');
  foreach msg in array array[u, v, p, q] loop
    got := pg_temp.post(msg, ws, side);
    perform pg_temp.ok('nobody posts', got like '42501%', got);
  end loop;
  perform pg_temp.ok('it looks to an outsider like none', pg_temp.post(x, ws, side) = pg_temp.post(x, ws, gen_random_uuid()), pg_temp.post(x, ws, side));
  got := pg_temp.as_user(q, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''🎉'', %L)', liked, q));
  perform pg_temp.ok('no emoji is put on a message', got like '42501%', got);
  got := pg_temp.as_user(q, format('delete from public.message_reactions where message_id = %L', liked));
  perform pg_temp.ok('nor taken back', got = 'ok:0', got);
  got := pg_temp.as_user(q, format('select public.attachment_slot_for_me(%L, ''a.txt'', ''text/plain'', 10)', side));
  perform pg_temp.ok('no upload', got like '42501%', got);
  got := pg_temp.hub(format('select public.hub_request_approval(null, %L, %L, null, ''Please'', null, null, null)', q, side));
  perform pg_temp.ok('nobody asks for an approval', got like '42501%', got);
  got := pg_temp.hub(format('select public.hub_decide_approval(%L, %L, ''approved'', null)', u, asked));
  perform pg_temp.ok('an open request is not decided', got like '55000 channel_archived:%', got);
  perform pg_temp.ok('and stays open', (select status = 'pending' and decided_by is null from public.approvals where id = asked));

  -- Bots: nothing.
  update public.delivery_events set state = 'dispatched', last_error_code = null where id = e.id; -- as if written during the archiving
  perform pg_temp.ok('a poll hands out nothing', not pg_temp.polled(t_one, waiting));
  e := pg_temp.event(waiting, one);
  perform pg_temp.ok('and closes what slipped in', e.state = 'failed' and e.last_error_code = 'channel_archived', e.state::text);
  perform pg_temp.outcome('alter table public.messages disable trigger messages_a_channel_archived');
  msg := pg_temp.say(side, u, '@one from a moment before');
  perform pg_temp.outcome('alter table public.messages enable trigger messages_a_channel_archived');
  perform pg_temp.ok('a message from that moment wakes nobody, and says why', (pg_temp.event(msg, one)).id is null and exists (
    select 1 from public.message_state_log where message_id = msg and reason_code = 'channel_archived' and (detail->>'not_woken')::boolean));
  got := pg_temp.outcome(format('select pg_temp.say(%L, %L, ''x'')', side, u));
  perform pg_temp.ok('server code writes no person''s message', got like '55000 channel_archived:%', got);

  n := (select count(*) from public.messages where channel_id = side and sender_kind = 'agent');
  got := pg_temp.bot_post(t_one, side, 'news');
  perform pg_temp.ok('a bot cannot post', got like '55000 channel_archived:%', got);
  got := pg_temp.bot_post(t_one, null, 'my answer', ev);
  perform pg_temp.ok('its reply is refused, without an error', pg_temp.j(got)->>'refused' = 'channel_archived'
    and pg_temp.j(got)->'message_id' = 'null' and pg_temp.j(got)->>'message' like 'channel_archived:%', got);
  e := pg_temp.event(hand, one);
  perform pg_temp.ok('and its event ends with the reason', e.state = 'failed' and e.last_error_code = 'channel_archived' and e.reply_message_id is null, e.state::text);
  got := pg_temp.bot_post(t_one, null, '@two do it', ev3, 'task_request');
  perform pg_temp.ok('a task for another bot is an error', got like '55000 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_request_approval(%L, null, %L, null, ''May I now?'', null, null, null)', t_one, side));
  perform pg_temp.ok('a bot cannot ask for an approval', got like '55000 channel_archived:%', got);
  perform pg_temp.ok('nothing of it was posted', (select count(*) from public.messages where channel_id = side and sender_kind = 'agent') = n);

  got := pg_temp.hub(format('select public.hub_report_status(%L, %s, ''read'', null, ''{"reaction": "👌"}'')', t_one, ev2));
  perform pg_temp.ok('an emoji for an answer: the event ends', pg_temp.j(got)->>'state' = 'replied' and not pg_temp.j(got) ? 'reaction', got);
  perform pg_temp.ok('and nothing is on the message', not exists (select 1 from public.message_reactions where message_id = hand2));
  got := pg_temp.hub(format('select public.hub_attachment_slot(%L, %L, null, ''a.txt'', ''text/plain'', 10)', t_one, side));
  perform pg_temp.ok('no upload for a new message', got like '55000 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_attachment_slot(%L, null, %s, ''a.txt'', ''text/plain'', 10)', t_one, ev3));
  perform pg_temp.ok('nor for an answer: 42501, on which connectors go on without the file', got like '42501 channel_archived:%', got);

  got := pg_temp.hub(format('select public.hub_bot_read(%L, %L, 5)', t_one, side));
  perform pg_temp.ok('a bot cannot read it', got like '55000 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_bot_attachment(%L, %L)', t_one, path));
  perform pg_temp.ok('nor its files', got like '55000 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_event_attachments(%L, %s)', t_one, ev3));
  perform pg_temp.ok('nor through an event from before', got like '42501 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_event_files(%L, %s, array[%L]::uuid[])', t_one, ev3, liked));
  perform pg_temp.ok('nor the files that came with one', got like '42501 channel_archived:%', got);
  got := pg_temp.hub(format('select public.hub_bot_read(%L, %L, 5)', t_one, secret));
  perform pg_temp.ok('of a channel it is not in it does not learn that it is archived', got like '42501%' and got not like '%archived%', got);
  got := pg_temp.hub(format('select public.hub_bot_attachment(%L, %L)', t_one, replace(path, side::text, secret::text)));
  perform pg_temp.ok('nor from a file', got like '42501%' and got not like '%archived%', got);
  got := pg_temp.hub(format('select public.hub_attachment_slot(%L, %L, null, ''a.txt'', ''text/plain'', 10)', t_one, secret));
  perform pg_temp.ok('nor from an upload', got like '42501%' and got not like '%archived%', got);
  got := public.hub_bot_channels(t_one)::text;
  perform pg_temp.ok('it is not among the bot''s channels', got not like '%' || side || '%' and got like '%' || gen || '%', got);
  got := (public.hub_register(t_one, 'test', '[]', true, false)->'channels')::text;
  perform pg_temp.ok('nor when it registers', got not like '%' || side || '%' and got like '%' || gen || '%', got);

  update private.mcp_webhook_deliveries set next_attempt_at = now() where subscription_id = 'archive-test';
  perform pg_temp.ok('(one that is in hand has a webhook to be sent)', exists (select 1 from private.mcp_webhook_deliveries d
    where d.event_id = ev3 and d.state = 'pending') and (pg_temp.event(hand3, one)).state = 'delivered');
  got := pg_temp.hub(format('select public.hub_mcp_webhook_claim(%L, 50)', hook_key));
  perform pg_temp.ok('no webhook is sent', got = '[]', got);
  got := pg_temp.hub(format('select public.hub_reassign_task(%L, %s, %L, null)', u,
    (select id from public.task_assignments where message_id = task and agent_id = one), two));
  perform pg_temp.ok('no task is given to another bot', got like '55000 channel_archived:%', got);

  delete from public.channel_members where channel_id = side and agent_id = two;
  perform pg_temp.ok('a bot can still leave, and it says so', exists (select 1 from public.messages
    where channel_id = side and sender_kind = 'system' and meta->>'event' = 'bot_left' and meta->>'agent_id' = two::text));
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, side, 'agent', two, 'post');
  -- A notice about the plan goes where its owner wrote last: that would be here.
  update public.messages set created_at = now() + interval '1 minute' where id = liked;
  perform private.plan_tell(u, 'plan_choose_bots', '{}', now());
  perform pg_temp.ok('a notice about the plan goes to a channel that is open',
    not exists (select 1 from public.messages where channel_id = side and meta->>'event' = 'plan_choose_bots')
    and exists (select 1 from public.messages m join public.channels c on c.id = m.channel_id
                 where c.workspace_id = ws and c.archived_at is null and m.meta->>'event' = 'plan_choose_bots'));
  update public.messages set created_at = now() where id = liked;
  -- Paused as well: the archive is what counts, and is what is told.
  update public.channels set paused_at = now() where id = side;
  got := pg_temp.bot_post(t_one, side, 'news');
  perform pg_temp.ok('archived and paused: archived', got like '55000 channel_archived:%', got);
  update public.channels set paused_at = null where id = side;

  -- 5. Restoring ---------------------------------------------------------------------
  got := pg_temp.archive(q, side, false);
  perform pg_temp.ok('a member who does not manage it cannot restore', got like '42501%' and pg_temp.archived(side), got);
  got := pg_temp.archive(p, side, false);
  perform pg_temp.ok('who made it does', pg_temp.j(got)->>'changed' = 'true' and pg_temp.j(got)->'archived_at' = 'null', got);
  perform pg_temp.ok('no trace of who archived it', (select archived_at is null and archived_by is null from public.channels where id = side));
  got := pg_temp.archive(p, side, false);
  perform pg_temp.ok('again: nothing changes, one audit entry', pg_temp.j(got)->>'changed' = 'false' and pg_temp.audits(side, 'channel.restored') = 1
    and pg_temp.audits(side, 'channel.archived') = 1, got);
  perform pg_temp.ok('its entry has the name', (select detail = '{"name": "side"}' from public.audit_log where target_id = side::text and action = 'channel.restored'));
  perform pg_temp.ok('what was closed does not come back', not pg_temp.polled(t_one, waiting) and (pg_temp.event(waiting, one)).state = 'failed');
  perform pg_temp.ok('people post, react and take it back', pg_temp.post(q, ws, side) = 'ok:1'
    and pg_temp.as_user(q, format('delete from public.message_reactions where message_id = %L', liked)) = 'ok:1');
  msg := pg_temp.say(side, u, '@one welcome back');
  perform pg_temp.ok('the webhook subscription works again', pg_temp.hub(format('select public.hub_mcp_webhook_claim(%L, 50)', hook_key)) like '%' || msg || '%');
  perform pg_temp.ok('a new mention wakes the bot', pg_temp.polled(t_one, msg));
  got := pg_temp.bot_post(t_one, null, 'glad to be', (pg_temp.event(msg, one)).id);
  perform pg_temp.ok('and it answers', pg_temp.j(got)->>'message_id' is not null, got);
  perform pg_temp.ok('it reads and sees the channel again', pg_temp.hub(format('select public.hub_bot_read(%L, %L, 50)', t_one, side)) like '%glad to be%'
    and public.hub_bot_channels(t_one)::text like '%' || side || '%');
  got := pg_temp.hub(format('select public.hub_decide_approval(%L, %L, ''approved'', null)', u, asked));
  perform pg_temp.ok('the open request is decided now', pg_temp.j(got)->>'status' = 'approved', got);

  -- 6. Deleting -----------------------------------------------------------------------
  foreach got in array array['Side', 'side ', '#side', ''] loop
    perform pg_temp.ok('not under the name "' || got || '"', pg_temp.remove(u, side, got) like '22023 name_mismatch:%');
  end loop;
  got := pg_temp.hub(format('select public.hub_delete_channel(%L, %L, null)', u, side));
  perform pg_temp.ok('nor without one', got like '22023 name_mismatch:%', got);
  perform pg_temp.ok('nothing was logged for those', pg_temp.audits(side, 'channel.deleted') = 0);
  msg := pg_temp.say(side, u, '@one in hand when it goes');
  ev := pg_temp.take(t_one, msg, one);
  select count(*) into n_messages from public.messages where channel_id = side;
  perform pg_temp.ok('(there is something in it)', n_messages > 5 and exists (select 1 from public.delivery_events where channel_id = side)
    and exists (select 1 from public.message_state_log where channel_id = side) and exists (select 1 from public.approvals where channel_id = side)
    and exists (select 1 from public.task_assignments where channel_id = side) and exists (select 1 from public.channel_members where channel_id = side));
  got := pg_temp.remove(p, side, 'side');
  perform pg_temp.ok('who made it, and is no owner or admin of the workspace, cannot delete it', got like '42501 workspace owner or admin required%'
    and exists (select 1 from public.channels where id = side) and pg_temp.audits(side, 'channel.deleted') = 0, got);
  got := pg_temp.remove(u, side, 'side');
  r := pg_temp.j(got);
  perform pg_temp.ok('the owner deletes it, and it does not have to be archived', r->>'deleted' = 'true' and (r->>'messages')::bigint = n_messages and r->>'files' = '1', got);
  perform pg_temp.ok('everything in it is gone', not exists (select 1 from public.channels where id = side)
    and not exists (select 1 from public.messages where channel_id = side) and not exists (select 1 from public.delivery_events where channel_id = side)
    and not exists (select 1 from public.message_state_log where channel_id = side) and not exists (select 1 from public.approvals where channel_id = side)
    and not exists (select 1 from public.task_assignments where channel_id = side) and not exists (select 1 from public.channel_members where channel_id = side));
  select * into row_ from public.audit_log where target_id = side::text and action = 'channel.deleted';
  perform pg_temp.ok('the audit entries stay', pg_temp.audits(side, 'channel.archived') = 1 and pg_temp.audits(side, 'channel.restored') = 1
    and pg_temp.audits(side, 'channel.deleted') = 1);
  perform pg_temp.ok('the last one says what went, without any text', row_.actor_user_id = u and row_.target_type = 'channel'
    and row_.detail - 'created_at' = jsonb_build_object('name', 'side', 'visibility', 'public', 'messages', n_messages, 'files', 1, 'was_archived', false)
    and row_.detail->>'created_at' is not null, row_.detail::text);
  got := pg_temp.bot_post(t_one, null, 'too late', ev);
  perform pg_temp.ok('the bot that was at work gets "event not found"', got like 'P0002%', got);
  got := pg_temp.remove(u, side, 'side');
  perform pg_temp.ok('a second time there is no such channel', got like 'P0002%' and pg_temp.audits(side, 'channel.deleted') = 1, got);
  got := pg_temp.remove(v, secret, 'secret');
  perform pg_temp.ok('an admin deletes an archived, private one, and the entry says so', got like '{%' and (select detail->>'was_archived' = 'true'
    and detail->>'visibility' = 'private' from public.audit_log where target_id = secret::text and action = 'channel.deleted'), got);
  perform pg_temp.ok('a big channel gets more time than 8 seconds', (select 'statement_timeout=120s' = any (proconfig) from pg_catalog.pg_proc
    where oid = 'public.hub_delete_channel(uuid, uuid, text)'::regprocedure));

  -- Its files: the hourly clean-up takes them once they are a day old.
  perform pg_temp.ok('a file from today waits', not public.hub_attachment_orphans(sweep_key) ? path);
  update storage.objects set created_at = now() - interval '25 hours' where bucket_id = 'attachments' and name = path;
  perform pg_temp.ok('a day later it is cleaned up', public.hub_attachment_orphans(sweep_key) ? path);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'channel_archive: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'channel_archive: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
