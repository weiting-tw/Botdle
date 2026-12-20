-- Botdle P0 row level security.
--
-- Humans (role `authenticated`) see only workspaces they belong to:
--   * owner/admin: every channel in the workspace (the owner can audit all
--     agent conversations);
--   * member: public channels, plus private/dm channels they were added to.
-- `anon` gets nothing. Connector credentials and pairing codes have no
-- policies at all: only server code (service role) touches them.
-- Agents never authenticate through Supabase Auth; their reads and writes go
-- through Edge Functions, which check the connector credential and the
-- agent's channel membership before using the service role.

-- ---------------------------------------------------------------------------
-- Helpers (private schema: not exposed through the Data API).
-- SECURITY DEFINER so the membership lookups are not themselves filtered by
-- RLS (avoids recursive policies); each one checks auth.uid() internally.
-- ---------------------------------------------------------------------------
grant usage on schema private to authenticated;

create function private.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = (select auth.uid())
  );
$$;

create function private.is_workspace_admin(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = (select auth.uid())
      and m.role in ('owner', 'admin')
  );
$$;

create function private.can_read_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        m.role in ('owner', 'admin')
        or c.visibility = 'public'
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
        )
      )
  );
$$;

create function private.can_post_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        m.role in ('owner', 'admin')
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
$$;

-- Workspace owner/admin, or a human channel member with 'admin' permission.
create function private.is_channel_manager(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    join public.workspace_members m
      on m.workspace_id = c.workspace_id
     and m.user_id = (select auth.uid())
    where c.id = p_channel_id
      and (
        m.role in ('owner', 'admin')
        or exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id
            and cm.kind = 'human'
            and cm.user_id = m.user_id
            and cm.permission = 'admin'
        )
      )
  );
$$;

revoke all on function private.is_workspace_member(uuid) from public, anon;
revoke all on function private.is_channel_manager(uuid) from public, anon;
grant execute on function private.is_channel_manager(uuid) to authenticated;
revoke all on function private.is_workspace_admin(uuid) from public, anon;
revoke all on function private.can_read_channel(uuid) from public, anon;
revoke all on function private.can_post_channel(uuid) from public, anon;
grant execute on function private.is_workspace_member(uuid) to authenticated;
grant execute on function private.is_workspace_admin(uuid) to authenticated;
grant execute on function private.can_read_channel(uuid) to authenticated;
grant execute on function private.can_post_channel(uuid) to authenticated;
revoke all on function private.set_updated_at() from public, anon, authenticated;
revoke all on function private.forbid_log_mutation() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Table privileges. The project's default privileges grant everything to
-- anon and authenticated; take that back and grant only what the policies
-- below are meant to allow.
-- ---------------------------------------------------------------------------
revoke all on
  public.workspaces, public.workspace_members, public.channels,
  public.channel_members, public.agents, public.connectors,
  public.connector_credentials, public.pairing_codes, public.messages,
  public.delivery_events, public.message_state_log, public.session_mappings,
  public.approvals, public.audit_log
from anon, authenticated;

grant select on
  public.workspaces, public.workspace_members, public.channels,
  public.channel_members, public.agents, public.connectors, public.messages,
  public.delivery_events, public.message_state_log, public.session_mappings,
  public.approvals, public.audit_log
to authenticated;

grant insert, delete on public.workspaces to authenticated;
grant update (name) on public.workspaces to authenticated;
grant insert, delete on public.workspace_members to authenticated;
grant update (role) on public.workspace_members to authenticated;
grant insert, delete on public.channels to authenticated;
grant update (name, topic, visibility, human_wake_policy, hop_limit,
              daily_message_budget, processing_timeout_seconds, paused_at)
  on public.channels to authenticated;
grant insert, delete on public.channel_members to authenticated;
grant update (permission) on public.channel_members to authenticated;
grant insert, delete on public.agents to authenticated;
grant update (display_name, avatar_url, archived_at) on public.agents to authenticated;
grant insert (workspace_id, channel_id, thread_root_id, reply_to_id,
              sender_kind, sender_user_id, type, body, mentioned_agent_ids,
              attachments, idempotency_key)
  on public.messages to authenticated;
grant update (status, decision_note) on public.approvals to authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere.
-- ---------------------------------------------------------------------------
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.channels enable row level security;
alter table public.channel_members enable row level security;
alter table public.agents enable row level security;
alter table public.connectors enable row level security;
alter table public.connector_credentials enable row level security;
alter table public.pairing_codes enable row level security;
alter table public.messages enable row level security;
alter table public.delivery_events enable row level security;
alter table public.message_state_log enable row level security;
alter table public.session_mappings enable row level security;
alter table public.approvals enable row level security;
alter table public.audit_log enable row level security;

-- connector_credentials, pairing_codes: RLS on, no policies => no access for
-- anon/authenticated. Server code only.

-- workspaces ---------------------------------------------------------------
create policy workspaces_select on public.workspaces
  for select to authenticated
  using (owner_id = (select auth.uid()) or (select private.is_workspace_member(id)));

