-- Pausing a channel, and how many messages its bots may send a day.
--
-- The columns were there from the start (channels.paused_at, channels.
-- daily_message_budget), and messages_dispatch already woke nobody in a paused
-- channel or one over its budget. What was missing, and is here:
--
-- 1. A bot could still post. Now the table refuses its message, whichever
--    function writes it. People post as before.
-- 2. The budget let one message too many through, and its day was the
--    session's. Now N is N, and the day is the UTC day, in one function.
-- 3. What was waiting when the channel stopped was still handed out later.
-- 4. A channel's own admin could change both without being an owner or admin of
--    the workspace, and no change was in the audit log.
--
-- Counted from `messages`, bots' messages only, whoever owns the bot. Without a
-- budget and a pause everything is as before.

-- ---------------------------------------------------------------------------
-- The rule
-- ---------------------------------------------------------------------------
create function private.channel_day_start()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select date_trunc('day', now(), 'UTC');
$$;

create function private.channel_bot_messages_today(p_channel_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.messages m
   where m.channel_id = p_channel_id and m.sender_kind = 'agent' and m.created_at >= private.channel_day_start();
$$;

create function private.channel_budget_used_up(ch public.channels)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when ch.daily_message_budget is null then false
              else private.channel_bot_messages_today(ch.id) >= ch.daily_message_budget end;
$$;

-- Why bots can do nothing in this channel now, or null.
create function private.channel_closed(ch public.channels)
returns public.reason_code
language sql
stable
security definer
set search_path = ''
as $$
  select case when ch.paused_at is not null then 'channel_paused'
              when private.channel_budget_used_up(ch) then 'budget_exceeded' end::public.reason_code;
$$;

create function private.channel_budget_message(ch public.channels)
returns text
language sql
stable
set search_path = ''
as $$
  select format('budget_exceeded: the bots of this channel have used up its %s messages for today; it starts over at %s UTC (days are counted in UTC)',
    ch.daily_message_budget, to_char((private.channel_day_start() + interval '1 day') at time zone 'UTC', 'YYYY-MM-DD HH24:MI'));
$$;

-- ---------------------------------------------------------------------------
-- 1. Posting
-- ---------------------------------------------------------------------------
create function private.messages_channel_open()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ch public.channels;
  key bigint := hashtextextended('botdle.channel_budget.' || new.channel_id::text, 0);
begin
  -- A signed-in person cannot post as a bot: the row policy, checked after this,
  -- refuses it. An answer here would tell people who cannot see the channel
  -- that it is paused, or its budget.
  if (select auth.role()) = 'authenticated' then
    return new;
  end if;
  select * into ch from public.channels where id = new.channel_id;
  if ch.paused_at is null and ch.daily_message_budget is not null then
    -- One at a time per channel, or messages sent at once would not see each other.
    if not exists (select 1 from private.hosted_connectors h where h.connector_id = new.sender_connector_id) then
      perform pg_advisory_xact_lock(key);
    elsif not pg_try_advisory_xact_lock(key) then
      -- hosted_echo_run already holds its bot's connector row, which a message
      -- that mentions the bot waits for with this lock taken: waiting here too
      -- would be a deadlock. It tries the event again after the lease.
      raise exception 'another bot is posting in this channel' using errcode = '55P03';
    end if;
    -- Someone may have paused it or changed the budget during the wait.
    select * into ch from public.channels where id = new.channel_id;
  end if;
  case private.channel_closed(ch)
    when 'channel_paused' then
      raise exception 'channel_paused: this channel is paused; bots cannot post in it until an owner or admin of the workspace resumes it'
        using errcode = '55000';
    when 'budget_exceeded' then
      raise exception '%', private.channel_budget_message(ch) using errcode = '54000';
    else null;
  end case;
  return new;
end;
$$;
create trigger messages_a_channel_open
  before insert on public.messages
  for each row when (new.sender_kind = 'agent')
  execute function private.messages_channel_open();

-- A reply to an event that the channel no longer takes. The event ends as
-- failed with the reason, and the caller is told instead of getting an error:
-- an error would undo that, and connectors up to 0.8.0 stop on one, start
-- again, and run the model for the same event each time.
create function private.reply_refused(d public.delivery_events, p_reason public.reason_code, p_message text)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  if d.state not in ('replied', 'failed') then
    update public.delivery_events
       set state = 'failed', last_error_code = p_reason, last_error = p_message, leased_until = null, next_attempt_at = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, d.connector_id,
      'failed', 'hub', d.attempt, p_reason, jsonb_build_object('agent_id', d.agent_id, 'reply_refused', true));
    update public.connectors set self_status = 'idle' where id = d.connector_id;
  end if;
  return jsonb_build_object('message_id', null, 'channel_id', d.channel_id, 'duplicate', false,
                            'refused', p_reason, 'message', p_message);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. What waits in a channel that stopped
