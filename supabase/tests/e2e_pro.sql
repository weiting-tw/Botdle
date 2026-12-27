-- 🔒 channels and plans (20261227070000_e2e_pro): who may open one, who may be let into one, and that a plan
-- that ends locks nobody out. Run as the database owner on a scratch database that has every migration applied
-- (e.g. `supabase start`); everything is rolled back. Runs every check, then raises if any failed. Keys, locks and
-- signatures here are made up, as in e2e_channels.sql.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
declare
  n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok ' || n;
exception when others then
  return sqlstate || ' ' || split_part(sqlerrm, ':', 1);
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
create function pg_temp.as_service(p_sql text) returns text language plpgsql as $$
declare
  r text;
begin
  set local role service_role;
  r := pg_temp.outcome(p_sql);
  reset role;
  return r;
end;
$$;
create function pg_temp.b64(p text) returns text language sql as $$
  select translate(encode(convert_to(p, 'UTF8'), 'base64'), E'+/=\n', '-_');
$$;
-- Stand-ins that have the right shape: a public key, and n random characters.
create function pg_temp.pk() returns text language sql as $$
  select translate(encode('\x04'::bytea || sha256(gen_random_uuid()::text::bytea) || sha256(gen_random_uuid()::text::bytea), 'base64'), E'+/=\n', '-_');
$$;
create function pg_temp.rnd(n int) returns text language sql as $$
  select left(repeat(replace(gen_random_uuid()::text, '-', 'A'), n / 36 + 1), n);
