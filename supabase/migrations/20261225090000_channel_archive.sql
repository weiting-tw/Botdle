-- Archiving a channel (can be undone) and deleting one for good.
--
-- An archived channel can still be read by whoever could read it, and nothing
-- else happens in it: people can't post, react or upload, and bots aren't woken,
-- can't post and no longer see it. Restoring it brings all of that back.
--
-- 1. channels gets archived_at, archived_by and is_default. The channel a
--    workspace starts with, and any called #general (where new MCP bots are
--    put), can be neither archived nor deleted; nor can the last one that is
--    not archived.
-- 2. hub_archive_channel / hub_delete_channel, called by the `api` function:
--    archiving for who manages the channel, deleting only for a workspace owner
--    or admin. Managers could delete the row directly: that left
--    no audit entry and took #general as well, so that right is taken back.
-- 3. Read-only for people, in the two checks that say who may post.
-- 4. Nothing for bots: a fourth reason beside channel_paused in every place that
--    asks for that one, and no reading either.
--
-- Deleting takes the channel's messages with it at once. Its files stay in
-- Storage until botdle-attachment-sweep finds them on no message and over 24
-- hours old. audit_log doesn't refer to channels, so its entries stay.

alter type public.reason_code add value if not exists 'channel_archived';

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
alter table public.channels
  add column archived_at timestamptz,
  add column archived_by uuid references auth.users (id) on delete set null,
  add column is_default boolean not null default false;
create index channels_archived_by_idx on public.channels (archived_by);

-- Made with its workspace: hub_bootstrap does both in one transaction, so a
-- #general that was renamed is still found. Nobody changed these channels, so
-- updated_at stays.
alter table public.channels disable trigger channels_set_updated_at;
update public.channels c
   set is_default = true
  from public.workspaces w
 where w.id = c.workspace_id and (c.name = 'general' or c.created_at = w.created_at);
alter table public.channels enable trigger channels_set_updated_at;

-- Whatever the client sends. Once a default channel, always one.
create function private.channel_is_default()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.is_default := new.name = 'general' or coalesce(old.is_default, false);
  return new;
end;
$$;
revoke all on function private.channel_is_default() from public, anon, authenticated;
create trigger channels_is_default
  before insert or update of name, is_default on public.channels
  for each row execute function private.channel_is_default();

-- Signed-in users have no UPDATE grant on the new columns, but INSERT is granted
-- on the table as a whole: a new channel starts open.
create policy channels_insert_not_archived on public.channels
  as restrictive for insert to authenticated with check (archived_at is null and archived_by is null);

revoke delete on public.channels from authenticated;
drop policy channels_delete on public.channels;

-- ---------------------------------------------------------------------------
-- 2. Archiving, restoring, deleting
-- ---------------------------------------------------------------------------
-- The channel, locked, for a person who manages it: as private.is_channel_manager,
-- which only answers for auth.uid(). Who can't even read it is told that there
-- is none. The workspace's lock makes role changes and other calls of this wait,
-- so that two people can't archive the last two channels at once.
create function private.channel_to_manage(p_user_id uuid, p_channel_id uuid)
returns public.channels
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
begin
  perform 1 from public.workspaces w
   where w.id = (select c.workspace_id from public.channels c where c.id = p_channel_id) for no key update;
  select * into ch from public.channels where id = p_channel_id for no key update;
  if ch.id is null or not private.person_in_channel(p_user_id, ch.id, false) then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
  if not private.has_workspace_role(p_user_id, ch.workspace_id, 'admin') and not exists (
    select 1 from public.channel_members cm
     where cm.channel_id = ch.id and cm.kind = 'human' and cm.user_id = p_user_id and cm.permission = 'admin') then
    raise exception 'only a workspace owner or admin, or an admin of the channel, can do this' using errcode = '42501';
  end if;
  return ch;
end;
$$;

create function private.channel_must_stay(ch public.channels)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if ch.is_default then
    raise exception 'default_channel: the workspace''s default channel cannot be archived or deleted' using errcode = '55000';
  end if;
  if ch.archived_at is null and not exists (
    select 1 from public.channels c
     where c.workspace_id = ch.workspace_id and c.id <> ch.id and c.archived_at is null) then
    raise exception 'last_channel: the workspace''s last channel that is not archived cannot be archived or deleted' using errcode = '55000';
  end if;
end;
$$;

