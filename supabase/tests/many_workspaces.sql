-- Checks for the many_workspaces migration: how many workspaces a person can have, also by plan, making one
-- more, what my_workspaces tells whom, and that a plan holds the same with several workspaces as
-- with one. Run as the database owner on a scratch database that has every migration applied
-- (e.g. `supabase start`); everything is rolled back. Runs every check, then raises if any
-- failed. Several requests at once, and over HTTP: http_many_workspaces.py.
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
  values (gen_random_uuid(), p_name || '-' || gen_random_uuid() || '@many.example.test', now(), 'authenticated', 'authenticated', now()) returning id;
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
create function pg_temp.mine(p_claims jsonb) returns jsonb language sql as $$ select pg_temp.page(p_claims, 'select public.my_workspaces()')::jsonb $$;
-- true or false; null when the workspace is not in the answer at all.
create function pg_temp.news(p_claims jsonb, p_ws uuid) returns text language sql as $$
  select w->>'news' from jsonb_array_elements(pg_temp.mine(p_claims)->'workspaces') w where w->>'id' = p_ws::text;
$$;
create function pg_temp.seen(p_claims jsonb, p_ws uuid) returns text language sql as $$
  select coalesce(nullif(pg_temp.page(p_claims, format('select public.workspace_seen(%L)', p_ws)), ''), 'ok');
$$;
create function pg_temp.make(p_user uuid, p_name text default 'One more', p_request uuid default gen_random_uuid()) returns uuid language sql as $$
  select (public.hub_create_workspace(p_user, p_name, p_request)->'workspace'->>'id')::uuid;
$$;
create function pg_temp.general(p_ws uuid) returns uuid language sql as $$ select id from public.channels where workspace_id = p_ws and name = 'general' $$;
create function pg_temp.owns(p_user uuid) returns bigint language sql as $$ select count(*) from public.workspaces where owner_id = p_user $$;
-- now() stands still in here, so a message says when it is from.
create function pg_temp.say(p_ch uuid, p_kind text, p_who uuid, p_at interval) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, body, created_at)
  select c.workspace_id, c.id, p_kind::public.sender_kind, case when p_kind = 'human' then p_who end, case when p_kind = 'agent' then p_who end, 'x', now() + p_at
    from public.channels c where c.id = p_ch returning id;
$$;

-- 1. A big workspace is not read from end to end ------------------------------------------------------
-- First, because a session plans a function anew only the first times it is called.
do $test$
declare
  o uuid := pg_temp.person('big'); m uuid := pg_temp.person('small');
  po jsonb := pg_temp.token(o); pm jsonb := pg_temp.token(m);
  ws uuid := pg_temp.make(o, 'Big'); before record; after_ record; got text;
begin
  insert into public.channels (workspace_id, name, created_by) select ws, 'c' || i, o from generate_series(1, 120) i;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, m, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, pg_temp.general(ws), 'human', m);
  set local session_replication_role = replica;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at)
    select ws, c.id, 'human', o, 'x', now() - make_interval(secs => i) from public.channels c, generate_series(1, 1000) i where c.workspace_id = ws;
  set local session_replication_role = origin;
  analyze public.messages; analyze public.channels; analyze public.workspace_members;
  select seq_scan, idx_tup_fetch into before from pg_stat_xact_user_tables where relid = 'public.messages'::regclass;
  got := concat_ws('/', pg_temp.news(po, ws), pg_temp.news(pm, ws));
  select seq_scan, idx_tup_fetch into after_ from pg_stat_xact_user_tables where relid = 'public.messages'::regclass;
  perform pg_temp.ok('nothing new among 121,000 messages', got = 'false/false', got);
  perform pg_temp.ok('... found by the index, without reading them', after_.seq_scan = before.seq_scan and after_.idx_tup_fetch - before.idx_tup_fetch < 100,
    format('%s scans, %s rows', after_.seq_scan - before.seq_scan, after_.idx_tup_fetch - before.idx_tup_fetch));
end;
$test$;

-- 2. How many ----------------------------------------------------------------------------------
do $test$
declare
  a uuid := pg_temp.person('a'); b uuid := pg_temp.person('b'); c uuid := pg_temp.person('c'); d uuid := pg_temp.person('d');
  page_a jsonb := pg_temp.token(a); page_b jsonb := pg_temp.token(b);
  own uuid; two uuid; req uuid := gen_random_uuid(); got text; r jsonb; five text;
