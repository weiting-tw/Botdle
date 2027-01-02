-- Goes back from 20270102090000_message_versions. Not a migration: nothing applies it by itself.
-- Apply the whole file in one transaction (psql -1), and take its row out of supabase_migrations.schema_migrations.
-- Find that row by name = 'message_versions', not by the number of this file: the hosted project records the time it was
-- applied as the version.
--
-- It refuses, and nothing has changed, when
--   20270102130000_edit_message is there. Go back from that one first, with its own file;
--   a message was changed. What it said before is only here, and so is which text a bot got. Switch it off instead:
--     update private.edit_settings set enabled = false;
--   a later migration changed one of the functions. Go back from that one first;
--   it can't get its locks in about 10 seconds: those of the migration, and the two that one may read.
-- What is lost: which version each delivery was, always the first, and what the approvals since then rest on.

do $$
begin
  if to_regprocedure('public.hub_edit_message(uuid,uuid,text,integer)') is not null then
    raise exception 'hub_edit_message is there: go back from 20270102130000_edit_message first';
  end if;
  for try in 1..100 loop
    begin
      lock table public.messages, public.delivery_events, public.approvals, private.message_versions, private.message_locks,
        private.edit_settings, private.message_keys, private.mcp_webhook_deliveries in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
  if exists (select 1 from private.message_versions) or exists (select 1 from public.messages where version > 1) then
    raise exception 'messages were changed: going back would lose what they said before';
  end if;
end;
$$;

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('public.hub_poll(text,bigint,integer,boolean)', 'f897913e3bd71e48a6a47c60d628a849'),
    ('public.hub_mcp_webhook_claim(text,integer)', '604658ec55b680189d36fd77895667fe'),
    ('private.hosted_echo_run()', '7061624d275e7354973f9f77ebe28e01'),
    ('private.messages_seal(integer)', '221480f803a09f26990eff17b362e936'),
    ('private.messages_unseal(integer)', '2d8196cfeb37efaefdaa9a3ddfe40d01'),
    ('private.message_key_drop(uuid)', '130bd9a264b65f40cf88927fb671edf3'),
    ('private.message_encryption_status()', '0b944e4bc53719fcab5835095b19ff32')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was after 20270102090000_message_versions: go back from what changed it first', f.signature;
    end if;
  end loop;
end
$guard$;

CREATE OR REPLACE FUNCTION public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  cur bigint := greatest(coalesce(p_cursor, 0), 0);
  ses uuid := private.poll_session();
  -- Only one program can have this cursor (20261224160000_redeliver_unreceived).
  sole boolean := exists (select 1 from public.delivery_events p
                          where p.connector_id = c.id and p.event_seq = cur and not p.handed_twice
                            and p.handed_at > coalesce(c.registered_at, '-infinity'));
  events jsonb;
  next_cursor bigint;
