-- Deleting a channel for good takes everyone's messages with it, so only a workspace
-- owner or admin may do it. Whoever only manages the channel, such as the member who
-- made it, still archives and restores it (hub_archive_channel stays as it is).
--
-- The function is as in 20261225090000_channel_archive, with one check more.
-- `create or replace` keeps its owner and grants: service_role only.

create or replace function public.hub_delete_channel(p_user_id uuid, p_channel_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
set statement_timeout = '120s'
as $$
declare
  ch public.channels;
  n_messages bigint;
  n_files bigint;
begin
  ch := private.channel_to_manage(p_user_id, p_channel_id);
  -- It takes everyone's messages: not for who only manages the channel, such as its creator.
  if not private.has_workspace_role(p_user_id, ch.workspace_id, 'admin') then
    raise exception 'workspace owner or admin required' using errcode = '42501';
  end if;
  perform private.channel_must_stay(ch);
  if p_name is distinct from ch.name then
    raise exception 'name_mismatch: the name given is not the name of this channel' using errcode = '22023';
  end if;

  -- First the events in flight. A poll or sweep holds one while it writes a log
  -- line, which needs the channel's row: a deadlock if that is locked already.
  perform 1 from public.delivery_events e
    where e.workspace_id = ch.workspace_id and e.channel_id = ch.id
      and e.state in ('dispatched', 'delivered', 'accepted', 'processing')
    order by e.id for update;
  -- The same with the tasks that hub_task_sweep and hub_reassign_task hold.
  perform 1 from public.task_assignments a
    where a.channel_id = ch.id and a.state in ('open', 'timeout')
    order by a.id for update;
  select count(*), coalesce(sum(jsonb_array_length(m.attachments)), 0) into n_messages, n_files
    from public.messages m where m.channel_id = ch.id;
  perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null, 'channel.deleted', 'channel', ch.id::text,
    jsonb_build_object('name', ch.name, 'visibility', ch.visibility, 'messages', n_messages, 'files', n_files,
                       'was_archived', ch.archived_at is not null, 'created_at', ch.created_at));
  delete from public.channels where id = ch.id;
  return jsonb_build_object('channel_id', ch.id, 'deleted', true, 'messages', n_messages, 'files', n_files);
end;
$$;
