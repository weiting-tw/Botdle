-- What takes several bots at once takes them in the order of their ids, whoever owns them, so that
-- messages, the job that looks at the plans and switching the limits off wait for each other in
-- turn (the order of locks: "Tasks" in supabase/README.md).
--
--   messages_a_bot_in_turn
--                         a bot's message takes the channel's budget, then the turn of its account,
--                         so that the messages of an account's bots go one at a time from here on.
--                         They did from private.messages_plan_check on, where they are counted, but
--                         had their bot by then. Then its bots, each with its connectors: the one
--                         that sends it, those it mentions, and those that private.messages_usage
--                         pauses when it reaches a limit. The same in a thread: a bot's message
--                         wakes whom it mentions there too, and nobody else.
--   messages_plan_check   takes the turn before it counts. Only a message that began while the
--                         limits were off has not got it yet; so far it only shares its bot.
--   plan_sweep            finds the bots of all accounts that change, takes them, and looks again
--                         when it had to wait. It took them account by account.
--   plan_settings_changed takes the paused bots before it lets them go on.
--   hosted_echo_run       the built-in bot fetches, which writes to its connector, and answers in
--                         one transaction. It takes the account's turn, and the bots its answers
--                         may pause, before it fetches. When they are in use it doesn't wait,
--                         because it may have answered for other accounts already: it answers in
--                         the next run, 5 seconds later.
--
-- What is refused, paused and told, and when, is as it was. A message takes nothing more than
-- before while plan limits are off (private.plan_settings.enforce). One that is on its way at the
-- moment they are switched on takes its turn when it is counted.
--
-- Changes no data. Needs 20261227075000_task_limit, and no deploy of the api, mcp or page. It
-- gives up after 0.8 seconds without its lock on messages: then nothing has changed, and it is run
-- again. Apply the whole file in one transaction: set local holds only inside one.
--
-- To go back, in one transaction: drop trigger messages_a_bot_in_turn on public.messages; drop
-- function private.messages_bot_turn(); and private.messages_plan_check, private.plan_sweep and
-- private.plan_settings_changed as in 20261224150752_plans_and_limits, private.hosted_echo_run as
-- in 20261226020000_echo_language.

set local lock_timeout = '800ms';

do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.plan_sweep(uuid)'::regprocedure) is distinct from '348efc004a9e5e9c56a491048455966c' then
    raise exception 'private.plan_sweep is not as it was when this migration was written';
  end if;
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.plan_settings_changed()'::regprocedure) is distinct from '6501432031b0b7b1f4603b5821f57119' then
    raise exception 'private.plan_settings_changed is not as it was when this migration was written';
  end if;
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.hosted_echo_run()'::regprocedure) is distinct from '3c12db738a65247dc5c17f8858676d91' then
    raise exception 'private.hosted_echo_run is not as it was when this migration was written';
  end if;
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.messages_plan_check()'::regprocedure) is distinct from '5190b321507316f09cd60e3adf5b3030' then
    raise exception 'private.messages_plan_check is not as it was when this migration was written';
  end if;
end
$guard$;

create function private.messages_bot_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.plan_settings;
  v_owner uuid;
  this_hour boolean;
  pauses uuid[] := '{}';
  wakes uuid[];
  b record;