begin
  perform public.hub_sweep();

  if coalesce(p_touch, true) then
    update public.connectors
       set observed_poll_interval_seconds = case when last_poll_at is null then observed_poll_interval_seconds
             else greatest(0, least(extract(epoch from now() - last_poll_at)::integer, 86400)) end,
           last_poll_at = now(), last_heartbeat_at = now(),
           status = 'connected', disconnected_at = null
     where id = c.id;
  end if;

  with picked as (
    select d.id, coalesce(d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end, false) as unreceived, d.handed_at as before from public.delivery_events d
    where d.connector_id = c.id
      and d.state = 'dispatched'
      and d.attempt < 6
      and ((d.leased_until is null or d.leased_until < now())
           and (d.next_attempt_at is null or d.next_attempt_at <= now())
           or d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end
              and d.attempt between 1 and 3
              and d.handed_at <= now() - interval '3 seconds')
      and (d.event_seq > cur or d.attempt > 0)
      and private.e2e_may_hand(d.channel_id, p_token)
    order by d.event_seq
    limit lim
    for update skip locked
  ), leased as (
    update public.delivery_events d
       set attempt = d.attempt + 1,
           handed_at = now(), handed_cursor = cur, handed_session = ses,
           handed_twice = d.handed_twice or d.attempt > 0 and not picked.unreceived,
           leased_until = now() + make_interval(secs => c.lease_seconds),
           next_attempt_at = now() + make_interval(secs => c.lease_seconds)
             + (array[interval '1 second', interval '5 seconds', interval '30 seconds',
                      interval '2 minutes', interval '10 minutes', interval '10 minutes'])[least(d.attempt + 1, 6)]
      from picked
     where d.id = picked.id
    returning d.*, picked.unreceived, picked.before
  ), logged as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select l.workspace_id, l.channel_id, l.message_id, l.id, l.connector_id,
           'dispatched', 'dispatcher', l.attempt, 'lease_expired',
           jsonb_build_object('redelivery', true, 'unreceived', l.unreceived, 'handed_before', l.before)
    from leased l where l.attempt > 1
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', l.id,
           'seq', l.event_seq,
           'attempt', l.attempt,
           'leased_until', l.leased_until,
           'channel', jsonb_build_object('id', ch.id, 'name', ch.name, 'topic', ch.topic,
             'hop_limit', ch.hop_limit, 'e2e', ch.e2e,
             'bots', private.channel_roster(ch.id, l.agent_id)),
           'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name,
             'permissions', private.bot_permissions(ya.id, ch.id)),
           'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', r.id, 'hop', r.hop, 'created_at', r.created_at,
                         'body', left(private.message_text(r.m), 600), 'truncated', char_length(private.message_text(r.m)) > 600,
                         'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id,
                                                      ra.handle, ra.display_name)) || private.e2e_message(r.m)
                       order by r.created_at), '[]'::jsonb)
                      -- In the channel: what was said there since the bot's last message there, not in threads.
                      from (select x.* from (select rm as m, rm.* from public.messages rm
                            where m.thread_root_id is null and rm.thread_root_id is null
                              and rm.channel_id = m.channel_id and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id and om.thread_root_id is null
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) x
                            -- In a thread: the message it hangs from, always, and the same from that thread only.
                            union all
                            select rt as m, rt.* from public.messages rt
                            where rt.channel_id = m.channel_id and rt.id = m.thread_root_id
                            union all
                            select x.* from (select rm as m, rm.* from public.messages rm
                            where rm.channel_id = m.channel_id and rm.thread_root_id = m.thread_root_id
                              and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id and om.thread_root_id = m.thread_root_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 7) x) r
                      left join public.agents ra on ra.id = r.sender_agent_id),
           'session_id', sm.session_id, 'reactions', private.reactions_to(l.agent_id, l.channel_id),
           -- Beside the message, never in its text: see private.channel_context.
           'channel_context', case when private.bot_in_channel(l.agent_id, ch.id) then private.channel_context(ch.id) end,
           -- Set by the hub: who started the chain of wakes that led here.
           'origin', private.hub_origin(m.id),
           'message', jsonb_build_object(
             'id', m.id, 'type', m.type, 'body', private.task_event_body(m, l.agent_id), 'hop', m.hop,
             'thread_root_id', m.thread_root_id, 'reply_to_id', m.reply_to_id,
             'reply_to', private.replied_to(m),
             'task', private.task_spec(m),
             'approval', private.approval_result(m.id),
             'created_at', m.created_at,
             'sender', private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id,
                                          sa.handle, sa.display_name)) || private.e2e_message(m)
             || case when m.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb)
         order by l.event_seq), '[]'::jsonb),
         max(l.event_seq)
    into events, next_cursor
  from leased l
  join public.messages m on m.id = l.message_id
  join public.channels ch on ch.id = l.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  join public.agents ya on ya.id = l.agent_id
  left join public.session_mappings sm
    on sm.channel_id = l.channel_id and sm.agent_id = l.agent_id and sm.thread_root_id is null;

  return jsonb_build_object(
    'events', events,
    'next_cursor', greatest(cur, coalesce(next_cursor, 0)),
    'lease_seconds', c.lease_seconds);
