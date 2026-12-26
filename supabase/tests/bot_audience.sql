-- Checks for the bot_audience migration. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything
-- is rolled back. Runs every check, then raises if any failed.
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
-- 'ok' or the SQLSTATE of a statement run as a signed-in person.
create function pg_temp.as_user(p_user uuid, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := pg_temp.outcome(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end;
$$;
create function pg_temp.person(p_tag text) returns uuid language sql as $$
  insert into auth.users (id, email, aud, role)
  values (gen_random_uuid(), 'aud-' || p_tag || '-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id;
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_reply uuid default null,
                            p_type public.message_type default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, reply_to_id, type)
  values (p_ws, p_ch, 'human', p_user, p_body, p_reply, p_type) returning id;
$$;
create function pg_temp.bot(p_user uuid, p_ws uuid, p_ch uuid, p_handle text, p_tokname text) returns uuid language plpgsql as $$
declare tok text; id_ uuid;
begin
  tok := public.hub_pair_token(public.hub_connect_create(p_user, p_ws, p_handle, p_handle, array[p_ch], '[]')->>'connect_code')->>'token';
  select a.id into id_ from public.agents a where a.workspace_id = p_ws and a.handle = p_handle;
  insert into bots values (p_tokname, id_, tok);
  return id_;
end;
$$;
create temp table bots (k text primary key, id uuid, tok text);
create function pg_temp.id(p_k text) returns uuid language sql as $$ select id from bots where k = p_k $$;
create function pg_temp.tok(p_k text) returns text language sql as $$ select tok from bots where k = p_k $$;
-- A bot speaks by itself.
create function pg_temp.post(p_k text, p_ch uuid, p_body text) returns uuid language sql as $$
  select (public.hub_send_message(pg_temp.tok(p_k), p_ch, p_body, null, null, 'text')->>'message_id')::uuid;
$$;
-- As a bot that listens only to its owner, without ending what waits: then only
-- the work of others that it holds stands in the way.
create function pg_temp.post_as_owners(p_k text, p_ch uuid, p_body text) returns uuid language plpgsql as $$
declare r uuid;
begin
  update public.agents set audience = 'owner' where id = pg_temp.id(p_k);
  r := pg_temp.post(p_k, p_ch, p_body);
  update public.agents set audience = 'members' where id = pg_temp.id(p_k);
  return r;
end;
$$;
create function pg_temp.event(p_msg uuid, p_k text) returns bigint language sql as $$
  select id from public.delivery_events where message_id = p_msg and agent_id = pg_temp.id(p_k) limit 1;
$$;
-- A bot answers the event it has for a message.
create function pg_temp.answer(p_k text, p_msg uuid, p_body text, p_type text default 'text') returns uuid language plpgsql as $$
declare ev bigint := pg_temp.event(p_msg, p_k);
begin
  if ev is null then
    raise exception 'no event of % for that message (test set-up)', p_k;
  end if;
  return (public.hub_send_message(pg_temp.tok(p_k), null, p_body, null, ev, p_type)->>'message_id')::uuid;
end;
$$;
-- 'woken', or why not, or 'nothing'.
create function pg_temp.woke(p_msg uuid, p_k text) returns text language sql as $$
  select coalesce((select 'woken' from public.delivery_events where message_id = p_msg and agent_id = pg_temp.id(p_k) limit 1),
                  (select string_agg(reason_code::text, ',') from public.message_state_log
                    where message_id = p_msg and state = 'failed' and detail->>'agent_id' = pg_temp.id(p_k)::text),
                  'nothing');
$$;
-- Nothing is held any more.
create function pg_temp.clear(p_ws uuid) returns void language sql as $$
  update public.delivery_events set state = 'replied' where workspace_id = p_ws and state not in ('replied', 'failed');
  -- A task that went on to another bot counts for a day, or until the first one answers.
  update public.task_assignments set closed_at = closed_at - interval '1 day' where workspace_id = p_ws and state = 'reassigned';
  update public.tasks set state_at = state_at - interval '1 day' where workspace_id = p_ws;
$$;
create function pg_temp.state(p_msg uuid, p_k text) returns text language sql as $$
  select state::text from public.delivery_events where message_id = p_msg and agent_id = pg_temp.id(p_k);
$$;
create function pg_temp.aud(p_user uuid, p_k text, p_aud text) returns jsonb language sql as $$
  select public.hub_set_bot_audience(p_user, pg_temp.id(p_k), p_aud);
$$;

do $test$
declare
  a uuid := pg_temp.person('a');   -- owner
  b uuid := pg_temp.person('b');   -- admin
  m uuid := pg_temp.person('m');   -- member
  x uuid := pg_temp.person('x');   -- outsider
  ws uuid; gen uuid; r jsonb; got text; k text;
  m0 uuid; m1 uuid; m2 uuid; m3 uuid; old uuid; q uuid; e bigint; asg bigint; ap jsonb;
  w1 uuid; w2 uuid; w3 uuid; w4 uuid; w5 uuid; w6 uuid;
begin
  ws := (public.hub_bootstrap(a)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, b, 'admin'), (ws, m, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';
  update public.channels set hop_limit = 20 where id = gen;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', m, 'post')
    on conflict do nothing;
  perform pg_temp.bot(a, ws, gen, 'a-own', 'own');
  perform pg_temp.bot(a, ws, gen, 'a-open', 'open');
  perform pg_temp.bot(a, ws, gen, 'a-other', 'other');
  perform pg_temp.bot(b, ws, gen, 'b-own', 'bown');
  perform pg_temp.bot(b, ws, gen, 'b-open', 'bopen');

  -- 1. The setting ------------------------------------------------------------
  perform pg_temp.want('a bot listens to its owner by default', (select string_agg(distinct audience, ',') from public.agents where workspace_id = ws), 'owner');
  perform pg_temp.want('workspace owner cannot change an admin''s bot', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''members'')', a, pg_temp.id('bown'))), '42501');
  perform pg_temp.want('admin cannot change the owner''s bot', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''members'')', b, pg_temp.id('own'))), '42501');
  perform pg_temp.want('member cannot', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''members'')', m, pg_temp.id('own'))), '42501');
  perform pg_temp.want('outsider does not learn it exists', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''members'')', x, pg_temp.id('own'))), 'P0002');
  perform pg_temp.want('nobody', pg_temp.outcome(format('select public.hub_set_bot_audience(null, %L, ''members'')', pg_temp.id('own'))), 'P0002');
  perform pg_temp.want('no such audience', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''all'')', a, pg_temp.id('own'))), '22023');
  perform pg_temp.want('null audience', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, null)', a, pg_temp.id('own'))), '22023');
  perform pg_temp.want('a person cannot update it', pg_temp.as_user(a, format('update public.agents set audience = ''members'' where id = %L', pg_temp.id('own'))), '42501');
  perform pg_temp.want('a person cannot insert it open', pg_temp.as_user(a, format(
    'insert into public.agents (workspace_id, handle, display_name, created_by, audience) values (%L, ''sneaky'', ''x'', %L, ''members'')', ws, a)), '42501');
  perform pg_temp.want('an ordinary insert still works', pg_temp.as_user(a, format(
    'insert into public.agents (workspace_id, handle, display_name, created_by) values (%L, ''plain-x'', ''x'', %L)', ws, a)), 'ok');
  perform pg_temp.want('a person cannot call the function', pg_temp.as_user(a, format('select public.hub_set_bot_audience(%L, %L, ''members'')', a, pg_temp.id('own'))), '42501');
  perform pg_temp.want('message_starts is private', pg_temp.as_user(a, 'select * from private.message_starts'), '42501');
  perform pg_temp.want('still all owner', (select count(*)::text from public.agents where workspace_id = ws and audience <> 'owner'), '0');
  perform pg_temp.aud(a, 'open', 'members');
  r := pg_temp.aud(b, 'bopen', 'members');
  perform pg_temp.want('the owner of the bot changes it', r->>'audience', 'members');
  perform pg_temp.want('audited', (select count(*)::text from public.audit_log where action = 'agent.audience_changed' and target_id = pg_temp.id('bopen')::text and actor_user_id = b), '1');
  perform pg_temp.want('same value twice writes no second entry', pg_temp.aud(b, 'bopen', 'members')->>'failed_events', '0');
  perform pg_temp.want('... audit count unchanged', (select count(*)::text from public.audit_log where action = 'agent.audience_changed' and target_id = pg_temp.id('bopen')::text), '1');
  perform pg_temp.want('the roster says which', (select e_->>'audience' from jsonb_array_elements(private.channel_roster(gen)) e_ where e_->>'handle' = 'a-open'), 'members');

  -- 2. Who wakes what -----------------------------------------------------------
  m0 := pg_temp.say(ws, gen, a, '@a-own @a-open hi');
  perform pg_temp.want('owner @ own bot', pg_temp.woke(m0, 'own'), 'woken');
  m1 := pg_temp.say(ws, gen, b, '@a-own @a-open hi');
  perform pg_temp.want('admin @ owner-only bot of the owner', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform pg_temp.want('admin @ open bot', pg_temp.woke(m1, 'open'), 'woken');
  m2 := pg_temp.say(ws, gen, m, '@a-own @a-open @b-own @b-open hi');
  perform pg_temp.want('member @: owner-only blocked, open woken',
    concat_ws(' ', pg_temp.woke(m2, 'own'), pg_temp.woke(m2, 'open'), pg_temp.woke(m2, 'bown'), pg_temp.woke(m2, 'bopen')), 'bot_audience woken bot_audience woken');
  perform pg_temp.want('the blocked message stays', (select private.message_text(mm) from public.messages mm where id = m2), '@a-own @a-open @b-own @b-open hi');
  perform pg_temp.want('the log row names bot and owner', (select concat_ws(' ', state, reason_code, detail->>'agent_id', detail->>'owner_id', delivery_event_id is null)
    from public.message_state_log where message_id = m2 and state = 'failed' and detail->>'agent_id' = pg_temp.id('bown')::text),
    concat_ws(' ', 'failed', 'bot_audience', pg_temp.id('bown'), b, true));
  perform pg_temp.want('no event for a blocked bot', (select count(*)::text from public.delivery_events where message_id = m2 and agent_id in (pg_temp.id('own'), pg_temp.id('bown'))), '0');
  m1 := pg_temp.say(ws, gen, m, '@all hello');
  perform pg_temp.want('@all from a member', concat_ws(' ', pg_temp.woke(m1, 'own'), pg_temp.woke(m1, 'open'), pg_temp.woke(m1, 'bown'), pg_temp.woke(m1, 'bopen')),
    'bot_audience woken bot_audience woken');
  m1 := pg_temp.say(ws, gen, a, '@all hello');
  perform pg_temp.want('@all from the owner', concat_ws(' ', pg_temp.woke(m1, 'own'), pg_temp.woke(m1, 'open'), pg_temp.woke(m1, 'bown'), pg_temp.woke(m1, 'bopen')),
    'woken woken bot_audience woken');
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  m1 := pg_temp.say(ws, gen, m, 'anyone there');
  perform pg_temp.want('all_agents from a member', concat_ws(' ', pg_temp.woke(m1, 'own'), pg_temp.woke(m1, 'open'), pg_temp.woke(m1, 'bown'), pg_temp.woke(m1, 'bopen')),
    'bot_audience woken bot_audience woken');
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;
  perform pg_temp.clear(ws);
  -- A reply to a bot's message.
  m0 := pg_temp.post('own', gen, 'I am here');
  m1 := pg_temp.say(ws, gen, m, '@a-own thanks', m0);
  perform pg_temp.want('a member replying to an owner-only bot', pg_temp.woke(m1, 'own'), 'bot_audience');
  m1 := pg_temp.say(ws, gen, a, '@a-own thanks', m0);
  perform pg_temp.want('its owner replying', pg_temp.woke(m1, 'own'), 'woken');
  perform pg_temp.clear(ws);
  -- An unprompted owner-only bot counts as its owner, an open one as nobody.
  m0 := pg_temp.post('own', gen, '@a-other daily report');
  perform pg_temp.want('owner-only bot by itself wakes another bot of its owner', pg_temp.woke(m0, 'other'), 'woken');
  perform pg_temp.clear(ws);
  m0 := pg_temp.post('open', gen, '@a-other @a-own @b-open hello');
  perform pg_temp.want('open bot by itself wakes no owner-only bot', concat_ws(' ', pg_temp.woke(m0, 'other'), pg_temp.woke(m0, 'own'), pg_temp.woke(m0, 'bopen')),
    'bot_audience bot_audience woken');
  perform pg_temp.clear(ws);

  perform public.hub_set_human_only(a, pg_temp.id('open'), true);
  m1 := pg_temp.say(ws, gen, m, '@a-open hi');
  perform pg_temp.want('open and human-only: a member''s direct @', pg_temp.woke(m1, 'open'), 'woken');
  m1 := pg_temp.post('own', gen, '@a-open hi');
  perform pg_temp.want('open and human-only: a bot', pg_temp.woke(m1, 'open'), 'human_only');
  perform public.hub_set_human_only(a, pg_temp.id('open'), false);
  perform pg_temp.clear(ws);

  -- 3. Relays -----------------------------------------------------------------
  m0 := pg_temp.say(ws, gen, m, '@a-open ask a-own');
  m1 := pg_temp.answer('open', m0, '@a-own do it');
  perform pg_temp.want('member -> open bot -> owner-only: blocked', pg_temp.woke(m1, 'own'), 'bot_audience');
  m2 := pg_temp.answer('open', m0, '@a-own once more');
  perform pg_temp.want('... a second answer to the same finished event of the member', pg_temp.woke(m2, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);

  m0 := pg_temp.say(ws, gen, m, '@a-open ask a-own');
  m1 := pg_temp.post('open', gen, '@a-own do it');
  perform pg_temp.want('... posted without reply_to', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);

  -- Answering something older of the owner's while the member's job is in each state.
  old := pg_temp.say(ws, gen, a, '@a-open old job');
  perform pg_temp.answer('open', old, 'old job done');
  m0 := pg_temp.say(ws, gen, m, '@a-open ask a-own');
  e := pg_temp.event(m0, 'open');
  perform public.hub_poll(pg_temp.tok('open'), 0, 50, true);
  m1 := pg_temp.answer('open', old, '@a-own do it (leased)');
  perform pg_temp.want('older owner event, member''s job polled', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform public.hub_ack(pg_temp.tok('open'), array[e]);
  m1 := pg_temp.answer('open', old, '@a-own do it (acked)');
  perform pg_temp.want('older owner event, member''s job acked', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform public.hub_report_status(pg_temp.tok('open'), e, 'accepted', null, '{}');
  m1 := pg_temp.answer('open', old, '@a-own do it (accepted)');
  perform pg_temp.want('older owner event, member''s job accepted', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform public.hub_report_status(pg_temp.tok('open'), e, 'processing', null, '{}');
  m1 := pg_temp.answer('open', old, '@a-own do it (processing)');
  perform pg_temp.want('older owner event, member''s job processing', pg_temp.woke(m1, 'own'), 'bot_audience');
  alter table public.delivery_events disable trigger delivery_events_set_updated_at;
  update public.delivery_events set state = 'timeout', updated_at = now() - interval '1 hour' where id = e;
  m1 := pg_temp.answer('open', old, '@a-own do it (timed out)');
  perform pg_temp.want('older owner event, member''s job timed out within a day', pg_temp.woke(m1, 'own'), 'bot_audience');
  alter table public.delivery_events enable trigger delivery_events_set_updated_at;
  perform pg_temp.clear(ws);
  foreach k in array array['dispatched', 'delivered', 'accepted', 'processing', 'timeout'] loop
    m0 := pg_temp.say(ws, gen, m, '@a-open a job');
    update public.delivery_events set state = k::public.lifecycle_state where message_id = m0;
    m1 := pg_temp.post_as_owners('open', gen, '@a-own by myself');
    perform pg_temp.want('an owner-only bot by itself, a member''s job ' || k, pg_temp.woke(m1, 'own'), 'bot_audience');
    perform pg_temp.clear(ws);
    delete from public.delivery_events where message_id = m0;
  end loop;
  m1 := pg_temp.post_as_owners('open', gen, '@a-own by myself');
  perform pg_temp.want('... holding none it wakes', pg_temp.woke(m1, 'own'), 'woken');
  perform pg_temp.clear(ws);
  m1 := pg_temp.answer('open', old, '@a-own follow-up');
  perform pg_temp.want('... holding nothing, an open bot''s follow-up on finished work has nobody behind it', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);
  old := pg_temp.say(ws, gen, a, '@a-open the owner''s job that runs out');
  update public.delivery_events set state = 'timeout' where message_id = old;
  m1 := pg_temp.answer('open', old, '@a-own late');
  perform pg_temp.want('nor has its late answer to the owner', pg_temp.woke(m1, 'own'), 'bot_audience');
  old := pg_temp.say(ws, gen, a, '@a-other the owner''s job for an owner-only bot');
  perform pg_temp.answer('other', old, 'done');
  update public.delivery_events set state = 'replied' where message_id = old;
  m1 := pg_temp.answer('other', old, '@a-own follow-up');
  perform pg_temp.want('a follow-up of an owner-only bot is still the owner''s', pg_temp.woke(m1, 'own'), 'woken');
  perform pg_temp.clear(ws);

  m0 := pg_temp.say(ws, gen, m, '@a-open ask b-open');
  m1 := pg_temp.answer('open', m0, '@b-open pass it on');
  perform pg_temp.want('two bots: first hop to an open bot', pg_temp.woke(m1, 'bopen'), 'woken');
  m2 := pg_temp.answer('bopen', m1, '@a-own @b-own do it');
  perform pg_temp.want('two bots: second hop', concat_ws(' ', pg_temp.woke(m2, 'own'), pg_temp.woke(m2, 'bown')), 'bot_audience bot_audience');
  m3 := pg_temp.post('bopen', gen, '@a-own @b-own by myself');
  perform pg_temp.want('two bots: second one posts by itself', concat_ws(' ', pg_temp.woke(m3, 'own'), pg_temp.woke(m3, 'bown')), 'bot_audience bot_audience');
  perform pg_temp.clear(ws);

  -- through a task_request, hub_send_task
  m0 := pg_temp.say(ws, gen, m, '@a-open make a task');
  m1 := pg_temp.answer('open', m0, '@a-own task for you', 'task_request');
  perform pg_temp.want('through a task_request', pg_temp.woke(m1, 'own'), 'bot_audience');
  m0 := pg_temp.say(ws, gen, m, '@a-open make a task again');
  m1 := (public.hub_send_task(pg_temp.tok('open'), null, '@a-own task two', null, pg_temp.event(m0, 'open'), '[]', null)->>'message_id')::uuid;
  perform pg_temp.want('through hub_send_task replying', pg_temp.woke(m1, 'own'), 'bot_audience');
  m0 := pg_temp.say(ws, gen, m, '@a-open and one by itself');
  m1 := (public.hub_send_task(pg_temp.tok('open'), gen, '@a-own task three', null, null, '[]', null)->>'message_id')::uuid;
  perform pg_temp.want('through hub_send_task by itself', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);

  m0 := pg_temp.say(ws, gen, a, '@a-open ask a-own');
  m1 := pg_temp.answer('open', m0, '@a-own @b-own please');
  perform pg_temp.want('owner -> open -> owner''s owner-only: allowed', pg_temp.woke(m1, 'own'), 'woken');
  perform pg_temp.want('... but not to someone else''s owner-only', pg_temp.woke(m1, 'bown'), 'bot_audience');
  m2 := pg_temp.answer('own', m1, '@a-other further');
  perform pg_temp.want('... and further on', pg_temp.woke(m2, 'other'), 'woken');
  perform pg_temp.clear(ws);

  -- An MCP bot is handed the text by webhook, without ever polling.
  if not exists (select 1 from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key') then
    perform vault.create_secret('test-hook-key', 'botdle_mcp_webhook_key');
  end if;
  perform public.hub_mcp_subscribe(pg_temp.tok('open'), 'mention.created', '{}', 'https://hook.test.invalid/open', 'whsec_x', 3600, true);
  m0 := pg_temp.say(ws, gen, m, '@a-open webhook: tell a-own to deploy');
  r := public.hub_mcp_webhook_claim((select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'), 50);
  perform pg_temp.want('the webhook hands the member''s text to the bot (set-up)',
    (select count(*)::text from jsonb_array_elements(r) i where i->'data'->>'message_id' = m0::text), '1');
  m1 := pg_temp.post('open', gen, '@a-own deploy now');
  perform pg_temp.want('a bot handed the work by webhook posts by itself: blocked', pg_temp.woke(m1, 'own'), 'bot_audience');
  update public.delivery_events set state = 'failed', attempt = 0 where message_id = m0;
  m1 := pg_temp.post_as_owners('open', gen, '@a-own deploy now');
  perform pg_temp.want('... also once that ended, never polled, with the bot owner-only', pg_temp.woke(m1, 'own'), 'bot_audience');
  delete from public.delivery_events where message_id = m0; -- it would count for a day
  perform pg_temp.clear(ws);
  old := pg_temp.say(ws, gen, a, '@a-open older job');
  perform pg_temp.answer('open', old, 'done');
  m0 := pg_temp.say(ws, gen, m, '@a-open webhook again');
  perform public.hub_mcp_webhook_claim((select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'), 50);
  m1 := pg_temp.answer('open', old, '@a-own deploy now');
  perform pg_temp.want('... or answers an older event of the owner: blocked', pg_temp.woke(m1, 'own'), 'bot_audience');
  delete from private.mcp_subscriptions;
  perform pg_temp.clear(ws);
  -- A blocked wake queues no webhook either.
  perform public.hub_mcp_subscribe(pg_temp.tok('own'), 'mention.created', '{}', 'https://hook.test.invalid/own', 'whsec_x', 3600, true);
  m0 := pg_temp.say(ws, gen, m, '@a-own hi');
  perform pg_temp.want('blocked: no webhook delivery', (select count(*)::text from private.mcp_webhook_deliveries d join public.delivery_events e_ on e_.id = d.event_id where e_.message_id = m0), '0');
  delete from private.mcp_subscriptions;

  -- 4. Approvals ---------------------------------------------------------------
  m0 := pg_temp.say(ws, gen, a, '@a-own do the risky thing');
  ap := public.hub_request_approval(pg_temp.tok('own'), null, null, pg_temp.event(m0, 'own'), 'Risky', null, null, null);
  perform public.hub_decide_approval(b, (ap->>'approval_id')::uuid, 'approved', null);
  select result_message_id into m1 from public.approvals where id = (ap->>'approval_id')::uuid;
  perform pg_temp.want('the result reaches the asking bot though an admin decided', pg_temp.woke(m1, 'own'), 'woken');
  m2 := pg_temp.answer('own', m1, '@a-other now');
  perform pg_temp.want('... and what it does next is still the owner''s', pg_temp.woke(m2, 'other'), 'woken');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, a, '@a-own another risky thing');
  ap := public.hub_request_approval(pg_temp.tok('own'), null, null, pg_temp.event(m0, 'own'), 'Risky 2', array[m], null, null);
  perform public.hub_decide_approval(m, (ap->>'approval_id')::uuid, 'approved', '@a-other go');
  select result_message_id into m1 from public.approvals where id = (ap->>'approval_id')::uuid;
  perform pg_temp.want('a named member decides: still delivered', pg_temp.woke(m1, 'own'), 'woken');
  perform pg_temp.want('... the decider''s note does not wake another bot as the member', pg_temp.woke(m1, 'other') in ('nothing', 'bot_audience') ::text, 'true');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, m, '@a-open needs approval');
  ap := public.hub_request_approval(pg_temp.tok('open'), null, null, pg_temp.event(m0, 'open'), 'For m', null, null, null);
  perform public.hub_decide_approval(a, (ap->>'approval_id')::uuid, 'approved', null);
  select result_message_id into m1 from public.approvals where id = (ap->>'approval_id')::uuid;
  perform pg_temp.want('a member''s job approved by the owner: the bot hears', pg_temp.woke(m1, 'open'), 'woken');
  m2 := pg_temp.answer('open', m1, '@a-own approved, do it');
  perform pg_temp.want('... but what follows is still the member''s', pg_temp.woke(m2, 'own'), 'bot_audience');
  m3 := pg_temp.post('open', gen, '@a-own by myself after approval');
  perform pg_temp.want('... also by itself', pg_temp.woke(m3, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, m, '@a-open ask without reply');
  ap := public.hub_request_approval(pg_temp.tok('open'), null, gen, null, 'No reply_to', null, null, null);
  perform pg_temp.answer('open', m0, 'asked');
  perform public.hub_decide_approval(a, (ap->>'approval_id')::uuid, 'approved', null);
  select result_message_id into m1 from public.approvals where id = (ap->>'approval_id')::uuid;
  m2 := pg_temp.answer('open', m1, '@a-own go');
  perform pg_temp.want('a request made without reply_to while holding the member''s work does not become the owner''s', pg_temp.woke(m2, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);

  -- 5. Reassigning ----------------------------------------------------------------
  m0 := pg_temp.say(ws, gen, a, '@a-open task', null, 'task_request');
  select id into asg from public.task_assignments where message_id = m0 and agent_id = pg_temp.id('open');
  perform pg_temp.want('an admin cannot give a task to the owner''s owner-only bot',
    pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', b, asg, pg_temp.id('own'))), '55000');
  perform pg_temp.want('the owner cannot give one to the admin''s owner-only bot',
    pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', a, asg, pg_temp.id('bown'))), '55000');
  perform pg_temp.want('the admin can give it to their own owner-only bot',
    pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', b, asg, pg_temp.id('bown'))), 'ok');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, m, '@a-open my task', null, 'task_request');
  select id into asg from public.task_assignments where message_id = m0 and agent_id = pg_temp.id('open');
  perform pg_temp.want('the sender cannot give their task to an owner-only bot',
    pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', m, asg, pg_temp.id('own'))), '55000');
  perform pg_temp.want('the owner of the bot can',
    pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', a, asg, pg_temp.id('own'))), 'ok');
  perform pg_temp.want('the bot has the event', pg_temp.woke(m0, 'own'), 'woken');
  m1 := pg_temp.answer('own', m0, '@a-other help me with the task the owner gave me');
  perform pg_temp.want('work the owner handed over counts as the owner''s from there on', pg_temp.woke(m1, 'other'), 'woken');
  m1 := pg_temp.answer('open', m0, '@a-other what I had already');
  perform pg_temp.want('... and not for the bot it was taken from', pg_temp.woke(m1, 'other'), 'bot_audience');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, m, '@a-open my second task', null, 'task_request');
  select id into asg from public.task_assignments where message_id = m0 and agent_id = pg_temp.id('open');
  perform public.hub_reassign_task(a, asg, pg_temp.id('other'), null);
  perform pg_temp.aud(a, 'other', 'members');
  perform pg_temp.aud(a, 'other', 'owner');
  perform pg_temp.want('turning back to owner keeps a task the owner handed over', pg_temp.state(m0, 'other'), 'dispatched');
  perform pg_temp.clear(ws);

  -- 6. Switching back to owner ----------------------------------------------------
  w1 := pg_temp.say(ws, gen, m, '@a-open processing');
  perform public.hub_report_status(pg_temp.tok('open'), pg_temp.event(w1, 'open'), 'processing', null, '{}');
  w2 := pg_temp.say(ws, gen, m, '@a-open delivered');
  perform public.hub_ack(pg_temp.tok('open'), array[pg_temp.event(w2, 'open')]);
  m0 := pg_temp.say(ws, gen, a, '@a-open needs approval');
  ap := public.hub_request_approval(pg_temp.tok('open'), null, gen, null, 'Own q', null, null, null);
  perform public.hub_decide_approval(b, (ap->>'approval_id')::uuid, 'approved', null);
  select result_message_id into w6 from public.approvals where id = (ap->>'approval_id')::uuid;
  perform pg_temp.answer('open', m0, 'asked');
  w3 := pg_temp.say(ws, gen, m, '@a-open waiting from member');
  w4 := pg_temp.say(ws, gen, b, '@a-open waiting from admin');
  w5 := pg_temp.say(ws, gen, a, '@a-open waiting from owner');
  r := pg_temp.aud(a, 'open', 'owner');
  perform pg_temp.want('others'' waiting events end', concat_ws(' ', pg_temp.state(w3, 'open'), pg_temp.state(w4, 'open')), 'failed failed');
  perform pg_temp.want('the owner''s stays', pg_temp.state(w5, 'open'), 'dispatched');
  perform pg_temp.want('processing and delivered go on', concat_ws(' ', pg_temp.state(w1, 'open'), pg_temp.state(w2, 'open')), 'processing delivered');
  perform pg_temp.want('the answer to the bot''s own question stays', pg_temp.state(w6, 'open'), 'dispatched');
  perform pg_temp.want('failed_events', r->>'failed_events', '2');
  perform pg_temp.want('the event says why', (select concat_ws(' ', last_error_code, leased_until is null) from public.delivery_events where message_id = w3), 'bot_audience t');
  perform pg_temp.want('log rows', (select count(*)::text from public.message_state_log where message_id in (w3, w4) and state = 'failed' and reason_code = 'bot_audience' and detail->>'agent_id' = pg_temp.id('open')::text and detail->>'owner_id' = a::text), '2');
  perform pg_temp.want('audit says how many', (select detail->>'failed_events' from public.audit_log where action = 'agent.audience_changed' and target_id = pg_temp.id('open')::text order by id desc limit 1), '2');
  m1 := pg_temp.answer('open', w1, '@a-own finishing the member''s job');
  perform pg_temp.want('the member''s job that goes on still cannot reach owner-only bots', pg_temp.woke(m1, 'own'), 'bot_audience');
  m2 := pg_temp.post('open', gen, '@a-own by myself, now owner-only');
  perform pg_temp.want('... nor by itself while it holds the member''s delivered job', pg_temp.woke(m2, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);
  m2 := pg_temp.post('open', gen, '@a-own by myself, holding nothing');
  perform pg_temp.want('holding nothing, it is its owner''s again', pg_temp.woke(m2, 'own'), 'woken');
  perform pg_temp.clear(ws);
  -- What the bot had read before the switch ended it.
  perform pg_temp.aud(a, 'open', 'members');
  m0 := pg_temp.say(ws, gen, m, '@a-open read, then the setting changes');
  perform public.hub_poll(pg_temp.tok('open'), 0, 50, true);
  perform pg_temp.aud(a, 'open', 'owner');
  perform pg_temp.want('(set-up) read and ended', pg_temp.state(m0, 'open'), 'failed');
  m2 := pg_temp.post('open', gen, '@a-own by myself, with the member''s job in mind');
  perform pg_temp.want('what it had read before the switch still counts', pg_temp.woke(m2, 'own'), 'bot_audience');
  delete from public.delivery_events where message_id = m0;
  -- An old judgement does not change with the setting.
  perform pg_temp.aud(a, 'open', 'members');
  m0 := pg_temp.post('open', gen, 'said while open');
  perform pg_temp.aud(a, 'open', 'owner');
  perform pg_temp.want('who started it is kept', (select coalesce(user_id::text, 'nobody') from private.message_starts where message_id = m0), 'nobody');
  perform pg_temp.aud(a, 'open', 'members');

  -- 7. Messages from before the migration ----------------------------------------
  m0 := pg_temp.say(ws, gen, m, '@a-open legacy job');
  m1 := pg_temp.answer('open', m0, '@b-open legacy relay');
  delete from private.message_starts where message_id = m1;
  perform pg_temp.want('no row: the reply chain says who', private.started_by(m1)::text, m::text);
  m2 := pg_temp.answer('bopen', m1, '@a-own go');
  perform pg_temp.want('... so the relay stays blocked', pg_temp.woke(m2, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);
  m0 := pg_temp.say(ws, gen, a, '@a-open legacy job of the owner');
  m1 := pg_temp.answer('open', m0, '@b-open legacy relay');
  delete from private.message_starts where message_id = m1;
  m2 := pg_temp.answer('bopen', m1, '@a-own go');
  perform pg_temp.want('... and the owner''s chain stays allowed', pg_temp.woke(m2, 'own'), 'woken');
  perform pg_temp.clear(ws);
  m0 := pg_temp.post('open', gen, '@b-open legacy unprompted');
  delete from private.message_starts where message_id = m0;
  m1 := pg_temp.answer('bopen', m0, '@a-own go');
  perform pg_temp.want('a legacy unprompted post has nobody behind it', pg_temp.woke(m1, 'own'), 'bot_audience');
  perform pg_temp.clear(ws);
end $test$;

-- 8. One person: everything as before, whatever the settings -------------------------
do $test$
declare
  c uuid; ws uuid; gen uuid; i int; s text; t text; p text;
  m0 uuid; m1 uuid; m2 uuid; asg bigint; ap jsonb; n int := 0;
begin
  foreach s in array array['owner', 'members'] loop   -- the sending bot
  foreach t in array array['owner', 'members'] loop   -- the woken bot
    n := n + 1;
    p := 'sole-' || n || '-';
    c := pg_temp.person('sole');
    ws := (public.hub_bootstrap(c)->'workspace'->>'id')::uuid;
    select id into gen from public.channels where workspace_id = ws and name = 'general';
    delete from public.channel_members where channel_id = gen and kind = 'agent';
    update public.channels set hop_limit = 20 where id = gen;
    perform pg_temp.bot(c, ws, gen, 'src', p || 'src');
    perform pg_temp.bot(c, ws, gen, 'dst', p || 'dst');
    perform pg_temp.bot(c, ws, gen, 'third', p || 'third');
    perform pg_temp.aud(c, p || 'src', s);
    perform pg_temp.aud(c, p || 'dst', t);
    p := p;
    s := s;
    m0 := pg_temp.say(ws, gen, c, '@dst hi');
    perform pg_temp.want(s || '>' || t || ' one person: direct @', pg_temp.woke(m0, p || 'dst'), 'woken');
    m0 := pg_temp.say(ws, gen, c, '@all hi');
    perform pg_temp.want(s || '>' || t || ' one person: @all', concat_ws(' ', pg_temp.woke(m0, p || 'src'), pg_temp.woke(m0, p || 'dst')), 'woken woken');
    update public.channels set human_wake_policy = 'all_agents' where id = gen;
    m0 := pg_temp.say(ws, gen, c, 'hi all');
    perform pg_temp.want(s || '>' || t || ' one person: all_agents', pg_temp.woke(m0, p || 'dst'), 'woken');
    update public.channels set human_wake_policy = 'mentions_only' where id = gen;
    perform pg_temp.clear(ws);
    m0 := pg_temp.post(p || 'src', gen, '@dst unprompted');
    perform pg_temp.want(s || '>' || t || ' one person: unprompted post wakes', pg_temp.woke(m0, p || 'dst'), 'woken');
    m1 := pg_temp.answer(p || 'dst', m0, '@third onward');
    perform pg_temp.want(s || '>' || t || ' one person: a reply relays', pg_temp.woke(m1, p || 'third'), 'woken');
    m1 := pg_temp.say(ws, gen, c, '@src reply', m0);
    perform pg_temp.want(s || '>' || t || ' one person: a person''s reply', pg_temp.woke(m1, p || 'src'), 'woken');
    perform pg_temp.clear(ws);
    m0 := pg_temp.say(ws, gen, c, '@src old');
    perform pg_temp.answer(p || 'src', m0, 'done');
    perform pg_temp.say(ws, gen, c, '@src open now');
    m1 := pg_temp.answer(p || 'src', m0, '@dst follow-up');
    perform pg_temp.want(s || '>' || t || ' one person: old event while another is open', pg_temp.woke(m1, p || 'dst'), 'woken');
    m1 := pg_temp.post(p || 'src', gen, '@dst by myself while holding');
    perform pg_temp.want(s || '>' || t || ' one person: by itself while holding', pg_temp.woke(m1, p || 'dst'), 'woken');
    m1 := (public.hub_send_task(pg_temp.tok(p || 'src'), gen, '@dst a task', null, null, '[]', null)->>'message_id')::uuid;
    perform pg_temp.want(s || '>' || t || ' one person: hub_send_task', pg_temp.woke(m1, p || 'dst'), 'woken');
    select id into asg from public.task_assignments where message_id = m1 and agent_id = pg_temp.id(p || 'dst');
    perform pg_temp.want(s || '>' || t || ' one person: reassign',
      pg_temp.outcome(format('select public.hub_reassign_task(%L, %s, %L, null)', c, asg, pg_temp.id(p || 'third'))), 'ok');
    perform pg_temp.clear(ws);
    m0 := pg_temp.post(p || 'src', gen, 'just saying');
    ap := public.hub_request_approval(pg_temp.tok(p || 'src'), null, gen, null, 'May I', null, null, null);
    perform public.hub_decide_approval(c, (ap->>'approval_id')::uuid, 'approved', null);
    select result_message_id into m1 from public.approvals where id = (ap->>'approval_id')::uuid;
    m2 := pg_temp.answer(p || 'src', m1, '@dst approved');
    perform pg_temp.want(s || '>' || t || ' one person: after an approval', pg_temp.woke(m2, p || 'dst'), 'woken');
    perform pg_temp.clear(ws);
    m0 := pg_temp.post(p || 'src', gen, 'legacy');
    delete from private.message_starts where message_id = m0;
    m1 := pg_temp.say(ws, gen, c, '@dst about that', m0);
    perform pg_temp.want(s || '>' || t || ' one person: reply to a legacy post', pg_temp.woke(m1, p || 'dst'), 'woken');
    perform pg_temp.clear(ws);
    m0 := pg_temp.post(p || 'src', gen, '@dst pending unprompted');
    perform pg_temp.aud(c, p || 'dst', 'members');
    perform pg_temp.aud(c, p || 'dst', 'owner');
    perform pg_temp.want(s || '>' || t || ' one person: switching to owner ends nothing', pg_temp.state(m0, p || 'dst'), 'dispatched');
    perform pg_temp.clear(ws);
  end loop;
  end loop;
end $test$;

-- 9. One person becomes two, and two become one ---------------------------------------
do $test$
declare
  c uuid := pg_temp.person('grow'); n uuid := pg_temp.person('newcomer');
  ws uuid; gen uuid; m0 uuid; m1 uuid; m2 uuid; own_job uuid; theirs uuid; e bigint;
begin
  ws := (public.hub_bootstrap(c)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';
  update public.channels set hop_limit = 20 where id = gen;
  perform pg_temp.bot(c, ws, gen, 'open', 'g-open');
  perform pg_temp.bot(c, ws, gen, 'own', 'g-own');
  perform pg_temp.aud(c, 'g-open', 'members');
  m0 := pg_temp.post('g-open', gen, '@own pending from before');
  perform pg_temp.want('1 person: open bot wakes the owner-only one', pg_temp.woke(m0, 'g-own'), 'woken');
  perform pg_temp.clear(ws);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, n, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', n, 'post');
  m1 := pg_temp.post('g-open', gen, '@own now there are two');
  perform pg_temp.want('2 people: the same is blocked', pg_temp.woke(m1, 'g-own'), 'bot_audience');
  m1 := pg_temp.post('g-own', gen, '@open hello');
  m2 := pg_temp.answer('g-open', m1, '@own back');
  perform pg_temp.want('2 people: the owner-only bot''s own round trip', pg_temp.woke(m2, 'g-own'), 'woken');
  perform pg_temp.clear(ws);
  -- The newcomer's work, then they are removed: one person again.
  theirs := pg_temp.say(ws, gen, n, '@open newcomer''s job');
  perform public.hub_report_status(pg_temp.tok('g-open'), pg_temp.event(theirs, 'g-open'), 'processing', null, '{}');
  perform public.hub_remove_member(c, ws, n);
  perform pg_temp.want('(set-up) one person again', (select count(*)::text from public.workspace_members where workspace_id = ws), '1');
  m1 := pg_temp.post('g-open', gen, '@own unprompted, one person, removed member''s job still open');
  perform pg_temp.want('back to 1 person: not while it holds the removed member''s job', pg_temp.woke(m1, 'g-own'), 'bot_audience');
  m1 := pg_temp.answer('g-open', theirs, '@own about the removed member''s job');
  perform pg_temp.want('back to 1 person: a removed member''s job is still theirs', pg_temp.woke(m1, 'g-own'), 'bot_audience');
  perform pg_temp.clear(ws);
  m1 := pg_temp.post('g-open', gen, '@own unprompted, all done');
  perform pg_temp.want('back to 1 person: an unprompted post wakes as before', pg_temp.woke(m1, 'g-own'), 'woken');
end $test$;

-- 9. A bot that changes hands, and what waited when this began ------------------------
do $test$
declare
  o uuid := pg_temp.person('o'); x uuid := pg_temp.person('x');
  ws uuid; gen uuid; h uuid; m0 uuid; m1 uuid; m2 uuid;
begin
  ws := (public.hub_bootstrap(o)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, x, 'admin');
  h := pg_temp.bot(x, ws, gen, 'helper', 'h-x');
  perform pg_temp.aud(x, 'h-x', 'members');
  perform public.hub_remove_member(o, ws, x);
  -- The owner runs it on their own computer now.
  perform pg_temp.bot(o, ws, gen, 'helper', 'h-o');
  perform pg_temp.want('who takes over the bot of someone who left owns it, with the default audience',
    (select (created_by = o)::text || ' ' || audience from public.agents where id = h), 'true owner');
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, x, 'member');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, gen, 'human', x, 'post') on conflict do nothing;
  m0 := pg_temp.say(ws, gen, x, '@helper back again');
  perform pg_temp.want('back in the workspace, it does not listen to them', pg_temp.woke(m0, 'h-o'), 'bot_audience');
  m0 := pg_temp.say(ws, gen, o, '@helper hello');
  perform pg_temp.want('... but to who runs it', pg_temp.woke(m0, 'h-o'), 'woken');
  perform pg_temp.want('nor can they change it', pg_temp.outcome(format('select public.hub_set_bot_audience(%L, %L, ''members'')', x, h)), '42501');

  -- 20261225010300: an event for someone else that waited while there was no audience.
  perform pg_temp.aud(o, 'h-o', 'members');
  m1 := pg_temp.say(ws, gen, x, '@helper while you are away');
  m2 := pg_temp.say(ws, gen, o, '@helper mine');
  update public.agents set audience = 'owner' where id = h;
  perform private.bot_audience_end(h, 'hub');
  perform pg_temp.want('what waited from others ends, the owner''s stays', pg_temp.state(m1, 'h-o') || ' ' || pg_temp.state(m2, 'h-o'), 'failed dispatched');
end $test$;

do $final$
declare
  total int; bad text;
begin
  select count(*), string_agg(n || '. ' || name || ' (' || detail || ')', E'\n' order by n) filter (where not ok) into total, bad from results;
  if bad is not null then
    raise exception E'bot_audience: % of % checks FAILED:\n%', (select count(*) from results where not ok), total, bad;
  end if;
  raise notice 'bot_audience: all % checks passed', total;
end $final$;
rollback;
