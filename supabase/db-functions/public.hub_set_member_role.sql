CREATE OR REPLACE FUNCTION public.hub_set_member_role(p_user_id uuid, p_workspace_id uuid, p_member_id uuid, p_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  old_role public.workspace_role;
begin
  old_role := private.member_to_manage(p_user_id, p_workspace_id, p_member_id, false);
  -- One owner per workspace (workspace_members_one_owner_idx): nobody is made owner here.
  if p_role is null or p_role not in ('admin', 'member') then
    raise exception 'role must be admin or member' using errcode = '22023';
  end if;
  if p_role = 'admin' and old_role <> 'admin' and not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'only an owner can make someone an admin' using errcode = '42501';
  end if;
  if old_role::text <> p_role then
    update public.workspace_members set role = p_role::public.workspace_role
     where workspace_id = p_workspace_id and user_id = p_member_id;
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'member.role_changed', 'user', p_member_id::text,
      jsonb_build_object('from', old_role, 'to', p_role));
  end if;
  return jsonb_build_object('user_id', p_member_id, 'role', p_role, 'previous_role', old_role);
end;
$function$;
