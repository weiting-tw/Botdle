-- Checks for the mcp_newer_sign_in migration: once an AI assistant has signed in again after its
-- connection was ended, only the sign-ins from after that count, however the connection ended and
-- wherever the assistant goes. One that nothing happened to goes on. Run as the database owner on
-- a scratch database that has every migration applied (e.g. `supabase start`); everything is
-- rolled back. Runs every check, then raises if any failed.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create function pg_temp.choose(p_user uuid, p_client uuid, p_ws uuid) returns void language sql as $$
  select public.hub_mcp_choose_workspace(p_user, p_client, p_ws);
$$;
create function pg_temp.sign_in(p_user uuid, p_client uuid) returns uuid language sql as $$
  insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id)
  values (gen_random_uuid(), p_user, clock_timestamp(), clock_timestamp(), p_client) returning id;
$$;
-- A call with a sign-in: the handle of the bot that answers and its workspace, or the refusal.
create function pg_temp.call(p_user uuid, p_client uuid, p_session uuid) returns text language plpgsql as $$
declare r jsonb;
begin
  r := public.hub_bot_channels(public.hub_mcp_token_for(p_user, p_client, p_session)->>'token');
  return format('@%s in %s', r->'you'->>'handle', r->'workspace'->>'name');
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- Refused because the connection was ended, and told what to do. Not that it moved: it didn't.
create function pg_temp.ended(p_got text) returns boolean language sql as $$
  select p_got like '28000 this bot was revoked%sign in again%';
$$;
create function pg_temp.bot(p_user uuid, p_client uuid, p_ws uuid) returns public.connectors language sql as $$
  select c from private.mcp_connectors m join public.connectors c on c.id = m.connector_id
   where m.user_id = p_user and m.client_id = p_client and c.workspace_id = p_ws;
$$;
-- In this one transaction now() stands still: what was ended just now gets the time it is.
create function pg_temp.just_now(p_connector uuid) returns void language sql as $$
  update public.connectors set revoked_at = clock_timestamp() where id = p_connector and revoked_at is not null;
$$;
create function pg_temp.revoke(p_by uuid, p_connector uuid) returns void language plpgsql as $$
begin
  perform public.hub_revoke_connector(p_by, p_connector, 'test');
  perform pg_temp.just_now(p_connector);
end;
$$;
create function pg_temp.workspace(p_owner uuid, p_name text, p_age interval) returns uuid language sql as $$
  with w as (insert into public.workspaces (name, owner_id, created_at) values (p_name, p_owner, now() - p_age) returning id),
       c as (insert into public.channels (workspace_id, name, created_by) select id, 'general', p_owner from w)
  select id from w;
$$;
create function pg_temp.client(p_name text) returns uuid language plpgsql as $$
declare c uuid := gen_random_uuid();
begin
  execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
    values (%L, %L, ''http://localhost/cb'', ''authorization_code'', %L, ''none'')', c,
    (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
      where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1), p_name);
  return c;