end;
$function$;

CREATE OR REPLACE FUNCTION public.hub_mcp_webhook_claim(p_key text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  items jsonb;
begin
  perform private.mcp_webhook_check_key(p_key);
  perform private.channel_close_waiting();
  with due as (
    select d.id from private.mcp_webhook_deliveries d
    where d.state = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ), allowed as (
    select d.id
    from due
    join private.mcp_webhook_deliveries d on d.id = due.id
    join private.mcp_subscriptions s on s.id = d.subscription_id and s.expires_at > now()
    join public.connectors c on c.id = s.connector_id and c.status <> 'revoked'
    join public.agents a on a.id = c.agent_id and a.archived_at is null
    join public.delivery_events e on e.id = d.event_id and e.connector_id = c.id and e.workspace_id = c.workspace_id
      and e.state not in ('replied', 'failed', 'timeout')
      and (s.channel_id is null or s.channel_id = e.channel_id)
    join public.channel_members cm on cm.channel_id = e.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
    where d.attempt < 5
      and not exists (select 1 from public.channels x where x.id = e.channel_id and x.archived_at is not null)
      and exists (select 1 from public.connector_credentials k
                  where k.connector_id = c.id and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()))
  ), taken as (
    update private.mcp_webhook_deliveries d
       set state = case when al.id is null then 'abandoned' else 'pending' end,
           last_error = case when al.id is null and d.attempt < 5 then 'not_allowed' else d.last_error end,
           attempt = d.attempt + case when al.id is null then 0 else 1 end,
           next_attempt_at = now() + make_interval(mins => least(d.attempt + 1, 4))
      from due left join allowed al on al.id = due.id
     where d.id = due.id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'attempt', t.attempt, 'webhook_id', t.webhook_id,
           'subscription_id', s.id, 'url', s.url,
           'secrets', case when s.old_secret_until > now() then to_jsonb(string_to_array(v.decrypted_secret, ' '))
                           else jsonb_build_array(split_part(v.decrypted_secret, ' ', 1)) end,
           'name', s.name, 'timestamp', e.created_at,
           'data', jsonb_build_object(
             'event_id', e.id, 'message_id', m.id, 'channel', ch.name, 'approval', private.approval_result(m.id) - 'text' - 'create_channel',
             'from', case when m.sender_kind = 'agent' then '@' || sa.handle
                          else private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id, null, null)->>'display_name' end,
             'text', left(private.message_text(m), 280), 'truncated', char_length(private.message_text(m)) > 280, 'hop', m.hop, 'channel_context', private.channel_context(ch.id)))), '[]'::jsonb)
    into items
  from taken t
  join private.mcp_subscriptions s on s.id = t.subscription_id
  join vault.decrypted_secrets v on v.id = s.secret_id
  join public.delivery_events e on e.id = t.event_id
  join public.messages m on m.id = e.message_id
  join public.channels ch on ch.id = e.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  where t.state = 'pending';
  return items;
end;
$function$;

CREATE OR REPLACE FUNCTION private.hosted_echo_run()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  h record;
  tok text;
  res jsonb;
  ev jsonb;
  eid bigint;
  who text;
  said text;
  sender jsonb;
  n integer := 0;
  go boolean;
  owner uuid;
  pauses uuid[];
