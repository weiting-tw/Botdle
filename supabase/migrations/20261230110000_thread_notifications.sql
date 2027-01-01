-- Threads: who is told of an answer, and in which thread a message is that a search or "waiting on me" finds.
-- For ordinary channels; 🔒 channels still have no threads.
--
--   Notifications    a message in a thread also tells who wrote the message the thread hangs from, and
--                    everyone who wrote in the thread. Whom it answers and whom it mentions are told as before, one
--                    notification for each device whatever the reasons; never the sender. Mutes, settings, who can no
--                    longer read the channel, how several are put together: all as before. They go out as a
--                    `reply`, which the api function knows. A decision about a request is no answer: it tells
--                    nobody more, and who made it has not written in the thread.
--   Seen             a message in a thread is seen by who looks at that thread, one in the channel by who looks at
--                    the channel: push_seen has a new p_thread_root_id. A page that shows both says both, one call
--                    each. As before, a message waits a minute for that when the person was in the channel just
--                    before, in whichever part of it. A page that knows no threads says only the channel: who
--                    has it open is told of answers in threads all the same.
--   Search, waiting  search_messages and waiting_on_me have a new last column, thread_root_id: null in the channel.
--
-- Until something writes messages.thread_root_id nobody is told of anything else than before. The page of today calls
-- the three functions with the arguments it always did, and passes over a column it doesn't know. The api and mcp
-- functions need no update. It can be applied before or after any of them; it needs 20261230100000_threads.
--
-- Changes no data. It stops, and nothing has changed, when
--   one of the five functions it replaces is not as in the migrations before this one: public.push_seen and
--     private.push_why_not (20261226140000_push_notifications), private.push_on_message (20261227040000_tasks),
--     public.search_messages (20261225200000_e2e_channels), public.waiting_on_me (20261227041000_waiting_on_me);
--   it has to wait 0.8 seconds for a lock. Then run it again.
--
-- Locks, at the end of the file: public.messages against writing but not reading, for its trigger, and then
-- private.push_presence, for a column without a value. No index, no rewrite: milliseconds, however many messages.
-- Apply the whole file in one transaction: set local holds only inside one.
--
-- To go back, in this order and in one transaction (supabase/tests/thread_notifications_migration.py does it):
-- 1. The page, once it uses any of this.
-- 2. set local lock_timeout = '800ms';
--    drop function public.push_seen(uuid, uuid), public.search_messages(uuid, text[], uuid, integer), public.waiting_on_me(uuid);
-- 3. Create the five functions again as in the migrations named above, and
--    revoke all on function public.push_seen(uuid), public.search_messages(uuid, text[], uuid, integer), public.waiting_on_me(uuid) from public, anon, authenticated, service_role;
--    grant execute on function public.push_seen(uuid), public.search_messages(uuid, text[], uuid, integer), public.waiting_on_me(uuid) to authenticated;
-- 4. create or replace trigger messages_push
--      after insert on public.messages
--      for each row when (new.reply_to_id is not null and new.sender_kind <> 'system' and new.type <> 'approval_request')
--      execute function private.push_on_message();
--    alter table private.push_presence drop column thread_root_id;
-- Nothing is lost but which thread was open at that moment.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('public.push_seen(uuid)', '5dcb68d3ba9eaf067c8cdc73dfcdd559'),
    ('private.push_why_not(private.push_deliveries)', '0fc438df937141651f2d9c59490e4fd9'),
    ('private.push_on_message()', '46e8d1a46286113c70abb6463c45e3a8'),
    ('public.search_messages(uuid,text[],uuid,integer)', '20b032cded46e98be7d65aaa20affcaa'),
    ('public.waiting_on_me(uuid)', '50d929a90cf581fddcbf7d8f1249e3bd')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. Notifications
-- ---------------------------------------------------------------------------

-- As in 20261227040000, and in a thread also who began it and who wrote in it.
create or replace function private.push_on_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- What a person decided about a request is a message of theirs too, but nothing they said.
  thread uuid := case when not (new.sender_kind = 'human' and new.type = 'status') then new.thread_root_id end;
  people uuid[];
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
    return new;
  end if;
  people := array(
    select m.sender_user_id from public.messages m
     where m.id in (new.reply_to_id, thread) and m.sender_kind = 'human'
    union
    select m.sender_user_id from public.messages m
     where m.channel_id = new.channel_id and m.thread_root_id = thread and m.sender_kind = 'human' and m.type <> 'status');
  people := array_remove(people, new.sender_user_id);
  if cardinality(people) > 0
     -- What gives a task to a bot answers the message the task came from, but is for the
     -- bot. A task_request that a person writes is its own source, and tells as before.
     and not exists (select 1 from public.tasks t where t.message_id = new.id and t.source_message_id <> new.id) then
    perform private.push_queue('reply', new.id, new.channel_id, coalesce(new.sender_agent_id, new.sender_user_id), people);
  end if;
  return new;
exception when others then
  raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- As in 20261226140000, but seen is what was looked at: the thread of the message, or the channel for one in none.
create or replace function private.push_why_not(d private.push_deliveries)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s private.push_subscriptions;
  a public.approvals;
