-- Checks for the workspace_invites migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed. Two
-- people at the same moment are in workspace_invite_race.py.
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
create function pg_temp.as_user(p_user uuid, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.person(p_tag text, p_created timestamptz default now()) returns uuid language sql as $$
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at)
  values (gen_random_uuid(), p_tag || '-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated', p_created, now()) returning id;
$$;
-- Whether an account can be deleted as things are. When the append-only audit log
-- is in the way (its actor is set to null on delete), that trigger is put aside
-- and the account deleted anyway, so that the rest can still be checked.
create function pg_temp.drop_account(p_user uuid) returns text language plpgsql as $$
declare got text := pg_temp.outcome(format('delete from auth.users where id = %L', p_user));
begin
  if got <> 'ok' then
    alter table public.audit_log disable trigger audit_log_append_only;
    delete from auth.users where id = p_user;
    alter table public.audit_log enable trigger audit_log_append_only;
  end if;
  return got;
end;
$$;
create function pg_temp.ws(p_owner uuid) returns uuid language sql as $$
  select (public.hub_bootstrap(p_owner)->'workspace'->>'id')::uuid;
$$;
create function pg_temp.chan(p_ws uuid, p_name text, p_by uuid) returns uuid language sql as $$
  insert into public.channels (workspace_id, name, created_by) values (p_ws, p_name, p_by) returning id;
$$;
-- A link. Returns what the hub answers, token included.
create function pg_temp.link(p_by uuid, p_ws uuid, p_chs uuid[], p_uses int default null, p_days int default null, p_role text default 'member')
returns jsonb language sql as $$
  select public.hub_workspace_invite_create(p_by, p_ws, p_role, p_chs, p_uses, p_days);
$$;
create function pg_temp.make(p_by uuid, p_ws uuid, p_role text, p_chs uuid[], p_uses int, p_days int) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_workspace_invite_create(%L, %L, %L, %L::uuid[], %L::int, %L::int)', p_by, p_ws, p_role, p_chs, p_uses, p_days));
$$;
create function pg_temp.look(p_user uuid, p_link jsonb) returns jsonb language sql as $$
  select public.hub_workspace_invite_look(p_user, p_link->>'token');
$$;
create function pg_temp.accept(p_user uuid, p_link jsonb) returns jsonb language sql as $$
  select public.hub_workspace_invite_accept(p_user, p_link->>'token');
$$;
-- Both answers to a person who may not use the link: the same, and nothing else in them.
create function pg_temp.refused(p_name text, p_user uuid, p_link jsonb, p_status text) returns void language plpgsql as $$
declare l jsonb; a jsonb; before int; after int;
begin
  select uses into before from private.workspace_invites where id = (p_link->>'id')::uuid;
  l := pg_temp.look(p_user, p_link);
  a := pg_temp.accept(p_user, p_link);
  select uses into after from private.workspace_invites where id = (p_link->>'id')::uuid;
  perform pg_temp.want(p_name || ': look', l::text, jsonb_build_object('status', p_status)::text);
  perform pg_temp.want(p_name || ': accept', a::text, jsonb_build_object('status', p_status)::text);
  perform pg_temp.want(p_name || ': uses no use', after::text, before::text);
end;
$$;
create function pg_temp.listed(p_by uuid, p_ws uuid, p_link jsonb) returns text language sql as $$
  select i->>'status' from jsonb_array_elements(public.hub_workspace_invite_list(p_by, p_ws)->'invites') i where i->>'id' = p_link->>'id';
$$;
-- The channels a person is in, by name.
create function pg_temp.chans(p_ws uuid, p_user uuid) returns text language sql as $$
  select coalesce(string_agg(c.name || ':' || cm.permission, ' ' order by c.name), '')
    from public.channel_members cm join public.channels c on c.id = cm.channel_id
   where cm.workspace_id = p_ws and cm.kind = 'human' and cm.user_id = p_user;
$$;
create function pg_temp.bot_in(p_ws uuid, p_handle text) returns text language sql as $$
  select string_agg(c.name, ' ' order by c.name) from public.channel_members b join public.agents a on a.id = b.agent_id join public.channels c on c.id = b.channel_id
   where a.workspace_id = p_ws and a.handle = p_handle;
$$;
create function pg_temp.role_of(p_ws uuid, p_user uuid) returns text language sql as $$
  select coalesce((select role::text from public.workspace_members where workspace_id = p_ws and user_id = p_user), 'none');
$$;

do $test$
declare
  o uuid := pg_temp.person('owner'); ad uuid := pg_temp.person('admin'); mem uuid := pg_temp.person('member');
  x uuid := pg_temp.person('outsider'); p uuid; q uuid; s uuid; ad2 uuid;
  ws uuid; ws2 uuid; gen uuid; c1 uuid; c2 uuid; c3 uuid; far uuid;
  l jsonb; l2 jsonb; l3 jsonb; adm jsonb; old jsonb; r jsonb; tok text; got text; i int; n int; t record; before_ int;
