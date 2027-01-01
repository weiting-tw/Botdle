-- Deleting an account that has 🔒 keys (20270101060000_e2e_account_deletion): who can go at once, who has to hand
-- a channel over first, that they read nothing from then on while the others go on, that whoever manages the
-- channel is asked to change its key also after the account is gone, and that keys and backups go with the account.
-- Run as the database owner on a scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed. Keys, locks and signatures here are made
-- up, as in e2e_channels.sql. The rest of a deletion: account_deletion.sql. Two things at once: account_deletion_race.sh.
begin;
-- The passkey below is written directly, without a mail first (confirm_first.sql is about that).
update private.confirm_first set enabled = false where action = 'passkey';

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
create function pg_temp.create_channel(p_user uuid, p_ws uuid, p_ch uuid, p_name text, p_upload jsonb) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select public.e2e_create_channel(%L, %L, %L, %L)', p_ws, p_ch, p_name, p_upload));
$$;
-- The next roster of a channel, by p_user.
create function pg_temp.next(p_user uuid, p_ch uuid, p_managers uuid[], p_people uuid[] default '{}', p_bots uuid[] default '{}') returns text language sql as $$
  select pg_temp.as_user(p_user, format('select public.e2e_grant(%L, %L)', p_ch,
    pg_temp.roster(p_ch, (select epoch + 1 from public.e2e_channels where channel_id = p_ch), p_user, p_managers, p_people, p_bots)));
$$;
-- What the deletion answers, with the channels it names; p_undo: and takes it back.
create function pg_temp.deletes(p_user uuid, p_undo boolean default false, p_own uuid[] default '{}') returns text language plpgsql as $$
declare
  r text; d text;
begin
  begin
    perform public.hub_delete_account(p_user, p_own);
    r := 'ok';
    if p_undo then raise exception 'undo' using errcode = 'P0099'; end if;
  exception when sqlstate 'P0099' then null;
    when others then
      get stacked diagnostics d = pg_exception_detail;
      r := sqlstate || ' ' || split_part(sqlerrm, ':', 1) || coalesce(' ' || pg_temp.named(nullif(d, '')::jsonb), '');
  end;
  return r;
end;
$$;
-- A list of channels as the operator gets it, short: name of the workspace/name, and the numbers.
create function pg_temp.named(p jsonb) returns text language sql as $$
  select string_agg(concat_ws(' ', (x->>'workspace') || '/' || (x->>'name'), 'people ' || (x->>'people'), 'bots ' || (x->>'bots'), 'managers ' || (x->>'managers'),
           case when not exists (select 1 from public.channels c where c.id = (x->>'channel_id')::uuid) then 'which is not there' end), ', ' order by n)
    from jsonb_array_elements(p) with ordinality t (x, n);
$$;
-- What a manager's page is told: name out of p_names or ref, and why.
create function pg_temp.outdated(p_user uuid, p_ch uuid, p_names jsonb) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select string_agg(coalesce(n.key, o.ref) || ' ' || o.reason, ',' order by n.key) into r
    from public.e2e_outdated(p_ch) o left join jsonb_each_text(p_names) n on n.value = o.ref;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return coalesce(r, 'nobody');
end;
$$;
-- How many rows of a channel a person's own token reads.
create function pg_temp.reads(p_user uuid, p_ch uuid) returns text language sql as $$
  select string_agg(split_part(pg_temp.as_user(p_user, format('select 1 from public.%I where %I = %L', t, c, p_ch)), ' ', 2), ' ' order by n)
    from unnest(array['channels', 'messages', 'e2e_channels', 'e2e_grants', 'e2e_roster', 'e2e_history'], array['id', 'channel_id', 'channel_id', 'channel_id', 'channel_id', 'channel_id'])
         with ordinality x (t, c, n);
$$;
-- Rows of a person in every table that holds something of their keys.
create function pg_temp.kept(p_user uuid) returns text language plpgsql as $$
declare
  t text; n int; r text[] := '{}';
