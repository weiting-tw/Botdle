-- Hosted echo bot: a built-in test bot that runs inside the database, so
-- Botdle works with no machine running a connector. It is a normal paired
-- connector (device flow, hashed credential, same polling contract); its
-- token lives in Supabase Vault and pg_cron drives it every 5 seconds.

create table private.hosted_connectors (
  connector_id uuid primary key references public.connectors (id) on delete cascade,
  kind text not null check (kind in ('echo')),
  secret_id uuid not null,
  created_at timestamptz not null default now()
);
alter table private.hosted_connectors enable row level security;
revoke all on private.hosted_connectors from public, anon, authenticated;

-- Pair (or reuse) the hosted echo bot @echo in a workspace and let it into
-- the given channels.
create function private.hosted_echo_add(p_user_id uuid, p_workspace_id uuid, p_channel_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing uuid;
  ps jsonb;
  tk jsonb;
  ch uuid;
  agent_id uuid;
  sid uuid;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);

  select c.id, c.agent_id into existing, agent_id
  from private.hosted_connectors h
  join public.connectors c on c.id = h.connector_id
  where c.workspace_id = p_workspace_id and c.status <> 'revoked' and h.kind = 'echo'
  limit 1;

  if existing is not null then
    foreach ch in array coalesce(p_channel_ids, '{}') loop
      if exists (select 1 from public.channels x where x.id = ch and x.workspace_id = p_workspace_id) then
        insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
        values (p_workspace_id, ch, 'agent', agent_id, 'post', p_user_id)
        on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
      end if;
    end loop;
    return jsonb_build_object('connector_id', existing, 'agent_id', agent_id, 'created', false);
  end if;

  ps := public.hub_pair_start('Echo Bot（內建）', 'polling', '["echo", "hosted"]', 'hosted-echo/1');
  perform public.hub_pair_approve(p_user_id, ps->>'user_code', p_workspace_id, 'echo', 'Echo Bot（內建）',
                                  coalesce(p_channel_ids, '{}'));
  tk := public.hub_pair_token(ps->>'device_code');
  sid := vault.create_secret(tk->>'token', 'botdle_hosted_' || (tk->>'connector_id'),
                             'Botdle hosted echo connector token');
  insert into private.hosted_connectors (connector_id, kind, secret_id)
  values ((tk->>'connector_id')::uuid, 'echo', sid);
  perform public.hub_register(tk->>'token', 'hosted-echo/1', '["echo", "hosted"]', false, false);

  return jsonb_build_object('connector_id', tk->>'connector_id', 'agent_id', tk->'agent'->>'id', 'created', true);
end;
$$;

-- One pass of every hosted connector, through the same connector contract
-- (poll with lease, ACK, accepted, processing, idempotent reply).
create function private.hosted_echo_run()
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
  n integer := 0;
begin
  for h in
    select hc.connector_id, hc.secret_id, c.last_heartbeat_at
    from private.hosted_connectors hc
    join public.connectors c on c.id = hc.connector_id
    where c.status <> 'revoked'
  loop
    select s.decrypted_secret into tok from vault.decrypted_secrets s where s.id = h.secret_id;
    if tok is null then
      continue;
    end if;

    if not exists (
      select 1 from public.delivery_events d
      where d.connector_id = h.connector_id and d.state = 'dispatched' and d.attempt < 6
        and (d.leased_until is null or d.leased_until < now())
        and (d.next_attempt_at is null or d.next_attempt_at <= now())
    ) then
      if h.last_heartbeat_at is null or h.last_heartbeat_at < now() - interval '60 seconds' then
        perform public.hub_heartbeat(tok, 'idle', null);
      end if;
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
        who := coalesce(ev->'message'->'sender'->>'display_name', ev->'message'->'sender'->>'kind');
        perform public.hub_send_message(tok, null,
          left(format('echo（內建 bot 收到 %s 在 #%s 的訊息，第 %s 次投遞，hop %s）：%s',
                      who, ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop',
                      ev->'message'->>'body'), 32000),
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

revoke all on function private.hosted_echo_add(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function private.hosted_echo_run() from public, anon, authenticated;
grant execute on function private.hosted_echo_add(uuid, uuid, uuid[]) to service_role;

-- Owner action (via the api function): add the hosted echo bot to channels.
create function public.hub_enable_hosted_echo(p_user_id uuid, p_workspace_id uuid, p_channel_ids uuid[])
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.hosted_echo_add(p_user_id, p_workspace_id, p_channel_ids);
$$;
revoke all on function public.hub_enable_hosted_echo(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.hub_enable_hosted_echo(uuid, uuid, uuid[]) to service_role;

-- A new workspace starts with the hosted echo bot in #general, so the first
-- @echo works right after sign-in.
create or replace function public.hub_bootstrap(p_user_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  ws public.workspaces;
  general_id uuid;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));

  select w.* into ws
  from public.workspaces w
  join public.workspace_members m on m.workspace_id = w.id and m.user_id = p_user_id
  order by (m.role = 'owner') desc, w.created_at
  limit 1;

  if ws.id is null then
    insert into public.workspaces (name, owner_id)
    values ('My Botdle', p_user_id)
    returning * into ws;
    insert into public.channels (workspace_id, name, topic, created_by)
    values (ws.id, 'general', 'Default channel', p_user_id)
    returning id into general_id;
    perform private.hub_audit(ws.id, 'human', p_user_id, null, null,
      'workspace.bootstrapped', 'workspace', ws.id::text, '{}'::jsonb);
    perform private.hosted_echo_add(p_user_id, ws.id, array[general_id]);
  end if;

  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

select cron.schedule('botdle-hosted-echo', '5 seconds', $$select private.hosted_echo_run()$$);
