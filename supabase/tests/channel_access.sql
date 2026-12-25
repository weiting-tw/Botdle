-- Checks for the channel_access migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;
create temp table results (n serial, name text, ok boolean, detail text);

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL')));
$$;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- What a signed-in person (with p_client: an OAuth client) gets from one query,
-- through grants and RLS: its value, or the SQLSTATE.
create function pg_temp.q(p_user uuid, p_sql text, p_client text default null) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', p_user, 'role', 'authenticated')
    || case when p_client is null then '{}' else jsonb_build_object('client_id', p_client) end)::text, true);
  set local role authenticated;
  begin
    execute p_sql into r;
  exception when others then
    r := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.person(p_tag text) returns uuid language sql as $$
  insert into auth.users (id, email, aud, role)
  values (gen_random_uuid(), 'acc-' || p_tag || '-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id;
$$;

create temp table actors (k text primary key, id uuid, client text);
create temp table bots (k text primary key, id uuid, tok text);
create function pg_temp.bot(p_user uuid, p_ws uuid, p_chs uuid[], p_k text) returns uuid language plpgsql as $$
declare tok text; id_ uuid;
begin
  tok := public.hub_pair_token(public.hub_connect_create(p_user, p_ws, p_k, p_k, p_chs, '[]')->>'connect_code')->>'token';
  select a.id into id_ from public.agents a where a.workspace_id = p_ws and a.handle = p_k;
  insert into bots values (p_k, id_, tok);
  return id_;
end;
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_type public.message_type default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type)
  values (p_ws, p_ch, 'human', p_user, p_body, p_type) returning id;
$$;

do $test$
declare
  o uuid := pg_temp.person('owner'); ad uuid := pg_temp.person('admin'); mc uuid := pg_temp.person('with');
  mn uuid := pg_temp.person('without'); ro uuid := pg_temp.person('reader'); x uuid := pg_temp.person('other');
  rm uuid := pg_temp.person('removed');
  ws uuid; gen uuid; ch uuid; quiet uuid; far uuid; mine_ch uuid;
  inb uuid; gone uuid; mine uuid; elsewhere uuid;
  msg uuid; apv jsonb; t text; who record; bot record; got text; want_ text; n text;
  sees boolean;