begin
  perform pg_temp.ok('five to begin with', (select max_owned from private.workspace_settings) = 5);
  own := (public.hub_own_workspace(a)->'workspace'->>'id')::uuid;
  update public.workspaces set created_at = now() - interval '1 day' where id = own;  -- the first: now() stands still in here
  r := public.hub_create_workspace(a, E'  Tea\u200b \n house  ', req);
  two := (r->'workspace'->>'id')::uuid;
  perform pg_temp.ok('one more, with the name tidied up', two <> own and r->'workspace'->>'name' = 'Tea house' and r->'workspace'->>'owner_id' = a::text and pg_temp.owns(a) = 2, r::text);
  perform pg_temp.ok('its maker is the owner in it', exists (select 1 from public.workspace_members where workspace_id = two and user_id = a and role = 'owner'));
  perform pg_temp.ok('the same channels, bots and log as in the first', (select count(distinct x.what) = 1 and count(*) = 2 from (
    select w.id, (select string_agg(concat_ws(' ', ch.name, ch.topic, ch.is_default, ch.visibility, ch.created_by), ',') from public.channels ch where ch.workspace_id = w.id)
        || (select string_agg(concat_ws(' ', g.handle, g.display_name, g.audience, k.status, exists (select 1 from public.channel_members m where m.agent_id = g.id and m.channel_id = pg_temp.general(w.id))), ',')
              from public.agents g join public.connectors k on k.agent_id = g.id where g.workspace_id = w.id)
        || (select string_agg(concat_ws(' ', l.action, l.actor_user_id, l.target_type, l.target_id = w.id::text), ',' order by l.id) from public.audit_log l where l.workspace_id = w.id) as what
      from public.workspaces w where w.id in (own, two)) x));
  perform pg_temp.ok('... with #general, @echo and workspace.bootstrapped', pg_temp.general(two) is not null
    and exists (select 1 from public.agents where workspace_id = two and handle = 'echo')
    and (select count(*) = 1 from public.audit_log where workspace_id = two and action = 'workspace.bootstrapped' and actor_user_id = a));
  perform pg_temp.ok('the same request again: the same one', pg_temp.make(a, 'Tea house', req) = two and pg_temp.owns(a) = 2, pg_temp.owns(a)::text);
  update public.workspaces set name = 'Renamed' where id = two;
  perform pg_temp.ok('... as it is now', public.hub_create_workspace(a, 'Tea house', req)->'workspace'->>'name' = 'Renamed');
  perform pg_temp.ok('someone else''s request with that id is their own', pg_temp.make(b, 'Theirs', req) <> two and pg_temp.owns(b) = 1);
  perform pg_temp.ok('hub_own_workspace still gives the first', public.hub_own_workspace(a)->'workspace'->>'id' = own::text and public.hub_bootstrap(a)->'workspace'->>'id' = own::text);

  -- Names, as for a rename.
  foreach got in array array['', E' \u3000 ', repeat('x', 81)] loop
    perform pg_temp.ok(format('no name of %s letters', char_length(got)), pg_temp.outcome(format('select pg_temp.make(%L, %L)', a, got)) = '22023 a name takes 1 to 80 characters');
  end loop;
  perform pg_temp.ok('no name', pg_temp.outcome(format('select pg_temp.make(%L, null)', a)) like '22023 a name%');
  perform pg_temp.ok('80 letters', pg_temp.outcome(format('select pg_temp.make(%L, %L)', a, repeat('茶', 80))) = 'ok');
  perform pg_temp.ok('no request id', pg_temp.outcome(format('select pg_temp.make(%L, ''x'', null)', a)) like '22023 request_id%');
  perform pg_temp.ok('nobody', pg_temp.outcome('select pg_temp.make(null)') like '28000%');

  -- The limit, whichever way it is made.
  perform pg_temp.make(a), pg_temp.make(a);
  perform pg_temp.ok('up to five', pg_temp.owns(a) = 5, pg_temp.owns(a)::text);
  five := '54000 workspace_limit: at most 5 workspaces of your own';
  got := pg_temp.outcome(format('select pg_temp.make(%L)', a));
  perform pg_temp.ok('the sixth is refused', got = five and pg_temp.owns(a) = 5, got);
  got := pg_temp.page(page_a, format('insert into public.workspaces (name, owner_id) values (''x'', %L) returning id::text', a));
  perform pg_temp.ok('... on the page as well', got = five and pg_temp.owns(a) = 5, got);
  perform pg_temp.ok('... and the requests before it still have their answer', pg_temp.make(a, 'x', req) = two);
  got := pg_temp.page(page_b, format('insert into public.workspaces (name, owner_id) select ''x'', %L from generate_series(1, 5) returning id::text', b));
  perform pg_temp.ok('several in one statement count each other', got = five and pg_temp.owns(b) = 1, got);
  got := pg_temp.page(page_b, format('insert into public.workspaces (name, owner_id) values (''x'', %L) returning id::text', a));
  perform pg_temp.ok('nobody learns that someone else has five', got like '42501 new row violates row-level security%', got);
  insert into public.workspace_members (workspace_id, user_id, role) values (own, b, 'admin');
  perform pg_temp.make(b), pg_temp.make(b), pg_temp.make(b), pg_temp.make(b);
  perform pg_temp.ok('a workspace one was invited to does not count', pg_temp.owns(b) = 5, pg_temp.owns(b)::text);

  -- The number is a setting.
  update private.workspace_settings set max_owned = 6;
  perform pg_temp.ok('six, from the next one on', pg_temp.outcome(format('select pg_temp.make(%L)', a)) = 'ok' and pg_temp.outcome(format('select pg_temp.make(%L)', a)) like '54000 workspace_limit: at most 6 %');
  update private.workspace_settings set max_owned = 2;
  perform pg_temp.ok('two: who has six keeps them, and gets no more', pg_temp.owns(a) = 6 and pg_temp.outcome(format('select pg_temp.make(%L)', a)) like '54000 workspace_limit: at most 2 %'
    and public.hub_own_workspace(a)->'workspace'->>'id' = own::text and public.hub_bootstrap(a)->'workspace'->>'id' = own::text);
  r := pg_temp.mine(page_a);
  perform pg_temp.ok('... and the page is told both numbers', r->>'max_owned' = '2' and r->>'owned' = '6', r::text);
  perform pg_temp.ok('not nothing', pg_temp.outcome('update private.workspace_settings set max_owned = 0') like '23514%');
  update private.workspace_settings set max_owned = 5;

  -- The invite code.
  insert into private.invite_settings (required_from) values (now()) on conflict (only_row) do update set required_from = now();
  got := pg_temp.outcome(format('select pg_temp.make(%L)', c));
  perform pg_temp.ok('without an invite code there is none', got like '42501 invite_required%' and pg_temp.owns(c) = 0, got);
  insert into public.workspace_members (workspace_id, user_id, role) values (own, c, 'admin');
  got := pg_temp.outcome(format('select pg_temp.make(%L)', c));
  perform pg_temp.ok('... nor for who only joined someone else''s', got like '42501 invite_required%' and pg_temp.owns(c) = 0, got);
  got := pg_temp.page(pg_temp.token(c), format('insert into public.workspaces (name, owner_id) values (''x'', %L) returning id::text', c));
  perform pg_temp.ok('... nor on the page', got like '42501 invite_required%' and pg_temp.owns(c) = 0, got);
  update private.invite_settings set required_from = null;

  -- An account that is being deleted.
  perform pg_temp.make(d);
  insert into private.account_deletions (user_id) values (d);
  perform pg_temp.ok('nor for an account that is being deleted', pg_temp.outcome(format('select pg_temp.make(%L)', d)) like '42501 account_deleting%' and pg_temp.owns(d) = 1);
