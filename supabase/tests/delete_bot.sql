-- Checks for 20261222041058_delete_bot.sql. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Raises on the first failing check.
begin;
do $$
declare
  u uuid := gen_random_uuid();   -- owner of ws
  v uuid := gen_random_uuid();   -- owner of another workspace, member of ws
  ws uuid; ws2 uuid; gen uuid;
  r jsonb; t jsonb; d jsonb;
  idle uuid; live uuid; conn uuid; newer uuid;
  msg uuid; mentions uuid[];
  failed boolean;
begin
  insert into auth.users (id, email, aud, role) values
    (u, 'delete-owner@example.test', 'authenticated', 'authenticated'),
    (v, 'delete-other@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  ws2 := (public.hub_bootstrap(v)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';

  -- A bot that never connected: created with a connect code nobody used.
  r := public.hub_connect_create(u, ws, 'never-on', 'Never On', array[gen], '[]'::jsonb);
  select id into idle from public.agents where workspace_id = ws and handle = 'never-on';

  -- 1. Someone from another workspace cannot delete it (42501 = HTTP 403),
  --    not as an outsider and not as a plain member of this workspace.
  failed := false;
  begin perform public.hub_delete_agent(v, idle);
  exception when sqlstate '42501' then failed := true; end;
  assert failed, 'outsider must get 42501';
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, v, 'member');
  failed := false;
  begin perform public.hub_delete_agent(v, idle);
  exception when sqlstate '42501' then failed := true; end;
  assert failed, 'plain member must get 42501';
  failed := false;
  begin perform public.hub_delete_agent(u, gen_random_uuid());
  exception when sqlstate 'P0002' then failed := true; end;
  assert failed, 'unknown bot: P0002 (HTTP 404)';

  -- 2. The owner deletes it: code cancelled, out of #general, handle freed.
  d := public.hub_delete_agent(u, idle);
  assert d->>'handle' = 'never-on' and (d->>'cancelled_codes')::int = 1 and (d->>'left_channels')::int = 1,
         'delete result: ' || d;
  assert (select deleted_at is not null and archived_at is not null and deleted_by = u
                 and deleted_handle = 'never-on' and handle like 'deleted-%'
            from public.agents where id = idle), 'row marked deleted';
  assert not exists (select 1 from public.channel_members where agent_id = idle), 'left every channel';
  assert public.hub_pair_token(r->>'connect_code')->>'status' = 'cancelled', 'its connect code no longer works';
  assert (public.hub_delete_agent(u, idle)->>'already_deleted')::boolean, 'second delete is a no-op';
  assert exists (select 1 from public.audit_log where action = 'agent.deleted' and target_id = idle::text),
         'audited';

  -- 3. The name is free again: a new bot with it is a new row.
  perform public.hub_connect_create(u, ws, 'never-on', null, array[gen], '[]'::jsonb);
  select id into newer from public.agents where workspace_id = ws and handle = 'never-on';
  assert newer is not null and newer <> idle, 'new bot with the old handle is a new row';

  -- 4. A connected bot is refused (55000 = HTTP 409) and nothing changes.
  r := public.hub_connect_create(u, ws, 'talker', 'Talker', array[gen], '[]'::jsonb);
  t := public.hub_pair_token(r->>'connect_code');
  conn := (t->>'connector_id')::uuid;
  select agent_id into live from public.connectors where id = conn;
  msg := (public.hub_send_message(t->>'token', gen, 'hello from talker', null, null, null)->>'message_id')::uuid;
  assert msg is not null, 'bot sent a message';
  failed := false;
  begin perform public.hub_delete_agent(u, live);
  exception when sqlstate '55000' then failed := sqlerrm like '%still connected%'; end;
  assert failed, 'connected bot must be refused';
  assert (select deleted_at is null and handle = 'talker' from public.agents where id = live), 'untouched';
  assert exists (select 1 from public.channel_members where agent_id = live), 'still in #general';

  -- 5. After revoke it can be deleted; its message stays, still pointing at it.
  perform public.hub_revoke_connector(u, conn, 'test');
  d := public.hub_delete_agent(u, live);
  assert d->>'handle' = 'talker', 'revoked bot deleted: ' || d;
  assert (select sender_agent_id = live from public.messages where id = msg), 'message keeps its sender';
  assert exists (select 1 from public.delivery_events where agent_id = live)
      or not exists (select 1 from public.delivery_events where message_id = msg), 'delivery history kept';

  -- 6. @old-handle no longer reaches the deleted bot.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (ws, gen, 'human', u, '@talker are you there?')
  returning mentioned_agent_ids into mentions;
  assert not (live = any(mentions)), 'deleted bot is not mentioned';

  -- 7. Signed-in users cannot hard-delete bots or bring a deleted one back.
  assert not has_table_privilege('authenticated', 'public.agents', 'DELETE'), 'no direct DELETE';
  failed := false;
  begin update public.agents set archived_at = null where id = live;
  exception when check_violation then failed := true; end;
  assert failed, 'un-archiving a deleted bot breaks the check';

  -- 8. Nothing in the other workspace was touched.
  assert not exists (select 1 from public.agents where workspace_id = ws2 and deleted_at is not null),
         'other workspace untouched';
  raise notice 'delete_bot: all checks passed';
end $$;
rollback;
