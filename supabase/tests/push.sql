-- Checks for 20261226140000_push_notifications.sql, and for the notifications of
-- 20261227030000_mention_people.sql (section 9b; the rest of it: mention_people.sql): who is told of what, when it waits, what
-- is asked again before a send, and that nothing leaves while it is off. Run as the database
-- owner on a scratch database with every migration applied; everything is rolled back, so no
-- call to the api function goes out. Two senders at once: push_race.py.
begin;

create temp table results (n serial, name text, ok boolean, got text) on commit drop;
grant all on results, results_n_seq to authenticated, service_role;
create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, p_got is not distinct from p_want, coalesce(p_got, '(null)') || '  want ' || coalesce(p_want, '(null)'));
$$;
-- 'ok', or the refusal up to the colon.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || split_part(sqlerrm, ':', 1);
end;
$$;
create function pg_temp.as_role(p_role text, p_sql text, p_user uuid default null, p_login uuid default null, p_client text default null) returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else
    jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'session_id', p_login, 'client_id', p_client))::text end, true);
  perform set_config('role', p_role, true);
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;

create temp table who (name text primary key, id uuid not null, login uuid not null) on commit drop;
create function pg_temp.u(p_name text) returns uuid language sql stable as $$ select id from who where name = p_name $$;
create function pg_temp.login(p_name text) returns uuid language sql stable as $$ select login from who where name = p_name $$;
create function pg_temp.person(p_name text) returns uuid language plpgsql as $$
declare
  u uuid := gen_random_uuid(); s uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, aud, role) values (u, p_name || '@push.example.test', 'authenticated', 'authenticated');
  insert into auth.sessions (id, user_id, created_at, updated_at) values (s, u, now(), now());
  insert into who values (p_name, u, s);
  return u;
end;
$$;
create function pg_temp.seen(p_name text, p_channel uuid) returns text language sql as $$
  select pg_temp.as_role('authenticated', format('select public.push_seen(%L)', p_channel), pg_temp.u(p_name), pg_temp.login(p_name));
$$;
create function pg_temp.addr(p_device text) returns text language sql immutable as $$ select 'https://fcm.googleapis.com/fcm/send/' || p_device $$;
create function pg_temp.pub(p text default 'P') returns text language sql immutable as $$ select 'B' || repeat(p, 86) $$;
create function pg_temp.subscribes(p_name text, p_device text, p_lang text default 'zh-Hant', p_endpoint text default null,
                                   p_origin text default 'https://app.botdle.com', p_vapid text default pg_temp.pub(), p_login uuid default null) returns text language sql as $$
  select pg_temp.as_role('service_role', format('select public.hub_push_subscribe(%L, %L, %L, %L, %L, %L, %L, %L)', pg_temp.u(p_name), coalesce(p_login, pg_temp.login(p_name)),
    coalesce(p_endpoint, pg_temp.addr(p_device)), 'B' || repeat('d', 86), repeat('a', 22), p_vapid, p_origin, p_lang));
$$;
create function pg_temp.k() returns text language sql stable as $$ select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_key' $$;
create function pg_temp.claim(p_limit int default 50) returns jsonb language sql as $$ select public.hub_push_claim(pg_temp.k(), p_limit)->'items' $$;
-- What a claim gives: device:kind:count, in order.
create function pg_temp.takes() returns text language sql as $$
  select coalesce(string_agg(split_part(i->'subscription'->>'endpoint', '/send/', 2) || ':' || (i->>'kind') || ':' || (i->>'count'), ' '
           order by i->'subscription'->>'endpoint', i->>'kind', (i->>'id')::bigint), '') from jsonb_array_elements(pg_temp.claim()) i;
$$;
create function pg_temp.result(p_id bigint, p_attempt int, p_outcome text, p_error text default null, p_after int default null) returns void language sql as $$
  select public.hub_push_result(pg_temp.k(), p_id, p_attempt, p_outcome, p_error, p_after);
$$;
-- Lets time pass for what is queued and what was seen.
create function pg_temp.pass(p interval) returns void language sql as $$
  update private.push_deliveries set created_at = created_at - p, next_attempt_at = next_attempt_at - p, sent_at = sent_at - p;
  update private.push_presence set seen_at = seen_at - p;
$$;
create function pg_temp.clear() returns void language sql as $$ delete from private.push_deliveries; delete from private.push_presence; delete from net.http_request_queue; $$;
create function pg_temp.calls() returns text language sql as $$ select count(*)::text from net.http_request_queue where url like '%/internal/push/send' $$;
create function pg_temp.states(p_message uuid) returns text language sql as $$
  select string_agg(state || coalesce('/' || last_error, ''), ' ' order by id) from private.push_deliveries where message_id = p_message;
$$;

create temp table t (ws uuid, gen uuid, side uuid, lock uuid, bot uuid, other uuid) on commit drop;
create function pg_temp.says(p_sender text, p_reply uuid default null, p_channel uuid default null, p_type text default 'text') returns uuid language plpgsql as $$
declare
  m uuid; b uuid := case p_sender when 'codex' then (select bot from t) when 'hermes' then (select other from t) end;
begin
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, body, reply_to_id, type)
  values ((select ws from t), coalesce(p_channel, (select gen from t)), case when p_sender = 'system' then 'system' when b is null then 'human' else 'agent' end::public.sender_kind,
          case when b is null then pg_temp.u(p_sender) end, b, 'secret words', p_reply, p_type::public.message_type)
  returning id into m;
  return m;
end;
$$;
-- Counted after what stands before it in the same expression: a plain subquery would not see that.
create function pg_temp.num(p_from text) returns text language plpgsql volatile as $$
declare
  n bigint;
begin
  execute 'select count(*) from ' || p_from into n;
  return n;
end;
$$;
-- A request, as the hub writes one: the message first, then the row.
create function pg_temp.asks(p_sender text, p_named uuid[] default '{}', p_reply uuid default null, p_expires timestamptz default null) returns uuid language plpgsql as $$
declare
  m uuid := pg_temp.says(p_sender, p_reply, null, 'approval_request');
begin
  insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, requested_by_user_id, approver_ids, expires_at)
  select x.workspace_id, x.channel_id, m, x.sender_agent_id, x.sender_user_id, p_named, p_expires from public.messages x where x.id = m;
  return m;
end;
$$;

-- ---- 1. Before anything is switched on ---------------------------------------
do $$
declare
  o uuid := pg_temp.person('owner'); adm uuid := pg_temp.person('admin'); a uuid := pg_temp.person('ann'); b uuid := pg_temp.person('ben');
  w uuid; g uuid; s uuid; l uuid; b1 uuid; b2 uuid; m uuid;
begin
  if not exists (select 1 from vault.secrets where name = 'botdle_api_url') then
    perform vault.create_secret('http://127.0.0.1:9/functions/v1/api', 'botdle_api_url');
  end if;
  w := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  select id into g from public.channels where workspace_id = w and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role) values (w, adm, 'admin'), (w, a, 'member'), (w, b, 'member');
  insert into public.channels (workspace_id, name, visibility) values (w, 'side-' || repeat('x', 60), 'private') returning id into s;
  insert into public.channels (workspace_id, name, visibility, e2e) values (w, 'locked', 'private', true) returning id into l;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', a), (w, g, 'human', b), (w, s, 'human', a);
  insert into public.agents (workspace_id, handle, display_name, created_by) values (w, 'codex', 'Codex', o) returning id into b1;
  insert into public.agents (workspace_id, handle, display_name, created_by) values (w, 'hermes', 'Hermes', o) returning id into b2;
  insert into t values (w, g, s, l, b1, b2);

  perform pg_temp.want('off: the page is told nothing', pg_temp.as_role('authenticated', $q$do $d$ begin
    if public.push_state() <> '{"offered": false}' then raise exception '%', public.push_state(); end if; end $d$ $q$, a, pg_temp.login('ann')), 'ok');
  perform pg_temp.want('off: nobody can subscribe', pg_temp.subscribes('ann', 'early'), '42501 push_off');
  perform pg_temp.want('on for everyone by default', (select concat_ws(' ', c.open_to_all, c.enabled, (select count(*) from private.push_people),
    (select d.column_default from information_schema.columns d where d.table_schema = 'private' and d.table_name = 'push_setup' and d.column_name = 'open_to_all')) from private.push_setup c), 't f 0 true');
  update private.push_setup set open_to_all = false; -- first with the list, which still works
  insert into private.push_people values (a);
  perform pg_temp.want('off: nor someone on the list', pg_temp.subscribes('ann', 'early'), '42501 push_off');
  -- A row that should not be there: still nothing.
  insert into private.push_subscriptions (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang) values (a, pg_temp.login('ann'), pg_temp.addr('early'), 'x', 'x', pg_temp.pub(), 'x', 'en');
  delete from net.http_request_queue;
  m := pg_temp.says('codex', pg_temp.says('ann'));
  perform private.push_tick();
  perform pg_temp.want('off: nothing is queued', (select count(*)::text from private.push_deliveries), '0');
  perform pg_temp.want('off: nothing is called, by a message or the every-minute job', (select count(*)::text from net.http_request_queue where url like '%/internal/push/%'), '0');
  perform pg_temp.want('off: a claim gives nothing, no key either', public.hub_push_claim(pg_temp.k(), 5)::text, '{"items": []}');
  delete from private.push_subscriptions;
