-- Checks for the waiting_on_me migration: approvals a person may decide, and what they asked by @ that a bot
-- failed or was too late for. Run as the database owner on a scratch database that has every migration applied
-- (e.g. `supabase start`); everything is rolled back. Runs every check, then raises if any failed. What bots do
-- goes through the hub functions; pg_temp.age then moves a message and all that hangs on it into the past.
begin;
create temp table results (n serial, name text, ok boolean, detail text);

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want));
$$;
-- What a signed-in person gets from one query, or its SQLSTATE. p_client: through an OAuth client.
create function pg_temp.as_user(p_user uuid, p_sql text, p_client text default null, p_role text default 'authenticated') returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', p_role, 'client_id', p_client))::text, true);
  execute format('set local role %I', p_role);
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
create function pg_temp.say(p_ch uuid, p_user uuid, p_body text, p_type public.message_type default 'text') returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type)
  select workspace_id, id, 'human', p_user, p_body, p_type from public.channels where id = p_ch returning id;
$$;
create temp table bots (h text primary key, id uuid, conn uuid, tok text);
create function pg_temp.bot(p_user uuid, p_h text, p_channels uuid[]) returns void language plpgsql as $$
declare r jsonb;
begin
  r := public.hub_pair_token(public.hub_connect_create(p_user, (select workspace_id from public.channels where id = p_channels[1]),
                                                       p_h, null, p_channels, '[]')->>'connect_code');
  insert into bots values (p_h, (r->'agent'->>'id')::uuid, (r->>'connector_id')::uuid, r->>'token');
end;
$$;
create function pg_temp.ev(p_msg uuid, p_h text) returns bigint language sql as $$
  select d.id from public.delivery_events d join bots b on b.conn = d.connector_id where d.message_id = p_msg and b.h = p_h;
$$;
create function pg_temp.report(p_msg uuid, p_h text, p_state text, p_detail jsonb default '{}', p_reason text default null) returns void language sql as $$
  select public.hub_report_status((select tok from bots where h = p_h), pg_temp.ev(p_msg, p_h), p_state, p_reason, p_detail);
$$;
create function pg_temp.reply(p_msg uuid, p_h text, p_body text default 'done', p_type text default 'text') returns void language sql as $$
  select public.hub_send_message((select tok from bots where h = p_h), null, p_body, null, pg_temp.ev(p_msg, p_h), p_type);
$$;
-- As if all of it had happened that much earlier.
create function pg_temp.age(p_msg uuid, p_by interval) returns void language plpgsql as $$
begin
  alter table public.messages disable trigger user;
  alter table public.delivery_events disable trigger user;
  alter table public.message_state_log disable trigger user;
  update public.messages set created_at = created_at - p_by, task_due_at = task_due_at - p_by where id = p_msg or reply_to_id = p_msg;
  update public.delivery_events set created_at = created_at - p_by, updated_at = updated_at - p_by where message_id = p_msg;
  update public.message_state_log set at = at - p_by where message_id = p_msg;
  update public.task_assignments set created_at = created_at - p_by, due_at = due_at - p_by, closed_at = closed_at - p_by where message_id = p_msg;
  alter table public.messages enable trigger user;
  alter table public.delivery_events enable trigger user;
  alter table public.message_state_log enable trigger user;
end;
$$;
-- The row of one message, or null: "message ann=replied!👀 bob=failed:other". "!": ended without words.
create function pg_temp.row(p_user uuid, p_msg uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format($q$
    select string_agg(concat_ws(' ', w.kind, (
             select string_agg(a.handle || coalesce('=' || (x.b ->> 'state'), '') || coalesce(':' || (x.b ->> 'reason'), '')
                               || case when (x.b ->> 'no_reply')::boolean then '!' else '' end || coalesce(x.b ->> 'reaction', ''), ' ' order by a.handle)
               from jsonb_array_elements(w.bots) x (b) join public.agents a on a.id = (x.b ->> 'agent_id')::uuid)), ' + ')
      from public.waiting_on_me(%L) w where w.message_id = %L$q$, m.workspace_id, m.id))
    from public.messages m where m.id = p_msg;
