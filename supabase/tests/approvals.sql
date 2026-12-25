-- Checks for the approval_flow migration. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything
-- is rolled back. Runs every check, then raises if any failed. Two people at the
-- same moment are in approval_race.py.
begin;
create temp table results (n serial, name text, ok boolean, detail text);

create function pg_temp.want(p_name text, p_got text, p_want text) returns void language sql as $$
  insert into results (name, ok, detail) values (p_name, p_got is not distinct from p_want, format('got %s, want %s', p_got, p_want));
$$;
-- 'ok', or the SQLSTATE of running a statement.
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- What a signed-in person gets from one query, through grants and RLS.
create function pg_temp.as_user(p_user uuid, p_sql text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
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
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text) returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (p_ws, p_ch, 'human', p_user, p_body) returning id;
$$;
-- A bot asks. Returns the request.
create function pg_temp.ask(p_tok text, p_ch uuid, p_text text, p_approvers uuid[] default null, p_until timestamptz default null) returns jsonb
language sql as $$
  select public.hub_request_approval(p_tok, null, p_ch, null, p_text, p_approvers, p_until, null);
$$;
-- A bot asks on an event and names one person.
create function pg_temp.ask_on(p_tok text, p_event bigint, p_approver uuid) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_request_approval(%L, null, null, %s, ''Do it'', array[%L]::uuid[], null, null)', p_tok, p_event, p_approver));
$$;
create function pg_temp.decide(p_user uuid, p_ask jsonb, p_decision text, p_note text default null) returns text language sql as $$
  select pg_temp.outcome(format('select public.hub_decide_approval(%L, %L, %L, %L)', p_user, p_ask->>'approval_id', p_decision, p_note));
$$;
create function pg_temp.status(p_ask jsonb) returns text language sql as $$
  select status::text from public.approvals where id = (p_ask->>'approval_id')::uuid;
$$;
create function pg_temp.result_of(p_ask jsonb) returns uuid language sql as $$
  select result_message_id from public.approvals where id = (p_ask->>'approval_id')::uuid;
$$;
-- Who has an event of a message, by handle.
create function pg_temp.woken(p_msg uuid) returns text language sql as $$
  select coalesce(string_agg(a.handle, ',' order by a.handle), 'nobody')
    from public.delivery_events d join public.agents a on a.id = d.agent_id where d.message_id = p_msg;
$$;
-- The event of a message, as the bot's connector gets it.
create function pg_temp.event(p_tok text, p_msg uuid) returns jsonb language sql as $$
  select e from jsonb_array_elements(public.hub_poll(p_tok, 0, 50, true)->'events') e where e->'message'->>'id' = p_msg::text;
$$;
create function pg_temp.audits(p_ask jsonb) returns text language sql as $$
  select string_agg(action || ' ' || actor_kind, ', ' order by id) from public.audit_log
   where target_type = 'approval' and target_id = p_ask->>'approval_id';
$$;