begin
  select * into s from private.push_subscriptions x where x.id = d.subscription_id;
  if s.user_id is distinct from d.user_id then
    return 'other_person';
  elsif not private.push_session_live(s.user_id, s.session_id) then
    return 'session';
  elsif not private.push_offered(d.user_id) then
    return 'off';
  elsif s.vapid_key is distinct from (select c.public_key from private.push_setup c) then
    return 'old_key';
  elsif d.created_at <= now() - interval '30 minutes' then
    return 'too_old';
  elsif d.attempt >= 5 then
    return 'attempts';
  elsif not private.person_in_channel(d.user_id, d.channel_id, false) then
    return 'no_access';
  elsif exists (select 1 from private.push_mutes m where m.user_id = d.user_id and m.channel_id = d.channel_id) then
    return 'muted';
  elsif exists (select 1 from private.push_presence p
                 where p.user_id = d.user_id and p.channel_id = d.channel_id and p.seen_at >= d.created_at
                   and p.thread_root_id is not distinct from (select m.thread_root_id from public.messages m where m.id = d.message_id)) then
    return 'seen';
  end if;
  if d.kind = 'approval' then
    select * into a from public.approvals x where x.request_message_id = d.message_id;
    if a.status is distinct from 'pending' or a.expires_at <= now() then
      return 'not_pending'; -- the sweep that writes `expired` runs only every minute
    elsif private.push_decides(d.user_id, a) is not true then
      return 'not_approver';
    elsif exists (select 1 from public.channels c where c.id = d.channel_id and c.archived_at is not null) then
      return 'archived'; -- can be read, but nothing can be decided in it
    end if;
  end if;
  return null;
end;
$$;

-- "This sign-in is looking at this thread of the channel now", or without one at the channel itself; no channel: at
-- none. As in 20261226140000 what waits to be sent about it is settled right here, so that it stays settled when the
-- page closes a moment later, or says next that it is looking at another part of the same channel.
drop function public.push_seen(uuid); -- two of the same name, and a call without the thread could mean either
create function public.push_seen(p_channel_id uuid, p_thread_root_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid;
  login uuid := (select nullif(auth.jwt()->>'session_id', '')::uuid);
begin
  if not private.push_offered((select auth.uid())) then
    return;
  end if;
  who := private.push_person();
  if p_channel_id is null then
    delete from private.push_presence p where p.session_id = login;
    return;
  end if;
  if not private.person_in_channel(who, p_channel_id, false) then
    raise exception 'push_channel: no such channel' using errcode = '42501';
  end if;
  if p_thread_root_id is not null and not exists (
       select 1 from public.messages m where m.id = p_thread_root_id and m.channel_id = p_channel_id and m.thread_root_id is null) then
    raise exception 'push_thread: no such thread in that channel' using errcode = '42501';
  end if;
  insert into private.push_presence as p (session_id, user_id, channel_id, thread_root_id, seen_at)
  values (login, who, p_channel_id, p_thread_root_id, now())
  on conflict (session_id) do update set user_id = excluded.user_id, channel_id = excluded.channel_id,
    thread_root_id = excluded.thread_root_id, seen_at = excluded.seen_at;
  update private.push_deliveries d set state = 'dropped', last_error = 'seen'
    from (select x.id from private.push_deliveries x
           where x.user_id = who and x.channel_id = p_channel_id and x.state = 'pending' and x.created_at <= now()
             and (select m.thread_root_id from public.messages m where m.id = x.message_id) is not distinct from p_thread_root_id
           order by x.id for update) q
   where d.id = q.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. In which thread a message is
-- ---------------------------------------------------------------------------

-- As in 20261225200000, with the last column.
drop function public.search_messages(uuid, text[], uuid, integer);
create function public.search_messages(p_workspace_id uuid, p_words text[], p_channel_id uuid default null, p_limit integer default 51)
returns table (id uuid, channel_id uuid, sender_kind public.sender_kind, sender_user_id uuid, sender_agent_id uuid, body text, created_at timestamptz,
               thread_root_id uuid)
language sql
stable
set search_path = ''
as $$
  select m.id, m.channel_id, m.sender_kind, m.sender_user_id, m.sender_agent_id, t.body, m.created_at, m.thread_root_id
    from public.messages m
    cross join lateral (select private.message_text(m) as body offset 0) t
   where m.workspace_id = p_workspace_id
     and (p_channel_id is null or m.channel_id = p_channel_id)
     and m.sender_kind <> 'system'
     and m.e2e is null -- the page searches those itself
     and cardinality(p_words) between 1 and 8
     and not exists (select 1 from unnest(p_words) w where position(lower(w) in lower(t.body)) = 0)
   order by m.created_at desc
   limit least(greatest(coalesce(p_limit, 51), 1), 101);
$$;

-- As in 20261227041000, with the last column. private.waiting_on_me stays as it is.
drop function public.waiting_on_me(uuid);
create function public.waiting_on_me(p_workspace_id uuid)
returns table (kind text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
               body text, files jsonb, bots jsonb, thread_root_id uuid)
language sql
stable
set search_path = ''
as $$
  select w.*, (select m.thread_root_id from public.messages m where m.id = w.message_id)
    from private.waiting_on_me(p_workspace_id) w;
$$;

-- For a signed-in page, and no server code.
revoke all on function public.push_seen(uuid, uuid), public.search_messages(uuid, text[], uuid, integer), public.waiting_on_me(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.push_seen(uuid, uuid), public.search_messages(uuid, text[], uuid, integer), public.waiting_on_me(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 3. What needs a lock
-- ---------------------------------------------------------------------------
-- messages first, as who writes one: they read push_presence after it.
create or replace trigger messages_push
  after insert on public.messages
  for each row when ((new.reply_to_id is not null or new.thread_root_id is not null)
                     and new.sender_kind <> 'system' and new.type <> 'approval_request')
  execute function private.push_on_message();

-- The thread they have open; null: the channel itself.
alter table private.push_presence add column thread_root_id uuid;
