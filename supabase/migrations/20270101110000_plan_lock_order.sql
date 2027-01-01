-- What takes several bots at once takes them in the order of their ids, whoever owns them, so that
-- messages, channels that bots ask for, the job that looks at the plans and switching the limits
-- off wait for each other in turn (the order of locks: "Tasks" in supabase/README.md).
--
--   bots_in_turn          the channel's budget, the turn of a bot's account, then bots by their ids:
--                         the bot, those it is called for, and those that private.messages_usage
--                         pauses when its message reaches a limit. A function that takes more
--                         bots before it writes a bot's message calls it first. Calling it again in
--                         the same transaction takes nothing new.
--   messages_bot_turn     calls it for every message of a bot, for those that the message wakes,
--                         each with its connectors. The same in a thread. The messages of an
--                         account's bots go one at a time from here on.
--   messages_plan_check   takes the turn before it counts. Only a message that began while the
--                         limits were off has not got it yet.
--   hub_create_channel    calls it for the bots of the channel, before it holds any of them.
--   hub_decide_approval   when it makes a channel: the person's turn (private.messages_plan_check)
--                         first, then the bots, the one that asked with its connectors.
--   plan_sweep            finds the bots of all accounts that change, takes them, and looks again
--                         when it had to wait. While the limits are off, the run of every minute
--                         clears a pause that is left.
--   plan_settings_changed takes the paused bots before it lets them go on.
--   hosted_echo_run       fetches and answers in one transaction. It takes the account's turn, the
--                         bots its answers may pause, and its token and connector before it
--                         fetches or says that it is there. When they are in use it doesn't wait,
--                         because it may have answered for other accounts already: it does both
--                         in the next run, 5 seconds later.
--
-- What is refused, paused and told, and when, is as it was. While plan limits are off
-- (private.plan_settings.enforce), a message takes nothing for this. One that is on its way at the
-- moment they are switched on takes its turn when it is counted.
--
-- Changes no data. Needs 20270101100000_bots_ask_for_channels, and no deploy of the api, mcp or
-- page. It gives up after 0.8 seconds without its lock on messages: then nothing has changed, and
-- it is run again. Apply the whole file in one transaction: set local holds only inside one.
--
-- To go back, in one transaction: drop trigger messages_a_bot_in_turn on public.messages; drop
-- function private.messages_bot_turn(); public.hub_create_channel and public.hub_decide_approval
-- as in 20270101100000_bots_ask_for_channels; drop function private.bots_in_turn(uuid, uuid, uuid,
-- uuid[], uuid[], boolean); and private.messages_plan_check, private.plan_sweep and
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
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_create_channel(text,uuid,bigint,text,text,text[])'::regprocedure) is distinct from '3e965b003d008f78f0d07aa691c37bf9' then
    raise exception 'public.hub_create_channel is not as it was when this migration was written';
  end if;
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_decide_approval(uuid,uuid,text,text)'::regprocedure) is distinct from 'd8634eaffe4e159d13465a1a0aae2192' then
    raise exception 'public.hub_decide_approval is not as it was when this migration was written';
  end if;
end
$guard$;

