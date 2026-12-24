-- A bot's built-in face that somebody put together from the parts the page draws.
--
-- agents.face: "head top ears eyes mouth plate", such as "3 two none 5 smile visor".
-- Null, as for every bot now: the page gives it its face by its handle. The parts
-- themselves are in web/faces.js, which draws nothing it doesn't know; here is only
-- what such a text looks like and who may set it. A picture is no part of this.

alter table public.agents
  add column face text check (face ~ '^[0-9]{1,2} [a-z]{1,10} [a-z]{1,10} [0-9]{1,2} [a-z]{1,10} [a-z]{1,10}$');

-- Signed-in users have no UPDATE grant on the new column, but INSERT is granted
-- on the table as a whole: a new row starts without one.
create policy agents_insert_no_face on public.agents
  as restrictive for insert to authenticated with check (face is null);

-- For the bot's owner, and for a workspace owner or admin, as its name
-- (hub_rename_agent). Null or an empty text gives it its own face back.
create function public.hub_set_agent_face(p_user_id uuid, p_agent_id uuid, p_face text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  new_ text := nullif(btrim(p_face), '');
begin
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  if new_ !~ '^[0-9]{1,2} [a-z]{1,10} [a-z]{1,10} [0-9]{1,2} [a-z]{1,10} [a-z]{1,10}$' then
    raise exception 'face must be six parts: head top ears eyes mouth plate' using errcode = '22023';
  end if;
  if new_ is distinct from a.face then
    update public.agents set face = new_ where id = a.id;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.face_changed', 'agent', a.id::text, jsonb_build_object('from', a.face, 'to', new_));
  end if;
  return jsonb_build_object('agent_id', a.id, 'handle', a.handle, 'face', new_);
end;
$$;
revoke all on function public.hub_set_agent_face(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.hub_set_agent_face(uuid, uuid, text) to service_role;