begin
  ws := pg_temp.ws(o);
  ws2 := pg_temp.ws(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, ad, 'admin'), (ws, mem, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into far from public.channels where workspace_id = ws2 and name = 'general';
  c1 := pg_temp.chan(ws, 'one', o); c2 := pg_temp.chan(ws, 'two', o); c3 := pg_temp.chan(ws, 'three', o);

  -- 1. Who makes, lists, takes back --------------------------------------------------
  perform pg_temp.want('owner makes a member link', pg_temp.make(o, ws, 'member', array[c1], 1, 7), 'ok');
  perform pg_temp.want('owner makes an admin link', pg_temp.make(o, ws, 'admin', null, 1, 7), 'ok');
  perform pg_temp.want('admin makes a member link', pg_temp.make(ad, ws, 'member', array[c1], 1, 7), 'ok');
  perform pg_temp.want('admin cannot make an admin link', pg_temp.make(ad, ws, 'admin', null, 1, 7), '42501');
  perform pg_temp.want('member cannot', pg_temp.make(mem, ws, 'member', array[c1], 1, 7), '42501');
  perform pg_temp.want('outsider cannot', pg_temp.make(x, ws, 'member', array[c1], 1, 7), '42501');
  perform pg_temp.want('nobody cannot', pg_temp.make(null, ws, 'member', array[c1], 1, 7), '42501');
  perform pg_temp.want('no owner link', pg_temp.make(o, ws, 'owner', array[c1], 1, 7), '22023');
  perform pg_temp.want('no unknown role', pg_temp.make(o, ws, 'boss', array[c1], 1, 7), '22023');
  perform pg_temp.want('no role means member', (public.hub_workspace_invite_create(o, ws, null, array[c1], null, null))->>'role', 'member');
  perform pg_temp.want('member cannot list', pg_temp.outcome(format('select public.hub_workspace_invite_list(%L, %L)', mem, ws)), '42501');
  perform pg_temp.want('outsider cannot list', pg_temp.outcome(format('select public.hub_workspace_invite_list(%L, %L)', x, ws)), '42501');
  perform pg_temp.want('admin lists', pg_temp.outcome(format('select public.hub_workspace_invite_list(%L, %L)', ad, ws)), 'ok');
  l := pg_temp.link(o, ws, array[c1]);
  perform pg_temp.want('member cannot take back', pg_temp.outcome(format('select public.hub_workspace_invite_revoke(%L, %L)', mem, l->>'id')), '42501');
  perform pg_temp.want('outsider does not learn it exists', pg_temp.outcome(format('select public.hub_workspace_invite_revoke(%L, %L)', x, l->>'id')), 'P0002');
  perform pg_temp.want('nobody', pg_temp.outcome(format('select public.hub_workspace_invite_revoke(null, %L)', l->>'id')), 'P0002');
  perform pg_temp.want('no such link', pg_temp.outcome(format('select public.hub_workspace_invite_revoke(%L, %L)', o, gen_random_uuid())), 'P0002');
  perform pg_temp.want('admin takes back a member link', (public.hub_workspace_invite_revoke(ad, (l->>'id')::uuid))->>'changed', 'true');
  perform pg_temp.want('twice changes nothing', (public.hub_workspace_invite_revoke(ad, (l->>'id')::uuid))->>'changed', 'false');
  perform pg_temp.want('... and audits once', (select count(*)::text from public.audit_log where action = 'workspace_invite.revoked' and target_id = l->>'id'), '1');
  adm := pg_temp.link(o, ws, null, null, null, 'admin');
  perform pg_temp.want('member cannot take back an admin link', pg_temp.outcome(format('select public.hub_workspace_invite_revoke(%L, %L)', mem, adm->>'id')), '42501');
  perform pg_temp.want('any admin can take back an admin link', (public.hub_workspace_invite_revoke(ad, (adm->>'id')::uuid))->>'changed', 'true');

  -- 2. Channels and limits ------------------------------------------------------------
  perform pg_temp.want('member link without channels (null)', pg_temp.make(o, ws, 'member', null, 1, 7), '22023');
  perform pg_temp.want('... (empty)', pg_temp.make(o, ws, 'member', '{}', 1, 7), '22023');
  perform pg_temp.want('... (only null)', pg_temp.make(o, ws, 'member', array[null]::uuid[], 1, 7), '22023');
  perform pg_temp.want('a channel of another workspace', pg_temp.make(o, ws, 'member', array[c1, far], 1, 7), '22023');
  perform pg_temp.want('a channel that is not', pg_temp.make(o, ws, 'member', array[gen_random_uuid()], 1, 7), '22023');
  l := pg_temp.link(o, ws, array[c1, c1, null]);
  perform pg_temp.want('repeats and nulls are dropped', jsonb_array_length(l->'channel_ids')::text, '1');
  perform pg_temp.want('one use and 7 days by default', concat_ws(' ', l->>'max_uses', ((l->>'expires_at')::timestamptz = now() + interval '7 days')), '1 t');
  l := pg_temp.link(o, ws, array[c1], null, null, 'admin');
  perform pg_temp.want('an admin link keeps no channels', (select count(*)::text from private.workspace_invite_channels where invite_id = (l->>'id')::uuid), '0');
  perform pg_temp.want('max_uses 0', pg_temp.make(o, ws, 'member', array[c1], 0, 7), '22023');
  perform pg_temp.want('max_uses -1', pg_temp.make(o, ws, 'member', array[c1], -1, 7), '22023');
  perform pg_temp.want('max_uses 101', pg_temp.make(o, ws, 'member', array[c1], 101, 7), '22023');
  perform pg_temp.want('max_uses 100', pg_temp.make(o, ws, 'member', array[c1], 100, 7), 'ok');
  perform pg_temp.want('valid_days 0', pg_temp.make(o, ws, 'member', array[c1], 1, 0), '22023');
  perform pg_temp.want('valid_days 31', pg_temp.make(o, ws, 'member', array[c1], 1, 31), '22023');
  perform pg_temp.want('valid_days 30', pg_temp.make(o, ws, 'member', array[c1], 1, 30), 'ok');
  delete from private.workspace_invites where workspace_id = ws;
  for i in 1..50 loop perform pg_temp.link(ad, ws, array[c1]); end loop;
  perform pg_temp.want('the 51st open link', pg_temp.make(o, ws, 'member', array[c1], 1, 7), '54000');
  perform pg_temp.want('another workspace is not affected', pg_temp.make(x, ws2, 'member', array[far], 1, 7), 'ok');
  update private.workspace_invites set revoked_at = now() where id = (select id from private.workspace_invites where workspace_id = ws and revoked_at is null limit 1);
  perform pg_temp.want('one taken back makes room', pg_temp.make(o, ws, 'member', array[c1], 1, 7), 'ok');
  update private.workspace_invites set uses = max_uses where id = (select id from private.workspace_invites where workspace_id = ws and revoked_at is null and uses = 0 limit 1);
  perform pg_temp.want('one used up makes room', pg_temp.make(o, ws, 'member', array[c1], 1, 7), 'ok');
  update private.workspace_invites set expires_at = now() where id = (select id from private.workspace_invites where workspace_id = ws and revoked_at is null and uses = 0 limit 1);
  perform pg_temp.want('one expired makes room', pg_temp.make(o, ws, 'member', array[c1], 1, 7), 'ok');
  perform pg_temp.want('and then full again', pg_temp.make(o, ws, 'member', array[c1], 1, 7), '54000');
  delete from private.workspace_invites where workspace_id in (ws, ws2);

  -- 3. The token is kept only as a hash ------------------------------------------------
  l := pg_temp.link(ad, ws, array[c1, c2], 3);
  tok := l->>'token';
  perform pg_temp.want('256 bits', (length(tok) >= 43)::text, 'true');
  perform pg_temp.want('the hash is kept', (select (token_hash = private.hub_sha256(tok))::text from private.workspace_invites where id = (l->>'id')::uuid), 'true');
  p := pg_temp.person('joiner');
  r := pg_temp.accept(p, l);
  perform pg_temp.want('join', r::text, jsonb_build_object('status', 'ok', 'workspace_id', ws, 'role', 'member')::text);
  perform public.hub_workspace_invite_revoke(ad, (l->>'id')::uuid);
  for t in select c.table_schema, c.table_name, c.column_name from information_schema.columns c
            where (c.table_schema = 'private' and c.table_name like 'workspace\_%' or c.table_schema = 'public' and c.table_name = 'audit_log')
              and c.data_type in ('text', 'character varying', 'jsonb', 'json') loop
    execute format('select count(*) from %I.%I where position(%L in %I::text) > 0', t.table_schema, t.table_name, tok, t.column_name) into n;
    perform pg_temp.want('no token in ' || t.table_name || '.' || t.column_name, n::text, '0');
  end loop;
  r := public.hub_workspace_invite_list(o, ws);
  perform pg_temp.want('the list shows neither token nor hash', (position(tok in r::text) + position(private.hub_sha256(tok) in r::text))::text, '0');
  perform pg_temp.want('the hash is no token', pg_temp.look(pg_temp.person('h'), jsonb_build_object('token', private.hub_sha256(tok)))->>'status', 'invalid');

  -- 4. Joining gives exactly the picked channels -----------------------------------------
  perform pg_temp.want('the role', pg_temp.role_of(ws, p), 'member');
  perform pg_temp.want('the channels, to post in', pg_temp.chans(ws, p), 'one:post two:post');
  perform pg_temp.want('added by whoever invited', (select count(*)::text from public.channel_members where user_id = p and added_by = ad), '2');
  perform pg_temp.want('one use counted and recorded', (select concat_ws(' ', uses, (select count(*) from private.workspace_invite_uses u where u.invite_id = i_.id and u.user_id = p))
    from private.workspace_invites i_ where id = (l->>'id')::uuid), '1 1');
  perform pg_temp.want('member.joined: actor, target, detail', (select concat_ws(' ', actor_kind, actor_user_id = p, target_type, target_id = p::text,
    detail->>'invite_id' = l->>'id', detail->>'invited_by' = ad::text, detail->>'role', jsonb_array_length(detail->'channel_ids'))
    from public.audit_log where workspace_id = ws and action = 'member.joined' and target_id = p::text), 'human t user t t t member 2');
  perform pg_temp.want('workspace_invite.created: actor, target', (select concat_ws(' ', actor_kind, actor_user_id = ad, target_type)
    from public.audit_log where workspace_id = ws and action = 'workspace_invite.created' and target_id = l->>'id'), 'human t workspace_invite');
  perform pg_temp.want('workspace_invite.revoked: actor, target', (select concat_ws(' ', actor_kind, actor_user_id = ad, target_type)
    from public.audit_log where workspace_id = ws and action = 'workspace_invite.revoked' and target_id = l->>'id'), 'human t workspace_invite');
  l := pg_temp.link(o, ws, array[c1, c3]);
  delete from public.channels where id = c3;
  q := pg_temp.person('joiner2');
  perform pg_temp.want('a deleted channel: look names what is left', pg_temp.look(q, l)->>'channels', '["one"]');
  perform pg_temp.want('... and is skipped', pg_temp.accept(q, l)->>'status' || ' ' || pg_temp.chans(ws, q), 'ok one:post');
  adm := pg_temp.link(o, ws, null, null, null, 'admin');
  ad2 := pg_temp.person('admin2');
  perform pg_temp.want('an admin link', pg_temp.accept(ad2, adm)->>'role' || ' ' || pg_temp.role_of(ws, ad2) || ' [' || pg_temp.chans(ws, ad2) || ']', 'admin admin []');

  -- 5. Looking, and every refusal ----------------------------------------------------------
  l := pg_temp.link(ad, ws, array[c2, c1], 2);
  s := pg_temp.person('looker');
  r := pg_temp.look(s, l);
  perform pg_temp.want('look: what it is an invitation to', concat_ws('|', r->>'status', r->>'role', r->'workspace'->>'id' = ws::text, r->'workspace'->>'name', r->>'channels'),
    'ok|member|t|My workspace|["one", "two"]');
  perform pg_temp.want('look: who invites, without the address', (r->>'invited_by' like 'admin-%' and position('@' in r::text) = 0)::text, 'true');
  perform pg_temp.look(s, l); perform pg_temp.look(s, l);
  perform pg_temp.want('look takes no use and lets nobody in', (select uses::text from private.workspace_invites where id = (l->>'id')::uuid) || ' ' || pg_temp.role_of(ws, s), '0 none');
  perform pg_temp.refused('invalid', s, jsonb_build_object('token', 'nope'), 'invalid');
  perform pg_temp.refused('invalid (empty)', s, jsonb_build_object('token', ''), 'invalid');
  perform pg_temp.refused('invalid (null)', s, '{}'::jsonb, 'invalid');
  perform pg_temp.want('already_member: look', pg_temp.look(mem, l)::text, jsonb_build_object('status', 'already_member', 'workspace_id', ws)::text);
  perform pg_temp.want('already_member: accept', pg_temp.accept(o, l)::text, jsonb_build_object('status', 'already_member', 'workspace_id', ws)::text);
  perform pg_temp.want('... and the owner stays owner', pg_temp.role_of(ws, o), 'owner');
  perform pg_temp.want('... no use taken', (select uses::text from private.workspace_invites where id = (l->>'id')::uuid), '0');
  delete from private.workspace_invite_attempts;
  update private.workspace_invites set expires_at = now() where id = (l->>'id')::uuid;
  perform pg_temp.refused('expired', s, l, 'expired');
  perform pg_temp.want('expired: listed', pg_temp.listed(o, ws, l), 'expired');
  l := pg_temp.link(o, ws, array[c1]);
  perform public.hub_workspace_invite_revoke(o, (l->>'id')::uuid);
  perform pg_temp.refused('revoked', s, l, 'revoked');
  perform pg_temp.want('revoked: listed', pg_temp.listed(o, ws, l), 'revoked');
  l := pg_temp.link(o, ws, array[c1], 2);
  perform pg_temp.accept(pg_temp.person('u1'), l);
  perform pg_temp.want('open while a use is left', pg_temp.listed(o, ws, l), 'open');
  perform pg_temp.accept(pg_temp.person('u2'), l);
  perform pg_temp.refused('used_up', s, l, 'used_up');
  perform pg_temp.want('used_up: listed', pg_temp.listed(o, ws, l), 'used_up');

  -- Rate limit: 20 in 10 minutes, looking and joining together.
  delete from private.workspace_invite_attempts;
  l := pg_temp.link(o, ws, array[c1]);
  for i in 1..10 loop
    perform public.hub_workspace_invite_look(s, 'guess' || i);
    perform public.hub_workspace_invite_accept(s, 'guess' || i);
  end loop;
  perform pg_temp.refused('rate_limited, even with a real link', s, l, 'rate_limited');
  perform pg_temp.want('someone else is not', pg_temp.look(pg_temp.person('r2'), l)->>'status', 'ok');
  update private.workspace_invite_attempts set at = now() - interval '11 minutes' where user_id = s;
  perform pg_temp.want('after 10 minutes it goes on', pg_temp.accept(s, l)->>'status', 'ok');
  perform pg_temp.want('nobody signed in cannot look', pg_temp.outcome('select public.hub_workspace_invite_look(null, ''x'')'), '28000');
  perform pg_temp.want('nor join', pg_temp.outcome('select public.hub_workspace_invite_accept(null, ''x'')'), '28000');
  delete from private.workspace_invite_attempts;

  -- 6. Removed people ---------------------------------------------------------------------
  delete from private.workspace_invites where workspace_id = ws;
  old := pg_temp.link(o, ws, array[c1], 10);
  update private.workspace_invites set created_at = now() - interval '2 hours' where id = (old->>'id')::uuid;
  p := pg_temp.person('leaver');
  perform pg_temp.accept(p, old);
  perform public.hub_remove_member(o, ws, p);
  perform pg_temp.want('removed: out of the channels', pg_temp.role_of(ws, p) || ' [' || pg_temp.chans(ws, p) || ']', 'none []');
  perform pg_temp.refused('removed, with the older link', p, old, 'left');
  perform pg_temp.want('someone else still may', pg_temp.look(pg_temp.person('fresh'), old)->>'status', 'ok');
  update private.workspace_departures set left_at = now() - interval '1 hour' where user_id = p;
  l := pg_temp.link(o, ws, array[c2]);
  perform pg_temp.want('with a newer link they return', pg_temp.accept(p, l)->>'status' || ' ' || pg_temp.chans(ws, p), 'ok two:post');
  perform public.hub_remove_member(p, ws, p);
  perform pg_temp.refused('left by themselves, with a link from before', p, old, 'left');
  perform pg_temp.want('leaving again moves the time', (select (left_at = now())::text from private.workspace_departures where workspace_id = ws and user_id = p), 'true');
  -- Someone who was never invited but removed is kept out as well.
  perform public.hub_remove_member(o, ws, mem);
  perform pg_temp.refused('a member from before invites, removed', mem, old, 'left');
  update private.workspace_departures set left_at = now() - interval '1 hour';

  -- 7. A link stops with whoever made it ---------------------------------------------------
  delete from private.workspace_invites where workspace_id = ws;
  s := pg_temp.person('s');
  l := pg_temp.link(ad2, ws, array[c1], 5);
  l2 := pg_temp.link(ad2, ws, array[c1]);
  perform public.hub_set_member_role(o, ws, ad2, 'member');
  perform pg_temp.refused('creator demoted', s, l, 'revoked');
  perform pg_temp.want('creator demoted: listed as revoked', pg_temp.listed(o, ws, l) || ' ' || pg_temp.listed(o, ws, l2), 'revoked revoked');
  perform pg_temp.want('the audit says the system took it back', (select concat_ws(' ', actor_kind, actor_user_id is null, target_type, detail->>'reason', detail->>'created_by' = ad2::text)
    from public.audit_log where action = 'workspace_invite.revoked' and target_id = l->>'id'), 'system t workspace_invite creator_changed t');
  perform public.hub_set_member_role(o, ws, ad2, 'admin');
  perform pg_temp.want('made admin again, the old link stays dead', pg_temp.look(s, l)->>'status', 'revoked');
  l := pg_temp.link(ad2, ws, array[c1]);
  perform public.hub_remove_member(o, ws, ad2);
  perform pg_temp.refused('creator removed', s, l, 'revoked');
  perform pg_temp.want('creator removed: listed as revoked', pg_temp.listed(o, ws, l), 'revoked');
  -- Deleting the account.
  ad2 := pg_temp.person('doomed');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, ad2, 'admin');
  l := pg_temp.link(ad2, ws, array[c1]);
  got := pg_temp.drop_account(ad2);
  perform pg_temp.want('the audit log keeps the account of an admin with a link, as before', got, '42501');
  perform pg_temp.refused('creator''s account deleted', s, l, 'revoked');
  perform pg_temp.want('creator''s account deleted: listed as revoked', pg_temp.listed(o, ws, l), 'revoked');
  delete from private.workspace_invite_attempts;
  -- Without the trigger's help: whatever the row says, the creator's role decides.
  l := pg_temp.link(ad, ws, array[c1]);
  update private.workspace_invites set created_by = mem where id = (l->>'id')::uuid;
  perform pg_temp.want('a creator who may not invite: dead', pg_temp.look(s, l)->>'status', 'revoked');

  -- 8. Which channels a member is in ----------------------------------------------------------
  p := pg_temp.person('chans'); q := pg_temp.person('not-here');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, p, 'member'), (ws, mem, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, c1, 'human', p, 'read'), (ws, c2, 'human', p, 'admin');
  r := public.hub_set_member_channels(ad, ws, p, array[c1, c2, gen]);
  perform pg_temp.want('kept permissions stay, new ones may post', pg_temp.chans(ws, p), 'general:post one:read two:admin');
  perform pg_temp.want('says what changed', concat_ws(' ', r->'added' = to_jsonb(array[gen]), r->>'removed'), 't []');
  r := public.hub_set_member_channels(o, ws, p, array[c1]);
  perform pg_temp.want('exactly these', pg_temp.chans(ws, p) || ' ' || jsonb_array_length(r->'removed'), 'one:read 2');
  perform pg_temp.want('audit: actor, target, what', (select concat_ws(' ', actor_kind, actor_user_id = o, target_type, detail->>'added', jsonb_array_length(detail->'removed'))
    from public.audit_log where action = 'member.channels_changed' and target_id = p::text and actor_user_id = o), 'human t user [] 2');
  select count(*) into before_ from public.audit_log where action = 'member.channels_changed';
  perform public.hub_set_member_channels(o, ws, p, array[c1]);
  perform pg_temp.want('no change, no audit entry', (select count(*)::text from public.audit_log where action = 'member.channels_changed'), before_::text);
  perform pg_temp.want('a member cannot', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, array[%L]::uuid[])', mem, ws, p, c2)), '42501');
  perform pg_temp.want('not for themselves either', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, array[%L]::uuid[])', p, ws, p, c2)), '42501');
  perform pg_temp.want('an outsider cannot', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', x, ws, p)), '42501');
  perform pg_temp.want('not for an admin', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', o, ws, ad)), '55000');
  perform pg_temp.want('not for the owner', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', o, ws, o)), '55000');
  perform pg_temp.want('an admin on the owner', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', ad, ws, o)), '42501');
  perform pg_temp.want('not for someone who is not here', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', o, ws, q)), 'P0002');
  perform pg_temp.want('no list', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, null)', o, ws, p)), '22023');
  perform pg_temp.want('a foreign channel', pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, array[%L, %L]::uuid[])', o, ws, p, c2, far)), '22023');
  perform pg_temp.want('refusals changed nothing', pg_temp.chans(ws, p), 'one:read');
  perform public.hub_set_member_channels(o, ws, p, '{}');
  perform pg_temp.want('an empty list takes them out of all', pg_temp.chans(ws, p), '');

  -- 9. Making admins -----------------------------------------------------------------------------
  perform pg_temp.want('admin cannot make an admin', pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''admin'')', ad, ws, p)), '42501');
  perform pg_temp.want('... still a member', pg_temp.role_of(ws, p), 'member');
  perform pg_temp.want('member cannot', pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''admin'')', mem, ws, p)), '42501');
  perform pg_temp.want('the owner can', pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''admin'')', o, ws, p)), 'ok');
  perform pg_temp.want('an admin may repeat what is', pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''admin'')', ad, ws, p)), 'ok');
  perform pg_temp.want('an admin may still make a member', pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''member'')', ad, ws, p)), 'ok');

  -- 10. Deleting ------------------------------------------------------------------------------------
  l := pg_temp.link(ad, ws, array[c1], 5);
  s := pg_temp.person('goner');
  perform pg_temp.accept(s, l);
  perform pg_temp.look(s, l);
  perform public.hub_workspace_invite_revoke(ad, (pg_temp.link(ad, ws, array[c1])->>'id')::uuid);
  perform pg_temp.want('deleting a user who joined: only the audit log is in the way', pg_temp.drop_account(s), '42501');
  perform pg_temp.want('... a user who had left', pg_temp.drop_account((select user_id from private.workspace_departures where workspace_id = ws limit 1)), '42501');
  perform pg_temp.want('... a user who made and took back links', pg_temp.drop_account(ad), '42501');
  perform pg_temp.want('delete the workspace with invites, uses and departures', pg_temp.outcome(format('delete from public.workspaces where id = %L', ws)), 'ok');
  perform pg_temp.want('nothing of it is left', (select (count(*))::text from (
    select workspace_id from private.workspace_invites union all select workspace_id from private.workspace_departures) y where workspace_id = ws), '0');
  perform pg_temp.want('a link of it is now nothing', pg_temp.look(pg_temp.person('after'), l)->>'status', 'invalid');
  perform pg_temp.want('delete the owner''s account afterwards', pg_temp.drop_account(o), 'ok');
end $test$;

-- 11. Workspaces of one's own ------------------------------------------------------------
do $test$
declare
  o uuid := pg_temp.person('host', now() - interval '1 day');
  j uuid; f uuid; ad uuid; two uuid; o2 uuid; ws uuid; ws2 uuid; gen uuid; l jsonb; r jsonb; mine text; got text;
begin
  ws := pg_temp.ws(o);
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  update private.invite_settings set required_from = now() - interval '1 hour', admin_user_id = o;

  j := pg_temp.person('joined-only');
  l := pg_temp.link(o, ws, array[gen], 5);
  perform pg_temp.want('codes on: joining needs none', pg_temp.accept(j, l)->>'status', 'ok');
  perform pg_temp.want('... and gives no workspace of one''s own', pg_temp.outcome(format('select public.hub_own_workspace(%L)', j)), '42501');
  perform pg_temp.want('... nor by inserting one', pg_temp.as_user(j, format('insert into public.workspaces (name, owner_id) values (''sneaky'', %L)', j)), '42501');
  perform pg_temp.want('... nothing was made', (select count(*)::text from public.workspaces where owner_id = j), '0');
  perform pg_temp.want('... but hub_bootstrap works, into the one joined', public.hub_bootstrap(j)->'workspace'->>'id', ws::text);
  perform pg_temp.want('a member cannot connect a bot by MCP', pg_temp.outcome(format('select private.mcp_workspace(%L)', j)), '42501');
  perform public.hub_remove_member(o, ws, j);
  perform pg_temp.want('removed, they need a code again', pg_temp.outcome(format('select public.hub_bootstrap(%L)', j)), '42501');
  j := pg_temp.person('admin-only');
  perform pg_temp.accept(j, pg_temp.link(o, ws, null, null, null, 'admin'));
  perform pg_temp.want('joining as admin gives none either', pg_temp.outcome(format('select public.hub_own_workspace(%L)', j)), '42501');

  update private.invite_settings set required_from = null;
  j := pg_temp.person('later');
  perform pg_temp.accept(j, l);
  r := public.hub_own_workspace(j);
  mine := r->'workspace'->>'id';
  perform pg_temp.want('no code needed: their own workspace', (mine is not null and mine <> ws::text and (r->'workspace'->>'owner_id')::uuid = j)::text, 'true');
  perform pg_temp.want('... with #general they are in', pg_temp.chans(mine::uuid, j), 'general:admin');
  perform pg_temp.want('... idempotent', public.hub_own_workspace(j)->'workspace'->>'id', mine);
  perform pg_temp.want('... one workspace', (select count(*)::text from public.workspaces where owner_id = j), '1');
  perform pg_temp.want('hub_bootstrap now says their own', public.hub_bootstrap(j)->'workspace'->>'id', mine);
  perform pg_temp.want('nobody', pg_temp.outcome('select public.hub_own_workspace(null)'), '28000');

  -- 12. Where an MCP bot goes
  perform pg_temp.want('MCP: own workspace before an older one where admin', (select private.mcp_workspace(j)::text), mine);
  perform public.hub_set_member_role(o, ws, j, 'admin');
  perform pg_temp.want('... also as admin elsewhere', private.mcp_workspace(j)::text, mine);
  ad := pg_temp.person('managing');
  perform pg_temp.accept(ad, pg_temp.link(o, ws, null, null, null, 'admin'));
  perform pg_temp.want('MCP: else the one they manage', private.mcp_workspace(ad)::text, ws::text);
  perform pg_temp.want('... without making one', (select count(*)::text from public.workspaces where owner_id = ad), '0');
  o2 := pg_temp.person('host2'); ws2 := pg_temp.ws(o2);
  update public.workspaces set created_at = now() - interval '1 year' where id = ws2;
  two := pg_temp.person('both');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, two, 'admin'), (ws2, two, 'member');
  perform pg_temp.want('MCP: managed before merely joined', private.mcp_workspace(two)::text, ws::text);
  update public.workspace_members set role = 'admin' where workspace_id = ws2 and user_id = two;
  perform pg_temp.want('MCP: the older of two managed', private.mcp_workspace(two)::text, ws2::text);
  f := pg_temp.person('brand-new');
  got := private.mcp_workspace(f)::text;
  perform pg_temp.want('MCP: in none, one is made', (select owner_id::text from public.workspaces where id::text = got), f::text);
end $test$;

-- 13. A bot belongs to its owner ---------------------------------------------------------------
do $test$
declare
  o uuid := pg_temp.person('b-owner'); ad uuid := pg_temp.person('b-admin'); ad2 uuid := pg_temp.person('b-admin2');
  ws uuid; gen uuid; ps jsonb; bot uuid;
  function_ text := 'select public.hub_connect_create(%L, %L, %L, null, array[%L]::uuid[], ''[]'')';
begin
  ws := pg_temp.ws(o);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, ad, 'admin'), (ws, ad2, 'admin');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  perform pg_temp.want('an admin connects a bot', pg_temp.outcome(format(function_, ad, ws, 'adbot', gen)), 'ok');
  select id into bot from public.agents where workspace_id = ws and handle = 'adbot';
  perform pg_temp.want('another admin cannot take it', pg_temp.outcome(format(function_, ad2, ws, 'adbot', gen)), '55000');
  perform pg_temp.want('nor the workspace owner', pg_temp.outcome(format(function_, o, ws, 'adbot', gen)), '55000');
  perform pg_temp.want('nor with other capitals', pg_temp.outcome(format(function_, o, ws, 'AdBot', gen)), '55000');
  ps := public.hub_pair_start('x', 'polling', '[]', 'test');
  perform pg_temp.want('nor by approving a code', pg_temp.outcome(format('select public.hub_pair_approve(%L, %L, %L, ''adbot'', null, array[%L]::uuid[])', ad2, ps->>'user_code', ws, gen)), '55000');
  perform pg_temp.want('its owner can', pg_temp.outcome(format(function_, ad, ws, 'adbot', gen)), 'ok');
  update public.agents set archived_at = now() where id = bot;
  perform pg_temp.want('archived, it is still theirs', pg_temp.outcome(format(function_, ad2, ws, 'adbot', gen)), '55000');
  perform public.hub_remove_member(o, ws, ad);
  perform pg_temp.want('owner gone: another admin still cannot', pg_temp.outcome(format(function_, ad2, ws, 'adbot', gen)), '55000');
  perform pg_temp.want('... the workspace owner has it now', pg_temp.outcome(format(function_, o, ws, 'adbot', gen)), 'ok');
end $test$;

-- 14. Out of reach ------------------------------------------------------------------------------
do $test$
declare
  o uuid := pg_temp.person('z-owner'); f record; t text; role_ text;
begin
  perform pg_temp.ws(o);
  for f in select p.oid, p.oid::regprocedure::text as sig from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
       and p.proname in ('hub_workspace_invite_create', 'hub_workspace_invite_list', 'hub_workspace_invite_revoke', 'hub_workspace_invite_look',
         'hub_workspace_invite_accept', 'workspace_invite_attempt', 'workspace_invite_status', 'member_changed', 'hub_set_member_channels',
         'hub_own_workspace', 'mcp_workspace', 'hub_bootstrap', 'hub_set_member_role', 'hub_set_bot_audience', 'started_by', 'sole_person',
         'holds_work_of_others', 'messages_start', 'bot_listens_to', 'person_in_channel', 'can_reassign_task', 'hub_pair_approve') loop
    perform pg_temp.want(f.sig || ': not for anon or authenticated',
      concat_ws(' ', has_function_privilege('anon', f.oid, 'execute'), has_function_privilege('authenticated', f.oid, 'execute')), 'f f');
  end loop;
  foreach t in array array['workspace_invites', 'workspace_invite_channels', 'workspace_invite_uses', 'workspace_invite_attempts',
                           'workspace_departures', 'message_starts'] loop
    foreach role_ in array array['anon', 'authenticated'] loop
      perform pg_temp.want(t || ': nothing for ' || role_,
        concat_ws(' ', has_table_privilege(role_, 'private.' || t, 'select'), has_table_privilege(role_, 'private.' || t, 'insert'),
          has_table_privilege(role_, 'private.' || t, 'update'), has_table_privilege(role_, 'private.' || t, 'delete')), 'f f f f');
      perform pg_temp.want(t || ': ' || role_ || ' cannot read it', pg_temp.as_user(o, 'select * from private.' || t, role_), '42501');
    end loop;
  end loop;
  -- The hub functions run as service_role.
  declare
    ws uuid := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
    j uuid := pg_temp.person('svc');
    m uuid := pg_temp.person('svc2');
    gen uuid; l jsonb; got text;
  begin
    select id into gen from public.channels where workspace_id = ws and name = 'general';
    set local role service_role;
    got := pg_temp.outcome(format('select public.hub_workspace_invite_create(%L, %L, ''member'', array[%L]::uuid[], 5, 1)', o, ws, gen));
    l := public.hub_workspace_invite_create(o, ws, 'member', array[gen], 5, 1);
    got := concat_ws(' ', got,
      public.hub_workspace_invite_look(j, l->>'token')->>'status',
      public.hub_workspace_invite_accept(j, l->>'token')->>'status',
      pg_temp.outcome(format('select public.hub_workspace_invite_list(%L, %L)', o, ws)),
      pg_temp.outcome(format('select public.hub_set_member_channels(%L, %L, %L, ''{}'')', o, ws, j)),
      pg_temp.outcome(format('select public.hub_set_member_role(%L, %L, %L, ''admin'')', o, ws, j)),
      pg_temp.outcome(format('select public.hub_remove_member(%L, %L, %L)', o, ws, j)),
      pg_temp.outcome(format('select public.hub_workspace_invite_revoke(%L, %L)', o, l->>'id')),
      pg_temp.outcome(format('select public.hub_own_workspace(%L)', m)));
    reset role;
    perform pg_temp.want('service_role can run them', got, 'ok ok ok ok ok ok ok ok ok');
  end;
end $test$;

-- 12. The bots of someone who loses their role or a channel ------------------------------
do $test$
declare
  o uuid := pg_temp.person('boss'); ad uuid := pg_temp.person('helper'); ad2 uuid := pg_temp.person('helper2');
  ws uuid; c1 uuid; c2 uuid; code text;
begin
  ws := pg_temp.ws(o);
  c1 := pg_temp.chan(ws, 'one', o); c2 := pg_temp.chan(ws, 'two', o);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, ad, 'admin'), (ws, ad2, 'admin');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, c1, 'human', ad, 'post') on conflict do nothing;
  perform public.hub_pair_token(public.hub_connect_create(ad, ws, 'helperbot', 'helperbot', array[c1, c2], '[]')->>'connect_code');
  perform pg_temp.want('an admin''s bot is where they put it', pg_temp.bot_in(ws, 'helperbot'), 'one two');
  perform public.hub_set_member_role(o, ws, ad, 'member');
  perform pg_temp.want('made member: the bot stays only where its owner is', pg_temp.bot_in(ws, 'helperbot'), 'one');
  perform public.hub_set_member_channels(o, ws, ad, '{}');
  perform pg_temp.want('taken out of the channel: so is the bot', pg_temp.bot_in(ws, 'helperbot'), null);

  perform pg_temp.want('someone else cannot connect to the bot''s handle', pg_temp.outcome(format(
    'select public.hub_pair_token(public.hub_connect_create(%L, %L, ''helperbot'', ''helperbot'', array[%L]::uuid[], ''[]'')->>''connect_code'')', ad2, ws, c1)), '55000');

  perform pg_temp.want('the built-in bot is of whoever made the workspace', (select (created_by = o)::text from public.agents where workspace_id = ws and handle = 'echo'), 'true');
  perform public.hub_revoke_connector(o, (select c.id from public.connectors c join public.agents a on a.id = c.agent_id where a.workspace_id = ws and a.handle = 'echo'), 'user_revoked');
  perform public.hub_pair_token(public.hub_connect_create(o, ws, 'echo', 'echo', array[c1], '[]')->>'connect_code');
  perform pg_temp.want('the owner''s own computer goes by @echo now: an admin cannot add the built-in one over it',
    pg_temp.outcome(format('select public.hub_enable_hosted_echo(%L, %L, array[%L]::uuid[])', ad2, ws, c1)), '55000');
  perform pg_temp.want('... and it stays the owner''s', (select (created_by = o)::text from public.agents where workspace_id = ws and handle = 'echo'), 'true');
  perform public.hub_revoke_connector(o, (select c.id from public.connectors c join public.agents a on a.id = c.agent_id where a.workspace_id = ws and a.handle = 'echo' and c.status <> 'revoked'), 'user_revoked');
  perform public.hub_enable_hosted_echo(ad2, ws, array[c1]);
  perform pg_temp.want('added again by an admin, it is theirs', (select (created_by = ad2)::text from public.agents where workspace_id = ws and handle = 'echo'), 'true');
end $test$;

do $final$
declare
  total int; bad text;
begin
  select count(*), string_agg(n || '. ' || name || ' (' || detail || ')', E'\n' order by n) filter (where not ok) into total, bad from results;
  if bad is not null then
    raise exception E'workspace_invites: % of % checks FAILED:\n%', (select count(*) from results where not ok), total, bad;
  end if;
  raise notice 'workspace_invites: all % checks passed', total;
end $final$;
rollback;
