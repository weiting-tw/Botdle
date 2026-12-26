-- Checks for 20261227030000_mention_people.sql: what calls a person, what is stored of it, whom it
-- wakes (nobody), the limit of a bot, and what bots are told. The notification itself: push.sql.
-- Run as the database owner on a scratch database with every migration applied; everything is
-- rolled back. Runs every check, then raises if any failed.
begin;

create temp table results (n serial, name text, ok boolean, got text) on commit drop;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, p_got is not distinct from p_want, coalesce(p_got, '(null)') || '  want ' || coalesce(p_want, '(null)'));
$$;
create temp table who (name text primary key, id uuid not null) on commit drop;
create function pg_temp.u(p_name text) returns uuid language sql stable as $$ select id from who where name = p_name $$;
create temp table c (ws uuid, gen uuid, side uuid, other_ws uuid) on commit drop;
grant select on c to authenticated;
create temp table bots (handle text primary key, id uuid, token text) on commit drop;
create function pg_temp.tok(p_bot text) returns text language sql stable as $$ select token from bots where handle = p_bot $$;
-- <@id> of someone.
create function pg_temp.at(p_name text) returns text language sql stable as $$ select '<@' || pg_temp.u(p_name) || '>' $$;

-- What the web page does: a signed-in person's insert, through RLS and grants. The id, or the refusal.
create function pg_temp.try_say(p_name text, p_body text, p_channel uuid default null, p_type text default 'text', p_more text default '', p_values text default '') returns text language plpgsql as $$
declare
  k text := gen_random_uuid()::text; ch uuid := coalesce(p_channel, (select gen from c)); w uuid := (select ws from c); u uuid := pg_temp.u(p_name);
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type, idempotency_key%s) values (%L, %L, ''human'', %L, %L, %L, %L%s)',
      p_more, w, ch, u, p_body, p_type, k, p_values);
  exception when others then
    reset role;
    return sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return (select id::text from public.messages where idempotency_key = k);
end;
$$;
create function pg_temp.say(p_name text, p_body text, p_channel uuid default null, p_type text default 'text') returns uuid language sql as $$
  select pg_temp.try_say(p_name, p_body, p_channel, p_type)::uuid;
$$;
create function pg_temp.bot_says(p_bot text, p_body text, p_channel uuid default null, p_key text default null) returns jsonb language sql as $$
  select public.hub_send_message(pg_temp.tok(p_bot), coalesce(p_channel, (select gen from c)), p_body, p_key, null, null);
$$;
create function pg_temp.id(p jsonb) returns uuid language sql immutable as $$ select (p->>'message_id')::uuid $$;
-- Not stable: they are asked about a message that the same expression has just sent.
create function pg_temp.text(p_message uuid) returns text language sql as $$ select private.message_text(m) from public.messages m where m.id = p_message $$;
-- Who is called, and the text at each place: "ann=@Ann, ben=@Ben Bell (quiet)".
create function pg_temp.called(p_message uuid) returns text language sql as $$
  select coalesce(string_agg(coalesce(w.name, e->>'id') || '=' || substr(private.message_text(m), (e->>'at')::int + 1, (e->>'len')::int)
                             || case when e ? 'quiet' then ' (quiet)' else '' end, ', ' order by n), '')
    from public.messages m, jsonb_array_elements(m.mentioned_people) with ordinality x (e, n)
    left join who w on w.id = (e->>'id')::uuid
   where m.id = p_message;
$$;
-- The bots a message woke, by handle.
create function pg_temp.woken(p_message uuid) returns text language sql as $$
  select coalesce(string_agg(distinct a.handle, ',' order by a.handle), '')
    from public.delivery_events d join public.agents a on a.id = d.agent_id where d.message_id = p_message;
$$;
create function pg_temp.names(p_message uuid) returns text language sql as $$
  select coalesce(string_agg(a.handle, ',' order by a.handle), '') from public.messages m join public.agents a on a.id = any (m.mentioned_agent_ids) where m.id = p_message;
