CREATE OR REPLACE FUNCTION private.person_in_channel(p_user_id uuid, p_channel_id uuid, p_post boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = p_user_id
    where c.id = p_channel_id
      and (c.archived_at is null or not p_post)
      and (c.kind = 'channel' or not p_post or exists (
        select 1 from public.channel_members o
        where o.channel_id = c.id and o.kind = 'human' and o.user_id <> p_user_id))
      and ((c.kind = 'channel' and private.has_workspace_role(p_user_id, c.workspace_id, 'admin'))
           or (private.has_workspace_role(p_user_id, c.workspace_id, 'member')
               and (cm.permission in ('post', 'task', 'admin')
                    or (cm.permission is not null and not p_post)))));
$function$;