create policy workspaces_insert on public.workspaces
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy workspaces_update on public.workspaces
  for update to authenticated
  using ((select private.is_workspace_admin(id)))
  with check ((select private.is_workspace_admin(id)));

create policy workspaces_delete on public.workspaces
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- workspace_members ---------------------------------------------------------
create policy workspace_members_select on public.workspace_members
  for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));

-- Admins add admins/members; the owner row is only made by the trigger.
create policy workspace_members_insert on public.workspace_members
  for insert to authenticated
  with check ((select private.is_workspace_admin(workspace_id)) and role <> 'owner');

create policy workspace_members_update on public.workspace_members
  for update to authenticated
  using ((select private.is_workspace_admin(workspace_id)) and role <> 'owner')
  with check ((select private.is_workspace_admin(workspace_id)) and role <> 'owner');

-- Admins remove non-owners; anyone but the owner can leave.
create policy workspace_members_delete on public.workspace_members
  for delete to authenticated
  using (
    role <> 'owner'
    and (user_id = (select auth.uid()) or (select private.is_workspace_admin(workspace_id)))
  );

-- channels ------------------------------------------------------------------
create policy channels_select on public.channels
  for select to authenticated
  using (
    (select private.can_read_channel(id))
    or (created_by = (select auth.uid()) and (select private.is_workspace_member(workspace_id)))
  );

create policy channels_insert on public.channels
  for insert to authenticated
  with check (
    (select private.is_workspace_member(workspace_id))
    and created_by = (select auth.uid())
  );

create policy channels_update on public.channels
  for update to authenticated
  using ((select private.is_channel_manager(id)))
  with check ((select private.is_channel_manager(id)));

create policy channels_delete on public.channels
  for delete to authenticated
  using ((select private.is_channel_manager(id)));

-- channel_members -------------------------------------------------------------
create policy channel_members_select on public.channel_members
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

-- Granting a bot (or a person) access to a channel is a manager action
-- (workspace owner/admin or channel admin). Humans added must already be
-- workspace members.
create policy channel_members_insert on public.channel_members
  for insert to authenticated
  with check (
    (select private.is_channel_manager(channel_id))
    and added_by = (select auth.uid())
    and (
      kind = 'agent'
      or exists (
        select 1 from public.workspace_members m
        where m.workspace_id = channel_members.workspace_id
          and m.user_id = channel_members.user_id
      )
    )
  );

create policy channel_members_update on public.channel_members
  for update to authenticated
  using ((select private.is_channel_manager(channel_id)))
  with check ((select private.is_channel_manager(channel_id)));

create policy channel_members_delete on public.channel_members
  for delete to authenticated
  using (
    (select private.is_channel_manager(channel_id))
    or (kind = 'human' and user_id = (select auth.uid()))
  );

-- agents ----------------------------------------------------------------------
create policy agents_select on public.agents
  for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));

create policy agents_insert on public.agents
  for insert to authenticated
  with check (
    (select private.is_workspace_admin(workspace_id))
    and created_by = (select auth.uid())
  );

create policy agents_update on public.agents
  for update to authenticated
  using ((select private.is_workspace_admin(workspace_id)))
  with check ((select private.is_workspace_admin(workspace_id)));

create policy agents_delete on public.agents
  for delete to authenticated
  using ((select private.is_workspace_admin(workspace_id)));

-- connectors: humans read status; pairing, heartbeat and revocation go
-- through server code so credentials and live connections are handled
-- together.
create policy connectors_select on public.connectors
  for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));

-- messages ------------------------------------------------------------------
create policy messages_select on public.messages
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

-- Humans post only as themselves, at hop 0, as plain text or a task request.
-- Agent and system messages are written by server code.
create policy messages_insert_human on public.messages
  for insert to authenticated
  with check (
    sender_kind = 'human'
    and sender_user_id = (select auth.uid())
    and type in ('text', 'task_request')
    and (select private.can_post_channel(channel_id))
  );

-- delivery pipeline: read-only for humans (status chain UI) -----------------
create policy delivery_events_select on public.delivery_events
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

create policy message_state_log_select on public.message_state_log
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

create policy session_mappings_select on public.session_mappings
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

-- approvals: visible with the channel; owner/admin decide pending ones -------
create policy approvals_select on public.approvals
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));

create policy approvals_decide on public.approvals
  for update to authenticated
  using (
    status = 'pending'
    and (select private.is_workspace_admin(workspace_id))
  )
  with check (
    status in ('approved', 'rejected')
    and decided_by = (select auth.uid())
    and (select private.is_workspace_admin(workspace_id))
  );

-- audit_log: owner/admin only -----------------------------------------------
create policy audit_log_select on public.audit_log
  for select to authenticated
  using ((select private.is_workspace_admin(workspace_id)));

-- ---------------------------------------------------------------------------
-- Realtime: stream the channel timeline and the status chain. Postgres
-- changes respect the RLS policies above.
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table
  public.messages, public.delivery_events, public.message_state_log;