$$;
-- What a bot is told: "ann true, ben false | the tokens that called nobody".
create function pg_temp.told(p jsonb) returns text language sql as $$
  select case when p ? 'people' or p ? 'people_not_called' then
    (select coalesce(string_agg(w.name || ' ' || (e->>'notified'), ', ' order by n), '') from jsonb_array_elements(p->'people') with ordinality x (e, n) join who w on w.id = (e->>'user_id')::uuid)
    || ' | ' || (select coalesce(string_agg(coalesce(w.name, e), ', ' order by n), '') from jsonb_array_elements_text(p->'people_not_called') with ordinality x (e, n) left join who w on w.id::text = lower(e)) end;
$$;

-- olga owns the workspace, adam is an admin, ann, ben and cat are members; cat is not in #general,
-- and only adam and olga read #side. zoe owns another workspace.
do $$
declare
  n text; o uuid; w uuid; g uuid; s uuid; h text;
begin
  foreach n in array array['olga', 'adam', 'ann', 'ben', 'cat', 'zoe'] loop
    insert into who values (n, gen_random_uuid());
    insert into auth.users (id, email, aud, role) values (pg_temp.u(n), n || '@mention.example.test', 'authenticated', 'authenticated');
  end loop;
  o := pg_temp.u('olga');
  w := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  select id into g from public.channels where workspace_id = w and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role)
  values (w, pg_temp.u('adam'), 'admin'), (w, pg_temp.u('ann'), 'member'), (w, pg_temp.u('ben'), 'member'), (w, pg_temp.u('cat'), 'member');
  insert into public.channels (workspace_id, name, visibility) values (w, 'side', 'private') returning id into s;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', pg_temp.u('ann')), (w, g, 'human', pg_temp.u('ben'));
  insert into c values (w, g, s, (public.hub_bootstrap(pg_temp.u('zoe'))->'workspace'->>'id')::uuid);
  delete from public.channel_members where channel_id = g and kind = 'agent'; -- the built-in echo bot
  foreach h in array array['codex', 'hermes', 'owner', 'member', 'ann'] loop
    insert into bots (handle, token) select h, public.hub_pair_token(public.hub_connect_create(o, w, h, null, array[g, s], '[]')->>'connect_code')->>'token';
    update bots b set id = a.id from public.agents a where a.workspace_id = w and a.handle = h and b.handle = h;
    update public.agents set audience = 'members' where id = (select id from bots where handle = h);
  end loop;
end;
$$;

-- ---- 1. What calls a person ------------------------------------------------------------------
do $$
declare
  m uuid; w uuid; r jsonb; x text;
