-- Wake a test bot's Claude Code routine when the bot is mentioned, instead of
-- waiting for the routine's own schedule.
--
--   messages_dispatch inserts a delivery_events row (all wake rules apply there)
--     -> trigger: for a bot in private.routine_wakes, one POST to the routine's
--        fire endpoint (pg_net, sent after commit)
--     -> the run polls with private.test_bot_poll and answers as before.
--   pg_cron runs every minute to record the results and catch what was missed.
--
-- Every successful call starts a run on the owner's Claude plan, so calls are
-- combined and limited: none while a run that was just called has yet to poll,
-- at most two for one mention, and an hourly and a daily limit. What is left
-- over waits for the routine's schedule, which stays on.
--
-- The call says nothing about the message. The routine's token is kept only in
-- Vault; without it nothing is called. pg_net's own queue holds the request
-- from the insert until it is sent, as for the other calls made from here.
--
-- This file adds no bot and no address: see supabase/README.md for turning it on.

create table private.routine_wakes (
  handle text primary key references private.test_bots (handle) on delete cascade,
  -- Only Anthropic's endpoint, so the token can't be sent anywhere else.
  fire_url text not null
    check (fire_url ~ '^https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire$'),
  secret_name text not null,
  enabled boolean not null default true,
  -- Anthropic allows 30 an hour for a routine, shared with "Run now".
  max_per_hour integer not null default 20 check (max_per_hour between 0 and 30),
  max_per_day integer not null default 100 check (max_per_day >= 0),
  created_at timestamptz not null default now()
);

create table private.routine_wake_calls (
  id bigint generated always as identity primary key,
  handle text not null references private.routine_wakes (handle) on delete cascade,
  -- The newest mention waiting when the call was made.
  event_id bigint not null,
  -- pg_net's request id; its answer is kept for a few hours only.
  request_id bigint not null,
  called_at timestamptz not null default now(),
  status_code integer,
  -- A category (timeout, no_answer, network), never what the endpoint answered.
  error text,
  answered_at timestamptz
);
create index routine_wake_calls_handle_idx on private.routine_wake_calls (handle, called_at desc);

alter table private.routine_wakes enable row level security;
alter table private.routine_wake_calls enable row level security;
revoke all on private.routine_wakes, private.routine_wake_calls from public, anon, authenticated;

-- Calls the routine if a mention needs it. True when a call was made. May
-- raise; both callers catch.
create function private.routine_wake(p_handle text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w private.routine_wakes;
  c public.connectors;
  last private.routine_wake_calls;
  ev bigint;
  tok text;
begin
  -- Never waits: whoever holds the row is deciding right now, and the next
  -- minute's run looks again.
  select * into w from private.routine_wakes r
  where r.handle = p_handle and r.enabled
  for update skip locked;
  if w.handle is null then
    return false;
  end if;
  select x.* into c from private.test_bots t join public.connectors x on x.id = t.connector_id
  where t.handle = p_handle and x.status <> 'revoked';
  if c.id is null then
    return false;
  end if;

  -- A run was called and has not polled yet: it will get this mention too.
  select * into last from private.routine_wake_calls r
  where r.handle = p_handle order by r.called_at desc, r.id desc limit 1;
  if last.called_at > now() - interval '2 minutes'
     and last.called_at > coalesce(c.last_poll_at, '-infinity')
     and last.error is null and coalesce(last.status_code, 200) = 200 then
    return false;
  end if;

  -- Never handed to anyone, and not already called for twice.
  select max(e.id) into ev from public.delivery_events e
  where e.connector_id = c.id and e.state = 'dispatched' and e.attempt = 0
    and (select count(*) from private.routine_wake_calls r
         where r.handle = p_handle and r.called_at >= e.created_at) < 2;
  if ev is null then
    return false;
  end if;

  if (select count(*) from private.routine_wake_calls r
      where r.handle = p_handle and r.called_at > now() - interval '1 hour') >= w.max_per_hour
     or (select count(*) from private.routine_wake_calls r
         where r.handle = p_handle and r.called_at > now() - interval '1 day') >= w.max_per_day then
    return false;
  end if;

  select regexp_replace(s.decrypted_secret, '\s', '', 'g') into tok
  from vault.decrypted_secrets s where s.name = w.secret_name;
  if coalesce(tok, '') = '' then
    return false;
  end if;

  insert into private.routine_wake_calls (handle, event_id, request_id)
  values (p_handle, ev, net.http_post(
    url := w.fire_url,
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || tok,
                                  'anthropic-version', '2023-06-01'),
    timeout_milliseconds := 30000));
  return true;
end;
$$;

-- Never raises: a message must be posted even when the call can't be made. The
-- warning carries the error code only, since a message could quote the token.
create function private.routine_wake_on_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.routine_wake(t.handle) from private.test_bots t
  where t.connector_id = new.connector_id
    and exists (select 1 from private.routine_wakes w where w.handle = t.handle);
  return new;
exception when others then
  raise warning 'routine not called for event %: %', new.id, sqlstate;
  return new;
end;
$$;
create trigger delivery_events_routine_wake
  after insert on public.delivery_events
  for each row execute function private.routine_wake_on_event();

-- Every minute: record what the calls answered, call for mentions that no run
-- picked up, and clean up.
create function private.routine_wake_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  h text;
begin
  update private.routine_wake_calls r
     set status_code = a.status_code,
         error = case when a.timed_out then 'timeout' when a.status_code is null then 'network' end,
         answered_at = a.created
    from net._http_response a
   where a.id = r.request_id and r.answered_at is null and r.error is null
     -- Guards against request ids starting over; the worker's clock starts a little early.
     and a.created > r.called_at - interval '1 minute';
  update private.routine_wake_calls r set error = 'no_answer'
   where r.answered_at is null and r.error is null and r.called_at < now() - interval '10 minutes';
  delete from private.routine_wake_calls r where r.called_at < now() - interval '30 days';

  for h in select w.handle from private.routine_wakes w where w.enabled loop
    begin
      perform private.routine_wake(h);
    exception when others then
      raise warning 'routine not called for @%: %', h, sqlstate;
    end;
  end loop;
end;
$$;

-- How long each step took, per call. polled_at and replied_at are those of the
-- newest mention the call was made for.
create view private.routine_wake_times with (security_invoker = true) as
select r.id, r.handle, r.event_id, e.created_at as mentioned_at, r.called_at, r.answered_at,
       r.status_code, r.error, l.polled_at, l.replied_at,
       l.polled_at - r.called_at as call_to_poll,
       l.replied_at - e.created_at as mention_to_reply
from private.routine_wake_calls r
left join public.delivery_events e on e.id = r.event_id
left join lateral (
  select min(s.at) filter (where s.state = 'delivered') as polled_at,
         min(s.at) filter (where s.state = 'replied') as replied_at
  from public.message_state_log s
  where s.message_id = e.message_id and s.delivery_event_id = e.id
) l on true;
revoke all on private.routine_wake_times from public, anon, authenticated;

revoke all on function private.routine_wake(text), private.routine_wake_on_event(), private.routine_wake_tick()
from public, anon, authenticated;

select cron.schedule('botdle-routine-wakes', '* * * * *', $$select private.routine_wake_tick()$$);