end;
$$;

-- ---- 2. Switching on, and the keys -------------------------------------------
do $$
declare
  x text; r jsonb;
begin
  perform private.push_start();
  perform pg_temp.want('on: the key pair is asked for', (select count(*)::text from net.http_request_queue where url like '%/api/internal/push/keys' and headers->>'Authorization' = 'Bearer ' || pg_temp.k()), '1');
  perform private.push_tick();
  perform pg_temp.want('and asked for again every minute until it is there', (select count(*)::text from net.http_request_queue where url like '%/internal/push/keys'), '2');
  perform pg_temp.want('no keys yet: not offered', private.push_offered(pg_temp.u('ann'))::text, 'false');
  perform pg_temp.want('a wrong key saves nothing', pg_temp.outcome(format('select public.hub_push_keys_save(%L, %L, %L)', 'no', pg_temp.pub(), repeat('s', 43))), '28000 push_unauthorized');
  perform pg_temp.want('null is no key', pg_temp.outcome('select public.hub_push_claim(null, 5)'), '28000 push_unauthorized');
  perform pg_temp.want('half a key pair is refused', pg_temp.outcome(format('select public.hub_push_keys_save(%L, %L, null)', pg_temp.k(), pg_temp.pub())), '22023 push_malformed');
  r := public.hub_push_keys_save(pg_temp.k(), pg_temp.pub(), repeat('s', 43));
  perform pg_temp.want('the pair is saved', r->>'saved', 'true');
  r := public.hub_push_keys_save(pg_temp.k(), pg_temp.pub('Z'), repeat('z', 43));
  perform pg_temp.want('a second pair does not replace the first', (r->>'saved') || (r->>'public_key') || (select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_private_key'),
    'false' || pg_temp.pub() || repeat('s', 43));
  update private.push_setup set public_key = null;
  perform pg_temp.want('nor when only the private half is left', public.hub_push_keys_save(pg_temp.k(), pg_temp.pub('Z'), repeat('z', 43))->>'saved', 'false');
  update private.push_setup set public_key = pg_temp.pub();
  perform pg_temp.want('the private key is in no table', (select count(*)::text from private.push_setup c where c::text like '%sssss%'), '0');
  perform pg_temp.want('starting again asks for no keys', private.push_start(), 'On.');
  perform pg_temp.want('the status shows no secret', (private.push_status()::text ~ ('sssss|' || pg_temp.k()))::text, 'false');
end;
$$;

-- ---- 3. Subscribing ----------------------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); n int; x text; s uuid := gen_random_uuid(); oauth uuid := gen_random_uuid(); client uuid := gen_random_uuid(); r jsonb;
begin
  perform pg_temp.want('ann subscribes', pg_temp.subscribes('ann', 'phone'), 'ok');
  perform pg_temp.want('the same browser again is no second row', pg_temp.subscribes('ann', 'phone', 'fr'), 'ok');
  perform pg_temp.want('brought up to date, another language is English', (select string_agg(lang, ' ') from private.push_subscriptions), 'en');
  perform pg_temp.subscribes('ann', 'phone');
  perform pg_temp.want('not on the list', pg_temp.subscribes('ben', 'ben'), '42501 push_off');
  update private.push_setup set open_to_all = true;
  perform pg_temp.want('open to all: anyone', pg_temp.subscribes('ben', 'ben'), 'ok');
  update private.push_setup set open_to_all = false;
  perform pg_temp.want('another address of the site', pg_temp.subscribes('ann', 'x', p_origin => 'https://weiting-tw.github.io'), '22023 push_site');
  perform pg_temp.want('made with another key', pg_temp.subscribes('ann', 'x', p_vapid => pg_temp.pub('Q')), '55000 push_key');
  foreach x in array array['https://evil.example/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com@evil.example/x',
                           'https://fcm.googleapis.com:8443/x', 'https://evilpush.apple.com/x', 'https://127.0.0.1/x', 'https://evil.example/.push.apple.com/x',
                           E'https://web.push.apple.com/x\nhttps://evil.example', 'https://fcm.googleapis.com/' || repeat('x', 2048)] loop
    perform pg_temp.want('only a known push service: ' || left(x, 60), pg_temp.subscribes('ann', 'x', p_endpoint => x), '22023 push_host');
  end loop;
  foreach x in array array['https://web.push.apple.com/Qx', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x%3d'] loop
    perform pg_temp.want('known: ' || x, pg_temp.subscribes('ann', 'x', p_endpoint => x), 'ok');
  end loop;
  delete from private.push_subscriptions where endpoint not like '%fcm%';

  -- The sign-in.
  perform pg_temp.want('someone else''s sign-in', pg_temp.subscribes('ann', 'x', p_login => pg_temp.login('ben')), '28000 push_session');
  perform pg_temp.want('a sign-in that is gone', pg_temp.subscribes('ann', 'x', p_login => gen_random_uuid()), '28000 push_session');
  insert into auth.sessions (id, user_id, created_at, updated_at, not_after) values (s, a, now(), now(), now() - interval '1 second');
  perform pg_temp.want('a sign-in past its time', pg_temp.subscribes('ann', 'x', p_login => s), '28000 push_session');
  insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method) values (client, 'dynamic', 'http://localhost/cb', 'authorization_code', 'Agent', 'none');
  insert into auth.sessions (id, user_id, oauth_client_id, created_at, updated_at) values (oauth, a, client, now(), now());
  perform pg_temp.want('the sign-in of an MCP agent', pg_temp.subscribes('ann', 'x', p_login => oauth), '28000 push_session');

  -- Another person on the same browser.
  update private.push_setup set open_to_all = true;
  perform pg_temp.says('codex', pg_temp.says('ann'));
  perform pg_temp.want('one waits for ann', (select count(*)::text from private.push_deliveries where user_id = a), '1');
  perform pg_temp.want('ben takes over the browser', pg_temp.subscribes('ben', 'phone'), 'ok');
  perform pg_temp.want('and gets nothing of ann''s', (select count(*)::text from private.push_deliveries) || pg_temp.takes(), '0');
  perform pg_temp.want('ann no longer has it', (select count(*)::text from private.push_subscriptions where user_id = a), '0');
  update private.push_deliveries set user_id = a;
  perform pg_temp.outcome(format('select public.hub_push_unsubscribe(%L, %L)', a, pg_temp.addr('phone')));
  perform pg_temp.want('nobody unsubscribes someone else', (select count(*)::text from private.push_subscriptions where endpoint = pg_temp.addr('phone')), '1');
  perform private.push_stop();
  perform pg_temp.want('unsubscribing works when it is off', pg_temp.outcome(format('select public.hub_push_unsubscribe(%L, %L)', pg_temp.u('ben'), pg_temp.addr('phone')))
    || pg_temp.num(format('private.push_subscriptions where endpoint = %L', pg_temp.addr('phone'))), 'ok0');
  perform private.push_start();
  perform pg_temp.want('and twice', public.hub_push_unsubscribe(a, pg_temp.addr('phone'))::text, '{"ok": true}');

  -- 20 a person.
  delete from private.push_subscriptions;
  for n in 1..20 loop
    perform pg_temp.subscribes('ann', 'd' || n);
    update private.push_subscriptions set created_at = now() - interval '30 days' + make_interval(days => n) where endpoint = pg_temp.addr('d' || n);
  end loop;
  update private.push_subscriptions set last_ok_at = now() where endpoint in (pg_temp.addr('d1'), pg_temp.addr('d2'));
  perform pg_temp.subscribes('ann', 'd21');
  perform pg_temp.want('at most 20, and the one without success the longest goes', (select count(*) || ' ' || count(*) filter (where endpoint = pg_temp.addr('d3')) from private.push_subscriptions), '20 0');
  delete from private.push_subscriptions;
  perform pg_temp.clear();
end;
$$;