begin
  select ws into w from c;
  update public.workspace_members set display_name = 'Ann Lee' where workspace_id = w and user_id = pg_temp.u('ann');
  update public.workspace_members set display_name = 'b@n' where workspace_id = w and user_id = pg_temp.u('ben');
  m := pg_temp.say('olga', 'hi ' || pg_temp.at('ann') || ', look');
  perform pg_temp.want('the name is in the text', pg_temp.text(m), 'hi @Ann Lee, look');
  perform pg_temp.want('the id and the place are stored', (select mentioned_people::text from public.messages where id = m),
    jsonb_build_array(jsonb_build_object('id', pg_temp.u('ann'), 'at', 3, 'len', 8))::text);
  perform pg_temp.want('an id in capitals', pg_temp.called(pg_temp.say('olga', upper(pg_temp.at('ann')))), 'ann=@Ann Lee');
  perform pg_temp.want('typed by hand it is only text', pg_temp.called(pg_temp.say('olga', '@Ann Lee and ＠ann <@Ann> <@> <@' || left(pg_temp.u('ann')::text, 35) || '>')), '');
  m := pg_temp.say('olga', pg_temp.at('ben') || pg_temp.at('ann') || ' x ' || pg_temp.at('ben'));
  perform pg_temp.want('an @ in a name is written so that it wakes no bot', pg_temp.text(m), '@b＠n@Ann Lee x @b＠n');
  perform pg_temp.want('two people, one of them twice, side by side', pg_temp.called(m), 'ben=@b＠n, ann=@Ann Lee, ben=@b＠n');
  perform pg_temp.want('yourself', pg_temp.called(pg_temp.say('ann', pg_temp.at('ann'))), 'ann=@Ann Lee');

  -- Who can't be called.
  m := pg_temp.say('olga', 'and ' || pg_temp.at('cat'));
  perform pg_temp.want('who can''t read the channel is not called, the text stays as typed', pg_temp.text(m) || '/' || pg_temp.called(m), 'and ' || pg_temp.at('cat') || '/');
  m := pg_temp.say('olga', 'and ' || pg_temp.at('ann') || pg_temp.at('adam'), (select side from c));
  perform pg_temp.want('nor in another channel; an admin reads them all', pg_temp.text(m) || '/' || pg_temp.called(m), 'and ' || pg_temp.at('ann') || '@admin/adam=@admin');
  m := pg_temp.say('olga', 'and ' || pg_temp.at('zoe'));
  perform pg_temp.want('someone of another workspace stays as typed', pg_temp.text(m) || '/' || pg_temp.called(m), 'and ' || pg_temp.at('zoe') || '/');
  m := pg_temp.say('olga', '<@00000000-0000-4000-8000-000000000000>');
  perform pg_temp.want('nobody''s id too', pg_temp.text(m) || '/' || pg_temp.called(m), '<@00000000-0000-4000-8000-000000000000>/');

  -- Not from the page, and whatever the server writes there is replaced.
  perform pg_temp.want('a page can''t write the column', pg_temp.try_say('olga', 'hi', null, 'text', ', mentioned_people',
    format(', ''[{"id":"%s","at":0,"len":2}]''', pg_temp.u('ann'))), '42501');
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('olga'), 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    update public.messages set mentioned_people = '[]' where channel_id = (select gen from c);
    x := 'updated';
  exception when others then
    x := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.want('nor change it', x, '42501');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, mentioned_people)
  select ws, gen, 'human', pg_temp.u('olga'), 'plain', jsonb_build_array(jsonb_build_object('id', pg_temp.u('ann'), 'at', 0, 'len', 5)) from c returning id into m;
  perform pg_temp.want('a value that comes along is replaced', pg_temp.called(m), '');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, mentioned_people)
  select ws, gen, 'human', pg_temp.u('olga'), pg_temp.at('ben'), jsonb_build_array(jsonb_build_object('id', pg_temp.u('ann'), 'at', 0, 'len', 5)) from c returning id into m;
  perform pg_temp.want('also next to a real one', pg_temp.called(m), 'ben=@b＠n');

  -- Read as the rest of the row: by the page, and with Realtime.
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('ann'), 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*)::text into x from public.messages where mentioned_people <> '[]' and channel_id = (select gen from c);
  reset role;
  perform pg_temp.want('ann''s page reads it', (x::int > 3)::text, 'true');
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('cat'), 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*)::text into x from public.messages where mentioned_people <> '[]';
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.want('cat''s does not', x, '0');
  perform pg_temp.want('Realtime sends it', (select count(*)::text from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'messages' and 'mentioned_people' = any (attnames)), '1');
end;
$$;

-- ---- 2. Names ---------------------------------------------------------------------------------
do $$
declare
  m uuid; w uuid;
begin
  select ws into w from c;
  m := pg_temp.say('olga', pg_temp.at('ann') || ' hi');
  update public.workspace_members set display_name = 'Anna' where workspace_id = w and user_id = pg_temp.u('ann');
  perform pg_temp.want('renamed: the old text stays, and the place and id with it', pg_temp.called(m), 'ann=@Ann Lee');
  perform pg_temp.want('a new message has the new name', pg_temp.called(pg_temp.say('olga', pg_temp.at('ann'))), 'ann=@Anna');
  -- Two people the text can't tell apart.
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, gen, 'human', pg_temp.u('cat') from c;
  update public.workspace_members set display_name = null where workspace_id = w and user_id in (pg_temp.u('ben'), pg_temp.u('cat'));
  m := pg_temp.say('olga', pg_temp.at('cat') || ' and ' || pg_temp.at('ben'));
  perform pg_temp.want('two without a name: the role in the text, the right ids', pg_temp.text(m) || '/' || pg_temp.called(m), '@member and @member/cat=@member, ben=@member');
  update public.workspace_members set display_name = 'Ann' where workspace_id = w and user_id = pg_temp.u('ben');
  update public.workspace_members set display_name = 'Ann B' where workspace_id = w and user_id = pg_temp.u('cat');
  m := pg_temp.say('olga', pg_temp.at('cat') || pg_temp.at('ben') || ' ' || pg_temp.at('ann'));
  perform pg_temp.want('names that begin alike', pg_temp.text(m) || '/' || pg_temp.called(m), '@Ann B@Ann @Anna/cat=@Ann B, ben=@Ann, ann=@Anna');
  delete from public.channel_members where user_id = pg_temp.u('cat');
  update public.workspace_members set display_name = null where workspace_id = w and user_id in (pg_temp.u('ben'), pg_temp.u('cat'));