create function public.hub_archive_channel(p_user_id uuid, p_channel_id uuid, p_archived boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
  n integer := 0;
begin
  if p_archived is null then
    raise exception 'archived must be true or false' using errcode = '22023';
  end if;
  ch := private.channel_to_manage(p_user_id, p_channel_id);
  if (ch.archived_at is not null) = p_archived then
    return jsonb_build_object('channel_id', ch.id, 'archived', p_archived, 'archived_at', ch.archived_at, 'changed', false);
  end if;
  if p_archived then
    perform private.channel_must_stay(ch);
  end if;

  update public.channels
     set archived_at = case when p_archived then now() end, archived_by = case when p_archived then p_user_id end
   where id = ch.id
  returning * into ch;
  if p_archived then
    n := private.channel_close_waiting(ch.id);
  end if;
  perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null,
    case when p_archived then 'channel.archived' else 'channel.restored' end, 'channel', ch.id::text,
    jsonb_build_object('name', ch.name) || case when p_archived then jsonb_build_object('failed_events', n) else '{}' end);
  return jsonb_build_object('channel_id', ch.id, 'archived', p_archived, 'archived_at', ch.archived_at, 'changed', true);
end;
$$;

-- The name is asked for so that nobody deletes the wrong one. A big channel takes
-- many rows with it, through foreign keys: PostgREST takes the time limit from
-- here in place of the role's 8 seconds.
create function public.hub_delete_channel(p_user_id uuid, p_channel_id uuid, p_name text)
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

-- ---------------------------------------------------------------------------
-- 3. Nothing is written in it
-- ---------------------------------------------------------------------------
create function private.channel_not_archived(p_channel_id uuid, p_errcode text default '55000')
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if exists (select 1 from public.channels c where c.id = p_channel_id and c.archived_at is not null) then
    raise exception 'channel_archived: this channel is archived; nobody can post in it, and bots cannot read it, until it is restored'
      using errcode = p_errcode;
  end if;
end;
$$;

-- A person's message that server code writes, such as the result of an approval
-- request. For a signed-in person the row policy answers, checked after this: an
-- answer here would tell people who can't see the channel that it is archived.
-- Notices (a bot left) still go in, or a bot could not be deleted.
create function private.messages_channel_archived()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) is distinct from 'authenticated' then
    perform private.channel_not_archived(new.channel_id);
  end if;
  return new;
end;
$$;
create trigger messages_a_channel_archived
  before insert on public.messages
  for each row when (new.sender_kind = 'human')
  execute function private.messages_channel_archived();

-- Adding an emoji asks private.can_post_channel. Taking one back asked only for
-- reading, so that someone who may no longer post still can.
drop policy message_reactions_delete on public.message_reactions;
create policy message_reactions_delete on public.message_reactions
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id))
         and exists (select 1 from public.channels c where c.id = message_reactions.channel_id and c.archived_at is null));

revoke all on function
  private.channel_to_manage(uuid, uuid), private.channel_must_stay(public.channels),
  private.channel_not_archived(uuid, text), private.messages_channel_archived(),
  public.hub_archive_channel(uuid, uuid, boolean), public.hub_delete_channel(uuid, uuid, text)
from public, anon, authenticated;
grant execute on function
  private.channel_to_manage(uuid, uuid), private.channel_must_stay(public.channels),
  private.channel_not_archived(uuid, text),
  public.hub_archive_channel(uuid, uuid, boolean), public.hub_delete_channel(uuid, uuid, text)
to service_role;

-- ---------------------------------------------------------------------------
-- 4. Where the hub asks
-- ---------------------------------------------------------------------------
-- Edits the functions as they are now, as in 20261224083933_channel_limits:
-- a full copy here would undo what other changes added. It stops with an error
-- if a line it looks for is not there exactly once.
do $do$
declare
  e record;
  def text;