-- ---- 4. What the page may read and say ----------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); la uuid := pg_temp.login('ann'); g uuid := (select gen from t); s uuid := (select side from t); r jsonb;
begin
  perform pg_temp.subscribes('ann', 'phone');
  perform pg_temp.want('hide names', public.hub_push_settings(a, la, true)::text, '{"hide_names": true}');
  perform pg_temp.want('mute', public.hub_push_mute(a, la, g, true)::text, '{"muted": true}');
  perform pg_temp.want('mute twice', public.hub_push_mute(a, la, g, true)::text, '{"muted": true}');
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'session_id', la)::text, true);
  set local role authenticated;
  r := public.push_state();
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.want('the page''s state', r::text, jsonb_build_object('offered', true, 'site', 'https://app.botdle.com', 'public_key', pg_temp.pub(), 'hide_names', true, 'muted', jsonb_build_array(g), 'devices', 1)::text);
  perform public.hub_push_settings(a, la, false);
  perform public.hub_push_mute(a, la, g, false);
  perform pg_temp.want('unmuted', (select count(*)::text from private.push_mutes), '0');
  perform pg_temp.want('a channel ben can''t read can''t be muted by ben', pg_temp.outcome(format('select public.hub_push_mute(%L, %L, %L, true)', pg_temp.u('ben'), pg_temp.login('ben'), s)), 'P0002 push_channel');
  perform pg_temp.want('settings need a live sign-in', pg_temp.outcome(format('select public.hub_push_settings(%L, %L, true)', a, gen_random_uuid())), '28000 push_session');

  perform pg_temp.want('state: an MCP agent''s token', pg_temp.as_role('authenticated', 'select public.push_state()', a, la, gen_random_uuid()::text), '42501 sign in on the web page');
  perform pg_temp.want('state: a sign-in that is gone', pg_temp.as_role('authenticated', 'select public.push_state()', a, gen_random_uuid()), '28000 push_session');
  perform pg_temp.want('seen: a sign-in that is gone', pg_temp.as_role('authenticated', format('select public.push_seen(%L)', g), a, gen_random_uuid()), '28000 push_session');
  perform pg_temp.want('seen: a token without a sign-in', pg_temp.as_role('authenticated', format('select public.push_seen(%L)', g), a), '28000 push_session');
  perform pg_temp.want('seen: someone else''s sign-in', pg_temp.as_role('authenticated', format('select public.push_seen(%L)', g), a, pg_temp.login('ben')), '28000 push_session');
  perform pg_temp.want('seen: an MCP agent''s token', pg_temp.as_role('authenticated', format('select public.push_seen(%L)', g), a, la, gen_random_uuid()::text), '42501 sign in on the web page');
  perform pg_temp.want('seen: a channel ben can''t read', pg_temp.seen('ben', s), '42501 push_channel');
  perform pg_temp.want('none of these was noted', (select count(*)::text from private.push_presence), '0');
  perform pg_temp.want('seen', pg_temp.seen('ann', g) || pg_temp.num(format('private.push_presence where session_id = %L and channel_id = %L', la, g)), 'ok1');
  perform pg_temp.want('one channel per sign-in', pg_temp.seen('ann', s) || pg_temp.num('private.push_presence'), 'ok1');
  perform pg_temp.want('looking away', pg_temp.seen('ann', null) || pg_temp.num('private.push_presence'), 'ok0');
  update private.push_setup set open_to_all = false;
  perform pg_temp.want('seen does nothing for who is not offered it', pg_temp.seen('ben', g) || pg_temp.num('private.push_presence'), 'ok0');
  update private.push_setup set open_to_all = true;
end;
$$;

-- ---- 5. Who is told of a reply --------------------------------------------------
do $$
declare
  g uuid := (select gen from t); mine uuid := pg_temp.says('ann'); m uuid; i jsonb; r jsonb;
begin
  perform pg_temp.clear();
  perform pg_temp.subscribes('ben', 'ben', 'en');
  perform pg_temp.want('a message that answers nobody', pg_temp.states(pg_temp.says('codex')), null);
  perform pg_temp.want('answering a bot', pg_temp.states(pg_temp.says('codex', pg_temp.says('hermes'))), null);
  perform pg_temp.want('answering yourself', pg_temp.states(pg_temp.says('ann', mine)), null);
  perform pg_temp.want('the hub''s own notice', pg_temp.states(pg_temp.says('system', mine)), null);
  perform pg_temp.want('an approval request is no reply', pg_temp.states(pg_temp.says('codex', mine, null, 'approval_request')), null);
  perform pg_temp.want('none of these called', pg_temp.calls(), '0');

  m := pg_temp.says('codex', mine);
  perform pg_temp.want('a bot''s reply is queued', pg_temp.states(m), 'pending');
  perform pg_temp.want('and called for once', pg_temp.calls(), '1');
  perform pg_temp.want('the queue holds no words', (select count(*)::text from private.push_deliveries d where d::text like '%secret words%'), '0');
  r := public.hub_push_claim(pg_temp.k(), 50);
  i := r->'items'->0;
  perform pg_temp.want('the words never leave', (r::text like '%secret words%')::text, 'false');
  perform pg_temp.want('who and where', concat_ws(' ', i->>'kind', i->>'who', i->>'channel', i->>'count', i->>'plain', i->>'locked', i->>'lang', i->>'site', i->>'ttl', i->>'attempt', i->>'channel_id'),
    'reply @codex general 1 false false zh-Hant https://app.botdle.com 86400 1 ' || g);
  perform pg_temp.want('with the keys', concat_ws(' ', r->>'public_key', r->>'private_key', r->>'contact', r->>'signatures'), concat_ws(' ', pg_temp.pub(), repeat('s', 43), 'https://botdle.com', '{}'));
  perform pg_temp.want('a claimed one is not given twice', pg_temp.takes(), '');

  perform pg_temp.clear();
  m := pg_temp.says('ben', mine);
  perform pg_temp.want('a person without a name is their role', pg_temp.claim()->0->>'who', '成員');
  perform pg_temp.clear();
  m := pg_temp.says('ann', pg_temp.says('ben'));
  perform pg_temp.want('in the language of the device', pg_temp.claim()->0->>'who', 'A member');
  perform pg_temp.clear();
  update public.workspace_members set display_name = 'Ben Bell' where user_id = pg_temp.u('ben');
  perform pg_temp.says('ben', mine);
  perform pg_temp.want('a person with a name', pg_temp.claim()->0->>'who', 'Ben Bell');
  perform pg_temp.clear();
  update public.agents set handle = 'hermes' || repeat('s', 34) where id = (select other from t);
  m := pg_temp.says('hermes', pg_temp.says('ann', null, (select side from t)), (select side from t));
  i := pg_temp.claim()->0;
  perform pg_temp.want('names are cut to 40 characters', char_length(i->>'who') || ' ' || char_length(i->>'channel') || ' ' || left(i->>'who', 7), '40 40 @hermes');

  perform pg_temp.clear();
  perform pg_temp.subscribes('ann', 'laptop');
  m := pg_temp.says('codex', mine);
  perform pg_temp.want('every device, one call', pg_temp.calls() || ' ' || pg_temp.takes(), '1 laptop:reply:1 phone:reply:1');
  perform public.hub_push_unsubscribe(pg_temp.u('ann'), pg_temp.addr('laptop'));

  perform pg_temp.clear();
  perform public.hub_push_settings(pg_temp.u('ann'), pg_temp.login('ann'), true);
  m := pg_temp.says('codex', mine);
  r := public.hub_push_claim(pg_temp.k(), 50);
  i := r->'items'->0;
  perform pg_temp.want('hide names: neither who nor where', concat_ws(' ', i->>'plain', coalesce(i->>'who', '-'), coalesce(i->>'channel', '-')) || (r::text ~ 'codex|general')::text, 'true - -false');
  perform public.hub_push_settings(pg_temp.u('ann'), pg_temp.login('ann'), false);
end;
$$;

-- A 🔒 channel. Its messages need real envelopes, so the triggers that check them are off here.
do $$
declare
  l uuid := (select lock from t); w uuid := (select ws from t); b uuid := (select bot from t); q uuid; m uuid; r jsonb; i jsonb;
begin
  perform pg_temp.clear();
  set local session_replication_role = replica;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, l, 'human', pg_temp.u('ann'));
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (w, l, 'human', pg_temp.u('ann'), '') returning id into q;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body, reply_to_id) values (w, l, 'agent', b, '', q) returning id into m;
  set local session_replication_role = origin;
  perform private.push_queue('reply', m, l, b, array[pg_temp.u('ann')]);
  r := public.hub_push_claim(pg_temp.k(), 50);
  i := r->'items'->0;
  perform pg_temp.want('🔒 only that there is something new', concat_ws(' ', i->>'locked', coalesce(i->>'who', '-'), coalesce(i->>'channel', '-')) || (r::text ~ 'codex|"locked"[^:]')::text, 'true - -false');
end;
$$;

