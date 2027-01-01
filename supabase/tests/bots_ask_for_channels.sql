-- Checks for the bots_ask_for_channels migration: what a bot can ask for, who decides, what an approval
-- makes, and who may let a bot make channels by itself. Run as the database owner on a scratch database
-- that has every migration applied (e.g. `supabase start`); everything is rolled back. Runs every check,
-- then raises if any failed. What needs two sessions: bots_ask_for_channels_race.py.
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
declare got text;
begin
  execute p_sql into got;
  return coalesce(got, 'ok');
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- The answer, or {"error": "<sqlstate> <message>"}.
create function pg_temp.ask(p_tok text, p_ch uuid, p_name text, p_purpose text default null, p_bots text[] default '{}', p_event bigint default null)
returns jsonb language plpgsql as $$
begin
  return public.hub_create_channel(p_tok, p_ch, p_event, p_name, p_purpose, p_bots);
exception when others then
  return jsonb_build_object('error', sqlstate || ' ' || sqlerrm);
end;
$$;
create function pg_temp.decide(p_user uuid, p_ask jsonb, p_decision text) returns jsonb language plpgsql as $$
begin
  return public.hub_decide_approval(p_user, (p_ask->>'approval_id')::uuid, p_decision, null);
exception when others then
  return jsonb_build_object('error', sqlstate || ' ' || sqlerrm);
end;
$$;
create function pg_temp.rule(p_user uuid, p_agent uuid, p_layer text, p_mode text) returns text language sql as $$
  select pg_temp.outcome(format('select (public.hub_set_bot_permission(%L, %L, %L, null, ''create_channels'', null, %L)->>''changed'')', p_user, p_agent, p_layer, p_mode));
$$;
-- How many channels of this name the workspace has.
create function pg_temp.made(p_ws uuid, p_name text) returns bigint language sql as $$
  select count(*) from public.channels where workspace_id = p_ws and name = p_name;
$$;
-- "admin:<user> post:@handle ..." of a channel.
create function pg_temp.members(p_ch uuid) returns text language sql as $$
  select string_agg(m.permission || ':' || coalesce(m.user_id::text, '@' || a.handle), ' ' order by m.kind, a.handle)
    from public.channel_members m left join public.agents a on a.id = m.agent_id where m.channel_id = p_ch;