begin
  foreach t in array array['private.e2e_people', 'public.e2e_identities', 'public.e2e_backups', 'public.e2e_passkey_backups', 'public.e2e_states', 'public.e2e_roster', 'public.e2e_history'] loop
    execute format('select count(*) from %s where user_id = %L', t, p_user) into n;
    if n > 0 then r := r || (split_part(t, '.', 2) || ' ' || n); end if;
  end loop;
  return coalesce(nullif(array_to_string(r, ','), ''), 'nothing');
end;
$$;

do $test$
declare
  boss uuid := gen_random_uuid();   -- owns the workspace, stays
  mia uuid := gen_random_uuid();    -- a member of one channel, with everything one can have
  max uuid := gen_random_uuid();    -- manages one beside boss
  sol uuid := gen_random_uuid();    -- manages some alone
  pat uuid := gen_random_uuid();    -- in a channel of sol's, not on a plan any more
  old uuid := gen_random_uuid();    -- managed one alone and left long ago
  own uuid := gen_random_uuid();    -- has one in a workspace of their own
  p uuid; ws uuid; ws_own uuid; ch uuid := gen_random_uuid(); ch2 uuid := gen_random_uuid(); sole uuid := gen_random_uuid(); botty uuid := gen_random_uuid(); alone uuid := gen_random_uuid();
  bot uuid; dev uuid := gen_random_uuid(); t text; names jsonb; r jsonb; e jsonb; signed text; key uuid;