-- ---- 5b. The message that gives a task tells nobody -------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); o uuid := pg_temp.u('owner'); w uuid; g uuid; one uuid; two uuid; q uuid; task uuid; given uuid; m uuid;
begin
  select ws, gen into w, g from t;
  insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (w, 'one', 'One', o, 'members') returning id into one;
  insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (w, 'two', 'Two', o, 'members') returning id into two;
  insert into public.connectors (workspace_id, agent_id, mode, status) values (w, one, 'polling', 'connected'), (w, two, 'polling', 'connected');
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (w, g, 'agent', one), (w, g, 'agent', two) on conflict do nothing;
  q := pg_temp.says('ann');
  perform pg_temp.clear();
  perform pg_temp.says('codex', q);
  perform pg_temp.want('a reply to her message tells her', pg_temp.num('private.push_deliveries'), '1');
  perform pg_temp.clear();

  task := (public.hub_task_add(o, q, null, null, one, null)->>'task_id')::uuid;
  select message_id into given from public.tasks where id = task;
  perform pg_temp.want('given to a bot: a message that answers hers', (select (reply_to_id = q)::text || ' ' || type from public.messages where id = given), 'true task_request');
  perform pg_temp.want('... and tells nobody', pg_temp.num('private.push_deliveries'), '0');
  perform public.hub_task_give(o, task, two, 'please', null);
  perform pg_temp.want('given to another bot: nobody', pg_temp.num('private.push_deliveries'), '0');
  perform public.hub_task_decide(o, task, 'done', null);
  perform public.hub_task_decide(o, task, 'return', 'not yet');
  perform pg_temp.want('sent back: nobody', (select (message_id <> given)::text from public.tasks where id = task) || pg_temp.num('private.push_deliveries'), 'true0');

  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body, reply_to_id)
  values (w, g, 'human', o, 'task_request', '@one do this', q) returning id into m;
  perform pg_temp.want('a task_request that a person writes as a reply tells her, as before', (select count(*) from public.tasks where message_id = m)
    || pg_temp.num('private.push_deliveries'), '11');
  perform pg_temp.clear();
  task := (public.hub_task_add(a, pg_temp.says('ann'), null, null, one, null)->>'task_id')::uuid;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body, reply_to_id)
  select w, g, 'agent', one, 'done', x.message_id from public.tasks x where x.id = task;
  perform pg_temp.want('the bot''s answer tells who gave it the task', pg_temp.num('private.push_deliveries'), '1');
  delete from public.channel_members where agent_id in (one, two);
  perform pg_temp.clear();
end;
$$;

-- ---- 6. Who is told of an approval -------------------------------------------------
do $$
declare
  o uuid := pg_temp.u('owner'); adm uuid := pg_temp.u('admin'); a uuid := pg_temp.u('ann'); b uuid := pg_temp.u('ben'); m uuid; i jsonb; x text;
begin
  perform pg_temp.subscribes('owner', 'owner');
  perform pg_temp.subscribes('admin', 'admin');
  perform pg_temp.clear();
  perform pg_temp.asks('codex');
  perform pg_temp.want('nobody named: owner and admins', pg_temp.calls() || ' ' || pg_temp.takes(), '1 admin:approval:1 owner:approval:1');
  perform pg_temp.clear();
  perform pg_temp.asks('codex', array[b]);
  perform pg_temp.want('someone named: only them', pg_temp.takes(), 'ben:approval:1');
  perform pg_temp.clear();
  perform pg_temp.asks('codex', '{}', pg_temp.says('ann'));
  perform pg_temp.want('who started the work is not told, though the request answers them', pg_temp.takes(), 'admin:approval:1 owner:approval:1');
  perform pg_temp.clear();
  perform pg_temp.asks('admin');
  perform pg_temp.want('not the person who asks', pg_temp.takes(), 'owner:approval:1');

  perform pg_temp.clear();
  m := pg_temp.asks('codex', array[b], null, now() + interval '10 minutes');
  i := pg_temp.claim()->0;
  perform pg_temp.want('an approval says where, and is kept as long as it can be decided', concat_ws(' ', coalesce(i->>'who', '-'), i->>'channel', i->>'ttl'), '- general 600');

  perform pg_temp.clear();
  m := pg_temp.asks('codex', array[b]);
  update public.approvals set status = 'approved', decided_by = o, decided_at = now() where request_message_id = m;
  perform pg_temp.want('decided meanwhile: not sent', pg_temp.takes() || pg_temp.states(m), 'dropped/not_pending');
  m := pg_temp.asks('codex', array[b]);
  update public.approvals set status = 'cancelled' where request_message_id = m;
  perform pg_temp.want('taken back meanwhile: not sent', pg_temp.takes() || pg_temp.states(m), 'dropped/not_pending');
  m := pg_temp.asks('codex', array[b]);
  update public.approvals set expires_at = now() where request_message_id = m;
  perform pg_temp.want('past its time, not yet marked: not sent', pg_temp.takes() || pg_temp.states(m), 'dropped/not_pending');
  m := pg_temp.asks('codex');
  update public.workspace_members set role = 'member' where user_id = adm;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, gen, 'human', adm from t on conflict do nothing;
  perform pg_temp.want('no longer an admin: may not decide, not told', pg_temp.takes(), 'owner:approval:1');
  update public.workspace_members set role = 'admin' where user_id = adm;

  perform pg_temp.clear();
  m := pg_temp.asks('codex', array[b]);
  alter table public.channels disable trigger user;
  update public.channels set archived_at = now() where id = (select gen from t);
  perform pg_temp.want('archived: nothing can be decided there', pg_temp.takes() || pg_temp.states(m), 'dropped/archived');
  update public.channels set archived_at = null where id = (select gen from t);
  alter table public.channels enable trigger user;
  perform pg_temp.clear();
end;
$$;

-- ---- 7. Asked again right before the send ---------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); la uuid := pg_temp.login('ann'); g uuid := (select gen from t); mine uuid := pg_temp.says('ann'); m uuid;
begin
  m := pg_temp.says('codex', mine);
  perform public.hub_push_mute(a, la, g, true);
  perform pg_temp.want('muted meanwhile', pg_temp.takes() || pg_temp.states(m), 'dropped/muted');
  perform pg_temp.want('muted before: not queued', pg_temp.states(pg_temp.says('codex', mine)), null);
  perform public.hub_push_mute(a, la, g, false);
  m := pg_temp.says('codex', mine);
  delete from public.channel_members where user_id = a and channel_id = g;
  perform pg_temp.want('can no longer read the channel', pg_temp.takes() || pg_temp.states(m), 'dropped/no_access');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) select ws, gen, 'human', a from t;
  m := pg_temp.says('codex', mine);
  update private.push_setup set open_to_all = false;
  delete from private.push_people where user_id = a;
  perform pg_temp.want('taken off the list', pg_temp.takes() || pg_temp.states(m), 'dropped/off');
  perform pg_temp.want('and nothing new is queued', pg_temp.states(pg_temp.says('codex', mine)), null);
  insert into private.push_people values (a);
  m := pg_temp.says('codex', mine);
  perform private.push_stop();
  perform pg_temp.want('stopped: a claim gives nothing', pg_temp.takes() || pg_temp.states(m), 'pending');
  update private.push_deliveries set created_at = now() - interval '31 minutes';
  perform private.push_tick();
  perform private.push_start();
  perform pg_temp.want('started again: nothing old goes out', pg_temp.takes() || pg_temp.states(m), 'dropped/too_old');
  update private.push_setup set open_to_all = true;
  m := pg_temp.says('codex', mine);
  update private.push_setup set public_key = pg_temp.pub('Q');
  perform pg_temp.want('subscribed with an older key', pg_temp.takes() || pg_temp.states(m), 'dropped/old_key');
  perform pg_temp.want('and nothing is lost by it', (select count(*)::text from private.push_subscriptions where user_id = a), '1');
  update private.push_setup set public_key = pg_temp.pub();
  m := pg_temp.says('codex', mine);
  update private.push_deliveries set user_id = pg_temp.u('ben') where message_id = m;
  perform pg_temp.want('the subscription is not the recipient''s', pg_temp.takes() || pg_temp.states(m), 'dropped/other_person');
  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  update private.push_deliveries set created_at = now() - interval '30 minutes' where message_id = m;
  perform pg_temp.want('30 minutes old: given up', pg_temp.takes() || pg_temp.states(m), 'dropped/too_old');

  m := pg_temp.says('codex', mine);
  update auth.sessions set not_after = now() - interval '1 second' where id = la;
  perform pg_temp.want('the sign-in has ended: not sent, subscription gone', pg_temp.takes() || pg_temp.num(format('private.push_subscriptions where user_id = %L', a)), '0');
  update auth.sessions set not_after = null where id = la;
  perform pg_temp.subscribes('ann', 'phone');
  m := pg_temp.says('codex', mine);
  update auth.users set banned_until = now() + interval '1 day' where id = a;
  perform pg_temp.want('the account is banned: not sent, subscription gone', pg_temp.takes() || pg_temp.num(format('private.push_subscriptions where user_id = %L', a)), '0');
  update auth.users set banned_until = now() - interval '1 second' where id = a;
  perform pg_temp.subscribes('ann', 'phone');
  m := pg_temp.says('codex', mine);
  delete from auth.sessions where id = la;
  perform pg_temp.want('signed out: the subscription and what waits go at once', pg_temp.num(format('private.push_subscriptions where user_id = %L', a)) || pg_temp.num(format('private.push_deliveries where user_id = %L and message_id = %L', a, m)), '00');
  perform pg_temp.want('signed out: not sent, subscription gone', pg_temp.takes() || pg_temp.num(format('private.push_subscriptions where user_id = %L', a)), '0');
  insert into auth.sessions (id, user_id, created_at, updated_at) values (la, a, now(), now());
  perform pg_temp.subscribes('ann', 'phone');
  update auth.sessions set not_after = now() - interval '1 second' where id = la;
  perform private.push_tick();
  perform pg_temp.want('a sign-in past its time: the every-minute job removes it too', (select count(*)::text from private.push_subscriptions where user_id = a), '0');
  update auth.sessions set not_after = null where id = la;
  perform pg_temp.subscribes('ann', 'phone');
  perform pg_temp.clear();
