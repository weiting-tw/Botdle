-- Checks for the message_reactions migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare
  n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok ' || n;
exception when others then
  return sqlstate;
end;
$$;
-- As a signed-in person; p_client: through an OAuth client (an MCP agent).
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'client_id', p_client))::text, true);
  set local role authenticated;
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.react(p_user uuid, p_msg uuid, p_emoji text, p_as uuid default null) returns text language sql as $$
  select pg_temp.as_user(p_user, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, %L, %L)', p_msg, p_emoji, coalesce(p_as, p_user)));
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_type public.message_type default 'text')
returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type)
  values (p_ws, p_ch, 'human', p_user, p_body, p_type) returning id;
$$;
create function pg_temp.ev(p_msg uuid) returns bigint language sql as $$
  select id from public.delivery_events where message_id = p_msg;
$$;

do $test$
declare
  u uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); u3 uuid := gen_random_uuid(); out_ uuid := gen_random_uuid();
  ws uuid; gen uuid; priv uuid; t_ann text; t_bob text;
  m uuid; q uuid; secret uuid; bm uuid; card uuid; a jsonb; r jsonb; x text; n int; n2 int; at_ timestamptz;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select i, i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, u2, u3, out_]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(out_);
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, u2, 'member'), (ws, u3, 'member');
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws, 'private', 'private', u) returning id into priv;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by) values (ws, gen, 'human', u3, 'read', u);
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by) values (ws, gen, 'human', u2, 'post', u);
  t_ann := public.hub_pair_token(public.hub_connect_create(u, ws, 'ann', null, array[gen], '[]')->>'connect_code')->>'token';
  t_bob := public.hub_pair_token(public.hub_connect_create(u, ws, 'bob', null, array[gen], '[]')->>'connect_code')->>'token';
  m := pg_temp.say(ws, gen, u, 'hello');
  secret := pg_temp.say(ws, priv, u, 'private');

  -- 1. people
  select count(*) into n from public.delivery_events; select count(*) into n2 from public.messages;
  checks := checks + 1; x := pg_temp.react(u2, m, '👍'); if x <> 'ok 1' then failures := failures || format('a member can react: %s', x); end if;
  checks := checks + 1; if (select (workspace_id, channel_id) from public.message_reactions where message_id = m) is distinct from (ws, gen) then failures := failures || 'the channel comes from the message'::text; end if;
  select reacted_at into at_ from public.messages where id = m;
  checks := checks + 1; if at_ is null then failures := failures || 'open pages hear of it through the message'::text; end if;
  checks := checks + 1; if (select count(*) from public.delivery_events) <> n or (select count(*) from public.messages) <> n2 then failures := failures || 'a reaction is no message and wakes nobody'::text; end if;
  checks := checks + 1; x := pg_temp.react(u2, m, '👍'); if x <> '23505' then failures := failures || format('the same one twice: %s', x); end if;
  checks := checks + 1; x := pg_temp.react(u2, m, '❤️') || pg_temp.react(u, m, '👍'); if x <> 'ok 1ok 1' then failures := failures || format('another emoji, another person: %s', x); end if;
  checks := checks + 1; x := pg_temp.react(u2, m, '👌', u); if x <> '42501' then failures := failures || format('not in someone else''s name: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, format('insert into public.message_reactions (message_id, emoji, user_id, agent_id) values (%L, ''👌'', null, (select id from public.agents where handle = ''ann'' and workspace_id = %L))', m, ws)); if x <> '42501' then failures := failures || format('nor as a bot: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, format('insert into public.message_reactions (message_id, emoji, user_id, channel_id) values (%L, ''👌'', %L, %L)', secret, u2, gen)); if x <> '42501' then failures := failures || format('nor with another channel: %s', x); end if;
  checks := checks + 1; if exists (select 1 from unnest(array['ok', '收到', '👌👌', '👌 hi', '', '1', '<b>']) e where pg_temp.react(u2, m, e) <> '23514') then failures := failures || 'one emoji, no text'::text; end if;
  checks := checks + 1; if exists (select 1 from unnest(array['👌', '👌🏽', '👨‍👩‍👧', '🇹🇼', '✅']) e where pg_temp.react(u2, m, e) <> 'ok 1') then failures := failures || 'any one emoji'::text; end if;
  perform pg_temp.react(u2, m, e) from unnest(array['😂', '🎉', '👀']) e;
  checks := checks + 1; x := pg_temp.react(u2, m, '🙏'); if x <> '54000' then failures := failures || format('ten at most: %s', x); end if;

  -- who may not
  checks := checks + 1; x := pg_temp.react(u3, m, '👌'); if x <> '42501' then failures := failures || format('not who may only read: %s', x); end if;
  checks := checks + 1; x := pg_temp.react(u2, secret, '👌') || pg_temp.react(out_, m, '👌') || pg_temp.react(u2, gen_random_uuid(), '👌'); if x <> '425014250142501' then failures := failures || format('not where one can''t post, nor on nothing: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''🙏'', %L)', m, u2), 'client'); if x not in ('42501', '54000') then failures := failures || format('not through an OAuth client: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''🙏'', %L)', m, u), 'client'); if x <> '42501' then failures := failures || format('nor the owner through one: %s', x); end if;
  select id into q from public.messages where channel_id = gen and sender_kind = 'system' limit 1;
  checks := checks + 1; x := pg_temp.react(u, q, '👌'); if q is null or x <> '42501' then failures := failures || format('not on a notice: %s %s', q, x); end if;
  perform pg_temp.react(u, secret, '👀');
  checks := checks + 1; x := pg_temp.as_user(u2, 'select 1 from public.message_reactions where channel_id = ' || quote_literal(priv)) || pg_temp.as_user(out_, 'select 1 from public.message_reactions')
    || pg_temp.as_user(u, 'select 1 from public.message_reactions', 'client'); if x <> 'ok 0ok 0ok 0' then failures := failures || format('seen only by who may read there: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u3, format('select 1 from public.message_reactions where message_id = %L and emoji = ''👍''', m)); if x <> 'ok 2' then failures := failures || format('and by them: %s', x); end if;

  -- taking it back
  checks := checks + 1; x := pg_temp.as_user(u, format('delete from public.message_reactions where message_id = %L and user_id = %L', m, u2)); if x <> 'ok 0' then failures := failures || format('not someone else''s: %s', x); end if;
  select reacted_at into at_ from public.messages where id = m;
  checks := checks + 1; x := pg_temp.as_user(u2, format('delete from public.message_reactions where message_id = %L and user_id = %L', m, u2)); if x <> 'ok 10' then failures := failures || format('one''s own: %s', x); end if;
  checks := checks + 1; if (select reacted_at from public.messages where id = m) is not distinct from at_ then failures := failures || 'pages hear of that too'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('update public.message_reactions set emoji = ''🎉'' where message_id = %L', m)); if x <> '42501' then failures := failures || format('no changing: %s', x); end if;

  -- 2. bots
  m := pg_temp.say(ws, gen, u, '@ann thanks');
  select count(*) into n from public.messages where channel_id = gen;
  r := public.hub_report_status(t_ann, pg_temp.ev(m), 'read', null, '{"reaction": "👌", "body": "x"}');
  checks := checks + 1; if (r->>'state', r->>'reaction') is distinct from ('replied', '👌') then failures := failures || format('read with an emoji: %s', r); end if;
  checks := checks + 1; if (select (a.handle, x_.emoji, x_.user_id) from public.message_reactions x_ join public.agents a on a.id = x_.agent_id where message_id = m) is distinct from ('ann'::text, '👌'::text, null::uuid) then failures := failures || 'the bot''s emoji is on the message'::text; end if;
  checks := checks + 1; if (select count(*) from public.messages where channel_id = gen) <> n then failures := failures || 'and nothing is posted'::text; end if;
  checks := checks + 1; if (select detail from public.message_state_log where message_id = m and state = 'replied') is distinct from '{"no_reply": true, "reaction": "👌"}'::jsonb then failures := failures || 'the chain says so'::text; end if;
  r := public.hub_report_status(t_ann, pg_temp.ev(m), 'read', null, '{"reaction": "👍"}');
  checks := checks + 1; if (r->>'changed')::boolean or (select count(*) from public.message_reactions where message_id = m) <> 1 then failures := failures || format('an ended event takes no second one: %s', r); end if;
  m := pg_temp.say(ws, gen, u, '@ann fyi');
  checks := checks + 1; x := pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, ''{"reaction": "got it"}'')', t_ann, pg_temp.ev(m)));
    if x <> '22023' or (select state from public.delivery_events where message_id = m) <> 'dispatched' then failures := failures || format('text is no reaction: %s', x); end if;
  perform public.hub_report_status(t_ann, pg_temp.ev(m), 'processing', null, '{"reaction": "👌"}');
  checks := checks + 1; if exists (select 1 from public.message_reactions where message_id = m) or exists (select 1 from public.message_state_log where message_id = m and detail ? 'reaction') then failures := failures || 'only read reacts'::text; end if;
  perform public.hub_report_status(t_ann, pg_temp.ev(m), 'read', null, '{}');
  checks := checks + 1; if exists (select 1 from public.message_reactions where message_id = m) then failures := failures || 'an older connector''s read puts none'::text; end if;
  m := pg_temp.say(ws, gen, u, '@ann make a table', 'task_request');
  checks := checks + 1; x := pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, ''{"reaction": "👌"}'')', t_ann, pg_temp.ev(m)));
    if x <> '22023' or exists (select 1 from public.message_reactions where message_id = m) then failures := failures || format('a task needs its result: %s', x); end if;
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = (select id from public.agents where handle = 'bob' and workspace_id = ws);
  m := pg_temp.say(ws, gen, u, '@bob hi');
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = (select id from public.agents where handle = 'bob' and workspace_id = ws);
  m := pg_temp.say(ws, gen, u, '@bob hi');
  update public.channel_members set permission = 'read' where channel_id = gen and agent_id = (select id from public.agents where handle = 'bob' and workspace_id = ws);
  checks := checks + 1; x := pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, ''{"reaction": "👌"}'')', t_bob, pg_temp.ev(m)));
    if x <> '42501' then failures := failures || format('nor a bot that may only read: %s', x); end if;
  update public.channel_members set permission = 'post' where channel_id = gen and agent_id = (select id from public.agents where handle = 'bob' and workspace_id = ws);
  perform public.hub_report_status(t_bob, pg_temp.ev(m), 'read', null, '{}');

  -- bot to bot: the emoji ends it, no round is used
  m := pg_temp.say(ws, gen, u, '@ann ask bob');
  bm := (public.hub_send_message(t_ann, null, '@bob done, thanks', 'r1', pg_temp.ev(m), 'text')->>'message_id')::uuid;
  select count(*) into n from public.delivery_events;
  perform public.hub_report_status(t_bob, pg_temp.ev(bm), 'read', null, '{"reaction": "👌"}');
  checks := checks + 1; if (select count(*) from public.delivery_events) <> n or (select max(hop) from public.messages where channel_id = gen) <> 1 then failures := failures || 'no bot is woken and no round is used'::text; end if;

  -- 3. what bots see. now() stands still in a transaction, so the times are set.
  update public.messages set created_at = now() - interval '1 hour' where channel_id = gen;
  update public.messages set created_at = now() - interval '10 minutes' where id = bm;
  update public.message_reactions set created_at = now() - interval '1 minute';
  perform pg_temp.react(u, bm, '👍');
  m := pg_temp.say(ws, gen, u, '@ann go on');
  r := public.hub_poll(t_ann, 0, 50, true)->'events';
  select e->'reactions' into r from jsonb_array_elements(r) e where e->'message'->>'id' = m::text;
  checks := checks + 1; if jsonb_array_length(r) <> 1 or r->0->>'emoji' <> '👍' or r->0->'sender'->>'kind' <> 'human' or r->0->'sender'->>'display_name' <> 'owner'
    or r->0->'message'->>'body' <> '@bob done, thanks' then failures := failures || format('a bot is told what people put on its message, not what bots did: %s', r); end if;
  m := pg_temp.say(ws, gen, u, '@bob and you');
  select e->'reactions' into r from jsonb_array_elements(public.hub_poll(t_bob, 0, 50, true)->'events') e where e->'message'->>'id' = m::text;
  checks := checks + 1; if r <> '[]' then failures := failures || format('and nobody else''s: %s', r); end if;
  update public.message_reactions set created_at = now() - interval '20 minutes' where message_id = bm;
  m := pg_temp.say(ws, gen, u, '@ann again');
  select e->'reactions' into r from jsonb_array_elements(public.hub_poll(t_ann, 0, 50, true)->'events') e where e->'message'->>'id' = m::text;
  checks := checks + 1; if r <> '[]' then failures := failures || format('only since it last wrote: %s', r); end if;
  select e->'reactions' into r from jsonb_array_elements(public.hub_bot_read(t_ann, gen, 50)) e where e->>'id' = bm::text;
  checks := checks + 1; if (select array_agg(e->>'from' order by e->>'from') from jsonb_array_elements(r) e) is distinct from array['@bob', 'owner'] then failures := failures || format('read_channel has who and what: %s', r); end if;

  -- a deleted message takes its reactions along
  delete from public.messages where id = bm;
  checks := checks + 1; if exists (select 1 from public.message_reactions where message_id = bm) then failures := failures || 'gone with the message'::text; end if;

  -- a request for approval: no emoji decides it, and its bot is told of none
  update public.workspace_members set display_name = 'Amy' where workspace_id = ws and user_id = u2;
  bm := (public.hub_send_message(t_ann, gen, 'Which one?', 'r3', null, 'text')->>'message_id')::uuid;
  a := public.hub_request_approval(t_ann, null, gen, null, 'Delete the old site', null, null, null);
  card := (a->>'message_id')::uuid;
  update public.messages set created_at = now() - interval '1 hour' where channel_id = gen;
  update public.messages set created_at = now() - interval '10 minutes' where id in (bm, card);
  perform pg_temp.react(u, bm, '❤️');
  update public.message_reactions set created_at = now() - interval '2 minutes' where message_id = bm;
  -- Newer than the one above, and more of them than hub_poll hands over.
  perform pg_temp.react(u, card, e) from unnest(array['👍', '✅', '👌', '🎉', '👀', '🙏', '😂', '❤️']) e;
  perform pg_temp.react(u2, card, '👍');
  insert into public.message_reactions (message_id, emoji, agent_id)
  select card, '👌', id from public.agents where workspace_id = ws and handle = 'bob';
  update public.message_reactions set created_at = now() - interval '1 minute' where message_id = card;
  m := pg_temp.say(ws, gen, u, '@ann may you?');
  select e->'reactions' into r from jsonb_array_elements(public.hub_poll(t_ann, 0, 50, true)->'events') e where e->'message'->>'id' = m::text;
  checks := checks + 1; if (select array_agg((e->'message'->>'id') || ' ' || (e->>'emoji')) from jsonb_array_elements(r) e) is distinct from array[bm || ' ❤️']
    then failures := failures || format('nothing from a request, and it crowds out nothing: %s', r); end if;
  checks := checks + 1; if (select status from public.approvals where id = (a->>'approval_id')::uuid) is distinct from 'pending' then failures := failures || 'a thumbs-up approves nothing'::text; end if;

  -- read_channel shows them all, and who is who. As the mcp function calls it.
  perform pg_temp.say(ws, gen, u2, 'hi from Amy');
  perform public.hub_send_message(t_bob, gen, 'hi from bob', 'r4', null, 'text');
  set local role service_role;
  r := public.hub_bot_read(t_ann, gen, 50);
  reset role;
  -- Each emoji of 👍 and 👌 on the card: its giver's `from`, and whether `sender` is the one on their messages.
  select jsonb_agg(jsonb_build_array(g->>'emoji', g->>'from', g->'sender'->>'kind', g->'sender'->>'role', g->'sender'->>'agent_handle',
           g->'sender' = (select o->'sender' from jsonb_array_elements(r) o where o->>'text' = t.said limit 1)) order by g->>'from', g->>'emoji')
    into r
    from jsonb_array_elements(r) e, jsonb_array_elements(e->'reactions') g
    join (values ('owner', '@ann may you?'), ('Amy（member）', 'hi from Amy'), ('@bob', 'hi from bob')) t(who, said) on t.who = g->>'from'
   where e->>'id' = card::text and g->>'emoji' in ('👍', '👌');
  checks := checks + 1; if r is distinct from jsonb_build_array(
      '["👌", "@bob", "agent", null, "bob", true]'::jsonb, '["👍", "Amy（member）", "human", "member", null, true]'::jsonb,
      '["👌", "owner", "human", "owner", null, true]'::jsonb, '["👍", "owner", "human", "owner", null, true]'::jsonb)
    then failures := failures || format('read_channel says who gave each: %s', r); end if;
  delete from public.message_reactions where channel_id = gen;

  -- with message text encrypted
  perform private.message_key_use((select key_id from private.message_key_new()));
  m := pg_temp.say(ws, gen, u, '@ann secret plan?');
  bm := (public.hub_send_message(t_ann, null, 'Shall I send it?', 'r2', pg_temp.ev(m), 'text')->>'message_id')::uuid;
  update public.messages set created_at = now() - interval '10 minutes' where channel_id = gen;
  x := pg_temp.react(u, bm, '👍');
  m := pg_temp.say(ws, gen, u, '@ann well?');
  select e->'reactions' into r from jsonb_array_elements(public.hub_poll(t_ann, 0, 50, true)->'events') e where e->'message'->>'id' = m::text;
  checks := checks + 1; if x <> 'ok 1' or r->0->'message'->>'body' is distinct from 'Shall I send it?' then failures := failures || format('encrypted text is read for the bot: %s %s', x, r); end if;

  if cardinality(failures) > 0 then
    raise exception '% of % checks failed: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'MESSAGE REACTIONS: % checks passed', checks;
end;
$test$;
rollback;