begin
  ws := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, ad, 'admin'), (ws, mc, 'admin'), (ws, mn, 'member'), (ws, ro, 'member'), (ws, rm, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';
  -- Public: being public no longer lets a member in.
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'proj', o, 'public') returning id into ch;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'quiet', o, 'public') returning id into quiet;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  values (ws, ch, 'human', mc, 'post'), (ws, ch, 'human', ro, 'read'), (ws, ch, 'human', rm, 'post');

  inb := pg_temp.bot(o, ws, array[ch], 'inb');
  gone := pg_temp.bot(o, ws, array[ch], 'gone');
  mine := pg_temp.bot(mc, ws, array[quiet], 'mine');     -- their own, in no channel of theirs
  elsewhere := pg_temp.bot(o, ws, array[quiet], 'elsewhere');
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = mc;

  -- Something of every kind in #proj.
  msg := pg_temp.say(ws, ch, o, '@inb zebra please', 'task_request');
  insert into public.message_reactions (message_id, emoji, user_id) values (msg, '👍', o);
  perform public.hub_send_message((select tok from bots where k = 'gone'), ch, 'I was here', null, null, 'text');
  delete from public.channel_members where channel_id = ch and agent_id = gone;
  apv := public.hub_request_approval((select tok from bots where k = 'inb'), null, ch, null, 'May I', null, null, null);
  perform public.hub_set_channel_brief(o, ch, '{"goal": "g"}', 0);
  insert into public.session_mappings (workspace_id, channel_id, agent_id, connector_id, session_id)
  select ws, ch, inb, c.id, 's1' from public.connectors c where c.agent_id = inb;
  -- A permission taken from a visible bot, everywhere and in a channel the member is not in.
  perform public.hub_set_bot_permission(o, inb, 'workspace', null, 'attach_files', false);
  perform public.hub_set_bot_permission(o, inb, 'workspace', quiet, 'wake_bots', false);
  perform public.hub_set_bot_permission(o, mine, 'workspace', null, 'attach_files', false);
  perform public.hub_set_bot_permission(o, elsewhere, 'workspace', null, 'attach_files', false);
  perform public.hub_set_bot_permission(o, gone, 'workspace', null, 'attach_files', false);
  insert into private.account_plans (user_id, plan_id) values (o, 'pro') on conflict (user_id) do nothing;
  -- Own pictures are shown only while plans are enforced, on a plan that has them.
  update private.plan_settings set enforce = true;
  insert into private.account_plans (user_id, plan_id) values (mc, 'pro') on conflict (user_id) do nothing;
  update private.account_plans set plan_id = 'pro', expires_at = null where user_id in (o, mc);
  insert into private.bot_icons (agent_id, path) select b.id, b.id || '/' || b.id || '.png' from bots b;

  -- Removed for real.
  perform public.hub_remove_member(o, ws, rm);

  insert into actors values ('owner', o, null), ('admin', ad, null), ('member-with', mc, null), ('member-without', mn, null),
    ('member-read', ro, null), ('other-workspace', x, null), ('removed', rm, null), ('oauth-of-owner', o, 'some-agent'),
    ('oauth-of-member', mc, 'some-agent');

  -- 1. The set-up has a row of every kind ------------------------------------
  foreach t in array array['channel_members', 'messages', 'delivery_events', 'message_state_log', 'task_assignments',
                           'approvals', 'message_reactions', 'channel_briefs', 'session_mappings'] loop
    execute format('select (count(*) > 0)::text from public.%I where channel_id = %L', t, ch) into got;
    perform pg_temp.want('set-up: #proj has ' || t, got, 'true');
  end loop;

  -- 2. Everything that hangs on a channel ----------------------------------------
  for who in select * from actors loop
    sees := who.k in ('owner', 'admin', 'member-with', 'member-read');
    perform pg_temp.want(who.k || ': channels',
      pg_temp.q(who.id, format('select count(*) from public.channels where id = %L', ch), who.client), case when sees then '1' else '0' end);
    foreach t in array array['channel_members', 'messages', 'delivery_events', 'message_state_log', 'task_assignments',
                             'approvals', 'message_reactions', 'channel_briefs', 'session_mappings'] loop
      execute format('select count(*)::text from public.%I where channel_id = %L', t, ch) into want_;
      perform pg_temp.want(who.k || ': ' || t,
        pg_temp.q(who.id, format('select count(*) from public.%I where channel_id = %L', t, ch), who.client),
        case when sees then want_ else '0' end);
    end loop;
    perform pg_temp.want(who.k || ': search_messages',
      pg_temp.q(who.id, format('select (count(*) > 0)::text from public.search_messages(%L, array[''zebra''])', ws), who.client), sees::text);
    perform pg_temp.want(who.k || ': channel_roster',
      pg_temp.q(who.id, format('select (public.channel_roster(%L) is not null)::text', ch), who.client), case when sees then 'true' else 'P0002' end);
    perform pg_temp.want(who.k || ': channel_usage',
      pg_temp.q(who.id, format('select (public.channel_usage(%L) is not null)::text', ch), who.client), case when sees then 'true' else 'P0002' end);
    perform pg_temp.want(who.k || ': audit_log',
      pg_temp.q(who.id, format('select (count(*) > 0)::text from public.audit_log where workspace_id = %L', ws), who.client),
      (who.k in ('owner', 'admin'))::text);
    got := pg_temp.q(who.id, format('select (count(*) > 0)::text from public.audit_people(%L)', ws), who.client);
    perform pg_temp.want(who.k || ': audit_people', got, case when who.k in ('owner', 'admin') then 'true' else '42501' end);
    perform pg_temp.want(who.k || ': workspace_members',
      pg_temp.q(who.id, format('select count(*) from public.workspace_members where workspace_id = %L', ws), who.client),
      case when who.client is null and who.k not in ('other-workspace', 'removed') then '5' else '0' end);
    perform pg_temp.want(who.k || ': attachment_slot_for_me',
      pg_temp.q(who.id, format('select (public.attachment_slot_for_me(%L, ''a.png'', ''image/png'', 9) is not null)::text', ch), who.client),
      case when who.k in ('owner', 'admin', 'member-with') then 'true' else '42501' end);

    -- Bots: in their channel, one that wrote there and left, their own; not others.
    for bot in select * from bots loop
      sees := who.client is null and (who.k in ('owner', 'admin')
        or (who.k = 'member-with' and bot.k in ('inb', 'gone', 'mine'))
        or (who.k = 'member-read' and bot.k in ('inb', 'gone')));
      perform pg_temp.want(who.k || ': agents ' || bot.k,
        pg_temp.q(who.id, format('select count(*) from public.agents where id = %L', bot.id), who.client), case when sees then '1' else '0' end);
      perform pg_temp.want(who.k || ': connectors ' || bot.k,
        pg_temp.q(who.id, format('select count(*) from public.connectors where agent_id = %L', bot.id), who.client), case when sees then '1' else '0' end);
      perform pg_temp.want(who.k || ': bot_permission_blocks ' || bot.k,
        pg_temp.q(who.id, format('select count(*) from public.bot_permission_blocks where agent_id = %L and channel_id is null', bot.id), who.client),
        case when sees then '1' else '0' end);
      perform pg_temp.want(who.k || ': icon_readable ' || bot.k,
        pg_temp.q(who.id, format('select private.icon_readable(%L)::text', bot.id || '/' || bot.id || '.png'), who.client), sees::text);
    end loop;
    perform pg_temp.want(who.k || ': a bot''s block in a channel they cannot read',
      pg_temp.q(who.id, format('select count(*) from public.bot_permission_blocks where channel_id = %L', quiet), who.client),
      case when who.client is null and who.k in ('owner', 'admin') then '1' else '0' end);
  end loop;

  -- 3. Writing --------------------------------------------------------------------
  for who in select * from actors loop
    sees := who.k in ('owner', 'admin', 'member-with');
    got := pg_temp.q(who.id, format(
      'with i as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (%L, %L, ''human'', %L, %L) returning 1) select ''ok'' from i',
      ws, ch, who.id, 'from ' || who.k), who.client);
    perform pg_temp.want(who.k || ': insert a message', got, case when sees then 'ok' else '42501' end);
    got := pg_temp.q(who.id, format(
      'with i as (insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''🎉'', %L) returning 1) select ''ok'' from i',
      msg, who.id), who.client);
    perform pg_temp.want(who.k || ': insert a reaction', got, case when sees then 'ok' else '42501' end);
  end loop;

  -- 4. Nobody writes workspace_members ----------------------------------------------
  for who in select * from actors loop
    perform pg_temp.want(who.k || ': insert workspace_members', pg_temp.q(who.id, format(
      'insert into public.workspace_members (workspace_id, user_id, role) values (%L, %L, ''admin'') returning ''ok''', ws, x), who.client), '42501');
    perform pg_temp.want(who.k || ': update workspace_members', pg_temp.q(who.id, format(
      'update public.workspace_members set role = ''admin'' where workspace_id = %L and user_id = %L returning ''ok''', ws, mn), who.client), '42501');
    perform pg_temp.want(who.k || ': delete workspace_members', pg_temp.q(who.id, format(
      'delete from public.workspace_members where workspace_id = %L and user_id = %L returning ''ok''', ws, mn), who.client), '42501');
    perform pg_temp.want(who.k || ': set own name by table', pg_temp.q(who.id, format(
      'update public.workspace_members set display_name = ''x'' where user_id = %L returning ''ok''', who.id), who.client), '42501');
  end loop;

  -- 5. A member who makes a channel ----------------------------------------------------
  got := pg_temp.q(mn, format('insert into public.channels (workspace_id, name, created_by) values (%L, ''mine'', %L) returning name', ws, mn));
  perform pg_temp.want('a member makes a channel and gets it back', got, 'mine');
  select id into mine_ch from public.channels where workspace_id = ws and name = 'mine';
  perform pg_temp.want('... and is in it', (select permission::text from public.channel_members where channel_id = mine_ch and user_id = mn), 'admin');
  perform pg_temp.want('... and reads it', pg_temp.q(mn, format('select count(*) from public.channels where id = %L', mine_ch)), '1');
  perform pg_temp.want('... another member does not', pg_temp.q(ro, format('select count(*) from public.channels where id = %L', mine_ch)), '0');
  -- One transaction has one now(): age the channel, as any later request would see it.
  update public.channels set created_at = now() - interval '1 minute' where id = mine_ch;
  delete from public.channel_members where channel_id = mine_ch and user_id = mn;
  perform pg_temp.want('taken out of the channel they made, they no longer see it',
    pg_temp.q(mn, format('select count(*) from public.channels where id = %L', mine_ch)), '0');
  perform pg_temp.want('... nor delete it', pg_temp.q(mn, format('delete from public.channels where id = %L returning name', mine_ch)), '42501'); -- nobody does directly (20261225090000_channel_archive)
  perform pg_temp.want('... nor add themselves again', pg_temp.q(mn, format(
    'insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by) values (%L, %L, ''human'', %L, ''admin'', %L) returning ''ok''', ws, mine_ch, mn, mn)), '42501');
  perform pg_temp.want('a removed member cannot make a channel', pg_temp.q(rm, format(
    'insert into public.channels (workspace_id, name, created_by) values (%L, ''back'', %L) returning name', ws, rm)), '42501');
  perform pg_temp.want('a member cannot add themselves to a channel they were not put in', pg_temp.q(mn, format(
    'insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by) values (%L, %L, ''human'', %L, ''post'', %L) returning ''ok''', ws, ch, mn, mn)), '42501');

  -- An admin made a member sees only where they are.
  perform pg_temp.want('before: the admin sees #quiet', pg_temp.q(ad, format('select count(*) from public.channels where id = %L', quiet)), '1');
  perform public.hub_set_member_role(o, ws, ad, 'member');
  perform pg_temp.want('an admin made a member loses channels they are not in',
    pg_temp.q(ad, format('select count(*) from public.channels where id in (%L, %L)', quiet, ch)), '0');
  perform pg_temp.want('... and the other bots', pg_temp.q(ad, format('select count(*) from public.agents where workspace_id = %L', ws)), '0');

  -- The hub asks the same.
  perform pg_temp.want('hub: a member without the channel cannot ask for approval there',
    pg_temp.outcome(format('select public.hub_request_approval(null, %L, %L, null, ''x'', null, null, null)', mn, ch)), '42501');
  perform pg_temp.want('hub: nor read a request of it', pg_temp.outcome(format('select public.hub_approval(null, %L, %L)', mn, apv->>'approval_id')), 'P0002');