-- p_wakes: bots that get an event, so their connectors too. p_others: bots that must stay as they
-- are. p_answers: the message ends the bot's event, which writes to its own connector at the end.
-- A lock that is held in a transaction is not waited for again, and no other bot of the account
-- can reach a limit meanwhile: who called this before it writes the message, for the same bots,
-- holds all that the message takes.
create function private.bots_in_turn(p_agent_id uuid, p_connector_id uuid, p_channel_id uuid,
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
  if coalesce(s.enforce, false) then
    v_owner := private.agent_owner(p_agent_id);
    -- The channel's budget, before the turn: messages_a_channel_open, which checks it, comes when
    -- the bots are held, and a message that began while the limits were off has it when it comes
    -- to its turn. The built-in bot doesn't wait there, so not here.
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
revoke all on function private.bots_in_turn(uuid, uuid, uuid, uuid[], uuid[], boolean) from public, anon, authenticated;
grant execute on function private.bots_in_turn(uuid, uuid, uuid, uuid[], uuid[], boolean) to service_role;

create function private.messages_bot_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handles text[];
  wakes uuid[];
begin
  if new.sender_agent_id is null or not private.plan_enforced() then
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
    -- A pause that is left from when they were on. One in use: the next minute.
    if p_owner is null then
      update public.agents set plan_pause = null, plan_paused_at = null
       where id in (select g.id from public.agents g where g.plan_pause is not null and not private.plan_enforced()
                     for no key update skip locked);
    end if;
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
  -- Also one that was paused during the wait. One in use: private.plan_sweep, in a minute.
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
$$;

create or replace function public.hub_create_channel(
  p_token text, p_channel_id uuid, p_event_id bigint, p_name text, p_purpose text default null, p_bots text[] default '{}'
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  most constant integer := 3;       -- requests of one bot that wait for a person
  most_a_day constant integer := 10; -- channels that a bot makes without asking
  c public.connectors;
  at_id uuid := p_channel_id;
  rule text;
  -- As on the web page.
  v_name text := regexp_replace(regexp_replace(lower(btrim(coalesce(p_name, ''), E' \t\r\n')), '^#', ''), '\s+', '-', 'g');
  purpose text := btrim(replace(coalesce(p_purpose, ''), E'\r\n', E'\n'), E' \t\r\n');
  unseen text;
  bots text[] := array(select distinct ltrim(lower(btrim(x)), '@') from unnest(p_bots) x where btrim(x) <> '');
  held uuid[]; -- the bots it names, until they are checked
  ids uuid[];
  missing text;
  args jsonb;
  said text;
  a public.approvals;
  owner uuid;
  made uuid;
  r jsonb;
begin
  -- Before the token, as hub_remove_member: each would wait for the other.
  perform 1 from public.workspaces w
   where w.id = (select x.workspace_id from public.connector_credentials k join public.connectors x on x.id = k.connector_id
                  where k.token_hash = private.hub_sha256(coalesce(p_token, ''))) for share;
  c := private.hub_connector(p_token);
  if p_event_id is not null then
    select m.channel_id into at_id from public.delivery_events d join public.messages m on m.id = d.message_id
     where d.id = p_event_id and d.connector_id = c.id;
    if at_id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
  end if;
  if at_id is null then
    raise exception 'channel_id or event_id required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.channel_members cm
                  where cm.channel_id = at_id and cm.kind = 'agent' and cm.agent_id = c.agent_id and cm.permission in ('post', 'task')) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;
  if exists (select 1 from public.channels ch where ch.id = at_id and ch.e2e) then
    raise exception 'e2e_not_yet: this does not work in an end-to-end encrypted channel' using errcode = '55000';
  end if;

  -- One call of a bot at a time, so that a repeat finds what the first one made, and
  -- nobody passes the limits. Not with a stronger lock of the bot: a message that calls
  -- it waits for that one with the channel's budget taken, which this needs next.
  perform pg_advisory_xact_lock(hashtextextended('botdle.create_channel.' || c.agent_id, 0));
  -- The message below takes the channel's budget, the account's turn and bots, and so does
  -- private.channel_make: all of it here, before this holds any bot.
  held := array(select g.id from public.agents g
                 where g.workspace_id = c.workspace_id and g.handle = any (bots[1:20]) and g.archived_at is null);
  perform private.bots_in_turn(c.agent_id, c.id, at_id, '{}', held, false);
  -- Waits for hub_set_bot_permission, and the other way round.
  perform 1 from public.agents g where g.id = c.agent_id and g.archived_at is null for share;
  if not found then
    raise exception 'this bot was deleted' using errcode = '42501';
  end if;
  rule := private.bot_channel_rule(c.agent_id);
  if rule = 'off' then
    raise exception 'bot_permission: this bot may not create channels; % turned it off. Nothing was made, and nobody was asked.',
      (select string_agg(case b.layer when 'bot_owner' then 'its owner' else 'an owner or admin of the workspace' end, ' and ' order by b.layer)
         from public.bot_permission_blocks b where b.agent_id = c.agent_id and b.action = 'create_channels' and b.mode = 'off')
      using errcode = '42501';
  end if;

  if v_name !~ '^[a-z0-9][a-z0-9_-]{0,79}$' then
    raise exception 'the name takes a-z, 0-9, - and _, starts with a letter or a digit, and has at most 80 characters' using errcode = '22023';
  end if;
  if char_length(purpose) > 500 then
    raise exception 'purpose is over the 500 character limit' using errcode = '22023';
  end if;
  -- A person decides by what the card shows: nothing in it that can't be seen, or that turns the text
  -- around. Control characters but the line break, and those without a width or for the direction.
  unseen := substring(purpose from '[\u0001-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\U000e0000-\U000e007f]');
  if unseen is not null then
    raise exception 'purpose has a character that people can''t see (U+%); only line breaks are allowed besides visible text',
      upper(lpad(to_hex(ascii(unseen)), 4, '0')) using errcode = '22023';
  end if;
  if cardinality(bots) > 20 then
    raise exception 'at most 20 bots' using errcode = '22023';
  end if;
  -- Only bots it can know: those it shares a channel with, and the others of its owner.
  owner := private.bot_owner(c.agent_id);
  select array_agg(g.id), (select x from unnest(bots) x where x <> all (coalesce(array_agg(g.handle), '{}')) order by x limit 1)
    into ids, missing
    from public.agents g
   where g.workspace_id = c.workspace_id and g.handle = any (bots) and g.archived_at is null and g.id = any (held || c.agent_id)
     and (g.id = c.agent_id or private.bot_owner(g.id) = owner
          or exists (select 1 from public.channel_members me join public.channel_members b on b.channel_id = me.channel_id
                      where me.kind = 'agent' and me.agent_id = c.agent_id and b.kind = 'agent' and b.agent_id = g.id));
  if missing is not null then
    raise exception 'there is no bot @% in the channels of this bot', left(missing, 80) using errcode = 'P0002';
  end if;
  ids := array(select x from unnest(coalesce(ids, '{}') || c.agent_id) x group by x order by x);
  args := jsonb_build_object('name', v_name, 'agent_ids', to_jsonb(ids));

  -- The same call again, or one for a name that this bot already asks for.
  select * into a from public.approvals x
   where x.workspace_id = c.workspace_id and x.requested_by_agent_id = c.agent_id and x.action = 'create_channel'
     and x.status = 'pending' and x.expires_at > now() and x.action_args->>'name' = v_name;
  if a.id is not null then
    r := private.approval_json(a);
    if a.action_args = args and coalesce(r->'create_channel'->>'purpose', '') = purpose then
      return r || '{"duplicate": true}';
    end if;
    raise exception 'channel_asked: this bot already asks for #% with another purpose or other bots, in approval %; that one has to be cancelled or decided first',
      v_name, a.id using errcode = '55000';
  end if;
  if exists (select 1 from public.channels ch where ch.workspace_id = c.workspace_id and ch.name = v_name) then
    raise exception 'channel_exists: there is already a channel #%; %', v_name,
      case when exists (select 1 from public.channels ch join public.channel_members m on m.channel_id = ch.id
                         where ch.workspace_id = c.workspace_id and ch.name = v_name and ch.archived_at is null
                           and m.kind = 'agent' and m.agent_id = c.agent_id)
           then 'this bot is in it' else 'this bot is not in it, or it is archived: people of the workspace can change that' end
      using errcode = '55000';
  end if;

  said := '建立頻道 #' || v_name || '，加入 '
          || (select string_agg('@' || g.handle, ' ' order by g.handle) from public.agents g where g.id = any (ids))
          || case when purpose <> '' then chr(10) || purpose else '' end;

  if rule = 'ask' then
    if (select count(*) from public.approvals x
         where x.workspace_id = c.workspace_id and x.requested_by_agent_id = c.agent_id and x.action = 'create_channel'
           and x.status = 'pending' and x.expires_at > now()) >= most then
      raise exception 'channel_requests: % channels that this bot asked for still wait for a person', most using errcode = '54000';
    end if;
    r := public.hub_request_approval(p_token, null, case when p_event_id is null then at_id end, p_event_id, said, '{}',
                                     now() + interval '7 days', null);
    update public.approvals set action = 'create_channel', action_args = args where id = (r->>'approval_id')::uuid returning * into a;
    return private.approval_json(a) || '{"duplicate": false}';
  end if;

  if (select count(*) from public.audit_log l
       where l.workspace_id = c.workspace_id and l.at > now() - interval '1 day' and l.action = 'channel.created'
         and l.actor_agent_id = c.agent_id) >= most_a_day then
    raise exception 'channel_requests: this bot made % channels within a day, which is the most', most_a_day using errcode = '54000';
  end if;
  -- Said where the bot is, so that people see it. Without a half-width @: it calls nobody.
  r := public.hub_send_message(p_token, at_id, replace('已' || said, '@', '＠'), null, null, 'status');
  made := private.channel_make(c.workspace_id, v_name, owner, ids);
  -- The bot's own words, which no person has read: not in the channel's brief, which has a person as its author.
  update public.channels set topic = nullif(purpose, '') where id = made;
  update public.messages set meta = jsonb_build_object('event', 'channel_made', 'channel_id', made, 'name', v_name)
   where id = (r->>'message_id')::uuid;
  perform private.hub_audit(c.workspace_id, 'agent', null, c.agent_id, c.id, 'channel.created', 'channel', made::text,
    jsonb_build_object('name', v_name, 'agent_ids', to_jsonb(ids), 'manager', owner));
  return jsonb_build_object('status', 'created', 'create_channel', jsonb_build_object(
    'name', v_name, 'purpose', nullif(purpose, ''),
    'bots', (select jsonb_agg(g.handle order by g.handle) from public.agents g where g.id = any (ids)), 'channel_id', made));
end;
$$;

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
    if private.plan_enforced() then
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