begin
  for e in select * from (values
      -- People: posting, reacting, uploading, asking for an approval.
      ('private.can_post_channel(uuid)'::regprocedure,
       $a$    where c.id = p_channel_id
$a$,
       $b$    where c.id = p_channel_id
      and c.archived_at is null
$b$),
      ('private.person_in_channel(uuid, uuid, boolean)'::regprocedure,
       $a$    where c.id = p_channel_id
$a$,
       $b$    where c.id = p_channel_id
      and (c.archived_at is null or not p_post)
$b$),
      -- Bots: posting, and what waits.
      ('private.channel_closed(public.channels)'::regprocedure,
       $a$case when ch.paused_at is not null then 'channel_paused'$a$,
       $b$case when ch.archived_at is not null then 'channel_archived'
              when ch.paused_at is not null then 'channel_paused'$b$),
      ('private.messages_channel_open()'::regprocedure,
       $a$    when 'channel_paused' then$a$,
       $b$    when 'channel_archived' then
      perform private.channel_not_archived(ch.id);
    when 'channel_paused' then$b$),
      ('public.hub_send_message(text, uuid, text, text, bigint, text, jsonb)'::regprocedure,
       $a$not in ('channel_paused', 'budget_exceeded')$a$,
       $b$not in ('channel_archived', 'channel_paused', 'budget_exceeded')$b$),
      ('private.channel_close_waiting(uuid)'::regprocedure,
       $a$(ch.paused_at is not null or$a$,
       $b$(ch.archived_at is not null or ch.paused_at is not null or$b$),
      -- A message written while the channel was being archived.
      ('private.messages_dispatch()'::regprocedure,
       $a$  if ch.paused_at is not null then$a$,
       $b$  if ch.archived_at is not null then
    blocked := 'channel_archived';
  elsif ch.paused_at is not null then$b$),
      ('public.hub_reassign_task(uuid, bigint, uuid, timestamptz)'::regprocedure,
       $a$  if ch.paused_at is not null then$a$,
       $b$  perform private.channel_not_archived(ch.id);
  if ch.paused_at is not null then$b$),
      -- Also not an event the bot has fetched, which still counts here.
      ('public.hub_mcp_webhook_claim(text, integer)'::regprocedure,
       $a$    where d.attempt < 5
$a$,
       $b$    where d.attempt < 5
      and not exists (select 1 from public.channels x where x.id = e.channel_id and x.archived_at is not null)
$b$),
      -- Bots: seeing it. After the check that the bot is in the channel.
      ('public.hub_bot_channels(text)'::regprocedure,
       $a$where m.agent_id = me.id and m.kind = 'agent'$a$,
       $b$where m.agent_id = me.id and m.kind = 'agent' and ch.archived_at is null$b$),
      ('public.hub_register(text, text, jsonb, boolean, boolean)'::regprocedure,
       $a$where cm.kind = 'agent' and cm.agent_id = c.agent_id$a$,
       $b$where cm.kind = 'agent' and cm.agent_id = c.agent_id and ch.archived_at is null$b$),
      ('public.hub_bot_read(text, uuid, integer)'::regprocedure,
       $a$  return (select coalesce($a$,
       $b$  perform private.channel_not_archived(p_channel_id);
  return (select coalesce($b$),
      ('public.hub_bot_attachment(text, text)'::regprocedure,
       $a$  select x.value into att$a$,
       $b$  perform private.channel_not_archived(ch);
  select x.value into att$b$),
      -- Also not through an event from before. 42501: a connector logs it and goes on.
      ('public.hub_event_attachments(text, bigint)'::regprocedure,
       $a$  return jsonb_build_object('event_id', p_event_id, 'attachments', att);$a$,
       $b$  perform private.channel_not_archived((select d.channel_id from public.delivery_events d where d.id = p_event_id), '42501');
  return jsonb_build_object('event_id', p_event_id, 'attachments', att);$b$),
      ('public.hub_event_files(text, bigint, uuid[])'::regprocedure,
       $a$  return public.hub_message_attachments(array($a$,
       $b$  perform private.channel_not_archived(own.channel_id, '42501');
  return public.hub_message_attachments(array($b$),
      -- 42501 for the answer to an event: a connector (0.14.0) then leaves the
      -- file out and sends the reply, which ends the event (private.reply_refused).
      -- On 55000 it stops, starts again and runs the model for it each time.
      ('public.hub_attachment_slot(text, uuid, bigint, text, text, bigint)'::regprocedure,
       $a$  perform private.bot_require(c.agent_id, ch_id, 'attach_files');$a$,
       $b$  perform private.channel_not_archived(ch_id, case when p_reply_to_event_id is null then '55000' else '42501' end);
  perform private.bot_require(c.agent_id, ch_id, 'attach_files');$b$),
      ('public.hub_report_status(text, bigint, text, text, jsonb)'::regprocedure,
       $a$  -- A time-out only says that nothing had come yet, so "read" still ends it.$a$,
       $b$  -- The event ends, without the emoji: on an error a connector would stop.
  if emoji is not null and exists (select 1 from public.channels ch where ch.id = d.channel_id and ch.archived_at is not null) then
    emoji := null;
  end if;

  -- A time-out only says that nothing had come yet, so "read" still ends it.$b$),
      -- A notice about the plan goes where people look.
      ('private.plan_tell(uuid, text, uuid[], timestamptz)'::regprocedure,
       $a$   where w.owner_id = p_user_id$a$,
       $b$   where w.owner_id = p_user_id and ch.archived_at is null$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot add archived channels', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