$$;
create temp table keys (id uuid, device uuid, enc text, sig text, identity uuid);
create function pg_temp.backup(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('v', 1, 'user', p_user, 'salt', pg_temp.rnd(22), 'n', pg_temp.rnd(16), 'ct', pg_temp.rnd(600));
$$;
create function pg_temp.set_identity(p_user uuid, p_replaces uuid default null, p_client text default null) returns text language plpgsql as $$
declare
  k record;
  r text;
begin
  select pg_temp.pk() as enc, pg_temp.pk() as sig into k;
  r := pg_temp.as_user(p_user, format('select public.e2e_set_identity(%L, %L, %L, %L)', k.enc, k.sig, pg_temp.backup(p_user), p_replaces), p_client);
  if r = 'ok 1' then
    delete from keys where id = p_user;
    insert into keys select p_user, null, k.enc, k.sig, i.id from public.e2e_identities i where i.enc = k.enc;
  end if;
  return r;
end;
$$;
-- An upload; p_managers and p_people by id, p_bots by device. p_edit changes the header, p_top the upload.
create function pg_temp.roster(p_ch uuid, p_epoch int, p_issuer uuid, p_managers uuid[], p_people uuid[] default '{}', p_bots uuid[] default '{}',
                               p_edit jsonb default '{}', p_top jsonb default '{}') returns jsonb language sql as $$
  with m as (
    select id::text as ref, json_build_object('id', id, 'kind', 'person', 'device', null, 'enc', enc, 'sig', sig, 'manage', id = any (p_managers)) as j
      from keys where id = any (p_managers || p_people)
    union all
    select id || '/' || device, json_build_object('id', id, 'kind', 'bot', 'device', device, 'enc', enc, 'sig', sig, 'manage', false)
      from keys where device = any (p_bots))
  select jsonb_build_object(
    'h', pg_temp.b64((jsonb_build_object('v', 1, 'channel', p_ch, 'epoch', p_epoch,
           'prev', (select g.hash from public.e2e_grants g where g.channel_id = p_ch and g.epoch = p_epoch - 1), 'key_id', pg_temp.rnd(43),
           'roster', (select jsonb_agg(j::jsonb order by ref collate "C") from m), 'issuer', p_issuer) || p_edit)::text),
    's', pg_temp.rnd(86),
    'wraps', (select jsonb_object_agg(ref, pg_temp.rnd(151)) from m)) || p_top;
$$;
create function pg_temp.envelope(p_ch uuid, p_sender uuid, p_device uuid default null, p_mentions uuid[] default '{}', p_edit jsonb default '{}', p_top jsonb default '{}')
returns jsonb language sql as $$
  select jsonb_build_object('h', pg_temp.b64((jsonb_build_object('v', 1, 'channel', p_ch, 'epoch', c.epoch, 'grant', c.grant_hash,
      'id', gen_random_uuid(), 'sender', p_sender, 'device', p_device, 'type', 'text', 'reply_to', null, 'mentions', to_jsonb(p_mentions),
      'due_at', null, 'reassigns', null, 'sent_at', '2026-12-25T01:02:03.456Z') || p_edit)::text),
    'n', pg_temp.rnd(16), 'ct', pg_temp.rnd(363), 's', pg_temp.rnd(86)) || p_top
    from (select 1) x left join public.e2e_channels c on c.channel_id = p_ch;
$$;
create function pg_temp.post(p_user uuid, p_ch uuid, p_e2e jsonb, p_body text default '', p_more text default '', p_values text default '') returns text language sql as $$
  select pg_temp.as_user(p_user, format('insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, e2e%s) select workspace_id, id, ''human'', %L, %L, %L%s from (select %L::uuid as id, %L::uuid as workspace_id) c',
    p_more, p_user, p_body, p_e2e, p_values, p_ch, (select workspace_id from public.channels where id = p_ch)));
$$;
create function pg_temp.head(p jsonb) returns jsonb language sql as $$
  select convert_from(private.e2e_bytes(p->>'h'), 'UTF8')::jsonb;
$$;

create function pg_temp.head_id(p jsonb) returns uuid language sql as $$ select (pg_temp.head(p)->>'id')::uuid; $$;
create temp table results (n int generated always as identity, name text, ok boolean, got text);
create function pg_temp.same(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, p_got is not distinct from p_want, p_got);
$$;
create function pg_temp.may(p_user uuid) returns text language plpgsql as $$
declare
  r jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := public.e2e_access();
  if public.e2e_enabled() is distinct from (r->>'keys')::boolean then r := '"e2e_enabled says something else"'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return concat_ws(' ', case when (r->>'open')::boolean then 'open' end, case when (r->>'keys')::boolean then 'keys' end, coalesce(r->>'plan', 'none'));
end;
$$;
create function pg_temp.create_channel(p_user uuid, p_ws uuid, p_ch uuid, p_upload jsonb) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select public.e2e_create_channel(%L, %L, %L, %L)', p_ws, p_ch, 'vault-' || p_ch, p_upload));
$$;
create function pg_temp.grant_(p_user uuid, p_ch uuid, p_upload jsonb) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select public.e2e_grant(%L, %L)', p_ch, p_upload));
$$;
create function pg_temp.members(p_ch uuid) returns int language sql as $$
  select count(*)::int from public.channel_members where channel_id = p_ch;
$$;
-- Whom the page is told can be let in: names out of p_names, or the error.
create function pg_temp.joinable(p_user uuid, p_ch uuid, p_names jsonb) returns text language plpgsql as $$
declare
  ids uuid[];
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  ids := public.e2e_joinable(p_ch);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return (select string_agg(coalesce(n.key, 'somebody else'), ',' order by n.key) from unnest(ids) i left join jsonb_each_text(p_names) n on n.value = i::text);
end;
$$;
-- Is that what e2e_grant does? Tries the next roster with each person of the workspace, one at a time, and takes it back.
create function pg_temp.taken(p_user uuid, p_ch uuid, p_names jsonb) returns text language plpgsql as $$
declare
  who record;
  r text;
  yes text[] := '{}';
  next_ int := (select epoch + 1 from public.e2e_channels where channel_id = p_ch);
begin
  for who in select n.key, n.value::uuid as id from jsonb_each_text(p_names) n join keys k on k.id = n.value::uuid order by n.key loop
    begin
      r := pg_temp.grant_(p_user, p_ch, pg_temp.roster(p_ch, next_, p_user, array[p_user], array[who.id]));
      raise exception 'undo' using errcode = 'P0099';
    exception when sqlstate 'P0099' then
      null;
    end;
    if r = 'ok 1' then yes := yes || who.key; elsif r <> '55000 e2e_member' then return who.key || ': ' || r; end if;
  end loop;
  return array_to_string(yes, ',');
end;
$$;
create function pg_temp.renew(p_user uuid) returns text language sql as $$
  select pg_temp.set_identity(p_user, (select identity from keys where id = p_user));
$$;

do $test$
declare
  -- By how they come to have it: a plan of their own, one that ends, the gift, a code for a trial, the list; and two that don't.
  pro uuid := gen_random_uuid(); ends uuid := gen_random_uuid(); gift uuid := gen_random_uuid(); trial uuid := gen_random_uuid();
  listed uuid := gen_random_uuid(); free uuid := gen_random_uuid(); free2 uuid := gen_random_uuid(); alone uuid := gen_random_uuid();
  ws uuid; ws_alone uuid; gen uuid; ch uuid := gen_random_uuid(); ch2 uuid := gen_random_uuid(); ch3 uuid := gen_random_uuid(); x uuid := gen_random_uuid();
  bot uuid; dev uuid := gen_random_uuid(); dev2 uuid := gen_random_uuid(); t text; t2 text; up jsonb; up2 jsonb; e jsonb; r jsonb; p uuid; who text; n int; names jsonb; ch4 uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at)
  select i, i || '@example.test', 'authenticated', 'authenticated', case when i = gift then now() - interval '9 days' else now() end, now()
    from unnest(array[pro, ends, gift, trial, listed, free, free2, alone]) i;
  ws := (public.hub_bootstrap(pro)->'workspace'->>'id')::uuid;
  ws_alone := (public.hub_bootstrap(alone)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role) select ws, i, case when i = ends then 'admin' else 'member' end::public.workspace_role from unnest(array[ends, gift, trial, listed, free, free2]) i;

  -- 1. Who may open one
  perform pg_temp.same('limits are off, and nothing here depends on it', (select enforce from private.plan_settings)::text, 'false');
  perform pg_temp.same('a new account may not, and is told which plan has them', pg_temp.may(alone), 'Pro');
  perform pg_temp.same('Free has none, Pro has', (select string_agg(id, ',') from private.plans where e2e_channels), 'pro');
  insert into private.account_plans (user_id, plan_id, expires_at) values (pro, 'pro', null), (ends, 'pro', now() + interval '1 day');
  insert into private.e2e_people (user_id) values (listed);
  perform pg_temp.same('Pro may', pg_temp.may(pro), 'open keys Pro');
  perform pg_temp.same('Pro with an end may until then', pg_temp.may(ends), 'open keys Pro');
  perform pg_temp.same('who is on the list may, on Free', pg_temp.may(listed) || ' ' || (private.account_plan(listed)).id, 'open keys Pro free');
  insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at) values (private.hub_sha256(private.hub_norm_code('TESTCODE1234')), 'TEST', 'trial', 1, now() + interval '1 day');
  perform pg_temp.same('before a code', pg_temp.may(trial), 'Pro');
  r := public.hub_invite_redeem(trial, 'TESTCODE1234');
  perform pg_temp.same('a trial from a code counts as Pro', (r->>'status') || ' ' || pg_temp.may(trial), 'ok open keys Pro');
  -- the gift, for who signed up before the day charging starts
  perform pg_temp.same('no gift while no day is set', pg_temp.may(gift), 'Pro');
  update private.plan_settings set charging_from = now() + interval '1 day';
  perform pg_temp.same('nor before that day', pg_temp.may(gift), 'Pro');
  update private.plan_settings set charging_from = now() - interval '1 day';
  perform pg_temp.same('from that day on the gift counts as Pro', pg_temp.may(gift), 'open keys Pro');
  perform pg_temp.same('but who signed up since has none', pg_temp.may(free), 'Pro');
  update private.plan_settings set enforce = true;
  perform pg_temp.same('the same with limits on', concat_ws(',', pg_temp.may(pro), pg_temp.may(listed), pg_temp.may(free)), 'open keys Pro,open keys Pro,Pro');
  r := public.hub_plan_status(free);
  perform pg_temp.same('the list of plans says which has them', (select string_agg(q->>'id' || ' ' || (q->>'e2e_channels'), ',' order by q->>'id') from jsonb_array_elements(r->'plans') q), 'free false,pro true');
  update private.plan_settings set enforce = false;
  -- it is a column of its own
  update private.plans set own_icon = true where id = 'free';
  perform pg_temp.same('pictures for bots don''t bring it', pg_temp.may(free), 'Pro');
  update private.plans set own_icon = false where id = 'free';
  insert into private.plans (id, name, price_month, connection_units, bot_messages_per_month, e2e_channels) values ('mini', 'Mini', 2, 1, 1, true);
  perform pg_temp.same('the cheapest plan that has them is named', pg_temp.may(free), 'Mini');
  update private.plans set e2e_channels = false;
  perform pg_temp.same('or none; the list goes on', pg_temp.may(free) || ',' || pg_temp.may(pro) || ',' || pg_temp.may(listed), 'none,none,open keys none');
  update private.plans set e2e_channels = true where id = 'pro';
  perform pg_temp.same('nobody asks for another, or without signing in', pg_temp.as_user(free, format('select private.e2e_may_open(%L)', pro)) || pg_temp.as_user(free, format('select private.e2e_may_have_keys(%L)', pro))
    || pg_temp.as_user(pro, 'select public.e2e_access()', 'client') || has_function_privilege('anon', 'public.e2e_access()', 'execute')::text,
    '42501 permission denied for function e2e_may_open42501 permission denied for function e2e_may_have_keys42501 sign in on the web pagefalse');

  -- 2. Without it the database refuses, not the page
  perform pg_temp.same('no keys', pg_temp.set_identity(alone), '42501 e2e_plan');
  foreach p in array array[pro, ends, gift, trial, listed] loop
    perform pg_temp.same('keys', pg_temp.set_identity(p), 'ok 1');
  end loop;
  up := pg_temp.roster(ch, 1, pro, array[pro]);
  perform pg_temp.same('no channel', pg_temp.create_channel(free, ws, ch, up) || ' ' || (select count(*) from public.channels where id = ch), '42501 e2e_plan 0');
  foreach p in array array[free, pro] loop
    perform pg_temp.same('nor by hand, for nobody', pg_temp.as_user(p, format('insert into public.channels (workspace_id, name, visibility, created_by, e2e) values (%L, ''fake'', ''private'', %L, true)', ws, p)), '42501 e2e_create');
  end loop;
  insert into public.channels (id, workspace_id, name, visibility, created_by) values (x, ws_alone, 'plain', 'private', alone);
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws_alone, x, 'human', alone, 'admin') on conflict do nothing;
  insert into keys values (alone, null, pg_temp.pk(), pg_temp.pk());
  perform pg_temp.same('nor out of a channel one manages', (pg_temp.as_user(alone, format('update public.channels set e2e = true where id = %L', x)) like '42501%')::text || pg_temp.grant_(alone, x, pg_temp.roster(x, 1, alone, array[alone]))
    || pg_temp.grant_(alone, gen_random_uuid(), pg_temp.roster(x, 1, alone, array[alone])) || (select e2e from public.channels where id = x),
    'true42501 only who manages this channel changes its roster42501 only who manages this channel changes its rosterfalse');
  perform pg_temp.same('nor by writing the roster', (select string_agg(left(pg_temp.as_user(alone, format('insert into public.%I default values', q)), 5), ',') from unnest(array['e2e_grants', 'e2e_channels', 'e2e_roster', 'e2e_identities']) q), '42501,42501,42501,42501');
  delete from keys where id = alone;
  perform pg_temp.same('nor onto the list or a plan', (select string_agg(left(pg_temp.as_user(alone, q), 5), ',') from unnest(array[format('insert into private.e2e_people values (%L)', alone),
    format('insert into private.account_plans (user_id, plan_id) values (%L, ''pro'')', alone), 'update private.plans set e2e_channels = true', 'update private.plan_settings set e2e_guests = true']) q), '42501,42501,42501,42501');
  foreach p in array array[ends, gift, trial, listed] loop
    perform pg_temp.same('who may opens one', pg_temp.create_channel(p, ws, x2.id, pg_temp.roster(x2.id, 1, p, array[p])), 'ok 1') from (select gen_random_uuid() as id) x2;
  end loop;
  -- only now has another workspace a 🔒 channel; not the one of alone
  perform pg_temp.same('and nobody elsewhere gets keys by that', pg_temp.may(alone) || ' ' || pg_temp.set_identity(alone), 'Pro 42501 e2e_plan');

  -- 5. On Free, in a workspace that has one: neither keys nor a way in
  perform pg_temp.same('guests are not let in, as it comes', (select e2e_guests from private.plan_settings)::text, 'false');
  perform pg_temp.same('so no keys either', pg_temp.may(free) || ' ' || pg_temp.set_identity(free), 'Pro 42501 e2e_plan');
  update private.plan_settings set e2e_guests = true;
  perform pg_temp.same('while they are let in: keys, but not to open one', pg_temp.may(free), 'keys Pro');
  perform pg_temp.same('but not in a workspace that has none', pg_temp.may(alone) || ' ' || pg_temp.set_identity(alone), 'Pro 42501 e2e_plan');
  perform pg_temp.same('keys on Free', pg_temp.set_identity(free) || pg_temp.set_identity(free2), 'ok 1ok 1');
  perform pg_temp.same('with keys, still none to open', pg_temp.create_channel(free, ws, ch, pg_temp.roster(ch, 1, free, array[free])), '42501 e2e_plan');

  -- The channel for the rest: managed by three whose plan will end, a guest in it, and a bot of one of them
  t := public.hub_pair_token(public.hub_connect_create(ends, ws, 'keybot', null, '{}', '[]')->>'connect_code')->>'token';
  select id into bot from public.agents where workspace_id = ws and handle = 'keybot';
  insert into keys values (bot, dev, pg_temp.pk(), pg_temp.pk());
  perform public.hub_register(t, 'botdle-py/0.17.0', '["e2e"]', true, false);
  perform pg_temp.same('a bot of someone on Pro', pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev, k.enc, k.sig)), 'ok 1') from keys k where k.device = dev;
  update private.plan_settings set e2e_guests = false;
  up := pg_temp.roster(ch, 1, ends, array[ends, listed, gift], array[free, trial], array[dev]);
  perform pg_temp.same('on Free, also with keys from before: not into the first roster', pg_temp.create_channel(ends, ws, ch, up) || ' ' || (select count(*) from public.channels where id = ch), '55000 e2e_member 0');
  up2 := pg_temp.roster(ch, 1, ends, array[ends, listed, gift], array[trial], array[dev]);
  perform pg_temp.same('on Pro, by a gift or a trial, or on the list: into it', pg_temp.create_channel(ends, ws, ch, up2), 'ok 1');
  perform pg_temp.same('nor added later', pg_temp.grant_(ends, ch, pg_temp.roster(ch, 2, ends, array[ends, listed, gift], array[trial, free], array[dev])) || ' ' || pg_temp.members(ch), '55000 e2e_member 5');
  names := jsonb_build_object('ends', ends, 'free', free, 'free2', free2, 'gift', gift, 'listed', listed, 'pro', pro, 'trial', trial);
  perform pg_temp.same('who can be added is told before', pg_temp.joinable(ends, ch, names), 'ends,gift,listed,pro,trial');
  perform pg_temp.same('and just those are taken', pg_temp.taken(ends, ch, names), 'ends,gift,listed,pro,trial');
  perform pg_temp.same('told to another who manages it', pg_temp.joinable(gift, ch, names), 'ends,gift,listed,pro,trial');
  perform pg_temp.same('not to a member who does not, somebody outside the channel, outside the workspace, or an AI assistant',
    concat_ws(',', pg_temp.as_user(trial, q), pg_temp.as_user(pro, q), pg_temp.as_user(free, q), pg_temp.as_user(alone, q), pg_temp.as_user(ends, q, 'client')),
    repeat('42501 only who manages this channel changes its roster,', 4) || '42501 sign in on the web page') from (select format('select public.e2e_joinable(%L)', ch) as q) x;
  -- Both the members and the signed roster have to say so, as for e2e_grant. The triggers keep them alike: past them here.
  set local session_replication_role = replica;
  update public.channel_members set permission = 'admin' where channel_id = ch and user_id = trial;
  update public.channel_members set permission = 'post' where channel_id = ch and user_id = gift;
  reset session_replication_role;
  perform pg_temp.same('nor to who manages it by the members only, or by the roster only', concat_ws(',', pg_temp.as_user(trial, format('select public.e2e_joinable(%L)', ch)), pg_temp.grant_(trial, ch, pg_temp.roster(ch, 2, trial, array[trial])),
    pg_temp.as_user(gift, format('select public.e2e_joinable(%L)', ch)), pg_temp.grant_(gift, ch, pg_temp.roster(ch, 2, gift, array[gift]))),
    repeat('42501 only who manages this channel changes its roster,', 3) || '42501 only who manages this channel changes its roster');
  set local session_replication_role = replica;
  update public.channel_members set permission = 'post' where channel_id = ch and user_id = trial;
  update public.channel_members set permission = 'admin' where channel_id = ch and user_id = gift;
  reset session_replication_role;
  -- In another workspace now, and still in both of those. Leaving takes a person out of the channels too: past that here.
  set local session_replication_role = replica;
  update public.workspace_members set workspace_id = ws_alone where workspace_id = ws and user_id = gift;
  reset session_replication_role;
  perform pg_temp.same('nor to who manages it but left the workspace', concat_ws(',', pg_temp.as_user(gift, format('select public.e2e_joinable(%L)', ch)), pg_temp.grant_(gift, ch, pg_temp.roster(ch, 2, gift, array[ends, gift]))),
    '42501 only who manages this channel changes its roster,42501 only who manages this channel changes its roster');
  perform pg_temp.same('who left the workspace can not be added, also when the roster still names them', pg_temp.joinable(ends, ch, names) || ' ' || pg_temp.taken(ends, ch, names), 'ends,listed,pro,trial ends,listed,pro,trial');
  set local session_replication_role = replica;
  update public.workspace_members set workspace_id = ws where workspace_id = ws_alone and user_id = gift;
  reset session_replication_role;
  perform pg_temp.same('nor about a normal channel or one that is not there', pg_temp.as_user(alone, format('select public.e2e_joinable(%L)', x)) || pg_temp.as_user(ends, format('select public.e2e_joinable(%L)', gen_random_uuid())),
    repeat('42501 only who manages this channel changes its roster', 2));
  perform pg_temp.same('nor without signing in, and the rule itself to nobody', has_function_privilege('anon', 'public.e2e_joinable(uuid)', 'execute')::text || has_function_privilege('authenticated', 'private.e2e_may_join(uuid, uuid)', 'execute'), 'falsefalse');
  perform pg_temp.same('who is on Pro is added', pg_temp.grant_(ends, ch, pg_temp.roster(ch, 2, ends, array[ends, listed, gift], array[trial, pro], array[dev])) || ' ' || pg_temp.members(ch), 'ok 1 6');
  update private.plan_settings set e2e_guests = true;
  perform pg_temp.same('guests let in: told and taken, everybody', pg_temp.joinable(ends, ch, names) || ' ' || pg_temp.taken(ends, ch, names), 'ends,free,free2,gift,listed,pro,trial ends,free,free2,gift,listed,pro,trial');
  perform pg_temp.same('guests let in: added', pg_temp.grant_(ends, ch, pg_temp.roster(ch, 3, ends, array[ends, listed, gift], array[trial, pro, free], array[dev])) || ' ' || pg_temp.members(ch), 'ok 1 7');
  e := pg_temp.envelope(ch, pro);
  perform pg_temp.post(pro, ch, e);
  perform pg_temp.same('and reads and posts', pg_temp.as_user(free, format('select 1 from public.messages where id = %L and e2e is not null', pg_temp.head_id(e))) || pg_temp.as_user(free, format('select w from public.e2e_roster where channel_id = %L and epoch = 3', ch))
    || pg_temp.post(free, ch, pg_temp.envelope(ch, free)), 'ok 1ok 1ok 1');
  perform pg_temp.same('and still opens none', pg_temp.may(free) || ' ' || pg_temp.create_channel(free, ws, ch2, pg_temp.roster(ch2, 1, free, array[free])), 'keys Pro 42501 e2e_plan');

  -- 3. Sent again after the answer was lost, with the plan ended in between
  up := pg_temp.roster(ch2, 1, ends, array[ends]);
  perform pg_temp.same('opened just before the end', pg_temp.create_channel(ends, ws, ch2, up), 'ok 1');

  -- 4. All of it ends at once: the plan, the trial, the gift, the place on the list; and no new guests
  update private.account_plans set expires_at = now() where user_id in (ends, trial);
  update private.plan_settings set charging_from = now() - make_interval(days => gift_days), e2e_guests = false;
  delete from private.e2e_people where user_id = listed;
  perform pg_temp.same('sent again: the same answer', pg_temp.create_channel(ends, ws, ch2, up) || ' ' || (select count(*) from public.e2e_grants where channel_id = ch2), 'ok 1 1');
  perform pg_temp.same('which opens no other one', pg_temp.create_channel(ends, ws, ch3, up) || pg_temp.create_channel(ends, ws, ch3, pg_temp.roster(ch3, 1, ends, array[ends])) || pg_temp.create_channel(ends, ws_alone, ch2, up)
    || pg_temp.create_channel(free, ws, ch2, up) || ' ' || (select count(*) from public.channels where id = ch3), '42501 e2e_plan42501 e2e_plan42501 not a member of this workspace42501 e2e_plan 0');
  perform pg_temp.same('nor replaces the first roster', pg_temp.create_channel(ends, ws, ch2, pg_temp.roster(ch2, 1, ends, array[ends])) || ' ' || (select h = up->>'h' from public.e2e_grants where channel_id = ch2), '55000 e2e_epoch true');
  perform pg_temp.same('who is in it stays on the list of who can be', pg_temp.joinable(ends, ch, names) || ' ' || pg_temp.taken(ends, ch, names), 'ends,free,gift,listed,pro,trial ends,free,gift,listed,pro,trial');
  -- in another channel they are new
  perform pg_temp.same('somebody on Pro opens another', pg_temp.create_channel(pro, ws, ch4, pg_temp.roster(ch4, 1, pro, array[pro])), 'ok 1');
  perform pg_temp.same('whose plan ended is not let into that one', pg_temp.joinable(pro, ch4, names) || ' ' || pg_temp.taken(pro, ch4, names), 'pro pro');
  n := 3;
  for p, who in select * from (values (ends, 'the plan ended'), (trial, 'the trial ended'), (gift, 'the gift ended'), (listed, 'off the list'), (free, 'a guest from before')) v (i, w) loop
    perform pg_temp.same(who || ': opens none, keeps keys', pg_temp.may(p) || ' ' || pg_temp.create_channel(p, ws, ch3, pg_temp.roster(ch3, 1, p, array[p])), 'keys Pro 42501 e2e_plan');
    perform pg_temp.same(who || ': reads', pg_temp.as_user(p, format('select 1 from public.messages where id = %L and e2e is not null', pg_temp.head_id(e))) || pg_temp.as_user(p, format('select w from public.e2e_roster where channel_id = %L and epoch = 3', ch)) || pg_temp.as_user(p, format('select 1 from public.e2e_grants where channel_id = %L and epoch = 1', ch)), 'ok 1ok 1ok 1');
    perform pg_temp.same(who || ': posts', pg_temp.post(p, ch, pg_temp.envelope(ch, p)), 'ok 1');
    perform pg_temp.same(who || ': another recovery code', pg_temp.as_user(p, format('select public.e2e_add_backup(%L, %L)', (select identity from keys where id = p), pg_temp.backup(p))) || pg_temp.as_user(p, 'select 1 from public.e2e_backups'), 'ok 1ok 2');
    perform pg_temp.same(who || ': saves what was checked', pg_temp.as_user(p, format('select public.e2e_save_state(1, %L)', jsonb_build_object('v', 1, 'sealed', pg_temp.rnd(300), 's', pg_temp.rnd(86)))), 'ok 1');
    -- Lost the keys: new ones, and somebody who manages the channel gives them its key again
    perform pg_temp.same(who || ': new keys', pg_temp.renew(p), 'ok 1');
    n := n + 1;
    perform pg_temp.same(who || ': back in with them', pg_temp.grant_(ends, ch, pg_temp.roster(ch, n, ends, array[ends, listed, gift], array[trial, pro, free], array[dev])) || pg_temp.post(p, ch, pg_temp.envelope(ch, p)) || ' ' || pg_temp.members(ch), 'ok 1ok 1 7');
    perform pg_temp.same(who || ': older keys for them', pg_temp.as_user(ends, format('select public.e2e_add_history(%L, 1, %L)', ch, jsonb_build_object('v', 1, 'grant', (select hash from public.e2e_grants where channel_id = ch and epoch = 1), 'to', p, 'issuer', ends, 'w', pg_temp.rnd(151), 's', pg_temp.rnd(86)))), 'ok 1');
  end loop;
  -- the next roster by each who manages it, with all of them in it
  foreach p in array array[ends, gift, listed] loop
    n := n + 1;
    perform pg_temp.same('who manages it changes the key', pg_temp.grant_(p, ch, pg_temp.roster(ch, n, p, array[ends, listed, gift], array[trial, pro, free], array[dev])) || ' ' || pg_temp.members(ch), 'ok 1 7');
  end loop;
  -- somebody on Pro changes it, once they manage it
  n := n + 1; perform pg_temp.grant_(ends, ch, pg_temp.roster(ch, n, ends, array[ends, listed, gift, pro], array[trial, free], array[dev]));
  n := n + 1; perform pg_temp.same('and somebody on Pro, with those in it whose plan ended', pg_temp.grant_(pro, ch, pg_temp.roster(ch, n, pro, array[ends, listed, gift, pro], array[trial, free], array[dev])) || ' ' || pg_temp.members(ch), 'ok 1 7');

  -- their bot: on a new computer, and when its owner never had keys
  perform pg_temp.same('their bot: other keys on the same computer', pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev2, pg_temp.pk(), pg_temp.pk())), 'ok 1');
  delete from public.e2e_identities where user_id = ends and retired_at is not null;
  update public.agents set created_by = alone where id = bot; -- its maker left: it counts for the owner of the workspace
  update private.account_plans set expires_at = now() where user_id = pro;
  delete from public.e2e_identities where user_id = pro;
  update keys set enc = pg_temp.pk(), sig = pg_temp.pk() where device = dev;
  perform pg_temp.same('its owner may have no keys', private.bot_owner(bot)::text || private.e2e_may_have_keys(private.bot_owner(bot)), pro::text || 'false');
  perform pg_temp.same('the bot still registers', pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev, k.enc, k.sig)), 'ok 1') from keys k where k.device = dev;
  n := n + 1; perform pg_temp.same('and is let in again', pg_temp.grant_(ends, ch, pg_temp.roster(ch, n, ends, array[ends, listed, gift], array[trial, free], array[dev])) || ' ' || pg_temp.members(ch), 'ok 1 6');
  -- Managed it in an earlier roster, and the members still say so: past the triggers again.
  set local session_replication_role = replica;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, ch, 'human', pro, 'admin');
  reset session_replication_role;
  perform pg_temp.same('who managed it before is told nothing and changes nothing', concat_ws(',', pg_temp.as_user(pro, format('select public.e2e_joinable(%L)', ch)), pg_temp.grant_(pro, ch, pg_temp.roster(ch, n + 1, pro, array[ends]))),
    '42501 only who manages this channel changes its roster,42501 only who manages this channel changes its roster');
  set local session_replication_role = replica;
  delete from public.channel_members where channel_id = ch and user_id = pro;
  reset session_replication_role;
  perform pg_temp.same('with a lock of its own', pg_temp.as_service(format('select 1 from (select public.hub_e2e_grants(%L, %L, %s) as g) x where g->''grants''->0->>''w'' is not null', t, ch, n - 1)), 'ok 1');
  t2 := public.hub_pair_token(public.hub_connect_create(pro, ws, 'newbot', null, '{}', '[]')->>'connect_code')->>'token';
  perform public.hub_register(t2, 'botdle-py/0.17.0', '["e2e"]', true, false);
  perform pg_temp.same('a new bot of theirs does not', pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t2, gen_random_uuid(), pg_temp.pk(), pg_temp.pk())), '42501 e2e_off');
  update private.plan_settings set e2e_guests = true;
  perform pg_temp.same('unless guests are let in', pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t2, gen_random_uuid(), pg_temp.pk(), pg_temp.pk())), 'ok 1');
  update private.plan_settings set e2e_guests = false;

  -- taking people out: the next roster without them, or at once
  n := n + 1; perform pg_temp.same('takes someone out', pg_temp.grant_(listed, ch, pg_temp.roster(ch, n, listed, array[ends, listed, gift], array[free])) || ' ' || pg_temp.members(ch) || ' ' || left(pg_temp.post(trial, ch, pg_temp.envelope(ch, trial)), 5), 'ok 1 4 42501');
  perform pg_temp.same('who is out is new again: not without a plan', pg_temp.grant_(ends, ch, pg_temp.roster(ch, n + 1, ends, array[ends, listed, gift], array[free, trial])), '55000 e2e_member');
  perform pg_temp.same('at once, on the server', pg_temp.as_user(gift, format('delete from public.channel_members where channel_id = %L and user_id = %L', ch, free)) || ' ' || pg_temp.members(ch), 'ok 1 3');
  perform pg_temp.same('nobody new on Free', pg_temp.grant_(ends, ch, pg_temp.roster(ch, n + 1, ends, array[ends, listed, gift], array[free2])), '55000 e2e_member');
  -- and the other way: with the plan back they open one
  update private.account_plans set expires_at = null where user_id = ends;
  perform pg_temp.same('back on Pro', pg_temp.create_channel(ends, ws, ch3, pg_temp.roster(ch3, 1, ends, array[ends])), 'ok 1');
  perform pg_temp.same('limits are still off', (select enforce from private.plan_settings)::text, 'false');
end;
$test$;

do $$
begin
  if exists (select 1 from results where ok is not true) then
    raise exception E'% of % failed:\n%', (select count(*) from results where ok is not true), (select count(*) from results),
      (select string_agg(name || ': ' || coalesce(got, 'null'), E'\n' order by n) from results where ok is not true);
  end if;
  raise notice 'all % checks passed', (select count(*) from results);
end;
$$;
rollback;
