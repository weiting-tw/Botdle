-- Names that people can change: their own in a workspace, and their bots'.
--
-- 1. workspace_members.display_name: what a person is called in this workspace.
--    Only they set it (hub_set_member_name). Without one they are shown by their
--    role, as before.
-- 2. hub_rename_agent changes a bot's display name. Its @handle stays, so
--    mentions in old messages, pairing and saved profiles keep working. The
--    direct UPDATE grant is taken back: it checked nothing and left no trace.
-- 3. Bots are told a person's name together with the role, "Ann（owner）", so a
--    name can never pass for a role.

-- ---------------------------------------------------------------------------
-- 1. What a name may be
-- ---------------------------------------------------------------------------
-- One line, without control, zero-width and direction-changing characters. Null
-- when nothing is left. (The joiners stay: emoji and some scripts need them.)
create function private.clean_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(regexp_replace(coalesce(p_name, ''),
    '[\u200b\u200e\u200f\u061c\u202a-\u202e\u2060-\u2069\ufeff]', '', 'g'),
    '[\s\u0001-\u001f\u007f-\u00a0]+', ' ', 'g')), '');
$$;

-- What two names are compared by: "@Claude-Test" and "claude test" are the same.
create function private.name_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(regexp_replace(normalize(coalesce(p_name, ''), NFKC), '[\s@_.\u00b7\u200c\u200d-]+', '', 'g'));
$$;

-- Raises when the person or the bot (whichever id is given) can't take this name
-- in the workspace. The caller has locked the workspace, so that two people
-- can't take one name at the same time.
create function private.check_name(p_workspace_id uuid, p_name text, p_max integer, p_user_id uuid, p_agent_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  k text := private.name_key(p_name);
begin
  if k = '' or char_length(p_name) > p_max then
    raise exception 'a name takes 1 to % characters', p_max using errcode = '22023';
  end if;
  -- Words that Botdle itself uses for people, also in brackets after a name.
  if k in ('owner', 'admin', 'member', 'formermember', 'system', 'human', 'agent', 'bot', 'botdle', 'all', 'everyone', 'you',
           '擁有者', '管理員', '成員', '系統', '你')
     or normalize(p_name, NFKC) ~* '[(\[{<【〔「]\s*(owner|admin|member|former member|system|擁有者|管理員|成員|系統)' then
    raise exception 'this name is kept for Botdle itself' using errcode = '22023';
  end if;
  if exists (select 1 from public.workspace_members m
              where m.workspace_id = p_workspace_id and m.user_id is distinct from p_user_id
                and private.name_key(m.display_name) = k)
     or exists (select 1 from public.agents a
                 where a.workspace_id = p_workspace_id and a.id is distinct from p_agent_id and a.deleted_at is null
                   and k in (private.name_key(a.display_name), private.name_key(a.handle))) then
    raise exception 'this name is taken in the workspace' using errcode = '55000';
  end if;
end;
$$;
revoke all on function private.clean_name(text), private.name_key(text),
  private.check_name(uuid, text, integer, uuid, uuid) from public, anon, authenticated;
grant execute on function private.clean_name(text), private.name_key(text),
  private.check_name(uuid, text, integer, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 2. A person's own name
-- ---------------------------------------------------------------------------
alter table public.workspace_members
  add column display_name text check (char_length(display_name) between 1 and 40);

-- Members can read it with the rest of the row and have no UPDATE grant. INSERT
-- is granted on the whole table (an admin adds a person): it starts without one.
create policy workspace_members_insert_no_name on public.workspace_members
  as restrictive for insert to authenticated with check (display_name is null);

-- An empty name takes it away.
create function public.hub_set_member_name(p_user_id uuid, p_workspace_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old text;
  new_ text := private.clean_name(p_name);
begin
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  select m.display_name into old from public.workspace_members m
   where m.workspace_id = p_workspace_id and m.user_id = p_user_id;
  if not found then
    raise exception 'you are not in this workspace' using errcode = '42501';
  end if;
  if new_ is distinct from old then
    if new_ is not null then
      perform private.check_name(p_workspace_id, new_, 40, p_user_id, null);
    end if;
    update public.workspace_members set display_name = new_
     where workspace_id = p_workspace_id and user_id = p_user_id;
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'member.renamed', 'user', p_user_id::text, jsonb_build_object('from', old, 'to', new_));
  end if;
  return jsonb_build_object('user_id', p_user_id, 'display_name', new_);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. A bot's display name
-- ---------------------------------------------------------------------------
revoke update (display_name) on public.agents from authenticated;

-- For the bot's owner, and for a workspace owner or admin.
create function public.hub_rename_agent(p_user_id uuid, p_agent_id uuid, p_name text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  new_ text := private.clean_name(p_name);
begin
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  perform 1 from public.workspaces w where w.id = a.workspace_id for no key update;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  if new_ is distinct from a.display_name then
    perform private.check_name(a.workspace_id, new_, 80, null, a.id);
    update public.agents set display_name = new_ where id = a.id;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.renamed', 'agent', a.id::text, jsonb_build_object('from', a.display_name, 'to', new_));
  end if;
  return jsonb_build_object('agent_id', a.id, 'handle', a.handle, 'display_name', new_);
end;
$$;

revoke all on function public.hub_set_member_name(uuid, uuid, text), public.hub_rename_agent(uuid, uuid, text)
from public, anon, authenticated;
grant execute on function public.hub_set_member_name(uuid, uuid, text), public.hub_rename_agent(uuid, uuid, text)
to service_role;

-- ---------------------------------------------------------------------------
-- 4. What bots are told
-- ---------------------------------------------------------------------------
-- As in 20261222013355, plus the person's name. `display_name` is what connectors
-- and the `mcp` function print, so it has both; without a name it is the role alone.
create or replace function private.hub_sender(
  p_workspace_id uuid, p_kind public.sender_kind, p_user_id uuid,
  p_agent_handle text, p_agent_display_name text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_kind = 'human' then
    jsonb_build_object(
      'kind', p_kind, 'agent_handle', null,
      'display_name', case when wm.role is null then 'former member'
                           when wm.display_name is null then wm.role::text
                           else wm.display_name || '（' || wm.role || '）' end,
      'name', wm.display_name,
      'user_id', p_user_id,
      'role', wm.role)
  else
    jsonb_build_object('kind', p_kind, 'agent_handle', p_agent_handle, 'display_name', p_agent_display_name)
  end
  from (select 1) one
  left join public.workspace_members wm
    on p_kind = 'human' and wm.workspace_id = p_workspace_id and wm.user_id = p_user_id;
$$;