end;
$$;

-- ---- 3. Places in the text --------------------------------------------------------------------
do $$
declare
  m uuid; k uuid; t text;
begin
  m := pg_temp.say('olga', '👩‍👩‍👧 請看 ' || pg_temp.at('ann') || E'，\n謝謝🙏 ' || pg_temp.at('ben'));
  perform pg_temp.want('after emoji and Chinese', pg_temp.called(m), 'ann=@Anna, ben=@member');
  perform pg_temp.want('counted in code points', (select mentioned_people->0->>'at' from public.messages where id = m), '9');
  select key_id into k from private.message_key_new();
  perform private.message_key_use(k);
  m := pg_temp.say('olga', '🔥 中文 ' || pg_temp.at('ann') || ' ok ' || pg_temp.at('ben') || '。');
  perform pg_temp.want('the text is encrypted', (select (body = '' and body_enc is not null)::text from public.messages where id = m), 'true');
  perform pg_temp.want('and says the same', pg_temp.text(m) || '/' || pg_temp.called(m), '🔥 中文 @Anna ok @member。/ann=@Anna, ben=@member');
  perform pg_temp.want('no name stands beside it', (select (mentioned_people::text like '%Ann%')::text from public.messages where id = m), 'false');
  perform private.message_key_stop();

  -- A name can be longer than what stood for it. The message is posted anyway.
  t := repeat('x', 31950);
  update public.workspace_members set display_name = repeat('n', 40) where user_id = pg_temp.u('ann') and workspace_id = (select ws from c);
  m := pg_temp.say('olga', t || pg_temp.at('ann'));
  perform pg_temp.want('a long name that fits', right(pg_temp.called(m), 46), 'ann=@' || repeat('n', 40) || '');
  m := pg_temp.say('olga', rpad(t, 31961, 'x') || pg_temp.at('ann'));
  perform pg_temp.want('one that does not fit stays as typed', char_length(pg_temp.text(m)) || '/' || pg_temp.called(m), '32000/');
  update public.workspace_members set display_name = 'Anna' where user_id = pg_temp.u('ann') and workspace_id = (select ws from c);
  perform pg_temp.want('too long was refused before and is now', pg_temp.try_say('olga', repeat('x', 32001) || ' '), '23514');
end;
$$;

-- ---- 4. <@owner>, and bots --------------------------------------------------------------------
do $$
declare
  r jsonb; m uuid; w uuid; n int;