end;
$test$;

-- 3. Which ones, and what is new in them -----------------------------------------------------------
do $test$
declare
  o uuid := pg_temp.person('o');  -- owns it
  m uuid := pg_temp.person('m');  -- a member, in #general only
  ad uuid := pg_temp.person('ad'); -- an admin, in no channel
  x uuid := pg_temp.person('x');  -- an outsider with a workspace of their own
  po jsonb := pg_temp.token(o); pm jsonb := pg_temp.token(m); pad jsonb := pg_temp.token(ad); px jsonb := pg_temp.token(x);
  client uuid := gen_random_uuid(); helper jsonb; got text; r jsonb;
  mine uuid; ws uuid; second uuid; gen uuid; secret uuid; bot uuid; f record;
begin
  mine := (public.hub_own_workspace(m)->'workspace'->>'id')::uuid;
  perform public.hub_own_workspace(x);
  ws := (public.hub_own_workspace(o)->'workspace'->>'id')::uuid;
  second := pg_temp.make(o, 'Second');
  update public.workspaces set created_at = now() - interval '3 days' where id = ws;
  update public.workspaces set created_at = now() - interval '2 days' where id = second;
  gen := pg_temp.general(ws);
  insert into public.workspace_members (workspace_id, user_id, role, created_at) values (ws, m, 'member', now() - interval '1 hour'), (ws, ad, 'admin', now() - interval '1 hour');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, gen, 'human', m);
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws, 'secret', 'private', o) returning id into secret;
  insert into public.agents (workspace_id, handle, display_name, created_by) values (ws, 'news-bot', 'News bot', o) returning id into bot;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (ws, gen, 'agent', bot), (ws, secret, 'agent', bot);

  r := pg_temp.mine(pm);
  perform pg_temp.ok('one''s own first, then the others, with one''s role', (select string_agg(concat_ws(' ', w->>'id', w->>'mine', w->>'role', w->>'owner_id'), ',' order by n) from jsonb_array_elements(r->'workspaces') with ordinality t (w, n))
    = format('%s true owner %s,%s false member %s', mine, m, ws, o) and r->>'owned' = '1' and r->>'max_owned' = '5', r::text);
  r := pg_temp.mine(po);
  perform pg_temp.ok('of one''s own the oldest first', r->'workspaces'->0->>'id' = ws::text and r->'workspaces'->1->>'id' = second::text and r->'workspaces'->1->>'name' = 'Second' and jsonb_array_length(r->'workspaces') = 2, r::text);
  perform pg_temp.ok('nothing more about a workspace', (select array_agg(k order by k) from jsonb_object_keys(r->'workspaces'->0) k) = '{created_at,id,mine,name,news,owner_id,role}');
  perform pg_temp.ok('an outsider sees only their own', jsonb_array_length(pg_temp.mine(px)->'workspaces') = 1 and pg_temp.news(px, ws) is null);

  -- Since they joined, while they never had it open.
  perform pg_temp.say(gen, 'human', o, '-2 hours');
  perform pg_temp.ok('from before one joined is not new', pg_temp.news(pm, ws) = 'false', pg_temp.news(pm, ws));
  perform pg_temp.say(gen, 'human', o, '-30 minutes');
  perform pg_temp.ok('from after it is', pg_temp.news(pm, ws) = 'true', pg_temp.news(pm, ws));
  perform pg_temp.ok('in that workspace only', pg_temp.news(pm, mine) = 'false', pg_temp.news(pm, mine));
  perform pg_temp.ok('seen', pg_temp.seen(pm, ws) = 'ok' and pg_temp.news(pm, ws) = 'false', pg_temp.news(pm, ws));
  perform pg_temp.ok('... by that person only', pg_temp.news(pad, ws) = 'true', pg_temp.news(pad, ws));
  perform pg_temp.seen(pad, ws); perform pg_temp.seen(po, ws);

  -- What counts.
  perform pg_temp.say(gen, 'human', m, '1 second'); perform pg_temp.say(gen, 'system', null, '1 second');
  perform pg_temp.ok('one''s own and the system''s are not new', pg_temp.news(pm, ws) = 'false', pg_temp.news(pm, ws));
  perform pg_temp.ok('to others one''s own is', pg_temp.news(po, ws) = 'true', pg_temp.news(po, ws));
  perform pg_temp.say(gen, 'agent', bot, '1 second');
  perform pg_temp.ok('a bot''s is', pg_temp.news(pm, ws) = 'true', pg_temp.news(pm, ws));
  delete from public.messages where workspace_id = ws and created_at > now();

  -- A channel one is not in, and one that is archived.
  perform pg_temp.say(secret, 'agent', bot, '1 second');
  perform pg_temp.ok('nothing of a channel one can''t read', pg_temp.news(pm, ws) = 'false', pg_temp.news(pm, ws));
  perform pg_temp.ok('its owner and an admin read it', pg_temp.news(po, ws) = 'true' and pg_temp.news(pad, ws) = 'true');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (ws, secret, 'human', m);
  perform pg_temp.ok('put in it, one is told', pg_temp.news(pm, ws) = 'true', pg_temp.news(pm, ws));
  perform public.hub_archive_channel(o, secret, true);
  delete from public.messages where workspace_id = ws and sender_kind <> 'agent' and created_at >= now();
  perform pg_temp.ok('an archived channel has no news', pg_temp.news(pm, ws) = 'false' and pg_temp.news(po, ws) = 'false', pg_temp.news(po, ws));
  perform public.hub_archive_channel(o, secret, false);
  perform pg_temp.ok('... until it is back', pg_temp.news(po, ws) = 'true', pg_temp.news(po, ws));

  -- Removed, and back.
  perform public.hub_remove_member(o, ws, m);
  perform pg_temp.ok('someone removed sees nothing of it', pg_temp.news(pm, ws) is null and jsonb_array_length(pg_temp.mine(pm)->'workspaces') = 1);
  perform pg_temp.ok('... and can''t say they have', pg_temp.seen(pm, ws) = '42501 no such workspace', pg_temp.seen(pm, ws));
  perform pg_temp.ok('... and when they had goes with them', not exists (select 1 from private.workspace_visits where workspace_id = ws and user_id = m));
  perform pg_temp.ok('nor can an outsider', pg_temp.seen(px, ws) = '42501 no such workspace', pg_temp.seen(px, ws));
  perform pg_temp.ok('nor of one that isn''t there', pg_temp.seen(po, gen_random_uuid()) = '42501 no such workspace' and pg_temp.seen(po, null) = '42501 no such workspace');
  update private.workspace_visits set seen_at = now() + interval '1 minute' where workspace_id = ws and user_id = o;
  perform pg_temp.seen(po, ws);
  perform pg_temp.ok('seen never goes back', (select seen_at > now() from private.workspace_visits where workspace_id = ws and user_id = o));

  -- Who may ask.
  insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (client, 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none');
  helper := pg_temp.token(o, client);
  for f in select * from (values ('my_workspaces', 'select public.my_workspaces()'), ('workspace_seen', format('select public.workspace_seen(%L)', ws))) t (name, sql) loop
    got := pg_temp.page(helper, f.sql);
    perform pg_temp.ok(f.name || ': not an OAuth client', got = '42501 sign in on the web page', got);
    got := pg_temp.page(po || jsonb_build_object('session_id', gen_random_uuid()), f.sql);
    perform pg_temp.ok(f.name || ': not a device that is signed out', got like '28000 signed_out%', got);
    got := pg_temp.page(jsonb_build_object('role', 'authenticated'), f.sql);
    perform pg_temp.ok(f.name || ': not nobody', got like '42501%', got);
    got := pg_temp.page(null, f.sql, 'anon');
    perform pg_temp.ok(f.name || ': not without signing in', got like '42501 permission denied%', got);
  end loop;
  perform pg_temp.ok('only the api function makes one for a person', not exists (
    select 1 from unnest(array['public.hub_create_workspace(uuid, text, uuid)', 'private.workspace_make(uuid, text)', 'private.workspaces_max_owned()']) p (fn), unnest(array['anon', 'authenticated']) role
     where has_function_privilege(role, fn, 'execute')) and has_function_privilege('service_role', 'public.hub_create_workspace(uuid, text, uuid)', 'execute'));
  perform pg_temp.ok('and nobody reads or writes the tables', not exists (
    select 1 from unnest(array['workspace_settings', 'workspace_requests', 'workspace_visits']) t, unnest(array['anon', 'authenticated']) role
     where has_table_privilege(role, 'private.' || t, 'select, insert, update, delete'))
     and (select bool_and(relrowsecurity) and count(*) = 3 from pg_class where relnamespace = 'private'::regnamespace and relname in ('workspace_settings', 'workspace_requests', 'workspace_visits')));
end;
$test$;

-- 4. How many, by plan -----------------------------------------------------------------------------
do $test$
declare
  u uuid := pg_temp.person('u'); v uuid := pg_temp.person('v'); w uuid := pg_temp.person('w'); off_ uuid := pg_temp.person('off');
  page_u jsonb := pg_temp.token(u); page_v jsonb := pg_temp.token(v);
  first_ uuid; last_ uuid; req uuid := gen_random_uuid(); got text; r jsonb;
  one text := '54000 workspace_limit: at most 1 workspaces of your own'; five text := '54000 workspace_limit: at most 5 workspaces of your own';
  straight text := 'insert into public.workspaces (name, owner_id) select ''x'', %L from generate_series(1, %s) returning id::text';
begin
  perform pg_temp.ok('Free has one, Pro five', (select string_agg(id || ' ' || workspaces_owned, ', ' order by id) = 'free 1, pro 5' from private.plans));

  -- Off, as from the start.
  perform pg_temp.make(off_), pg_temp.make(off_), pg_temp.make(off_), pg_temp.make(off_), pg_temp.make(off_);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', off_));
  r := pg_temp.mine(pg_temp.token(off_));
  perform pg_temp.ok('limits off: five on Free', pg_temp.owns(off_) = 5 and got = five and r->>'max_owned' = '5', concat_ws(' ', got, r->>'max_owned'));

  update private.plan_settings set enforce = true;
  r := pg_temp.mine(pg_temp.token(off_));
  perform pg_temp.ok('limits on: who has five keeps them and gets no more', pg_temp.owns(off_) = 5 and jsonb_array_length(r->'workspaces') = 5 and r->>'max_owned' = '1'
    and pg_temp.outcome(format('select pg_temp.make(%L)', off_)) = one, r::text);

  -- Free.
  insert into public.workspace_members (workspace_id, user_id, role) select id, x.who, 'admin' from public.workspaces, unnest(array[u, v]) x (who) where owner_id = off_;
  r := pg_temp.mine(page_u);
  perform pg_temp.ok('in five of someone else: none of one''s own yet', (r->>'max_owned', r->>'owned', jsonb_array_length(r->'workspaces')) = ('1', '0', 5), r::text);
  first_ := pg_temp.make(u, 'x', req);
  perform pg_temp.ok('... and the first is made', pg_temp.owns(u) = 1);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', u));
  perform pg_temp.ok('Free: the second is refused', got = one and pg_temp.owns(u) = 1, got);
  perform pg_temp.ok('... the same request again gives the first', pg_temp.make(u, 'x', req) = first_ and pg_temp.owns(u) = 1);
  got := pg_temp.page(page_u, format(straight, u, 1));
  perform pg_temp.ok('... a row of one''s own as well', got = one and pg_temp.owns(u) = 1, got);
  got := pg_temp.page(page_v, format(straight, v, 2));
  perform pg_temp.ok('... and two in one statement', got = one and pg_temp.owns(v) = 0, got);
  got := pg_temp.page(page_v, format(straight, v, 1));
  perform pg_temp.ok('a new account''s first, as a row', length(got) = 36 and pg_temp.owns(v) = 1, got);
  perform pg_temp.ok('a new account''s first, when it signs in', public.hub_own_workspace(w)->'workspace'->>'owner_id' = w::text and pg_temp.owns(w) = 1);

  -- Pro.
  insert into private.account_plans (user_id, plan_id) values (u, 'pro');
  perform pg_temp.make(u), pg_temp.make(u), pg_temp.make(u);
  last_ := pg_temp.make(u);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', u));
  perform pg_temp.ok('Pro: five, and the sixth is refused', pg_temp.owns(u) = 5 and got = five and pg_temp.mine(page_u)->>'max_owned' = '5', got);

  -- It ends.
  update private.account_plans set expires_at = now() where user_id = u;
  r := pg_temp.mine(page_u);
  perform pg_temp.ok('Pro ended: all five are there', (r->>'max_owned', r->>'owned') = ('1', '5')
    and (select count(*) = 5 from jsonb_array_elements(r->'workspaces') x where (x->>'mine')::boolean), r::text);
  got := pg_temp.page(page_u, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (%L, %L, ''human'', %L, ''still here'') returning body',
    last_, pg_temp.general(last_), u));
  perform pg_temp.ok('... and go on', got = 'still here' and public.hub_own_workspace(u)->'workspace'->>'owner_id' = u::text, got);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', u));
  perform pg_temp.ok('... but there is no sixth', got = one and pg_temp.page(page_u, format(straight, u, 1)) = one and pg_temp.owns(u) = 5, got);
  delete from public.workspaces where id = last_;
  got := pg_temp.outcome(format('select pg_temp.make(%L)', u));
  perform pg_temp.ok('... nor a new fifth for one that is deleted', got = one and pg_temp.owns(u) = 4, got);
  update private.account_plans set expires_at = null where user_id = u;
  perform pg_temp.ok('Pro again: one more', pg_temp.outcome(format('select pg_temp.make(%L)', u)) = 'ok' and pg_temp.owns(u) = 5);

  -- The only one is deleted.
  delete from public.workspaces where owner_id = v;
  got := pg_temp.outcome(format('select pg_temp.make(%L)', v));
  perform pg_temp.ok('Free: another one for the only one, deleted', got = 'ok' and pg_temp.owns(v) = 1 and pg_temp.outcome(format('select pg_temp.make(%L)', v)) = one, got);

  -- The gift: Pro for who was there before charging began, until gift_days are over.
  update auth.users set created_at = now() - interval '1 year' where id = w;
  update private.plan_settings set charging_from = now() - interval '1 day';
  perform pg_temp.make(w), pg_temp.make(w), pg_temp.make(w), pg_temp.make(w);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', w));
  perform pg_temp.ok('on the gift: five, and the sixth is refused', (select source = 'gift' from private.account_term(w)) and pg_temp.owns(w) = 5 and got = five, got);
  update private.plan_settings set charging_from = now() - make_interval(days => gift_days);
  delete from public.workspaces where id = (select id from public.workspaces where owner_id = w limit 1);
  got := pg_temp.outcome(format('select pg_temp.make(%L)', w));
  perform pg_temp.ok('the gift is over: what is there stays, and there is no new one', (select source = 'default' from private.account_term(w)) and pg_temp.owns(w) = 4 and got = one, got);
  update private.plan_settings set charging_from = null;

  -- Never more than max_owned, and what the page is told is what counts.
  r := pg_temp.page(null, format('select public.hub_plan_status(%L)', u), 'service_role')::jsonb;
  perform pg_temp.ok('the plans say how many', (select string_agg(concat_ws(' ', p->>'id', p->>'workspaces'), ', ' order by p->>'id') = 'free 1, pro 5' from jsonb_array_elements(r->'plans') p), r->>'plans');
  update private.workspace_settings set max_owned = 3;
  r := pg_temp.page(null, format('select public.hub_plan_status(%L)', u), 'service_role')::jsonb;
  got := pg_temp.outcome(format('select pg_temp.make(%L)', u));
  perform pg_temp.ok('a plan gives no more than max_owned', got like '54000 workspace_limit: at most 3 %' and pg_temp.mine(page_u)->>'max_owned' = '3'
    and (select string_agg(concat_ws(' ', p->>'id', p->>'workspaces'), ', ' order by p->>'id') = 'free 1, pro 3' from jsonb_array_elements(r->'plans') p), got);
  update private.workspace_settings set max_owned = 5;
  update private.plans set workspaces_owned = null where id = 'free';
  perform pg_temp.ok('a plan without a number: max_owned', pg_temp.mine(page_v)->>'max_owned' = '5' and pg_temp.outcome(format('select pg_temp.make(%L)', v)) = 'ok');
  perform pg_temp.ok('no plan without a first one', pg_temp.outcome('update private.plans set workspaces_owned = 0') like '23514%');
  update private.plans set workspaces_owned = 1 where id = 'free';
  update private.plan_settings set enforce = false;
