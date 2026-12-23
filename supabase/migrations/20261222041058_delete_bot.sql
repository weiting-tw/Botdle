-- Delete a bot from a workspace.
--
-- Only a bot that is not connected can be deleted: every connector it ever had
-- is revoked, or it never had one (created, never connected). A connected bot
-- has to be revoked first, so a running agent never loses its bot under it.
--
-- The delete is soft, so history stays intact:
--   * the agents row stays (messages, delivery events, session mappings and the
--     audit log keep pointing at it); deleted_at / deleted_by mark it, and
--     archived_at is set too, so every place that already skips archived bots
--     (mention parsing, channel bot lists, the web Bots list) skips it;
--   * the handle is freed: the row gets handle deleted-<12 hex of its id> and
--     the old handle moves to deleted_handle, so a new bot can take the name
--     and nothing that looks bots up by handle (pairing, connect, OAuth MCP)
--     brings the deleted one back;
--   * its pending and approved pairing / connect codes are cancelled, before
--     the connector check, so a code being exchanged right now either finishes
--     first (and the delete is refused) or finds the code cancelled;
--   * it leaves every channel.
-- Messages it sent stay; the web shows them as from a deleted bot.
--
-- Signed-in users could also delete agents rows directly (grant + policy from
-- p0_rls). That hard delete would cascade away delivery history and blank the
-- sender of old messages, and it skipped the connected check, so it is taken
-- back: hub_delete_agent through the api function is the only way.

alter table public.agents
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users (id) on delete set null,
  add column deleted_handle text check (char_length(deleted_handle) <= 40),
  add constraint agents_deleted_is_archived
    check (deleted_at is null or (archived_at is not null and deleted_handle is not null));

create index agents_deleted_by_idx on public.agents (deleted_by);

revoke delete on public.agents from authenticated;
drop policy if exists agents_delete on public.agents;

create function public.hub_delete_agent(p_user_id uuid, p_agent_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  a public.agents;
  codes integer;
  live integer;
  left_channels integer;
  new_handle text;
begin
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, a.workspace_id);
  if a.deleted_at is not null then
    return jsonb_build_object('agent_id', a.id, 'handle', a.deleted_handle, 'already_deleted', true);
  end if;

  -- Codes first: this waits for an exchange in flight on the same code.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where agent_id = a.id and status in ('pending', 'approved');
  get diagnostics codes = row_count;

  perform 1 from public.connectors c where c.agent_id = a.id for update;
  select count(*) into live from public.connectors c
   where c.agent_id = a.id and c.status <> 'revoked';
  if live > 0 then
    raise exception 'bot @% is still connected; revoke its connection first', a.handle
      using errcode = '55000';
  end if;

  delete from public.channel_members where agent_id = a.id and kind = 'agent';
  get diagnostics left_channels = row_count;

  new_handle := 'deleted-' || left(replace(a.id::text, '-', ''), 12);
  update public.agents
     set handle = new_handle,
         deleted_handle = a.handle,
         deleted_at = now(),
         deleted_by = p_user_id,
         archived_at = coalesce(archived_at, now()),
         updated_at = now()
   where id = a.id;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.deleted', 'agent', a.id::text,
    jsonb_build_object('handle', a.handle, 'cancelled_codes', codes, 'left_channels', left_channels));

  return jsonb_build_object('agent_id', a.id, 'handle', a.handle,
    'cancelled_codes', codes, 'left_channels', left_channels);
end;
$function$;

revoke all on function public.hub_delete_agent(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hub_delete_agent(uuid, uuid) to service_role;