begin
  select ws into w from c;
  r := pg_temp.bot_says('codex', 'done, <@owner>');
  perform pg_temp.want('<@owner> from a bot is the person who owns it', pg_temp.text(pg_temp.id(r)) || '/' || pg_temp.called(pg_temp.id(r)), 'done, @owner/olga=@owner');
  update public.agents set created_by = pg_temp.u('ben') where id = (select id from bots where handle = 'hermes');
  r := pg_temp.bot_says('hermes', '<@owner> <@Owner>');
  perform pg_temp.want('the owner of this bot, not of the workspace', pg_temp.called(pg_temp.id(r)), 'ben=@member, ben=@member');
  m := pg_temp.say('olga', '<@owner> hello');
  perform pg_temp.want('from a person it is only text', pg_temp.text(m) || '/' || pg_temp.called(m), '<@owner> hello/');
  perform pg_temp.want('and wakes the bot @owner, as it did before', pg_temp.woken(m), 'owner');

  perform pg_temp.want('a bot is told who was called', pg_temp.told(pg_temp.bot_says('codex', pg_temp.at('ann') || ' ' || pg_temp.at('cat') || pg_temp.at('zoe') || pg_temp.at('ann'))), 'ann true | cat, zoe');
  r := pg_temp.bot_says('codex', 'x ' || pg_temp.at('ann'));
  perform pg_temp.want('with the name as bots get it', r->'people'->>0, jsonb_build_object('user_id', pg_temp.u('ann'), 'display_name', 'Anna（member）', 'notified', true)::text);
  perform pg_temp.want('nothing is said when nobody was to be called', pg_temp.told(pg_temp.bot_says('codex', 'hi @Anna')), null);

  -- The same call again.
  r := pg_temp.bot_says('codex', '<@owner> ' || pg_temp.at('ann') || pg_temp.at('cat'), null, 'k1');
  update public.workspace_members set display_name = 'Later' where workspace_id = w and user_id = pg_temp.u('ann');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, gen, 'human', pg_temp.u('cat') from c;
  perform pg_temp.want('sent once', pg_temp.told(r), 'olga true, ann true | cat');
  r := pg_temp.bot_says('codex', '<@owner> ' || pg_temp.at('ann') || pg_temp.at('cat'), null, 'k1');
  perform pg_temp.want('sent again: told what the first one did', (r->>'duplicate') || ' ' || pg_temp.told(r), 'true olga true, ann true | cat');
  perform pg_temp.want('and there is one message', (select count(*)::text from public.messages where idempotency_key = 'k1'), '1');
  delete from public.channel_members where user_id = pg_temp.u('cat');
  update public.workspace_members set display_name = 'Anna' where workspace_id = w and user_id = pg_temp.u('ann');

  -- A task.
  r := public.hub_send_task(pg_temp.tok('codex'), (select gen from c), '@hermes do it, ' || pg_temp.at('ben') || ' knows', 'k2', null, null, now() + interval '1 hour', 'goal');
  perform pg_temp.want('a task calls too, and says so', pg_temp.told(r) || '/' || pg_temp.called(pg_temp.id(r)) || '/' || pg_temp.woken(pg_temp.id(r)), 'ben true | /ben=@member/hermes');
  n := (select count(*) from public.messages);
  perform public.hub_reassign_task(pg_temp.u('olga'), (select id from public.task_assignments where message_id = pg_temp.id(r)), (select id from bots where handle = 'owner'), null);
  perform pg_temp.want('given to another bot: no new message', ((select count(*) from public.messages) - n)::text || '/' || pg_temp.called(pg_temp.id(r)), '0/ben=@member');

  -- Whom a bot can call.
  r := public.hub_bot_people(pg_temp.tok('codex'));
  perform pg_temp.want('the people of a channel, by role and name', (select string_agg(w.name || ':' || (p->>'role') || ':' || coalesce(p->>'name', '-') || ':' || (p->>'display_name'), ' ' order by o)
    from jsonb_array_elements(r->((select gen from c)::text)) with ordinality x (p, o) join who w on w.id = (p->>'user_id')::uuid), 'olga:owner:-:owner adam:admin:-:admin ann:member:Anna:Anna（member） ben:member:-:member');
  perform pg_temp.want('four things of each', (select string_agg(k, ' ' order by k) from jsonb_object_keys(r->((select gen from c)::text)->0) k), 'display_name name role user_id');
  perform pg_temp.want('only who can read it', jsonb_array_length(r->(select id::text from public.channels where name = 'side' and workspace_id = (select ws from c)))::text, '2');
  -- It is written as one join. Here is the rule itself, and the form of a sender: they must agree.
  perform pg_temp.want('the same people as the rule says, as senders look', r::text, (select jsonb_object_agg(ch.id, (
      select coalesce(jsonb_agg(private.hub_sender(ch.workspace_id, 'human', wm.user_id, null, null) - 'kind' - 'agent_handle' order by wm.role, wm.display_name, wm.user_id), '[]')
        from public.workspace_members wm where wm.workspace_id = ch.workspace_id and private.person_in_channel(wm.user_id, ch.id, false)))::text
    from public.channel_members m join public.channels ch on ch.id = m.channel_id
   where m.agent_id = (select id from bots where handle = 'codex') and ch.archived_at is null));
  perform pg_temp.want('the list of channels, which every post asks for, has no people',
    (select bool_or(x ? 'people')::text from jsonb_array_elements(public.hub_bot_channels(pg_temp.tok('codex'))->'channels') x), 'false');
