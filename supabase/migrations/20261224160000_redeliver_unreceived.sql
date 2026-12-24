-- A message whose answer got lost on the way to the bot (a dropped connection, a
-- long poll that nobody listens to any more) waited for its lease to end, 60 s
-- or more. When the same program asks again from the same place, it is handed
-- over again after 3 seconds.
--
-- Every connector writes down what it received, ACKs it, moves its cursor past
-- it and only then polls again. So a poll with the cursor that the message was
-- handed out to says "I never got it", if it comes from the same program.
-- Two programs can share a token, and the other one may be at work on the
-- message with its ACK still on the way. A poll doesn't say which program it is;
-- its cursor does, when only one program can have it:
--   * the event with that number was handed out once, or again only to a program
--     that had proved in this way that it never got it. After a lease that just
--     ran out, the first program may have the event all the same, its ACK lost.
--   * nobody registered since. A program that read the cursor from the saved
--     state registers before its first poll.
-- And the message's number has to be past the cursor: one that comes late, after a
-- newer one, doesn't move the cursor of the program that gets it.
-- In every other case the lease holds as before: after a start or restart until
-- the next message, after a message that had to wait for its lease, `listen` (each one is a new program), and cursor 0, which is
-- what MCP bots always send.
--
-- Only the first 3 deliveries come back early, so that the rest of the 6 tries
-- still outlast a longer outage. The log says of each redelivery when the event was
-- handed out before, and whether it came from such a proof.

alter table public.connectors add column registered_at timestamptz;
alter table public.delivery_events
  add column handed_at timestamptz,       -- the last time it was handed out
  add column handed_cursor bigint,        -- the cursor of the poll that got it
  add column handed_twice boolean not null default false;  -- two programs may have it
comment on column public.connectors.registered_at is
  'Last hub_register. Null: not since this column is there.';

-- Changes the functions as they are now, so that nothing added since is lost.
do $$
declare
  e record;
  def text;
begin
  for e in select * from (values
      (1, 'public.hub_register(text, text, jsonb, boolean, boolean)'::regprocedure,
       'last_heartbeat_at = now(), disconnected_at = null,',
       'last_heartbeat_at = now(), registered_at = greatest(registered_at, now()), disconnected_at = null,'),
      (2, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'cur bigint := greatest(coalesce(p_cursor, 0), 0);',
       'cur bigint := greatest(coalesce(p_cursor, 0), 0);
  -- Only one program can have this cursor (20261224160000_redeliver_unreceived).
  sole boolean := exists (select 1 from public.delivery_events p
                          where p.connector_id = c.id and p.event_seq = cur and not p.handed_twice
                            and p.handed_at > coalesce(c.registered_at, ''-infinity''));'),
      (3, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'select d.id from public.delivery_events d',
       'select d.id, coalesce(sole and d.event_seq > cur and d.handed_cursor = cur, false) as unreceived, d.handed_at as before from public.delivery_events d'),
      (4, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'and (d.leased_until is null or d.leased_until < now())
      and (d.next_attempt_at is null or d.next_attempt_at <= now())',
       'and ((d.leased_until is null or d.leased_until < now())
           and (d.next_attempt_at is null or d.next_attempt_at <= now())
           or sole and d.event_seq > cur and d.handed_cursor = cur and d.attempt between 1 and 3
              and d.handed_at <= now() - interval ''3 seconds'')'),
      (5, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'set attempt = d.attempt + 1,',
       'set attempt = d.attempt + 1,
           handed_at = now(), handed_cursor = cur,
           handed_twice = d.handed_twice or d.attempt > 0 and not picked.unreceived,'),
      (6, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'returning d.*',
       'returning d.*, picked.unreceived, picked.before'),
      (7, 'public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'jsonb_build_object(''redelivery'', true)',
       'jsonb_build_object(''redelivery'', true, ''unreceived'', l.unreceived, ''handed_before'', l.before)'))
    as t (step, fn, was, becomes) order by step loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '%: expected once: %', e.fn, e.was;
    end if;
    execute replace(def, e.was, e.becomes);
  end loop;
end;
$$;
