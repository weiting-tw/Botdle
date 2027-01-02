-- Whether plan limits are on is asked once in a transaction, by the first that takes turns for them,
-- and holds until its end (private.plan_limits_here), so that a message keeps to one order of locks.
-- That order is under "Tasks" in supabase/README.md. Switch the limits at a quiet time.
--
--   bots_in_turn, messages_bot_turn, messages_plan_check, messages_usage, hosted_echo_run,
--   hub_decide_approval    ask private.plan_limits_here. Nothing else in them changes.
--   plan_settings_on, plan_settings_changed
--                          forget it, so that who switches the limits has them as they are now for
--                          what follows in the same transaction.
--
-- What changes: a message that began while the limits were off is not counted and not refused when
-- they go on before it is there. Nor is one when they go off before it is counted, as before. Every
-- other message is as it was.
--
-- Changes no data, takes no locks on tables. Needs 20270102090000_message_versions, and no deploy
-- of the api, mcp or page. Safe to apply at any time, the whole file in one transaction.
--
-- To go back: supabase/rollbacks/20270102110000_plan_limits_once.sql, in one transaction.

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.bots_in_turn(uuid,uuid,uuid,uuid[],uuid[],boolean)', 'a1b00fe6a19b3ec17b73254386a991f8'),
    ('private.messages_bot_turn()', '776b76852ac6379beb1dae9f8d8bfa3b'),
    ('private.messages_plan_check()', '514cee4c0e900468ed4af2311ae12858'),
    ('private.messages_usage()', 'ab9d5a43497ea2e92fef6547d22be5d6'),
    ('private.hosted_echo_run()', '7061624d275e7354973f9f77ebe28e01'),
    ('public.hub_decide_approval(uuid,uuid,text,text)', 'bc29db1900cdac92bfd276c360223a48'),
    ('private.plan_settings_on()', '2f6206351f2d0a1b586a5aec4b08d85b'),
    ('private.plan_settings_changed()', '5f9ec2c57b3a50aff7da68c36b4c11bc')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- Are plan limits on, for this transaction? For what decides about a turn or a lock: others ask
-- private.plan_enforced(). Set for the transaction, and gone with what a savepoint takes back, as
-- the locks are.
create function private.plan_limits_here()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('botdle.plan_limits', true), '') = '' then
    perform set_config('botdle.plan_limits', case when private.plan_enforced() then 'on' else 'off' end, true);
  end if;
  return current_setting('botdle.plan_limits') = 'on';
end;
$$;
revoke all on function private.plan_limits_here() from public, anon, authenticated;
grant execute on function private.plan_limits_here() to service_role;