end;
$$;

-- ---- 5. Limits ----------------------------------------------------------------------------------
do $$
declare
  r jsonb; i int; ids uuid[] := '{}'; u uuid; s text := ''; m uuid; x text := '';
begin
  for i in 1..11 loop
    u := gen_random_uuid();
    insert into auth.users (id, email, aud, role) values (u, 'p' || i || '@mention.example.test', 'authenticated', 'authenticated');
    insert into who values ('p' || i, u);
    insert into public.workspace_members (workspace_id, user_id, role) select ws, u, 'admin' from c;
    s := s || '<@' || u || '>' || case when i = 1 then '<@' || u || '>' else '' end;
  end loop;
  r := pg_temp.bot_says('hermes', s || '<@' || pg_temp.u('p2') || '>');
  perform pg_temp.want('ten people, however often each; the eleventh is only text',
    (select count(*) || ' ' || count(distinct e->>'id') from public.messages, jsonb_array_elements(mentioned_people) e where id = pg_temp.id(r))
    || ' ' || (r->>'people_not_called') || ' ' || pg_temp.text(pg_temp.id(r)), '12 10 ["' || pg_temp.u('p11') || '"] ' || repeat('@admin', 13));
  m := pg_temp.say('olga', s);
  perform pg_temp.want('of a person''s message too', (select count(distinct e->>'id')::text from public.messages, jsonb_array_elements(mentioned_people) e where id = m), '10');
  m := pg_temp.say('olga', repeat(pg_temp.at('ann'), 101));
  perform pg_temp.want('a hundred places', (select jsonb_array_length(mentioned_people) || ' ' || (length(pg_temp.text(id)) / 5) from public.messages where id = m), '100 101');

  -- codex and ann. Quiet ones don't count, or it would never end.
  delete from public.messages where sender_agent_id is not null;
  for i in 1..5 loop
    x := x || pg_temp.told(pg_temp.bot_says('codex', pg_temp.at('ann') || pg_temp.at('ann'), case when i > 3 then (select gen from c) end)) || ' ';
  end loop;
  perform pg_temp.bot_says('codex', 'nobody');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, side, 'human', pg_temp.u('ann') from c;
  x := x || pg_temp.told(pg_temp.bot_says('codex', pg_temp.at('ann'), (select side from c)));
  perform pg_temp.want('six messages in an hour call', x, repeat('ann true |  ', 5) || 'ann true | ');
  r := pg_temp.bot_says('codex', 'seven ' || pg_temp.at('ann') || pg_temp.at('ben'));
  perform pg_temp.want('the seventh is posted, and quiet, for ann alone; other channels count', pg_temp.told(r) || '/' || pg_temp.text(pg_temp.id(r)) || '/' || pg_temp.called(pg_temp.id(r)),
    'ann false, ben true | /seven @Anna@member/ann=@Anna (quiet), ben=@member');
  perform pg_temp.want('another bot is not affected', pg_temp.told(pg_temp.bot_says('hermes', pg_temp.at('ann'))), 'ann true | ');
  m := null;
  for i in 1..8 loop m := pg_temp.say('olga', pg_temp.at('ann')); end loop;
  perform pg_temp.want('nor a person', pg_temp.called(m), 'ann=@Anna');
  -- The six are more than an hour old, the quiet one is not.
  update public.messages set created_at = now() - interval '61 minutes'
   where sender_agent_id = (select id from bots where handle = 'codex') and not mentioned_people @> '[{"quiet": true}]';
  perform pg_temp.want('an hour later it calls again', pg_temp.told(pg_temp.bot_says('codex', pg_temp.at('ann'))), 'ann true | ');
  for i in 1..5 loop r := pg_temp.bot_says('codex', pg_temp.at('ann')); end loop;
  perform pg_temp.want('a quiet one does not count', pg_temp.told(r), 'ann true | ');
  perform pg_temp.want('and then the limit is there again', pg_temp.told(pg_temp.bot_says('codex', pg_temp.at('ann'))), 'ann false | ');
