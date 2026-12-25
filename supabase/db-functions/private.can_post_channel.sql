CREATE OR REPLACE FUNCTION private.can_post_channel(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and c.archived_at is null
      and (
        private.role_at_least(m.role, 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
            and cm.permission in ('post', 'task', 'admin')
        )
        or (
          c.visibility = 'public'
          and not exists (
            select 1 from public.channel_members cm
            where cm.channel_id = c.id
              and cm.kind = 'human'
              and cm.user_id = m.user_id
              and cm.permission = 'read'
          )
        )
      )
  );
$function$;