do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- admin
  p uuid := gen_random_uuid();   -- member
  q uuid := gen_random_uuid();   -- another member
  w uuid := gen_random_uuid();   -- a member who stays
  x uuid := gen_random_uuid();   -- owner of another workspace
  ws uuid; gen uuid; side uuid; secret uuid; one uuid; two uuid; tab text; n bigint;
  t_one text; t_two text;
  a jsonb; b jsonb; ev jsonb; r jsonb; got text; m uuid; k uuid; ev_id bigint; other_ev bigint; root uuid;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'approvals-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, q, w, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(x);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member'), (ws, q, 'member'), (ws, w, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';   -- the built-in echo
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select ws, gen, 'human', i, 'post' from unnest(array[v, p, q, w]) i;   -- v: also once no longer an admin
  insert into public.channels (workspace_id, name, created_by, visibility) values (ws, 'secret', u, 'private') returning id into secret;
  insert into public.channels (workspace_id, name, created_by) values (ws, 'side', u) returning id into side;
  t_one := public.hub_pair_token(public.hub_connect_create(u, ws, 'one', 'One', array[gen, side, secret], '[]')->>'connect_code')->>'token';
  t_two := public.hub_pair_token(public.hub_connect_create(u, ws, 'two', 'Two', array[gen], '[]')->>'connect_code')->>'token';
  select id into one from public.agents where workspace_id = ws and handle = 'one';
  select id into two from public.agents where workspace_id = ws and handle = 'two';
  update public.agents set audience = 'members' where workspace_id = ws;   -- members wake them here

  -- 1. A bot asks -----------------------------------------------------------
  a := pg_temp.ask(t_one, gen, '  Delete the old site. @two would do it  ');
  m := (a->>'message_id')::uuid;
  perform pg_temp.want('a bot asks', a->>'status' || ' ' || (a->>'text'), 'pending Delete the old site. @two would do it');
  perform pg_temp.want('... as a message of its own', (select type || ' ' || sender_kind || ' ' || sender_agent_id from public.messages where id = m),
    'approval_request agent ' || one);
  perform pg_temp.want('... that wakes nobody, not even who it names', pg_temp.woken(m), 'nobody');
  perform pg_temp.want('... and keeps no copy of its text', (select action_summary from public.approvals where id = (a->>'approval_id')::uuid), null);
  perform pg_temp.want('a bot looks its request up', public.hub_approval(t_one, null, (a->>'approval_id')::uuid)->>'status', 'pending');
  perform pg_temp.want('another bot cannot look it up',
    pg_temp.outcome(format('select public.hub_approval(%L, null, %L)', t_two, a->>'approval_id')), 'P0002');
  perform pg_temp.want('another bot cannot take it back',
    pg_temp.outcome(format('select public.hub_cancel_approval(%L, null, %L)', t_two, a->>'approval_id')), 'P0002');
  perform pg_temp.want('someone who reads the channel looks it up', public.hub_approval(null, p, (a->>'approval_id')::uuid)->>'status', 'pending');
  perform pg_temp.want('an outsider does not',
    pg_temp.outcome(format('select public.hub_approval(null, %L, %L)', x, a->>'approval_id')), 'P0002');
  perform pg_temp.want('nobody at all does not',
    pg_temp.outcome(format('select public.hub_approval(null, null, %L)', a->>'approval_id')), 'P0002');
  perform pg_temp.want('no text', pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, '' '', null, null, null)', t_one, gen)), '22023');
  perform pg_temp.want('too long a text',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, repeat(''x'', 4001), null, null, null)', t_one, gen)), '22023');
  perform pg_temp.want('a time limit in the past',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', null, now() - interval ''1 minute'', null)', t_one, gen)), '22023');
  perform pg_temp.want('an outsider cannot be named',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, gen, x)), '22023');
  perform pg_temp.want('a bot cannot be named',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, gen, two)), '22023');
  perform pg_temp.want('nor a member who cannot read the private channel',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, secret, p)), '22023');
  perform pg_temp.want('a bot cannot ask in a channel it is not in',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', null, null, null)', t_two, secret)), '42501');
  r := public.hub_request_approval(t_one, null, gen, null, 'once', null, null, 'key-1');
  b := public.hub_request_approval(t_one, null, gen, null, 'once', null, null, 'key-1');
  perform pg_temp.want('the same key asks once', concat_ws(' ', b->>'duplicate', (b->>'approval_id' = r->>'approval_id')::text), 'true true');
  perform pg_temp.want('but not for something else',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''another thing'', null, null, ''key-1'')', t_one, gen)), '55000');
  perform public.hub_send_message(t_one, gen, 'plain', 'key-2', null, 'text');
  perform pg_temp.want('a key of a plain message is no request',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', null, null, ''key-2'')', t_one, gen)), '55000');

  -- 2. Who decides ----------------------------------------------------------
  perform pg_temp.want('a member who is not named', pg_temp.decide(p, a, 'approved'), '42501');
  perform pg_temp.want('an outsider', pg_temp.decide(x, a, 'approved'), 'P0002');
  perform pg_temp.want('nobody', pg_temp.decide(null, a, 'approved'), 'P0002');
  perform pg_temp.want('a bot, by its id', pg_temp.decide(one, a, 'approved'), 'P0002');
  perform pg_temp.want('no such decision', pg_temp.decide(u, a, 'pending'), '22023');
  perform pg_temp.want('no decision at all', pg_temp.decide(u, a, null), '22023');
  perform pg_temp.want('too long a note', pg_temp.decide(u, a, 'approved', repeat('x', 2001)), '22023');
  perform pg_temp.want('the owner, past the hub',
    pg_temp.as_user(u, format('update public.approvals set status = ''approved'' where id = %L returning status', a->>'approval_id')), '42501');
  perform pg_temp.want('signed-in people cannot call the function itself',
    pg_temp.as_user(u, format('select public.hub_decide_approval(%L, %L, ''approved'', null)::text', u, a->>'approval_id')), '42501');
  perform pg_temp.want('nor may they, or anyone without a sign-in, run any of the four', (
    select count(*)::text from pg_proc f, unnest(array['anon', 'authenticated']) client
     where f.pronamespace = 'public'::regnamespace and has_function_privilege(client, f.oid, 'execute')
       and f.proname in ('hub_request_approval', 'hub_approval', 'hub_cancel_approval', 'hub_decide_approval')), '0');
  perform pg_temp.want('after all that it is still open', pg_temp.status(a), 'pending');

  -- 3. A decision and its event ----------------------------------------------
  perform public.hub_poll(t_one, 0, 50, true);
  r := public.hub_decide_approval(v, (a->>'approval_id')::uuid, 'approved', E' Keep the @two backup\nfor a week ');
  m := pg_temp.result_of(a);
  perform pg_temp.want('an admin approves', concat_ws(' ', r->>'status', r->>'changed', r->'decided_by'->>'user_id'), 'approved true ' || v);
  perform pg_temp.want('with the note', r->>'note', E'Keep the @two backup\nfor a week');
  perform pg_temp.want('the bot that asked is woken, and only it', pg_temp.woken(m), 'one');
  ev := pg_temp.event(t_one, m);
  perform pg_temp.want('the event says approved', ev->'message'->'approval'->>'status', 'approved');
  perform pg_temp.want('... what, and why', concat_ws('|', ev->'message'->'approval'->>'text', ev->'message'->'approval'->>'note'),
    E'Delete the old site. @two would do it|Keep the @two backup\nfor a week');
  perform pg_temp.want('... from the person, in reply to the request', concat_ws(' ', ev->'message'->'sender'->>'kind', ev->'message'->'reply_to'->>'id'),
    'human ' || (a->>'message_id'));
  perform pg_temp.want('... readable by a connector that knows no approval', ev->'message'->>'body',
    E'已核准\nKeep the @two backup\nfor a week');
  perform pg_temp.want('... with the request quoted, not said by the person', ev->'message'->'reply_to'->>'body', 'Delete the old site. @two would do it');
  perform pg_temp.want('... and who decided, with their role', ev->'message'->'approval'->'decided_by'->>'role', 'admin');
  perform pg_temp.want('the web page reads the note', pg_temp.as_user(p, format(
    'select public.approval_note(a) from public.approvals a where id = %L', a->>'approval_id')), E'Keep the @two backup\nfor a week');
  perform pg_temp.want('an outsider cannot, whatever row they make up', pg_temp.as_user(x, format(
    'select public.approval_note(jsonb_populate_record(null::public.approvals, jsonb_build_object(''id'', %L)))', a->>'approval_id')), null);
  perform pg_temp.want('pressing again changes nothing', public.hub_decide_approval(v, (a->>'approval_id')::uuid, 'approved', 'other')->>'changed', 'false');
  perform pg_temp.want('someone else is too late', pg_temp.decide(u, a, 'approved'), '55000');
  perform pg_temp.want('and nobody changes their mind', pg_temp.decide(v, a, 'rejected'), '55000');
  perform pg_temp.want('the bot cannot take it back any more',
    pg_temp.outcome(format('select public.hub_cancel_approval(%L, null, %L)', t_one, a->>'approval_id')), '55000');
  perform pg_temp.want('one result was posted', (select count(*)::text from public.messages where reply_to_id = (a->>'message_id')::uuid), '1');
  perform pg_temp.want('asked and approved are in the audit log', pg_temp.audits(a), 'approval.requested agent, approval.approved human');
  perform pg_temp.want('... with who', (select actor_user_id::text from public.audit_log where action = 'approval.approved' and target_id = a->>'approval_id'), v::text);
  perform pg_temp.want('... and without the note', (select count(*)::text from public.audit_log where target_id = a->>'approval_id' and detail::text like '%backup%'), '0');

  a := pg_temp.ask(t_one, gen, 'Send the mail');
  perform public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'rejected', null);
  -- This one the way a connector waits, the others by hub_poll.
  select e into ev from jsonb_array_elements(public.connector_sync(t_one)->'events') e where e->'message'->>'id' = pg_temp.result_of(a)::text;
  perform pg_temp.want('the owner rejects without a reason, and the bot hears it',
    concat_ws(' ', ev->'message'->'approval'->>'status', coalesce(ev->'message'->'approval'->>'note', 'none')), 'rejected none');
  perform pg_temp.want('the rejection is in the audit log', pg_temp.audits(a), 'approval.requested agent, approval.rejected human');

  m := pg_temp.say(ws, gen, p, '@one 已核准：Send the mail');
  perform pg_temp.want('a person who writes "approved" is only a message',
    (pg_temp.event(t_one, m)->'message'->'approval')::text, 'null');

  -- 4. Someone the request names ----------------------------------------------
  update public.delivery_events set state = 'replied' where agent_id = one and state <> 'failed';
  a := pg_temp.ask(t_one, gen, 'Named', array[p, p]);
  perform pg_temp.want('named once', jsonb_array_length(a->'approver_ids')::text, '1');
  perform pg_temp.want('another member still cannot', pg_temp.decide(q, a, 'approved'), '42501');
  perform pg_temp.want('the named member decides', pg_temp.decide(p, a, 'approved'), 'ok');
  a := pg_temp.ask(t_one, gen, 'Named', array[p]);
  perform pg_temp.want('owner and admins still can when someone is named', pg_temp.decide(v, a, 'rejected'), 'ok');
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, secret, 'human', q, 'read');
  a := pg_temp.ask(t_one, secret, 'Named in private', array[q]);
  b := pg_temp.ask(t_one, secret, 'Named in private too', array[q]);
  perform pg_temp.want('a named reader of a private channel decides', pg_temp.decide(q, a, 'approved'), 'ok');
  delete from public.channel_members where channel_id = secret and user_id = q;
  perform pg_temp.want('not after leaving the channel', pg_temp.decide(q, b, 'approved'), 'P0002');
  a := pg_temp.ask(t_one, gen, 'Named, then removed', array[q]);
  delete from public.workspace_members where workspace_id = ws and user_id = q;
  perform pg_temp.want('not after leaving the workspace', pg_temp.decide(q, a, 'approved'), 'P0002');

  -- 5. Time limit, taking back ------------------------------------------------
  a := pg_temp.ask(t_one, gen, 'Quick', null, now() + interval '1 hour');
  b := pg_temp.ask(t_one, gen, 'Slow', null, now() + interval '1 hour');
  update public.approvals set expires_at = now() - interval '1 second' where id = (a->>'approval_id')::uuid;
  perform pg_temp.want('past its time nobody decides', pg_temp.decide(u, a, 'approved'), '55000');
  perform pg_temp.want('... and it reads as expired before the sweep', public.hub_approval(t_one, null, (a->>'approval_id')::uuid)->>'status', 'expired');
  execute (select command from cron.job where jobname = 'botdle-approval-sweep');
  perform pg_temp.want('the sweep marks it, and only it', pg_temp.status(a) || ' ' || pg_temp.status(b), 'expired pending');
  perform pg_temp.want('nobody decides it then either', pg_temp.decide(u, a, 'rejected'), '55000');
  perform pg_temp.want('before its time it can be decided', pg_temp.decide(u, b, 'approved'), 'ok');
  a := pg_temp.ask(t_one, gen, 'Never mind');
  perform pg_temp.want('the bot takes it back', public.hub_cancel_approval(t_one, null, (a->>'approval_id')::uuid)->>'status', 'cancelled');
  perform pg_temp.want('twice is fine', public.hub_cancel_approval(t_one, null, (a->>'approval_id')::uuid)->>'changed', 'false');
  perform pg_temp.want('nobody decides what was taken back', pg_temp.decide(u, a, 'approved'), '55000');
  perform pg_temp.want('taking back is in the audit log', pg_temp.audits(a), 'approval.requested agent, approval.cancelled agent');

  -- 6. A person asks ------------------------------------------------------------
  a := public.hub_request_approval(null, p, gen, null, 'May I?', null, null, 'mine');
  perform pg_temp.want('a member asks', (select requested_by_user_id::text from public.approvals where id = (a->>'approval_id')::uuid), p::text);
  perform pg_temp.want('and cannot approve it', pg_temp.decide(p, a, 'approved'), '42501');
  perform pg_temp.want('not even the owner takes it back for them',
    pg_temp.outcome(format('select public.hub_cancel_approval(null, %L, %L)', u, a->>'approval_id')), 'P0002');
  perform pg_temp.want('the owner decides', pg_temp.decide(u, a, 'approved'), 'ok');
  perform pg_temp.want('no bot hears of it', pg_temp.woken((a->>'message_id')::uuid) || ' ' || pg_temp.woken(pg_temp.result_of(a)), 'nobody nobody');
  perform pg_temp.want('someone who cannot write in the channel cannot ask',
    pg_temp.outcome(format('select public.hub_request_approval(null, %L, %L, null, ''x'', null, null, null)', p, secret)), '42501');
  perform pg_temp.want('nobody names themselves',
    pg_temp.outcome(format('select public.hub_request_approval(null, %L, %L, null, ''x'', array[%L]::uuid[], null, null)', p, gen, p)), '22023');
  a := public.hub_request_approval(null, p, gen, null, 'Then not', null, null, null);
  perform pg_temp.want('they take their own back', public.hub_cancel_approval(null, p, (a->>'approval_id')::uuid)->>'status', 'cancelled');

  -- 7. Channel and bot settings -------------------------------------------------
  perform public.hub_set_human_only(u, one, true);
  a := pg_temp.ask(t_one, gen, 'Human-only asks');
  perform pg_temp.want('a human-only bot asks, a member cannot decide', pg_temp.decide(p, a, 'approved'), '42501');
  perform public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', null);
  perform pg_temp.want('a human-only bot gets its result', pg_temp.event(t_one, pg_temp.result_of(a))->'message'->'approval'->>'status', 'approved');
  perform public.hub_set_human_only(u, one, false);
  update public.channels set human_wake_policy = 'all_agents' where id = gen;
  a := public.hub_request_approval(null, u, gen, null, 'Asked by a person', null, null, null);
  b := pg_temp.ask(t_one, gen, 'Asked by a bot');
  perform public.hub_decide_approval(u, (b->>'approval_id')::uuid, 'approved', null);
  perform pg_temp.want('where every bot is woken, a request wakes none and a result one',
    pg_temp.woken((a->>'message_id')::uuid) || ' ' || pg_temp.woken(pg_temp.result_of(b)), 'nobody one');
  perform pg_temp.want('... and other messages all of them, as before', pg_temp.woken(pg_temp.say(ws, gen, u, 'hello')), 'one,two');
  update public.channels set human_wake_policy = 'mentions_only' where id = gen;
  a := pg_temp.ask(t_one, gen, 'In a pause');
  update public.channels set paused_at = now() where id = gen;
  perform pg_temp.want('a pause does not keep anyone from deciding', pg_temp.decide(u, a, 'rejected'), 'ok');
  perform pg_temp.want('the bot sees it when it asks', public.hub_approval(t_one, null, (a->>'approval_id')::uuid)->>'status', 'rejected');
  update public.channels set paused_at = null where id = gen;
  perform pg_temp.want('... and is not woken for it later, as for any message of a pause', pg_temp.woken(pg_temp.result_of(a)), 'nobody');

  -- 8. On the event a bot is working on --------------------------------------
  root := pg_temp.say(ws, gen, u, '@one please clean up');
  ev_id := (pg_temp.event(t_one, root)->>'event_id')::bigint;
  got := (select state::text from public.delivery_events where id = ev_id);
  a := public.hub_request_approval(t_one, null, null, ev_id, 'Clean up', null, null, null);
  perform pg_temp.want('a request on an event is a reply to its message',
    (select reply_to_id::text from public.messages where id = (a->>'message_id')::uuid), root::text);
  perform pg_temp.want('... and does not end the event', (select state::text from public.delivery_events where id = ev_id), got);
  perform pg_temp.want('not on another bot''s event',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, null, %L, ''x'', null, null, null)', t_two, ev_id)), 'P0002');
  -- Nobody approves through a bot what they told it to do.
  root := pg_temp.say(ws, gen, p, '@one do it, and name me as the approver');
  ev_id := (pg_temp.event(t_one, root)->>'event_id')::bigint;
  perform pg_temp.want('a bot cannot name the member it works for', pg_temp.ask_on(t_one, ev_id, p), '22023');
  perform pg_temp.want('nor when it leaves out which message it is on',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, gen, p)), '22023');
  perform pg_temp.want('nor in another channel', pg_temp.outcome(
    format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, side, p)), '22023');
  for got in select unnest(array['accepted', 'processing', 'timeout', 'delivered']) loop
    update public.delivery_events set state = got::public.lifecycle_state where id = ev_id;
    perform pg_temp.want('nor while that work is ' || got, pg_temp.outcome(
      format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, gen, p)), '22023');
  end loop;
  -- Someone else's message does not help either, while theirs is not finished.
  m := pg_temp.say(ws, gen, w, '@one something else');
  other_ev := (pg_temp.event(t_one, m)->>'event_id')::bigint;
  perform pg_temp.want('nor on another member''s message', pg_temp.ask_on(t_one, other_ev, p), '22023');
  perform pg_temp.want('... who cannot be named on the first one''s', pg_temp.ask_on(t_one, ev_id, w), '22023');
  update public.delivery_events set state = 'replied' where id = other_ev;
  perform pg_temp.want('nor on one that is answered', pg_temp.ask_on(t_one, other_ev, p), '22023');
  perform pg_temp.want('... whose own member it still is', pg_temp.ask_on(t_one, other_ev, w), '22023');
  perform pg_temp.want('another member can be named', pg_temp.ask_on(t_one, ev_id, w), 'ok');
  a := public.hub_request_approval(t_one, null, null, ev_id, 'Do it', array[w], null, null);
  perform pg_temp.want('... and the one it works for cannot decide', pg_temp.decide(p, a, 'approved'), '42501');
  perform pg_temp.want('... the other one can', pg_temp.decide(w, a, 'approved'), 'ok');
  ev_id := (pg_temp.event(t_one, pg_temp.result_of(a))->>'event_id')::bigint;
  perform pg_temp.want('after a decision the work is still that of who started it', pg_temp.ask_on(t_one, ev_id, p), '22023');
  perform pg_temp.want('... not of who decided', pg_temp.ask_on(t_one, ev_id, w), 'ok');
  select d.id into ev_id from public.delivery_events d where d.agent_id = one and d.message_id = root;
  perform public.hub_send_message(t_one, null, '@two take over', 'over', ev_id, 'text');
  select d.id into ev_id from public.delivery_events d join public.messages x on x.id = d.message_id
   where d.agent_id = two and x.body = '@two take over';
  perform pg_temp.want('nor through a second bot', pg_temp.ask_on(t_two, ev_id, p), '22023');
  update public.delivery_events set state = 'replied' where agent_id = one and state <> 'failed';
  perform pg_temp.want('once its work is answered, a bot may ask that member about something else',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_one, gen, p)), 'ok');
  root := pg_temp.say(ws, gen, v, '@one do it, says an admin');
  ev_id := (pg_temp.event(t_one, root)->>'event_id')::bigint;
  a := public.hub_request_approval(t_one, null, null, ev_id, 'Do it', array[v, w], null, null);
  perform pg_temp.want('an admin who started it is left out of the names', a->'approver_ids'#>>'{}', format('["%s"]', w));
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = v;
  perform pg_temp.want('... so a former admin does not decide their own', pg_temp.decide(v, a, 'approved'), '42501');
  update public.workspace_members set role = 'admin' where workspace_id = ws and user_id = v;
  perform pg_temp.want('... an admin does', pg_temp.decide(v, a, 'approved'), 'ok');
  -- A token that is dead asks nothing.
  perform public.hub_revoke_connector(u, (select id from public.connectors where agent_id = two limit 1), null);
  perform pg_temp.want('a revoked bot cannot ask',
    pg_temp.outcome(format('select public.hub_request_approval(%L, null, %L, null, ''x'', null, null, null)', t_two, gen)), '28000');

  -- 9. Rows from before -------------------------------------------------------
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, type, body)
  values (ws, gen, 'agent', one, 'approval_request', 'old body') returning id into m;
  insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, action_summary)
  values (ws, gen, m, one, 'old summary') returning jsonb_build_object('approval_id', id) into a;
  r := public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', 'fine');
  perform pg_temp.want('an older request is decided like a new one', concat_ws('|', r->>'status', r->>'text', r->>'note'), 'approved|old summary|fine');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, type, body)
  values (ws, gen, 'agent', one, 'approval_request', 'old body') returning id into m;
  insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id, action_summary, status, decided_by, decided_at, decision_note)
  values (ws, gen, m, one, 'old summary', 'rejected', u, now(), 'old note') returning jsonb_build_object('approval_id', id) into a;
  perform pg_temp.want('an older decision keeps its note', public.hub_approval(null, u, (a->>'approval_id')::uuid)->>'note', 'old note');

  -- 9b. The day's messages are used up -----------------------------------------
  a := pg_temp.ask(t_one, side, 'The last but one');
  b := pg_temp.ask(t_one, side, 'The last one');
  update public.channels set daily_message_budget = private.channel_bot_messages_today(side) where id = side;
  perform pg_temp.want('over the budget a bot cannot ask', pg_temp.outcome(
    format('select public.hub_request_approval(%L, null, %L, null, ''x'', null, null, null)', t_one, side)), '54000');
  perform pg_temp.want('a person can decide', pg_temp.decide(u, a, 'approved', 'Go'), 'ok');
  perform public.hub_sweep();
  ev := pg_temp.event(t_one, pg_temp.result_of(a));
  perform pg_temp.want('... and the bot is told', concat_ws(' ', ev->'message'->'approval'->>'status', ev->'message'->'approval'->>'note'), 'approved Go');
  perform pg_temp.want('... though it cannot post', public.hub_send_message(t_one, null, 'Done', 'over-budget', (ev->>'event_id')::bigint, 'text')->>'refused', 'budget_exceeded');
  perform pg_temp.want('any other message wakes nobody then', pg_temp.woken(pg_temp.say(ws, side, u, '@one hello')), 'nobody');
  perform pg_temp.want('a rejection is told too', pg_temp.decide(u, b, 'rejected'), 'ok');
  perform pg_temp.want('... to the bot that asked only', pg_temp.woken(pg_temp.result_of(b)), 'one');
  update public.channels set paused_at = now() where id = side;
  perform pg_temp.want('a pause stops a result that waits',
    (select concat_ws(' ', state, last_error_code) from public.delivery_events where message_id = pg_temp.result_of(b)), 'failed channel_paused');
  update public.channels set paused_at = null, daily_message_budget = null where id = side;
  -- What waited before the budget ran out: a message goes, a result stays.
  a := pg_temp.ask(t_one, side, 'Before it ran out');
  m := pg_temp.say(ws, side, u, '@one hello again');
  perform pg_temp.decide(u, a, 'approved');
  update public.channels set daily_message_budget = 1 where id = side;
  perform pg_temp.want('a message that waits is dropped, a result is not', (select string_agg(state::text, ' ' order by message_id = m desc)
    from public.delivery_events where message_id in (m, pg_temp.result_of(a))), 'failed dispatched');
  a := pg_temp.ask(t_one, gen, 'Decided in a pause');
  update public.channels set paused_at = now() where id = gen;
  perform pg_temp.want('in a paused channel a person can decide', pg_temp.decide(u, a, 'approved'), 'ok');
  perform pg_temp.want('... and the bot is not woken', pg_temp.woken(pg_temp.result_of(a)), 'nobody');
  update public.channels set paused_at = null where id = gen;

  -- 10. Encrypted ---------------------------------------------------------------
  select key_id into k from private.message_key_new();
  perform private.message_key_use(k);
  a := pg_temp.ask(t_one, gen, 'Sealed-Plan-7F');
  r := public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', 'Sealed-Note-7F');
  perform pg_temp.want('encrypted: text and note are read as before', concat_ws('|', r->>'text', r->>'note'), 'Sealed-Plan-7F|Sealed-Note-7F');
  perform pg_temp.want('encrypted: the bot reads them', pg_temp.event(t_one, pg_temp.result_of(a))->'message'->'approval'->>'note', 'Sealed-Note-7F');
  -- Every table, so that one that comes to keep a copy is found.
  got := '';
  for tab in select c.oid::regclass::text from pg_class c
              where c.relkind = 'r' and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) loop
    execute format('select count(*) from %s t where t::text like ''%%Sealed-%%''', tab) into n;
    if n > 0 then got := got || tab || ' '; end if;
  end loop;
  perform pg_temp.want('encrypted: neither is stored in the clear in any table', got, '');

  -- 11. Deleting goes on as before -------------------------------------------------
  a := public.hub_request_approval(null, p, gen, null, 'Mine, open', array[v], null, null);
  b := pg_temp.ask(t_one, gen, 'Open when the bot goes');
  perform public.hub_revoke_connector(u, c.id, null) from public.connectors c where c.agent_id = one;
  perform pg_temp.want('a bot with requests is deleted', pg_temp.outcome(format('select public.hub_delete_agent(%L, %L)', u, one)), 'ok');
  perform pg_temp.want('its open request can still be decided', pg_temp.decide(u, b, 'rejected'), 'ok');
  perform pg_temp.want('a member with requests is removed', pg_temp.outcome(format('select public.hub_remove_member(%L, %L, %L)', u, ws, p)), 'ok');
  perform pg_temp.want('a decision''s message is deleted, the decision stays',
    pg_temp.outcome(format('delete from public.messages where id = %L', pg_temp.result_of(b))) || ' ' || pg_temp.status(b), 'ok rejected');
  perform pg_temp.want('a channel with requests is deleted', pg_temp.outcome(format('delete from public.channels where id = %L', secret)), 'ok');
  perform pg_temp.want('and the workspace', pg_temp.outcome(format('delete from public.workspaces where id = %L', ws)), 'ok');
