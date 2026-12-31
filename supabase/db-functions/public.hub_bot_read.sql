CREATE OR REPLACE FUNCTION public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer, p_thread_root_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  -- A thread: the message it hangs from and the latest 7, when no number is given.
  lim integer := least(greatest(coalesce(p_limit, case when p_thread_root_id is null then 20 else 8 end), 1), 50);
begin
  if not exists (select 1 from public.channel_members m
                 where m.channel_id = p_channel_id and m.agent_id = c.agent_id and m.kind = 'agent') then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  elsif exists (select 1 from public.channels ch where ch.id = p_channel_id and ch.e2e) then
    raise exception 'e2e_not_here: this channel is end-to-end encrypted, the server cannot read it' using errcode = '55000';
  end if;
  perform private.channel_not_archived(p_channel_id);
  if p_thread_root_id is not null and not exists (
    select 1 from public.messages t where t.channel_id = p_channel_id and t.id = p_thread_root_id and t.thread_root_id is null) then
    raise exception 'no such thread in that channel' using errcode = 'P0002';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'created_at', r.created_at, 'hop', r.hop,
             'from', coalesce('@' || a.handle, case when r.sender_kind = 'human' then 'owner' else r.sender_kind::text end),
             'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id, a.handle, a.display_name),
             'text', private.message_text(r.m), 'reactions', private.reactions_on(r.id))
             || case when r.task_listed is false then '{"task_listed": false}' else '{}' end::jsonb order by r.created_at), '[]'::jsonb)
          from (select x.* from (select msg as m, msg.* from public.messages msg
                where p_thread_root_id is null and msg.channel_id = p_channel_id and msg.thread_root_id is null and msg.sender_kind <> 'system'
                order by msg.created_at desc limit lim) x
                union all
                select msg as m, msg.* from public.messages msg where msg.channel_id = p_channel_id and msg.id = p_thread_root_id
                union all
                select x.* from (select msg as m, msg.* from public.messages msg
                where msg.channel_id = p_channel_id and msg.thread_root_id = p_thread_root_id and msg.sender_kind <> 'system'
                order by msg.created_at desc limit lim - 1) x) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;