$$;
-- One column of it, as text.
create function pg_temp.col(p_user uuid, p_msg uuid, p_expr text) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select (%s)::text from public.waiting_on_me(%L) w where w.message_id = %L', p_expr, m.workspace_id, m.id))
    from public.messages m where m.id = p_msg;
$$;
create function pg_temp.ask(p_h text, p_ch uuid, p_text text, p_approvers uuid[] default null, p_until timestamptz default null) returns jsonb language sql as $$
  select public.hub_request_approval((select tok from bots where h = p_h), null, p_ch, null, p_text, p_approvers, p_until, null);
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin
  p uuid := gen_random_uuid();   -- member, in #general and #side
  q uuid := gen_random_uuid();   -- member, in #general only
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; ws2 uuid; gen uuid; gen2 uuid; side uuid; far uuid; lock uuid; paused uuid; old uuid;
  m uuid; m2 uuid; k uuid; a jsonb; failures text[]; checks int;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'wait-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member'), (ws2, u, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  select id into gen2 from public.channels where workspace_id = ws2 and name = 'general';
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'far', u) returning id into far;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'paused', u) returning id into paused;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'old', u) returning id into old;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values
    (ws, gen, 'human', p, 'post'), (ws, gen, 'human', q, 'post'), (ws, side, 'human', p, 'post'), (ws2, gen2, 'human', u, 'post')
    on conflict do nothing;
  perform pg_temp.bot(u, h, array[gen, side, paused, old]) from unnest(array['ann', 'bob', 'cat', 'dan', 'eve']) h;
  perform pg_temp.bot(x, 'zed', array[gen2]);
  update public.agents set audience = 'members' where workspace_id in (ws, ws2);

  -- 1. Only what went wrong -------------------------------------------------
  m := pg_temp.say(gen, u, '@ann first line' || chr(10) || 'second');
  perform pg_temp.want('asked: not listed', pg_temp.row(u, m), null);
  perform pg_temp.report(m, 'ann', 'processing');
  perform pg_temp.want('working: not listed', pg_temp.row(u, m), null);
  perform pg_temp.report(m, 'ann', 'failed', '{"e2e": "no_keys"}', 'model_auth_failed');
  perform pg_temp.want('failed: listed, with the reason', pg_temp.row(u, m), 'message ann=failed:model_auth_failed');
  perform pg_temp.want('the text comes with it', pg_temp.col(u, m, 'body'), '@ann first line' || chr(10) || 'second');
  perform pg_temp.want('no files: an empty list', pg_temp.col(u, m, 'files'), '[]');
  perform pg_temp.want('where it is', pg_temp.col(u, m, 'channel_id'), gen::text);
  perform pg_temp.want('a bot has all its fields', pg_temp.col(u, m, $q$(select string_agg(j, ',' order by j) from jsonb_object_keys(bots -> 0) j)$q$),
    'agent_id,at,connector_id,no_reply,reaction,reason,sealed,state');
  perform pg_temp.want('... and what the computer said of a sealed one', pg_temp.col(u, m, $q$bots -> 0 ->> 'sealed'$q$), 'no_keys');
  perform pg_temp.age(m, '47 hours');
  perform pg_temp.want('failed 47 hours ago: listed', pg_temp.row(u, m), 'message ann=failed:model_auth_failed');
  perform pg_temp.want('... at the time it failed', pg_temp.col(u, m, 'at = now() - interval ''47 hours'' and created_at = at'), 'true');
  perform pg_temp.age(m, '2 hours');
  perform pg_temp.want('failed 49 hours ago: gone', pg_temp.row(u, m), null);
  m := pg_temp.say(gen, u, '@ann old');
  perform pg_temp.age(m, '20 days');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('sent 20 days ago, failed now: listed', pg_temp.row(u, m), 'message ann=failed:other');

  m := pg_temp.say(gen, u, '@ann slow');
  perform pg_temp.report(m, 'ann', 'processing');
  perform pg_temp.age(m, '1 day');
  perform public.hub_sweep();
  perform pg_temp.want('timed out: listed', pg_temp.row(u, m), 'message ann=timeout:processing_timeout');
  perform pg_temp.reply(m, 'ann');
  perform pg_temp.want('answered after the time-out: gone', pg_temp.row(u, m), null);
  m := pg_temp.say(gen, u, '@ann fails first');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, body, reply_to_id)
    select ws, gen, 'agent', id, conn, 'here after all', m from bots where h = 'ann';
  perform pg_temp.want('... after it failed, by a message its event knows nothing of', concat((select state from public.delivery_events where message_id = m), pg_temp.row(u, m)), 'failed');
  m := pg_temp.say(gen, u, '@ann a long one');
  perform pg_temp.report(m, 'ann', 'read', '{"reaction": "👀"}');
  perform pg_temp.want('👀 is not a failure', pg_temp.row(u, m), null);

  -- 2. Several bots, several computers ----------------------------------------
  delete from public.channel_members where channel_id = gen and agent_id = (select id from bots where h = 'eve');
  m := pg_temp.say(gen, u, '@eve @dan @cat @bob @ann all of you');
  perform pg_temp.reply(m, 'dan');
  perform pg_temp.report(m, 'cat', 'read', '{"reaction": "👀"}');
  perform pg_temp.report(m, 'bob', 'failed', '{}', 'other');
  perform pg_temp.want('one row, with every bot', pg_temp.row(u, m), 'message ann=dispatched bob=failed:other cat=replied!👀 dan=replied eve=failed:not_in_channel');
  perform pg_temp.want('... in the order the message has them', pg_temp.col(u, m, $q$(select string_agg(b.value ->> 'agent_id', ',' order by b.ordinality) from jsonb_array_elements(bots) with ordinality b)$q$),
    (select array_to_string(mentioned_agent_ids, ',') from public.messages where id = m));
  perform pg_temp.want('one that was not woken has no connector', pg_temp.col(u, m, $q$(select concat(b ->> 'connector_id', 'none') from jsonb_array_elements(bots) b where b ->> 'reason' = 'not_in_channel')$q$), 'none');
  m := pg_temp.say(gen, u, '@eve alone');
  perform pg_temp.want('not woken: listed', pg_temp.row(u, m), 'message eve=failed:not_in_channel');
  perform pg_temp.age(m, '3 days');
  perform pg_temp.want('... for 2 days', pg_temp.row(u, m), null);
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) select ws, gen, 'agent', id, 'post' from bots where h = 'eve';

  insert into public.connectors (workspace_id, agent_id, mode, status, paired_by) select ws, id, 'polling', 'connected', u from bots where h = 'cat' returning id into k;
  m := pg_temp.say(gen, u, '@cat on two computers');
  perform pg_temp.want('a bot on two computers has two events', (select count(*)::text from public.delivery_events where message_id = m), '2');
  perform pg_temp.report(m, 'cat', 'failed', '{}', 'other');
  perform pg_temp.want('one computer failed, the other has it: not listed', pg_temp.row(u, m), null);
  update public.delivery_events set state = 'failed', last_error_code = 'other' where message_id = m;
  perform pg_temp.want('both failed: the bot is there once', pg_temp.row(u, m), 'message cat=failed:other');
  update public.connectors set status = 'revoked', revoked_at = now() where id = k;

  -- 3. Whose, and which messages ----------------------------------------------
  m := pg_temp.say(gen, p, '@ann @bob from a member');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('one''s own', pg_temp.row(p, m), 'message ann=failed:other bob=dispatched');
  perform pg_temp.want('not what someone else asked, for the owner either', pg_temp.row(u, m), null);
  perform public.hub_send_message((select tok from bots where h = 'bob'), null, '@ann you do it', null, pg_temp.ev(m, 'bob'), 'text');
  select id into m2 from public.messages where reply_to_id = m;
  perform pg_temp.report(m2, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('a bot asked a bot: nobody''s', concat(pg_temp.row(p, m2), pg_temp.row(u, m2)), '');
  update public.channels set human_wake_policy = 'all_agents' where id = side;
  m := pg_temp.say(side, u, 'hello everyone');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('no @: not listed', pg_temp.row(u, m), null);
  update public.channels set human_wake_policy = 'mentions_only' where id = side;

  -- 4. Not what is a task: that has its own list ----------------------------------
  m := pg_temp.say(gen, u, '@ann a task', 'task_request');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('sent as a task: not listed', pg_temp.row(u, m), null);
  m := pg_temp.say(gen, u, '@ann becomes one');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('before it is a task', pg_temp.row(u, m), 'message ann=failed:other');
  perform public.hub_task_add(u, m, 'A title', null, null, null);
  perform pg_temp.want('... and after', pg_temp.row(u, m), null);
  m2 := pg_temp.say(gen, u, '@ann given for it');
  perform pg_temp.report(m2, 'ann', 'failed', '{}', 'other');
  insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, due_at, task_id)
    select ws, gen, m2, b.id, now() + interval '1 day', t.id from bots b, public.tasks t where b.h = 'ann' and t.source_message_id = m;
  perform pg_temp.want('a message that gave a task to a bot: not listed', pg_temp.row(u, m2), null);

  -- 5. Which channels -----------------------------------------------------------
  m := pg_temp.say(side, p, '@ann in a side channel');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  perform pg_temp.want('a member in the channel', pg_temp.row(p, m), 'message ann=failed:other');
  a := pg_temp.ask('dan', side, 'May I?', array[p]);
  perform pg_temp.want('... and who is named there', pg_temp.row(p, (a->>'message_id')::uuid), 'approval dan');
  delete from public.channel_members where channel_id = side and user_id = p;
  perform pg_temp.want('out of the channel: gone', pg_temp.row(p, m), null);
  perform pg_temp.want('... its approval too', pg_temp.row(p, (a->>'message_id')::uuid), null);
  perform pg_temp.want('nothing of a channel one cannot read', pg_temp.as_user(p, format(
    'select count(*)::text from public.waiting_on_me(%L) w where not private.can_read_channel(w.channel_id)', ws)), '0');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, side, 'human', p, 'read');
  perform pg_temp.want('back in, to read only: there again', pg_temp.row(p, m), 'message ann=failed:other');

  m2 := pg_temp.say(gen2, u, '@zed in the other workspace');
  perform pg_temp.report(m2, 'zed', 'failed', '{}', 'other');
  perform pg_temp.want('the other workspace has its own', pg_temp.row(u, m2), 'message zed=failed:other');
  perform pg_temp.want('... and it is not in this one', pg_temp.as_user(u, format('select count(*)::text from public.waiting_on_me(%L) where message_id = %L', ws, m2)), '0');
  perform pg_temp.want('not a member: nothing', pg_temp.as_user(x, format('select count(*)::text from public.waiting_on_me(%L)', ws)), '0');
  delete from public.workspace_members where workspace_id = ws2 and user_id = u;
  perform pg_temp.want('no longer a member: nothing', pg_temp.as_user(u, format('select count(*)::text from public.waiting_on_me(%L)', ws2)), '0');
  perform pg_temp.want('the owner has rows', pg_temp.as_user(u, format('select (count(*) > 0)::text from public.waiting_on_me(%L)', ws)), 'true');
  perform pg_temp.want('... an OAuth client of theirs none', pg_temp.as_user(u, format('select count(*)::text from public.waiting_on_me(%L)', ws), 'some-client'), '0');
  perform pg_temp.want('... nor past the wrapper', pg_temp.as_user(u, format('select count(*)::text from private.waiting_on_me(%L)', ws), 'some-client'), '0');
  perform pg_temp.want('anon may not call it', pg_temp.as_user(null, format('select count(*)::text from public.waiting_on_me(%L)', ws), null, 'anon'), '42501');
  perform pg_temp.want('nor the service role', pg_temp.as_user(null, format('select count(*)::text from public.waiting_on_me(%L)', ws), null, 'service_role'), '42501');

  m := pg_temp.say(paused, u, '@ann before the pause');
  update public.channels set paused_at = now() where id = paused;
  perform public.hub_sweep();
  perform pg_temp.want('paused: listed, and why', pg_temp.row(u, m), 'message ann=failed:channel_paused');
  m := pg_temp.say(old, u, '@ann before the archive');
  perform pg_temp.report(m, 'ann', 'failed', '{}', 'other');
  a := pg_temp.ask('ann', old, 'Really?');
  perform pg_temp.want('before it is archived', pg_temp.row(u, m) || ', ' || pg_temp.row(u, (a->>'message_id')::uuid), 'message ann=failed:other, approval ann');
  perform public.hub_archive_channel(u, old, true);
  perform pg_temp.want('archived: not listed', pg_temp.row(u, m), null);
  perform pg_temp.want('... nor its approval', pg_temp.row(u, (a->>'message_id')::uuid), null);

  -- 🔒 The trigger that checks a real envelope is off: the row is what counts here.
  insert into public.channels (workspace_id, name, created_by, visibility, human_wake_policy, e2e) values (ws, 'lock', u, 'private', 'mentions_only', true) returning id into lock;
  alter table public.messages disable trigger messages_a_e2e;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, mentioned_agent_ids, e2e)
    select ws, lock, 'human', u, '', array[id], '{"h": "h", "n": "n", "ct": "ct", "s": "s"}' from bots where h = 'ann' returning id into m;
  m2 := pg_temp.say(lock, u, '@ann must not be here');
  alter table public.messages enable trigger messages_a_e2e;
  perform pg_temp.want('🔒: listed', pg_temp.row(u, m), 'message ann=failed:' || (select reason_code from public.message_state_log where message_id = m and state = 'failed'));
  perform pg_temp.want('🔒: no text', pg_temp.col(u, m, $q$coalesce(body, 'none') || files$q$), 'none[]');
  perform pg_temp.want('🔒: none by its channel either', pg_temp.col(u, m2, $q$coalesce(body, 'none') || files$q$), 'none[]');

  -- 6. Text and files -------------------------------------------------------------
  m := pg_temp.say(gen, u, '@bob ' || repeat('字', 1000));
  perform pg_temp.report(m, 'bob', 'failed', '{}', 'other');
  perform pg_temp.want('the first 600 characters', pg_temp.col(u, m, 'char_length(body)'), '600');
  alter table public.messages disable trigger user;
  update public.messages set attachments = '[{"path": "a/1", "name": "one.png", "mime": "image/png", "size": 1}, {"path": "a/2", "name": "two.pdf", "mime": "application/pdf", "size": 2}]' where id = m;
  alter table public.messages enable trigger user;
  perform pg_temp.want('names of files, nothing else of them', pg_temp.col(u, m, 'files'), '["one.png", "two.pdf"]');
  perform private.message_key_use((select key_id from private.message_key_new()));
  m := pg_temp.say(gen, u, '@bob kept encrypted');
  perform pg_temp.report(m, 'bob', 'failed', '{}', 'other');
  perform pg_temp.want('stored encrypted', (select (body = '' and body_enc is not null)::text from public.messages where id = m), 'true');
  perform pg_temp.want('... read in the list', pg_temp.col(u, m, 'body'), '@bob kept encrypted');

  -- 7. Approvals --------------------------------------------------------------------
  a := pg_temp.ask('ann', gen, 'Delete the old site');
  m := (a->>'message_id')::uuid;
  perform pg_temp.want('an approval: the owner', pg_temp.row(u, m), 'approval ann');
  perform pg_temp.want('... with what is asked', pg_temp.col(u, m, 'body'), 'Delete the old site');
  perform pg_temp.want('... of the bot only its id', pg_temp.col(u, m, 'bots'), (select jsonb_build_array(jsonb_build_object('agent_id', id))::text from bots where h = 'ann'));
  perform pg_temp.want('... an admin', pg_temp.row(v, m), 'approval ann');
  perform pg_temp.want('... not a member', pg_temp.row(p, m), null);
  perform pg_temp.age(m, '90 days');
  update public.approvals set created_at = created_at - interval '90 days' where request_message_id = m;
  perform pg_temp.want('... for as long as it is open', pg_temp.row(u, m), 'approval ann');
  perform public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', null);
  perform pg_temp.want('decided: gone', concat(pg_temp.row(u, m), pg_temp.row(v, m)), '');
  perform pg_temp.want('... and the decision, which wakes the bot, is no message of one''s own', pg_temp.row(u, (select result_message_id from public.approvals where request_message_id = m)), null);
  a := pg_temp.ask('dan', gen, 'May I?', array[p], now() + interval '1 hour');
  m := (a->>'message_id')::uuid;
  perform pg_temp.want('who is named', pg_temp.row(p, m), 'approval dan');
  perform pg_temp.want('... another member not', pg_temp.row(q, m), null);
  update public.approvals set expires_at = now() where request_message_id = m;
  perform pg_temp.want('past its time, swept or not: gone', concat(pg_temp.row(p, m), pg_temp.row(u, m)), '');
  a := pg_temp.ask('ann', gen, 'Never mind');
  perform public.hub_cancel_approval((select tok from bots where h = 'ann'), null, (a->>'approval_id')::uuid);
  perform pg_temp.want('taken back: gone', pg_temp.row(u, (a->>'message_id')::uuid), null);
  a := public.hub_request_approval(null, p, gen, null, 'A person asks', null, null, null);
  perform pg_temp.want('a person asks: no bot', pg_temp.row(u, (a->>'message_id')::uuid) || pg_temp.col(u, (a->>'message_id')::uuid, 'bots'), 'approval[]');

  -- 8. Order, and how many -----------------------------------------------------------
  perform pg_temp.want('the latest first, approvals among the messages', pg_temp.as_user(u, format($q$
    select (string_agg(message_id::text, ',' order by n) = string_agg(message_id::text, ',' order by at desc, message_id))::text || count(distinct kind)
      from (select w.*, row_number() over () as n from public.waiting_on_me(%L) w) y$q$, ws)), 'true2');
  perform pg_temp.want('each message once', pg_temp.as_user(u, format('select (count(*) = count(distinct message_id))::text from public.waiting_on_me(%L)', ws)), 'true');
  update public.channels set daily_message_budget = 100000 where id = gen;
  perform pg_temp.say(gen, q, '@ann number ' || i) from generate_series(1, 102) i;
  perform pg_temp.report(y.id, 'ann', 'failed', '{}', 'other') from (select id from public.messages where sender_user_id = q) y;
  select id into m from public.messages where sender_user_id = q limit 1;
  perform pg_temp.age(m, '1 day');
  perform pg_temp.want('at most 101', pg_temp.as_user(q, format('select count(*)::text from public.waiting_on_me(%L)', ws)), '101');
  perform pg_temp.want('... the oldest is left out', pg_temp.row(q, m), null);

  -- 9. It only reads -------------------------------------------------------------------
  perform pg_temp.want('stable, with an empty search_path', (select string_agg(concat(n.nspname, ' ', p1.provolatile, ' ', p1.proconfig), ' ' order by n.nspname)
    from pg_proc p1 join pg_namespace n on n.oid = p1.pronamespace where p1.proname = 'waiting_on_me'), 'private s {"search_path=\"\""} public s {"search_path=\"\""}');

  select count(*), array_agg(r.name || ': ' || r.detail order by r.n) filter (where not r.ok) into checks, failures from results r;
  if cardinality(failures) > 0 then
    raise exception '% of % checks failed: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'WAITING ON ME: % checks passed', checks;
end;
$test$;
rollback;