begin
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at)
    select i, i || '@example.test', 'authenticated', 'authenticated', now(), now() from unnest(array[boss, mia, max, sol, pat, old, own]) i;
  insert into private.e2e_people (user_id) select unnest(array[boss, mia, max, sol, pat, old, own]);
  ws := (public.hub_bootstrap(boss)->'workspace'->>'id')::uuid;
  ws_own := (public.hub_bootstrap(own)->'workspace'->>'id')::uuid;
  update public.workspaces set name = 'Team' where id = ws;
  insert into public.workspace_members (workspace_id, user_id, role) select ws, i, 'member' from unnest(array[mia, max, sol, pat, old, own]) i;
  foreach p in array array[boss, mia, max, sol, pat, old, own] loop
    perform pg_temp.same('keys', pg_temp.set_identity(p), 'ok 1');
  end loop;
  names := jsonb_build_object('boss', boss, 'mia', mia, 'max', max, 'sol', sol, 'pat', pat, 'old', old, 'own', own);

  -- 1. A member
  perform pg_temp.same('a channel of two who manage it, and a member', pg_temp.create_channel(max, ws, ch, 'plans', pg_temp.roster(ch, 1, max, array[max, boss])), 'ok 1');
  perform pg_temp.same('the member comes in', pg_temp.next(max, ch, array[max, boss], array[mia]), 'ok 1');
  select identity into key from keys where id = mia;
  foreach p in array array[mia, boss] loop
    perform pg_temp.same('an older key from max', pg_temp.as_user(max, format('select public.e2e_add_history(%L, 1, %L)', ch, jsonb_build_object('v', 1, 'grant', (select hash from public.e2e_grants where channel_id = ch and epoch = 1), 'to', p, 'issuer', max, 'w', pg_temp.rnd(151), 's', pg_temp.rnd(86)))), 'ok 1');
  end loop;
  perform pg_temp.same('and saves what was checked', pg_temp.as_user(mia, format('select public.e2e_save_state(1, %L)', jsonb_build_object('v', 1, 'sealed', pg_temp.rnd(300), 's', pg_temp.rnd(86)))), 'ok 1');
  insert into auth.webauthn_credentials (user_id, credential_id, public_key) values (mia, sha256(mia::text::bytea), '\x00');
  perform pg_temp.same('a passkey opens the keys too', pg_temp.as_user(mia, format('select public.e2e_add_passkey_backup(%L, %L)', key, pg_temp.backup(mia) || jsonb_build_object('passkey', private.e2e_b64(sha256(mia::text::bytea))))), 'ok 1');
  e := pg_temp.envelope(ch, mia);
  perform pg_temp.same('mia writes', pg_temp.post(mia, ch, e), 'ok 1');
  perform pg_temp.same('before: mia reads', pg_temp.reads(mia, ch), '1 1 1 2 1 1');
  perform pg_temp.same('before: mia has', pg_temp.kept(mia), 'e2e_people 1,e2e_identities 1,e2e_backups 1,e2e_passkey_backups 1,e2e_states 1,e2e_roster 1,e2e_history 1');
  r := public.hub_delete_account_look(p_user_id => mia);
  perform pg_temp.same('the look: nothing is in the way, one key to change, by two', concat_ws('; ', r->>'e2e', pg_temp.named(r->'e2e_channels'), pg_temp.named(r->'e2e_rekey')), 'true; Team/plans managers 2');
  perform pg_temp.same('a member goes', pg_temp.deletes(mia), 'ok');
  perform pg_temp.same('and from then on reads nothing of it, with the same token', pg_temp.reads(mia, ch), '0 0 0 0 0 0');
  perform pg_temp.same('keys and backups stay until the account goes', pg_temp.kept(mia), 'e2e_people 1,e2e_identities 1,e2e_backups 1,e2e_passkey_backups 1,e2e_states 1,e2e_roster 1,e2e_history 1');
  perform pg_temp.same('the others are told', pg_temp.outdated(max, ch, names), 'mia left');
  perform pg_temp.same('and write before anyone changes the key', pg_temp.post(boss, ch, pg_temp.envelope(ch, boss)) || ' ' || pg_temp.reads(boss, ch), 'ok 1 1 2 1 2 2 1');
  perform pg_temp.same('mia writes no more', left(pg_temp.post(mia, ch, pg_temp.envelope(ch, mia)), 5), '42501');
  perform pg_temp.same('nor reads what was written since', pg_temp.reads(mia, ch), '0 0 0 0 0 0');
  perform pg_temp.same('nobody lets mia in again', pg_temp.next(max, ch, array[max, boss], array[mia]), '55000 e2e_member');

  -- 2. Cancelled: everything to come back with is there
  perform public.hub_delete_account_cancel(mia);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, mia, 'member');
  perform pg_temp.same('cancelled and invited again: in with the keys from before', pg_temp.next(max, ch, array[max, boss], array[mia]) || ' ' || pg_temp.reads(mia, ch) || ' ' || (select identity = key from keys where id = mia), 'ok 1 1 2 1 3 2 1 true');
  perform pg_temp.same('nobody is out of date', pg_temp.outdated(max, ch, names), 'nobody');

  -- 3. The account goes
  perform pg_temp.same('once more', pg_temp.deletes(mia), 'ok');
  delete from auth.users where id = mia;
  perform pg_temp.same('with it keys, backups, passkey copies, locks', pg_temp.kept(mia), 'nothing');
  perform pg_temp.same('the others are still told', pg_temp.outdated(max, ch, names) || ' ' || pg_temp.outdated(boss, ch, names), 'mia left mia left');
  perform pg_temp.same('and still write', pg_temp.post(max, ch, pg_temp.envelope(ch, max)), 'ok 1');
  perform pg_temp.same('what mia wrote stays, without the name', (select (sender_user_id is null and e2e = e)::text from public.messages where id = pg_temp.head_id(e)), 'true');
  perform pg_temp.same('someone who can''t read the channel is told nothing', pg_temp.outdated(sol, ch, names), 'nobody');
  perform pg_temp.same('the key is changed', pg_temp.next(boss, ch, array[max, boss]), 'ok 1');
  perform pg_temp.same('and that was all', pg_temp.outdated(max, ch, names), 'nobody');

  -- 4. One of two who manage it
  select g.h into signed from public.e2e_grants g where g.channel_id = ch and g.epoch = 1;
  perform pg_temp.same('max goes', pg_temp.deletes(max), 'ok');
  delete from auth.users where id = max;
  perform pg_temp.same('nothing of max is kept', pg_temp.kept(max), 'nothing');
  perform pg_temp.same('boss is told', pg_temp.outdated(boss, ch, names), 'max left');
  perform pg_temp.same('the rosters max signed are as they were, for the devices to check', (select (g.h = signed and g.issuer is null)::text from public.e2e_grants g where g.channel_id = ch and g.epoch = 1), 'true');
  perform pg_temp.same('an older key from max for boss is still there', (select count(*)::text from public.e2e_history where channel_id = ch and user_id = boss), '1');
  perform pg_temp.same('boss changes the key', pg_temp.next(boss, ch, array[boss]) || pg_temp.post(boss, ch, pg_temp.envelope(ch, boss)) || ' ' || pg_temp.outdated(boss, ch, names), 'ok 1ok 1 nobody');

  -- 5. The only one who manages it
  t := public.hub_pair_token(public.hub_connect_create(boss, ws, 'keybot', null, '{}', '[]')->>'connect_code')->>'token';
  select id into bot from public.agents where workspace_id = ws and handle = 'keybot';
  insert into keys values (bot, dev, pg_temp.pk(), pg_temp.pk());
  perform public.hub_register(t, 'botdle-py/0.17.0', '["e2e"]', true, false);
  perform public.hub_e2e_key(t, dev, k.enc, k.sig) from keys k where k.device = dev;
  perform pg_temp.same('sol manages three alone', pg_temp.create_channel(sol, ws, sole, 'sole', pg_temp.roster(sole, 1, sol, array[sol], array[pat, boss]))
    || pg_temp.create_channel(sol, ws, botty, 'botty', pg_temp.roster(botty, 1, sol, array[sol], '{}', array[dev]))
    || pg_temp.create_channel(sol, ws, alone, 'alone', pg_temp.roster(alone, 1, sol, array[sol])), 'ok 1ok 1ok 1');
  perform pg_temp.next(boss, ch, array[boss], array[sol]);
  perform pg_temp.same('with others, with a bot, with nobody: all three are in the way, a channel of boss''s is not', pg_temp.deletes(sol),
    '55000 e2e_sole_manager Team/alone people 0 bots 0, Team/botty people 0 bots 1, Team/sole people 2 bots 0');
  perform pg_temp.same('and nothing happened', pg_temp.reads(sol, sole) || ' ' || (select count(*) from private.account_deletions where user_id = sol), '1 0 1 1 1 0 0');
  r := public.hub_delete_account_look(p_user_id => sol);
  perform pg_temp.same('the look says so before', pg_temp.named(r->'e2e_channels') || '; ' || pg_temp.named(r->'e2e_rekey'), 'Team/alone people 0 bots 0, Team/botty people 0 bots 1, Team/sole people 2 bots 0; Team/plans managers 1');
  delete from private.e2e_people where user_id = pat;
  perform pg_temp.same('pat, whose plan ended, opens none', pg_temp.create_channel(pat, ws, ch2, 'more', pg_temp.roster(ch2, 1, pat, array[pat])), '42501 e2e_plan');
  perform pg_temp.same('and can be made to manage one all the same', pg_temp.next(sol, sole, array[sol, pat], array[boss]), 'ok 1');
  perform pg_temp.same('then that one is not in the way', pg_temp.deletes(sol), '55000 e2e_sole_manager Team/alone people 0 bots 0, Team/botty people 0 bots 1');
  perform pg_temp.same('a member of the workspace deletes no channel', left(pg_temp.as_service(format('select public.hub_delete_channel(%L, %L, ''alone'')', sol, alone)), 5), '42501');
  perform pg_temp.same('its owner does', pg_temp.as_service(format('select public.hub_delete_channel(%L, %L, ''alone'')', boss, alone)) || pg_temp.as_service(format('select public.hub_delete_channel(%L, %L, ''botty'')', boss, botty)), 'ok 1ok 1');
  perform pg_temp.same('and sol can go', pg_temp.deletes(sol, true), 'ok');

  -- 6. Who counts as another one
  perform pg_temp.same('pat has new keys, which nobody has checked', pg_temp.set_identity(pat, (select identity from keys where id = pat)), 'ok 1');
  perform pg_temp.same('and can''t change the key now, so sol is the only one', pg_temp.deletes(sol), '55000 e2e_sole_manager Team/sole people 2 bots 0');
  perform pg_temp.same('pat is checked again', pg_temp.next(sol, sole, array[sol, pat], array[boss]) || ' ' || pg_temp.deletes(sol, true), 'ok 1 ok');
  delete from public.channel_members where channel_id = sole and user_id = pat;
  perform pg_temp.same('pat was taken out of the channel: the same', pg_temp.deletes(sol), '55000 e2e_sole_manager Team/sole people 1 bots 0');
  perform pg_temp.same('pat comes back', pg_temp.next(sol, sole, array[sol, pat], array[boss]), 'ok 1');
  perform pg_temp.same('sol goes', pg_temp.deletes(sol), 'ok');
  perform pg_temp.same('pat is the only one now', pg_temp.deletes(pat), '55000 e2e_sole_manager Team/sole people 1 bots 0');
  delete from auth.users where id = sol;
  perform pg_temp.same('pat changes the key, without a plan', pg_temp.next(pat, sole, array[pat], array[boss]) || pg_temp.post(pat, sole, pg_temp.envelope(sole, pat)), 'ok 1ok 1');

  -- 7. Not in the way: who can't do anything there any more, and what goes along
  perform pg_temp.same('old manages one alone', pg_temp.create_channel(old, ws, ch2, 'left', pg_temp.roster(ch2, 1, old, array[old], array[boss])), 'ok 1');
  delete from public.channel_members where channel_id = ch2 and user_id = old;
  perform pg_temp.same('and left the channel', pg_temp.deletes(old, true), 'ok');
  perform pg_temp.same('the look: nothing in the way, and nobody can change its key', pg_temp.named(public.hub_delete_account_look(p_user_id => old)->'e2e_rekey') || ' ' || coalesce(pg_temp.named(public.hub_delete_account_look(p_user_id => old)->'e2e_channels'), 'none'), 'Team/left managers 0 none');
  perform public.hub_remove_member(old, ws, old);
  perform pg_temp.same('and the workspace', pg_temp.deletes(old), 'ok');
  ch2 := gen_random_uuid();
  perform pg_temp.same('own has one in their own workspace', pg_temp.create_channel(own, ws_own, ch2, 'mine', pg_temp.roster(ch2, 1, own, array[own])), 'ok 1');
  r := public.hub_delete_account_look(p_user_id => own);
  perform pg_temp.same('which is no channel to hand over or change', (r->'e2e_channels')::text || (r->'e2e_rekey')::text, '[][]');
  perform pg_temp.same('and goes with the workspace', pg_temp.deletes(own, false, array[ws_own]), 'ok');
  perform pg_temp.same('with its rosters', (select count(*)::text from public.e2e_grants where channel_id = ch2), '0');
  perform pg_temp.same('the look, once the account is gone', (public.hub_delete_account_look(p_user_id => mia)->'e2e_channels')::text || (public.hub_delete_account_look(p_user_id => mia)->'e2e_rekey')::text, '[][]');

  -- 8. A bot whose computer was disconnected holds the key too, and can't be checked again
  perform pg_temp.same('a bot in the channel', pg_temp.next(boss, ch, array[boss], '{}', array[dev]) || ' ' || pg_temp.outdated(boss, ch, names), 'ok 1 nobody');
  update public.connector_credentials set revoked_at = now() where id = (select credential_id from public.e2e_bot_keys where device = dev);
  perform pg_temp.same('its computer is gone', pg_temp.outdated(boss, ch, jsonb_build_object('bot', bot || '/' || dev)), 'bot left');

  perform pg_temp.same('nobody asks these', (select string_agg(p2.proname, ',') from pg_proc p2 where p2.proname in ('e2e_sole_manager', 'e2e_managers')
    and (has_function_privilege('anon', p2.oid, 'execute') or has_function_privilege('authenticated', p2.oid, 'execute') or has_function_privilege('service_role', p2.oid, 'execute'))), null);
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