end;
$$;

-- ---- 8. Seen --------------------------------------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); g uuid := (select gen from t); s uuid := (select side from t); mine uuid := pg_temp.says('ann'); m uuid; i jsonb; second uuid := gen_random_uuid();
begin
  perform pg_temp.subscribes('ann', 'laptop');
  perform pg_temp.seen('ann', g);
  perform pg_temp.pass('30 seconds');
  m := pg_temp.says('codex', mine);
  perform pg_temp.want('looking just before: waits, and calls nobody', pg_temp.takes() || pg_temp.states(m) || pg_temp.calls(), 'pending pending0');
  -- Also when it was queued as due: the claim asks as well.
  update private.push_deliveries set next_attempt_at = now();
  perform pg_temp.want('the claim puts it off for a minute', pg_temp.takes() || pg_temp.num('private.push_deliveries where next_attempt_at - created_at = interval ''1 minute'''), '2');
  perform pg_temp.pass('61 seconds');
  perform private.push_tick();
  perform pg_temp.want('a minute later the job calls', pg_temp.calls(), '1');
  perform pg_temp.want('and not seen since: sent', pg_temp.takes(), 'laptop:reply:1 phone:reply:1');

  perform pg_temp.clear();
  perform pg_temp.seen('ann', g);
  perform pg_temp.pass('30 seconds');
  m := pg_temp.says('codex', mine);
  perform pg_temp.pass('5 seconds');
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('seen after it came: on no device', pg_temp.states(m), 'dropped/seen dropped/seen');
  perform pg_temp.seen('ann', null);
  perform pg_temp.pass('2 minutes');
  perform pg_temp.want('and stays so when the page closes', pg_temp.takes(), '');

  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  perform pg_temp.pass('5 seconds');
  insert into private.push_presence values (pg_temp.login('ann'), a, g, now());
  perform pg_temp.want('the claim knows a later look too', pg_temp.takes() || pg_temp.states(m), 'dropped/seen dropped/seen');
  perform pg_temp.clear();
  insert into private.push_presence values (pg_temp.login('ann'), a, g, now() - interval '91 seconds');
  perform pg_temp.says('codex', mine);
  perform pg_temp.want('looked more than 90 seconds before: at once', pg_temp.takes(), 'laptop:reply:1 phone:reply:1');
  perform pg_temp.clear();
  perform pg_temp.seen('ann', s);
  perform pg_temp.says('codex', mine);
  perform pg_temp.want('looking at another channel: at once', pg_temp.takes(), 'laptop:reply:1 phone:reply:1');
  perform pg_temp.clear();
  perform pg_temp.seen('ben', g);
  perform pg_temp.says('codex', mine);
  perform pg_temp.want('someone else is looking: at once', pg_temp.takes(), 'laptop:reply:1 phone:reply:1');
  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  perform pg_temp.seen('ben', g);
  perform pg_temp.want('and settles nothing for ann', pg_temp.states(m), 'pending pending');
  perform pg_temp.clear();
  perform public.hub_push_unsubscribe(a, pg_temp.addr('laptop'));

  -- Seen while it is on its way.
  m := pg_temp.says('codex', mine);
  i := pg_temp.claim()->0;
  perform pg_temp.pass('1 second');
  perform pg_temp.seen('ann', g);
  perform pg_temp.result((i->>'id')::bigint, 1, 'retry', 'http_503');
  perform pg_temp.want('seen on its way, and failed: not tried again', pg_temp.states(m), 'dropped/seen');
  perform pg_temp.result((i->>'id')::bigint, 1, 'sent');
  perform pg_temp.want('seen on its way, and sent: counts as sent', pg_temp.states(m), 'sent');
  perform pg_temp.clear();
end;
$$;

-- ---- 9. Replies that follow each other ---------------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); mine uuid := pg_temp.says('ann'); m1 uuid; m2 uuid; m3 uuid; m4 uuid; i jsonb; j jsonb;
begin
  m1 := pg_temp.says('codex', mine);
  i := pg_temp.claim()->0;
  m2 := pg_temp.says('codex', mine);
  perform pg_temp.want('one is on its way: the next waits', pg_temp.takes(), '');
  perform pg_temp.result((i->>'id')::bigint, 1, 'sent');
  perform pg_temp.want('success is noted on the device', (select (last_ok_at = now())::text from private.push_subscriptions where user_id = a), 'true');
  m3 := pg_temp.says('codex', mine);
  perform pg_temp.want('one was sent just now: the next ones wait', pg_temp.takes(), '');
  perform pg_temp.says('hermes', mine);
  perform pg_temp.want('another sender does not wait', pg_temp.takes(), 'phone:reply:1');
  perform pg_temp.says('codex', pg_temp.says('ann', null, (select side from t)), (select side from t));
  perform pg_temp.want('nor another channel', pg_temp.takes(), 'phone:reply:1');
  perform pg_temp.asks('codex', array[a]);
  perform pg_temp.want('nor an approval of the same sender', pg_temp.takes(), 'phone:approval:1');
  perform pg_temp.pass('59 seconds');
  perform pg_temp.want('59 seconds: still waiting', pg_temp.takes(), '');
  delete from private.push_deliveries where message_id not in (m1, m2, m3);
  perform pg_temp.pass('2 seconds');
  j := pg_temp.claim();
  perform pg_temp.want('after a minute one for both, with the count', jsonb_array_length(j) || ' ' || (j->0->>'count'), '1 2');

  -- The one that stands for two fails; a third comes meanwhile.
  i := j->0;
  perform pg_temp.result((i->>'id')::bigint, 1, 'retry', 'http_503');
  perform pg_temp.want('failed: both wait for the next attempt', pg_temp.states(m2) || ' ' || pg_temp.states(m3), 'pending/http_503 pending/http_503');
  m4 := pg_temp.says('codex', mine);
  perform pg_temp.want('and the third with them', pg_temp.takes(), '');
  perform pg_temp.pass('61 seconds');
  j := pg_temp.claim();
  perform pg_temp.want('the next attempt tells of all three', jsonb_array_length(j) || ' ' || (j->0->>'count') || ' ' || (j->0->>'attempt'), '1 3 2');
  perform pg_temp.result((j->0->>'id')::bigint, 1, 'refused', 'http_400');
  perform pg_temp.want('a result of the attempt before is ignored', pg_temp.states(m2), 'pending/http_503');
  perform pg_temp.result((j->0->>'id')::bigint, 2, 'sent');
  perform pg_temp.want('sent for all three', concat_ws(' ', pg_temp.states(m2), pg_temp.states(m3), pg_temp.states(m4)), 'sent sent sent');
  perform pg_temp.result((j->0->>'id')::bigint, 2, 'retry', 'http_503');
  perform pg_temp.want('sent stays sent', pg_temp.states(m2), 'sent');
  perform pg_temp.pass('61 seconds');
  perform pg_temp.want('and nothing is sent twice', pg_temp.takes(), '');

  -- One of them can't be sent any more: the count is without it.
  perform pg_temp.clear();
  m1 := pg_temp.says('codex', mine); m2 := pg_temp.says('codex', mine); m3 := pg_temp.says('codex', mine);
  update private.push_deliveries set created_at = now() - interval '30 minutes' where message_id = m1;
  perform pg_temp.want('three at once, one too old: one for two', pg_temp.takes() || ' ' || pg_temp.states(m1), 'phone:reply:2 dropped/too_old');

  -- The sender died: nobody reports.
  perform pg_temp.pass('59 seconds');
  perform pg_temp.want('no result: left alone for a minute', pg_temp.takes(), '');
  perform pg_temp.pass('2 seconds');
  j := pg_temp.claim();
  perform pg_temp.want('then sent again, for both', (j->0->>'count') || ' ' || (j->0->>'attempt'), '2 2');

  -- The one that stands for the others is out of attempts, a later one is not.
  perform pg_temp.clear();
  m1 := pg_temp.says('codex', mine);
  update private.push_deliveries set attempt = 4;
  m2 := pg_temp.says('codex', mine);
  j := pg_temp.claim();
  perform pg_temp.want('the fifth attempt takes the new one along', (j->0->>'count') || ' ' || (j->0->>'attempt'), '2 5');
  perform pg_temp.result((j->0->>'id')::bigint, 5, 'retry', 'timeout');
  perform pg_temp.want('five attempts: given up, the later one goes on', pg_temp.states(m1) || ' ' || pg_temp.states(m2), 'failed/timeout pending/timeout');
  perform pg_temp.pass('5 minutes');
  j := pg_temp.claim();
  perform pg_temp.want('by itself', (j->0->>'count') || ' ' || (j->0->>'attempt'), '1 2');
  perform pg_temp.clear();

  -- A page that says "seen" for the first and closes: only what came later is told.
  m1 := pg_temp.says('codex', mine);
  perform pg_temp.pass('1 second');
  perform pg_temp.seen('ann', (select gen from t));
  perform pg_temp.pass('100 seconds');
  m2 := pg_temp.says('codex', mine);
  perform pg_temp.want('what was seen is not counted', pg_temp.takes(), 'phone:reply:1');
  perform pg_temp.clear();
