CREATE OR REPLACE FUNCTION public.hub_pair_approve(p_user_id uuid, p_user_code text, p_workspace_id uuid, p_handle text, p_display_name text, p_channel_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  elsif private.bot_owner(ag.id) is distinct from p_user_id then
    raise exception 'bot_taken: @% belongs to someone else in this workspace; pick another handle', v_handle using errcode = '55000';
  else
    -- Who takes over the bot of someone who left keeps it, also when they return.
    update public.agents
       set archived_at = null, created_by = p_user_id,
           audience = case when created_by is distinct from p_user_id then 'owner' else audience end,
           display_name = left(coalesce(nullif(trim(p_display_name), ''), display_name), 80)
     where id = ag.id
    returning * into ag;
  end if;

  -- Least privilege: the bot reaches only the channels picked here.
  foreach ch_id in array coalesce(p_channel_ids, '{}') loop
    if not exists (select 1 from public.channels c where c.id = ch_id and c.workspace_id = p_workspace_id and c.kind = 'channel') then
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
$function$;