end;
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owns `home` and `work`, admin of `club`
  o uuid := gen_random_uuid();   -- owns `club`
  k uuid; home uuid; work uuid; club uuid; gone uuid; v uuid;
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid;
  got text; r text; c public.connectors; b public.connectors;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'newer-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, o]) i;
  home := pg_temp.workspace(u, 'Home', '9 days'); work := pg_temp.workspace(u, 'Work', '8 days'); club := pg_temp.workspace(o, 'Club', '7 days');
  insert into public.workspace_members (workspace_id, user_id, role) values (club, u, 'admin');

  -- 1. Ended, and signed in again, with a choice of workspace and without (an assistant from before there was one) --
  foreach r in array array['chosen', 'no choice'] loop
    k := pg_temp.client('Helper ' || r);
    if r = 'chosen' then perform pg_temp.choose(u, k, home); end if;
    s1 := pg_temp.sign_in(u, k); s2 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s1) || pg_temp.call(u, k, s2) || pg_temp.call(u, k, s1);
    perform pg_temp.ok(r || ': two sign-ins, nothing happened: both go on', got ~ '^(@helper-\S+ in Home){3}$', got);
    s3 := pg_temp.sign_in(u, k); -- not used yet
    c := pg_temp.bot(u, k, home);
    perform pg_temp.revoke(u, c.id);
    perform pg_temp.ok(r || ': ended: none works', pg_temp.ended(pg_temp.call(u, k, s1)) and pg_temp.ended(pg_temp.call(u, k, s2)) and pg_temp.ended(pg_temp.call(u, k, s3)));
    s4 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s4);
    b := pg_temp.bot(u, k, home);
    perform pg_temp.ok(r || ': the new one connects the same bot', got ~ '^@helper-\S+ in Home$' and b.id <> c.id and b.agent_id = c.agent_id, got);
    update auth.sessions set refreshed_at = clock_timestamp() at time zone 'utc', updated_at = clock_timestamp() where id = s1; -- with a renewed token
    foreach s5 in array array[s1, s2, s3, null] loop
      got := pg_temp.call(u, k, s5);
      perform pg_temp.ok(r || ': the ones from before still don''t', pg_temp.ended(got), got);
    end loop;
    s5 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s5) || pg_temp.call(u, k, s4);
    perform pg_temp.ok(r || ': the new one goes on, and one more beside it', got ~ '^(@helper-\S+ in Home){2}$' and (pg_temp.bot(u, k, home)).id = b.id, got);
    perform pg_temp.ok(r || ': the page lists the same ones as good', (select array_agg(i.session_id order by i.signed_in_at) from private.assistant_sign_ins(u) i where i.client_id = k and i.use) = array[s4, s5]);

    -- Once more.
    perform pg_temp.revoke(u, b.id);
    s3 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s3);
    perform pg_temp.ok(r || ': ended again and signed in again', got ~ '^@helper-\S+ in Home$', got);
    foreach s2 in array array[s1, s4, s5] loop
      got := pg_temp.call(u, k, s2);
      perform pg_temp.ok(r || ': none from before the second time either', pg_temp.ended(got), got);
    end loop;

    -- The bot is deleted, not only its connection.
    c := pg_temp.bot(u, k, home);
    perform pg_temp.revoke(u, c.id);
    perform public.hub_delete_agent(u, c.agent_id);
    s4 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s4);
    perform pg_temp.ok(r || ': deleted, and signed in again: a new bot', got ~ '^@helper-\S+ in Home$' and (pg_temp.bot(u, k, home)).agent_id <> c.agent_id, got);
    got := pg_temp.call(u, k, s3);
    perform pg_temp.ok(r || ': not for one from before that', pg_temp.ended(got), got);
  end loop;

  -- 2. Out of the workspace, and back in -------------------------------------------------------------------------------
  foreach r in array array['removed', 'left', 'made a member, then ended'] loop
    k := pg_temp.client('Club ' || left(md5(r), 6));
    perform pg_temp.choose(u, k, club); s1 := pg_temp.sign_in(u, k); s2 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s1);
    perform pg_temp.ok(r || ': it was there', got like '@club-% in Club', got);
    c := pg_temp.bot(u, k, club);
    if r like 'made%' then
      update public.workspace_members set role = 'member' where workspace_id = club and user_id = u;
      perform pg_temp.revoke(o, c.id);
      update public.workspace_members set role = 'admin' where workspace_id = club and user_id = u;
    else
      perform public.hub_remove_member(case r when 'left' then u else o end, club, u);
      perform pg_temp.just_now(c.id);
      perform pg_temp.ok(r || ': out: neither works', pg_temp.ended(pg_temp.call(u, k, s1)) and pg_temp.ended(pg_temp.call(u, k, s2)), pg_temp.call(u, k, s1));
      insert into public.workspace_members (workspace_id, user_id, role) values (club, u, 'admin');
    end if;
    got := pg_temp.call(u, k, s1);
    perform pg_temp.ok(r || ': in again: that alone brings no sign-in back', pg_temp.ended(got), got);
    s3 := pg_temp.sign_in(u, k);
    got := pg_temp.call(u, k, s3);
    perform pg_temp.ok(r || ': signed in again: it is there', got like '@club-% in Club', got);
    foreach s4 in array array[s1, s2] loop
      got := pg_temp.call(u, k, s4);
      perform pg_temp.ok(r || ': the ones from before are not', pg_temp.ended(got), got);
    end loop;
  end loop;

  -- 3. Together with a change of workspace --------------------------------------------------------------------------------
  k := pg_temp.client('Mover');
  perform pg_temp.choose(u, k, home); s1 := pg_temp.sign_in(u, k); got := pg_temp.call(u, k, s1);
  perform pg_temp.choose(u, k, work); s2 := pg_temp.sign_in(u, k); got := got || ', ' || pg_temp.call(u, k, s2);
  perform pg_temp.ok('it changes', got = '@mover in Home, @mover in Work', got);
  -- The one it left is ended, between two sign-ins that both chose it.
  perform pg_temp.choose(u, k, home); s3 := pg_temp.sign_in(u, k);
  perform pg_temp.revoke(u, (pg_temp.bot(u, k, home)).id);
  s4 := pg_temp.sign_in(u, k);
  got := pg_temp.call(u, k, s4);
  perform pg_temp.ok('back to one that was ended meanwhile, by a sign-in from after that', got = '@mover in Home', got);
  got := pg_temp.call(u, k, s3);
  perform pg_temp.ok('the one from before that chose the same is refused', pg_temp.ended(got), got);
  got := pg_temp.call(u, k, s1) || pg_temp.call(u, k, s2);
  perform pg_temp.ok('and so are the oldest', got like '28000 %28000 %', got);
  -- Ended where it is, and another workspace is chosen, before and after that.
  perform pg_temp.choose(u, k, work); s3 := pg_temp.sign_in(u, k);
  perform pg_temp.revoke(u, (pg_temp.bot(u, k, home)).id);
  s5 := pg_temp.sign_in(u, k);
  got := pg_temp.call(u, k, s5);
  perform pg_temp.ok('ended, and signed in again for the other workspace', got = '@mover in Work', got);
  got := pg_temp.call(u, k, s3) || pg_temp.call(u, k, s4);
  perform pg_temp.ok('none from before that comes along', got like '28000 %28000 %', got);
  got := pg_temp.call(u, k, s5);
  perform pg_temp.ok('the new one goes on', got = '@mover in Work', got);

  -- 4. The token of the bot is lost, and it gets a new connection although nothing was ended -------------------------------
  k := pg_temp.client('Loser');
  perform pg_temp.choose(u, k, home); s1 := pg_temp.sign_in(u, k); got := pg_temp.call(u, k, s1);
  perform pg_temp.revoke(u, (pg_temp.bot(u, k, home)).id);
  s2 := pg_temp.sign_in(u, k); got := got || ', ' || pg_temp.call(u, k, s2);
  c := pg_temp.bot(u, k, home);
  delete from vault.secrets where id = (select m.secret_id from private.mcp_connectors m where m.connector_id = c.id);
  got := got || ', ' || pg_temp.call(u, k, s2);
  perform pg_temp.ok('the sign-in goes on with a new connection', got = '@loser in Home, @loser in Home, @loser in Home' and (pg_temp.bot(u, k, home)).id <> c.id, got);
  got := pg_temp.call(u, k, s1);
  perform pg_temp.ok('which doesn''t forget what was ended before', pg_temp.ended(got), got);

  -- 5. The workspace goes, with the connection and what was kept there: with a choice of workspace and without ------------
  foreach r in array array['chosen', 'chosen, signed in again', 'no choice', 'no choice, signed in again'] loop
    insert into auth.users (id, email, aud, role) values (gen_random_uuid(), 'newer-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id into v;
    gone := pg_temp.workspace(o, 'Gone', '6 days');
    insert into public.workspace_members (workspace_id, user_id, role) values (gone, v, 'admin');
    k := pg_temp.client('Helper');
    if r like 'chosen%' then perform pg_temp.choose(v, k, gone); end if;
    s1 := pg_temp.sign_in(v, k); got := pg_temp.call(v, k, s1);
    perform pg_temp.revoke(o, (pg_temp.bot(v, k, gone)).id);
    s2 := pg_temp.sign_in(v, k); s3 := pg_temp.sign_in(v, null); -- s3: their browser
    if r like '%again' then got := got || pg_temp.call(v, k, s2); end if;
    delete from public.workspaces where id = gone;
    perform pg_temp.ok(r || ': it was there', got ~ '^(@helper in Gone)+$', got);
    got := pg_temp.call(v, k, s1) || pg_temp.call(v, k, s1);
    perform pg_temp.ok(r || ': the one from before works nowhere', got like '28000 %28000 %' and not exists (select 1 from public.agents where created_by = v), got);
    got := pg_temp.call(v, k, s2);
    perform pg_temp.ok(r || ': the new one does', got like '@helper in %', got);
    perform pg_temp.ok(r || ': their browser is still signed in', exists (select 1 from auth.sessions where id = s3));
  end loop;
  perform pg_temp.ok('nobody else can call what does that', (select not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('service_role', f, 'execute') from to_regprocedure('private.mcp_ended_sign_ins()') f));

  -- 6. One assistant has nothing to do with another --------------------------------------------------------------------------
  k := pg_temp.client('Other');
  perform pg_temp.choose(u, k, home); s1 := pg_temp.sign_in(u, k); got := pg_temp.call(u, k, s1);
  perform pg_temp.revoke(u, (pg_temp.bot(u, (select id from auth.oauth_clients where client_name = 'Mover'), work)).id);
  got := got || ', ' || pg_temp.call(u, k, s1);
  perform pg_temp.ok('what ends one leaves the others as they are', got = '@other in Home, @other in Home', got);

  if exists (select 1 from pg_temp.fails) then
    raise exception 'mcp_newer_sign_in: % of % FAILED: %', (select count(*) from pg_temp.fails), (select count(*) from pg_temp.ran),
      (select string_agg(what, ' | ' order by fails.n) from pg_temp.fails);
  end if;
  raise notice 'mcp_newer_sign_in: all % checks passed', (select count(*) from pg_temp.ran);
end $test$;
rollback;