end;
$$;

-- ---- 9b. Calling a person with @ -----------------------------------------------------------
create function pg_temp.mentions(p_sender text, p_people text[], p_reply uuid default null, p_channel uuid default null, p_type text default 'text') returns uuid language plpgsql as $$
declare
  m uuid; b uuid := case p_sender when 'codex' then (select bot from t) when 'hermes' then (select other from t) end;
begin
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, body, reply_to_id, type)
  values ((select ws from t), coalesce(p_channel, (select gen from t)), case when b is null then 'human' else 'agent' end::public.sender_kind,
          case when b is null then pg_temp.u(p_sender) end, b, 'secret words ' || (select string_agg('<@' || pg_temp.u(x) || '>', ' ') from unnest(p_people) x), p_reply, p_type::public.message_type)
  returning id into m;
  return m;
end;
$$;
do $$
declare
  a uuid := pg_temp.u('ann'); la uuid := pg_temp.login('ann'); b uuid := pg_temp.u('ben'); o uuid := pg_temp.u('owner');
  g uuid := (select gen from t); s uuid := (select side from t); w uuid := (select ws from t);
  mine uuid := pg_temp.says('ann'); m uuid; m2 uuid; i jsonb; r jsonb; n int; tok text; two uuid;
begin
  perform pg_temp.clear();
  m := pg_temp.mentions('codex', '{ann}');
  perform pg_temp.want('a mention is queued, and called for once', pg_temp.states(m) || pg_temp.calls(), 'pending1');
  r := public.hub_push_claim(pg_temp.k(), 50);
  i := r->'items'->0;
  perform pg_temp.want('mention: who and where', concat_ws(' ', i->>'kind', i->>'who', i->>'channel', i->>'count', i->>'ttl'), 'mention @codex general 1 86400');
  perform pg_temp.want('mention: the words never leave', (r::text like '%secret words%')::text, 'false');
  perform pg_temp.clear();
  perform pg_temp.mentions('ben', '{ann,ben,owner,ann}');
  perform pg_temp.want('a person''s: each of the called once, not the sender', pg_temp.calls() || ' ' || pg_temp.takes(), '1 owner:mention:1 phone:mention:1');
  perform pg_temp.clear();
  perform pg_temp.mentions('ann', '{ann}');
  perform pg_temp.want('calling yourself tells nobody', pg_temp.calls() || pg_temp.takes(), '0');
  perform pg_temp.mentions('codex', '{ben}', null, s);
  perform pg_temp.want('who can''t read the channel is not told', pg_temp.takes(), '');
  perform pg_temp.says('codex');
  perform pg_temp.want('a message that calls nobody tells nobody', pg_temp.takes(), '');
  perform pg_temp.mentions('codex', '{ann}', null, null, 'approval_request');
  perform pg_temp.want('nor does what an approval request quotes', pg_temp.takes(), '');

  -- A reply as well.
  m := pg_temp.mentions('codex', '{ann}', mine);
  perform pg_temp.want('a reply that also calls its person is one, a mention', pg_temp.states(m) || pg_temp.calls() || ' ' || pg_temp.takes(), 'pending1 phone:mention:1');
  perform pg_temp.clear();
  perform pg_temp.mentions('codex', '{ben}', mine);
  perform pg_temp.want('a reply that calls someone else: a reply for one, a mention for the other', pg_temp.takes(), 'ben:mention:1 phone:reply:1');

  -- What is asked again, and what keeps it back.
  perform pg_temp.clear();
  m := pg_temp.mentions('hermes', '{ann}');
  perform public.hub_push_mute(a, la, g, true);
  perform pg_temp.want('mention: muted meanwhile', pg_temp.takes() || pg_temp.states(m), 'dropped/muted');
  perform pg_temp.want('mention: muted before, not queued', pg_temp.states(pg_temp.mentions('hermes', '{ann}')), null);
  perform public.hub_push_mute(a, la, g, false);
  m := pg_temp.mentions('hermes', '{ann}');
  delete from public.channel_members where user_id = a and channel_id = g;
  perform pg_temp.want('mention: left the channel meanwhile', pg_temp.takes() || pg_temp.states(m), 'dropped/no_access');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', a);
  m := pg_temp.mentions('hermes', '{ann}');
  delete from public.workspace_members where user_id = a and workspace_id = w;
  perform pg_temp.want('mention: left the workspace meanwhile', pg_temp.takes() || pg_temp.states(m), 'dropped/no_access');
  insert into public.workspace_members (workspace_id, user_id, role) values (w, a, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id) values (w, g, 'human', a), (w, s, 'human', a) on conflict do nothing;
  perform pg_temp.clear();
  perform pg_temp.seen('ann', g);
  m := pg_temp.mentions('hermes', '{ann}');
  perform pg_temp.want('mention: looking at the channel, it waits', pg_temp.takes() || pg_temp.states(m) || pg_temp.calls(), 'pending0');
  perform pg_temp.pass('5 seconds');
  perform pg_temp.seen('ann', g);
  perform pg_temp.want('mention: and seen, it is not sent', pg_temp.states(m), 'dropped/seen');
  perform pg_temp.clear();
  perform public.hub_push_settings(a, la, true);
  perform pg_temp.mentions('hermes', '{ann}');
  i := pg_temp.claim()->0;
  perform pg_temp.want('mention: hide names', concat_ws(' ', i->>'kind', i->>'plain', coalesce(i->>'who', '-'), coalesce(i->>'channel', '-')), 'mention true - -');
  perform public.hub_push_settings(a, la, false);

  -- One after another. ben sends: a bot would come to its limit.
  perform pg_temp.clear();
  perform pg_temp.mentions('ben', '{ann}');
  i := pg_temp.claim()->0;
  perform pg_temp.says('ben', mine);
  perform pg_temp.want('a mention is on its way: a reply waits', pg_temp.takes(), '');
  perform pg_temp.result((i->>'id')::bigint, 1, 'sent');
  perform pg_temp.pass('59 seconds');
  perform pg_temp.mentions('ben', '{ann}');
  perform pg_temp.want('59 seconds after it was sent: still', pg_temp.takes(), '');
  perform pg_temp.pass('2 seconds');
  i := pg_temp.claim();
  perform pg_temp.want('after a minute one for both, mixed', concat_ws(' ', jsonb_array_length(i), i->0->>'kind', i->0->>'count', i->0->>'who'), '1 mixed 2 Ben Bell');
  perform pg_temp.mentions('ben', '{ann}');
  perform pg_temp.result((i->0->>'id')::bigint, 1, 'sent');
  perform pg_temp.want('sent for both', (select string_agg(kind || ' ' || state, ', ' order by id) from private.push_deliveries), 'mention sent, reply sent, mention sent, mention pending');
  perform pg_temp.want('what came meanwhile waits from now on', pg_temp.takes() || (select (next_attempt_at = now() + interval '1 minute')::text from private.push_deliveries where state = 'pending'), 'true');
  perform pg_temp.clear();
  perform pg_temp.mentions('ben', '{ann}'); perform pg_temp.mentions('ben', '{ann}'); perform pg_temp.mentions('codex', '{ann}');
  perform pg_temp.asks('hermes', array[a]);
  perform pg_temp.want('mentions alone stay mentions; other senders and approvals are apart', pg_temp.takes(), 'phone:approval:1 phone:mention:2 phone:mention:1');
  perform pg_temp.clear();
  perform pg_temp.says('ben', mine); perform pg_temp.says('ben', mine);
  perform pg_temp.want('and replies replies', pg_temp.takes(), 'phone:reply:2');
  perform pg_temp.clear();
  m := pg_temp.says('ben', mine); m2 := pg_temp.mentions('ben', '{ann}');
  update private.push_deliveries set created_at = now() - interval '30 minutes' where message_id = m;
  perform pg_temp.want('a reply that is too old makes no mix', pg_temp.takes(), 'phone:mention:1');

  -- A bot that calls too often.
  perform pg_temp.clear();
  delete from public.messages where sender_agent_id = (select bot from t);
  for n in 1..7 loop
    m := pg_temp.mentions('codex', '{ann,ben}');
  end loop;
  perform pg_temp.want('the seventh in an hour is posted and tells nobody', coalesce(pg_temp.states(m), '-') || ' ' || pg_temp.num('private.push_deliveries'), '- 12');
  perform pg_temp.want('six are one', pg_temp.takes(), 'ben:mention:6 phone:mention:6');
  perform pg_temp.clear();
  m := pg_temp.mentions('codex', '{ann}', mine);
  perform pg_temp.want('one that answers her tells of the answer, as it always did', pg_temp.takes(), 'phone:reply:1');

  -- Through the hub: the same call twice, a task, and the task given to another bot.
  perform pg_temp.clear();
  tok := public.hub_pair_token(public.hub_connect_create(o, w, 'runner', null, array[g], '[]')->>'connect_code')->>'token';
  perform public.hub_pair_token(public.hub_connect_create(o, w, 'walker', null, array[g], '[]')->>'connect_code');
  perform public.hub_pair_token(public.hub_connect_create(o, w, 'rider', null, array[g], '[]')->>'connect_code');
  select id into two from public.agents where workspace_id = w and handle = 'rider';
  perform public.hub_send_message(tok, g, 'done <@owner>', 'once', null, null);
  perform pg_temp.want('sent again it tells no second time', (public.hub_send_message(tok, g, 'done <@owner>', 'once', null, null)->>'duplicate') || ' ' || pg_temp.takes(), 'true owner:mention:1');
  perform pg_temp.clear();
  r := public.hub_send_task(tok, g, '@walker please, for <@' || a || '>', 'task', null, null, null);
  perform pg_temp.want('a task that calls someone', pg_temp.takes(), 'phone:mention:1');
  perform pg_temp.clear();
  perform public.hub_reassign_task(o, (select id from public.task_assignments where message_id = (r->>'message_id')::uuid), two, null);
  perform pg_temp.want('given to another bot: nobody is told again', pg_temp.takes(), '');
  delete from public.agents where workspace_id = w and handle in ('runner', 'walker', 'rider');

  -- Off, or broken.
  perform pg_temp.clear();
  perform private.push_stop();
  perform pg_temp.mentions('hermes', '{ann}');
  perform pg_temp.want('off: no mention is queued', pg_temp.num('private.push_deliveries') || pg_temp.calls(), '00');
  perform private.push_start();
  alter table private.push_deliveries add constraint broken check (false) not valid;
  m := pg_temp.mentions('ben', '{ann}');
  perform pg_temp.want('a broken queue stops no message that calls someone', (select count(*)::text from public.messages where id = m), '1');
  alter table private.push_deliveries drop constraint broken;
  perform pg_temp.clear();