end;
$test$;

-- 5. More workspaces, the same plan -----------------------------------------------------------------
-- The same bots and messages, once all in one workspace and once each in a workspace of its own:
-- where it stops has to be the same.
create function pg_temp.bot(p_user uuid, p_ws uuid, p_h text) returns jsonb language sql as $$
  select public.hub_pair_token(public.hub_connect_create(p_user, p_ws, p_h, null, array[pg_temp.general(p_ws)], '[]')->>'connect_code');
$$;
-- "2 of 4 online, 3 of 4 posts, 2 of 4 summaries", and what is left of the rest.
create function pg_temp.gets(p_workspaces integer) returns text language plpgsql as $$
declare
  u uuid := pg_temp.person('plan'); ws uuid[]; bots jsonb[] := '{}'; tok text; got text; msg uuid;
  online integer := 0; posts integer := 0; mains integer := 0; codes integer := 0; trials integer := 0; code_ uuid;
begin
  ws := array[(public.hub_own_workspace(u)->'workspace'->>'id')::uuid];
  for i in 2..p_workspaces loop ws := ws || pg_temp.make(u, 'W' || i); end loop;
  for i in 1..4 loop bots := bots || pg_temp.bot(u, ws[1 + (i - 1) % p_workspaces], 'b' || i); end loop;
  -- Two polls close together: always connected, one unit.
  for i in 1..4 loop
    tok := bots[i]->>'token';
    got := pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', tok));
    if got = 'ok' then
      set local session_replication_role = replica;
      update public.connectors set last_poll_at = last_poll_at - interval '5 seconds' where id = (bots[i]->>'connector_id')::uuid;
      set local session_replication_role = origin;
      got := pg_temp.outcome(format('select public.hub_poll(%L, 0, 20, true)', tok));
    end if;
    if got = 'ok' then online := online + 1; elsif got not like '55000 plan_limit%' then return got; end if;
  end loop;
  for i in 1..4 loop
    got := pg_temp.outcome(format('select public.hub_send_message(%L, %L, ''x'', null, null, ''text'')', bots[i]->>'token', pg_temp.general(ws[1 + (i - 1) % p_workspaces])));
    if got = 'ok' then posts := posts + 1; elsif got not like '54000 plan_limit%' then return got; end if;
  end loop;
  for i in 1..4 loop
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
    select c.workspace_id, c.id, 'human', u, repeat('long ', 400) || i from public.channels c where c.id = pg_temp.general(ws[1 + (i - 1) % p_workspaces]) returning id into msg;
    got := pg_temp.outcome(format('select public.hub_summary_open(%L, %L, ''en'', 2, 100)', u, msg));
    if got = 'ok' then mains := mains + 1; elsif got not like '54000 summary_person_limit%' then return got; end if;
  end loop;
  -- Their own bot answered someone: only then a person has codes. Past the limits that this counts.
  set local session_replication_role = replica;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, reply_to_id, body)
  select m.workspace_id, m.channel_id, 'agent', c.agent_id, c.id, m.id, 'hello' from public.messages m, public.connectors c
  where m.id = msg and c.id = (bots[p_workspaces]->>'connector_id')::uuid;
  update public.messages m set workspace_id = c.workspace_id from public.connectors c where c.id = m.sender_connector_id and m.reply_to_id = msg;
  set local session_replication_role = origin;
  for i in 1..4 loop
    got := pg_temp.outcome(format('select public.hub_invite_mine(%L, true)', u));
    if got = 'ok' then codes := codes + 1; elsif got not like '54000 invite_none_left%' then return got; end if;
  end loop;
  for i in 1..2 loop
    insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at)
      values (private.hub_sha256(private.hub_norm_code('many-' || u || i)), 'MANY', 'trial', 9, now() + interval '1 day') returning id into code_;
    if public.hub_invite_redeem(u, 'many-' || u || i)->>'status' = 'ok' then trials := trials + 1; end if;
  end loop;
  return format('%s online, %s posts, %s summaries, %s codes, %s trials; %s units, %s messages a month, gift until %s', online, posts, mains, codes, trials,
    private.unit_limit(u), (private.account_plan(u)).bot_messages_per_month, (select t.expires_at from private.account_term(u) t));
