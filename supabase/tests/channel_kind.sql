-- Checks for the channel_kind migration: a direct message (channels.kind = 'dm') is its people's alone, nobody manages
-- it, nobody else can be put in one, and ordinary channels are as they were. How they are made and used is checked in
-- direct_messages.sql. Run as the database owner on a scratch database that has every migration applied (e.g. `supabase
-- start`); everything is rolled back. Runs every check, then raises if any failed.
begin;
create temp table results (n serial, name text, ok boolean, detail text);
create temp table ids (k text primary key, id uuid not null default gen_random_uuid());

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
$$;
-- "SQLSTATE and the start of its message".
create function pg_temp.refused(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, coalesce(starts_with(p_got, p_want), false), format('got %s, want %s...', coalesce(p_got, 'NULL'), p_want));
$$;
create function pg_temp.id(p_k text) returns uuid language sql as $$ select id from ids where k = p_k $$;
-- What a statement gives: of a query, or with "returning", its value, of any other how many rows; or SQLSTATE and message. {x} is the id of x.
-- As a person through grants and RLS ('a', or 'a:app' through an OAuth client), as the api ('hub'), 'anon', or the
-- database owner ('db'; 'db:a' with the claims of a).
create function pg_temp.q(p_who text, p_sql text) returns text language plpgsql as $$
declare
  s text := p_sql; r record; got text; n bigint;
  role_ text := case split_part(p_who, ':', 1) when 'db' then 'none' when 'hub' then 'service_role' when 'anon' then 'anon' else 'authenticated' end;
  person text := case when p_who like 'db:%' then split_part(p_who, ':', 2) when role_ = 'authenticated' then split_part(p_who, ':', 1) end;
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', r.id::text); end loop;
  -- The id of a person's session is their own id, see below.
  perform set_config('request.jwt.claims', case when p_who = 'db' then '' else (jsonb_strip_nulls(jsonb_build_object('sub', pg_temp.id(person),
    'role', case when role_ = 'none' then 'authenticated' else role_ end, 'session_id', pg_temp.id(person)))
    || case when p_who like '%:app' then '{"client_id": "some-app"}' else '{}' end::jsonb)::text end, true);
  perform set_config('role', role_, true);
  begin
    if s ~* '^\s*select|\sreturning\s' then
      execute s into got;
    else
      execute s;
      get diagnostics n = row_count;
      got := n || ' rows';
    end if;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return got;
end;
$$;
-- The same, and what it did is undone: what must be refused spoils nothing when it isn't.
create function pg_temp.tried(p_who text, p_sql text) returns text language plpgsql as $$
declare got text;
begin
  got := pg_temp.q(p_who, p_sql);
  raise exception using errcode = 'UNDO0', message = coalesce(got, 'NULL');
exception when sqlstate 'UNDO0' then
  return sqlerrm;
