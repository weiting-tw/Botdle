-- One call for everything an idle connector has to say and ask, straight to the
-- database: POST /rest/v1/rpc/connector_sync with the project's public key. It is
-- not an Edge Function call, and those are what a bot that waits used up.
--
--   * connector_sync registers, ACKs, sends a heartbeat and polls, each only when
--     asked to. It runs the same hub_register, hub_ack, hub_heartbeat and hub_poll
--     as the api function, so who is woken, what an event says, leases and
--     retries, and the measured poll interval are the same on both ways.
--   * It never waits for a message: waiting here would hold a database
--     connection. The connector asks again later.
--   * The api function gives the way here in its answer to /v1/register. Without
--     that, connectors go on with /v1/events, which stays as it is.
--
-- Unlike the hub_* functions, anybody with the public key can call it, so it is
-- the one place that has to hold by itself:
--   * private.hub_connector checks the token first, as everywhere: it looks up
--     the SHA-256 of what was sent, so timing says nothing about a stored hash,
--     and a revoked credential or connector stops working with the next call.
--     Everything after that works on that connector only.
--   * 60 calls a minute per connector. An idle one makes 1 to 4.
--   * Refusals are HTTP 400 to 429 like the api function's; anything unexpected
--     says only "internal error".

-- Calls in the current minute. Unlogged: written with every call, and nothing is
-- lost when a crash empties it.
create unlogged table private.connector_sync_calls (
  connector_id uuid primary key references public.connectors (id) on delete cascade,
  minute timestamptz not null,
  calls integer not null
);
revoke all on private.connector_sync_calls from public, anon, authenticated;

create function public.connector_sync(
  p_token text,
  p_register jsonb default null,       -- {version, capabilities, can_wake_session, supports_thread_sessions}
  p_ack bigint[] default null,
  p_self_status text default null,     -- sends a heartbeat
  p_error text default null,
  p_poll boolean default true,
  p_cursor bigint default 0,
  p_limit integer default 20
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c public.connectors;
  n integer;
  res jsonb := '{}';
  polled jsonb;
  state text;
  msg text;
begin
  if char_length(p_token) > 256 then
    raise exception 'invalid or revoked connector token' using errcode = '28000';
  end if;
  c := private.hub_connector(p_token);

  insert into private.connector_sync_calls as s (connector_id, minute, calls)
  values (c.id, date_trunc('minute', now()), 1)
  on conflict (connector_id) do update
    set calls = case when s.minute = excluded.minute then s.calls + 1 else 1 end, minute = excluded.minute
  returning s.calls into n;
  if n > 60 then
    raise exception 'more than 60 calls in a minute, wait for the next one' using errcode = '54000';
  end if;
  if cardinality(p_ack) > 200 then
    raise exception 'p_ack takes at most 200 event ids' using errcode = '22023';
  end if;
  -- Before any work: a refused call is rolled back, with its count for the limit.
  if p_self_status <> all (enum_range(null::public.connector_self_status)::text[]) then
    raise exception 'unknown p_self_status' using errcode = '22023';
  end if;

  if p_register is not null then
    if jsonb_typeof(p_register) <> 'object' then
      raise exception 'p_register must be an object' using errcode = '22023';
    end if;
    res := res || jsonb_build_object('registered', public.hub_register(
      p_token, p_register->>'version', p_register->'capabilities',
      case when jsonb_typeof(p_register->'can_wake_session') = 'boolean' then (p_register->>'can_wake_session')::boolean end,
      case when jsonb_typeof(p_register->'supports_thread_sessions') = 'boolean' then (p_register->>'supports_thread_sessions')::boolean end));
  end if;
  if cardinality(p_ack) > 0 then
    res := res || jsonb_build_object('acked', public.hub_ack(p_token, p_ack)->'results');
  end if;
  if p_self_status is not null then
    perform public.hub_heartbeat(p_token, p_self_status, p_error);
  end if;
  if coalesce(p_poll, true) then
    polled := public.hub_poll(p_token, p_cursor, p_limit, true);
    -- The files on what is handed over, by message. Download links need the
    -- Storage service: POST /v1/events/{id}/attachments has them.
    res := res || polled || jsonb_build_object('files', public.hub_message_attachments(array(
      select (m->>'id')::uuid
      from jsonb_array_elements(polled->'events') e
      cross join lateral (
        select e->'message' as m
        union all select e->'message'->'reply_to'
        union all select r from jsonb_array_elements(e->'recent') r) x
      where m->>'id' is not null)));
  end if;
  return res;
exception when query_canceled or others then  -- others leaves out a statement timeout
  get stacked diagnostics state = returned_sqlstate, msg = message_text;
  -- PostgREST answers PTxyz with HTTP xyz. These are the api function's codes.
  case state
    -- One answer for unknown, expired and revoked: it says nothing about which bots there are.
    when '28000' then raise sqlstate 'PT401' using message = 'invalid or revoked connector token';
    when '42501' then raise sqlstate 'PT403' using message = msg;
    when 'P0002' then raise sqlstate 'PT404' using message = msg;
    when '22023' then raise sqlstate 'PT400' using message = msg;
    when '55000' then raise sqlstate 'PT409' using message = msg;
    when '54000' then raise sqlstate 'PT429' using message = msg;
    else
      raise warning 'connector_sync: % %', state, msg;
      raise sqlstate 'PT500' using message = 'internal error';
  end case;
end;
$$;

-- The files of an event's message, and of other messages of its channel that
-- were handed over with it (`recent`, `reply_to`): none that came after it, and
-- only while the bot is in the channel. The api function adds the links.
create function public.hub_event_files(p_token text, p_event_id bigint, p_message_ids uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  own public.messages;
begin
  select m.* into own
  from public.delivery_events d join public.messages m on m.id = d.message_id
  where d.id = p_event_id and d.connector_id = c.id;
  if own.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  return public.hub_message_attachments(array(
    select m.id from public.messages m
    where m.id = any (p_message_ids[1:100])
      and (m.id = own.id
           or m.channel_id = own.channel_id and m.created_at <= own.created_at
              and exists (select 1 from public.channel_members cm
                          where cm.channel_id = own.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id))));
end;
$$;

revoke all on function
  public.connector_sync(text, jsonb, bigint[], text, text, boolean, bigint, integer),
  public.hub_event_files(text, bigint, uuid[])
from public, anon, authenticated;
grant execute on function public.connector_sync(text, jsonb, bigint[], text, text, boolean, bigint, integer) to anon;
grant execute on function public.hub_event_files(text, bigint, uuid[]) to service_role;