end;
$$;
do $test$
declare one text; four text;
begin
  update private.plans set connection_units = 2, bot_messages_per_month = 3, workspaces_owned = 5 where id = 'free';
  update private.plan_settings set enforce = true, bot_messages_per_hour = 1000, human_messages_per_minute = 1000;
  update private.invite_settings set member_codes_enabled = true, member_codes = 2;
  one := pg_temp.gets(1);
  four := pg_temp.gets(4);
  perform pg_temp.ok('the limits are reached with one workspace', one like '2 online, 3 posts, 2 summaries, 2 codes, 1 trials; %', one);
  perform pg_temp.ok('with four there is nothing more', four = one, four || ' instead of ' || one);
  -- Charging began: who signed up before it has the gift, once.
  update private.plan_settings set charging_from = now() - interval '1 day';
  update auth.users set created_at = now() - interval '2 days' where email like 'plan-%@many.example.test';
  perform pg_temp.ok('the gift ends on the same day', (select count(distinct (t.plan_id, t.expires_at)) = 1 and count(*) = 2 and bool_and(t.expires_at is not null)
    from auth.users u, private.account_term(u.id) t where u.email like 'plan-%@many.example.test'));
end;
$test$;

do $$
declare failed text := (select string_agg(what, '; ' order by n) from pg_temp.fails); n bigint := (select count(*) from pg_temp.ran);
begin
  if failed is not null then
    raise exception 'many_workspaces: % of % failed: %', (select count(*) from pg_temp.fails), n, failed;
  end if;
  raise notice 'many_workspaces: % checks passed', n;
end;
$$;
rollback;
