-- Checks for 20261226020000_echo_language.sql: the built-in @echo answers in the
-- language of the message, and its name is the same in both. Run as the database
-- owner on a scratch database that has every migration applied (e.g. `supabase
-- start`); everything is rolled back. Runs every check, then raises if any failed.
begin;

create temp table ran (name text, ok boolean, detail text) on commit drop;
create function pg_temp.ok(p_name text, p_ok boolean, p_got text default null) returns void language sql as $$
  insert into ran values (p_name, coalesce(p_ok, false), p_got);
$$;
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type public.message_type default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
  select c.workspace_id, c.id, 'human', p_user, p_type, p_body from public.channels c where c.id = p_ch returning id;
$$;
-- What @echo answered to a message, once.
create function pg_temp.answer(p_msg uuid, p_echo uuid) returns text language sql as $$
  select string_agg(private.message_text(m), ' AND ') from public.messages m where m.reply_to_id = p_msg and m.sender_agent_id = p_echo;
$$;
-- Chinese characters, and the punctuation that goes with them. Not ＠: @echo writes it on purpose.
create function pg_temp.chinese(p_text text) returns boolean language sql as $$
  select p_text ~ '[\u3000-\u303f\u3400-\u9fff\uff08\uff09\uff0c\uff1a]';
$$;

do $test$
declare
  u uuid := gen_random_uuid();  -- owner of ws
  ws uuid; gen uuid; echo uuid; one uuid; msg uuid; got text; r jsonb;
begin
  insert into auth.users (id, email, aud, role) values (u, 'echo-language@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into echo from public.agents where workspace_id = ws and handle = 'echo';

  -- 1. Its name ---------------------------------------------------------------
  select display_name into got from public.agents where id = echo;
  perform pg_temp.ok('a new built-in bot is called Echo Bot', got = 'Echo Bot', got);

  -- 2. The language of the message --------------------------------------------
  msg := pg_temp.say(gen, u, '@echo hello, ask @bob');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('an English message is answered in English',
    got = 'echo (the built-in bot got this from owner in #general, delivery 1, hop 0): ＠echo hello, ask ＠bob', got);
  perform pg_temp.ok('with nothing Chinese in it', not pg_temp.chinese(got), got);

  msg := pg_temp.say(gen, u, '@echo 你好');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('a Chinese one in Chinese', got = 'echo（內建 bot 收到 owner 在 #general 的訊息，第 1 次投遞，hop 0）：＠echo 你好', got);

  msg := pg_temp.say(gen, u, '@echo 幫我看 the build log');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('so is a mix of both', got like 'echo（內建 bot 收到 %幫我看 the build log', got);

  msg := pg_temp.say(gen, u, '@echo 👍 123');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('one without words in English', got like 'echo (%' and not pg_temp.chinese(got), got);

  -- 3. What is around the message doesn't count -------------------------------
  perform public.hub_set_member_name(u, ws, 'Ann');
  msg := pg_temp.say(gen, u, '@echo hello again');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('a person with a name, in English', got like 'echo (% from Ann (owner) in #general, %' and not pg_temp.chinese(got), got);
  msg := pg_temp.say(gen, u, '@echo 早安');
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('and in Chinese', got like 'echo（內建 bot 收到 Ann（owner） 在 #general %', got);

  -- The hub puts a line for bots before a task that was given to another first.
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'one', null, array[gen], '[]')->>'connect_code');
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  msg := pg_temp.say(gen, u, '@one check the site', 'task_request');
  perform public.hub_reassign_task(u, (select id from public.task_assignments where message_id = msg and agent_id = one), echo, null);
  perform private.hosted_echo_run();
  got := pg_temp.answer(msg, echo);
  perform pg_temp.ok('a reassigned English task', got like 'echo (%: ＠one check the site' and not pg_temp.chinese(got), got);

  -- 4. Bots that are there keep their name ------------------------------------
  perform public.hub_rename_agent(u, echo, 'Parrot');
  r := public.hub_enable_hosted_echo(u, ws, array[gen]);
  select display_name into got from public.agents where id = echo;
  perform pg_temp.ok('adding it to a channel leaves a changed name', got = 'Parrot' and not (r->>'created')::boolean, got);

  -- 5. Who may call them ------------------------------------------------------
  perform pg_temp.ok('no person calls the functions', not has_function_privilege('authenticated', 'private.hosted_echo_run()', 'execute')
    and not has_function_privilege('anon', 'private.hosted_echo_run()', 'execute')
    and not has_function_privilege('authenticated', 'private.hosted_echo_add(uuid, uuid, uuid[])', 'execute')
    and not has_function_privilege('anon', 'private.hosted_echo_add(uuid, uuid, uuid[])', 'execute'));

  if exists (select 1 from ran where not ok) then
    raise exception 'echo_language: % of % FAILED: %', (select count(*) from ran where not ok), (select count(*) from ran),
      (select string_agg(name || coalesce(' [' || detail || ']', ''), '; ') from ran where not ok);
  end if;
  raise notice 'echo_language: % checks passed', (select count(*) from ran);
end;
$test$;
rollback;
