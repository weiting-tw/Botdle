CREATE OR REPLACE FUNCTION private.plan_tell(p_user_id uuid, p_event text, p_gone uuid[], p_until timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         case p_event
           when 'plan_choose_bots' then '方案結束了，新的方案放不下全部的 bot。擁有者可以在「方案」選要留哪些。沒選的話，'
             || to_char(p_until at time zone 'Asia/Taipei', 'YYYY-MM-DD') || ' 起先建立的先留，這裡會留下：' || k.kept
           else '方案放不下全部的 bot，擁有者沒有選，所以先建立的先留，這裡留下：' || k.kept || '。其他的先暫停，擁有者可以在「方案」改' end,
         jsonb_strip_nulls(jsonb_build_object('event', p_event, 'owner_id', p_user_id, 'kept', k.kept, 'until', p_until))
    from public.workspaces w join public.channels ch on ch.workspace_id = w.id
   cross join lateral (
     select coalesce(string_agg('@' || b.handle, ' ' order by b.created_at, b.agent_id), '-') as kept
       from private.bots_with_units(p_user_id) b join public.agents a on a.id = b.agent_id
      where a.workspace_id = w.id and not b.agent_id = any (p_gone)) k
   where w.owner_id = p_user_id and ch.kind = 'channel' and ch.archived_at is null
   order by (select max(m.created_at) from public.messages m
              where m.channel_id = ch.id and m.sender_kind = 'human' and m.sender_user_id = p_user_id) desc nulls last, ch.created_at, ch.id
   limit 1;
$function$;
