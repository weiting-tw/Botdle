-- Connectors that can't update themselves (botdle.py before 0.15.0) can be kept from
-- connecting. OFF until private.connector_settings.min_version is set: applying this, or
-- deploying `api`, refuses nobody. On, off again, both from the next request:
--   update private.connector_settings set min_version = '0.15.0';
--   update private.connector_settings set min_version = null;
--
--   Who     only a program that calls itself botdle-py/N.N.N in this request, on the
--           connector's routes of `api` (which passes it on as X-Botdle-Client) or on
--           connector_sync (User-Agent). Not connectors.version, which is what a program
--           said when it registered last: a bot that went on over MCP since keeps an old
--           number there, and a connector that was just updated has the old one as well.
--           MCP, the hosted @echo, the test bot and programs of one's own aren't asked.
--   Answer  401, as for a revoked token. It is the only one that makes the old versions
--           stop: after 403, 410, 426 or 429 they go on asking, three times a minute.
--           Nothing is revoked: the updated connector goes on with the same credential.
--   Line    not above 0.15.0. A 401 ends every connector that gets one until somebody
--           starts it again, so a slip here must not reach the ones that update themselves.
--           A higher line takes a migration.
--
-- The version is what the program says about itself: this gets people to update and is no
-- protection. Refused calls to the function still count as calls. Changes no data.
-- `api` can be deployed before or after this; set the line when both are there.
set local lock_timeout = '800ms'; -- when a table is busy this gives up, not somebody's request; then apply it again

create table private.connector_settings (
  only_row boolean primary key default true check (only_row),
  -- botdle.py before this version is refused. null: nobody is.
  min_version text check (min_version is null or
    case when min_version ~ '^\d{1,6}\.\d{1,6}\.\d{1,6}$' then string_to_array(min_version, '.')::int[] <= '{0,15,0}' else false end)
);
insert into private.connector_settings default values;
revoke all on private.connector_settings from public, anon, authenticated;
grant select on private.connector_settings to service_role;

-- What to tell the program that makes this request when it is a connector that is too old, else null.
-- The old versions print it on their computer, before 「要重新使用請再配對一次」, so it says that this isn't needed.
create function private.connector_too_old()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  least text := (select s.min_version from private.connector_settings s);
  asked json;
  v text[];
begin
  if least is null then
    return null;
  end if;
  asked := nullif(current_setting('request.headers', true), '')::json;
  v := regexp_match(coalesce(asked->>'x-botdle-client', asked->>'user-agent'), '^botdle-py/(\d{1,6})\.(\d{1,6})\.(\d{1,6})$');
  if v::int[] < string_to_array(least, '.')::int[] then
    return format('connector_too_old: 連線程式 %1$s 太舊，不能再連線。請在這台電腦執行 curl -fsSL https://botdle.com/install.sh | sh 更新，'
      '不用重新配對 (connector %1$s is too old to connect; run that line on this computer, no new pairing needed)', array_to_string(v, '.'));
  end if;
  return null;
end;
$$;
revoke all on function private.connector_too_old() from public, anon, authenticated;
grant execute on function private.connector_too_old() to service_role;

-- As before, and first of all: too old. Everything a bot's token opens comes through here.
create or replace function private.hub_connector(p_token text)
returns public.connectors
language plpgsql
volatile
set search_path = ''
as $$
declare
  c public.connectors;
  cred_id uuid;
  cred_used timestamptz;
  conn_id uuid;
  old text := private.connector_too_old();
begin
  if old is not null then
    raise exception '%', old using errcode = '28000';
  end if;
  select k.id, k.last_used_at, k.connector_id
    into cred_id, cred_used, conn_id
  from public.connector_credentials k
  where k.token_hash = private.hub_sha256(coalesce(p_token, ''))
    and k.revoked_at is null
    and (k.expires_at is null or k.expires_at > now());
  if cred_id is null then
    raise exception 'invalid or revoked connector token' using errcode = '28000';
  end if;
  select * into c from public.connectors where id = conn_id;
  if c.id is null or c.status = 'revoked' then
    raise exception 'connector revoked' using errcode = '28000';
  end if;
  if cred_used is null or cred_used < now() - interval '60 seconds' then
    update public.connector_credentials set last_used_at = now() where id = cred_id;
  end if;
  return c;
end;
$$;

-- As before, and a connector that is too old is told so. The api function passes the message on by itself.
create or replace function public.connector_sync(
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
    -- One answer for unknown, expired and revoked: it says nothing about which bots there are. Too old is asked
    -- before the token is looked at, so it says nothing about that either.
    when '28000' then raise sqlstate 'PT401' using message =
      case when msg like 'connector_too_old: %' then msg else 'invalid or revoked connector token' end;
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