end $test$;

-- 6. The backfill: the statement of the migration, on a fresh set-up -----------------
do $test$
declare
  o uuid := pg_temp.person('b-owner'); ad uuid := pg_temp.person('b-admin'); m1 uuid := pg_temp.person('b-m1');
  m2 uuid := pg_temp.person('b-m2');
  ws uuid; pub uuid; priv uuid; who text;
begin
  ws := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, ad, 'admin'), (ws, m1, 'member'), (ws, m2, 'member');
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'pub', o, 'public') returning id into pub;
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'priv', o, 'private') returning id into priv;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, pub, 'human', m2, 'read');

  -- As in 20261225010000_channel_access.
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select c.workspace_id, c.id, 'human', m.user_id, 'post'
    from public.channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.role = 'member'
   where c.visibility = 'public'
  on conflict (channel_id, user_id) where kind = 'human' do nothing;

  select string_agg(c.name || ':' || case cm.user_id when o then 'owner' when ad then 'admin' when m1 then 'm1' when m2 then 'm2' end
                    || ':' || cm.permission, ' ' order by c.name, cm.user_id = m2, cm.user_id = m1) into who
    from public.channel_members cm join public.channels c on c.id = cm.channel_id
   where c.workspace_id = ws and cm.kind = 'human';
  perform pg_temp.want('backfill: members get the public channels, a row there stays as it was, nobody else and nothing private', who,
    'general:owner:admin general:m1:post general:m2:post priv:owner:admin pub:owner:admin pub:m1:post pub:m2:read');
end $test$;

do $final$
declare
  total int; bad text;
begin
  select count(*), string_agg(n || '. ' || name || ' (' || detail || ')', E'\n' order by n) filter (where not ok) into total, bad from results;
  if bad is not null then
    raise exception E'channel_access: % of % checks FAILED:\n%', (select count(*) from results where not ok), total, bad;
  end if;
  raise notice 'channel_access: all % checks passed', total;
end $final$;
rollback;