-- ---------------------------------------------------------------------------
-- As when a message comes to a stopped channel: the bot is not woken, now or
-- when the channel goes on. Events a bot has ACKed are in its hands and stay.
-- Skips events that are being handed out or answered at this moment, or whose
-- connector is being revoked; the next hub_sweep (every poll, every minute)
-- looks again.
create function private.channel_close_waiting(p_channel_id uuid default null)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  with closed as materialized (
    select ch.id, ch.workspace_id, private.channel_closed(ch) as why
      from public.channels ch
     where (p_channel_id is null or ch.id = p_channel_id)
       and (ch.paused_at is not null or ch.daily_message_budget is not null)
       and exists (select 1 from public.delivery_events e
                    where e.workspace_id = ch.workspace_id and e.channel_id = ch.id and e.state = 'dispatched')
  ), waiting as (
    select e.id, c.why from closed c
      join public.delivery_events e on e.workspace_id = c.workspace_id and e.channel_id = c.id
      join public.connectors k on k.id = e.connector_id
     where c.why is not null and e.state = 'dispatched'
       for update of e skip locked for key share of k skip locked
  ), t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = w.why, last_error = 'the channel stopped before the bot got this',
           leased_until = null, next_attempt_at = null
      from waiting w where w.id = d.id
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id, state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id, 'failed', 'hub', attempt, last_error_code,
           jsonb_build_object('agent_id', agent_id, 'not_woken', true)
      from t
    returning 1
  )
  select count(*)::integer from l;
$$;

-- ---------------------------------------------------------------------------
-- 4. Changing it: UPDATE on the table, as for the hop limit
-- ---------------------------------------------------------------------------
-- The row policy also lets a channel's own admin update the channel; these two
-- take an owner or admin of the workspace, also for a new channel that starts
-- with one of them (there OLD is null). The hub's own SQL has no such role.
create function private.channel_limits_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) = 'authenticated' then
    perform private.hub_require_admin((select auth.uid()), new.workspace_id);
  end if;
  if new.paused_at is not null then
    new.paused_at := coalesce(old.paused_at, now()); -- not the browser's clock
  end if;
  return new;
end;
$$;
create trigger channels_limits_check
  before update on public.channels
  for each row when (old.paused_at is distinct from new.paused_at
                     or old.daily_message_budget is distinct from new.daily_message_budget)
  execute function private.channel_limits_check();
create trigger channels_limits_check_new
  before insert on public.channels
  for each row when (new.paused_at is not null or new.daily_message_budget is not null)
  execute function private.channel_limits_check();

create function private.channel_limits_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
  kind public.actor_kind := case when who is null then 'system' else 'human' end;
  n integer := private.channel_close_waiting(new.id);
begin
  if old.paused_at is distinct from new.paused_at then
    perform private.hub_audit(new.workspace_id, kind, who, null, null,
      case when new.paused_at is null then 'channel.resumed' else 'channel.paused' end, 'channel', new.id::text,
      jsonb_build_object('from', old.paused_at, 'to', new.paused_at, 'failed_events', n));
  end if;
  if old.daily_message_budget is distinct from new.daily_message_budget then
    perform private.hub_audit(new.workspace_id, kind, who, null, null,
      'channel.daily_budget_changed', 'channel', new.id::text,
      jsonb_build_object('from', old.daily_message_budget, 'to', new.daily_message_budget, 'failed_events', n));
  end if;
  return null;