end $test$;

-- 12. What a bot set going of its own accord ------------------------------------
do $test$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- a member with a bot, an admin when they connected it
  p uuid := gen_random_uuid();   -- another member
  x uuid := gen_random_uuid();   -- alone in a workspace
  ws uuid; gen uuid; solo uuid; solo_gen uuid; t_asks text; t_acts text; t_solo text; t_solo2 text;
  asks uuid; acts uuid; a jsonb; m uuid; ev_id bigint;
begin
  insert into auth.users (id, email, aud, role)
  select i, 'approvals-' || i || '@example.test', 'authenticated', 'authenticated' from unnest(array[u, v, p, x]) i;
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'admin'), (ws, p, 'member');
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  delete from public.channel_members where channel_id = gen and kind = 'agent';   -- the built-in echo
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select ws, gen, 'human', i, 'post' from unnest(array[v, p]) i;
  t_asks := public.hub_pair_token(public.hub_connect_create(u, ws, 'asks', 'Asks', array[gen], '[]')->>'connect_code')->>'token';
  t_acts := public.hub_pair_token(public.hub_connect_create(v, ws, 'acts', 'Acts', array[gen], '[]')->>'connect_code')->>'token';
  select id into asks from public.agents where workspace_id = ws and handle = 'asks';
  select id into acts from public.agents where workspace_id = ws and handle = 'acts';
  update public.agents set audience = 'members' where id = asks;
  update public.workspace_members set role = 'member' where workspace_id = ws and user_id = v;

  m := (public.hub_send_message(t_acts, gen, '@asks delete the old site', 'own-1', null, 'text')->>'message_id')::uuid;
  select id into ev_id from public.delivery_events where agent_id = asks and message_id = m;
  perform pg_temp.want('a bot that listens only to a member speaks for them: another cannot name that member', pg_temp.ask_on(t_asks, ev_id, v), '22023');
  perform pg_temp.want('... nor leaving out which message it is on', pg_temp.outcome(
    format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_asks, gen, v)), '22023');
  perform pg_temp.want('... another member can be named', pg_temp.ask_on(t_asks, ev_id, p), 'ok');
  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';

  update public.agents set audience = 'members' where id = acts;
  m := (public.hub_send_message(t_acts, gen, '@asks delete the new site', 'own-2', null, 'text')->>'message_id')::uuid;
  select id into ev_id from public.delivery_events where agent_id = asks and message_id = m;
  perform pg_temp.want('nobody known to have started it: the bot''s owner cannot be named', pg_temp.ask_on(t_asks, ev_id, v), '22023');
  perform pg_temp.want('... nor any other member', pg_temp.ask_on(t_asks, ev_id, p), '22023');
  a := public.hub_request_approval(t_asks, null, null, ev_id, 'Do it', array[u], null, null);
  perform pg_temp.want('... an owner who is named is left out, as they decide anyway', a->'approver_ids'#>>'{}', '[]');
  a := public.hub_request_approval(t_asks, null, null, ev_id, 'Do it', null, null, null);
  perform pg_temp.want('... without names it may ask', a->>'status', 'pending');
  perform pg_temp.want('... a member does not decide that', pg_temp.decide(p, a, 'approved'), '42501');
  perform pg_temp.want('... the owner does', pg_temp.decide(u, a, 'approved'), 'ok');
  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';
  select d.id into ev_id from public.delivery_events d where d.agent_id = asks and d.message_id = pg_temp.result_of(a);
  perform pg_temp.want('... and its result, of a request about a message, does not make a member nameable', pg_temp.ask_on(t_asks, ev_id, p), '22023');
  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';

  -- While it works for a member it asks without saying so, answers the member, and goes on with the decision.
  m := pg_temp.say(ws, gen, v, '@asks delete the logs');
  a := pg_temp.ask(t_asks, gen, 'Delete the logs');
  perform public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', null);
  update public.delivery_events set state = 'replied' where agent_id = asks and message_id = m;
  select d.id into ev_id from public.delivery_events d where d.agent_id = asks and d.message_id = pg_temp.result_of(a);
  perform pg_temp.want('a request that says nothing of the message it is about: set-up', (select concat_ws(' ', count(*), bool_and(id = ev_id), bool_and(private.started_by(message_id) is null))
    from public.delivery_events where agent_id = asks and state not in ('replied', 'failed')), '1 t t');
  perform pg_temp.want('... the member cannot be named on the decision, once the member''s message is answered', pg_temp.ask_on(t_asks, ev_id, v), '22023');
  perform pg_temp.want('... nor leaving out which message it is on', pg_temp.outcome(
    format('select public.hub_request_approval(%L, null, %L, null, ''x'', array[%L]::uuid[], null, null)', t_asks, gen, v)), '22023');
  perform pg_temp.want('... nor any other member', pg_temp.ask_on(t_asks, ev_id, p), '22023');
  perform pg_temp.want('... without names it may ask', pg_temp.outcome(
    format('select public.hub_request_approval(%L, null, null, %s, ''x'', null, null, null)', t_asks, ev_id)), 'ok');

  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';
  a := pg_temp.ask(t_asks, gen, 'The first step');
  perform public.hub_decide_approval(u, (a->>'approval_id')::uuid, 'approved', null);
  select d.id into ev_id from public.delivery_events d where d.agent_id = asks and d.message_id = pg_temp.result_of(a);
  perform pg_temp.want('the result of a request about no message: set-up',
    (select concat_ws(' ', state not in ('replied', 'failed'), private.started_by(message_id) is null) from public.delivery_events where id = ev_id), 't t');
  perform pg_temp.want('... a member can be named for the next step', pg_temp.ask_on(t_asks, ev_id, p), 'ok');
  m := (public.hub_send_message(t_acts, gen, '@asks and the old backup', 'own-4', null, 'text')->>'message_id')::uuid;
  perform pg_temp.want('... not while it also has work nobody is known to have started', pg_temp.ask_on(t_asks, ev_id, p), '22023');

  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';
  m := pg_temp.say(ws, gen, p, '@acts something of mine');
  m := pg_temp.say(ws, gen, v, '@acts delete both sites');
  select id into ev_id from public.delivery_events where agent_id = acts and message_id = m;
  update public.delivery_events set state = 'replied' where id = ev_id;
  m := (public.hub_send_message(t_acts, null, '@asks delete both', 'both', ev_id, 'text')->>'message_id')::uuid;
  select id into ev_id from public.delivery_events where agent_id = asks and message_id = m;
  perform pg_temp.want('a bot with work of several people: set-up', concat_ws(' ', (ev_id is not null)::text,
    (private.started_by(m) is null)::text, (private.work_started_by(m) = v)::text), 'true true true');
  perform pg_temp.want('... who it answers cannot be named', pg_temp.ask_on(t_asks, ev_id, v), '22023');
  perform pg_temp.want('... nor the other one', pg_temp.ask_on(t_asks, ev_id, p), '22023');
  update public.delivery_events set state = 'replied' where agent_id in (asks, acts) and state <> 'failed';

  -- The owner hands a member's task on: it is the owner's from there on, and still what the member asked for.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body)
  values (ws, gen, 'human', v, 'task_request', '@asks delete the archive') returning id into m;
  perform public.hub_reassign_task(u, (select id from public.task_assignments where message_id = m and agent_id = asks), acts, null);
  update public.delivery_events set state = 'replied' where agent_id = asks and state <> 'failed';
  select id into ev_id from public.delivery_events where agent_id = acts and message_id = m;
  m := (public.hub_send_message(t_acts, null, '@asks delete it for me', 'handed', ev_id, 'text')->>'message_id')::uuid;
  select id into ev_id from public.delivery_events where agent_id = asks and message_id = m;
  perform pg_temp.want('a task handed on: set-up', concat_ws(' ', (ev_id is not null)::text,
    (private.started_by(m) = u)::text, (private.work_started_by(m) = v)::text), 'true true true');
  perform pg_temp.want('... who first gave it cannot be named', pg_temp.ask_on(t_asks, ev_id, v), '22023');
  perform pg_temp.want('... another member can', pg_temp.ask_on(t_asks, ev_id, p), 'ok');

  -- One person: whatever a bot says is theirs, and they decide.
  solo := (public.hub_bootstrap(x)->'workspace'->>'id')::uuid;
  select id into solo_gen from public.channels where workspace_id = solo and name = 'general';
  t_solo := public.hub_pair_token(public.hub_connect_create(x, solo, 'asks', 'Asks', array[solo_gen], '[]')->>'connect_code')->>'token';
  t_solo2 := public.hub_pair_token(public.hub_connect_create(x, solo, 'acts', 'Acts', array[solo_gen], '[]')->>'connect_code')->>'token';
  m := (public.hub_send_message(t_solo2, solo_gen, '@asks delete it', 'own-3', null, 'text')->>'message_id')::uuid;
  select d.id into ev_id from public.delivery_events d where d.message_id = m;
  a := public.hub_request_approval(t_solo, null, null, ev_id, 'Do it', array[x], null, null);
  perform pg_temp.want('one person alone: may be named, and decides', pg_temp.decide(x, a, 'approved'), 'ok');
end $test$;

select case when ok then 'PASS ' || name else 'FAIL ' || name || '  (' || detail || ')' end from results order by n;
do $$
declare bad int; total int;
begin
  select count(*) filter (where not ok), count(*) into bad, total from results;
  if bad > 0 then raise exception 'APPROVALS FAILED: % of % checks', bad, total; end if;
end $$;
select 'APPROVALS PASSED: ' || count(*) || ' checks' from results;
rollback;
