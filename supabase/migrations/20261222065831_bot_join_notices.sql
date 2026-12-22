-- The web page shows a new bot right away, and the channel says when a bot
-- joins, comes back on a new connection, or leaves.
--
-- 1. `agents` joins the Realtime publication: a bot made in the web page, by a
--    pairing code or by a first MCP sign-in shows up without a reload. Realtime
--    applies the table's select policies (workspace members only, no OAuth
--    client tokens) and column grants to every row it sends, the same as a
--    select. `channel_members` stays out: joining and leaving arrive as the
--    message below, and Realtime sends the id of a deleted row to every
--    unfiltered subscriber, whatever the policies say. Bots are never deleted
--    as rows, only marked.
--
-- 2. System messages (sender_kind 'system', type 'status', meta.event):
--      bot_joined       the bot is in the channel and connected: posted when the
--                       second of the two happens, so a connect code nobody
--                       used says nothing
--      bot_reconnected  a new connection of a bot that was connected here before
--                       (its old one was revoked and the owner approved a new one)
--      bot_left         a bot that was connected here was taken out
--    Going offline and back, restarting, and a second credential for the same
--    connection post nothing. `private.messages_dispatch` returns on system
--    messages before it looks at mentions, so these never wake a bot, and no
--    client can write one (messages_insert_human).
--
-- 3. Bots don't get these lines in `recent` (hub_poll) or read_channel
--    (hub_bot_read): they already get the list of the channel's bots, and the
--    lines would push real messages out of the 8 they are given.

alter publication supabase_realtime add table public.agents;

-- Was the bot connected (a connection that had checked in and was not revoked)
-- at some point since p_since? p_except leaves out one connection.
create function private.bot_was_connected(p_agent_id uuid, p_since timestamptz, p_except uuid default null)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.connectors c
    where c.agent_id = p_agent_id
      and c.id is distinct from p_except
      and c.last_heartbeat_at is not null
      and (c.revoked_at is null or c.revoked_at >= p_since));
$$;

-- Nothing is posted when the channel, its workspace or the bot is itself being
-- deleted (the rows go by cascade and are already out of sight).
create function private.post_bot_notice(p_channel_id uuid, p_agent_id uuid, p_event text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, type, body, meta)
  select ch.workspace_id, ch.id, 'system', 'status',
         a.display_name || '（' || a.handle || '）' || case p_event
           when 'bot_joined' then '加入了頻道'
           when 'bot_reconnected' then '用新的連線重新連上了'
           when 'bot_left' then '離開了頻道' end,
         jsonb_build_object('event', p_event, 'agent_id', a.id,
                            'handle', a.handle, 'display_name', a.display_name)
    from public.channels ch
    join public.workspaces w on w.id = ch.workspace_id
    join public.agents a on a.id = p_agent_id and a.workspace_id = ch.workspace_id
   where ch.id = p_channel_id;
$$;

create function private.channel_members_bot_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.connectors c
                where c.agent_id = new.agent_id and c.status <> 'revoked' and c.last_heartbeat_at is not null) then
      perform private.post_bot_notice(new.channel_id, new.agent_id, 'bot_joined');
    end if;
  elsif private.bot_was_connected(old.agent_id, old.created_at) then
    perform private.post_bot_notice(old.channel_id, old.agent_id, 'bot_left');
  end if;
  return null;
end;
$$;
create trigger channel_members_bot_joined
  after insert on public.channel_members
  for each row when (new.kind = 'agent') execute function private.channel_members_bot_notice();
create trigger channel_members_bot_left
  after delete on public.channel_members
  for each row when (old.kind = 'agent') execute function private.channel_members_bot_notice();

-- A connection's first check-in (register, heartbeat and poll all set
-- last_heartbeat_at). The WHEN clause keeps every later one free of cost.
create function private.connectors_bot_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m record;
begin
  -- One more connection next to a working one is the same bot to the channel.
  if exists (select 1 from public.connectors c
              where c.agent_id = new.agent_id and c.id <> new.id
                and c.status <> 'revoked' and c.last_heartbeat_at is not null) then
    return null;
  end if;
  for m in select cm.channel_id, cm.created_at from public.channel_members cm
            where cm.workspace_id = new.workspace_id and cm.agent_id = new.agent_id and cm.kind = 'agent' loop
    perform private.post_bot_notice(m.channel_id, new.agent_id,
      case when private.bot_was_connected(new.agent_id, m.created_at, new.id)
           then 'bot_reconnected' else 'bot_joined' end);
  end loop;
  return null;
end;
$$;
create trigger connectors_bot_first_check_in
  after update of last_heartbeat_at on public.connectors
  for each row when (old.last_heartbeat_at is null and new.last_heartbeat_at is not null and new.status <> 'revoked')
  execute function private.connectors_bot_notice();

revoke all on function
  private.bot_was_connected(uuid, timestamptz, uuid),
  private.post_bot_notice(uuid, uuid, text),
  private.channel_members_bot_notice(),
  private.connectors_bot_notice()
from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Leave system messages out of what bots read. This edits the two functions as
-- they are now instead of writing them out again: other changes to hub_poll
-- are on their way, and a full copy here would undo them. It stops with an
-- error if the line it looks for is not there exactly once.
-- ---------------------------------------------------------------------------
do $$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'where rm.channel_id = m.channel_id and rm.created_at < m.created_at',
       ' and rm.sender_kind <> ''system'''),
      ('public.hub_bot_read(text, uuid, integer)'::regprocedure,
       'from public.messages where channel_id = p_channel_id',
       ' and sender_kind <> ''system''')) as t (fn, line, extra) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.line, '')) <> length(e.line) then
      raise exception '% has changed: cannot leave out system messages', e.fn;
    end if;
    execute replace(def, e.line, e.line || e.extra);
  end loop;
end;
$$;
