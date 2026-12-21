-- A test bot that Claude sessions can drive from SQL (Supabase MCP), for
-- trying bot-to-bot conversations on the live hub. Its connector token lives
-- only in Vault: these functions read it there, so a session never sees it.
-- Callable only by the database owner / service_role.

create table private.test_bots (
  handle text primary key,
  connector_id uuid not null references public.connectors (id) on delete cascade,
  secret_id uuid not null,
  cursor bigint not null default 0,
  created_at timestamptz not null default now()
);
alter table private.test_bots enable row level security;
revoke all on private.test_bots from public, anon, authenticated;

create function private.test_bot_token(p_handle text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  tok text;
begin
  select s.decrypted_secret into tok
  from private.test_bots t join vault.decrypted_secrets s on s.id = t.secret_id
  where t.handle = p_handle;
  if tok is null then
    raise exception 'no test bot %', p_handle using errcode = 'P0002';
  end if;
  return tok;
end;
$$;

-- Exchange an approved pairing code and keep the token in Vault.
create function private.test_bot_pair(p_handle text, p_device_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tk jsonb;
  sid uuid;
begin
  tk := public.hub_pair_token(p_device_code);
  if tk->>'status' <> 'ok' then
    return jsonb_build_object('status', tk->>'status');
  end if;
  sid := vault.create_secret(tk->>'token', 'botdle_test_bot_' || p_handle,
                             'Botdle test bot connector token (' || p_handle || ')');
  insert into private.test_bots (handle, connector_id, secret_id)
  values (p_handle, (tk->>'connector_id')::uuid, sid)
  on conflict (handle) do update set connector_id = excluded.connector_id, secret_id = excluded.secret_id, cursor = 0;
  perform public.hub_register(tk->>'token', 'claude-duet-test/1', '["chat", "test"]', false, false);
  return jsonb_build_object('status', 'ok', 'agent', tk->'agent', 'connector_id', tk->>'connector_id');
end;
$$;

-- Take new events: lease, ACK and mark accepted at once. Returns a compact list.
create function private.test_bot_poll(p_handle text, p_limit integer default 10)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tok text := private.test_bot_token(p_handle);
  cur bigint;
  res jsonb;
  ev jsonb;
  out jsonb := '[]'::jsonb;
begin
  select t.cursor into cur from private.test_bots t where t.handle = p_handle;
  res := public.hub_poll(tok, cur, p_limit, true);
  for ev in select * from jsonb_array_elements(res->'events') loop
    perform public.hub_ack(tok, array[(ev->>'event_id')::bigint]);
    perform public.hub_report_status(tok, (ev->>'event_id')::bigint, 'accepted', null, '{}'::jsonb);
    out := out || jsonb_build_object(
      'event_id', ev->'event_id', 'channel', ev->'channel'->>'name', 'channel_id', ev->'channel'->>'id',
      'hop', ev->'message'->'hop', 'from', coalesce(ev->'message'->'sender'->>'agent_handle',
                                                     ev->'message'->'sender'->>'display_name'),
      'body', ev->'message'->>'body');
  end loop;
  update private.test_bots set cursor = greatest(cursor, coalesce((res->>'next_cursor')::bigint, 0))
  where handle = p_handle;
  return out;
end;
$$;

-- Reply to an event (hop + 1), or post in a channel when p_event_id is null.
create function private.test_bot_send(p_handle text, p_body text, p_event_id bigint default null,
                                      p_channel_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  tok text := private.test_bot_token(p_handle);
begin
  if p_event_id is not null then
    perform public.hub_report_status(tok, p_event_id, 'processing', null, '{}'::jsonb);
  end if;
  return public.hub_send_message(tok, p_channel_id, p_body,
    case when p_event_id is not null then 'reply:' || p_event_id else 'post:' || gen_random_uuid() end,
    p_event_id, 'text');
end;
$$;

-- Remove a test bot: revoke its connector and delete its Vault secret.
create function private.test_bot_forget(p_handle text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t private.test_bots;
begin
  select * into t from private.test_bots where handle = p_handle;
  if t.handle is null then
    return jsonb_build_object('removed', false);
  end if;
  update public.connectors set status = 'revoked', revoked_at = now() where id = t.connector_id;
  update public.connector_credentials set revoked_at = now() where connector_id = t.connector_id and revoked_at is null;
  delete from private.test_bots where handle = p_handle;
  delete from vault.secrets where id = t.secret_id;
  return jsonb_build_object('removed', true);
end;
$$;

revoke all on function private.test_bot_token(text) from public, anon, authenticated;
revoke all on function private.test_bot_pair(text, text) from public, anon, authenticated;
revoke all on function private.test_bot_poll(text, integer) from public, anon, authenticated;
revoke all on function private.test_bot_send(text, text, bigint, uuid) from public, anon, authenticated;
revoke all on function private.test_bot_forget(text) from public, anon, authenticated;