end;
$$;

-- ---- 6. Which bots wake: as if no person were in it -----------------------------------------------
do $$
declare
  m uuid; r jsonb; w uuid; x text;
begin
  select ws into w from c;
  update public.workspace_members set display_name = 'codex' where workspace_id = w and user_id = pg_temp.u('ann');
  -- Names and roles that are bots' handles: codex, owner, member.
  m := pg_temp.say('adam', pg_temp.at('ann') || ' ' || pg_temp.at('olga') || ' ' || pg_temp.at('ben'));
  perform pg_temp.want('the text has the handles of three bots', pg_temp.text(m), '@codex @owner @member');
  perform pg_temp.want('and wakes none', pg_temp.woken(m) || '/' || pg_temp.names(m), '/');
  perform pg_temp.want('nor of a bot', pg_temp.woken(pg_temp.id(pg_temp.bot_says('hermes', pg_temp.at('ann') || ' ' || pg_temp.at('olga') || pg_temp.at('ben')))), '');
  r := pg_temp.bot_says('codex', 'look <@owner>');
  perform pg_temp.want('<@owner> does not wake the bot @owner', pg_temp.woken(pg_temp.id(r)) || '/' || pg_temp.names(pg_temp.id(r)) || '/' || pg_temp.called(pg_temp.id(r)), '//olga=@owner');
  perform pg_temp.want('@owner does, as before', pg_temp.woken(pg_temp.id(pg_temp.bot_says('codex', 'look @owner'))), 'owner');
  update public.agents set handle = pg_temp.u('ben')::text where handle = 'member' and workspace_id = w;
  perform pg_temp.want('nor does an id that is a bot''s handle', pg_temp.woken(pg_temp.say('olga', pg_temp.at('ben'))), '');
  update public.agents set handle = 'member' where handle = pg_temp.u('ben')::text and workspace_id = w;
  m := pg_temp.say('olga', pg_temp.at('ann') || '@hermes ' || pg_temp.at('olga') || ' @codex');
  perform pg_temp.want('the bots next to people wake', pg_temp.woken(m) || '/' || pg_temp.called(m), 'codex,hermes/ann=@codex, olga=@owner');
  m := pg_temp.say('olga', '@all and ' || pg_temp.at('ann'));
  perform pg_temp.want('@all is every bot, and calls no more people', pg_temp.woken(m) || '/' || pg_temp.called(m), 'ann,codex,hermes,member,owner/ann=@codex');
  perform pg_temp.want('@all alone calls nobody', pg_temp.called(pg_temp.say('olga', '@all')), '');
  perform pg_temp.want('bots among themselves call nobody', pg_temp.called(pg_temp.id(pg_temp.bot_says('hermes', '@codex @owner your turn'))), '');
  update public.channels set human_wake_policy = 'all_agents' where id = (select gen from c);
  x := pg_temp.woken(pg_temp.say('olga', 'hi'));
  perform pg_temp.want('where a person''s message wakes every bot it still does', pg_temp.woken(pg_temp.say('olga', 'hi ' || pg_temp.at('ann'))), x);
  perform pg_temp.want('... which is all of them', x, 'ann,codex,hermes,member,owner');
  update public.channels set human_wake_policy = 'mentions_only' where id = (select gen from c);
end;
$$;

-- ---- 7. Where nothing is read --------------------------------------------------------------------
do $$
declare
  m uuid; r jsonb; w uuid; l uuid;
