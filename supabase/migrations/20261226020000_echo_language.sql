-- The built-in @echo in the language of who writes to it. A message is stored once
-- and read by people of both languages, so its answer follows the message: with
-- Chinese characters in it Chinese, otherwise English. Its name is the same in
-- both; bots that are there keep theirs.
create or replace function private.hosted_echo_run()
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
  said text;
  sender jsonb;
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
        -- The message itself: the event's text may start with a line the hub wrote for bots.
        select private.message_text(m) into said from public.messages m where m.id = (ev->'message'->>'id')::uuid;
        sender := ev->'message'->'sender';
        who := coalesce(sender->>'display_name', sender->>'kind');
        perform public.hub_send_message(tok, null,
          left(case when said ~ '[\u3400-\u9fff]' then
                 format('echo（內建 bot 收到 %s 在 #%s 的訊息，第 %s 次投遞，hop %s）：%s',
                        who, ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop', replace(said, '@', '＠'))
               else
                 format('echo (the built-in bot got this from %s in #%s, delivery %s, hop %s): %s',
                        coalesce((sender->>'name') || ' (' || (sender->>'role') || ')', who),
                        ev->'channel'->>'name', ev->>'attempt', ev->'message'->>'hop', replace(said, '@', '＠'))
               end, 32000),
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

-- From supabase/db-functions/private.hosted_echo_add.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.hosted_echo_add(uuid,uuid,uuid[])'::regprocedure) is distinct from 'd94e7e1f2b53d916de5480eb389ff6c8' then
    raise exception 'private.hosted_echo_add is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION private.hosted_echo_add(p_user_id uuid, p_workspace_id uuid, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing uuid;
  ps jsonb;
  tk jsonb;
  ch uuid;
  v_agent_id uuid;
  sid uuid;
begin
  perform private.hub_require_admin(p_user_id, p_workspace_id);

  select c.id, c.agent_id into existing, v_agent_id
  from private.hosted_connectors h
  join public.connectors c on c.id = h.connector_id
  where c.workspace_id = p_workspace_id and c.status <> 'revoked' and h.kind = 'echo'
  limit 1;

  if existing is not null then
    foreach ch in array coalesce(p_channel_ids, '{}') loop
      if exists (select 1 from public.channels x where x.id = ch and x.workspace_id = p_workspace_id) then
        insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
        values (p_workspace_id, ch, 'agent', v_agent_id, 'post', p_user_id)
        on conflict (channel_id, agent_id) where kind = 'agent' do nothing;
      end if;
    end loop;
    return jsonb_build_object('connector_id', existing, 'agent_id', v_agent_id, 'created', false);
  end if;

  update public.agents a set created_by = p_user_id,
         audience = case when created_by is distinct from p_user_id then 'owner' else audience end -- hub_pair_approve would refuse another's
   where a.workspace_id = p_workspace_id and a.handle = 'echo'
     and exists (select 1 from public.connectors c join private.hosted_connectors h on h.connector_id = c.id
                  where c.agent_id = a.id)
     and not exists (select 1 from public.connectors c where c.agent_id = a.id and c.status <> 'revoked');
  ps := public.hub_pair_start('Echo Bot', 'polling', '["echo", "hosted"]', 'hosted-echo/1');
  perform public.hub_pair_approve(p_user_id, ps->>'user_code', p_workspace_id, 'echo', 'Echo Bot',
                                  coalesce(p_channel_ids, '{}'));
  tk := public.hub_pair_token(ps->>'device_code');
  sid := vault.create_secret(tk->>'token', 'botdle_hosted_' || (tk->>'connector_id'),
                             'Botdle hosted echo connector token');
  insert into private.hosted_connectors (connector_id, kind, secret_id)
  values ((tk->>'connector_id')::uuid, 'echo', sid);
  perform public.hub_register(tk->>'token', 'hosted-echo/1', '["echo", "hosted"]', false, false);

  return jsonb_build_object('connector_id', tk->>'connector_id', 'agent_id', tk->'agent'->>'id', 'created', true);
end;
$function$;