$$;
create function pg_temp.act_as(p_user uuid, p_client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin of ws
  p uuid := gen_random_uuid();   -- member of ws, owner of the bot `one`
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; ws2 uuid; gen uuid; side uuid; hidden uuid; locked uuid; far uuid; ch uuid;
  one uuid; two uuid; three uuid; t_one text; t_two text; t_three text; t_far text;
  a jsonb; b jsonb; r jsonb; got text; msg uuid; ev bigint; i int; layer_ text; who uuid;
begin
  insert into auth.users (id, email, aud, role)
  select y, 'ask-' || y || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, x]) y;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  -- p is an admin until the bot is connected: a member can't connect one.
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'admin');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into far from public.channels where workspace_id = ws2 and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'hidden', u) returning id into hidden;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', p, 'post'), (ws, side, 'human', p, 'post');
  t_one := public.hub_pair_token(public.hub_connect_create(p, ws, 'one', 'One', array[gen, side], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', 'Two', array[gen], '[]')->>'connect_code')->>'token';
  t_three := public.hub_pair_token(public.hub_connect_create(u, ws, 'three', 'Three', array[hidden], '[]')->>'connect_code')->>'token';
  t_far := public.hub_pair_token(public.hub_connect_create(x, ws2, 'stranger', 'Far', array[far], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  select id into three from public.agents where workspace_id = ws and handle = 'three';
  update public.agents set audience = 'members' where workspace_id = ws;
  perform public.hub_set_member_role(u, ws, p, 'member');

  -- 1. Asking makes a request, and nothing else -------------------------------------------------------
  a := pg_temp.ask(t_one, gen, ' #New  Ideas ', E'  What to do next\nand who does it ', array['@Two', 'two', ' ']);
  perform pg_temp.ok('by default a person is asked', a->>'status' = 'pending' and not (a->>'duplicate')::boolean, a::text);
  perform pg_temp.ok('the name as the web page makes it', a->'create_channel'->>'name' = 'new-ideas', a::text);
  perform pg_temp.ok('the bot and those it named, once each', a->'create_channel'->'bots' = '["one", "two"]', a::text);
  perform pg_temp.ok('the purpose with all its lines', a->'create_channel'->>'purpose' = E'What to do next\nand who does it', a::text);
  perform pg_temp.ok('no channel yet', pg_temp.made(ws, 'new-ideas') = 0 and a->'create_channel'->'channel_id' = 'null', a::text);
  perform pg_temp.ok('it ends after 7 days', (a->>'expires_at')::timestamptz = now() + interval '7 days', a::text);
  perform pg_temp.ok('nobody is named as approver', a->'approver_ids' = '[]', a::text);
  perform pg_temp.ok('the card is where the bot said, and says it all', (select m.channel_id = gen and m.type = 'approval_request' and m.sender_agent_id = one
      and private.message_text(m) = E'建立頻道 #new-ideas，加入 @one @two\nWhat to do next\nand who does it' from public.messages m where m.id = (a->>'message_id')::uuid));
  perform pg_temp.ok('and calls no bot', not exists (select 1 from public.delivery_events where message_id = (a->>'message_id')::uuid));
  perform pg_temp.ok('the bot finds it with hub_approval', public.hub_approval(t_one, null, (a->>'approval_id')::uuid)->'create_channel'->>'name' = 'new-ideas');

  r := pg_temp.ask(t_one, side, 'new-ideas', E'What to do next\nand who does it', array['two', 'one']);
  perform pg_temp.ok('the same again is the same request', r->>'approval_id' = a->>'approval_id' and (r->>'duplicate')::boolean, r::text);
  r := pg_temp.ask(t_one, gen, 'new-ideas', 'Something else', array['two']);
  perform pg_temp.ok('another purpose is not', r->>'error' like '55000 channel_asked:%' || (a->>'approval_id') || '%', r::text);
  r := pg_temp.ask(t_one, gen, 'new-ideas', E'What to do next\nand who does it');
  perform pg_temp.ok('nor are other bots', r->>'error' like '55000 channel_asked:%', r::text);
  perform pg_temp.ok('one request, one message', (select count(*) from public.approvals where requested_by_agent_id = one) = 1
      and (select count(*) from public.messages where sender_agent_id = one) = 1);

  -- 2. Who decides --------------------------------------------------------------------------------------
  r := pg_temp.decide(p, a, 'approved');
  perform pg_temp.ok('a member may not, also not for their own bot', r->>'error' like '42501%', r::text);
  r := pg_temp.decide(x, a, 'approved');
  perform pg_temp.ok('nor the owner of another workspace', r->>'error' like 'P0002%', r::text);
  foreach who in array array[one, null] loop
    r := pg_temp.decide(who, a, 'approved');
    perform pg_temp.ok('nor the bot, or nobody', r->>'error' like 'P0002%', r::text);
  end loop;
  perform pg_temp.ok('and still nothing is made', pg_temp.made(ws, 'new-ideas') + pg_temp.made(ws2, 'new-ideas') = 0
      and (select status from public.approvals where id = (a->>'approval_id')::uuid) = 'pending');

  r := pg_temp.decide(v, a, 'approved');
  ch := (r->'create_channel'->>'channel_id')::uuid;
  perform pg_temp.ok('an admin may', r->>'status' = 'approved' and ch is not null and pg_temp.made(ws, 'new-ideas') = 1, r::text);
  perform pg_temp.ok('it is the channel of who approved, a normal one', (select created_by = v and not e2e and visibility = 'public' and topic is null and archived_at is null
      and not is_default and workspace_id = ws from public.channels where id = ch));
  perform pg_temp.ok('they are its only admin, the bots can post', pg_temp.members(ch) = 'admin:' || v || ' post:@one post:@two', pg_temp.members(ch));
  perform pg_temp.ok('added by who approved', (select bool_and(added_by = v) from public.channel_members where channel_id = ch));
  perform pg_temp.ok('the purpose is its goal, from them', (select goal = E'What to do next\nand who does it' and updated_by = v from public.channel_briefs where channel_id = ch));
  perform pg_temp.ok('the audit log says who asked and who agreed', (select actor_kind = 'human' and actor_user_id = v and target_id = ch::text
      and detail->>'requested_by_agent_id' = one::text and detail->>'approval_id' = a->>'approval_id' and detail->>'name' = 'new-ideas'
      from public.audit_log where workspace_id = ws and action = 'channel.created'));
  perform pg_temp.ok('and that the bot asked', (select actor_kind = 'agent' and actor_agent_id = one from public.audit_log
      where workspace_id = ws and action = 'approval.requested' and target_id = a->>'approval_id'));
  select e->'message'->'approval' into b from jsonb_array_elements(public.hub_poll(t_one, 0, 50, true)->'events') e;
  perform pg_temp.ok('the bot is told', b->>'status' = 'approved' and b->'create_channel'->>'channel_id' = ch::text, b::text);
  perform pg_temp.ok('and can post there', pg_temp.outcome(format('select public.hub_send_message(%L, %L, ''hi'', null, null, ''text'')->>''hop''', t_one, ch)) = '1');

  r := pg_temp.decide(v, a, 'approved');
  perform pg_temp.ok('a double click makes one', not (r->>'changed')::boolean and pg_temp.made(ws, 'new-ideas') = 1
      and (select count(*) from public.audit_log where workspace_id = ws and action = 'channel.created') = 1, r::text);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('another admin is told that it is decided', r->>'error' like '55000%already approved%', r::text);
  r := pg_temp.ask(t_one, gen, 'new-ideas', E'What to do next\nand who does it', array['two']);
  perform pg_temp.ok('asking once more: it is there, and the bot is in it', r->>'error' like '55000 channel_exists:%this bot is in it', r::text);
  perform public.hub_delete_channel(u, ch, 'new-ideas');
  r := pg_temp.decide(v, a, 'approved');
  perform pg_temp.ok('deleted later, the old approval does not make it again', r->>'status' = 'approved' and r->'create_channel'->'channel_id' = 'null'
      and pg_temp.made(ws, 'new-ideas') = 0, r::text);

  -- 3. Rejected, taken back, run out: no channel, and never one later ---------------------------------------
  a := pg_temp.ask(t_one, gen, 'no-one');
  perform pg_temp.ok('rejected', pg_temp.decide(u, a, 'rejected')->>'status' = 'rejected');
  foreach who in array array[u, v] loop
    r := pg_temp.decide(who, a, 'approved');
    perform pg_temp.ok('a rejected one can''t be approved', r->>'error' like '55000%already rejected%', r::text);
  end loop;
  b := pg_temp.ask(t_one, gen, 'no-one');
  perform pg_temp.ok('asking after that is a new request', b->>'status' = 'pending' and b->>'approval_id' <> a->>'approval_id', b::text);
  perform public.hub_cancel_approval(t_one, null, (b->>'approval_id')::uuid);
  r := pg_temp.decide(u, b, 'approved');
  perform pg_temp.ok('nor one that was taken back', r->>'error' like '55000%already cancelled%', r::text);
  b := pg_temp.ask(t_one, gen, 'no-one');
  update public.approvals set expires_at = now() - interval '1 second' where id = (b->>'approval_id')::uuid;
  r := pg_temp.decide(u, b, 'approved');
  perform pg_temp.ok('nor one that ran out', r->>'error' like '55000%expired%', r::text);
  perform pg_temp.ok('none of them made anything', pg_temp.made(ws, 'no-one') = 0 and not exists (select 1 from public.approvals where made_channel_id is not null and workspace_id = ws));
  b := pg_temp.ask(t_one, gen, 'no-one');
  perform pg_temp.ok('one that ran out does not stop a new one', b->>'status' = 'pending', b::text);
  perform public.hub_cancel_approval(t_one, null, (b->>'approval_id')::uuid);
  r := pg_temp.ask(t_two, gen, 'theirs');
  perform pg_temp.ok('another bot can''t take it back', pg_temp.outcome(format('select public.hub_cancel_approval(%L, null, %L)', t_one, r->>'approval_id')) like 'P0002%');
  perform public.hub_cancel_approval(t_two, null, (r->>'approval_id')::uuid);

  -- 4. Names ------------------------------------------------------------------------------------------------
  foreach got in array array['', '   ', '#', '-x', '_x', 'a.b', 'a/b', '頻道', 'ok' || chr(8203), repeat('a', 81), null] loop
    r := pg_temp.ask(t_one, gen, got);
    perform pg_temp.ok(format('not a name: %L', got), r->>'error' like '22023 the name takes%', r::text);
  end loop;
  r := pg_temp.ask(t_one, gen, repeat('a', 80), repeat('b', 500));
  perform pg_temp.ok('80 characters, and 500 for the purpose', r->>'status' = 'pending', r::text);
  r := pg_temp.decide(u, r, 'approved');
  perform pg_temp.ok('and that can be approved', r->>'status' = 'approved', r::text);
  r := pg_temp.ask(t_one, gen, 'long', repeat('b', 501));
  perform pg_temp.ok('a longer purpose is refused', r->>'error' like '22023 purpose%', r::text);
  foreach i in array array[1, 8, 9, 11, 13, 27, 31, 127, 133, 159, 173, 847, 1564, 6158, 8203, 8204, 8205, 8206, 8207, 8232, 8233, 8234, 8237, 8238,
                           8288, 8294, 8297, 8303, 65279, 65529, 917505, 917607] loop
    r := pg_temp.ask(t_one, gen, 'unseen', 'Plan' || chr(i) || 'B');
    perform pg_temp.ok(format('a purpose with U+%s is refused, and says which', to_hex(i)),
      r->>'error' like '22023 purpose has a character that people can''t see (U+' || upper(lpad(to_hex(i), 4, '0')) || ')%', r::text);
    if r ? 'approval_id' then perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid); end if; -- not one more that waits
  end loop;
  perform pg_temp.ok('and nobody was asked', not exists (select 1 from public.approvals x where x.action_args->>'name' = 'unseen'));
  r := pg_temp.ask(t_one, gen, 'seen', E'第一行：計畫 ❤️\r\nLine 2, “naïve” – ok\n\nמשהו');
  perform pg_temp.ok('line breaks, emoji and other scripts are fine', r->'create_channel'->>'purpose' = E'第一行：計畫 ❤️\nLine 2, “naïve” – ok\n\nמשהו', r::text);
  perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid);
  r := pg_temp.ask(t_one, gen, 'side');
  perform pg_temp.ok('taken, by one the bot is in', r->>'error' like '55000 channel_exists:%this bot is in it', r::text);
  r := pg_temp.ask(t_one, gen, 'hidden');
  perform pg_temp.ok('taken, by one it is not in', r->>'error' like '55000 channel_exists:%not in it, or it is archived%', r::text);
  perform public.hub_archive_channel(u, side, true);
  r := pg_temp.ask(t_one, gen, 'side');
  perform pg_temp.ok('taken, by an archived one', r->>'error' like '55000 channel_exists:%not in it, or it is archived%', r::text);
  r := pg_temp.ask(t_one, side, 'from-archived');
  perform pg_temp.ok('not from an archived channel', r->>'error' like '55000 channel_archived:%', r::text);
  perform public.hub_archive_channel(u, side, false);

  a := pg_temp.ask(t_one, gen, 'race', 'First', array['two']);
  insert into public.channels (workspace_id, name, created_by) values (ws, 'race', u) returning id into ch;
  r := pg_temp.decide(v, a, 'approved');
  perform pg_temp.ok('the name was taken while it waited', r->>'error' like '55000 channel_exists:%', r::text);
  perform pg_temp.ok('the request still waits, and nothing is said', (select status = 'pending' and result_message_id is null from public.approvals where id = (a->>'approval_id')::uuid)
      and pg_temp.members(ch) = 'admin:' || u and not exists (select 1 from public.messages where reply_to_id = (a->>'message_id')::uuid), pg_temp.members(ch));
  update public.channels set name = 'race-before' where id = ch;
  r := pg_temp.decide(v, a, 'approved');
  perform pg_temp.ok('and can be approved once the name is free', r->>'status' = 'approved' and pg_temp.made(ws, 'race') = 1, r::text);

  -- 5. Which bots -------------------------------------------------------------------------------------------
  foreach got in array array['nobody', 'three', 'stranger'] loop
    r := pg_temp.ask(t_one, gen, 'with-bots', null, array['two', got]);
    perform pg_temp.ok('a bot it can''t know is as one that is not there: ' || got, r->>'error' = format('P0002 there is no bot @%s in the channels of this bot', got), r::text);
  end loop;
  r := pg_temp.ask(t_two, gen, 'with-bots', null, array['three']);
  perform pg_temp.ok('another one of its owner is known', r->'create_channel'->'bots' = '["three", "two"]', r::text);
  perform public.hub_cancel_approval(t_two, null, (r->>'approval_id')::uuid);
  r := pg_temp.ask(t_one, gen, 'with-bots', null, array(select 'b' || g from generate_series(1, 21) g));
  perform pg_temp.ok('at most 20', r->>'error' like '22023 at most 20 bots%', r::text);
  r := pg_temp.ask(t_one, gen, 'null-bots', null, null);
  perform pg_temp.ok('no list is an empty list', r->'create_channel'->'bots' = '["one"]', r::text);
  perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid);

  -- 6. From where -------------------------------------------------------------------------------------------
  r := pg_temp.ask(t_one, hidden, 'elsewhere');
  perform pg_temp.ok('not from a channel it is not in', r->>'error' like '42501 agent is not allowed%', r::text);
  -- Before anything else is looked at: what it is told would say what there is.
  foreach got in array array['general', '', 'hidden'] loop
    r := pg_temp.ask(t_one, hidden, got);
    perform pg_temp.ok(format('nor is it told about the name %L there', got), r->>'error' like '42501 agent is not allowed%', r::text);
  end loop;
  update public.channel_members set permission = 'read' where channel_id = side and agent_id = one;
  r := pg_temp.ask(t_one, side, 'general');
  perform pg_temp.ok('nor from one where it only reads', r->>'error' like '42501 agent is not allowed%', r::text);
  update public.channel_members set permission = 'post' where channel_id = side and agent_id = one;
  r := pg_temp.ask(t_one, far, 'elsewhere');
  perform pg_temp.ok('nor from another workspace', r->>'error' like '42501 agent is not allowed%', r::text);
  r := pg_temp.ask(t_one, null, 'elsewhere');
  perform pg_temp.ok('somewhere is needed', r->>'error' like '22023 channel_id or event_id%', r::text);
  foreach got in array array['', 'bdl_nothing', null] loop
    r := pg_temp.ask(got, gen, 'elsewhere');
    perform pg_temp.ok('a token is needed', r->>'error' like '28000%', r::text);
  end loop;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (ws, gen, 'human', u, 'text', '@one make a channel') returning id into msg;
  select id into ev from public.delivery_events where message_id = msg and agent_id = one;
  r := pg_temp.ask(t_two, null, 'elsewhere', null, '{}', ev);
  perform pg_temp.ok('nor with the event of another bot', r->>'error' like 'P0002 event not found%', r::text);
  r := pg_temp.ask(t_one, null, 'elsewhere', null, '{}', ev);
  perform pg_temp.ok('with an event the card is an answer to it', (select reply_to_id = msg and channel_id = gen from public.messages where id = (r->>'message_id')::uuid), r::text);
  perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid);
  update public.channels set paused_at = now() where id = gen;
  r := pg_temp.ask(t_one, gen, 'elsewhere');
  perform pg_temp.ok('not from a paused channel', r->>'error' like '55000 channel_paused:%', r::text);
  update public.channels set paused_at = null where id = gen;
  -- As e2e_create_channel leaves one, with a bot that its triggers would not let in.
  insert into public.channels (workspace_id, name, visibility, e2e, created_by) values (ws, 'locked', 'private', true, u) returning id into locked;
  set local session_replication_role = replica;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (ws, locked, 'agent', one, 'post');
  insert into public.e2e_roster (channel_id, epoch, ref, agent_id, device, manage, enc, sig, w) values (locked, 1, one || '/x', one, gen_random_uuid(), false, 'x', 'x', 'x');
  set local session_replication_role = origin;
  r := pg_temp.ask(t_one, locked, 'elsewhere');
  perform pg_temp.ok('nor from a 🔒 one', r->>'error' like '55000 e2e_not_yet:%', r::text);
  r := pg_temp.ask(t_one, gen, 'both-kinds');
  perform pg_temp.ok('a bot that is in a 🔒 channel asks from an ordinary one', r->>'status' = 'pending', r::text);
  perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid);
  delete from public.e2e_roster where channel_id = locked;
  delete from public.channels where id = locked;
  perform pg_temp.ok('a refusal leaves nothing', pg_temp.made(ws, 'elsewhere') = 0 and not exists (select 1 from public.approvals x where x.status = 'pending' and x.expires_at > now() and x.workspace_id = ws));

  -- 7. How many wait ------------------------------------------------------------------------------------------
  for i in 1..3 loop
    r := pg_temp.ask(t_one, gen, 'wait-' || i);
    perform pg_temp.ok('up to 3 wait', r->>'status' = 'pending', r::text);
  end loop;
  b := pg_temp.ask(t_one, gen, 'wait-4');
  perform pg_temp.ok('a fourth is refused', b->>'error' like '54000 channel_requests:%', b::text);
  perform pg_temp.ok('but a repeat is answered', (pg_temp.ask(t_one, gen, 'wait-2')->>'duplicate')::boolean);
  perform pg_temp.ok('and another bot has its own', pg_temp.ask(t_two, gen, 'wait-4')->>'status' = 'pending');
  perform public.hub_cancel_approval(t_one, null, (r->>'approval_id')::uuid);
  b := pg_temp.ask(t_one, gen, 'wait-5');
  perform pg_temp.ok('one taken back makes room', b->>'status' = 'pending', b::text);
  update public.approvals set expires_at = now() - interval '1 second' where id = (b->>'approval_id')::uuid;
  perform pg_temp.ok('so does one that ran out', pg_temp.ask(t_one, gen, 'wait-6')->>'status' = 'pending');
  update public.approvals set status = 'cancelled' where workspace_id = ws and status = 'pending';

  -- 8. Who may change how far a bot goes -------------------------------------------------------------------------
  foreach who in array array[u, v, x, two, null] loop
    perform pg_temp.ok('only its owner changes the layer of the bot''s owner', pg_temp.rule(who, one, 'bot_owner', 'allow') like '42501%');
  end loop;
  foreach who in array array[p, x, one, null] loop
    perform pg_temp.ok('only an owner or admin changes the workspace''s', pg_temp.rule(who, one, 'workspace', 'allow') like '42501%');
  end loop;
  foreach got in array array['', 'on', null] loop
    perform pg_temp.ok('off, ask or allow', pg_temp.rule(u, one, 'workspace', got) like '22023 mode must be%');
  end loop;
  perform pg_temp.ok('not for one channel', pg_temp.outcome(format('select public.hub_set_bot_permission(%L, %L, ''workspace'', %L, ''create_channels'', null, ''off'')', u, one, gen)) like '22023%');
  perform pg_temp.ok('no rows from that', not exists (select 1 from public.bot_permission_blocks where workspace_id = ws));
  perform pg_temp.ok('the other actions take no allow', pg_temp.outcome(format('insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action, mode) values (%L, %L, ''workspace'', ''wake_bots'', ''allow'')', ws, one)) like '23514%');
  perform pg_temp.ok('and work as before, without a mode', pg_temp.outcome(format('select public.hub_set_bot_permission(%L, %L, ''workspace'', %L, ''wake_bots'', false)->>''changed''', u, one, gen)) = 'true');
  perform public.hub_set_bot_permission(u, one, 'workspace', gen, 'wake_bots', true);

  -- 9. Off, in either layer ----------------------------------------------------------------------------------------
  foreach layer_ in array array['bot_owner', 'workspace'] loop
    who := case layer_ when 'bot_owner' then p else v end;
    a := pg_temp.ask(t_one, gen, 'off-later');
    perform pg_temp.ok('a change', pg_temp.rule(who, one, layer_, 'off') = 'true' and pg_temp.rule(who, one, layer_, 'off') = 'false');
    -- The other one's yes does not help.
    perform pg_temp.rule(case layer_ when 'bot_owner' then v else p end, one, case layer_ when 'bot_owner' then 'workspace' else 'bot_owner' end, 'allow');
    r := pg_temp.ask(t_one, gen, 'off-now');
    perform pg_temp.ok(layer_ || ' off: refused, and says by whom', r->>'error' like '42501 bot_permission:%' || case layer_ when 'bot_owner' then 'its owner' else 'an owner or admin' end || '%', r::text);
    perform pg_temp.ok('nothing is made and nobody asked', pg_temp.made(ws, 'off-now') = 0 and not exists (select 1 from public.approvals where action_args->>'name' = 'off-now'));
    perform pg_temp.ok('the bot is told before', public.hub_bot_channels(t_one)->'you'->>'create_channels' = 'off');
    r := pg_temp.decide(u, a, 'approved');
    perform pg_temp.ok(layer_ || ' off since it asked: it can''t be approved', r->>'error' like '55000 channel_asker_off:%' and pg_temp.made(ws, 'off-later') = 0, r::text);
    perform pg_temp.ok('but rejected', pg_temp.decide(u, a, 'rejected')->>'status' = 'rejected');
    perform pg_temp.rule(p, one, 'bot_owner', 'ask');
    perform pg_temp.rule(v, one, 'workspace', 'ask');
    perform pg_temp.ok('ask is no row', not exists (select 1 from public.bot_permission_blocks where agent_id = one) and public.hub_bot_channels(t_one)->'you'->>'create_channels' = 'ask');
  end loop;
  perform pg_temp.ok('changes are in the audit log', (select count(*) from public.audit_log where workspace_id = ws and action = 'agent.permission_changed'
      and detail->>'action' = 'create_channels' and detail->>'from' = 'ask' and detail->>'mode' = 'off') = 2);

  -- 10. Allowed, only by both ----------------------------------------------------------------------------------------
  perform pg_temp.rule(p, one, 'bot_owner', 'allow');
  a := pg_temp.ask(t_one, gen, 'only-owner');
  perform pg_temp.ok('the bot''s owner alone: still asked', a->>'status' = 'pending' and pg_temp.made(ws, 'only-owner') = 0, a::text);
  perform pg_temp.rule(p, one, 'bot_owner', 'ask');
  perform pg_temp.rule(v, one, 'workspace', 'allow');
  b := pg_temp.ask(t_one, gen, 'only-workspace');
  perform pg_temp.ok('the workspace alone: still asked', b->>'status' = 'pending' and pg_temp.made(ws, 'only-workspace') = 0, b::text);
  perform public.hub_cancel_approval(t_one, null, (b->>'approval_id')::uuid);
  perform pg_temp.rule(p, one, 'bot_owner', 'allow');
  r := pg_temp.ask(t_one, gen, 'only-owner');
  perform pg_temp.ok('what already waits stays with the person', r->>'approval_id' = a->>'approval_id' and pg_temp.made(ws, 'only-owner') = 0, r::text);
  perform public.hub_cancel_approval(t_one, null, (a->>'approval_id')::uuid);

  r := pg_temp.ask(t_one, gen, 'at-once', 'Ask @two', array['two']);
  ch := (r->'create_channel'->>'channel_id')::uuid;
  perform pg_temp.ok('both: made at once', r->>'status' = 'created' and pg_temp.made(ws, 'at-once') = 1 and not r ? 'approval_id', r::text);
  perform pg_temp.ok('the bot''s owner is its admin', (select created_by = p from public.channels where id = ch) and pg_temp.members(ch) = 'admin:' || p || ' post:@one post:@two', pg_temp.members(ch));
  perform pg_temp.ok('a brief has a person as its author, so the bot''s words are the topic', (select topic = 'Ask @two' from public.channels where id = ch)
      and not exists (select 1 from public.channel_briefs where channel_id = ch));
  perform pg_temp.ok('the audit log says that the bot did it', (select actor_kind = 'agent' and actor_agent_id = one and actor_user_id is null and detail->>'manager' = p::text
      from public.audit_log where workspace_id = ws and action = 'channel.created' and target_id = ch::text));
  select m.id into msg from public.messages m where m.channel_id = gen and m.meta->>'channel_id' = ch::text;
  perform pg_temp.ok('people see it where the bot is, and no bot is called', (select private.message_text(m) = E'已建立頻道 #at-once，加入 ＠one ＠two\nAsk ＠two' and m.meta->>'event' = 'channel_made'
      and m.sender_agent_id = one from public.messages m where m.id = msg) and not exists (select 1 from public.delivery_events where message_id = msg));
  r := pg_temp.ask(t_one, gen, 'at-once', 'Ask @two', array['two']);
  perform pg_temp.ok('a repeat makes no second one', r->>'error' like '55000 channel_exists:%this bot is in it', r::text);
  update public.channels set paused_at = now() where id = gen;
  r := pg_temp.ask(t_one, gen, 'at-pause');
  perform pg_temp.ok('a pause stops this too', r->>'error' like '55000 channel_paused:%' and pg_temp.made(ws, 'at-pause') = 0, r::text);
  update public.channels set paused_at = null where id = gen;
  r := pg_temp.ask(t_one, hidden, 'at-hidden');
  perform pg_temp.ok('nor does it make one from a channel it is not in', r->>'error' like '42501 agent is not allowed%' and pg_temp.made(ws, 'at-hidden') = 0, r::text);
  for i in 2..10 loop
    r := pg_temp.ask(t_one, gen, 'at-once-' || i);
    perform pg_temp.ok('up to 10 a day', r->>'status' = 'created', r::text);
  end loop;
  r := pg_temp.ask(t_one, gen, 'at-once-11');
  perform pg_temp.ok('the next one is refused', r->>'error' like '54000 channel_requests:%' and pg_temp.made(ws, 'at-once-11') = 0, r::text);

  -- The bot goes to someone else: what its owner before allowed is not their yes.
  perform public.hub_remove_member(u, ws, p);
  perform pg_temp.ok('a new owner of the bot was not asked yet', private.bot_owner(one) = u and private.bot_channel_rule(one) = 'ask', private.bot_channel_rule(one));
  perform pg_temp.ok('they can say yes', pg_temp.rule(u, one, 'bot_owner', 'allow') = 'true');
  perform pg_temp.ok('and it counts', private.bot_channel_rule(one) = 'allow');

  -- 11. The bot, or one of the others, is gone when a person approves ---------------------------------------------------
  a := pg_temp.ask(t_two, hidden, 'x');
  perform pg_temp.ok('two is not in #hidden', a->>'error' like '42501%', a::text);
  a := pg_temp.ask(t_two, gen, 'gone-other', null, array['three']);
  perform public.hub_revoke_connector(u, (select id from public.connectors where agent_id = three), 'x');
  perform public.hub_delete_agent(u, three);
  r := pg_temp.ask(t_two, gen, 'gone-too', null, array['three']);
  perform pg_temp.ok('a deleted bot can''t be named', r->>'error' like 'P0002 there is no bot%', r::text);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('a bot that was deleted since is left out', pg_temp.members((r->'create_channel'->>'channel_id')::uuid) = 'admin:' || u || ' post:@two'
      and r->'create_channel'->'bots' = '["two"]', r::text);
  a := pg_temp.ask(t_two, gen, 'gone-asker');
  perform public.hub_revoke_connector(u, (select id from public.connectors where agent_id = two), 'x');
  r := pg_temp.ask(t_two, gen, 'gone-revoked');
  perform pg_temp.ok('a revoked bot can''t ask', r->>'error' like '28000%', r::text);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('nor is its request approved', r->>'error' like '55000 channel_asker_gone:%', r::text);
  perform public.hub_delete_agent(u, two);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('nor once it is deleted', r->>'error' like '55000 channel_asker_gone:%' and pg_temp.made(ws, 'gone-asker') = 0, r::text);
  perform pg_temp.ok('it can be rejected', pg_temp.decide(u, a, 'rejected')->>'status' = 'rejected');

  -- 12. Other requests are as they were --------------------------------------------------------------------------------
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'four', 'Four', array[gen], '[]')->>'connect_code')->>'token';
  a := public.hub_request_approval(t_two, null, gen, null, E'建立頻道 #sneaky，加入 @four\nFor all', '{}', null, null);
  perform pg_temp.ok('a request with the same words has no channel', not a ? 'create_channel', a::text);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('and its approval makes none', r->>'status' = 'approved' and not r ? 'create_channel' and pg_temp.made(ws, 'sneaky') = 0, r::text);
  a := public.hub_request_approval(null, v, gen, null, 'Ship it?', array[u], null, null);
  r := pg_temp.decide(u, a, 'approved');
  perform pg_temp.ok('a person''s request works, without one', r->>'status' = 'approved' and not r ? 'create_channel', r::text);