end;
$$;

-- ---- 10. Failures ------------------------------------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); mine uuid := pg_temp.says('ann'); m uuid; i jsonb; n int; waits text := ''; x record;
begin
  m := pg_temp.says('codex', mine);
  for n in 1..5 loop
    i := pg_temp.claim()->0;
    perform pg_temp.result((i->>'id')::bigint, n, 'retry', 'http_500');
    waits := waits || (select case when state = 'pending' then extract(epoch from next_attempt_at - now())::int / 60 || ' ' else state end from private.push_deliveries where message_id = m);
    update private.push_deliveries set next_attempt_at = now() where message_id = m;
  end loop;
  perform pg_temp.want('five attempts, 1, 2, 3 and 4 minutes apart', waits, '1 2 3 4 failed');
  perform pg_temp.want('and no sixth', pg_temp.takes(), '');

  for x in select * from (values (5, '60'), (300, '300'), (1500, '1500'), (86400, '86400'), (-1, '60'), (2147483647, '2147483647')) v (after, want) loop
    perform pg_temp.clear();
    m := pg_temp.says('codex', mine);
    i := pg_temp.claim()->0;
    perform pg_temp.result((i->>'id')::bigint, 1, 'retry', 'http_429', x.after);
    perform pg_temp.want('Retry-After ' || x.after, (select extract(epoch from next_attempt_at - now())::int::text from private.push_deliveries where message_id = m), x.want);
  end loop;
  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  i := pg_temp.claim()->0;
  update private.push_deliveries set created_at = now() - interval '25 minutes';
  perform pg_temp.result((i->>'id')::bigint, 1, 'retry', 'http_429', 600);
  perform pg_temp.want('the next attempt would be after 30 minutes: given up now', pg_temp.states(m), 'failed/http_429');
  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  i := pg_temp.claim()->0;
  perform pg_temp.result((i->>'id')::bigint, 1, 'refused', 'http_403');
  perform pg_temp.want('refused for good: not tried again, the device stays', pg_temp.states(m) || pg_temp.num(format('private.push_subscriptions where user_id = %L', a)), 'failed/http_403' || 1);
  perform pg_temp.clear();
  m := pg_temp.says('codex', mine);
  i := pg_temp.claim()->0;
  perform pg_temp.result((i->>'id')::bigint, 1, 'retry', 'error sending request for url (https://fcm.googleapis.com/fcm/send/phone)');
  perform pg_temp.want('no address gets into last_error', pg_temp.states(m), 'pending/other');
  perform pg_temp.want('the table refuses one too', pg_temp.outcome($q$update private.push_deliveries set last_error = 'https://fcm.googleapis.com/x'$q$), '23514 new row for relation "push_deliveries" violates check constraint "push_deliveries_last_error_check"');
  perform pg_temp.want('the status shows codes', private.push_status()->>'errors', '{"other": 1}');
  perform pg_temp.want('an outcome nobody knows', pg_temp.outcome(format('select public.hub_push_result(%L, 1, 1, ''fine'', null, null)', pg_temp.k())), '22023 push_malformed');
  perform pg_temp.want('a result needs the key', pg_temp.outcome('select public.hub_push_result(''no'', 1, 1, ''sent'', null, null)'), '28000 push_unauthorized');
  perform pg_temp.result((i->>'id')::bigint, 7, 'gone');
  perform pg_temp.want('gone, of another attempt: ignored', (select count(*)::text from private.push_subscriptions where user_id = a), '1');
  perform pg_temp.result((i->>'id')::bigint, 1, 'gone');
  perform pg_temp.want('gone: the subscription and its queue go', (select count(*) from private.push_subscriptions where user_id = a) || ' ' || pg_temp.num('private.push_deliveries'), '0 0');
  perform pg_temp.subscribes('ann', 'phone');

  perform pg_temp.want('a claim keeps to its limit', (select string_agg(jsonb_array_length(q.c)::text, ' ') from (
    select pg_temp.claim(1) as c from (select pg_temp.says('codex', mine), pg_temp.says('hermes', mine) offset 0) z, generate_series(1, 3)) q), '1 1 0');
  perform pg_temp.clear();

  -- A message is posted whatever happens here.
  alter table private.push_deliveries add constraint broken check (false) not valid;
  m := pg_temp.says('codex', mine);
  perform pg_temp.want('a broken queue stops no message', (select count(*)::text from public.messages where id = m), '1');
  m := pg_temp.asks('codex');
  perform pg_temp.want('and no approval', (select count(*)::text from public.approvals where request_message_id = m), '1');
  alter table private.push_deliveries drop constraint broken;
  delete from vault.secrets where name = 'botdle_api_url';
  m := pg_temp.says('codex', mine);
  perform pg_temp.want('without the function''s address it waits in the queue', pg_temp.states(m) || pg_temp.calls(), 'pending0');
  perform pg_temp.want('and switching on says what is missing', pg_temp.outcome('select private.push_start()'), 'P0001 add the Vault secret botdle_api_url first, see supabase/README.md');
  perform pg_temp.clear();
end;
$$;

-- ---- 11. The test notification, and signatures ----------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann'); la uuid := pg_temp.login('ann'); r jsonb; n int;
  test text := format('select public.hub_push_test(%L, %L, %L)', a, la, pg_temp.addr('phone'));
  sig text := 'vapid t=signed.one, k=' || pg_temp.pub(); h text := 'fcm.googleapis.com';