end;
$$;
-- As the page sends it. Of a new message its id is kept under p_k.
create function pg_temp.post(p_who text, p_ch text, p_body text, p_k text default null, p_type text default 'text') returns text language plpgsql as $$
declare got text;
begin
  got := pg_temp.q(p_who, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
    values (''{ws}'', ''{%s}'', ''human'', ''{%s}'', %L, %L) returning id', p_ch, split_part(p_who, ':', 1), p_type, p_body));
  if got ~ '^[0-9a-f-]{36}$' then
    if p_k is not null then insert into ids values (p_k, got::uuid); end if;
    return 'sent';
  end if;
  return got;
end;
$$;
-- now() stands still in here, so a message says when it is from.
create function pg_temp.say(p_who text, p_ch text, p_body text, p_k text, p_at interval default '0') returns void language plpgsql as $$
begin
  insert into ids (k) values (p_k);
  insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
  select pg_temp.id(p_k), c.workspace_id, c.id, 'human', pg_temp.id(p_who), p_body, now() + p_at from public.channels c where c.id = pg_temp.id(p_ch);
exception when others then
  perform pg_temp.want(format('%s writes in %s', p_who, p_ch), sqlerrm, 'sent');
end;
$$;
create function pg_temp.channel(p_k text, p_creator text, p_people text[] default '{}') returns void language plpgsql as $$
begin
  insert into ids (k) values (p_k);
  insert into public.channels (id, workspace_id, name, created_by, visibility) values (pg_temp.id(p_k), pg_temp.id('ws'), p_k, pg_temp.id(p_creator), 'private');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select pg_temp.id('ws'), pg_temp.id(p_k), 'human', pg_temp.id(x), case x when 'reader' then 'read' else 'post' end::public.channel_permission from unnest(p_people) x;
end;
$$;
create function pg_temp.dm(p_k text, p_people text[]) returns void language plpgsql as $$
begin
  insert into ids (k) values (p_k);
  insert into public.channels (id, workspace_id, name, visibility, kind)
  values (pg_temp.id(p_k), pg_temp.id('ws'), 'dm-' || replace(pg_temp.id(p_k)::text, '-', ''), 'private', 'dm');
  insert into private.dms (channel_id, workspace_id, people_count) values (pg_temp.id(p_k), pg_temp.id('ws'), cardinality(p_people));
  insert into public.dm_members (channel_id, workspace_id, user_id) select pg_temp.id(p_k), pg_temp.id('ws'), pg_temp.id(x) from unnest(p_people) x;
  -- Even an 'admin' of it manages nothing. The trigger lets in no such row, so it steps aside for these alone.
  alter table public.channel_members disable trigger channel_members_a_dm;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select pg_temp.id('ws'), pg_temp.id(p_k), 'human', pg_temp.id(x), case x when 'owner' then 'admin' else 'post' end::public.channel_permission from unnest(p_people) x;
  alter table public.channel_members enable trigger channel_members_a_dm;
end;
$$;
create function pg_temp.people(p_ch text) returns text language sql as $$
  select coalesce(string_agg(coalesce(i.k, '?'), ' ' order by i.k), '') from public.channel_members m left join ids i on i.id = coalesce(m.user_id, m.agent_id)
   where m.channel_id = pg_temp.id(p_ch);
$$;
create function pg_temp.text_of(p_k text) returns text language sql as $$ select private.message_text(m) from public.messages m where m.id = pg_temp.id(p_k) $$;

-- owner and admin; a, b and c are members; reader only reads #proj; gone and left are removed below; other has a
-- workspace of their own.
insert into ids (k) select unnest(array['owner', 'admin', 'a', 'b', 'c', 'reader', 'gone', 'left', 'other']);
insert into auth.users (id, email, aud, role, email_confirmed_at, created_at)
select id, k || '-' || id || '@kind.example.test', 'authenticated', 'authenticated', now(), now() from ids;
insert into auth.sessions (id, user_id, created_at, updated_at) select id, id, now(), now() from ids;
insert into ids values ('nowhere', gen_random_uuid()); -- no such channel

do $test$
declare
  who text; ch text; x text; got text; want_ text; r record; tok text;
  t_dm public.tasks; t_ch public.tasks; ap public.approvals;
begin
  insert into ids values ('ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid);
  insert into ids values ('ws2', (public.hub_bootstrap(pg_temp.id('other'))->'workspace'->>'id')::uuid);
  insert into public.workspace_members (workspace_id, user_id, role, display_name)
  select pg_temp.id('ws'), id, case k when 'admin' then 'admin' else 'member' end::public.workspace_role, case k when 'a' then 'Ann' when 'b' then 'Ben' end
    from ids where k in ('admin', 'a', 'b', 'c', 'reader', 'gone', 'left');
  insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws');
  insert into ids select 'echo', id from public.agents where workspace_id = pg_temp.id('ws');
  delete from public.channel_members where agent_id = pg_temp.id('echo');
  set constraints all immediate; -- or the table can't be altered
  set constraints all deferred;
  perform pg_temp.channel('proj', 'owner', array['a', 'b', 'c', 'reader', 'left']);
  perform pg_temp.channel('secret', 'owner');
  perform pg_temp.channel('old', 'owner', array['a']);
  perform pg_temp.channel('mine', 'c');
  tok := public.hub_pair_token(public.hub_connect_create(pg_temp.id('owner'), pg_temp.id('ws'), 'helper', 'Helper', array[pg_temp.id('proj')], '[]')->>'connect_code')->>'token';
  insert into ids select 'helper', id from public.agents where workspace_id = pg_temp.id('ws') and handle = 'helper';
  insert into ids select 'computer', id from public.connectors where agent_id = pg_temp.id('helper');

  update private.dm_settings set enabled = true;

  -- 1. The kind ---------------------------------------------------------------------
  perform pg_temp.want('kind: what there was is a channel', (select string_agg(distinct kind, ' ') from public.channels), 'channel');
  perform pg_temp.dm('dm', array['a', 'b']);
  perform pg_temp.dm('dmo', array['owner', 'b']);
  perform pg_temp.dm('dmg', array['a', 'gone']);
  for who in select unnest(array['owner', 'a']) loop
    foreach x in array array['''private'', null', format('''private'', ''{%s}''', who), format('''public'', ''{%s}''', who)] loop
      perform pg_temp.refused(format('kind: %s makes no dm (%s)', who, x), pg_temp.tried(who,
        'insert into public.channels (workspace_id, name, kind, visibility, created_by) values (''{ws}'', ''dm-x'', ''dm'', ' || x || ')'), '42501 new row violates row-level security policy');
    end loop;
    perform pg_temp.want(format('kind: %s makes a channel, and gets it back', who), pg_temp.q(who, format(
      'insert into public.channels (workspace_id, name, visibility, created_by) values (''{ws}'', ''by-%s'', ''private'', ''{%1$s}'') returning name', who)), 'by-' || who);
  end loop;
  delete from public.channels where name in ('by-owner', 'by-a');
  foreach who in array array['db', 'hub'] loop
    perform pg_temp.refused('kind: ' || who || ' makes a channel no dm', pg_temp.tried(who, 'update public.channels set kind = ''dm'' where id = ''{secret}'''), '55000 kind_fixed:');
    perform pg_temp.refused('kind: ' || who || ' makes a dm no channel', pg_temp.tried(who, 'update public.channels set kind = ''channel'' where id = ''{dm}'''), '55000 kind_fixed:');
  end loop;
  perform pg_temp.refused('kind: nor does the owner', pg_temp.tried('owner', 'update public.channels set kind = ''dm'' where id = ''{secret}'''), '42501 ');
  perform pg_temp.refused('kind: no third one', pg_temp.tried('db', 'insert into public.channels (workspace_id, name, visibility, kind) values (''{ws}'', ''x'', ''private'', ''room'')'), '23514 ');
  foreach x in array array['visibility = ''public''', 'topic = ''t''', 'created_by = ''{a}''', 'paused_at = now()', 'archived_at = now()', 'daily_message_budget = 5',
                           'human_wake_policy = ''all_agents''', 'name = ''general'''] loop
    perform pg_temp.want('a dm has no: ' || x, left(pg_temp.tried('db', 'update public.channels set ' || x || ' where id = ''{dm}'''), 5), '23514');
  end loop;
  perform pg_temp.refused('a dm has no: e2e', pg_temp.tried('db', 'insert into public.channels (workspace_id, name, kind, visibility, e2e) values (''{ws}'', ''dm-x'', ''dm'', ''private'', true)'), '23514 ');
  perform pg_temp.want('... an ordinary channel has', pg_temp.q('owner', 'update public.channels set topic = ''t'', daily_message_budget = 500, human_wake_policy = ''all_agents'' where id = ''{secret}'''), '1 rows');

  -- 2. Nobody else gets in -----------------------------------------------------------------
  foreach who in array array['db', 'hub'] loop
    perform pg_temp.refused('in: ' || who || ' adds no person', pg_temp.tried(who,
      'insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (''{ws}'', ''{dm}'', ''human'', ''{c}'')'), '55000 dm_members:');
    perform pg_temp.refused('in: ' || who || ' adds no bot', pg_temp.tried(who,
      'insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (''{ws}'', ''{dm}'', ''agent'', ''{helper}'')'), '55000 dm_members:');
    perform pg_temp.refused('in: ' || who || ' moves no person', pg_temp.tried(who,
      'update public.channel_members set channel_id = ''{dm}'' where channel_id = ''{proj}'' and user_id = ''{c}'''), '55000 dm_members:');
    perform pg_temp.refused('in: ' || who || ' moves no bot', pg_temp.tried(who,
      'update public.channel_members set channel_id = ''{dm}'' where channel_id = ''{proj}'' and agent_id = ''{helper}'''), '55000 dm_members:');
  end loop;
  -- One answer for a direct message and for no channel at all: nothing tells that there is one.
  foreach who in array array['owner', 'admin', 'a', 'c'] loop
    foreach x in array array[
      'insert into public.channel_members (workspace_id, channel_id, kind, user_id, added_by) values (''{ws}'', ''{%s}'', ''human'', ''{c}'', ''{' || who || '}'')',
      'insert into public.channel_members (workspace_id, channel_id, kind, agent_id, added_by) values (''{ws}'', ''{%s}'', ''agent'', ''{helper}'', ''{' || who || '}'')'] loop
      got := pg_temp.tried(who, format(x, 'dm'));
      perform pg_temp.want(format('in: %s adds nobody (%s)', who, substring(x from '''(human|agent)''')), got, pg_temp.tried(who, format(x, 'nowhere')));
      perform pg_temp.refused('... by the row policy', got, '42501 new row violates row-level security policy for table "channel_members"');
    end loop;
  end loop;
  x := 'update public.channel_members set channel_id = ''{%s}'' where channel_id = ''{proj}'' and user_id = ''{c}''';
  perform pg_temp.want('in: the owner moves nobody', pg_temp.tried('owner', format(x, 'dm')), pg_temp.tried('owner', format(x, 'nowhere')));
  perform pg_temp.refused('... which isn''t theirs to do', pg_temp.tried('owner', format(x, 'dm')), '42501 ');
  perform pg_temp.want('... an ordinary channel: the owner adds someone', pg_temp.q('owner',
    'insert into public.channel_members (workspace_id, channel_id, kind, user_id, added_by) values (''{ws}'', ''{secret}'', ''human'', ''{c}'', ''{owner}'')'), '1 rows');
  perform pg_temp.want('... and takes them out', pg_temp.q('owner', 'delete from public.channel_members where channel_id = ''{secret}'' and user_id = ''{c}'''), '1 rows');

  foreach x in array array[
    'select public.hub_pair_approve(''{owner}'', public.hub_pair_start(''x'', ''polling'', ''[]'', ''t'')->>''user_code'', ''{ws}'', ''newbot'', ''New'', array[''{proj}'', ''{%s}'']::uuid[])',
    'select public.hub_connect_create(''{owner}'', ''{ws}'', ''newbot'', ''New'', array[''{proj}'', ''{%s}'']::uuid[], ''[]'')',
    'select public.hub_connect_create(''{owner}'', ''{ws}'', ''helper'', ''Helper'', array[''{%s}'']::uuid[], ''[]'')',
    'select public.hub_workspace_invite_create(''{owner}'', ''{ws}'', ''member'', array[''{proj}'', ''{%s}'']::uuid[], 1, 7)'] loop
    want_ := substring(x from 'public\.(hub_(pair_a|conn|work)\w+)') || case when x like '%Helper%' then ', a bot that is there' else '' end;
    got := pg_temp.tried('hub', format(x, 'dmo'));
    perform pg_temp.refused('in: ' || want_, got, '22023 channel not in workspace');
    perform pg_temp.want('... as for no channel', got, pg_temp.q('hub', format(x, 'nowhere')));
    got := pg_temp.q('hub', format(x, 'secret'));
    perform pg_temp.want('... an ordinary channel is taken: ' || want_, (left(got, 1) = '{')::text, 'true');
  end loop;
  insert into ids select 'newbot', id from public.agents where workspace_id = pg_temp.id('ws') and handle = 'newbot';
  perform pg_temp.want('in: #secret has both bots', pg_temp.people('secret'), 'helper newbot owner');
  delete from public.channel_members where kind = 'agent' and channel_id = pg_temp.id('secret');
  -- @echo: one that is there is added where it can be, a new one is paired.
  got := pg_temp.q('hub', 'select public.hub_enable_hosted_echo(''{owner}'', ''{ws}'', array[''{dmo}'', ''{secret}'']::uuid[])->>''created''');
  perform pg_temp.want('in: @echo goes to the ordinary channel only', concat_ws('/', got, pg_temp.people('dmo'), pg_temp.people('secret')), 'false/b owner/echo owner');
  perform public.hub_revoke_connector(pg_temp.id('owner'), (select id from public.connectors where agent_id = pg_temp.id('echo')), null);
  perform pg_temp.refused('in: nor a new @echo', pg_temp.q('hub', 'select public.hub_enable_hosted_echo(''{owner}'', ''{ws}'', array[''{dmo}'']::uuid[])'), '22023 channel not in workspace');
  perform pg_temp.want('... which an ordinary channel gets', pg_temp.q('hub', 'select public.hub_enable_hosted_echo(''{owner}'', ''{ws}'', array[''{secret}'']::uuid[])->>''created'''), 'true');
  delete from public.channel_members where kind = 'agent' and channel_id = pg_temp.id('secret');
  perform pg_temp.want('in: still just the people of each', concat_ws('/', pg_temp.people('dm'), pg_temp.people('dmo'), pg_temp.people('dmg')), 'a b/b owner/a gone');

  -- 3. What is said -------------------------------------------------------------------
  perform pg_temp.want('say: a writes', pg_temp.post('a', 'dm', 'zebra one', 'm_a'), 'sent');
  perform pg_temp.want('say: b answers', pg_temp.q('b', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, reply_to_id, thread_root_id)
    values (''{ws}'', ''{dm}'', ''human'', ''{b}'', ''zebra two'', ''{m_a}'', ''{m_a}'')'), '1 rows');
  perform pg_temp.want('say: the owner, in their own', pg_temp.post('owner', 'dmo', 'zebra mine', 'm_o'), 'sent');
  perform pg_temp.want('say: gone', pg_temp.post('gone', 'dmg', 'zebra bye', 'm_g'), 'sent');
  perform pg_temp.want('say: left, in #proj', pg_temp.post('left', 'proj', 'bye', 'm_l'), 'sent');
  perform pg_temp.want('say: a in #proj', pg_temp.post('a', 'proj', 'zebra too', 'm_p'), 'sent');
  perform pg_temp.refused('say: no task', pg_temp.post('a', 'dm', '@helper do', null, 'task_request'), '55000 dm_text_only:');
  perform pg_temp.want('... in a channel there is', pg_temp.post('a', 'proj', 'do it', 'm_t', 'task_request'), 'sent');
  perform pg_temp.refused('say: no approval', pg_temp.q('hub', 'select public.hub_request_approval(null, ''{a}'', ''{dm}'', null, ''May I'', null, null, null)'), '55000 dm_text_only:');
  perform pg_temp.refused('say: nor by someone outside', pg_temp.q('hub', 'select public.hub_request_approval(null, ''{owner}'', ''{dm}'', null, ''May I'', null, null, null)'), '42501 you cannot post in this channel');
  foreach who in array array['db', 'hub'] loop
    perform pg_temp.refused('say: no notice, ' || who, pg_temp.q(who, 'insert into public.messages (workspace_id, channel_id, sender_kind, body) values (''{ws}'', ''{dm}'', ''system'', ''x'')'), '55000 dm_text_only:');
    perform pg_temp.refused('say: nor a status of a person, ' || who, pg_temp.q(who, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values (''{ws}'', ''{dm}'', ''human'', ''{a}'', ''status'', ''x'')'), '55000 dm_text_only:');
    perform pg_temp.refused('say: no bot, ' || who, pg_temp.q(who, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body) values (''{ws}'', ''{dm}'', ''agent'', ''{helper}'', ''x'')'), '55000 dm_text_only:');
    foreach x in array array['''{owner}''', '''{c}''', 'null'] loop
      perform pg_temp.refused(format('say: nobody from outside (%s), %s', x, who), pg_temp.q(who, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{dm}'', ''human'', ' || x || ', ''x'')'), '42501 permission_denied:');
    end loop;
  end loop;
  perform pg_temp.refused('say: nor the bot itself', pg_temp.q('hub', format('select public.hub_send_message(%L, ''{dm}'', ''x'', null, null, ''text'')', tok)), '42501 ');
  perform pg_temp.want('... in #proj it does', left(pg_temp.q('hub', format('select public.hub_send_message(%L, ''{proj}'', ''x'', null, null, ''text'')', tok)), 1), '{');
  foreach who in array array['owner', 'admin', 'c', 'other', 'a:app'] loop
    foreach x in array '{text,task_request}'::text[] loop
      got := pg_temp.post(who, 'dm', 'x', null, x);
      perform pg_temp.refused(format('say: %s from %s', x, who), got, '42501 new row violates row-level security policy ');
      if who <> 'a:app' then -- refused there for being an app
        perform pg_temp.want('... as where there is no channel', got, pg_temp.post(who, 'nowhere', 'x', null, x));
      end if;
    end loop;
    foreach x in array array['m_a', 'nowhere'] loop
      got := pg_temp.q(who, format('insert into public.message_reactions (message_id, emoji, user_id) values (''{%s}'', ''👍'', ''{%s}'')', x, split_part(who, ':', 1)));
      if x = 'm_a' then
        want_ := got;
        perform pg_temp.refused('say: no emoji from ' || who, got, '42501 new row violates row-level security policy ');
      elsif who <> 'a:app' then
        perform pg_temp.want('... as on no message', want_, got);
      end if;
    end loop;
  end loop;
  -- Tasks, goals, briefs, summaries and what bots keep.
  perform pg_temp.refused('none of: tasks', pg_temp.q('hub', 'select public.hub_task_add(''{a}'', ''{m_a}'')'), '55000 dm_not_here:');
  perform pg_temp.refused('none of: goals', pg_temp.q('hub', 'select public.hub_goal_save(''{a}'', ''{dm}'', null, ''g'')'), '55000 dm_not_here:');
  perform pg_temp.refused('none of: sessions', pg_temp.q('hub', 'insert into public.session_mappings (workspace_id, channel_id, agent_id, session_id) values (''{ws}'', ''{dm}'', ''{helper}'', ''s'')'), '55000 dm_not_here:');
  perform pg_temp.refused('none of: briefs', pg_temp.q('hub', 'insert into public.channel_briefs (workspace_id, channel_id, goal, version) values (''{ws}'', ''{dm}'', ''g'', 1)'), '55000 dm_not_here:');
  perform pg_temp.refused('... outsiders: no such message', pg_temp.q('hub', 'select public.hub_task_add(''{owner}'', ''{m_a}'')'), 'P0002 message not found');
  perform pg_temp.refused('... nor channel', pg_temp.q('hub', 'select public.hub_goal_save(''{owner}'', ''{dm}'', null, ''g'')'), 'P0002 channel not found');
  perform pg_temp.say('a', 'dm', repeat('long words. ', 200), 'm_long');
  perform pg_temp.say('a', 'proj', repeat('long words. ', 200), 'm_long_p');
  perform pg_temp.refused('none of: summaries', pg_temp.q('hub', 'select public.hub_summary_open(''{a}'', ''{m_long}'', ''en'', 9, 9)'), '42501 summary_dm:');
  perform pg_temp.refused('... outsiders: no such message', pg_temp.q('hub', 'select public.hub_summary_open(''{owner}'', ''{m_long}'', ''en'', 9, 9)'), 'P0002 summary_gone:');
  perform pg_temp.refused('... nor to save one', pg_temp.q('hub', 'select public.hub_summary_save(''{a}'', ''{m_long}'', ''en'', ''x'', ''s'')'), '42501 summary_dm:');
  foreach x in array array['hub_task_add(''{a}'', ''{m_p}'')', 'hub_goal_save(''{a}'', ''{proj}'', null, ''g'')', 'hub_summary_open(''{a}'', ''{m_long_p}'', ''en'', 9, 9)'] loop
    perform pg_temp.want('... in #proj: ' || split_part(x, '(', 1), left(pg_temp.q('hub', 'select public.' || x), 1), '{');
  end loop;

  -- 4. Emoji ----------------------------------------------------------------------------
  foreach x in array array['m_a', 'm_p'] loop
    perform pg_temp.want('emoji: a puts one on ' || x, pg_temp.q('a', 'insert into public.message_reactions (message_id, emoji, user_id) values (''{' || x || '}'', ''🎉'', ''{a}'')'), '1 rows');
    perform pg_temp.want('... which b can''t take back', pg_temp.q('b', 'delete from public.message_reactions where message_id = ''{' || x || '}'''), '0 rows');
    perform pg_temp.want('... a through an app neither', pg_temp.q('a:app', 'delete from public.message_reactions where message_id = ''{' || x || '}'''), '0 rows');
    perform pg_temp.want('... and a can', pg_temp.q('a', 'delete from public.message_reactions where message_id = ''{' || x || '}'''), '1 rows');
  end loop;
  perform pg_temp.say('a', 'old', 'before', 'm_old');
  perform pg_temp.q('a', 'insert into public.message_reactions (message_id, emoji, user_id) values (''{m_old}'', ''🎉'', ''{a}''), (''{m_a}'', ''🎉'', ''{a}'')');
  perform pg_temp.want('emoji: #old is archived', pg_temp.q('hub', 'select public.hub_archive_channel(''{owner}'', ''{old}'', true)->>''changed'''), 'true');
  perform pg_temp.want('... and the one there stays', pg_temp.q('a', 'delete from public.message_reactions where message_id = ''{m_old}'''), '0 rows');

  -- 5. Who reads, posts and manages --------------------------------------------------------
  -- Of each: r(ead) p(ost) m(anage), as the policies ask, and what is the same for any person, as the hub does.
  for r in select * from (values
    ('owner',  'dm:- dmo:rp dmg:- proj:rpm secret:rpm old:rm mine:rpm'),
    ('admin',  'dm:- dmo:- dmg:- proj:rpm secret:rpm old:rm mine:rpm'),
    ('a',      'dm:rp dmo:- dmg:rp proj:rp secret:- old:r mine:-'),
    ('b',      'dm:rp dmo:rp dmg:- proj:rp secret:- old:- mine:-'),
    ('c',      'dm:- dmo:- dmg:- proj:rp secret:- old:- mine:rpm'),
    ('reader', 'dm:- dmo:- dmg:- proj:r secret:- old:- mine:-'),
    ('other',  'dm:- dmo:- dmg:- proj:- secret:- old:- mine:-')) v (k, can) loop
    got := ''; want_ := '';
    foreach ch in array array['dm', 'dmo', 'dmg', 'proj', 'secret', 'old', 'mine'] loop
      x := concat(case when pg_temp.q(r.k, 'select private.can_read_channel(''{' || ch || '}'')') = 'true' then 'r' end,
                  case when pg_temp.q(r.k, 'select private.can_post_channel(''{' || ch || '}'')') = 'true' then 'p' end,
                  case when pg_temp.q(r.k, 'select private.is_channel_manager(''{' || ch || '}'')') = 'true' then 'm' end);
      got := got || ' ' || ch || ':' || coalesce(nullif(x, ''), '-');
      x := concat(case when pg_temp.q('hub', format('select private.person_in_channel(''{%s}'', ''{%s}'', false)', r.k, ch)) = 'true' then 'r' end,
                  case when pg_temp.q('hub', format('select private.person_in_channel(''{%s}'', ''{%s}'', true)', r.k, ch)) = 'true' then 'p' end);
      want_ := want_ || ' ' || ch || ':' || coalesce(nullif(x, ''), '-');
    end loop;
    perform pg_temp.want('can: ' || r.k, ltrim(got), r.can);
    perform pg_temp.want('can, for the hub: ' || r.k, ltrim(want_), replace(replace(r.can, 'rpm', 'rp'), 'rm', 'r'));
  end loop;
  -- The list of channels: no direct message, not even to who is in it.
  for r in select * from (values ('owner', 'general mine old proj secret'), ('admin', 'general mine old proj secret'), ('a', 'old proj'), ('b', 'proj'),
                                 ('c', 'mine proj'), ('reader', 'proj'), ('other', ''), ('a:app', ''), ('owner:app', '')) v (k, sees) loop
    perform pg_temp.want('channels: ' || r.k, pg_temp.q(r.k, 'select coalesce(string_agg(name, '' '' order by name), '''') from public.channels where workspace_id = ''{ws}'''), r.sees);
  end loop;
  perform pg_temp.want('channels: the hub sees all', pg_temp.q('hub', 'select count(*) from public.channels where workspace_id = ''{ws}'''), '8');

  -- Everything that hangs on a channel. Also what should not be there at all: were it, it is no one else's.
  insert into public.delivery_events (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
  select pg_temp.id('ws'), c.ch, c.m, pg_temp.id('computer'), pg_temp.id('helper'), c.n
    from (values (pg_temp.id('dm'), pg_temp.id('m_a'), 901), (pg_temp.id('dmo'), pg_temp.id('m_o'), 902)) c (ch, m, n);
  insert into public.approvals (workspace_id, channel_id, request_message_id, action_summary)
  values (pg_temp.id('ws'), pg_temp.id('dm'), pg_temp.id('m_a'), 'x'), (pg_temp.id('ws'), pg_temp.id('dmo'), pg_temp.id('m_o'), 'x');
  insert into public.bot_permission_blocks (workspace_id, agent_id, channel_id, layer, action) values (pg_temp.id('ws'), pg_temp.id('helper'), pg_temp.id('dm'), 'workspace', 'wake_bots');
  for x in select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
            where c.table_schema = 'public' and c.column_name = 'channel_id' and t.table_type = 'BASE TABLE' order by 1 loop
    execute format('select count(*) from public.%I where channel_id = %L', x, pg_temp.id('dm')) into want_;
    if x in ('channel_members', 'messages', 'message_reactions', 'message_state_log', 'delivery_events', 'approvals') then
      perform pg_temp.want('rows: the dm has ' || x, (want_ <> '0')::text, 'true');
      perform pg_temp.want('rows: a sees ' || x, pg_temp.q('a', format('select count(*) from public.%I where channel_id = ''{dm}''', x)), want_);
      perform pg_temp.want('rows: the owner sees in their own ' || x, (pg_temp.q('owner', format('select count(*) from public.%I where channel_id = ''{dmo}''', x)) <> '0')::text,
        (x <> 'message_reactions')::text);
    end if;
    foreach who in array array['owner', 'admin', 'c', 'reader', 'gone', 'other', 'a:app', 'owner:app', 'anon'] loop
      got := pg_temp.q(who, format('select count(*) from public.%I where channel_id = ''{dm}''', x));
      perform pg_temp.want(format('rows: %s sees no %s', who, x), case when got like '42501 %' then '0' else got end, '0');
    end loop;
  end loop;
  perform pg_temp.want('rows: in #proj the admin sees the messages', pg_temp.q('admin', 'select count(*) from public.messages where channel_id = ''{proj}'''),
    (select count(*)::text from public.messages where channel_id = pg_temp.id('proj')));
  for r in select * from (values ('a', 'dm:2 dmg:1 proj:1'), ('b', 'dm:2 dmo:1 proj:1'), ('owner', 'dmo:1 proj:1'), ('admin', 'proj:1'), ('c', 'proj:1'), ('other', null), ('a:app', null)) v (k, finds) loop
    perform pg_temp.want('search: ' || r.k, pg_temp.q(r.k, 'select string_agg(x, '' '' order by x) from (select i.k || '':'' || count(*) from public.search_messages(''{ws}'', array[''zebra''], p_dms => true) m
      join (values (''{dm}''::uuid, ''dm''), (''{dmo}'', ''dmo''), (''{dmg}'', ''dmg''), (''{proj}'', ''proj'')) i (id, k) on i.id = m.channel_id group by i.k) y (x)'), r.finds);
    perform pg_temp.want('search in the dm: ' || r.k, pg_temp.q(r.k, 'select count(*) from public.search_messages(''{ws}'', array[''zebra''], ''{dm}'', p_dms => true)'), case when r.k in ('a', 'b') then '2' else '0' end);
  end loop;
  foreach who in array array['owner', 'admin', 'c', 'a', 'b'] loop
    perform pg_temp.want('threads: ' || who, pg_temp.q(who, 'select count(*) from public.channel_threads(''{dm}'', array[''{m_a}'']::uuid[])'), case when who in ('a', 'b') then '1' else '0' end);
    perform pg_temp.want('files: ' || who, left(pg_temp.q(who, 'select public.attachment_slot_for_me(''{dm}'', ''a.png'', ''image/png'', 9)'), 5), case when who in ('a', 'b') then '{"mim' else '42501' end);
    perform pg_temp.refused('roster: ' || who, pg_temp.q(who, 'select public.channel_roster(''{dm}'')'), 'P0002 channel not found');
    perform pg_temp.refused('usage: ' || who, pg_temp.q(who, 'select public.channel_usage(''{dm}'')'), 'P0002 channel not found');
  end loop;

  -- 6. Nobody manages one, the owner not even one they are in ----------------------------------
  foreach ch in array array['dm', 'dmo'] loop
    foreach x in array array['name = ''mine-now''', 'topic = ''t''', 'paused_at = now()', 'daily_message_budget = 1', 'visibility = ''public''', 'hop_limit = 1'] loop
      perform pg_temp.want(format('manage %s: %s', ch, x), pg_temp.tried('owner', format('update public.channels set %s where id = ''{%s}''', x, ch)), '0 rows');
    end loop;
    perform pg_temp.want('manage: nobody''s row in ' || ch, pg_temp.tried('owner', format('update public.channel_members set permission = ''read'' where channel_id = ''{%s}''', ch)), '0 rows');
    perform pg_temp.want('manage: takes nobody out of ' || ch, pg_temp.tried('owner', format('delete from public.channel_members where channel_id = ''{%s}''', ch)), '0 rows');
    perform pg_temp.refused('manage: no archive of ' || ch, pg_temp.tried('hub', format('select public.hub_archive_channel(''{owner}'', ''{%s}'', true)', ch)), 'P0002 channel not found');
    perform pg_temp.refused('manage: no deletion of ' || ch, pg_temp.tried('hub', format('select public.hub_delete_channel(''{owner}'', ''{%s}'', (select name from public.channels where id = ''{%1$s}''))', ch)), 'P0002 channel not found');
    perform pg_temp.refused('manage: no brief of ' || ch, pg_temp.tried('hub', format('select public.hub_set_channel_brief(''{owner}'', ''{%s}'', ''{"goal": "g"}'', 0)', ch)), 'P0002 channel not found');
    perform pg_temp.refused('manage: no bot''s permission in ' || ch, pg_temp.tried('hub', format('select public.hub_set_bot_permission(''{owner}'', ''{helper}'', ''workspace'', ''{%s}'', ''attach_files'', false)', ch)), 'P0002 channel not found');
  end loop;
  perform pg_temp.want('manage: a can''t just leave', pg_temp.tried('a', 'delete from public.channel_members where channel_id = ''{dm}'''), '0 rows');
  perform pg_temp.want('... from #proj they can', pg_temp.q('left', 'delete from public.channel_members where channel_id = ''{proj}'' and user_id = ''{left}'''), '1 rows');
  perform pg_temp.want('... and #secret is managed', concat_ws('/', pg_temp.q('owner', 'update public.channels set name = ''secret2'' where id = ''{secret}'''),
    left(pg_temp.q('hub', 'select public.hub_set_channel_brief(''{owner}'', ''{secret}'', ''{"goal": "g"}'', 0)'), 1),
    left(pg_temp.q('hub', 'select public.hub_set_bot_permission(''{owner}'', ''{helper}'', ''workspace'', ''{secret}'', ''attach_files'', false)'), 1),
    pg_temp.q('hub', 'select public.hub_delete_channel(''{owner}'', ''{secret}'', ''secret2'')->>''deleted''') is not null), '1 rows/{/{/t');
  perform pg_temp.want('... and gone', (select count(*)::text from public.channels where id = pg_temp.id('secret')), '0');
  perform pg_temp.want('manage: all are as they were', concat_ws('/', pg_temp.people('dm'), pg_temp.people('dmo'),
    (select count(*) from public.channels where kind = 'dm' and name like 'dm-%' and hop_limit = 10)), 'a b/b owner/3');

  -- 7. @ ----------------------------------------------------------------------------------------
  perform pg_temp.want('@: a writes to both', pg_temp.post('a', 'dm', format('hi <@%s> and <@%s>', pg_temp.id('owner'), pg_temp.id('b')), 'm_at'), 'sent');
  perform pg_temp.want('@: only b is one', pg_temp.text_of('m_at'), format('hi <@%s> and @Ben', pg_temp.id('owner')));
  perform pg_temp.want('@: and only b is told', (select string_agg(i.k, ' ') from public.messages m, jsonb_array_elements(m.mentioned_people) e left join ids i on i.id::text = e->>'id' where m.id = pg_temp.id('m_at')), 'b');
  perform pg_temp.want('@: in #proj the owner is one too', pg_temp.post('a', 'proj', format('hi <@%s>', pg_temp.id('owner')), 'm_at_p'), 'sent');
  perform pg_temp.want('... and told', (select mentioned_people->0->>'id' from public.messages where id = pg_temp.id('m_at_p')), pg_temp.id('owner')::text);
  -- A bot that is not in it: the message is sent, the bot gets nothing, and that waits for nobody.
  perform pg_temp.want('@bot: sent', pg_temp.post('a', 'dm', '@helper @all look', 'm_bot'), 'sent');
  perform pg_temp.want('@bot: in #mine too', pg_temp.post('c', 'mine', '@helper look', 'm_bot_p'), 'sent');
  foreach x in array array['m_bot', 'm_bot_p'] loop
    perform pg_temp.want('@bot: no event of ' || x, (select count(*)::text from public.delivery_events where message_id = pg_temp.id(x)), '0');
    perform pg_temp.want('@bot: why, of ' || x, (select string_agg(reason_code::text, ' ') from public.message_state_log where message_id = pg_temp.id(x) and state = 'failed'), 'not_in_channel');
  end loop;
  perform pg_temp.want('waiting: nothing of a dm for a', pg_temp.q('a', 'select count(*) from public.waiting_on_me(''{ws}'') where channel_id in (''{dm}'', ''{dmg}'')'), '0');
  perform pg_temp.want('waiting: what c asked in #mine', pg_temp.q('c', 'select count(*) from public.waiting_on_me(''{ws}'') where message_id = ''{m_bot_p}'''), '1');
  perform pg_temp.want('waiting: no approval in a dm for the owner', pg_temp.q('owner', 'select count(*) from public.waiting_on_me(''{ws}'')'), '0');
  perform pg_temp.q('hub', 'select public.hub_request_approval(null, ''{a}'', ''{proj}'', null, ''May I'', null, null, null)');
  perform pg_temp.want('... one in #proj waits for them', pg_temp.q('owner', 'select count(*) from public.waiting_on_me(''{ws}'') where kind = ''approval'''), '1');

  -- 8. The functions that ask for a role themselves -------------------------------------------------
  perform pg_temp.want('task channels: owner', pg_temp.q('db:owner', 'select string_agg(c.name, '' '' order by c.name) from public.channels c where c.id = any (private.my_task_channels(''{ws}''))'), 'general mine proj');
  perform pg_temp.want('task channels: a', pg_temp.q('db:a', 'select string_agg(c.name, '' '' order by c.name) from public.channels c where c.id = any (private.my_task_channels(''{ws}''))'), 'proj');
  for r in select * from (values ('dm', null, null), ('dm', 'owner', null), ('dm', 'a', 'a'), ('dmo', 'owner', 'owner'), ('dmo', 'a', null), ('proj', null, 'owner'), ('proj', 'a', 'a'), ('proj', 'other', 'owner')) v (ch, who, want_) loop
    perform pg_temp.want(format('who checks a task of %s in %s', coalesce(r.who, 'nobody'), r.ch), (select i.k from ids i where i.id = private.task_confirmer(pg_temp.id(r.ch), pg_temp.id(r.who))), r.want_);
  end loop;
  t_dm := jsonb_populate_record(null::public.tasks, jsonb_build_object('workspace_id', pg_temp.id('ws'), 'channel_id', pg_temp.id('dm'), 'added_by_user_id', pg_temp.id('a')));
  t_ch := jsonb_populate_record(t_dm, jsonb_build_object('channel_id', pg_temp.id('proj')));
  perform pg_temp.refused('a task of a dm: not the owner''s', pg_temp.q('hub', format('select private.task_require_manager(''{owner}'', %L::public.tasks)', t_dm)), '42501 task_not_yours:');
  perform pg_temp.want('... but who added it', pg_temp.q('hub', format('select private.task_require_manager(''{a}'', %L::public.tasks)', t_dm)), '');
  perform pg_temp.want('... in #proj the owner''s', pg_temp.q('hub', format('select private.task_require_manager(''{owner}'', %L::public.tasks)', t_ch)), '');
  for r in select * from (values ('owner', 'm_a', 'false'), ('admin', 'm_a', 'false'), ('a', 'm_a', 'true'), ('b', 'm_a', 'false'), ('owner', 'm_o', 'true'), ('b', 'm_o', 'false'), ('owner', 'm_p', 'true'), ('a', 'm_p', 'true'), ('c', 'm_p', 'false')) v (who, m, want_) loop
    perform pg_temp.want(format('hands %s on: %s', r.m, r.who), pg_temp.q('hub', format('select private.can_reassign_task(''{%s}'', m) from public.messages m where m.id = ''{%s}''', r.who, r.m)), r.want_);
  end loop;
  for r in select * from (values ('owner', 'dm', '{}', 'false'), ('owner', 'dmo', '{}', 'false'), ('b', 'dm', '{b}', 'true'), ('owner', 'proj', '{}', 'true'), ('admin', 'proj', '{}', 'true'), ('c', 'proj', '{}', 'false')) v (who, ch, named, want_) loop
    ap := jsonb_populate_record(null::public.approvals, jsonb_build_object('workspace_id', pg_temp.id('ws'), 'channel_id', pg_temp.id(r.ch), 'requested_by_user_id', pg_temp.id('a'),
      'approver_ids', array(select pg_temp.id(k) from unnest(r.named::text[]) k)));
    perform pg_temp.want(format('told of an approval in %s: %s', r.ch, r.who), private.push_decides(pg_temp.id(r.who), ap)::text, r.want_);
  end loop;
  perform pg_temp.want('gone: who can''t read which', (select string_agg(w.k || '/' || c.k, ' ' order by w.k, c.k)
    from private.readers_gone(array(select pg_temp.id(w) from unnest(array['owner', 'admin', 'a', 'c', 'other']) w, unnest(array['dm', 'dmo', 'proj', 'mine']) c order by w, c),
                              array(select pg_temp.id(c) from unnest(array['owner', 'admin', 'a', 'c', 'other']) w, unnest(array['dm', 'dmo', 'proj', 'mine']) c order by w, c)) g
    join ids w on w.id = g.user_id join ids c on c.id = g.channel_id),
    'a/dmo a/mine admin/dm admin/dmo c/dm c/dmo other/dm other/dmo other/mine other/proj owner/dm');

  -- 9. What goes through a workspace's channels ---------------------------------------------------------
  perform pg_temp.want('member''s channels: a is given #mine for #proj and #old', pg_temp.q('hub', 'select concat_ws(''/'', j->''added'' = ''["{mine}"]'', j->''removed'' @> ''["{proj}", "{old}"]'', jsonb_array_length(j->''removed''))
    from (select public.hub_set_member_channels(''{owner}'', ''{ws}'', ''{a}'', array[''{mine}'']::uuid[])) t (j)'), 't/t/2');
  perform pg_temp.want('... and stays in the dms', concat_ws('/', pg_temp.people('dm'), pg_temp.people('dmg'), pg_temp.people('proj')), 'a b/a gone/b c helper newbot owner reader');
  -- A page from before sends the one the owner has with b along with the others.
  perform pg_temp.want('member''s channels: dms in the list are passed over', pg_temp.q('hub', 'select public.hub_set_member_channels(''{owner}'', ''{ws}'', ''{b}'', array[''{dmo}'', ''{dmg}'', ''{proj}'']::uuid[]) - ''user_id'''), '{"added": [], "removed": []}');
  perform pg_temp.want('... nobody came or went', concat_ws('/', pg_temp.people('dm'), pg_temp.people('dmo'), pg_temp.people('dmg'), pg_temp.people('proj')), 'a b/b owner/a gone/b c helper newbot owner reader');
  perform pg_temp.want('... none at all: only channels go', pg_temp.q('hub', 'select public.hub_set_member_channels(''{owner}'', ''{ws}'', ''{b}'', array[''{dmg}'']::uuid[])->''removed'' = ''["{proj}"]''') || pg_temp.people('dm'), 'truea b');

  -- The workspace's last channel is one that is no direct message.
  insert into public.workspaces (id, name, owner_id) values (gen_random_uuid(), 'Bare', pg_temp.id('other'));
  insert into ids select 'bare', id from public.workspaces where name = 'Bare' and owner_id = pg_temp.id('other');
  insert into ids (k) values ('last'), ('bare_dm');
  insert into public.channels (id, workspace_id, name, created_by) values (pg_temp.id('last'), pg_temp.id('bare'), 'last', pg_temp.id('other'));
  insert into public.channels (id, workspace_id, name, visibility, kind) values (pg_temp.id('bare_dm'), pg_temp.id('bare'), 'dm-1', 'private', 'dm');
  perform pg_temp.refused('last channel: not archived', pg_temp.q('hub', 'select public.hub_archive_channel(''{other}'', ''{last}'', true)'), '55000 last_channel:');
  perform pg_temp.refused('last channel: not deleted', pg_temp.q('hub', 'select public.hub_delete_channel(''{other}'', ''{last}'', ''last'')'), '55000 last_channel:');
  insert into public.channels (workspace_id, name, created_by) values (pg_temp.id('bare'), 'second', pg_temp.id('other'));
  perform pg_temp.want('... with a second one it is', pg_temp.q('hub', 'select public.hub_archive_channel(''{other}'', ''{last}'', true)->>''changed'''), 'true');

  -- A notice about the plan goes where its owner wrote last. That was the dm.
  perform pg_temp.say('owner', 'proj', 'then', 'm_then', '1 minute');
  perform pg_temp.say('owner', 'dmo', 'now', 'm_now', '2 minutes');
  perform pg_temp.want('plan notice: sent', pg_temp.q('db', 'select private.plan_tell(''{owner}'', ''plan_choose_bots'', ''{}'', now())'), null);
  perform pg_temp.want('plan notice: to a channel', (select string_agg(i.k, ' ') from public.messages m join ids i on i.id = m.channel_id where m.meta->>'event' = 'plan_choose_bots' and m.workspace_id = pg_temp.id('ws')), 'proj');

  -- "Something new" in the list of workspaces.
  foreach who in array array['owner', 'admin', 'a', 'b', 'c'] loop
    perform pg_temp.q(who, 'select public.workspace_seen(''{ws}'')');
    update private.workspace_visits set seen_at = now() + interval '3 minutes' where workspace_id = pg_temp.id('ws') and user_id = pg_temp.id(who);
  end loop;
  foreach ch in array array['dm', 'mine'] loop
    perform pg_temp.say(case ch when 'dm' then 'a' else 'c' end, ch, 'news', 'm_news_' || ch, '4 minutes');
    foreach who in array array['owner', 'admin', 'a', 'b', 'c'] loop
      perform pg_temp.want(format('news in %s, for %s', ch, who), pg_temp.q(who, 'select w->''news'' from jsonb_array_elements(public.my_workspaces()->''workspaces'') w where w->>''id'' = ''{ws}'''),
        case when ch = 'dm' then who = 'b' else who <> 'c' end::text);
    end loop;
  end loop;

  -- Names in the log: of who is gone, only if they wrote where the admins can read it.
  perform public.hub_remove_member(pg_temp.id('owner'), pg_temp.id('ws'), pg_temp.id(k)) from unnest(array['gone', 'left']) k;
  for r in select * from (values ('gone', null), ('left', 'left-' || pg_temp.id('left')), ('a', 'Ann')) v (k, want_) loop
    perform pg_temp.want('log: the name of ' || r.k, pg_temp.q('owner', 'select coalesce(name, ''(none)'') from public.audit_people(''{ws}'') where user_id = ''{' || r.k || '}'''), coalesce(r.want_, '(none)'));
  end loop;
  perform pg_temp.want('log: nothing in it about a dm', (select count(*)::text from public.audit_log l where exists (
    select 1 from public.channels c where c.kind = 'dm' and (strpos(l::text, c.id::text) > 0 or strpos(l::text, c.name) > 0))), '0');
  perform pg_temp.want('... while it has the channels', (select (count(*) > 0)::text from public.audit_log l where l.action = 'member.channels_changed' and strpos(l.detail::text, pg_temp.id('mine')::text) > 0), 'true');

  -- 10. Left alone ---------------------------------------------------------------------------------------
  delete from public.channel_members where channel_id = pg_temp.id('dm') and user_id = pg_temp.id('b');
  perform pg_temp.want('alone: a reads', pg_temp.q('a', 'select count(*) from public.messages where id = ''{m_a}'''), '1');
  perform pg_temp.want('alone: b no longer', pg_temp.q('b', 'select count(*) from public.messages where channel_id = ''{dm}'''), '0');
  perform pg_temp.refused('alone: a can''t write', pg_temp.post('a', 'dm', 'x'), '42501 new row violates row-level security policy for table "messages"');
  perform pg_temp.refused('alone: nor through the api', pg_temp.q('hub', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{dm}'', ''human'', ''{a}'', ''x'')'), '42501 permission_denied:');
  perform pg_temp.refused('alone: nor put an emoji', pg_temp.q('a', 'insert into public.message_reactions (message_id, emoji, user_id) values (''{m_a}'', ''👍'', ''{a}'')'), '42501 ');
  perform pg_temp.want('alone: but takes theirs back', pg_temp.q('a', 'delete from public.message_reactions where message_id = ''{m_a}'''), '1 rows');
  perform pg_temp.want('alone: that is so for the hub', concat_ws('/', private.person_in_channel(pg_temp.id('a'), pg_temp.id('dm'), false), private.person_in_channel(pg_temp.id('a'), pg_temp.id('dm'), true)), 't/f');
  perform pg_temp.want('alone: in an ordinary channel it is no matter', pg_temp.post('owner', 'general', 'echo?'), 'sent');

  -- A bot in one, past every rule: the names it gets are of who is in it.
  set constraints all immediate;
  set constraints all deferred;
  alter table public.channel_members disable trigger user;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (pg_temp.id('ws'), pg_temp.id('dmo'), 'agent', pg_temp.id('helper')), (pg_temp.id('ws'), pg_temp.id('dm'), 'agent', pg_temp.id('helper'));
  alter table public.channel_members enable trigger user;
  for r in select * from (values ('dm', 'a'), ('dmo', 'b owner'), ('proj', 'admin c owner reader')) v (ch, want_) loop
    perform pg_temp.want('people a bot is told of: ' || r.ch, (select string_agg(i.k, ' ' order by i.k) from jsonb_array_elements(public.hub_bot_people(tok)->pg_temp.id(r.ch)::text) p join ids i on i.id::text = p->>'user_id'), r.want_);
  end loop;

  -- 11. Who may call what is new, and the end -----------------------------------------------------------------
  for r in select * from (values ('private.is_dm(uuid)', 'authenticated service_role'), ('private.channel_is_archived(uuid)', 'authenticated'), ('private.channels_kind()', null),
                                 ('private.channel_members_dm()', null), ('private.messages_dm()', null)) v (f, want_) loop
    perform pg_temp.want('may call ' || r.f, (select string_agg(g, ' ' order by g) from unnest(array['anon', 'authenticated', 'service_role']) g where has_function_privilege(g, r.f, 'execute')), r.want_);
  end loop;
  for r in select * from (values ('dm', 'true', 'false'), ('proj', 'false', 'false'), ('old', 'false', 'true'), ('nowhere', 'false', 'false')) v (ch, dm, archived) loop
    perform pg_temp.want('is_dm, channel_is_archived: ' || r.ch, pg_temp.q('a', format('select concat_ws(''/'', private.is_dm(''{%s}'')::text, private.channel_is_archived(''{%1$s}'')::text)', r.ch)), r.dm || '/' || r.archived);
  end loop;
  perform pg_temp.want('a workspace goes with its dms', pg_temp.q('owner', 'delete from public.workspaces where id = ''{ws}'''), '1 rows');
  perform pg_temp.want('... and their messages', (select count(*)::text from public.messages where workspace_id = pg_temp.id('ws')), '0');
end $test$;

do $final$
declare
  total int; bad text;
begin
  select count(*), string_agg(n || '. ' || name || ' (' || detail || ')', E'\n' order by n) filter (where not ok) into total, bad from results;
  if bad is not null then
    raise exception E'channel_kind: % of % checks FAILED:\n%', (select count(*) from results where not ok), total, bad;
  end if;
  raise notice 'channel_kind: all % checks passed', total;
end $final$;
rollback;