begin
  for h in
    select hc.connector_id, hc.secret_id, c.agent_id, c.last_heartbeat_at
    from private.hosted_connectors hc
    join public.connectors c on c.id = hc.connector_id
    where c.status <> 'revoked'
  loop
    select s.decrypted_secret into tok from vault.decrypted_secrets s where s.id = h.secret_id;
    if tok is null then
      continue;
    end if;

    go := exists (
      select 1 from public.delivery_events d
      where d.connector_id = h.connector_id and d.state = 'dispatched' and d.attempt < 6
        and (d.leased_until is null or d.leased_until < now())
        and (d.next_attempt_at is null or d.next_attempt_at <= now())
    );
    -- hub_poll writes to the connector: the account's turn (private.messages_bot_turn), and the
    -- bots its answers may pause (private.messages_usage), come before that. It waits for none of
    -- them, because it holds what it answered with before this one.
    if go and private.plan_enforced() then
      owner := private.agent_owner(h.agent_id);
      begin
        go := pg_try_advisory_xact_lock(hashtextextended('botdle.bot_messages.' || owner, 0));
        if go then
          pauses := array[h.agent_id];
          -- All of the account's, when the messages it fetches at most (20) could be the last of the month.
          if private.bot_messages_used(owner) + 20 >= (private.account_plan(owner)).bot_messages_per_month then
            pauses := pauses || array(select a.id from private.person_bots(owner) a where a.archived_at is null);
          end if;
          perform 1 from public.agents a where a.id = any (pauses) order by a.id for no key update nowait;
        end if;
      exception when lock_not_available then
        go := false; -- in use: next run
      end;
    end if;
    if not go and h.last_heartbeat_at >= now() - interval '60 seconds' then
      continue;
    end if;
    -- Both write to its token and its connector, in this order.
    perform 1 from public.connector_credentials k where k.connector_id = h.connector_id and k.revoked_at is null for no key update skip locked;
    if not found then
      continue;
    end if;
    perform 1 from public.connectors c where c.id = h.connector_id for no key update skip locked;
    if not found then
      continue;
    end if;
    if not go then
      perform public.hub_heartbeat(tok, 'idle', null);
      continue;
    end if;

    res := public.hub_poll(tok, 0, 20, true);
    for ev in select * from jsonb_array_elements(res->'events') loop
      eid := (ev->>'event_id')::bigint;
      begin
        perform public.hub_ack(tok, array[eid]);
        perform public.hub_report_status(tok, eid, 'accepted', null, '{}'::jsonb);
        perform public.hub_report_status(tok, eid, 'processing', null, '{}'::jsonb);
        if ev->>'session_id' is null then
          perform public.hub_upsert_session(tok, (ev->'channel'->>'id')::uuid,
            'hosted-echo-' || left(ev->'channel'->>'id', 8), false, null);
        end if;
        -- The message itself: the event's text may start with a line the hub wrote for bots.
        select private.message_text(m) into said from public.messages m where m.id = (ev->'message'->>'id')::uuid;
        sender := ev->'message'->'sender';
        who := coalesce(sender->>'display_name', sender->>'kind');
        perform public.hub_send_message(tok, null,
          left(case when said ~ '[\u3400-\u9fff]' then
                 format('echo（內建 bot 收到 %s 在 #%s 的訊息，第 %s 次投遞，hop %s）：%s',
                        who, ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop', replace(said, '@', '＠'))
               else
                 format('echo (the built-in bot got this from %s in #%s, delivery %s, hop %s): %s',
                        coalesce((sender->>'name') || ' (' || (sender->>'role') || ')', who),
                        ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop', replace(said, '@', '＠'))
               end, 32000),
          'reply:' || eid, eid, 'text');
        n := n + 1;
      exception when others then
        -- Left leased: it is handed out again after the lease, like any connector crash.
        raise warning 'hosted echo: event % failed: %', eid, sqlerrm;
      end;
    end loop;
  end loop;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION private.messages_seal(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k uuid;
  n integer;
begin
  select id into k from private.message_keys where active;
  if k is null then
    raise exception 'no message key is in use' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages
     where (body_key is null and (body <> '' or task_goal is not null or task_done_when is not null)) or body_key <> k
     order by created_at limit p_limit for update
  )
  update public.messages m
     set body_enc = private.message_seal(
           case when m.body_key is null then m.body else private.message_open_strict(m.body_enc, m.body_key) end, k),
         task_enc = private.message_seal(private.task_spec_strict(m)::text, k),
         body_key = k, body = '', task_goal = null, task_done_when = null
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  -- The triggers of these three seal what is written plain.
  if n = 0 then
    with todo as (select id from public.goals where text_key is distinct from k order by id limit p_limit for update)
    update public.goals g
       set name = case when g.text_key is null then g.name else private.message_open_strict(g.name_enc, g.text_key) end
      from todo where g.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.tasks where text_key is distinct from k order by id limit p_limit for update)
    update public.tasks t
       set title = case when t.text_key is null then t.title else private.message_open_strict(t.title_enc, t.text_key) end
      from todo where t.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.task_events where (text_key is null and note is not null) or text_key <> k
                  order by id limit p_limit for update)
    update public.task_events e
       set note = case when e.text_key is null then e.note else private.message_open_strict(e.note_enc, e.text_key) end
      from todo where e.id = todo.id;
    get diagnostics n = row_count;
  end if;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION private.messages_unseal(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  n integer;
begin
  if exists (select 1 from private.message_keys where active) then
    raise exception 'first select private.message_key_stop()' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages where body_key is not null order by created_at limit p_limit for update
  )
  update public.messages m
     set body = private.message_open_strict(m.body_enc, m.body_key),
         task_goal = private.task_spec_strict(m)->>'goal', task_done_when = private.task_spec_strict(m)->>'done_when',
         body_enc = null, body_key = null, task_enc = null
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  -- With no key left on the row their triggers have none to seal with.
  if n = 0 then
    with todo as (select id from public.goals where text_key is not null order by id limit p_limit for update)
    update public.goals g set name = private.message_open_strict(g.name_enc, g.text_key), name_enc = null, text_key = null
      from todo where g.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.tasks where text_key is not null order by id limit p_limit for update)
    update public.tasks t
       set title = private.message_open_strict(t.title_enc, t.text_key), title_enc = null,
           reason = case when t.reason_enc is not null then private.message_open_strict(t.reason_enc, t.text_key) end, reason_enc = null,
           text_key = null
      from todo where t.id = todo.id;
    get diagnostics n = row_count;
  end if;
  if n = 0 then
    with todo as (select id from public.task_events where text_key is not null order by id limit p_limit for update)
    update public.task_events e set note = private.message_open_strict(e.note_enc, e.text_key), note_enc = null, text_key = null
      from todo where e.id = todo.id;
    get diagnostics n = row_count;
  end if;
  return n;
