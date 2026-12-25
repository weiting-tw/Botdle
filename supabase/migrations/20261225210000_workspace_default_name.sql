-- A new workspace is named after who makes it, in the language of their page:
-- 「小美的工作區」, "Mei's workspace". The name is one they chose for themselves in
-- a workspace they are in, never anything from their e-mail address or sign-in:
-- members do not see each other's. Workspaces that are there keep their names.
--
-- Dropped and made again, not replaced: with another parameter there would be two
-- functions, and a call with p_user_id alone (the api function from before this,
-- private.mcp_workspace) would be ambiguous.
drop function public.hub_own_workspace(uuid);
drop function public.hub_bootstrap(uuid);

-- The person's own workspace, made if they have none. The trigger
-- workspaces_need_invite still asks for a code. p_lang: 'zh-Hant', anything
-- else is English.
create function public.hub_own_workspace(p_user_id uuid, p_lang text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
  general_id uuid;
  own_name text;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.bootstrap.' || p_user_id::text));
  select * into ws from public.workspaces w where w.owner_id = p_user_id order by w.created_at limit 1;
  if ws.id is null then
    select m.display_name into own_name from public.workspace_members m
     where m.user_id = p_user_id and m.display_name is not null
     order by m.created_at desc, m.workspace_id limit 1;
    insert into public.workspaces (name, owner_id)
    values (case when p_lang = 'zh-Hant' then coalesce(own_name || '的工作區', '我的工作區')
                 else coalesce(own_name || '''s workspace', 'My workspace') end, p_user_id)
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

-- As before: any workspace the person is in, their own first; else a new one.
create function public.hub_bootstrap(p_user_id uuid, p_lang text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ws public.workspaces;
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
    return public.hub_own_workspace(p_user_id, p_lang);
  end if;
  return jsonb_build_object('workspace', to_jsonb(ws));
end;
$$;

revoke all on function public.hub_own_workspace(uuid, text), public.hub_bootstrap(uuid, text) from public, anon, authenticated;
grant execute on function public.hub_own_workspace(uuid, text), public.hub_bootstrap(uuid, text) to service_role;