begin
  select * into s from private.plan_settings;
  if not coalesce(s.enforce, false) or new.sender_agent_id is null then
    return new;
  end if;
  v_owner := private.agent_owner(new.sender_agent_id);
  -- The channel's budget, before the turn: messages_a_channel_open, which checks it, comes when the
  -- bots are held, and a message that began while the limits were off has it when it comes to its
  -- turn. The built-in bot doesn't wait there, so not here.
  if exists (select 1 from public.channels ch where ch.id = new.channel_id and ch.paused_at is null and ch.daily_message_budget is not null)
     and not exists (select 1 from private.hosted_connectors h where h.connector_id = new.sender_connector_id) then
    perform pg_advisory_xact_lock(hashtextextended('botdle.channel_budget.' || new.channel_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('botdle.bot_messages.' || v_owner, 0));

  -- Does this message reach a limit? As private.messages_usage asks once it is there, but
  -- without it. No other bot of the account can write one meanwhile.
  this_hour := (select count(*) from public.messages m
     where m.sender_kind = 'agent' and m.sender_agent_id = new.sender_agent_id
       and m.created_at > greatest(now() - interval '1 hour', s.enforced_at,
         (select a.plan_resumed_at from public.agents a where a.id = new.sender_agent_id))) >= s.bot_messages_per_hour;
  if this_hour then
    pauses := array[new.sender_agent_id];
  end if;
  if private.bot_messages_used(v_owner) + 1 = (private.account_plan(v_owner)).bot_messages_per_month then
    pauses := pauses || array(select a.id from private.person_bots(v_owner) a where a.archived_at is null);
  end if;

  -- Those it may wake, as private.messages_dispatch takes them. Which it mentions is only known
  -- later: here, any bot of the channel whose handle is in the text, or that is there when the
  -- text can't be read.
  wakes := array(
    select a.id from public.channel_members cm join public.agents a on a.id = cm.agent_id
     where cm.channel_id = new.channel_id and cm.kind = 'agent' and a.id <> new.sender_agent_id
       and (new.e2e is not null or a.id = any (new.mentioned_agent_ids) or strpos(lower(new.body), '@' || a.handle) > 0));

  for b in select distinct x.id from unnest(pauses || wakes || new.sender_agent_id) x (id) order by x.id
  loop
    if b.id = any (pauses) then
      perform 1 from public.agents a where a.id = b.id for no key update;
    else
      perform 1 from public.agents a where a.id = b.id for share;
    end if;
    if b.id = any (wakes) then
      perform 1 from public.connectors c where c.agent_id = b.id and c.status <> 'revoked' order by c.created_at for no key update;
    elsif b.id = new.sender_agent_id and new.reply_to_id is not null then
      -- An answer writes to its own at the end (public.hub_send_message).
      perform 1 from public.connectors c where c.id = new.sender_connector_id for no key update;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.messages_bot_turn() from public, anon, authenticated, service_role;
-- By its name after messages_a_a_task_limit (the owner's place) and messages_a_answer_task (the
-- task), before messages_a_bot_permission, which holds the bot.
create trigger messages_a_bot_in_turn
  before insert on public.messages
  for each row when (new.sender_kind = 'agent')
  execute function private.messages_bot_turn();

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
  if not coalesce(s.enforce, false) then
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
  -- Has it already, unless the limits went on since it began (private.messages_bot_turn).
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

create or replace function private.plan_sweep(p_owner uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  a record;
  owners uuid[] := '{}';
  ids uuid[] := '{}';
  was text[] := '{}';
  blocks text[] := '{}';
  paused uuid[] := '{}';
  held uuid[];
begin
  if not private.plan_enforced() then
    return;
  end if;
  -- private.bot_owner as a join: not a call for every bot.
  for o in select distinct coalesce(m.user_id, w.owner_id) as id
             from public.agents g join public.workspaces w on w.id = g.workspace_id
             left join public.workspace_members m on m.workspace_id = g.workspace_id and m.user_id = g.created_by
            where g.archived_at is null and (p_owner is null or coalesce(m.user_id, w.owner_id) = p_owner)
            order by 1 loop
    perform private.plan_auto_choice(o.id);
    for a in select g.id, b.block, g.plan_pause from private.plan_blocks(o.id) b join public.agents g on g.id = b.agent_id
              where g.archived_at is null and (b.block is not null or g.plan_pause is not null) loop
      if a.block is not distinct from a.plan_pause then
        paused := paused || a.id;
      else
        ids := ids || a.id;
        was := was || a.plan_pause;
        blocks := blocks || a.block;
        if owners[cardinality(owners)] is distinct from o.id then
          owners := owners || o.id;
        end if;
      end if;
    end loop;
  end loop;

  -- Those that change, of all accounts, in the order every message takes them.
  begin
    perform 1 from public.agents g where g.id = any (ids) order by g.id for no key update nowait;
  exception when lock_not_available then
    perform 1 from public.agents g where g.id = any (ids) order by g.id for no key update;
    -- Something may have changed during the wait: their accounts again. A bot that is only new now
    -- is not held: a minute later.
    held := ids;
    select array_agg(g.id), array_agg(g.plan_pause), array_agg(b.block) into ids, was, blocks
      from unnest(owners) x (id) cross join lateral private.plan_blocks(x.id) b join public.agents g on g.id = b.agent_id
     where g.id = any (held) and b.block is distinct from g.plan_pause;
  end;
  for a in select g.id, x.block from unnest(ids, was, blocks) x (id, was, block) join public.agents g on g.id = x.id
            where g.archived_at is null and g.plan_pause is not distinct from x.was loop
    if a.block is not null then
      perform private.plan_pause_agent(a.id, a.block);
    else
      update public.agents set plan_pause = null, plan_paused_at = null where id = a.id;
    end if;
  end loop;
  -- What came for the others since, unless they go on by now.
  perform private.plan_close_waiting(g.id, g.plan_pause)
     from (select g.id, g.plan_pause from public.agents g
            where g.id = any (paused) and g.archived_at is null and g.plan_pause is not null order by g.id) g;
end;
$$;

create or replace function private.plan_settings_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.agents a where a.plan_pause is not null order by a.id for no key update;
  -- Also one that was paused during the wait, unless it is in use.
  update public.agents set plan_pause = null, plan_paused_at = null
   where id in (select a.id from public.agents a where a.plan_pause is not null for no key update skip locked);
  delete from private.connection_seats;
  return null;
end;
$$;

create or replace function private.hosted_echo_run()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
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
    if not go then
      if h.last_heartbeat_at is null or h.last_heartbeat_at < now() - interval '60 seconds' then
        perform public.hub_heartbeat(tok, 'idle', null);
      end if;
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
$$;
