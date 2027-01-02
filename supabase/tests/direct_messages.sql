-- Checks for the direct_messages migration: off until it is turned on, one conversation for the same people, nobody else
-- learns anything of it, what its people see, leaving, coming back and the end of an account, and notifications. What a
-- direct message is not (managed, a place for tasks, in the log) is in channel_kind.sql. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`); everything is rolled back. Runs every check,
-- then raises if any failed.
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
create function pg_temp.names(p_ids uuid[]) returns text language sql as $$
  select coalesce(string_agg(coalesce(i.k, '?'), ' ' order by i.k), '') from unnest(p_ids) x left join ids i on i.id = x;
$$;
-- What a statement gives: of a query, or with "returning", its value, of any other how many rows; or SQLSTATE and message. {x} is the id of x.
-- As a person through grants and RLS ('a'; 'a:app' through an OAuth client, 'a:out' after signing out, 'a:bare' with a
-- token that names no sign-in), as the api ('hub'), 'anon', or the database owner ('db').
create function pg_temp.q(p_who text, p_sql text) returns text language plpgsql as $$
declare
  s text := p_sql; r record; got text; n bigint;
  role_ text := case p_who when 'db' then 'none' when 'hub' then 'service_role' when 'anon' then 'anon' else 'authenticated' end;
  person text := case when role_ = 'authenticated' then split_part(p_who, ':', 1) end;
  how text := split_part(p_who, ':', 2);
begin
  for r in select * from ids loop s := replace(s, '{' || r.k || '}', r.id::text); end loop;
  -- The id of a person's session is their own id, see below.
  perform set_config('request.jwt.claims', case when p_who = 'db' then '' else jsonb_strip_nulls(jsonb_build_object('sub', pg_temp.id(person), 'role', role_,
    'session_id', case how when 'out' then gen_random_uuid() when 'bare' then null else pg_temp.id(person) end,
    'client_id', case how when 'app' then 'some-app' end))::text end, true);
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
-- dm_open: "made" or "found" and which one. A new one is kept under p_k.
create function pg_temp.open(p_who text, p_people text[], p_k text default null, p_ws text default 'ws') returns text language plpgsql as $$
declare got text; r jsonb;
begin
  got := pg_temp.q(p_who, format('select public.dm_open(''{%s}'', %L::uuid[])', p_ws, array(select pg_temp.id(x) from unnest(p_people) x)));
  if got !~ '^{' then
    return got;
  end if;
  r := got::jsonb;
  if (r->>'made')::boolean and p_k is not null then
    insert into ids values (p_k, (r->>'channel_id')::uuid);
  end if;
  return case when (r->>'made')::boolean then 'made ' else 'found ' end || coalesce((select i.k from ids i where i.id = (r->>'channel_id')::uuid), '?')
    || case when r - 'made' - 'channel_id' <> '{}' then ' and more' else '' end;
end;
$$;
-- As the page sends it. Of a new message its id is kept under p_k.
create function pg_temp.post(p_who text, p_ch text, p_body text, p_k text default null, p_root text default null) returns text language plpgsql as $$
declare got text;
begin
  got := pg_temp.q(p_who, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, thread_root_id, reply_to_id)
    values (%L, ''{%s}'', ''human'', ''{%s}'', %L, %5$L, %5$L) returning id', (select workspace_id from public.channels where id = pg_temp.id(p_ch)),
    p_ch, split_part(p_who, ':', 1), p_body, pg_temp.id(p_root)));
  if got ~ '^[0-9a-f-]{36}$' then
    if p_k is not null then insert into ids values (p_k, got::uuid); end if;
    return 'sent';
  end if;
  return got;
end;
$$;
-- now() stands still in here, so a message says when it is from.
create function pg_temp.say(p_who text, p_ch text, p_body text, p_k text, p_at interval default '0', p_root text default null) returns void language plpgsql as $$
begin
  insert into ids (k) values (p_k);
  insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body, created_at, thread_root_id, reply_to_id)
  select pg_temp.id(p_k), c.workspace_id, c.id, 'human', pg_temp.id(p_who), p_body, now() + p_at, pg_temp.id(p_root), pg_temp.id(p_root) from public.channels c where c.id = pg_temp.id(p_ch);
exception when others then
  perform pg_temp.want(format('%s writes in %s', p_who, p_ch), sqlerrm, 'sent');
end;
$$;
-- my_dms, in its order: which one, how many are new, and g(roup) h(idden) p(ost).
create function pg_temp.list(p_who text, p_ws text default 'ws') returns text language plpgsql as $$
declare got text := pg_temp.q(p_who, format('select public.my_dms(''{%s}'')', p_ws));
begin
  if got !~ '^{' then
    return got;
  end if;
  return (select coalesce(string_agg(concat(coalesce(i.k, '?'), ':', d.x->>'unread', ':', case when (d.x->>'group')::boolean then 'g' end,
      case when (d.x->>'hidden')::boolean then 'h' end, case when (d.x->>'can_post')::boolean then 'p' end), ' ' order by d.n), '')
    from jsonb_array_elements(got::jsonb->'dms') with ordinality d (x, n) left join ids i on i.id = (d.x->>'channel_id')::uuid);
end;
$$;
create function pg_temp.dms(p_who text, p_ws text) returns jsonb language sql as $$
  select case when got ~ '^{' then got::jsonb->'dms' else '[]' end from pg_temp.q(p_who, format('select public.my_dms(''{%s}'')', p_ws)) got;
$$;
-- The others in it, as my_dms says: who, "left", and the name of who left.
create function pg_temp.others(p_who text, p_ch text, p_ws text default 'ws') returns text language sql as $$
  select string_agg(concat_ws('/', coalesce(i.k, '?'), case when (o->>'left')::boolean then 'left' end, o->>'name'), ' ' order by i.k, o->>'name')
    from jsonb_array_elements(pg_temp.dms(p_who, p_ws)) d
    cross join jsonb_array_elements(d->'people') o left join ids i on i.id = (o->>'user_id')::uuid
   where d->>'channel_id' = pg_temp.id(p_ch)::text;
$$;
create function pg_temp.of(p_who text, p_ch text, p_key text, p_ws text default 'ws') returns text language sql as $$
  select d->>p_key from jsonb_array_elements(pg_temp.dms(p_who, p_ws)) d where d->>'channel_id' = pg_temp.id(p_ch)::text;
$$;
create function pg_temp.people(p_ch text) returns text language sql as $$
  select pg_temp.names(array(select coalesce(m.user_id, m.agent_id) from public.channel_members m where m.channel_id = pg_temp.id(p_ch)));
$$;
-- Whose conversation it is, who left with which name; and whether the same people still have it (people_key).
create function pg_temp.kept(p_ch text) returns text language sql as $$
  select string_agg(concat_ws('/', coalesce(i.k, '?'), case when m.left_at is not null then 'left' end, m.left_name), ' ' order by i.k)
         || case when (select d.people_key from private.dms d where d.channel_id = pg_temp.id(p_ch)) is null then ', not found' else '' end
    from public.dm_members m left join ids i on i.id = m.user_id where m.channel_id = pg_temp.id(p_ch);
$$;
create function pg_temp.sql_member(p_ch text, p_who text, p_permission text default 'post') returns text language sql as $$
  select format('insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (''{ws}'', ''{%s}'', ''human'', ''{%s}'', %L)', p_ch, p_who, p_permission);
$$;

-- Members of ws: admin, a to h, and z who is in no direct message. other and mate have a workspace of their own.
insert into ids (k) select unnest(array['owner', 'admin', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'z', 'other', 'mate']);
insert into auth.users (id, email, aud, role, email_confirmed_at, created_at)
select id, k || '-' || id || '@dms.example.test', 'authenticated', 'authenticated', now(), now() from ids;
insert into auth.sessions (id, user_id, created_at, updated_at) select id, id, now(), now() from ids;
insert into ids values ('nowhere', gen_random_uuid()); -- no such channel, person or message

do $test$
declare
  who text; x text; got text; want_ text; r record; tok text; before text;
  members text[] := array['admin', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'z'];
begin
  insert into ids values ('ws', (public.hub_bootstrap(pg_temp.id('owner'))->'workspace'->>'id')::uuid);
  insert into ids values ('ws2', (public.hub_bootstrap(pg_temp.id('other'))->'workspace'->>'id')::uuid);
  insert into public.workspace_members (workspace_id, user_id, role, display_name)
  select pg_temp.id('ws'), id, case k when 'admin' then 'admin' else 'member' end::public.workspace_role, case k when 'z' then null else initcap(k) end from ids where k = any (members);
  insert into public.workspace_members (workspace_id, user_id, role, display_name) values (pg_temp.id('ws2'), pg_temp.id('mate'), 'member', 'Mate');
  insert into ids select 'general', id from public.channels where workspace_id = pg_temp.id('ws');
  insert into ids select 'echo', id from public.agents where workspace_id = pg_temp.id('ws');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select pg_temp.id('ws'), pg_temp.id('general'), 'human', pg_temp.id(k) from unnest(members) k where k <> 'admin';

  -- 1. Off until it is turned on -----------------------------------------------------------
  perform pg_temp.want('off: as it comes', (select concat_ws('/', count(*), bool_or(s.enabled), count(s.workspaces), max(s.max_people)) from private.dm_settings s), '1/f/0/2');
  perform pg_temp.want('off: my_dms', pg_temp.q('a', 'select public.my_dms(''{ws}'')')::jsonb::text, '{"dms": [], "enabled": false, "max_people": 2}'::jsonb::text);
  perform pg_temp.refused('off: nobody opens one', pg_temp.open('a', array['b']), '55000 dm_off: direct messages are not turned on here');
  perform pg_temp.want('off: nothing was made', (select count(*)::text from public.channels where kind = 'dm') || (select count(*) from private.dms), '00');
  perform pg_temp.refused('settings: one row', pg_temp.tried('db', 'insert into private.dm_settings (only_one) values (false)'), '23514 ');
  foreach x in array array['1', '9'] loop
    perform pg_temp.refused('settings: max_people ' || x, pg_temp.tried('db', 'update private.dm_settings set max_people = ' || x), '23514 ');
  end loop;
  update private.dm_settings set enabled = true, workspaces = array[pg_temp.id('ws2')];
  perform pg_temp.refused('on for another workspace only', pg_temp.open('a', array['b']), '55000 dm_off:');
  perform pg_temp.want('... my_dms says so', pg_temp.q('a', 'select public.my_dms(''{ws}'')->>''enabled''') || '/' || pg_temp.q('other', 'select public.my_dms(''{ws2}'')->>''enabled'''), 'false/true');
  perform pg_temp.want('... where it does open', pg_temp.open('other', array['mate'], 'dm2', 'ws2'), 'made dm2');
  update private.dm_settings set enabled = false;
  perform pg_temp.want('named, but off', pg_temp.q('other', 'select public.my_dms(''{ws2}'')->>''enabled'''), 'false');
  update private.dm_settings set enabled = true, workspaces = '{}';
  perform pg_temp.want('on for no workspace', pg_temp.q('other', 'select public.my_dms(''{ws2}'')->>''enabled'''), 'false');
  update private.dm_settings set workspaces = null;
  perform pg_temp.want('on for all', pg_temp.q('a', 'select public.my_dms(''{ws}'')->>''enabled''') || '/' || pg_temp.q('other', 'select public.my_dms(''{ws2}'')->>''enabled'''), 'true/true');

  -- 2. Opening ------------------------------------------------------------------------------
  perform pg_temp.want('open: a and b', pg_temp.open('a', array['b'], 'ab'), 'made ab');
  for r in select * from (values ('a', '{b}'), ('b', '{a}'), ('a', '{b,b}'), ('a', '{a,b}'), ('b', '{b,a,nobody}')) v (k, p) loop
    perform pg_temp.want(format('open: the same for %s with %s', r.k, r.p), pg_temp.open(r.k, r.p::text[]), 'found ab');
  end loop;
  perform pg_temp.want('open: who is in it', pg_temp.people('ab') || '|' || pg_temp.kept('ab'), 'a b|a b');
  perform pg_temp.want('open: all may post, a added them', (select string_agg(distinct permission || '/' || i.k, ' ') from public.channel_members m join ids i on i.id = m.added_by where m.channel_id = pg_temp.id('ab')), 'post/a');
  perform pg_temp.want('open: the channel', (select concat_ws('/', c.name ~ '^dm-[0-9a-f]{32}$', strpos(c.name, replace(c.id::text, '-', '')), c.visibility, c.kind, coalesce(c.created_by::text, 'nobody'), c.workspace_id = pg_temp.id('ws')) from public.channels c where c.id = pg_temp.id('ab')), 't/0/private/dm/nobody/t');
  perform pg_temp.want('open: the name says nothing of who', (select strpos(d.people_key, left(substr(c.name, 4), 8))::text from public.channels c join private.dms d on d.channel_id = c.id where c.id = pg_temp.id('ab')), '0');
  perform pg_temp.want('open: another name each time', (select count(distinct name)::text from public.channels where kind = 'dm'), '2');
  perform pg_temp.want('open: what is kept', (select concat_ws('/', d.people_count, d.opened_by = pg_temp.id('a'), d.opened_at = now(), d.workspace_id = pg_temp.id('ws')) from private.dms d where d.channel_id = pg_temp.id('ab')), '2/t/t/t');
  perform pg_temp.refused('open: no group', pg_temp.open('a', array['b', 'c']), '22023 dm_people: at most 2 people in a direct message, with you');
  for r in select * from (values ('{a}', '22023 pick at least one other person'), ('{}', '22023 pick at least one other person'), ('{nowhere}', 'P0002 member not found'), ('{other}', 'P0002 member not found'),
                                 ('{b,other}', 'P0002 member not found'), ('{echo}', 'P0002 member not found'), ('{b,c,d,e,f,g,h,z}', '22023 dm_people: at most 8 people')) v (p, want_) loop
    perform pg_temp.refused('open: not with ' || r.p, pg_temp.open('a', r.p::text[]), r.want_);
  end loop;
  perform pg_temp.refused('open: not without people', pg_temp.q('a', 'select public.dm_open(''{ws}'', null)'), '22023 pick at least one other person');
  perform pg_temp.refused('open: not in a workspace of others', pg_temp.open('other', array['b']), '42501 you are not in this workspace');
  perform pg_temp.refused('... nor in none', pg_temp.open('a', array['b'], null, 'nowhere'), '42501 you are not in this workspace');
  -- Every function, by whom it is not for.
  foreach x in array array['dm_open(''{ws}'', array[''{b}'']::uuid[])', 'my_dms(''{ws}'')', 'dm_hide(''{ab}'')', 'dm_seen(''{ab}'', ''{nowhere}'')'] loop
    for r in select * from (values ('a:app', '42501 sign in on the web page'), ('a:out', '28000 signed_out:'), ('a:bare', '28000 signed_out:'), ('anon', '42501 permission denied for function'), ('hub', '42501 permission denied for function')) v (k, want_) loop
      perform pg_temp.refused(format('%s: not %s', split_part(x, '(', 1), r.k), pg_temp.tried(r.k, 'select public.' || x), r.want_);
    end loop;
  end loop;
  update private.dm_settings set max_people = 3;
  perform pg_temp.want('open: three', pg_temp.open('a', array['b', 'c'], 'abc'), 'made abc');
  perform pg_temp.refused('open: not four', pg_temp.open('a', array['b', 'c', 'd']), '22023 dm_people: at most 3 people');
  update private.dm_settings set max_people = 8;
  perform pg_temp.want('open: eight', pg_temp.open('a', array['b', 'c', 'd', 'e', 'f', 'g', 'h'], 'eight'), 'made eight');
  foreach who in array array['b', 'c'] loop
    perform pg_temp.want('open: the three again, by ' || who, pg_temp.open(who, array(select k from unnest(array['c', 'a', 'b']) k where k <> who)), 'found abc');
  end loop;
  update private.dm_settings set max_people = 2;
  perform pg_temp.want('open: the three stay when groups end', pg_temp.open('b', array['a', 'c']), 'found abc');
  perform pg_temp.want('open: how many people', (select string_agg(i.k || ':' || d.people_count, ' ' order by i.k) from private.dms d join ids i on i.id = d.channel_id), 'ab:2 abc:3 dm2:2 eight:8');
  -- How often. Counted over all workspaces.
  insert into public.channels (workspace_id, name, visibility, kind) select pg_temp.id('ws2'), 'dm-' || n, 'private', 'dm' from generate_series(1, 30) n;
  insert into private.dms (channel_id, workspace_id, people_count, opened_by) select c.id, c.workspace_id, 2, pg_temp.id('g') from public.channels c where c.name ~ '^dm-\d{1,2}$';
  perform pg_temp.refused('often: not the 31st in an hour', pg_temp.open('g', array['h']), '54000 dm_rate:');
  perform pg_temp.want('often: others can, with them too', pg_temp.open('h', array['g'], 'gh'), 'made gh');
  perform pg_temp.want('often: one that is there is found', pg_temp.open('g', array['h']), 'found gh');
  update private.dms set opened_at = now() - interval '61 minutes' where channel_id = (select id from public.channels where name = 'dm-7' and workspace_id = pg_temp.id('ws2'));
  perform pg_temp.want('often: the 30th can', pg_temp.open('g', array['f'], 'fg'), 'made fg');
  perform pg_temp.refused('often: and then no more', pg_temp.open('g', array['e']), '54000 dm_rate:');
  delete from public.channels where name ~ '^dm-\d{1,2}$' and workspace_id = pg_temp.id('ws2');

  -- 3. The list -----------------------------------------------------------------------------
  perform pg_temp.want('list: who opened it has it', (select string_agg(y, ' ' order by y) from string_to_table(pg_temp.list('a'), ' ') y), 'ab:0:p abc:0:gp eight:0:gp');
  perform pg_temp.q(k, 'select public.dm_hide(''{abc}'')') from unnest(array['b', 'c']) k; -- they opened it too
  perform pg_temp.q('b', 'select public.dm_hide(''{ab}'')');
  perform pg_temp.want('list: the others only once something is said', concat_ws('|', pg_temp.list('b'), pg_temp.list('c'), pg_temp.list('d')), '||');
  perform pg_temp.want('list: b opens it too', pg_temp.open('b', array['a']) || '|' || pg_temp.list('b'), 'found ab|ab:0:p');
  perform pg_temp.want('hide: before anything is said, it is gone', pg_temp.q('b', 'select public.dm_hide(''{ab}'')') || '|' || pg_temp.list('b'), '|');
  perform pg_temp.say('a', 'ab', 'zebra one', 'm1', '1 minute');
  perform pg_temp.want('list: now b has it', pg_temp.list('b'), 'ab:1:p');
  perform pg_temp.want('list: a has nothing new, and that one first', split_part(pg_temp.list('a'), ' ', 1), 'ab:0:p');
  perform pg_temp.say('b', 'ab', 'zebra two', 'm2', '2 minutes', 'm1');
  perform pg_temp.want('list: a reply in a thread is new', pg_temp.of('a', 'ab', 'unread'), '1');
  perform pg_temp.say('c', 'abc', 'zebra three', 'm3', '3 minutes');
  perform pg_temp.want('list: the last written one first', regexp_replace(pg_temp.list('a'), ' eight.*', ''), 'abc:1:gp ab:1:p');
  perform pg_temp.want('list: of a group, who is in it', pg_temp.others('a', 'abc') || '|' || pg_temp.others('c', 'abc'), 'b c|a b');
  perform pg_temp.want('list: d has none of it', pg_temp.list('d'), '');
  perform pg_temp.say('a', 'eight', 'zebra four', 'm4', '30 seconds');
  perform pg_temp.want('list: by when, not by when it came', pg_temp.list('a'), 'abc:1:gp ab:1:p eight:0:gp');
  perform pg_temp.want('list: when', concat_ws('/', pg_temp.of('a', 'ab', 'at')::timestamptz = now() + interval '2 minutes', pg_temp.of('b', 'ab', 'at')::timestamptz = now() + interval '2 minutes'), 't/t');
  perform pg_temp.say('b', 'ab', 'from before', 'm0', '-1 minute');
  perform pg_temp.want('list: an older one doesn''t turn it back', (select count(*)::text from public.dm_members where channel_id = pg_temp.id('ab') and last_message_at = now() + interval '2 minutes'), '2');
  perform pg_temp.want('list: everybody''s row is told', (select count(*)::text from public.dm_members where channel_id = pg_temp.id('eight') and last_message_at = now() + interval '30 seconds'), '8');
  perform pg_temp.want('list: only of this workspace', pg_temp.list('other', 'ws2') || '|' || pg_temp.list('mate', 'ws2'), 'dm2:0:p|');
  foreach who in array array['owner', 'admin', 'z'] loop
    perform pg_temp.want('list: nothing for ' || who, pg_temp.q(who, 'select public.my_dms(''{ws}'')->>''dms'''), '[]');
  end loop;
  foreach x in array array['ws', 'nowhere'] loop
    perform pg_temp.refused('list: not of a workspace one is not in, ' || x, pg_temp.list('other', x), '42501 you are not in this workspace');
  end loop;

  -- Read up to here.
  perform pg_temp.want('seen: a read the first two', pg_temp.q('a', 'select public.dm_seen(''{ab}'', ''{m2}'')') || pg_temp.of('a', 'ab', 'unread'), '0');
  perform pg_temp.want('seen: it is kept', (pg_temp.of('a', 'ab', 'seen_at')::timestamptz = now() + interval '2 minutes')::text, 'true');
  perform pg_temp.want('seen: b''s is their own', pg_temp.of('b', 'ab', 'unread') || coalesce(pg_temp.of('b', 'ab', 'seen_at'), ' none'), '1 none');
  perform pg_temp.want('seen: an older one changes nothing', pg_temp.q('a', 'select public.dm_seen(''{ab}'', ''{m0}'')') || pg_temp.of('a', 'ab', 'unread'), '0');
  perform pg_temp.say('b', 'ab', 'zebra later', 'm5', '4 minutes');
  perform pg_temp.say('b', 'ab', 'and later', 'm6', '5 minutes');
  perform pg_temp.want('seen: what came since is new', pg_temp.of('a', 'ab', 'unread'), '2');
  perform pg_temp.want('seen: one of them', pg_temp.q('a', 'select public.dm_seen(''{ab}'', ''{m5}'')') || pg_temp.of('a', 'ab', 'unread'), '1');
  foreach x in array array['m3', 'nowhere'] loop
    perform pg_temp.refused('seen: not by ' || x, pg_temp.q('a', format('select public.dm_seen(''{ab}'', ''{%s}'')', x)), 'P0002 message not found');
  end loop;
  perform pg_temp.refused('seen: not by nothing', pg_temp.q('a', 'select public.dm_seen(''{ab}'', null)'), 'P0002 message not found');
  perform pg_temp.say('a', 'general', 'hi', 'm_gen', '1 minute');
  perform pg_temp.refused('seen: no ordinary channel', pg_temp.q('a', 'select public.dm_seen(''{general}'', ''{m_gen}'')'), 'P0002 message not found');
  perform pg_temp.refused('hide: no ordinary channel', pg_temp.q('a', 'select public.dm_hide(''{general}'')'), 'P0002 channel not found');
  perform pg_temp.want('seen: none of these changed it', pg_temp.of('a', 'ab', 'unread'), '1');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
  select pg_temp.id('ws'), pg_temp.id('fg'), 'human', pg_temp.id('g'), 'n' || n, now() + n * interval '1 second' from generate_series(1, 99) n;
  perform pg_temp.want('new: 99', pg_temp.of('f', 'fg', 'unread') || '/' || pg_temp.of('g', 'fg', 'unread'), '99/0');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) select pg_temp.id('ws'), pg_temp.id('fg'), 'human', pg_temp.id('g'), 'n' || n from generate_series(1, 5) n;
  perform pg_temp.want('new: counted up to 100', pg_temp.of('f', 'fg', 'unread'), '100');

  -- Off the list.
  perform pg_temp.q('a', 'select public.dm_hide(''{ab}'')');
  perform pg_temp.want('hide: marked, for a alone', concat_ws('/', pg_temp.of('a', 'ab', 'hidden'), pg_temp.of('b', 'ab', 'hidden'), pg_temp.of('a', 'abc', 'hidden')), 'true/false/false');
  perform pg_temp.want('hide: opening brings it back', pg_temp.open('a', array['b']) || '/' || pg_temp.of('a', 'ab', 'hidden'), 'found ab/false');
  perform pg_temp.q('a', 'select public.dm_hide(''{ab}'')');
  perform pg_temp.q('b', 'select public.dm_hide(''{ab}'')');
  perform pg_temp.want('hide: b opens it, for b', pg_temp.open('b', array['a']) || '/' || pg_temp.of('b', 'ab', 'hidden') || '/' || pg_temp.of('a', 'ab', 'hidden'), 'found ab/false/true');
  perform pg_temp.say('b', 'ab', 'you there', 'm7', '6 minutes');
  perform pg_temp.want('hide: a new message brings it back', pg_temp.of('a', 'ab', 'hidden'), 'false');

  -- 4. Nobody else --------------------------------------------------------------------------
  perform pg_temp.want('rows: a has their own', pg_temp.q('a', 'select count(*) || ''/'' || count(distinct user_id) || ''/'' || min(user_id::text) from public.dm_members'), '3/1/' || pg_temp.id('a'));
  perform pg_temp.want('rows: in ab a sees one', pg_temp.q('a', 'select count(*) from public.dm_members where channel_id = ''{ab}''') || pg_temp.q('a', 'select count(*) from public.channel_members where channel_id = ''{ab}'''), '12');
  foreach who in array array['owner', 'admin', 'z', 'other', 'a:app', 'a:out'] loop
    foreach x in array array['dm_members', 'messages', 'channel_members', 'message_state_log'] loop
      continue when who = 'a:out' and x = 'channel_members'; -- PostgREST turns them away before this one
      perform pg_temp.want(format('rows: %s sees no %s', who, x), pg_temp.q(who, format('select count(*) from public.%I where channel_id in (''{ab}'', ''{abc}'', ''{eight}'')', x)), '0');
    end loop;
  end loop;
  perform pg_temp.want('rows: nobody is told who else there is', pg_temp.q('a', 'select count(*) from public.dm_members where user_id <> ''{a}'''), '0');
  foreach who in array array['a', 'owner', 'hub', 'anon'] loop
    foreach x in array array['insert into public.dm_members (channel_id, workspace_id, user_id) values (''{ab}'', ''{ws}'', ''{z}'')', 'update public.dm_members set left_at = null', 'delete from public.dm_members',
                             'insert into private.dms (channel_id, workspace_id, people_count) values (''{ab}'', ''{ws}'', 2)', 'update private.dm_settings set enabled = true', 'select count(*) from private.dms', 'select count(*) from private.dm_settings'] loop
      perform pg_temp.refused(format('rows: %s can''t: %s', who, left(x, 40)), pg_temp.tried(who, x), '42501 permission denied for ');
    end loop;
  end loop;
  -- The functions: one answer for a direct message of others and for none at all.
  if not exists (select 1 from vault.secrets where name = 'botdle_api_url') then
    perform vault.create_secret('http://127.0.0.1:9/functions/v1/api', 'botdle_api_url');
  end if;
  perform private.push_start();
  perform public.hub_push_keys_save((select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_key'), 'B' || repeat('P', 86), repeat('s', 43));
  for r in select * from (values
    ('dm_seen', 'select public.dm_seen(''{CH}'', ''{M}'')', 'P0002 message not found', ''),
    ('dm_hide', 'select public.dm_hide(''{CH}'')', 'P0002 channel not found', ''),
    ('threads', 'select count(*) from public.channel_threads(''{CH}'', array[''{M}'']::uuid[])', '0', '1'),
    ('thread_seen', 'select public.thread_seen(''{R}'')', '42501 no such message in a thread', ''),
    ('push_seen', 'select public.push_seen(''{CH}'')', '42501 push_channel: no such channel', ''),
    ('body_text', 'select coalesce(public.body_text(jsonb_populate_record(null::public.messages, ''{"id": "{M}"}'')), ''nothing'')', 'nothing', 'zebra one'),
    ('search in it', 'select count(*) from public.search_messages(''{ws}'', array[''zebra''], ''{CH}'', p_dms => true)', '0', '3'),
    ('files', 'select left(public.attachment_slot_for_me(''{CH}'', ''a.png'', ''image/png'', 9)::text, 1)', '42501 ', '{'),
    ('list', 'select count(*) from jsonb_array_elements(public.my_dms(''{ws}'')->''dms'') d where d->>''channel_id'' = ''{CH}''', '0', '1'),
    ('a message', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{CH}'', ''human'', ''{WHO}'', ''x'')', '42501 new row violates row-level security policy for table "messages"', '1 rows'),
    ('a person', 'insert into public.channel_members (workspace_id, channel_id, kind, user_id, added_by) values (''{ws}'', ''{CH}'', ''human'', ''{WHO}'', ''{WHO}'')', '42501 new row violates row-level security policy for table "channel_members"', null)
    ) v (name, s, no, yes) loop
    foreach who in array array['owner', 'admin', 'z'] loop
      x := replace(r.s, '{WHO}', '{' || who || '}');
      got := pg_temp.tried(who, replace(replace(replace(x, '{CH}', '{ab}'), '{M}', '{m1}'), '{R}', '{m2}'));
      perform pg_temp.refused(format('%s: not for %s', r.name, who), got, r.no);
      perform pg_temp.want('... as of no channel', got, pg_temp.tried(who, replace(replace(replace(x, '{CH}', '{nowhere}'), '{M}', '{nowhere}'), '{R}', '{nowhere}')));
    end loop;
    if r.yes is not null then
      perform pg_temp.want(r.name || ': for a', pg_temp.tried('a', replace(replace(replace(replace(r.s, '{WHO}', '{a}'), '{CH}', '{ab}'), '{M}', '{m1}'), '{R}', '{m2}')), r.yes);
    end if;
  end loop;
  foreach who in array array['owner', 'admin', 'z', 'a'] loop
    got := pg_temp.tried('hub', format('select public.hub_push_mute(''{%s}'', ''{%1$s}'', ''{ab}'', true)', who));
    perform pg_temp.refused('mute: ' || who, got, case who when 'a' then '{"muted": true}' else 'P0002 push_channel: no such channel' end);
    if who <> 'a' then
      perform pg_temp.want('... as of no channel', got, pg_temp.tried('hub', format('select public.hub_push_mute(''{%s}'', ''{%1$s}'', ''{nowhere}'', true)', who)));
    end if;
  end loop;

  -- 5. Search -------------------------------------------------------------------------------
  insert into ids values ('old', gen_random_uuid()), ('side', gen_random_uuid());
  insert into public.channels (id, workspace_id, name, visibility, created_by) values (pg_temp.id('old'), pg_temp.id('ws'), 'old', 'private', pg_temp.id('owner')), (pg_temp.id('side'), pg_temp.id('ws'), 'side', 'private', pg_temp.id('owner'));
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (pg_temp.id('ws'), pg_temp.id('side'), 'human', pg_temp.id('a'));
  perform pg_temp.say('owner', 'old', 'zebra old', 's1', '1 minute');
  perform pg_temp.say('owner', 'side', 'zebra side', 's2', '100 seconds');
  perform pg_temp.say('z', 'general', 'Zebra crossing', 's3', '200 seconds');
  insert into ids values ('s4', gen_random_uuid());
  insert into public.messages (id, workspace_id, channel_id, sender_kind, body) values (pg_temp.id('s4'), pg_temp.id('ws'), pg_temp.id('general'), 'system', 'zebra notice');
  perform public.hub_archive_channel(pg_temp.id('owner'), pg_temp.id('old'), true);
  for r in select * from (values ('owner', 's3 s2 s1', 's3 s2 s1'), ('a', 's3 s2', 'm5 s3 m3 m2 s2 m1 m4'), ('b', 's3', 'm5 s3 m3 m2 m1 m4'), ('z', 's3', 's3'), ('other', null, null), ('a:app', null, null)) v (k, without, with_) loop
    x := 'select string_agg(i.k, '' '' order by m.n) from (select id, row_number() over () n from public.search_messages(''{ws}'', array[''zebra'']%s)) m join (select * from jsonb_each_text(%L)) i (k, id) on i.id::uuid = m.id';
    want_ := (select jsonb_object_agg(k, id) from ids where k ~ '^[ms]\d$');
    perform pg_temp.want('search: as before, ' || r.k, pg_temp.q(r.k, format(x, '', want_)), r.without);
    perform pg_temp.want('search: four by place, ' || r.k, pg_temp.q(r.k, format(x, ', null, 51', want_)), r.without);
    perform pg_temp.want('search: p_dms false, ' || r.k, pg_temp.q(r.k, format(x, ', p_dms => false', want_)), r.without);
    perform pg_temp.want('search: p_dms, ' || r.k, pg_temp.q(r.k, format(x, ', p_dms => true', want_)), r.with_);
  end loop;
  x := 'select count(*) from public.search_messages(p_workspace_id => ''{ws}'', p_words => array[''zebra''], p_channel_id => %s, p_limit => %s%s)';
  perform pg_temp.want('search: four by name', pg_temp.q('a', format(x, '''{side}''', 51, '')), '1');
  perform pg_temp.want('search: in a dm, as pages from before ask', pg_temp.q('a', format(x, '''{ab}''', 51, '')), '0');
  perform pg_temp.want('search: in a dm', pg_temp.q('a', format(x, '''{ab}''', 51, ', p_dms => true')), '3');
  perform pg_temp.want('search: at most', pg_temp.q('a', format(x, 'null', 2, ', p_dms => true')), '2');
  perform pg_temp.want('search: p_dms null finds none', pg_temp.q('a', format(x, 'null', 51, ', p_dms => null')), '2');
  perform pg_temp.want('search: no words', pg_temp.q('a', 'select count(*) from public.search_messages(''{ws}'', ''{}'', p_dms => true)'), '0');
  perform pg_temp.want('search: there is one of it', (select count(*)::text from pg_proc where proname = 'search_messages'), '1');

  -- 6. Who can be put in one ------------------------------------------------------------------
  insert into ids values ('bot', gen_random_uuid());
  insert into public.agents (id, workspace_id, handle, display_name, created_by) values (pg_temp.id('bot'), pg_temp.id('ws'), 'coder', 'Coder', pg_temp.id('owner'));
  foreach who in array array['db', 'hub'] loop
    for r in select * from (values
      ('a bot', 'insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (''{ws}'', ''{ab}'', ''agent'', ''{bot}'', ''post'')'),
      ('who is not in the list', pg_temp.sql_member('ab', 'z')),
      ('a''s row to z', 'update public.channel_members set user_id = ''{z}'' where channel_id = ''{ab}'' and user_id = ''{a}'''),
      ('more than post', 'update public.channel_members set permission = ''admin'' where channel_id = ''{ab}'' and user_id = ''{a}'''),
      ('less than post', 'update public.channel_members set permission = ''read'' where channel_id = ''{ab}'' and user_id = ''{a}'''),
      ('a row out of it', 'update public.channel_members set channel_id = ''{side}'' where channel_id = ''{ab}'' and user_id = ''{b}'''),
      ('a row from a channel', 'update public.channel_members set channel_id = ''{ab}'' where channel_id = ''{general}'' and user_id = ''{z}'''),
      ('a row from another dm', 'update public.channel_members set channel_id = ''{ab}'' where channel_id = ''{abc}'' and user_id = ''{c}''')) v (name, s) loop
      perform pg_temp.refused(format('in: not %s, %s', r.name, who), pg_temp.tried(who, r.s), '55000 dm_members: only the people of a direct message');
    end loop;
  end loop;
  -- Who is in the list, and whose row is not there: the move is refused all the same.
  perform pg_temp.refused('in: nor by moving it', pg_temp.tried('db', 'with x as (delete from public.channel_members where channel_id = ''{ab}'' and user_id = ''{b}'') update public.channel_members set channel_id = ''{ab}'' where channel_id = ''{general}'' and user_id = ''{b}'''), '55000 dm_members:');
  delete from public.channel_members where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b');
  foreach x in array array['read', 'task', 'admin'] loop
    perform pg_temp.refused('in: nor with the permission ' || x, pg_temp.tried('db', pg_temp.sql_member('ab', 'b', x)), '55000 dm_members:');
  end loop;
  perform pg_temp.refused('in: b''s empty place by moving a row', pg_temp.tried('db', 'update public.channel_members set channel_id = ''{ab}'' where channel_id = ''{general}'' and user_id = ''{b}'''), '55000 dm_members:');
  update public.dm_members set left_at = now() where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b');
  perform pg_temp.refused('in: not who left', pg_temp.tried('db', pg_temp.sql_member('ab', 'b')), '55000 dm_members:');
  update public.dm_members set left_at = null where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b');
  perform pg_temp.want('in: who is in the list', pg_temp.q('db', pg_temp.sql_member('ab', 'b')), '1 rows');
  update public.dm_members set left_at = now() where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b');
  perform pg_temp.want('in: who added somebody can go, whatever the list says', pg_temp.tried('db', 'update public.channel_members set added_by = null where channel_id = ''{ab}'' and user_id = ''{b}'''), '1 rows');
  update public.dm_members set left_at = null where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b');
  perform pg_temp.want('in: who added them can change', pg_temp.q('db', 'update public.channel_members set added_by = null where channel_id = ''{ab}'''), '2 rows');
  perform pg_temp.refused('in: not together with more', pg_temp.tried('db', 'update public.channel_members set added_by = ''{a}'', permission = ''admin'' where channel_id = ''{ab}'''), '55000 dm_members:');
  perform pg_temp.refused('in: the api connects no bot to it', pg_temp.tried('hub', 'select public.hub_connect_create(''{owner}'', ''{ws}'', ''newbot'', ''New'', array[''{ab}'']::uuid[], ''[]'')'), '22023 channel not in workspace');
  perform pg_temp.refused('in: nor invites anybody to it', pg_temp.tried('hub', 'select public.hub_workspace_invite_create(''{owner}'', ''{ws}'', ''member'', array[''{ab}'']::uuid[], 1, 7)'), '22023 channel not in workspace');
  perform pg_temp.want('in: an ordinary channel takes all of it', pg_temp.tried('db', 'insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values (''{ws}'', ''{side}'', ''agent'', ''{bot}'', ''task'')')
    || '/' || pg_temp.tried('db', 'update public.channel_members set permission = ''admin'' where channel_id = ''{side}'' and user_id = ''{a}'''), '1 rows/1 rows');
  perform pg_temp.want('in: nothing of this stayed', pg_temp.people('ab') || '|' || pg_temp.people('abc'), 'a b|a b c');
  for r in select * from (values ('no name of who is gone', 'user_id = null, left_at = now(), left_name = ''x''', '1 rows'), ('a short key', null, '23514 ')) v (name, s, want_) loop
    perform pg_temp.refused('kept: ' || r.name, pg_temp.tried('db', case when r.s is null then 'update private.dms set people_key = ''x'' where channel_id = ''{ab}''' else 'update public.dm_members set ' || r.s || ' where channel_id = ''{ab}'' and user_id = ''{b}''' end), r.want_);
  end loop;
  perform pg_temp.refused('kept: who is there has an account', pg_temp.tried('db', 'insert into public.dm_members (channel_id, workspace_id) values (''{ab}'', ''{ws}'')'), '23514 ');
  perform pg_temp.refused('kept: in a workspace that there is', pg_temp.tried('db', 'update public.dm_members set workspace_id = ''{nowhere}'' where channel_id = ''{ab}'''), '23503 ');
  perform pg_temp.want('kept: goes with its channel', pg_temp.tried('db', 'delete from public.channels where id = ''{eight}'''), '1 rows');
  perform pg_temp.refused('kept: nobody twice', pg_temp.tried('db', 'insert into public.dm_members (channel_id, workspace_id, user_id) values (''{ab}'', ''{ws}'', ''{a}'')'), '23505 ');
  perform pg_temp.refused('kept: one for the same people', pg_temp.tried('db', 'update private.dms d set people_key = (select people_key from private.dms where channel_id = ''{ab}'') where channel_id = ''{abc}'''), '23505 ');
  foreach x in array array['1', '9'] loop
    perform pg_temp.refused('kept: people_count ' || x, pg_temp.tried('db', 'update private.dms set people_count = ' || x || ' where channel_id = ''{ab}'''), '23514 ');
  end loop;

  -- 7. Names ----------------------------------------------------------------------------------
  x := (select name from public.channels where id = pg_temp.id('ab'));
  perform pg_temp.want('name: a dm''s is free for a channel', pg_temp.tried('owner', format('insert into public.channels (workspace_id, name, visibility, created_by) values (''{ws}'', %L, ''private'', ''{owner}'') returning name', x)), x);
  perform pg_temp.want('name: and to rename one to', pg_temp.tried('owner', format('update public.channels set name = %L where id = ''{side}''', x)), '1 rows');
  perform pg_temp.want('name: where the api makes one', (pg_temp.tried('hub', format('select private.channel_make(''{ws}'', %L, ''{owner}'', ''{}'')', x)) ~ '^[0-9a-f-]{36}$')::text, 'true');
  foreach who in array array['owner', 'a'] loop
    perform pg_temp.want('name: two channels can''t have one, ' || who, pg_temp.tried(who, format('insert into public.channels (workspace_id, name, visibility, created_by) values (''{ws}'', ''side'', ''private'', ''{%s}'')', who)),
      '23505 duplicate key value violates unique constraint "channels_workspace_id_name_key"');
  end loop;
  perform pg_temp.refused('name: nor by renaming', pg_temp.tried('owner', 'update public.channels set name = ''side'' where id = ''{general}'''), '23505 duplicate key value violates unique constraint "channels_workspace_id_name_key"');
  perform pg_temp.refused('name: nor an archived one''s', pg_temp.tried('owner', 'update public.channels set name = ''old'' where id = ''{side}'''), '23505 ');
  perform pg_temp.want('name: in another workspace', pg_temp.tried('db', 'insert into public.channels (workspace_id, name) values (''{ws2}'', ''side'')'), '1 rows');

  -- 8. Notifications -----------------------------------------------------------------------------
  delete from private.push_deliveries;
  foreach who in array array['owner', 'a', 'b', 'c', 'z'] loop
    perform pg_temp.want('push: ' || who || ' has a device', left(pg_temp.q('hub', format('select public.hub_push_subscribe(''{%s}'', ''{%1$s}'', ''https://fcm.googleapis.com/fcm/send/%1$s'', ''B'' || repeat(''d'', 86), repeat(''a'', 22), ''B'' || repeat(''P'', 86), ''https://app.botdle.com'', ''en'')', who)), 1), '{');
  end loop;
  perform pg_temp.want('push: and c a second', left(pg_temp.q('hub', 'select public.hub_push_subscribe(''{c}'', ''{c}'', ''https://fcm.googleapis.com/fcm/send/c2'', ''B'' || repeat(''d'', 86), repeat(''a'', 22), ''B'' || repeat(''P'', 86), ''https://app.botdle.com'', ''en'')'), 1), '{');
  create function pg_temp.told(p_m text) returns text language sql as $f$
    select coalesce(string_agg(split_part(s.endpoint, '/send/', 2) || ':' || d.kind, ' ' order by s.endpoint, d.kind), '') from private.push_deliveries d join private.push_subscriptions s on s.id = d.subscription_id where d.message_id = pg_temp.id(p_m);
  $f$;
  -- What the api gets, and the queue is empty after.
  create function pg_temp.claim() returns table (dev text, i jsonb) language plpgsql as $f$
  begin
    return query select split_part(x->'subscription'->>'endpoint', '/send/', 2), x from jsonb_array_elements(public.hub_push_claim((select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_key'), 50)->'items') x;
    delete from private.push_deliveries;
  end;
  $f$;
  perform pg_temp.want('push: a writes, b is told', pg_temp.post('a', 'ab', 'hello', 'p1') || '|' || pg_temp.told('p1'), 'sent|b:dm');
  select * into r from pg_temp.claim() limit 1;
  perform pg_temp.want('push: how', concat_ws('/', r.dev, r.i->>'kind', r.i->>'who', r.i->>'count', jsonb_typeof(r.i->'group'), r.i->>'group', jsonb_typeof(r.i->'channel'), r.i->>'channel_id' = pg_temp.id('ab')::text, r.i->>'plain', r.i->>'locked'), 'b/dm/A/1/boolean/false/null/t/false/false');
  perform pg_temp.want('push: no name of it anywhere', (strpos(r.i::text, (select name from public.channels where id = pg_temp.id('ab'))) = 0)::text, 'true');
  perform pg_temp.want('push: in a group, every device of the others', pg_temp.post('a', 'abc', 'hello', 'p2') || '|' || pg_temp.told('p2'), 'sent|b:dm c:dm c2:dm');
  perform pg_temp.want('push: a group', (select string_agg(concat_ws('/', dev, i->>'kind', jsonb_typeof(i->'group'), i->>'group', jsonb_typeof(i->'channel')), ' ' order by dev) from pg_temp.claim()), 'b/dm/boolean/true/null c/dm/boolean/true/null c2/dm/boolean/true/null');
  -- A reply that mentions: one kind, once.
  perform pg_temp.want('push: a thread, and @', pg_temp.post('b', 'abc', format('<@%s> and <@%s> see', pg_temp.id('a'), pg_temp.id('c')), 'p3', 'p2') || '|' || pg_temp.told('p3'), 'sent|a:dm c:dm c2:dm');
  perform pg_temp.want('push: who was mentioned', (select count(*)::text from public.messages m, jsonb_array_elements(m.mentioned_people) where m.id = pg_temp.id('p3')), '2');
  perform pg_temp.post('b', 'abc', 'plain', 'p4');
  perform pg_temp.want('push: several go as one, still dm', (select string_agg(concat_ws('/', dev, i->>'kind', i->>'count'), ' ' order by dev) from pg_temp.claim()), 'a/dm/2 c/dm/2 c2/dm/2');
  -- Rows that should not be there.
  perform pg_temp.post('b', 'ab', 'one', 'p5');
  perform pg_temp.post('b', 'ab', 'two', 'p6');
  update private.push_deliveries set kind = 'reply' where message_id = pg_temp.id('p6');
  perform pg_temp.want('push: a stray reply along with it', (select string_agg(concat_ws('/', dev, i->>'kind', i->>'count', i->>'group', jsonb_typeof(i->'channel')), ' ') from pg_temp.claim()), 'a/dm/2/false/null');
  perform pg_temp.post('b', 'ab', 'three', 'p7');
  update private.push_deliveries set kind = 'mention' where message_id = pg_temp.id('p7');
  perform pg_temp.want('push: and alone', (select string_agg(concat_ws('/', dev, i->>'kind', i->>'count', i->>'group', jsonb_typeof(i->'channel')), ' ') from pg_temp.claim()), 'a/dm/1/false/null');
  perform pg_temp.refused('push: no other kinds', pg_temp.tried('db', 'insert into private.push_deliveries (subscription_id, user_id, message_id, kind, channel_id) select id, user_id, ''{p7}'', ''chat'', ''{ab}'' from private.push_subscriptions limit 1'), '23514 ');
  perform public.hub_push_mute(pg_temp.id('c'), pg_temp.id('c'), pg_temp.id('abc'), true);
  perform pg_temp.want('push: not who turned it off', pg_temp.post('a', 'abc', 'psst', 'p8') || '|' || pg_temp.told('p8'), 'sent|b:dm');
  perform public.hub_push_mute(pg_temp.id('c'), pg_temp.id('c'), pg_temp.id('abc'), false);
  delete from private.push_deliveries;
  perform public.hub_push_settings(pg_temp.id('b'), pg_temp.id('b'), true);
  perform pg_temp.post('a', 'ab', 'psst', 'p9');
  perform pg_temp.want('push: without names', (select string_agg(concat_ws('/', i->>'kind', i->>'plain', jsonb_typeof(i->'who'), jsonb_typeof(i->'channel'), i->>'group'), ' ') from pg_temp.claim()), 'dm/true/null/null/false');
  perform public.hub_push_settings(pg_temp.id('b'), pg_temp.id('b'), false);
  -- Ordinary channels.
  perform pg_temp.want('push: #general, a plain one', pg_temp.post('z', 'general', 'hello', 'g1') || '|' || pg_temp.told('g1'), 'sent|');
  perform pg_temp.want('push: #general, a reply', pg_temp.post('a', 'general', 'yes', 'g2', 'g1') || '|' || pg_temp.told('g2'), 'sent|z:reply');
  perform pg_temp.want('push: #general, @', pg_temp.post('a', 'general', format('<@%s> look', pg_temp.id('z')), 'g3') || '|' || pg_temp.told('g3'), 'sent|z:mention');
  perform pg_temp.want('push: #general, both as one', (select string_agg(concat_ws('/', dev, i->>'kind', i->>'count', i->>'channel', i ? 'group'), ' ') from pg_temp.claim()), 'z/mixed/2/general/f');
  perform pg_temp.post('a', 'general', 'yes', 'g4', 'g1');
  perform pg_temp.want('push: #general, one', (select string_agg(concat_ws('/', dev, i->>'kind', i->>'count', i->>'channel', i ? 'group'), ' ') from pg_temp.claim()), 'z/reply/1/general/f');
  update private.push_setup set enabled = false;
  perform pg_temp.want('push: off, nothing is queued', pg_temp.post('a', 'ab', 'quiet', 'p10') || '|' || pg_temp.told('p10'), 'sent|');
  update private.push_setup set enabled = true;
  -- What goes wrong there costs nobody their message.
  alter table private.push_deliveries add constraint test_no_dm check (kind <> 'dm') not valid;
  perform pg_temp.want('push: fails, no other kind for it, and the message is sent', pg_temp.post('a', 'ab', format('<@%s> still', pg_temp.id('b')), 'p11', 'p5') || '|' || pg_temp.told('p11'), 'sent|');
  perform pg_temp.want('... and told to the lists', pg_temp.of('b', 'ab', 'at'), (select to_jsonb(max(created_at))#>>'{}' from public.messages where channel_id = pg_temp.id('ab')));
  alter table private.push_deliveries drop constraint test_no_dm;

  -- 9. Turned off again ------------------------------------------------------------------------------
  update private.dm_settings set enabled = false;
  perform pg_temp.refused('off again: no new one', pg_temp.open('a', array['c']), '55000 dm_off:');
  perform pg_temp.want('off again: one that is there is found', pg_temp.open('a', array['b']), 'found ab');
  foreach who in array array['a', 'hub'] loop
    perform pg_temp.refused('off again: nobody writes, ' || who, pg_temp.q(who, 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{ab}'', ''human'', ''{a}'', ''x'')'), '55000 dm_off: direct messages are not turned on here');
  end loop;
  perform pg_temp.refused('off again: others hear nothing of that', pg_temp.q('z', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{ab}'', ''human'', ''{z}'', ''x'')'), '42501 new row violates row-level security policy for table "messages"');
  perform pg_temp.want('off again: all is read', pg_temp.q('b', 'select public.body_text(m) from public.messages m where m.id = ''{m1}'''), 'zebra one');
  perform pg_temp.want('off again: the list', concat_ws('/', pg_temp.q('a', 'select public.my_dms(''{ws}'')->>''enabled'''), pg_temp.of('a', 'ab', 'can_post'), pg_temp.of('a', 'abc', 'can_post')), 'false/false/false');
  perform pg_temp.want('off again: seen, and off the list', pg_temp.q('a', 'select public.dm_seen(''{ab}'', ''{m7}'')') || pg_temp.q('a', 'select public.dm_hide(''{ab}'')') || pg_temp.of('a', 'ab', 'hidden'), 'true');
  perform pg_temp.want('off again: channels go on', pg_temp.post('a', 'general', 'x'), 'sent');
  update private.dm_settings set enabled = true, workspaces = array[pg_temp.id('ws2')];
  perform pg_temp.refused('off here only: nobody writes', pg_temp.post('a', 'ab', 'x'), '55000 dm_off:');
  perform pg_temp.want('off here only: others do', pg_temp.post('mate', 'dm2', 'x') || pg_temp.of('mate', 'dm2', 'can_post', 'ws2'), 'senttrue');
  update private.dm_settings set workspaces = null, max_people = 8;
  perform pg_temp.want('on again', pg_temp.post('a', 'ab', 'x') || pg_temp.of('a', 'ab', 'can_post'), 'senttrue');

  -- 10. Leaving and coming back ------------------------------------------------------------------------
  perform pg_temp.want('role: it changes nothing', pg_temp.q('db', 'update public.workspace_members set role = ''admin'' where user_id = ''{b}''') || '|' || pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || pg_temp.kept('abc'), '1 rows|a b|a b|a b c');
  perform pg_temp.q('db', 'update public.workspace_members set role = ''member'' where user_id = ''{b}''');
  perform pg_temp.want('leave: other lists are as they are', pg_temp.open('c', array['d'], 'cd') || pg_temp.post('c', 'cd', 'x') || pg_temp.open('a', array['c', 'd'], 'acd'), 'made cdsentmade acd');
  perform pg_temp.say('b', 'ab', 'last words', 'm8', '10 minutes');
  before := pg_temp.q('a', 'select count(*) from public.messages where channel_id = ''{ab}''');
  perform pg_temp.want('leave: b goes', (pg_temp.q('hub', 'select public.hub_remove_member(''{b}'', ''{ws}'', ''{b}'')') ~ '^{')::text, 'true');
  perform pg_temp.want('leave: two, kept with the name', pg_temp.people('ab') || '|' || pg_temp.kept('ab'), 'a|a b/left/B');
  perform pg_temp.want('leave: a group goes on, and is found no more', pg_temp.people('abc') || '|' || pg_temp.kept('abc'), 'a c|a b/left/B c, not found');
  perform pg_temp.want('leave: those without b don''t change', pg_temp.people('cd') || '|' || pg_temp.kept('cd') || '|' || pg_temp.kept('gh') || '|' || pg_temp.kept('acd'), 'c d|c d|g h|a c d');
  perform pg_temp.want('leave: a reads all of it', pg_temp.q('a', 'select count(*) from public.messages where channel_id = ''{ab}'''), before);
  perform pg_temp.want('leave: a sees who left', concat_ws('|', pg_temp.others('a', 'ab'), pg_temp.of('a', 'ab', 'can_post'), pg_temp.others('a', 'abc'), pg_temp.of('a', 'abc', 'can_post')), 'b/left/B|false|b/left/B c|true');
  perform pg_temp.refused('leave: a can''t write', pg_temp.post('a', 'ab', 'x'), '42501 new row violates row-level security policy for table "messages"');
  perform pg_temp.refused('leave: nor through the api', pg_temp.q('hub', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{ab}'', ''human'', ''{a}'', ''x'')'), '42501 permission_denied:');
  perform pg_temp.refused('leave: nor open it for them', pg_temp.open('a', array['b']), 'P0002 member not found');
  perform pg_temp.want('leave: a can take it off the list and has read it', pg_temp.q('a', 'select public.dm_seen(''{ab}'', ''{m8}'')') || pg_temp.q('a', 'select public.dm_hide(''{ab}'')') || concat_ws('/', pg_temp.of('a', 'ab', 'unread'), pg_temp.of('a', 'ab', 'hidden')), '0/true');
  foreach x in array array['dm_members', 'messages', 'channel_members'] loop
    perform pg_temp.want('leave: b sees no ' || x, pg_temp.q('b', format('select count(*) from public.%I where workspace_id = ''{ws}''', x)), '0');
  end loop;
  perform pg_temp.refused('leave: no list for b', pg_temp.list('b'), '42501 you are not in this workspace');
  perform pg_temp.refused('leave: b has read nothing more', pg_temp.q('b', 'select public.dm_seen(''{ab}'', ''{m8}'')'), 'P0002 message not found');
  perform pg_temp.refused('leave: b hides nothing', pg_temp.q('b', 'select public.dm_hide(''{ab}'')'), 'P0002 channel not found');
  perform pg_temp.refused('leave: b writes nothing', pg_temp.q('b', 'insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (''{ws}'', ''{abc}'', ''human'', ''{b}'', ''x'')'), '42501 ');
  delete from private.push_deliveries;
  before := (select max(last_message_at)::text from public.dm_members where channel_id = pg_temp.id('abc') and user_id = pg_temp.id('b'));
  perform pg_temp.say('c', 'abc', 'without b', 'm9', '11 minutes', 'p2'); -- a thread b had written in
  perform pg_temp.want('leave: b is told nothing of the group', pg_temp.told('m9') || '|' || (select (last_message_at::text = before)::text from public.dm_members where channel_id = pg_temp.id('abc') and user_id = pg_temp.id('b')), 'a:dm|true');
  update private.dm_settings set max_people = 2;

  update private.workspace_departures set left_at = left_at - interval '1 minute'; -- the link is from after that
  tok := public.hub_workspace_invite_create(pg_temp.id('owner'), pg_temp.id('ws'), 'member', array[pg_temp.id('general')], 1, 7)->>'token';
  perform pg_temp.want('back: b, with a link', pg_temp.q('hub', format('select public.hub_workspace_invite_accept(''{b}'', %L)->>''status''', tok)), 'ok');
  perform pg_temp.want('back: the two have it again', pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || (select permission::text from public.channel_members where channel_id = pg_temp.id('ab') and user_id = pg_temp.id('b')), 'a b|a b|post');
  perform pg_temp.want('back: and only that', pg_temp.people('abc') || '|' || pg_temp.kept('abc') || '|' || pg_temp.names(array(select channel_id from public.channel_members where user_id = pg_temp.id('b'))), 'a c|a b/left/B c, not found|ab general');
  perform pg_temp.want('back: both write', pg_temp.post('a', 'ab', 'wb') || pg_temp.post('b', 'ab', 'thanks') || pg_temp.others('a', 'ab') || pg_temp.of('a', 'ab', 'can_post') || pg_temp.of('b', 'ab', 'can_post'), 'sentsentbtruetrue');
  perform pg_temp.want('back: found by both', pg_temp.open('a', array['b']) || '/' || pg_temp.open('b', array['a']), 'found ab/found ab');
  perform pg_temp.want('back: the group is not b''s', regexp_replace(pg_temp.list('b'), ':\d+:', ':') || pg_temp.q('b', 'select count(*) from public.messages where channel_id = ''{abc}''') || pg_temp.q('b', 'select count(*) from public.dm_members where channel_id = ''{abc}'''), 'ab:p00');
  perform pg_temp.refused('back: nor b in it', pg_temp.tried('db', pg_temp.sql_member('abc', 'b')), '55000 dm_members:');
  update private.dm_settings set max_people = 8;
  perform pg_temp.want('back: the three get a new one', pg_temp.open('a', array['b', 'c'], 'abc2') || '/' || pg_temp.open('c', array['b', 'a']), 'made abc2/found abc2');
  -- Removed by an admin, and back without a link. Both at once.
  perform pg_temp.q('hub', 'select public.hub_remove_member(''{admin}'', ''{ws}'', ''{a}'')');
  perform pg_temp.want('removed: a, as if they left', pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || pg_temp.q('a', 'select count(*) from public.messages'), 'b|a/left/A b|0');
  delete from public.workspace_members where workspace_id = pg_temp.id('ws') and user_id = pg_temp.id('b'); -- without the api
  -- b came back with a link, and has no name since.
  perform pg_temp.want('removed: both', pg_temp.people('ab') || '|' || pg_temp.kept('ab'), '|a/left/A b/left');
  perform pg_temp.want('removed: of what b had left before, nothing changes', pg_temp.kept('abc'), 'a/left/A b/left/B c, not found');
  insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws2'), pg_temp.id('a'), 'member');
  perform pg_temp.want('two workspaces: joining one is not coming back to the other', pg_temp.people('ab') || '|' || pg_temp.kept('ab'), '|a/left/A b/left');
  perform pg_temp.want('group: c alone reads, and can''t write', concat_ws('/', pg_temp.people('abc'), (pg_temp.q('c', 'select count(*) from public.messages where channel_id = ''{abc}''') <> '0'), pg_temp.of('c', 'abc', 'can_post'), left(pg_temp.post('c', 'abc', 'x'), 5)), 'c/t/false/42501');
  insert into public.workspace_members (workspace_id, user_id, role, display_name) values (pg_temp.id('ws'), pg_temp.id('a'), 'member', 'Anew');
  perform pg_temp.want('back: a first, alone', pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || pg_temp.of('a', 'ab', 'can_post'), 'a|a b/left|false');
  insert into public.workspace_members (workspace_id, user_id, role, display_name) values (pg_temp.id('ws'), pg_temp.id('b'), 'member', 'B');
  perform pg_temp.want('back: then b', pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || pg_temp.post('b', 'ab', 'again') || '|' || pg_temp.open('b', array['a']), 'a b|a b|sent|found ab');
  perform pg_temp.want('back: a''s other ones of two only', pg_temp.names(array(select channel_id from public.channel_members where user_id = pg_temp.id('a'))), 'ab');
  -- In another workspace nothing happens to them.
  perform pg_temp.want('two workspaces: a has one there too', pg_temp.open('a', array['mate'], 'am', 'ws2') || pg_temp.post('a', 'am', 'lion') || pg_temp.open('a', array['b', 'd'], 'abd'), 'made amsentmade abd');
  perform pg_temp.want('two workspaces: each has its own', coalesce(pg_temp.of('a', 'am', 'at'), 'no') || coalesce(pg_temp.of('a', 'ab', 'at', 'ws2'), 'no') || pg_temp.q('a', 'select count(*) from public.search_messages(''{ws}'', ''{lion}'', p_dms => true)')
    || pg_temp.q('a', 'select count(*) from public.search_messages(''{ws2}'', ''{lion}'', p_dms => true)'), 'nono01');
  perform pg_temp.q('hub', 'select public.hub_remove_member(''{other}'', ''{ws2}'', ''{a}'')');
  perform pg_temp.want('two workspaces: a leaves one', pg_temp.people('am') || '|' || pg_temp.people('ab') || '|' || pg_temp.kept('ab') || '|' || pg_temp.kept('abd'), 'mate|a b|a b|a b d');
  insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws2'), pg_temp.id('a'), 'member');
  perform pg_temp.want('two workspaces: and is back', pg_temp.people('am') || '|' || pg_temp.kept('am'), 'a mate|a mate');
  perform pg_temp.q('hub', 'select public.hub_remove_member(''{other}'', ''{ws2}'', ''{a}'')');
  insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws2'), pg_temp.id('b'), 'member');
  perform pg_temp.want('two workspaces: not with somebody else', pg_temp.people('am') || '|' || pg_temp.kept('am'), 'mate|a/left mate');
  insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('ws2'), pg_temp.id('a'), 'member');
  perform pg_temp.want('two workspaces: the same two have one in each', pg_temp.open('a', array['b'], 'ab2', 'ws2') || '/' || pg_temp.open('a', array['b'], null, 'ws2') || '/' || pg_temp.open('a', array['b']), 'made ab2/found ab2/found ab');

  -- 11. The end of an account ----------------------------------------------------------------------------
  update private.dm_settings set max_people = 8;
  perform pg_temp.want('account: e and f, and a group', pg_temp.open('e', array['f'], 'ef') || pg_temp.open('e', array['f', 'g'], 'efg') || pg_temp.post('e', 'ef', 'from e', 'm10') || pg_temp.post('e', 'efg', 'from e'), 'made efmade efgsentsent');
  perform pg_temp.want('account: h leaves before', left(pg_temp.q('hub', 'select public.hub_remove_member(''{h}'', ''{ws}'', ''{h}'')'), 1) || pg_temp.kept('gh'), '{g h/left/H');
  update public.dm_members set left_at = now() - interval '1 day' where channel_id = pg_temp.id('gh') and user_id = pg_temp.id('h');
  perform pg_temp.want('account: e ends theirs', left(pg_temp.q('hub', 'select public.hub_delete_account(''{e}'')'), 1), '{');
  perform pg_temp.want('account: until it is gone, as who left', pg_temp.people('ef') || '|' || pg_temp.kept('ef'), 'f|e/left/E f');
  perform pg_temp.refused('account: nobody puts them back meanwhile', pg_temp.tried('db', 'insert into public.dm_members (channel_id, workspace_id, user_id) values (''{gh}'', ''{ws}'', ''{e}'')'), '42501 account_deleting:');
  perform pg_temp.q('hub', 'select public.hub_delete_account(''{h}'')');
  foreach who in array array['e', 'h'] loop
    perform pg_temp.want('account: gone, ' || who, pg_temp.q('db', format('delete from auth.users where id = ''{%s}''', who)), '1 rows');
  end loop;
  perform pg_temp.want('account: the name too', pg_temp.people('ef') || '|' || pg_temp.kept('ef') || '|' || pg_temp.kept('efg'), 'f|f ?/left|f g ?/left, not found');
  perform pg_temp.refused('account: nobody finds it by who is gone', pg_temp.open('f', array['e']), 'P0002 member not found');
  perform pg_temp.want('account: also of who had left before', pg_temp.kept('gh') || '|' || (select (left_at < now())::text from public.dm_members where channel_id = pg_temp.id('gh') and user_id is null), 'g ?/left|true');
  perform pg_temp.want('account: others are found as before', pg_temp.kept('ab') || '|' || pg_temp.kept('abd'), 'a b|a b d');
  perform pg_temp.want('account: f still reads it', pg_temp.q('f', 'select public.body_text(m) from public.messages m where m.id = ''{m10}'''), 'from e');
  perform pg_temp.want('account: and sees nobody', pg_temp.q('f', 'select d->>''people'' || (d->>''can_post'') || (d->>''unread'') from jsonb_array_elements(public.my_dms(''{ws}'')->''dms'') d where d->>''channel_id'' = ''{ef}'''), '[{"left": true}]false1');
  perform pg_temp.want('account: e had opened it and added f', (select concat_ws('/', d.opened_by is null, (select count(*) from public.channel_members m where m.channel_id = d.channel_id and m.added_by is null)) from private.dms d where d.channel_id = pg_temp.id('ef')), 't/1');
  perform pg_temp.want('account: the group goes on', pg_temp.people('efg') || '|' || pg_temp.post('g', 'efg', 'x'), 'f g|sent');
  -- Without hub_delete_account.
  perform pg_temp.want('account: c, at once', pg_temp.q('db', 'delete from auth.users where id = ''{c}'''), '1 rows');
  perform pg_temp.want('account: left, without a name', concat_ws('|', pg_temp.people('cd'), pg_temp.kept('cd'), pg_temp.people('abc2'), pg_temp.kept('abc2')), 'd|d ?/left||a/left/A b/left ?/left, not found');
  perform pg_temp.want('account: both gone', pg_temp.q('db', 'delete from auth.users where id = ''{f}''') || '|' || pg_temp.kept('ef') || '|' || (select count(*) from public.messages where id = pg_temp.id('m10')), '1 rows|?/left ?/left|1');
  perform pg_temp.want('account: no name of theirs is left', (select count(*)::text from public.dm_members where left_name in ('C', 'E', 'F', 'H')), '0');
  delete from public.channels where id = pg_temp.id('cd');
  perform pg_temp.want('a channel that is deleted: nothing is kept', (select count(*) from private.dms where channel_id = pg_temp.id('cd')) || '/' || (select count(*) from public.dm_members where channel_id = pg_temp.id('cd')), '0/0');
  -- Who has a workspace: it goes, with what is in it.
  perform pg_temp.want('account: of an owner', left(pg_temp.q('hub', 'select public.hub_delete_account(''{other}'', ''{}'', array[''{ws2}'']::uuid[])'), 1) || pg_temp.q('db', 'delete from auth.users where id = ''{other}'''), '{1 rows');
  perform pg_temp.want('account: with the workspace', (select count(*) from public.channels where workspace_id = pg_temp.id('ws2')) || '/' || (select count(*) from private.dms where workspace_id = pg_temp.id('ws2')) || '/' || (select count(*) from public.dm_members where workspace_id = pg_temp.id('ws2')), '0/0/0');

  -- 12. What the log has, rights, and the end ------------------------------------------------------------------
  perform pg_temp.want('log: nothing of any dm', (select count(*)::text from public.audit_log l where exists (select 1 from public.channels c where c.kind = 'dm' and (strpos(l::text, c.id::text) > 0 or strpos(l::text, c.name) > 0))
    or l.target_type ~ 'dm' or l.action ~ '^dm|direct'), '0');
  perform pg_temp.want('log: who left and came is in it', (select (count(*) >= 5)::text from public.audit_log where workspace_id = pg_temp.id('ws') and action in ('member.removed', 'member.joined')), 'true');
  for r in select * from (values ('public.dm_open(uuid, uuid[])', 'authenticated'), ('public.my_dms(uuid)', 'authenticated'), ('public.dm_seen(uuid, uuid)', 'authenticated'), ('public.dm_hide(uuid)', 'authenticated'),
      ('public.search_messages(uuid, text[], uuid, integer, boolean)', 'authenticated'), ('public.hub_push_claim(text, integer)', 'service_role'), ('private.dm_on(uuid)', null), ('private.dm_member_gone()', null), ('private.dm_person_left()', null),
      ('private.dm_person_back()', null), ('private.dm_on_message()', null), ('private.channel_members_dm()', null), ('private.messages_dm()', null), ('private.push_on_message()', null), ('private.push_on_mention()', null)) v (f, want_) loop
    perform pg_temp.want('may call ' || r.f, (select string_agg(g, ' ' order by g) from unnest(array['anon', 'authenticated', 'service_role']) g where has_function_privilege(g, r.f, 'execute')), r.want_);
  end loop;
  perform pg_temp.want('may touch the tables', (select string_agg(concat_ws(':', g, t, p), ' ') from unnest(array['anon', 'authenticated', 'service_role']) g, unnest(array['private.dms', 'private.dm_settings', 'public.dm_members']) t,
    unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p where has_table_privilege(g, t, p)), 'authenticated:public.dm_members:select');
  perform pg_temp.want('row security is on', (select string_agg(relrowsecurity::text, ' ') from pg_class where oid in ('private.dms'::regclass, 'private.dm_settings'::regclass, 'public.dm_members'::regclass)), 'true true true');
  perform pg_temp.want('pages hear of it', (select string_agg(tablename, ' ' order by tablename) from pg_publication_tables where pubname = 'supabase_realtime' and (tablename like 'dm%')), 'dm_members');
  perform pg_temp.want('a workspace goes with its dms', pg_temp.q('owner', 'delete from public.workspaces where id = ''{ws}'''), '1 rows');
  perform pg_temp.want('... all of them', concat_ws('/', (select count(*) from public.channels where workspace_id = pg_temp.id('ws')), (select count(*) from public.messages where workspace_id = pg_temp.id('ws')),
    (select count(*) from private.dms), (select count(*) from public.dm_members)), '0/0/0/0');
end $test$;

do $final$
declare
  total int; bad text;
begin
  select count(*), string_agg(n || '. ' || name || ' (' || detail || ')', E'\n' order by n) filter (where not ok) into total, bad from results;
  if bad is not null then
    raise exception E'direct_messages: % of % checks FAILED:\n%', (select count(*) from results where not ok), total, bad;
  end if;
  raise notice 'direct_messages: all % checks passed', total;
end $final$;
rollback;