create or replace function private.bots_in_turn(p_agent_id uuid, p_connector_id uuid, p_channel_id uuid,
                                     p_wakes uuid[], p_others uuid[], p_answers boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  this_hour boolean;
  pauses uuid[] := '{}';
  b record;
begin
  select * into s from private.plan_settings;
  if private.plan_limits_here() then
    v_owner := private.agent_owner(p_agent_id);
    -- The channel's budget, before the turn: messages_a_channel_open, which checks it, comes when
    -- the bots are held. The built-in bot doesn't wait there, so not here.
    if exists (select 1 from public.channels ch where ch.id = p_channel_id and ch.paused_at is null and ch.daily_message_budget is not null)
       and not exists (select 1 from private.hosted_connectors h where h.connector_id = p_connector_id) then
      perform pg_advisory_xact_lock(hashtextextended('botdle.channel_budget.' || p_channel_id::text, 0));
    end if;
    perform pg_advisory_xact_lock(hashtextextended('botdle.bot_messages.' || v_owner, 0));

    -- Does this message reach a limit? As private.messages_usage asks once it is there, but
    -- without it. No other bot of the account can write one meanwhile.
    this_hour := (select count(*) from public.messages m
       where m.sender_kind = 'agent' and m.sender_agent_id = p_agent_id
         and m.created_at > greatest(now() - interval '1 hour', s.enforced_at,
           (select a.plan_resumed_at from public.agents a where a.id = p_agent_id))) >= s.bot_messages_per_hour;
    if this_hour then
      pauses := array[p_agent_id];
    end if;
    if private.bot_messages_used(v_owner) + 1 = (private.account_plan(v_owner)).bot_messages_per_month then
      pauses := pauses || array(select a.id from private.person_bots(v_owner) a where a.archived_at is null);
    end if;
  end if;

  for b in select distinct x.id from unnest(pauses || p_wakes || p_others || p_agent_id) x (id) order by x.id
  loop
    if b.id = any (pauses) then
      perform 1 from public.agents a where a.id = b.id for no key update;
    else
      perform 1 from public.agents a where a.id = b.id for share;
    end if;
    if b.id = any (p_wakes) then
      perform 1 from public.connectors c where c.agent_id = b.id and c.status <> 'revoked' order by c.created_at for no key update;
    elsif b.id = p_agent_id and p_answers then
      perform 1 from public.connectors c where c.id = p_connector_id for no key update;
    end if;
  end loop;
end;
$$;

create or replace function private.messages_bot_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handles text[];
  wakes uuid[];
begin
  if new.sender_agent_id is null or not private.plan_limits_here() then
    return new;
  end if;
  -- Those it may wake, as private.messages_dispatch takes them: the list in the row where nothing
  -- reads the text (an approval request), otherwise whom the text mentions, read as in
  -- private.messages_resolve_mentions, which comes later. Any bot of the channel when the text
  -- can't be read.
  if new.e2e is null and new.type <> 'approval_request' then
    handles := array(
      select lower(m[1])
      from regexp_matches(regexp_replace(new.body, private.person_token(true), ' ', 'g'),
                          '(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})', 'g') as m);
  end if;
  wakes := array(
    select a.id from public.channel_members cm join public.agents a on a.id = cm.agent_id
     where cm.channel_id = new.channel_id and cm.kind = 'agent' and a.id <> new.sender_agent_id and a.archived_at is null
       and case when new.e2e is not null then true
                when new.type = 'approval_request' then a.id = any (new.mentioned_agent_ids)
                else a.handle = any (handles) end);
  perform private.bots_in_turn(new.sender_agent_id, new.sender_connector_id, new.channel_id, wakes, '{}',
                               new.reply_to_id is not null and new.type <> 'approval_request');
  return new;
end;
$$;

create or replace function private.messages_plan_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  used integer;
  paused text;
  chosen_out boolean;
begin
  select * into s from private.plan_settings;
  -- Nor when they were switched off since it began.
  if not private.plan_limits_here() or not coalesce(s.enforce, false) then
    return new;
  end if;

  if new.sender_kind = 'human' then
    -- One at a time per person, or messages sent at once would not see each other.
    perform pg_advisory_xact_lock(hashtext('botdle.human_rate.' || new.sender_user_id::text));
    if (select count(*) from public.messages m
        where m.sender_kind = 'human' and m.sender_user_id = new.sender_user_id
          and m.created_at > now() - interval '1 minute') >= s.human_messages_per_minute then
      raise exception 'human_rate: at most % messages a minute, wait a moment', s.human_messages_per_minute using errcode = '54000';
    end if;
    return new;
  end if;

  v_owner := private.agent_owner(new.sender_agent_id);
  -- Has it already (private.messages_bot_turn).
  perform pg_advisory_xact_lock(hashtextextended('botdle.bot_messages.' || v_owner, 0));
  insert into private.bot_message_usage as u (user_id, month, plan_id, messages)
  values (v_owner, private.usage_month(now()), (private.account_plan(v_owner)).id, 1)
  on conflict (user_id, month, plan_id) do update set messages = u.messages + 1
  returning u.messages into used;

  select a.plan_pause into paused from public.agents a where a.id = new.sender_agent_id;
  chosen_out := new.sender_agent_id = any (private.left_out(v_owner));
  if (paused = 'rate' or chosen_out or used > (private.account_plan(v_owner)).bot_messages_per_month)
     -- The first answer to something it was handed is let through, and counted.
     and not exists (
       select 1 from public.delivery_events e
       where e.message_id = new.reply_to_id and e.connector_id = new.sender_connector_id
         and (e.state in ('delivered', 'accepted', 'processing', 'timeout')
              or (e.state = 'dispatched' and e.attempt > 0))) then
    -- The raise takes the count back too.
    if paused = 'rate' then
      raise exception 'plan_limit: this bot is paused, it sent more than % messages in an hour; its owner can resume it', s.bot_messages_per_hour
        using errcode = '54000';
    end if;
    if chosen_out then
      raise exception 'plan_limit: this bot is paused, its owner''s plan has no room for it and other bots are kept' using errcode = '54000';
    end if;
    raise exception 'plan_limit: the bot messages of its owner''s plan are used up for this month' using errcode = '54000';
  end if;
  return new;
end;
$$;

create or replace function private.messages_usage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  other record;
begin
  select * into s from private.plan_settings;
  if not private.plan_limits_here() or not coalesce(s.enforce, false) then
    return null;
  end if;

  if exists (select 1 from public.agents a where a.id = new.sender_agent_id and a.plan_pause is distinct from 'rate')
     and (select count(*) from public.messages m
          where m.sender_kind = 'agent' and m.sender_agent_id = new.sender_agent_id
            and m.created_at > greatest(now() - interval '1 hour', s.enforced_at,
              (select a.plan_resumed_at from public.agents a where a.id = new.sender_agent_id))) > s.bot_messages_per_hour then
    perform private.plan_pause_agent(new.sender_agent_id, 'rate');
    perform private.plan_notice(new.channel_id, new.sender_agent_id, 'bot_rate_paused');
  end if;

  v_owner := private.agent_owner(new.sender_agent_id);
  if private.bot_messages_used(v_owner) = (private.account_plan(v_owner)).bot_messages_per_month then
    for other in select a.id from public.agents a
                  where a.archived_at is null and private.agent_owner(a.id) = v_owner
                    and a.plan_pause is distinct from 'rate' order by a.id loop
      perform private.plan_pause_agent(other.id, 'quota');
    end loop;
    perform private.plan_notice(new.channel_id, new.sender_agent_id, 'bot_quota_reached');
  end if;
  return null;
end;
$$;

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
    if go and private.plan_limits_here() then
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
        select private.message_text(private.message_at(m, d.handed_version)) into said
          from public.delivery_events d join public.messages m on m.id = d.message_id where d.id = eid;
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

create or replace function public.hub_decide_approval(p_user_id uuid, p_approval_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.approvals;
  req public.messages;
  res uuid;
  made uuid;
  purpose text;
  ids uuid[]; -- the bots of the channel, with the one that asked
  bot uuid;
  note text := nullif(btrim(coalesce(p_note, ''), E' \t\r\n'), '');
begin
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'decision must be approved or rejected' using errcode = '22023';
  end if;
  if char_length(note) > 2000 then
    raise exception 'the note is over the 2000 character limit' using errcode = '22023';
  end if;
  select * into a from public.approvals where id = p_approval_id;
  -- Waits for a role change or removal in progress, as private.hub_require_admin.
  perform 1 from public.workspaces w where w.id = a.workspace_id for share;
  if a.id is null or not private.person_in_channel(p_user_id, a.channel_id, false) then
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  -- Always a signed-in person: the function takes no bot.
  if not (private.has_workspace_role(p_user_id, a.workspace_id, 'admin') or p_user_id = any(a.approver_ids)) then
    raise exception 'only a workspace owner or admin, or someone the request names, may decide it' using errcode = '42501';
  end if;

  select * into a from public.approvals where id = p_approval_id for update;
  if a.id is null then -- its channel was deleted during the wait
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  if a.status::text = p_decision and a.decided_by = p_user_id then
    return private.approval_json(a) || '{"changed": false}';
  elsif a.status <> 'pending' then
    raise exception 'this approval request is already %', a.status using errcode = '55000';
  elsif a.expires_at <= clock_timestamp() then -- now() is from before the wait
    raise exception 'this approval request is already expired' using errcode = '55000';
  end if;

  if a.action = 'create_channel' and p_decision = 'approved' then
    ids := array(select x::uuid from jsonb_array_elements_text(a.action_args->'agent_ids') x);
    -- The result below is counted for the person (private.messages_plan_check), and wakes the bot
    -- that asked. Both here, in the order of every message: the person's turn, then the bots.
    if private.plan_limits_here() then
      perform pg_advisory_xact_lock(hashtext('botdle.human_rate.' || p_user_id::text));
    end if;
    -- Waits for a change of what the bot may do, and the other way round. All of them, in
    -- the order that others lock several bots in.
    for bot in select distinct x from unnest(ids) x order by x loop
      perform 1 from public.agents g where g.id = bot for share;
      if bot = a.requested_by_agent_id then
        perform 1 from public.connectors c where c.agent_id = bot and c.status <> 'revoked' order by c.created_at for no key update;
      end if;
    end loop;
    if not exists (select 1 from public.agents g join public.connectors c on c.agent_id = g.id and c.status <> 'revoked'
                    where g.id = a.requested_by_agent_id and g.archived_at is null) then
      raise exception 'channel_asker_gone: the bot that asked for this channel is no longer connected' using errcode = '55000';
    end if;
    if private.bot_channel_rule(a.requested_by_agent_id) = 'off' then
      raise exception 'channel_asker_off: this bot may no longer create channels' using errcode = '55000';
    end if;
    made := private.channel_make(a.workspace_id, a.action_args->>'name', p_user_id, ids);
    -- The person read it on the card, and it is their channel: it becomes its goal.
    purpose := private.approval_json(a)->'create_channel'->>'purpose';
    if purpose is not null then
      perform public.hub_set_channel_brief(p_user_id, made, jsonb_build_object('goal', purpose));
    end if;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, null, null, 'channel.created', 'channel', made::text,
      jsonb_build_object('name', a.action_args->>'name', 'agent_ids', a.action_args->'agent_ids', 'approval_id', a.id,
                         'requested_by_agent_id', a.requested_by_agent_id));
  end if;

  select * into req from public.messages where id = a.request_message_id;
  insert into public.messages
    (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind, sender_user_id, type, body, mentioned_agent_ids, meta)
  values
    (a.workspace_id, a.channel_id, req.thread_root_id, req.id, 'human', p_user_id, 'status',
     -- One line, then the note: see private.approval_note. Not what was asked:
     -- a bot's words would stand under the person's name. The reply quotes it.
     case p_decision when 'approved' then '已核准' else '已拒絕' end || coalesce(chr(10) || note, ''),
     array_remove(array[a.requested_by_agent_id], null),
     jsonb_build_object('event', 'approval_decided', 'approval_id', a.id, 'status', p_decision))
  returning id into res;
  update public.approvals
     set status = p_decision::public.approval_status, decided_by = p_user_id, decided_at = now(), result_message_id = res, made_channel_id = made
   where id = a.id
  returning * into a;
  -- Without the note, which may be encrypted: it is in the result's message.
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, null, null, 'approval.' || p_decision, 'approval', a.id::text,
    jsonb_build_object('channel_id', a.channel_id, 'message_id', req.id, 'result_message_id', res, 'has_note', note is not null,
                       'requested_by_agent_id', a.requested_by_agent_id, 'requested_by_user_id', a.requested_by_user_id));
  return private.approval_json(a) || '{"changed": true}';
end;
$$;

create or replace function private.plan_settings_on()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- What follows in this transaction asks again (private.plan_limits_here).
  perform set_config('botdle.plan_limits', '', true);
  new.enforced_at := now();
  return new;
end;
$$;

create or replace function private.plan_settings_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- What follows in this transaction asks again (private.plan_limits_here).
  perform set_config('botdle.plan_limits', '', true);
  perform 1 from public.agents a where a.plan_pause is not null order by a.id for no key update;
  -- Also one that was paused during the wait. One in use: private.plan_sweep, in a minute.
  update public.agents set plan_pause = null, plan_paused_at = null
   where id in (select a.id from public.agents a where a.plan_pause is not null for no key update skip locked);
  delete from private.connection_seats;
  return null;
end;
$$;
