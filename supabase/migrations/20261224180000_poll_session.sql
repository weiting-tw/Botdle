-- 20261224160000_redeliver_unreceived knows by the cursor alone which program
-- asks, so after a restart, or after a message that had to wait for its lease, it
-- can't tell and lets the lease run. A connector from 0.17.0 on makes up a random
-- session id each time it starts and sends it as the header X-Botdle-Session. Then:
--
--   * The session that a message was handed to, asking again with the same cursor,
--     never got it: it is handed over again after 3 seconds. That needs nothing else, so it also holds for the first message
--     (cursor 0), after a restart and after a message that waited for its lease.
--   * Any other session waits for the lease: the one it was handed to may be alive.
--   * Without a session the rule is as before, for messages that were handed out
--     without one.
--
-- The message's number still has to be past the cursor, for either rule.
--
-- A header, not a parameter: a hub without this ignores it, where an unknown
-- parameter would be a 404 that sends the connector back to the Edge Function.
-- PostgREST has the headers of a call in request.headers; the api function passes
-- this one on. It is no secret and gives no access.

alter table public.delivery_events add column handed_session uuid;  -- the program that got it, if it said

create function private.poll_session()
returns uuid
language sql
stable
set search_path = ''
as $$
  select case when s ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then s::uuid end
  from (select nullif(current_setting('request.headers', true), '')::json->>'x-botdle-session' as s) h;
$$;
revoke all on function private.poll_session() from public, anon, authenticated;
grant execute on function private.poll_session() to service_role;

-- Changes the function as it is now, so that nothing added since is lost.
do $$
declare
  fn constant regprocedure := 'public.hub_poll(text, bigint, integer, boolean)';
  proof constant text := 'd.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end';
  e record;
  def text;
begin
  for e in select * from (values
      (1, 'cur bigint := greatest(coalesce(p_cursor, 0), 0);',
          'cur bigint := greatest(coalesce(p_cursor, 0), 0);
  ses uuid := private.poll_session();'),
      (2, 'coalesce(sole and d.event_seq > cur and d.handed_cursor = cur, false) as unreceived',
          'coalesce(' || proof || ', false) as unreceived'),
      (3, 'or sole and d.event_seq > cur and d.handed_cursor = cur and d.attempt between 1 and 3',
          'or ' || proof || '
              and d.attempt between 1 and 3'),
      (4, 'handed_cursor = cur,
           handed_twice',
          'handed_cursor = cur, handed_session = ses,
           handed_twice'))
    as t (step, was, becomes) order by step loop
    def := pg_get_functiondef(fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '%: expected once: %', fn, e.was;
    end if;
    execute replace(def, e.was, e.becomes);
  end loop;
end;
$$;