begin
  select ws into w from c;
  r := public.hub_request_approval(pg_temp.tok('codex'), null, (select gen from c), null, 'may I? <@owner> ' || pg_temp.at('ann'), null, null, null);
  m := (select request_message_id from public.approvals where id = (r->>'approval_id')::uuid);
  perform pg_temp.want('an approval request', pg_temp.text(m) || '/' || pg_temp.called(m), 'may I? <@owner> ' || pg_temp.at('ann') || '/');
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body) select ws, gen, 'system', 'status', pg_temp.at('ann') from c returning id into m;
  perform pg_temp.want('the hub''s own message', pg_temp.text(m) || '/' || pg_temp.called(m), pg_temp.at('ann') || '/');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) select ws, gen, 'human', pg_temp.u('olga'), 'status', pg_temp.at('ann') from c returning id into m;
  perform pg_temp.want('a person''s status, which a decision is', pg_temp.text(m) || '/' || pg_temp.called(m), pg_temp.at('ann') || '/');

  -- 🔒: real envelopes are in e2e_channels.sql. The check on them is off here, the triggers for people are not.
  insert into public.channels (workspace_id, name, visibility, e2e) values (w, 'locked', 'private', true) returning id into l;
  set local session_replication_role = replica; -- its members change with a signed roster only
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, l, 'human', pg_temp.u('ann'));
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) select w, l, 'agent', id from bots where handle = 'codex';
  set local session_replication_role = origin;
  alter table public.messages disable trigger messages_a_e2e;
  alter table public.messages drop constraint messages_e2e_check;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, e2e, mentioned_people)
  values (w, l, 'human', pg_temp.u('olga'), pg_temp.at('ann'), '{"ct": "x"}', jsonb_build_array(jsonb_build_object('id', pg_temp.u('ann'), 'at', 0, 'len', 1))) returning id into m;
  perform pg_temp.want('🔒 nobody is called', (select body || '/' || mentioned_people from public.messages where id = m), pg_temp.at('ann') || '/[]');
  perform pg_temp.want('🔒 and bots are told of nobody', public.hub_bot_people(pg_temp.tok('codex'))->>(select id::text from public.channels where name = 'locked' and workspace_id = (select ws from c)), '[]');
end;
$$;

-- ---- 7b. An account that is deleted ----------------------------------------------------------------
do $$
declare
  m uuid; r jsonb; w uuid;
begin
  select ws into w from c;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, gen, 'human', pg_temp.u('cat') from c;
  update public.workspace_members set display_name = 'Cat' where workspace_id = w and user_id = pg_temp.u('cat');
  r := pg_temp.bot_says('owner', 'hi ' || pg_temp.at('cat'), null, 'k3');
  m := pg_temp.id(r);
  perform public.hub_delete_account(pg_temp.u('cat'));
  -- What others wrote stays, as docs/account-deletion.md says; the id leads to nobody.
  perform pg_temp.want('what others wrote stays', pg_temp.text(m) || '/' || pg_temp.called(m), 'hi @Cat/cat=@Cat');
  r := pg_temp.bot_says('owner', 'hi ' || pg_temp.at('cat'), null, 'k3');
  perform pg_temp.want('the same call again names nobody', r->'people'->0->>'display_name', 'former member');
  r := pg_temp.bot_says('owner', 'hi ' || pg_temp.at('cat'));
  perform pg_temp.want('and they can''t be called any more', pg_temp.text(pg_temp.id(r)) || '/' || pg_temp.told(r), 'hi ' || pg_temp.at('cat') || '/ | cat');
end;
$$;

-- ---- 8. When something in it breaks, and who may run what -------------------------------------------
do $$
declare
  r jsonb; f text;
begin
  alter function private.person_in_channel(uuid, uuid, boolean) rename to person_in_channel_gone;
  r := pg_temp.bot_says('hermes', 'an answer for ' || pg_temp.at('ann'));
  alter function private.person_in_channel_gone(uuid, uuid, boolean) rename to person_in_channel;
  perform pg_temp.want('broken: the message is posted as it was written', pg_temp.text(pg_temp.id(r)) || '/' || pg_temp.told(r), 'an answer for ' || pg_temp.at('ann') || '/ | ann');
  foreach f in array array['private.person_token(boolean)', 'private.messages_people()', 'private.push_on_mention()'] loop
    perform pg_temp.want('no page runs ' || f, (has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute'))::text, 'false');
  end loop;
end;
$$;

do $$
declare
  bad text;
begin
  select string_agg('FAIL ' || name || ': ' || got, chr(10) order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % mention checks failed\n%', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice 'mention people: all % checks passed', (select count(*) from results);
end;
$$;
rollback;