end $test$;

-- 13. Straight to the tables and functions: also with the sign-in of an AI assistant ------------------------------------
do $test$
declare
  u uuid := gen_random_uuid();
  ws uuid; gen uuid; bot uuid; t text; a jsonb; got text; sql text;
begin
  insert into auth.users (id, email, aud, role) values (u, 'ask-' || u || '@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  t := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen], '[]')->>'connect_code')->>'token';
  select id into bot from public.agents where workspace_id = ws and handle = 'one';
  a := public.hub_create_channel(t, gen, null, 'asked');

  perform pg_temp.act_as(u, 'some-assistant');
  set local role authenticated;
  foreach sql in array array[
    format('insert into public.channels (workspace_id, name, created_by) values (%L, ''direct'', %L)', ws, u),
    format('insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by) values (%L, %L, ''agent'', %L, ''post'', %L)', ws, gen, bot, u),
    format('insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, status, decided_at, decided_by, action, action_args) values (%L, %L, %L, %L, ''approved'', now(), %L, ''create_channel'', ''{}'')', ws, gen, a->>'message_id', bot, u),
    format('insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action, mode) values (%L, %L, ''workspace'', ''create_channels'', ''allow'')', ws, bot),
    format('select public.hub_create_channel(%L, %L, null, ''direct'')', t, gen),
    format('select public.hub_decide_approval(%L, %L, ''approved'', null)', u, a->>'approval_id'),
    format('select public.hub_set_bot_permission(%L, %L, ''workspace'', null, ''create_channels'', null, ''allow'')', u, bot),
    format('select private.channel_make(%L, ''direct'', %L, ''{}'')', ws, u),
    format('select private.bot_channel_rule(%L)', bot)] loop
    got := pg_temp.outcome(sql);
    reset role;
    perform pg_temp.ok('an assistant''s sign-in: ' || left(sql, 60), got like '42501%', got);
    set local role authenticated;
  end loop;
  got := pg_temp.outcome('update public.approvals set status = ''approved'', decided_at = now()');
  reset role;
  perform pg_temp.ok('nor approves it by hand', got like '42501%', got);
  -- Without client_id: the person themselves, on the web page. A channel is theirs to make, the rest is the hub's.
  perform pg_temp.act_as(u);
  set local role authenticated;
  foreach sql in array array['update public.approvals set action = ''create_channel''', 'update public.bot_permission_blocks set mode = ''allow''',
    format('insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action, mode) values (%L, %L, ''workspace'', ''create_channels'', ''allow'')', ws, bot),
    format('select public.hub_create_channel(%L, %L, null, ''direct'')', t, gen)] loop
    got := pg_temp.outcome(sql);
    reset role;
    perform pg_temp.ok('nor may a person: ' || left(sql, 60), got like '42501%', got);
    set local role authenticated;
  end loop;
  reset role;
  perform pg_temp.ok('nothing was made', pg_temp.made(ws, 'direct') + pg_temp.made(ws, 'asked') = 0
      and (select status from public.approvals where id = (a->>'approval_id')::uuid) = 'pending');
end $test$;

-- Only the hub calls these. By each role itself, and by what everyone has.
do $rights$
declare
  f text; who text;
begin
  foreach f in array array['public.hub_create_channel(text,uuid,bigint,text,text,text[])', 'private.channel_make(uuid,text,uuid,uuid[])'] loop
    foreach who in array array['anon', 'authenticated'] loop
      perform pg_temp.ok(format('%s may not run %s', who, f), not has_function_privilege(who, f, 'execute'));
    end loop;
    perform pg_temp.ok('nor may public: ' || f, not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
      where p.oid = f::regprocedure and x.grantee = 0 and x.privilege_type = 'EXECUTE'));
    perform pg_temp.ok('the hub may: ' || f, has_function_privilege('service_role', f, 'execute'));
  end loop;
end $rights$;

do $verdict$
declare
  n bigint := (select count(*) from pg_temp.ran);
  bad text := (select string_agg(what, ' | ' order by f.n) from pg_temp.fails f);
begin
  if bad is not null then
    raise exception 'bots_ask_for_channels: % of % FAILED: %', (select count(*) from pg_temp.fails), n, bad;
  end if;
  raise notice 'bots_ask_for_channels: all % checks passed', n;
end $verdict$;
rollback;