begin
  r := public.hub_push_test(a, la, pg_temp.addr('phone'));
  perform pg_temp.want('a test gets what it needs', concat_ws(' ', r->'subscription'->>'endpoint', r->>'site', r->>'lang', r->>'private_key', r->>'signatures'),
    concat_ws(' ', pg_temp.addr('phone'), 'https://app.botdle.com', 'zh-Hant', repeat('s', 43), '{}'));
  perform pg_temp.want('someone else''s device', pg_temp.outcome(format('select public.hub_push_test(%L, %L, %L)', a, la, pg_temp.addr('ben'))), 'P0002 push_gone');
  for n in 2..5 loop perform pg_temp.outcome(test); end loop;
  perform pg_temp.want('five tests in ten minutes', pg_temp.outcome(test), '54000 push_rate');
  update private.push_tests set created_at = created_at - interval '11 minutes';
  perform pg_temp.want('later again', pg_temp.outcome(test), 'ok');
  update private.push_subscriptions set last_ok_at = null;
  perform public.hub_push_test_result(a, pg_temp.addr('phone'), 'sent');
  perform pg_temp.want('a test that arrived counts as success', (select (last_ok_at is not null)::text from private.push_subscriptions where user_id = a), 'true');

  perform pg_temp.want('a signature needs the key', pg_temp.outcome(format('select public.hub_push_signature_save(''no'', %L, %L, %L)', h, sig, now() + interval '12 hours')), '28000 push_unauthorized');
  perform pg_temp.want('one with another key is refused', pg_temp.outcome(format('select public.hub_push_signature_save(%L, %L, %L, %L)', pg_temp.k(), h, 'vapid t=x, k=' || pg_temp.pub('Z'), now() + interval '12 hours')), '22023 push_malformed');
  perform pg_temp.want('one for more than a day too', pg_temp.outcome(format('select public.hub_push_signature_save(%L, %L, %L, %L)', pg_temp.k(), h, sig, now() + interval '25 hours')), '22023 push_malformed');
  perform public.hub_push_signature_save(pg_temp.k(), h, sig, now() + interval '12 hours');
  perform pg_temp.want('a saved one is given with a claim', (select public.hub_push_claim(pg_temp.k(), 5)->'signatures'->h->>'header' from (select pg_temp.says('codex', pg_temp.says('ann')) offset 0) z where z is not null), sig);
  perform pg_temp.want('it is in no table', (select count(*)::text from private.push_signatures g where g::text like '%signed%'), '0');
  perform public.hub_push_test_signature(a, la, h, replace(sig, 'one', 'two'), now() + interval '12 hours');
  perform pg_temp.want('the test''s own replaces it', public.hub_push_test(a, la, pg_temp.addr('phone'))->'signatures'->h->>'header', replace(sig, 'one', 'two'));
  perform pg_temp.want('not for a service where the person has no device', pg_temp.outcome(format('select public.hub_push_test_signature(%L, %L, ''web.push.apple.com'', %L, %L)', a, la, sig, now() + interval '1 hour')), 'P0002 push_gone');
  perform pg_temp.want('nor on a sign-in that is gone', pg_temp.outcome(format('select public.hub_push_test_signature(%L, %L, %L, %L, %L)', a, gen_random_uuid(), h, sig, now() + interval '1 hour')), '28000 push_session');
  update private.push_setup set contact = 'https://other.example';
  perform pg_temp.want('another contact: signed anew', private.push_keys(array[h])->>'signatures', '{}');
  update private.push_setup set contact = 'https://botdle.com';
  update private.push_signatures set expires_at = now() + interval '9 minutes';
  perform pg_temp.want('about to end: signed anew', private.push_keys(array[h])->>'signatures', '{}');
  update private.push_signatures set expires_at = now() - interval '1 second';
  perform private.push_tick();
  perform pg_temp.want('ended: gone from Vault', (select count(*)::text from vault.secrets where name like 'botdle\_push\_signature\_%'), '0');

  perform private.push_stop();
  perform pg_temp.want('off: no test either', pg_temp.outcome(test), '42501 push_off');
  perform pg_temp.want('off: no signature', pg_temp.outcome(format('select public.hub_push_test_signature(%L, %L, %L, %L, %L)', a, la, h, sig, now() + interval '1 hour')), '42501 push_off');
  perform pg_temp.want('off keeps keys and devices', (private.push_status()->>'keys') || pg_temp.num(format('private.push_subscriptions where user_id = %L', a)), 'true1');
  update private.push_setup set enabled = true;
  delete from vault.secrets where name = 'botdle_push_private_key';
  perform pg_temp.want('a lost private key takes no attempt away', pg_temp.outcome(format('select public.hub_push_claim(%L, 5)', pg_temp.k())), '55000 push_keys');
  perform public.hub_push_test_result(a, pg_temp.addr('phone'), 'gone');
  perform pg_temp.want('a test to a device that is gone removes it', (select count(*)::text from private.push_subscriptions where user_id = a), '0');
end;
$$;

-- ---- 12. Rights, clean-up, deleting an account ---------------------------------------------
do $$
declare
  a uuid := pg_temp.u('ann');
begin
  perform pg_temp.want('no table is open to anyone', (select string_agg(k.relname || ' ' || r, ', ') from pg_class k, unnest(array['anon', 'authenticated', 'service_role']) r
    where k.relnamespace = 'private'::regnamespace and k.relkind = 'r' and k.relname like 'push\_%' and (not k.relrowsecurity or has_table_privilege(r, k.oid, 'select, insert, update, delete, truncate'))), null);
  perform pg_temp.want('nine tables', (select count(*)::text from pg_class where relnamespace = 'private'::regnamespace and relkind = 'r' and relname like 'push\_%'), '9');
  perform pg_temp.want('a page can call these two and nothing else', (select string_agg(p.proname || ' ' || r, ', ' order by p.proname, r) from pg_proc p, unnest(array['anon', 'authenticated']) r
    where p.pronamespace in ('private'::regnamespace, 'public'::regnamespace) and (p.proname like 'push\_%' or p.proname like 'hub\_push\_%') and has_function_privilege(r, p.oid, 'execute')),
    'push_seen authenticated, push_state authenticated');
  perform pg_temp.want('the api function only hub_push_*', (select string_agg(p.proname, ', ' order by p.proname) from pg_proc p
    where p.pronamespace in ('private'::regnamespace, 'public'::regnamespace) and (p.proname like 'push\_%' or p.proname like 'hub\_push\_%') and has_function_privilege('service_role', p.oid, 'execute')),
    'hub_push_claim, hub_push_keys_save, hub_push_mute, hub_push_result, hub_push_settings, hub_push_signature_save, hub_push_subscribe, hub_push_test, hub_push_test_result, hub_push_test_signature, hub_push_unsubscribe');
  perform pg_temp.want('every function has its search_path', (select string_agg(p.proname, ', ') from pg_proc p
    where p.pronamespace in ('private'::regnamespace, 'public'::regnamespace) and (p.proname like 'push\_%' or p.proname like 'hub\_push\_%') and not coalesce(p.proconfig, '{}') @> array['search_path=""']), null);

  -- The hub's API loads safeupdate, which this session can't: it refuses these with 21000.
  perform pg_temp.want('no function updates or deletes without a condition', (select string_agg(p.proname || ': ' || x.m[1], ', ') from pg_proc p, regexp_matches(p.prosrc, '(?:^|\n)\s*((?:update|delete from)\s[^;]*;)', 'g') x (m)
    where p.pronamespace in ('private'::regnamespace, 'public'::regnamespace) and (p.proname like 'push\_%' or p.proname like 'hub\_push\_%') and x.m[1] !~ '\swhere\s'), null);

  perform pg_temp.subscribes('ann', 'phone');
  perform pg_temp.says('codex', pg_temp.says('ann'));
  insert into private.push_presence values (pg_temp.login('ann'), a, (select gen from t), now() - interval '61 minutes');
  update private.push_deliveries set state = 'sent', created_at = now() - interval '25 hours';
  insert into private.push_tests values (a, now() - interval '61 minutes');
  perform private.push_tick();
  perform pg_temp.want('old rows are cleaned up', (select count(*) from private.push_deliveries) || ' ' || pg_temp.num('private.push_presence') || ' ' || (select count(*) from private.push_tests where created_at < now() - interval '1 hour'), '0 0 0');
  perform pg_temp.want('what belongs to a sign-in goes with it', (select string_agg(conrelid::regclass || ' ' || confdeltype::text, ', ' order by conrelid::regclass::text) from pg_constraint
    where contype = 'f' and confrelid = 'auth.sessions'::regclass and connamespace = 'private'::regnamespace and conname like 'push\_%'), 'private.push_presence c, private.push_subscriptions c');
  perform pg_temp.want('it runs every minute', (select string_agg(schedule || command, ' ') from cron.job where jobname = 'botdle-push'), '* * * * *select private.push_tick()');

  perform pg_temp.says('codex', pg_temp.says('ann'));
  delete from public.messages where reply_to_id is not null;
  perform pg_temp.want('a deleted message takes its queue along', (select count(*)::text from private.push_deliveries), '0');
  perform pg_temp.subscribes('ann', 'phone');
  perform public.hub_push_mute(a, pg_temp.login('ann'), (select gen from t), true);
  perform public.hub_push_settings(a, pg_temp.login('ann'), true);
  delete from public.workspace_members where user_id = a;
  delete from public.channel_members where user_id = a;
  set local session_replication_role = replica; -- the audit log keeps an account from going otherwise: account_deletion.sql
  update public.audit_log set actor_user_id = null where actor_user_id = a;
  set local session_replication_role = origin;
  delete from auth.users where id = a;
  perform pg_temp.want('nothing is left of a deleted account', concat_ws(' ', (select count(*) from private.push_subscriptions where user_id = a), (select count(*) from private.push_mutes where user_id = a),
    (select count(*) from private.push_settings where user_id = a), (select count(*) from private.push_people where user_id = a), (select count(*) from private.push_presence where user_id = a)), '0 0 0 0 0');
end;
$$;

do $$
declare
  bad text;
begin
  select string_agg('FAIL ' || name || ': ' || got, chr(10) order by n) into bad from results where not ok;
  if bad is not null then
    raise exception E'% of % push checks failed\n%', (select count(*) from results where not ok), (select count(*) from results), bad;
  end if;
  raise notice 'push: all % checks passed', (select count(*) from results);
end;
$$;
rollback;
