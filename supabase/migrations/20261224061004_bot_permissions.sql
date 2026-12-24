-- What a bot may do inside Botdle, checked here and not by asking its model.
--
-- Three actions, all of them things only the hub can do for a bot:
--   wake_bots     its @mentions wake other bots
--   create_tasks  it gives tasks (task_request) to other bots
--   attach_files  it sends files
-- Two layers take them away, each on its own: the bot's owner, for every
-- channel, and an owner or admin of the workspace, for every channel or for one.
-- An action is allowed only while neither layer has taken it away. Text never
-- counts: not a topic, not a task, not what a member writes.
--
-- Only what is taken away is stored, so without rows everything is as before.
-- Nothing is cached: every message reads the rows, and waits for a change that is
-- being made. Replying, reading, reporting a state, and all that people do to a
-- bot (revoke, disconnect, human-only, reassign, pause) are not asked about here.

alter type public.reason_code add value if not exists 'bot_permission';

create table public.bot_permission_blocks (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  agent_id uuid not null,
  channel_id uuid, -- null: in every channel
  layer text not null check (layer in ('bot_owner', 'workspace')),
  action text not null check (action in ('wake_bots', 'create_tasks', 'attach_files')),
  set_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint bot_permission_blocks_layer_channel check (layer = 'workspace' or channel_id is null),
  constraint bot_permission_blocks_once unique nulls not distinct (agent_id, channel_id, layer, action),
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index bot_permission_blocks_agent_idx on public.bot_permission_blocks (workspace_id, agent_id);
create index bot_permission_blocks_channel_idx on public.bot_permission_blocks (workspace_id, channel_id);
create index bot_permission_blocks_set_by_idx on public.bot_permission_blocks (set_by);

alter table public.bot_permission_blocks enable row level security;
revoke all on public.bot_permission_blocks from public, anon, authenticated;
grant select on public.bot_permission_blocks to authenticated;
grant select, insert, delete on public.bot_permission_blocks to service_role;
create policy bot_permission_blocks_select on public.bot_permission_blocks
  for select to authenticated
  using ((select private.is_workspace_member(workspace_id))
         and (channel_id is null or (select private.can_read_channel(channel_id))));
create policy no_oauth_clients on public.bot_permission_blocks
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- The person who added the bot, while they are in its workspace; else the
-- workspace's owner.
create or replace function private.bot_owner(p_agent_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(m.user_id, w.owner_id)
    from public.agents a
    join public.workspaces w on w.id = a.workspace_id
    left join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = a.created_by
   where a.id = p_agent_id;
$$;
revoke all on function private.bot_owner(uuid) from public, anon, authenticated;
grant execute on function private.bot_owner(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- The check
-- ---------------------------------------------------------------------------
-- Who took the action away from the bot in this channel, or null. A task that
-- wakes nobody would only run out of time, so a task needs wake_bots as well.
create function private.bot_denied_by(p_agent_id uuid, p_channel_id uuid, p_action text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select b.layer from public.bot_permission_blocks b
   where b.agent_id = p_agent_id and (b.channel_id is null or b.channel_id = p_channel_id)
     and b.action = any (case when p_action = 'create_tasks' then array['create_tasks', 'wake_bots'] else array[p_action] end)
   order by b.layer limit 1;
$$;
-- What bots are told, so that they don't promise what would be refused.
create function private.bot_permissions(p_agent_id uuid, p_channel_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_object_agg(x, private.bot_denied_by(p_agent_id, p_channel_id, x) is null)
    from unnest(array['wake_bots', 'create_tasks', 'attach_files']) x;
$$;
-- Raises when the action is not allowed. The lock makes this wait for a change
-- to the same bot (hub_set_bot_permission), and the other way round.
create function private.bot_require(p_agent_id uuid, p_channel_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  layer text;
begin
  perform 1 from public.agents where id = p_agent_id for share;
  layer := private.bot_denied_by(p_agent_id, p_channel_id, p_action);
  if layer is not null then
    raise exception 'bot_permission: this bot may not % here; % turned it off. Nothing was sent.',
      case p_action when 'create_tasks' then 'give tasks to other bots' when 'attach_files' then 'send files' else p_action end,
      case layer when 'bot_owner' then 'its owner' else 'an owner or admin of the workspace' end
      using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.bot_denied_by(uuid, uuid, text), private.bot_permissions(uuid, uuid), private.bot_require(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function private.bot_denied_by(uuid, uuid, text), private.bot_permissions(uuid, uuid), private.bot_require(uuid, uuid, text)
  to service_role;

-- On the table, so that it holds whichever function writes the message.
create function private.messages_bot_permission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type = 'task_request' then
    perform private.bot_require(new.sender_agent_id, new.channel_id, 'create_tasks');
  end if;
  if jsonb_array_length(new.attachments) > 0 then
    perform private.bot_require(new.sender_agent_id, new.channel_id, 'attach_files');
  end if;
  -- For the check in messages_dispatch, which must not raise: the message is
  -- posted either way.
  perform 1 from public.agents where id = new.sender_agent_id for share;
  return new;
end;
$$;
revoke all on function private.messages_bot_permission() from public, anon, authenticated;
create trigger messages_a_bot_permission
  before insert on public.messages
  for each row when (new.sender_kind = 'agent')
  execute function private.messages_bot_permission();

-- ---------------------------------------------------------------------------
-- Changing it
-- ---------------------------------------------------------------------------
-- One action of one layer. Each layer is changed only by its own people, and
-- giving an action back there does not touch what the other layer took away.
create function public.hub_set_bot_permission(
  p_user_id uuid, p_agent_id uuid, p_layer text, p_channel_id uuid, p_action text, p_allowed boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  n integer;
begin
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_layer = 'bot_owner' then
    if p_user_id is distinct from private.bot_owner(a.id) then
      raise exception 'only the owner of the bot can change this' using errcode = '42501';
    end if;
    if p_channel_id is not null then
      raise exception 'the bot''s owner sets it for every channel' using errcode = '22023';
    end if;
  elsif p_layer = 'workspace' then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
    if p_channel_id is not null and not exists (
      select 1 from public.channels c where c.id = p_channel_id and c.workspace_id = a.workspace_id) then
      raise exception 'channel not found' using errcode = 'P0002';
    end if;
  else
    raise exception 'layer must be bot_owner or workspace' using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('wake_bots', 'create_tasks', 'attach_files') then
    raise exception 'action must be wake_bots, create_tasks or attach_files' using errcode = '22023';
  end if;
  if p_allowed is null then
    raise exception 'allowed must be true or false' using errcode = '22023';
  end if;

  if p_allowed then
    delete from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action and b.channel_id is not distinct from p_channel_id;
  else
    insert into public.bot_permission_blocks (workspace_id, agent_id, channel_id, layer, action, set_by)
    values (a.workspace_id, a.id, p_channel_id, p_layer, p_action, p_user_id)
    on conflict on constraint bot_permission_blocks_once do nothing;
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.permission_changed', 'agent', a.id::text,
      jsonb_build_object('layer', p_layer, 'channel_id', p_channel_id, 'action', p_action, 'allowed', p_allowed));
  end if;
  return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'channel_id', p_channel_id, 'action', p_action,
                            'allowed', p_allowed, 'changed', n > 0);
end;
$$;
revoke all on function public.hub_set_bot_permission(uuid, uuid, text, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.hub_set_bot_permission(uuid, uuid, text, uuid, text, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Where the hub asks, and where it tells the bot
-- ---------------------------------------------------------------------------
-- Edits the functions as they are now, as in 20261222065831_bot_join_notices:
-- a full copy here would undo what other changes added. It stops with an error
-- if a line it looks for is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      -- As with the hop limit: the message is posted, and says who was not woken.
      ('private.messages_dispatch()'::regprocedure,
       $a$    blocked := 'budget_exceeded';
  end if;$a$,
       $b$    blocked := 'budget_exceeded';
  end if;
  if blocked is null and new.sender_kind = 'agent'
     and private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots') is not null then
    blocked := 'bot_permission';
  end if;$b$),
      ('private.messages_dispatch()'::regprocedure,
       $a$'hop', new.hop, 'hop_limit', ch.hop_limit));$a$,
       $b$'hop', new.hop, 'hop_limit', ch.hop_limit)
        || case when blocked = 'bot_permission' then jsonb_build_object(
             'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots')) else '{}'::jsonb end);$b$),
      -- Before the upload, not only when the message is written.
      ('public.hub_attachment_slot(text, uuid, bigint, text, text, bigint)'::regprocedure,
       $a$  return private.attachment_slot(c.workspace_id,$a$,
       $b$  perform private.bot_require(c.agent_id, ch_id, 'attach_files');
  return private.attachment_slot(c.workspace_id,$b$),
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       $a$'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name)$a$,
       $b$'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name,
             'permissions', private.bot_permissions(ya.id, ch.id))$b$),
      ('public.hub_bot_channels(text)'::regprocedure,
       $a$'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit,$a$,
       $b$'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit,
        'permissions', private.bot_permissions(me.id, ch.id),$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot add the bot permissions', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