end;
$$;
create trigger channels_limits_changed
  after update on public.channels
  for each row when (old.paused_at is distinct from new.paused_at
                     or old.daily_message_budget is distinct from new.daily_message_budget)
  execute function private.channel_limits_changed();
create trigger channels_limits_changed_new
  after insert on public.channels
  for each row when (new.paused_at is not null or new.daily_message_budget is not null)
  execute function private.channel_limits_changed();

-- For the web page: today's count, and when it starts over. For whoever may
-- read the channel, as public.channel_roster.
create function public.channel_usage(p_channel_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from public.channels c where c.id = p_channel_id and private.can_read_channel(c.id)) then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('bot_messages_today', private.channel_bot_messages_today(p_channel_id),
                            'starts_over_at', private.channel_day_start() + interval '1 day');
end;
$$;

revoke all on function
  private.channel_day_start(), private.channel_bot_messages_today(uuid), private.channel_budget_used_up(public.channels),
  private.channel_closed(public.channels), private.channel_budget_message(public.channels), private.messages_channel_open(),
  private.reply_refused(public.delivery_events, public.reason_code, text), private.channel_close_waiting(uuid),
  private.channel_limits_check(), private.channel_limits_changed()
from public, anon, authenticated;
grant execute on function
  private.channel_day_start(), private.channel_bot_messages_today(uuid), private.channel_budget_used_up(public.channels),
  private.channel_closed(public.channels), private.channel_budget_message(public.channels), private.reply_refused(public.delivery_events, public.reason_code, text),
  private.channel_close_waiting(uuid)
to service_role;
grant execute on function private.channel_day_start(), private.channel_bot_messages_today(uuid) to authenticated;
revoke all on function public.channel_usage(uuid) from public, anon, service_role;
grant execute on function public.channel_usage(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Where the hub asks
-- ---------------------------------------------------------------------------
-- Edits the functions as they are now, as in 20261224010912_channel_context:
-- a full copy here would undo what other changes added. It stops with an error
-- if a line it looks for is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('private.messages_dispatch()'::regprocedure,
       $a$ch.daily_message_budget is not null and (
    select count(*) from public.messages m
    where m.channel_id = ch.id and m.sender_kind = 'agent'
      and m.created_at >= date_trunc('day', now())
  ) > ch.daily_message_budget then$a$,
       $b$private.channel_budget_used_up(ch) then$b$),
      ('public.hub_reassign_task(uuid, bigint, uuid, timestamptz)'::regprocedure,
       $a$ch.daily_message_budget is not null and (
    select count(*) from public.messages b
    where b.channel_id = ch.id and b.sender_kind = 'agent'
      and b.created_at >= date_trunc('day', now())
  ) > ch.daily_message_budget then
    raise exception 'budget_exceeded: the channel is over its daily message budget' using errcode = '55000';$a$,
       $b$private.channel_budget_used_up(ch) then
    raise exception '%', private.channel_budget_message(ch) using errcode = '55000';$b$),
      -- A task for another bot is not the answer to the event: that is an error.
      ('public.hub_send_message(text, uuid, text, text, bigint, text, jsonb)'::regprocedure,
       $a$      dup := true;
    end;$a$,
       $b$      dup := true;
    when object_not_in_prerequisite_state or program_limit_exceeded then
      if d.id is null or mtype = 'task_request'
         or split_part(sqlerrm, ':', 1) not in ('channel_paused', 'budget_exceeded') then
        raise;
      end if;
      return private.reply_refused(d, split_part(sqlerrm, ':', 1)::public.reason_code, sqlerrm);
    end;$b$),
      ('public.hub_sweep()'::regprocedure,
       $a$  return jsonb_build_object('timed_out', n_timeout,$a$,
       $b$  perform private.channel_close_waiting();
  return jsonb_build_object('timed_out', n_timeout,$b$),
      -- A webhook that is tried again must not wake a bot meanwhile.
      ('public.hub_mcp_webhook_claim(text, integer)'::regprocedure,
       $a$  perform private.mcp_webhook_check_key(p_key);$a$,
       $b$  perform private.mcp_webhook_check_key(p_key);
  perform private.channel_close_waiting();$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot add the channel limits', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
