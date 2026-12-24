-- The limit on guessing pairing codes works: 10 wrong codes in 10 minutes,
-- counted per signed-in user, and the next ones are refused.
--
-- Before: hub_pair_lookup wrote a 'pairing.code_miss' row to audit_log and
-- then raised, which rolled the row back with the rest of the request. No
-- miss was ever kept, so nobody was ever refused. hub_pair_approve and
-- hub_pair_cancel say whether a code is right too, and did not count at all.
--
-- Now a wrong code is an answer, not an exception: the function returns
-- PostgREST's own error body and sets the HTTP status through
-- `response.status`, so the transaction commits and the row stays. Callers of
-- the `api` function see the same status, code and message as before: it goes
-- by the `code` in that body, and needs no change. The refusal itself still
-- raises: it has nothing to keep.

-- The misses that count. Not audit_log: its rows go with their workspace, and
-- an owner can delete theirs and get a new one, which would start the count
-- again. A user's older rows are deleted with their next miss.
create table private.pair_code_misses (
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index pair_code_misses_user_at_idx on private.pair_code_misses (user_id, at);
revoke all on private.pair_code_misses from public, anon, authenticated;
grant select, insert, delete on private.pair_code_misses to service_role;

-- An error for the caller, in the shape of PostgREST's own, without the rollback.
create function private.hub_pair_error(p_status integer, p_code text, p_message text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform set_config('response.status', p_status::text, true);
  return jsonb_build_object('code', p_code, 'message', p_message, 'details', null, 'hint', null);
end;
$$;

-- Call before looking at a code someone typed. Raises, whether the code is
-- right or wrong, once the user has 10 misses in the last 10 minutes.
create function private.hub_pair_guard(p_user_id uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- One at a time per user, so parallel guesses can't pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended('botdle_pair_code:' || p_user_id::text, 0));
  if (select count(*) from private.pair_code_misses s
       where s.user_id = p_user_id and s.at > now() - interval '10 minutes') >= 10 then
    raise exception 'too many wrong codes, wait a few minutes' using errcode = '54000';
  end if;
end;
$$;

-- Keeps one miss: counted, and in the audit log of the workspace the user
-- joined first. The caller must return, not raise, or it is rolled back.
create function private.hub_pair_miss(p_user_id uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  ws_id uuid;
begin
  delete from private.pair_code_misses where user_id = p_user_id and at <= now() - interval '10 minutes';
  insert into private.pair_code_misses (user_id) values (p_user_id);
  select m.workspace_id into ws_id from public.workspace_members m
   where m.user_id = p_user_id order by m.created_at limit 1;
  if ws_id is not null then
    perform private.hub_audit(ws_id, 'human', p_user_id, null, null,
      'pairing.code_miss', null, null, '{}'::jsonb);
  end if;
end;
$$;

revoke all on function
  private.hub_pair_error(integer, text, text), private.hub_pair_guard(uuid), private.hub_pair_miss(uuid)
  from public, anon, authenticated;
grant execute on function
  private.hub_pair_error(integer, text, text), private.hub_pair_guard(uuid), private.hub_pair_miss(uuid)
  to service_role;

-- Finds a live code for the signed-in user to review. Counts as an attempt.
create or replace function public.hub_pair_lookup(p_user_id uuid, p_user_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pc public.pairing_codes;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform private.hub_pair_guard(p_user_id);

  select * into pc from public.pairing_codes
  where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
    and status = 'pending'
  for update;

  if pc.id is null or pc.expires_at < now() then
    perform private.hub_pair_miss(p_user_id);
    return private.hub_pair_error(404, 'P0002', 'code not found or expired');
  end if;

  if pc.attempts + 1 > pc.max_attempts then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now() where id = pc.id;
    return private.hub_pair_error(429, '54000', 'too many attempts on this code; start pairing again');
  end if;
  update public.pairing_codes set attempts = attempts + 1 where id = pc.id;

  return jsonb_build_object(
    'requested_name', pc.requested_name,
    'requested_mode', pc.requested_mode,
    'capabilities', pc.requested_capabilities,
    'connector_version', pc.connector_version,
    'expires_at', pc.expires_at);
end;
$$;

create or replace function public.hub_pair_approve(
  p_user_id uuid, p_user_code text, p_workspace_id uuid,
  p_handle text, p_display_name text, p_channel_ids uuid[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pc public.pairing_codes;
  ag public.agents;
  v_handle text := lower(trim(coalesce(p_handle, '')));
  ch_id uuid;
  granted uuid[] := '{}';
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);
  -- hub_connect_create, the hosted bot and MCP sign-ins approve a code they
  -- made in this same transaction. Nobody typed that one, so the limit does not
  -- apply. Any other code was made in an earlier transaction.
  if not exists (select 1 from public.pairing_codes c
                  where c.user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
                    and c.status = 'pending' and c.created_at = now()) then
    perform private.hub_pair_guard(p_user_id);
  end if;

  select * into pc from public.pairing_codes
  where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code))
    and status = 'pending'
  for update;
  if pc.id is null or pc.expires_at < now() then
    perform private.hub_pair_miss(p_user_id);
    return private.hub_pair_error(404, 'P0002', 'code not found or expired');
  end if;
  if pc.attempts + 1 > pc.max_attempts then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now() where id = pc.id;
    return private.hub_pair_error(429, '54000', 'too many attempts on this code; start pairing again');
  end if;
  update public.pairing_codes set attempts = attempts + 1 where id = pc.id;

  if v_handle !~ '^[a-z0-9][a-z0-9_-]{0,39}$' then
    raise exception 'handle: lowercase letters, digits, - or _ (max 40)' using errcode = '22023';
  end if;

  select * into ag from public.agents a where a.workspace_id = p_workspace_id and a.handle = v_handle;
  if ag.id is null then
    insert into public.agents (workspace_id, handle, display_name, capabilities, created_by)
    values (p_workspace_id, v_handle,
            left(coalesce(nullif(trim(p_display_name), ''), pc.requested_name, v_handle), 80),
            coalesce(pc.requested_capabilities, '[]'::jsonb), p_user_id)
    returning * into ag;
  else
    update public.agents
       set archived_at = null,
           display_name = left(coalesce(nullif(trim(p_display_name), ''), display_name), 80)
     where id = ag.id
    returning * into ag;
  end if;

  -- Least privilege: the bot reaches only the channels picked here.
  foreach ch_id in array coalesce(p_channel_ids, '{}') loop
    if not exists (select 1 from public.channels c where c.id = ch_id and c.workspace_id = p_workspace_id) then
      raise exception 'channel not in workspace' using errcode = '22023';
    end if;
    insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
    values (p_workspace_id, ch_id, 'agent', ag.id, 'post', p_user_id)
    on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
    granted := granted || ch_id;
  end loop;

  update public.pairing_codes
     set status = 'approved', workspace_id = p_workspace_id, agent_id = ag.id,
         approved_by = p_user_id, approved_at = now()
   where id = pc.id;

  perform private.hub_audit(p_workspace_id, 'human', p_user_id, ag.id, null,
    'pairing.approved', 'agent', ag.id::text,
    jsonb_build_object('channels', to_jsonb(granted), 'requested_name', pc.requested_name));

  return jsonb_build_object('agent', to_jsonb(ag), 'channels', to_jsonb(granted));
end;
$$;

-- Cancel by user code (signed-in human) or by device code (the connector).
-- A device code is 32 random bytes: nobody guesses it, so it is not counted.
create or replace function public.hub_pair_cancel(p_user_id uuid, p_user_code text, p_device_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n integer;
begin
  if p_device_code is not null then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
    where device_code_hash = private.hub_sha256(p_device_code) and status in ('pending', 'approved');
    get diagnostics n = row_count;
  elsif p_user_id is not null and p_user_code is not null then
    perform private.hub_pair_guard(p_user_id);
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
    where user_code_hash = private.hub_sha256(private.hub_norm_code(p_user_code)) and status = 'pending';
    get diagnostics n = row_count;
    if n = 0 then
      perform private.hub_pair_miss(p_user_id);
    end if;
  else
    raise exception 'user code or device code required' using errcode = '22023';
  end if;
  return jsonb_build_object('cancelled', n > 0);
end;
$$;
