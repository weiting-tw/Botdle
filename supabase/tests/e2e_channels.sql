-- Checks for the e2e_channels migration. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything is rolled
-- back. Runs every check, then raises if any failed. Keys, locks and signatures here are
-- made up: the server can't tell, and tests/e2e covers the real ones.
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

do $test$
declare
  u uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); u3 uuid := gen_random_uuid(); out_ uuid := gen_random_uuid();
  ws uuid; gen uuid; ch uuid := gen_random_uuid(); ch2 uuid := gen_random_uuid(); ch3 uuid := gen_random_uuid(); t text; t_old text; t_plain text; a uuid; a_plain uuid; dev uuid := gen_random_uuid(); dev2 uuid := gen_random_uuid();
  up jsonb; e jsonb; e2 jsonb; r jsonb; x text; n int; m uuid; b record; before_ int; c record;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  select i, i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, u2, u3, out_]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(out_);
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, u2, 'member'), (ws, u3, 'admin');

  -- 1. Nobody has it without a plan or a row (e2e_pro.sql has the plans)
  checks := checks + 1; x := pg_temp.set_identity(u); if x <> '42501 e2e_plan' then failures := failures || format('off by default: %s', x); end if;
  insert into private.e2e_people (user_id) values (u);
  checks := checks + 1; x := pg_temp.as_user(u, 'select 1 from public.e2e_enabled() e where e') || pg_temp.as_user(u2, 'select 1 from public.e2e_enabled() e where e'); if x <> 'ok 1ok 0' then failures := failures || format('each account learns its own: %s', x); end if;
  checks := checks + 1; x := pg_temp.set_identity(u, null, 'client'); if x not like '42501%' then failures := failures || format('not through an OAuth client: %s', x); end if;
  checks := checks + 1; x := pg_temp.set_identity(u); if x <> 'ok 1' then failures := failures || format('keys: %s', x); end if;
  checks := checks + 1; x := pg_temp.set_identity(u2); if x <> '42501 e2e_plan' then failures := failures || format('nobody else in the workspace: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, 'select * from private.e2e_people'); if x not like '42501%' then failures := failures || format('the list is not readable: %s', x); end if;

  -- 2. Keys, backup, state
  checks := checks + 1; x := pg_temp.set_identity(u); if x <> '55000 e2e_identity_changed' then failures := failures || format('new keys name the ones they replace: %s', x); end if;
  checks := checks + 1; x := pg_temp.set_identity(u, (select identity from keys where id = u)); if x <> 'ok 1' or (select count(*) from public.e2e_identities where user_id = u and retired_at is null) <> 1 then failures := failures || format('replaced: %s', x); end if;
  select * into b from keys where id = u;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_set_identity(%L, %L, %L, %L)', pg_temp.pk(), b.sig, pg_temp.backup(u), b.identity)); if x <> '22023 e2e_bad_key' then failures := failures || format('no key twice: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_set_identity(%L, %L, %L, %L)', 'x', pg_temp.pk(), pg_temp.backup(u), b.identity)); if x not like '23514%' then failures := failures || format('a key looks like one: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_add_backup(%L, %L)', b.identity, pg_temp.backup(u2))); if x <> '22023 e2e_malformed' then failures := failures || format('a backup is one''s own: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_add_backup(%L, %L)', b.identity, pg_temp.backup(u))); if x <> 'ok 1' then failures := failures || format('another backup: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, 'delete from public.e2e_backups') || pg_temp.as_user(u, 'update public.e2e_backups set backup = ''{}''') || pg_temp.as_user(u, format('insert into public.e2e_identities (user_id, enc, sig) values (%L, %L, %L)', u, pg_temp.pk(), pg_temp.pk()));
    if x !~ '^42501.*42501.*42501' then failures := failures || format('tables take no direct change: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, 'select 1 from public.e2e_backups') || pg_temp.as_user(u2, 'select 1 from public.e2e_backups') || pg_temp.as_user(u3, 'select 1 from public.e2e_backups') || pg_temp.as_user(u, 'select 1 from public.e2e_backups', 'client');
    if x <> 'ok 3ok 0ok 0ok 0' then failures := failures || format('a backup is seen by its owner only: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, 'select 1 from public.e2e_identities') || pg_temp.as_user(out_, 'select 1 from public.e2e_identities'); if x <> 'ok 2ok 0' then failures := failures || format('public keys: for one''s workspaces: %s', x); end if;
  e := jsonb_build_object('v', 1, 'sealed', pg_temp.rnd(300), 's', pg_temp.rnd(86));
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_save_state(2, %L)', e)) || pg_temp.as_user(u, format('select public.e2e_save_state(2, %L)', e)) || pg_temp.as_user(u, format('select public.e2e_save_state(1, %L)', e));
    if x <> 'ok 123505 e2e_state_behind23505 e2e_state_behind' then failures := failures || format('state only goes forward: %s', x); end if;
  perform pg_temp.as_user(u, format('select public.e2e_save_state(%s, %L)', v, e)) from generate_series(3, 7) v;
  checks := checks + 1; if (select array_agg(version order by version) from public.e2e_states where user_id = u) <> '{5,6,7}' then failures := failures || 'the last three are kept'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u3, 'select 1 from public.e2e_states'); if x <> 'ok 0' then failures := failures || format('state is one''s own: %s', x); end if;

  -- 3. A bot's computer
  r := public.hub_pair_token(public.hub_connect_create(u, ws, 'keybot', null, '{}', '[]')->>'connect_code');
  t := r->>'token'; select id into a from public.agents where workspace_id = ws and handle = 'keybot';
  t_plain := public.hub_pair_token(public.hub_connect_create(u, ws, 'plain', null, array[gen], '[]')->>'connect_code')->>'token';
  select id into a_plain from public.agents where workspace_id = ws and handle = 'plain';
  insert into keys values (a, dev, pg_temp.pk(), pg_temp.pk()), (a_plain, dev2, pg_temp.pk(), pg_temp.pk());
  select * into b from keys where device = dev;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev, b.enc, b.sig)); if x <> '42501 e2e_connector' then failures := failures || format('an old connector can''t: %s', x); end if;
  perform public.hub_register(t, 'botdle-py/0.17.0', '["e2e"]', true, false);
  perform public.hub_register(t_plain, 'botdle-py/0.17.0', '["e2e"]', true, false);
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev, b.enc, b.sig)); if x <> 'ok 1' then failures := failures || format('one that knows how: %s', x); end if;
  checks := checks + 1; if (public.hub_e2e_key(t, dev, b.enc, b.sig)->>'changed')::boolean or (select count(*) from public.e2e_bot_keys where agent_id = a) <> 1 then failures := failures || 'the same again changes nothing'::text; end if;
  select * into b from keys where device = dev2;
  perform public.hub_e2e_key(t_plain, dev2, b.enc, b.sig);
  perform public.hub_register(t_plain, 'x', '["e2e", "mcp"]', true, false);
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t_plain, dev2, b.enc, b.sig)); if x <> '42501 e2e_connector' then failures := failures || format('not MCP: %s', x); end if;
  perform public.hub_register(t_plain, 'botdle-py/0.17.0', '["e2e"]', true, false);
  t_old := public.hub_pair_token(public.hub_connect_create(out_, (select id from public.workspaces where owner_id = out_), 'theirs', null, '{}', '[]')->>'connect_code')->>'token';
  perform public.hub_register(t_old, 'botdle-py/0.17.0', '["e2e"]', true, false);
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_e2e_key(%L, %L, %L, %L)', t_old, gen_random_uuid(), pg_temp.pk(), pg_temp.pk())); if x <> '42501 e2e_off' then failures := failures || format('nor a bot of an account that has it not: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, 'select id, device, enc, sig from public.e2e_bot_keys') || pg_temp.as_user(u, 'select credential_id from public.e2e_bot_keys') || pg_temp.as_user(out_, 'select id from public.e2e_bot_keys');
    if x !~ '^ok 242501.*ok 0$' then failures := failures || format('people see a bot''s public keys, not its credential: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.hub_e2e_key(%L, %L, %L, %L)', t, dev, b.enc, b.sig)) || pg_temp.as_user(u, format('select public.hub_e2e_grants(%L, %L)', t, ch)) || pg_temp.as_user(u, format('select private.e2e_store_grant(%L, %L, ''{}'')', u, ch));
    if x !~ '^42501.*42501.*42501' then failures := failures || format('hub functions are not for people: %s', x); end if;

  -- 4. Making a channel
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.channels (workspace_id, name, visibility, created_by, e2e) values (%L, ''fake'', ''private'', %L, true)', ws, u)); if x <> '42501 e2e_create' then failures := failures || format('not by hand: %s', x); end if;
  up := pg_temp.roster(ch, 1, u, array[u], '{}', array[dev]);
  checks := checks + 1; x := pg_temp.as_user(u2, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up)) || pg_temp.as_user(out_, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up)) || pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up), 'client');
    if x !~ '^42501 e2e_plan42501.*42501' then failures := failures || format('only who may, on the web page: %s', x); end if;
  for c in select * from (values
      ('another channel', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', jsonb_build_object('channel', gen))),
      ('another issuer', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', jsonb_build_object('issuer', u2))),
      ('nobody manages', pg_temp.roster(ch, 1, u, '{}', array[u])),
      ('not the first', pg_temp.roster(ch, 2, u, array[u])),
      ('a later version', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', '{"v": 2}')),
      ('one field more', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', '{"extra": 1}')),
      ('a lock too few', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', '{}', '{"wraps": {}}')),
      ('a lock too many', jsonb_set(pg_temp.roster(ch, 1, u, array[u]), array['wraps', u2::text], to_jsonb(pg_temp.rnd(151)))),
      ('someone else''s keys', pg_temp.roster(ch, 1, u, array[u], '{}', '{}', jsonb_build_object('roster', jsonb_build_array(jsonb_build_object('id', u, 'kind', 'person', 'device', null, 'enc', pg_temp.pk(), 'sig', pg_temp.pk(), 'manage', true)))))) v (what, up_) loop
    checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, c.up_));
    if x not like '%e2e\_%' or exists (select 1 from public.channels where id = ch) then failures := failures || format('refused, and nothing left behind: %s: %s', c.what, x); end if;
  end loop;
  -- A bot of the roster is one of this workspace that still has its computer, with the keys it has now. Each in a row
  -- like the good one below, with what makes it wrong done before and taken back.
  select * into b from keys where device = dev;
  for c in select * from (values
      ('taken away', format('update public.connectors set status = ''revoked'', revoked_at = now() where agent_id = %L', a), format('update public.connectors set status = ''paired'', revoked_at = null where agent_id = %L', a), up),
      ('a computer that was cut off', format('update public.connector_credentials set revoked_at = now() where id in (select credential_id from public.e2e_bot_keys where agent_id = %L)', a),
         format('update public.connector_credentials set revoked_at = null where id in (select credential_id from public.e2e_bot_keys where agent_id = %L)', a), up),
      ('archived', format('update public.agents set archived_at = now() where id = %L', a), format('update public.agents set archived_at = null where id = %L', a), up),
      ('keys it no longer has', format('update public.e2e_bot_keys set retired_at = now() where agent_id = %L', a), format('update public.e2e_bot_keys set retired_at = null where agent_id = %L', a), up),
      ('keys it never had', format('update keys set enc = pg_temp.pk() where device = %L', dev), format('update keys set enc = %L where device = %L', b.enc, dev), null),
      ('of another workspace', format('update public.e2e_bot_keys set workspace_id = o.workspace_id, agent_id = o.agent_id, connector_id = o.id from public.connectors o where e2e_bot_keys.agent_id = %L and o.agent_id = (select id from public.agents where handle = ''theirs'' and workspace_id in (select id from public.workspaces where owner_id = %L)); update keys set id = (select agent_id from public.e2e_bot_keys where device = %L) where device = %L', a, out_, dev, dev),
         format('update public.e2e_bot_keys set workspace_id = o.workspace_id, agent_id = o.agent_id, connector_id = o.id from public.connectors o where e2e_bot_keys.device = %L and o.agent_id = %L; update keys set id = %L where device = %L', dev, a, a, dev), null)) v (what, wrong, back, up_) loop
    execute c.wrong;
    checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, coalesce(c.up_, pg_temp.roster(ch, 1, u, array[u], '{}', array[dev]))));
    if x <> '55000 e2e_member' then failures := failures || format('no such bot in the roster: %s: %s', c.what, x); end if;
    execute c.back;
  end loop;
  checks := checks + 1; e := pg_temp.head(up); e := jsonb_set(e, array['roster', (select (o.at - 1)::text from jsonb_array_elements(e->'roster') with ordinality o (j, at) where o.j->>'kind' = 'bot'), 'manage'], 'true');
  x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up || jsonb_build_object('h', pg_temp.b64(e::text)))); if x <> '22023 e2e_malformed' then failures := failures || format('a bot manages nothing: %s', x); end if;
  -- A bot of a normal channel comes in as well, and stays there.
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''both'', %L)', ws, ch3, pg_temp.roster(ch3, 1, u, array[u], '{}', array[dev2])));
    if x <> 'ok 1' or (select count(*) from public.channel_members where agent_id = a_plain and channel_id in (ch3, gen)) <> 2 then failures := failures || format('a bot in a normal channel may be in a 🔒 one: %s', x); end if;
  perform public.hub_delete_channel(u, ch3, 'both');
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up)); if x <> 'ok 1' then failures := failures || format('created: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_create_channel(%L, %L, ''vault'', %L)', ws, ch, up)); if x <> 'ok 1' or (select count(*) from public.e2e_grants where channel_id = ch) <> 1 then failures := failures || format('sent again after a lost answer: %s', x); end if;
  checks := checks + 1; if (select array_agg((kind, coalesce(user_id, agent_id), permission)::text order by kind) from public.channel_members where channel_id = ch) is distinct from array[('human', u, 'admin')::text, ('agent', a, 'post')::text] then failures := failures || format('members as in the roster: %s', (select array_agg((kind, coalesce(user_id, agent_id), permission)::text) from public.channel_members where channel_id = ch)); end if;
  checks := checks + 1; if (select h = up->>'h' and s = up->>'s' and hash = private.e2e_b64(sha256(private.e2e_bytes(h))) from public.e2e_grants where channel_id = ch) is not true then failures := failures || 'kept as it came'::text; end if;
  checks := checks + 1; if not exists (select 1 from public.audit_log where action = 'e2e.channel_created' and target_id = ch::text and actor_user_id = u) then failures := failures || 'in the audit log'::text; end if;

  -- 5. What stays as it was made
  checks := checks + 1; if exists (select 1 from unnest(array['visibility = ''public''', 'topic = ''secret''', 'human_wake_policy = ''all_agents''']) s where pg_temp.as_user(u, format('update public.channels set %s where id = %L', s, ch)) not like '23514%') then failures := failures || 'private, no topic, mentions only'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('update public.channels set e2e = false where id = %L', ch)) || pg_temp.outcome(format('update public.channels set e2e = false where id = %L', ch)) || pg_temp.outcome(format('update public.channels set e2e = true where id = %L', gen));
    if x !~ '^42501.*55000 e2e_fixed55000 e2e_fixed$' then failures := failures || format('🔒 never comes or goes: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by) values (%L, %L, ''human'', %L, ''post'', %L)', ws, ch, u2, u)); if x <> '55000 e2e_members' then failures := failures || format('nobody joins beside the roster: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.channel_members (workspace_id, channel_id, kind, agent_id, added_by) values (%L, %L, ''agent'', %L, %L)', ws, ch, a_plain, u)); if x <> '55000 e2e_members' then failures := failures || format('no bot either: %s', x); end if;
  checks := checks + 1; x := pg_temp.outcome(format('select public.hub_connect_create(%L, %L, ''sneak'', null, array[%L]::uuid[], ''[]'')', u, ws, ch)); 
    if x = 'ok 1' and exists (select 1 from public.channel_members cm join public.agents g on g.id = cm.agent_id where cm.channel_id = ch and g.handle = 'sneak') then failures := failures || 'nor by pairing'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.channel_members (workspace_id, channel_id, kind, agent_id, added_by) values (%L, %L, ''agent'', %L, %L)', ws, gen, a, u)); if x <> 'ok 1' then failures := failures || format('its bot may be in a normal channel too: %s', x); end if;
  checks := checks + 1; x := pg_temp.outcome(format('select public.hub_set_channel_brief(%L, %L, ''{"goal": "x"}'')', u, ch)) || pg_temp.outcome(format('select public.hub_upsert_session(%L, %L, ''s'', false, null)', t, ch)) || pg_temp.as_user(u, format('select public.attachment_slot_for_me(%L, ''a.png'', ''image/png'', 10)', ch));
    if x <> '55000 e2e_not_yet55000 e2e_not_yet55000 e2e_not_yet' then failures := failures || format('no brief, session or file: %s', x); end if;

  -- 6. Messages of people
  before_ := (select count(*) from public.messages where channel_id = ch);
  checks := checks + 1; x := pg_temp.post(u, ch, null, 'hello'); if x <> '55000 e2e_required' then failures := failures || format('no plain text: %s', x); end if;
  e := pg_temp.envelope(ch, u, null, array[a]);
  checks := checks + 1; x := pg_temp.post(u, ch, e, 'hello'); if x not like '23514%' then failures := failures || format('nor beside an envelope: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u, ch, e, '', ', attachments', ', ''[{"path": "x"}]'''); if x = 'ok 1' then failures := failures || 'no files'::text; end if;
  checks := checks + 1; x := pg_temp.post(u, ch, e, '', ', type', ', ''task_request'''); if x <> '0A000 e2e_unsupported_type' then failures := failures || format('no tasks yet: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u, gen, pg_temp.envelope(gen, u)); if x <> '22023 e2e_not_here' then failures := failures || format('no envelope elsewhere: %s', x); end if;
  for c in select * from (values
      ('another channel', pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('channel', gen))),
      ('another sender', pg_temp.envelope(ch, u2)),
      ('as a bot', pg_temp.envelope(ch, a, dev)),
      ('a device', pg_temp.envelope(ch, u, dev)),
      ('an old epoch', pg_temp.envelope(ch, u, null, '{}', '{"epoch": 7}')),
      ('another roster', pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('grant', pg_temp.rnd(43)))),
      ('a task', pg_temp.envelope(ch, u, null, '{}', '{"type": "task_request"}')),
      ('a deadline', pg_temp.envelope(ch, u, null, '{}', '{"due_at": "2026-12-25T01:02:03.456Z"}')),
      ('a later version', pg_temp.envelope(ch, u, null, '{}', '{"v": 2}')),
      ('no id', pg_temp.envelope(ch, u, null, '{}', '{"id": null}')),
      ('a bot not in the roster', pg_temp.envelope(ch, u, null, array[a_plain])),
      ('a bot twice', pg_temp.envelope(ch, u, null, array[a, a])),
      ('101 bots', pg_temp.envelope(ch, u, null, array(select gen_random_uuid() from generate_series(1, 101)))),
      ('mentions that are no list', pg_temp.envelope(ch, u, null, '{}', '{"mentions": {}}')),
      ('one field more', pg_temp.envelope(ch, u, null, '{}', '{"note": "secret"}')),
      ('a big header', pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('id', repeat('x', 8300)))),
      ('no json', pg_temp.envelope(ch, u, null, '{}', '{}', jsonb_build_object('h', pg_temp.b64('hello')))),
      ('no base64', pg_temp.envelope(ch, u, null, '{}', '{}', '{"h": "a b"}')),
      ('a short signature', pg_temp.envelope(ch, u, null, '{}', '{}', '{"s": "abc"}')),
      ('a big message', pg_temp.envelope(ch, u, null, '{}', '{}', jsonb_build_object('ct', repeat('a', 349548)))),
      ('text beside it', pg_temp.envelope(ch, u, null, '{}', '{}', '{"text": "secret"}'))) v (what, e_) loop
    checks := checks + 1; x := pg_temp.post(u, ch, c.e_); if x not like '%e2e\_%' then failures := failures || format('refused: %s: %s', c.what, x); end if;
  end loop;
  checks := checks + 1; if (select count(*) from public.messages where channel_id = ch) <> before_ then failures := failures || 'and nothing of it is stored'::text; end if;
  checks := checks + 1; x := pg_temp.post(u3, ch, pg_temp.envelope(ch, u3)); if x <> '42501 e2e_sender' then failures := failures || format('not an admin without the key: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u2, ch, pg_temp.envelope(ch, u2)) || pg_temp.post(out_, ch, null, 'x'); if x !~ '^42501 new row.*42501 new row' then failures := failures || format('who is not in it learns nothing: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u, ch, e); if x <> 'ok 1' then failures := failures || format('a real one: %s', x); end if;
  m := (pg_temp.head(e)->>'id')::uuid;
  checks := checks + 1; if (select (q.e2e, q.body, q.body_enc, q.mentioned_agent_ids, q.sender_user_id)::text from public.messages q where q.id = m) is distinct from (e, ''::text, null::bytea, array[a], u)::text then failures := failures || 'stored under its signed id, as it came'::text; end if;
  checks := checks + 1; x := pg_temp.post(u, ch, e); if x not like '23505%' then failures := failures || format('once: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u, ch, pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('reply_to', gen_random_uuid()))); if x not like '23503%' then failures := failures || format('a reply is to something here: %s', x); end if;
  e2 := pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('reply_to', m));
  checks := checks + 1; x := pg_temp.post(u, ch, e2); if x <> 'ok 1' or (select reply_to_id from public.messages where id = (pg_temp.head(e2)->>'id')::uuid) is distinct from m then failures := failures || format('a reply: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.message_reactions (message_id, emoji, user_id) values (%L, ''👍'', %L)', m, u)); if x <> '55000 e2e_not_yet' then failures := failures || format('no emoji yet: %s', x); end if;
  checks := checks + 1; if (select public.body_text(q) from public.messages q where q.id = m) not like '🔒%' then failures := failures || 'an older page shows that it can''t'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select * from public.search_messages(%L, array[''端對端''])', ws)); if x <> 'ok 0' then failures := failures || format('search leaves them out: %s', x); end if;
  -- normal channels: the page still can't choose an id
  checks := checks + 1; x := pg_temp.as_user(u, format('insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body) values (%L, %L, %L, ''human'', %L, ''hi'')', ch2, ws, gen, u)); if x <> 'ok 1' or exists (select 1 from public.messages where id = ch2) then failures := failures || format('a plain message gets its id here: %s', x); end if;

  -- 7. Bots
  checks := checks + 1; if (select count(*) from public.delivery_events where message_id = m and agent_id = a) <> 1 then failures := failures || 'the mentioned bot has an event'::text; end if;
  r := public.hub_poll(t, 0, 20, true)->'events'->0;
  checks := checks + 1; if r->'message'->'e2e'->'envelope' is distinct from e or r->'message'->'e2e'->'row' is distinct from
      jsonb_build_object('channel', ch, 'id', m, 'sender', u, 'sender_kind', 'person', 'type', 'text', 'reply_to', null, 'mentions', jsonb_build_array(a), 'due_at', null, 'reassigns', null)
      or r->'channel'->'e2e' <> 'true'::jsonb or r->'message'->>'body' not like '🔒%' then failures := failures || format('it is handed the envelope: %s', r); end if;
  checks := checks + 1; r := public.hub_e2e_grants(t, ch); if r->'epoch' <> '1'::jsonb or r->'grants'->0->>'h' is distinct from up->>'h' or r->'grants'->0->>'w' is distinct from up->'wraps'->>(a || '/' || dev) then failures := failures || format('and its own lock: %s', r); end if;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_e2e_grants(%L, %L)', t_plain, ch)) || pg_temp.as_service(format('select public.hub_bot_read(%L, %L, 5)', t, ch)); if x !~ '^42501.*55000 e2e_not_here$' then failures := failures || format('not another bot, and nothing through the server: %s', x); end if;
  select d.id into n from public.delivery_events d where d.message_id = m;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_send_message(%L, null, ''done'', ''k1'', %s, null)', t, n)); if x <> '55000 e2e_required' then failures := failures || format('it answers in no plain text: %s', x); end if;
  e2 := pg_temp.envelope(ch, a, dev, '{}', jsonb_build_object('reply_to', m));
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_send_message(%L, null, null, ''k1'', %s, null, ''[]'', %L)', t, n, pg_temp.envelope(ch, a, dev))); if x <> '22023 e2e_row_mismatch' then failures := failures || format('an answer says what it answers: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_send_message(%L, null, null, ''k1'', %s, null, ''[]'', %L)', t, n, e2)); if x <> 'ok 1' or (select state from public.delivery_events where id = n) <> 'replied' then failures := failures || format('it answers: %s', x); end if;
  checks := checks + 1; r := public.hub_send_message(t, null, null, 'k1', n, null, '[]', e2); if r->>'duplicate' <> 'true' or r->>'message_id' <> pg_temp.head(e2)->>'id' then failures := failures || format('sent again: %s', r); end if;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_send_message(%L, %L, null, ''k2'', null, null, ''[]'', %L)', t, ch, e2)); if x not like '23505%' then failures := failures || format('an id is used once: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_send_message(%L, %L, null, ''k3'', null, null, ''[]'', %L)', t, ch, pg_temp.envelope(ch, u))) || pg_temp.as_service(format('select public.hub_send_message(%L, %L, null, ''k4'', null, null, ''[]'', %L)', t, ch, pg_temp.envelope(ch, a, dev2)));
    if x <> '42501 e2e_sender42501 e2e_sender' then failures := failures || format('not as someone else: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_service(format('select public.hub_request_approval(%L, null, %L, null, ''may I?'', ''{}'', null, null)', t, ch)); if x <> '55000 e2e_required' then failures := failures || format('no approvals yet: %s', x); end if;
  -- An older version of the connector, with the same credential
  perform public.hub_register(t, 'botdle-py/0.16.0', '[]', true, false);
  e := pg_temp.envelope(ch, u, null, array[a]); perform pg_temp.post(u, ch, e);
  checks := checks + 1; if exists (select 1 from public.delivery_events where message_id = (pg_temp.head(e)->>'id')::uuid)
      or (select detail->>'why' from public.message_state_log where message_id = (pg_temp.head(e)->>'id')::uuid and state = 'failed') is distinct from 'no computer with the key' then failures := failures || 'an older connector is not woken, and the page can say why'::text; end if;
  perform public.hub_register(t, 'botdle-py/0.17.0', '["e2e"]', true, false);
  -- handed out only while the computer can read it
  e := pg_temp.envelope(ch, u, null, array[a]); perform pg_temp.post(u, ch, e);
  update public.connectors set capabilities = '[]' where agent_id = a;
  checks := checks + 1; if jsonb_array_length(public.hub_poll(t, 0, 20, true)->'events') <> 0 then failures := failures || 'nor handed what waited'::text; end if;
  update public.connectors set capabilities = '["e2e"]' where agent_id = a;
  checks := checks + 1; if jsonb_array_length(public.hub_poll(t, 0, 20, true)->'events') <> 1 then failures := failures || 'and gets it after an update'::text; end if;
  -- a second computer of the same bot, under the same connector, has a token of its own
  checks := checks + 1; if not private.e2e_may_send(ch, t, pg_temp.envelope(ch, a, dev)) or private.e2e_may_send(ch, t, pg_temp.envelope(ch, a, gen_random_uuid())) or private.e2e_may_send(ch, t_plain, pg_temp.envelope(ch, a, dev)) then failures := failures || 'a computer sends only what it signed itself'::text; end if;
  -- whatever a connector says about a failure, a code is all that is kept
  select d.id into n from public.delivery_events d where d.message_id = (pg_temp.head(e)->>'id')::uuid;
  perform public.hub_report_status(t, n, 'failed', 'other', '{"message": "secret words", "note": "secret words", "code": 1, "no_reply": "secret words", "e2e": "replay"}');
  checks := checks + 1; if (select detail from public.message_state_log where delivery_event_id = n and state = 'failed') is distinct from '{"e2e": "replay"}'::jsonb or (select last_error from public.delivery_events where id = n) is not null then failures := failures || 'of a failure only the code is kept'::text; end if;
  perform private.hub_log(ws, ch, m, null, null, 'failed', 'agent', 1, 'internal_error', '{"e2e": "secret words"}');
  checks := checks + 1; if (select detail from public.message_state_log where message_id = m and reason_code = 'internal_error') <> '{}'::jsonb then failures := failures || 'and a code has no room for words'::text; end if;

  -- 8. The next roster
  insert into private.e2e_people (user_id) values (u2), (u3);
  perform pg_temp.set_identity(u2); perform pg_temp.set_identity(u3);
  up := pg_temp.roster(ch, 2, u, array[u], array[u2], array[dev]);
  checks := checks + 1; x := pg_temp.as_user(u3, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 2, u3, array[u3]))); if x not like '42501%' then failures := failures || format('an admin of the workspace can''t take it over: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 2, u, array[u], '{}', '{}', jsonb_build_object('prev', pg_temp.rnd(43))))); if x <> '55000 e2e_epoch' then failures := failures || format('it follows the last one: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, up)); if x <> 'ok 1' or (select count(*) from public.channel_members where channel_id = ch) <> 3 then failures := failures || format('a person joins: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 2, u, array[u]))); if x <> '55000 e2e_epoch' or (select count(*) from public.e2e_grants where channel_id = ch) <> 2 then failures := failures || format('one roster per epoch: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 3, u2, array[u2]))); if x not like '42501%' then failures := failures || format('a member who doesn''t manage can''t: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u, ch, pg_temp.envelope(ch, u, null, '{}', jsonb_build_object('epoch', 1, 'grant', (select hash from public.e2e_grants where channel_id = ch and epoch = 1)))); if x <> '55000 e2e_stale_epoch' then failures := failures || format('nothing more under the old key: %s', x); end if;
  checks := checks + 1; x := pg_temp.post(u2, ch, pg_temp.envelope(ch, u2)); if x <> 'ok 1' then failures := failures || format('the new one posts: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u2, format('select 1 from public.e2e_grants where channel_id = %L', ch)) || pg_temp.as_user(u2, format('select 1 from public.e2e_roster where channel_id = %L', ch)) || pg_temp.as_user(u3, format('select 1 from public.e2e_roster where channel_id = %L', ch));
    if x <> 'ok 2ok 1ok 0' then failures := failures || format('reads the rosters, and only the own lock: %s', x); end if;
  -- the list of a member's channels (hub_set_member_channels) keeps a 🔒 one, and gives nobody one
  if exists (select 1 from public.workspace_members where workspace_id = ws and user_id = u2 and role = 'member') then
    checks := checks + 1; x := pg_temp.as_service(format('select public.hub_set_member_channels(%L, %L, %L, array[%L, %L]::uuid[])', u, ws, u2, gen, ch)); if x <> 'ok 1' or not exists (select 1 from public.channel_members where channel_id = ch and user_id = u2) then failures := failures || format('a member keeps the 🔒 channel: %s', x); end if;
  else failures := failures || 'u2 is no plain member'::text; end if;
  r := jsonb_build_object('v', 1, 'grant', (select hash from public.e2e_grants where channel_id = ch and epoch = 1), 'to', u2, 'issuer', u, 'w', pg_temp.rnd(151), 's', pg_temp.rnd(86));
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_add_history(%L, 1, %L)', ch, r)) || pg_temp.as_user(u2, 'select 1 from public.e2e_history') || pg_temp.as_user(u, 'select 1 from public.e2e_history'); if x <> 'ok 1ok 1ok 0' then failures := failures || format('older keys for a person: %s', x); end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_add_history(%L, 1, %L)', ch, r || jsonb_build_object('to', a))) || pg_temp.as_user(u2, format('select public.e2e_add_history(%L, 1, %L)', ch, r || jsonb_build_object('issuer', u2))) || pg_temp.as_user(u, format('select public.e2e_add_history(%L, 2, %L)', ch, r));
    if x !~ '^22023 e2e_malformed42501.*22023 e2e_malformed$' then failures := failures || format('never for a bot, nor from who doesn''t manage: %s', x); end if;

  -- 9. Who should lose the key
  checks := checks + 1; x := pg_temp.as_user(u, format('select * from public.e2e_outdated(%L)', ch)); if x <> 'ok 0' then failures := failures || format('all as it should be: %s', x); end if;
  perform pg_temp.set_identity(u2, (select identity from keys where id = u2));
  select * into b from keys where device = dev; update keys set enc = pg_temp.pk(), sig = pg_temp.pk() where device = dev;
  perform public.hub_e2e_key(t, dev, k.enc, k.sig) from keys k where k.device = dev;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  checks := checks + 1; if (select array_agg(o.reason) from public.e2e_outdated(ch) o) is distinct from '{keys_changed,keys_changed}' then failures := failures || 'new keys are told'::text; end if;
  perform set_config('request.jwt.claims', '', true);
  e := pg_temp.envelope(ch, u, null, array[a]); perform pg_temp.post(u, ch, e);
  checks := checks + 1; if exists (select 1 from public.delivery_events where message_id = (pg_temp.head(e)->>'id')::uuid) then failures := failures || 'a computer with new keys waits for a roster'::text; end if;
  checks := checks + 1; x := pg_temp.as_user(u, format('delete from public.channel_members where channel_id = %L and user_id = %L', ch, u2)) || pg_temp.post(u2, ch, pg_temp.envelope(ch, u2)); if x !~ '^ok 142501 new row' then failures := failures || format('removed on the server at once: %s', x); end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
  checks := checks + 1; if (select o.reason from public.e2e_outdated(ch) o where o.ref = u2::text) is distinct from 'left' then failures := failures || 'and the manager is told to change the key'::text; end if;
  perform set_config('request.jwt.claims', '', true);
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 3, u, array[u, u3], '{}', '{}'))); if x <> 'ok 1' or (select array_agg((coalesce(user_id, agent_id), permission)::text order by user_id = u desc) from public.channel_members where channel_id = ch) is distinct from array[(u, 'admin')::text, (u3, 'admin')::text] then failures := failures || format('two managers, no bot: %s', x); end if;
  checks := checks + 1; if not exists (select 1 from public.channel_members where channel_id = gen and agent_id = a) or exists (select 1 from public.channel_members where channel_id = ch and agent_id = a) then failures := failures || 'taken out of the 🔒 channel, it stays in the normal one'::text; end if;
  update public.channels set paused_at = now() where id = ch;
  up := pg_temp.roster(ch, 4, u, array[u, u3], '{}', array[dev]);
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, up)); if x <> '55000 channel_paused' or exists (select 1 from public.channel_members where channel_id = ch and agent_id = a) then failures := failures || format('no bot comes into a paused one: %s', x); end if;
  -- nor by a roster of someone who manages only the channel, and takes themselves out with it
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = u3;
  checks := checks + 1; x := pg_temp.as_user(u3, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 4, u3, array[u], '{}', array[dev]))); if x !~ '^42501 new row violates' or exists (select 1 from public.channel_members where channel_id = ch and agent_id = a) then failures := failures || format('nor by who leaves with the same roster: %s', x); end if;
  update public.workspace_members set role = 'admin' where workspace_id = ws and user_id = u3;
  update public.channels set paused_at = null where id = ch;
  checks := checks + 1; if (select count(*) from public.audit_log where target_id = ch::text and action = 'e2e.rekeyed') <> 2 then failures := failures || 'each change is in the audit log'::text; end if;
  -- one of them is taken off the list: stays in this channel, opens no other
  delete from private.e2e_people where user_id = u3;
  checks := checks + 1; x := pg_temp.as_user(u, format('select public.e2e_grant(%L, %L)', ch, pg_temp.roster(ch, 4, u, array[u, u3]))) || pg_temp.as_user(u3, format('select public.e2e_create_channel(%L, %L, ''mine'', %L)', ws, ch2, pg_temp.roster(ch2, 1, u3, array[u3]))); if x <> 'ok 142501 e2e_plan' or not exists (select 1 from public.channel_members where channel_id = ch and user_id = u3) then failures := failures || format('the next roster still has them, but no new channel: %s', x); end if;

  -- archived: nothing more is said in it, and it comes back as it was
  perform public.hub_archive_channel(u, ch, true);
  checks := checks + 1; x := pg_temp.post(u, ch, pg_temp.envelope(ch, u)); if x !~ 'channel_archived|new row' then failures := failures || format('nothing is said in an archived one: %s', x); end if;
  perform public.hub_archive_channel(u, ch, false);
  checks := checks + 1; x := pg_temp.post(u, ch, pg_temp.envelope(ch, u)); if x <> 'ok 1' then failures := failures || format('back again, under the same key: %s', x); end if;

  -- 10. Every new table and function
  checks := checks + 1; select count(*) into n from pg_class k join pg_namespace s on s.oid = k.relnamespace where s.nspname = 'public' and k.relname like 'e2e\_%' and k.relkind = 'r' and k.relrowsecurity
      and exists (select 1 from pg_policy p where p.polrelid = k.oid and p.polname = 'no_oauth_clients' and not p.polpermissive)
      and not has_table_privilege('anon', k.oid, 'select, insert, update, delete') and not has_table_privilege('authenticated', k.oid, 'insert, update, delete');
    if n <> 9 then failures := failures || format('tables closed: %s of 9', n); end if;
  checks := checks + 1; if exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname in ('public', 'private') and p.proname ~ 'e2e'
      and (has_function_privilege('anon', p.oid, 'execute') or p.proname like 'hub\_%' and has_function_privilege('authenticated', p.oid, 'execute') or not coalesce(p.proconfig, '{}') @> array['search_path=""']))
    then failures := failures || format('functions closed: %s', (select string_agg(p.oid::regprocedure::text, ', ') from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname in ('public', 'private') and p.proname ~ 'e2e' and (has_function_privilege('anon', p.oid, 'execute') or not coalesce(p.proconfig, '{}') @> array['search_path=""']))); end if;

  -- 11. Deleted: with its messages, rosters and locks
  perform public.hub_delete_channel(u, ch, (select name from public.channels where id = ch));
  checks := checks + 1; select (select count(*) from public.messages where channel_id = ch) + (select count(*) from public.e2e_channels where channel_id = ch) + (select count(*) from public.e2e_grants where channel_id = ch)
      + (select count(*) from public.e2e_roster where channel_id = ch) + (select count(*) from public.e2e_history where channel_id = ch) into n; if n <> 0 then failures := failures || format('nothing is left of a deleted one: %s rows', n); end if;

  if cardinality(failures) > 0 then
    raise exception E'% of % failed:\n%', cardinality(failures), checks, array_to_string(failures, E'\n');
  end if;
  raise notice 'all % checks passed', checks;
end;
$test$;
rollback;