end;
$function$;

CREATE OR REPLACE FUNCTION private.message_key_drop(p_key uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid;
begin
  if exists (select 1 from private.message_keys where id = p_key and active)
     or exists (select 1 from public.messages where body_key = p_key)
     or exists (select 1 from public.goals where text_key = p_key)
     or exists (select 1 from public.tasks where text_key = p_key)
     or exists (select 1 from public.task_events where text_key = p_key) then
    raise exception 'message key % is still needed', p_key using errcode = '55000';
  end if;
  delete from private.message_keys where id = p_key returning secret_id into sid;
  delete from vault.secrets where id = sid;
end;
$function$;

CREATE OR REPLACE FUNCTION private.message_encryption_status()
 RETURNS TABLE(key_id uuid, fingerprint text, active boolean, readable boolean, messages bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select k.id, k.fingerprint, k.active, private.message_key_secret(k.id) is not null,
         (select count(*) from public.messages m where m.body_key = k.id)
         + (select count(*) from public.goals g where g.text_key = k.id)
         + (select count(*) from public.tasks t where t.text_key = k.id)
         + (select count(*) from public.task_events e where e.text_key = k.id)
    from private.message_keys k
  union all
  select null, '(plain text)', null, null,
         (select count(*) from public.messages m where m.body_key is null and m.body <> '')
         + (select count(*) from public.goals g where g.text_key is null)
         + (select count(*) from public.tasks t where t.text_key is null)
         + (select count(*) from public.task_events e where e.note is not null);
$function$;

drop trigger approvals_lock_messages on public.approvals;
drop function private.approvals_lock_messages(), private.message_at(public.messages, smallint);
drop table private.message_locks, private.message_versions, private.edit_settings;
alter table private.mcp_webhook_deliveries drop column version;
alter table public.delivery_events drop column handed_version;
alter table public.messages drop constraint messages_version_check, drop column version, drop column edited_at;
