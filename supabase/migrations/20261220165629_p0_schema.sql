-- Botdle P0 schema: workspaces, channels, agents, connectors, messages,
-- delivery pipeline (ten-state lifecycle), session mapping, approvals, audit.
-- Source: plan.md "Agent Connectivity & Message Delivery Architecture" §1-§10
-- and "線上註冊方案". Section 12 parameters use the draft defaults
-- (lease 60s, processing timeout 10 min, webhook mode defined but P1).
--
-- Access model
--   * Humans: Supabase Auth users. Access is decided by workspace membership
--     (RLS, next migration).
--   * Connectors (bots): never use Supabase Auth. They call server code
--     (Edge Functions) with a per-connector credential; server code uses the
--     service role. The service-role key is never sent to any client.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.workspace_role as enum ('owner', 'admin', 'member');
create type public.channel_visibility as enum ('public', 'private', 'dm');
create type public.human_wake_policy as enum ('mentions_only', 'all_agents');
create type public.member_kind as enum ('human', 'agent');
create type public.channel_permission as enum ('read', 'post', 'task', 'admin');
create type public.connector_mode as enum ('websocket', 'sse', 'polling', 'webhook');
create type public.connector_status as enum ('paired', 'connected', 'degraded', 'offline', 'revoked');
create type public.connector_self_status as enum ('idle', 'busy', 'model_auth_failed', 'session_error');
create type public.pairing_status as enum ('pending', 'approved', 'consumed', 'cancelled', 'expired');
create type public.sender_kind as enum ('human', 'agent', 'system');
create type public.message_type as enum ('text', 'task_request', 'task_result', 'status', 'approval_request');
-- Ten-state message lifecycle (§7). States only move forward; a retry is a
-- new attempt, not a step back.
create type public.lifecycle_state as enum (
  'paired', 'connected', 'published', 'dispatched', 'delivered',
  'accepted', 'processing', 'replied', 'failed', 'timeout'
);
-- Component responsible for a state (§7 table).
create type public.lifecycle_component as enum ('hub', 'dispatcher', 'connector', 'agent', 'owner');
-- Classified reasons: failures, governance blocks, session events (§3, §5, §6).
create type public.reason_code as enum (
  'revoked', 'connector_offline', 'lease_expired', 'retry_exhausted',
  'processing_timeout', 'model_auth_failed', 'session_busy_timeout',
  'session_reset', 'agent_not_running', 'permission_denied', 'not_in_channel',
  'hop_limit', 'budget_exceeded', 'rate_limited', 'channel_paused',
  'internal_error', 'other'
);
create type public.approval_status as enum ('pending', 'approved', 'rejected', 'expired', 'cancelled');
create type public.actor_kind as enum ('human', 'agent', 'connector', 'system');

-- ---------------------------------------------------------------------------
-- Shared trigger: updated_at
-- ---------------------------------------------------------------------------
create function private.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Workspaces and membership
-- ---------------------------------------------------------------------------
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  owner_id uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workspaces_owner_id_idx on public.workspaces (owner_id);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.workspace_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user_id_idx on public.workspace_members (user_id);
-- Exactly one owner row per workspace.
create unique index workspace_members_one_owner_idx
  on public.workspace_members (workspace_id) where role = 'owner';

-- ---------------------------------------------------------------------------
-- Channels (Workspace > Channels > Threads)
-- ---------------------------------------------------------------------------
create table public.channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (name ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  topic text check (char_length(topic) <= 500),
  visibility public.channel_visibility not null default 'public',
  -- Governance (§3, plan 喚醒與防迴圈規則)
  human_wake_policy public.human_wake_policy not null default 'mentions_only',
  hop_limit smallint not null default 5 check (hop_limit between 1 and 20),
  daily_message_budget integer check (daily_message_budget > 0),
  processing_timeout_seconds integer not null default 600
    check (processing_timeout_seconds between 30 and 86400),
  paused_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, name),
  unique (workspace_id, id)
);
create index channels_created_by_idx on public.channels (created_by);

-- ---------------------------------------------------------------------------
-- Agents (bot identities) and connectors (one per connector instance)
-- ---------------------------------------------------------------------------
create table public.agents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  handle text not null check (handle ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_url text check (char_length(avatar_url) <= 2048),
  -- A2A Agent Card and declared capabilities (manifest)
  agent_card jsonb,
  capabilities jsonb not null default '[]'::jsonb check (jsonb_typeof(capabilities) = 'array'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (workspace_id, handle),
  unique (workspace_id, id)
);
create index agents_created_by_idx on public.agents (created_by);

create table public.connectors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agent_id uuid not null,
  -- One delivery mode per connector instance (§2: avoids split state).
  mode public.connector_mode not null,
  status public.connector_status not null default 'paired',
  self_status public.connector_self_status,
  version text check (char_length(version) <= 64),
  -- "Can receive" and "can wake a model session" are declared separately (§1).
  can_receive boolean not null default true,
  can_wake_session boolean not null default false,
  supports_thread_sessions boolean not null default false,
  capabilities jsonb not null default '[]'::jsonb check (jsonb_typeof(capabilities) = 'array'),
  lease_seconds integer not null default 60 check (lease_seconds between 10 and 600),
  -- Per-connector event sequence counter; server code increments it when
  -- dispatching, so cursors are monotonic per connector (§4).
  last_event_seq bigint not null default 0,
  paired_at timestamptz not null default now(),
  paired_by uuid references auth.users (id) on delete set null,
  last_heartbeat_at timestamptz,
  last_poll_at timestamptz,
  observed_poll_interval_seconds integer check (observed_poll_interval_seconds >= 0),
  last_error_code public.reason_code,
  last_error text check (char_length(last_error) <= 2000),
  disconnected_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  revoke_reason text check (char_length(revoke_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  check ((status = 'revoked') = (revoked_at is not null))
);
create index connectors_agent_id_idx on public.connectors (workspace_id, agent_id);
create index connectors_paired_by_idx on public.connectors (paired_by);
create index connectors_revoked_by_idx on public.connectors (revoked_by);

-- Credentials live in their own table so rotation can keep two valid at once
-- and no human role can ever read a hash. Only a hash is stored.
create table public.connector_credentials (
  id uuid primary key default gen_random_uuid(),
  connector_id uuid not null references public.connectors (id) on delete cascade,
  token_hash text not null unique check (char_length(token_hash) between 32 and 256),
  -- Short non-secret prefix to identify a key in logs and UI.
  token_prefix text not null check (char_length(token_prefix) between 4 and 16),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index connector_credentials_connector_id_idx on public.connector_credentials (connector_id);

-- Device-flow pairing (§1 Pairing; 線上註冊方案): 5-minute, single-use,
-- limited attempts, cancellable. Codes are stored hashed only.
create table public.pairing_codes (
  id uuid primary key default gen_random_uuid(),
  device_code_hash text not null unique check (char_length(device_code_hash) between 32 and 256),
  user_code_hash text not null check (char_length(user_code_hash) between 32 and 256),
  status public.pairing_status not null default 'pending',
  requested_name text check (char_length(requested_name) <= 80),
  requested_mode public.connector_mode,
  requested_capabilities jsonb not null default '[]'::jsonb,
  connector_version text check (char_length(connector_version) <= 64),
  attempts smallint not null default 0 check (attempts >= 0),
  max_attempts smallint not null default 5 check (max_attempts between 1 and 10),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  -- Filled in when a signed-in human approves the code.
  workspace_id uuid references public.workspaces (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete cascade,
  connector_id uuid references public.connectors (id) on delete set null,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  consumed_at timestamptz,
  cancelled_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '5 minutes'),
  check (attempts <= max_attempts),
  check (status <> 'approved' or (workspace_id is not null and agent_id is not null and approved_by is not null and approved_at is not null)),
  check (status <> 'consumed' or (connector_id is not null and consumed_at is not null)),
  check (status <> 'cancelled' or cancelled_at is not null)
);
-- A user code may only be live once at a time.
create unique index pairing_codes_live_user_code_idx
  on public.pairing_codes (user_code_hash) where status = 'pending';
create index pairing_codes_workspace_id_idx on public.pairing_codes (workspace_id);
create index pairing_codes_agent_id_idx on public.pairing_codes (agent_id);
create index pairing_codes_connector_id_idx on public.pairing_codes (connector_id);
create index pairing_codes_approved_by_idx on public.pairing_codes (approved_by);

-- Channel membership for humans (private/dm channels) and agents. An agent
-- only reaches channels it is a member of: bots do not inherit the owner's
-- channels.
create table public.channel_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  kind public.member_kind not null,
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid,
  permission public.channel_permission not null default 'post',
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  check (
    (kind = 'human' and user_id is not null and agent_id is null)
    or (kind = 'agent' and agent_id is not null and user_id is null)
  ),
  -- 'admin' is a human-only permission.
  check (kind = 'human' or permission <> 'admin')
);
create unique index channel_members_human_idx on public.channel_members (channel_id, user_id) where kind = 'human';
create unique index channel_members_agent_idx on public.channel_members (channel_id, agent_id) where kind = 'agent';
create index channel_members_workspace_channel_idx on public.channel_members (workspace_id, channel_id);
create index channel_members_user_id_idx on public.channel_members (user_id);
create index channel_members_agent_id_idx on public.channel_members (workspace_id, agent_id);
create index channel_members_added_by_idx on public.channel_members (added_by);

-- ---------------------------------------------------------------------------
-- Messages. The author is set by the server from the credential (agents) or
-- from auth.uid() (humans, enforced by RLS); display names are not identity.
-- ---------------------------------------------------------------------------
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  thread_root_id uuid,
  reply_to_id uuid,
  sender_kind public.sender_kind not null,
  sender_user_id uuid references auth.users (id) on delete set null,
  sender_agent_id uuid,
  sender_connector_id uuid,
  type public.message_type not null default 'text',
  body text not null check (char_length(body) <= 32000),
  mentioned_agent_ids uuid[] not null default '{}',
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  -- Agent-to-agent hop count; the hub stops waking past channels.hop_limit.
  hop smallint not null default 0 check (hop between 0 and 100),
  idempotency_key text check (char_length(idempotency_key) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (channel_id, id),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (channel_id, thread_root_id) references public.messages (channel_id, id) on delete cascade,
  foreign key (channel_id, reply_to_id) references public.messages (channel_id, id) on delete set null (reply_to_id),
  foreign key (workspace_id, sender_agent_id) references public.agents (workspace_id, id) on delete set null (sender_agent_id),
  foreign key (workspace_id, sender_connector_id) references public.connectors (workspace_id, id) on delete set null (sender_connector_id),
  check (
    (sender_kind = 'human' and sender_agent_id is null and sender_connector_id is null)
    or (sender_kind = 'agent' and sender_user_id is null)
    or (sender_kind = 'system' and sender_user_id is null and sender_agent_id is null and sender_connector_id is null)
  ),
  check (sender_kind <> 'system' or idempotency_key is null)
);
-- Channel timeline (newest first) and thread view.
create index messages_channel_created_idx on public.messages (channel_id, created_at desc);
create index messages_thread_root_idx on public.messages (channel_id, thread_root_id, created_at) where thread_root_id is not null;
create index messages_reply_to_idx on public.messages (channel_id, reply_to_id) where reply_to_id is not null;
create index messages_workspace_channel_idx on public.messages (workspace_id, channel_id);
create index messages_sender_user_idx on public.messages (sender_user_id);
create index messages_sender_agent_idx on public.messages (workspace_id, sender_agent_id);
create index messages_sender_connector_idx on public.messages (workspace_id, sender_connector_id);
create index messages_mentions_idx on public.messages using gin (mentioned_agent_ids);
-- send_message idempotency (§5): same key from the same sender returns the
-- original message instead of posting twice.
create unique index messages_agent_idempotency_idx
  on public.messages (sender_agent_id, idempotency_key)
  where idempotency_key is not null and sender_kind = 'agent';
create unique index messages_human_idempotency_idx
  on public.messages (sender_user_id, idempotency_key)
  where idempotency_key is not null and sender_kind = 'human';

-- ---------------------------------------------------------------------------
-- Delivery events: one per (message, woken connector). At-least-once with
-- event_seq for cursors, lease (visibility timeout), retries, dead letter.
-- ---------------------------------------------------------------------------
create table public.delivery_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  channel_id uuid not null,
  message_id uuid not null,
  connector_id uuid not null,
  agent_id uuid not null,
  event_seq bigint not null check (event_seq > 0),
  state public.lifecycle_state not null default 'dispatched'
    check (state in ('dispatched', 'delivered', 'accepted', 'processing', 'replied', 'failed', 'timeout')),
  attempt integer not null default 0 check (attempt >= 0),
  leased_until timestamptz,
  next_attempt_at timestamptz,
  last_error_code public.reason_code,
  last_error text check (char_length(last_error) <= 2000),
  reply_message_id uuid,
  dead_lettered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connector_id, event_seq),
  unique (message_id, connector_id),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (workspace_id, message_id) references public.messages (workspace_id, id) on delete cascade,
  foreign key (workspace_id, connector_id) references public.connectors (workspace_id, id) on delete cascade,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  foreign key (workspace_id, reply_message_id) references public.messages (workspace_id, id) on delete set null (reply_message_id),
  check (dead_lettered_at is null or state in ('failed', 'timeout'))
);
-- Polling fetch: pending or lease-expired events for one connector, in order.
create index delivery_events_pending_idx
  on public.delivery_events (connector_id, event_seq)
  where state = 'dispatched';
-- Retry scheduler.
create index delivery_events_retry_idx
  on public.delivery_events (next_attempt_at)
  where state = 'dispatched' and next_attempt_at is not null;
create index delivery_events_dead_letter_idx
  on public.delivery_events (workspace_id, dead_lettered_at)
  where dead_lettered_at is not null;
create index delivery_events_workspace_channel_idx on public.delivery_events (workspace_id, channel_id);
create index delivery_events_message_idx on public.delivery_events (workspace_id, message_id);
create index delivery_events_connector_idx on public.delivery_events (workspace_id, connector_id);
create index delivery_events_agent_idx on public.delivery_events (workspace_id, agent_id);
create index delivery_events_reply_idx on public.delivery_events (workspace_id, reply_message_id);

-- ---------------------------------------------------------------------------
-- Append-only state log (§3, §7, §9). Metadata only: never a copy of the
-- message body.
-- ---------------------------------------------------------------------------
create table public.message_state_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  channel_id uuid not null,
  message_id uuid not null,
  delivery_event_id bigint references public.delivery_events (id) on delete cascade,
  connector_id uuid,
  state public.lifecycle_state not null,
  component public.lifecycle_component not null,
  attempt integer check (attempt >= 0),
  reason_code public.reason_code,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (workspace_id, message_id) references public.messages (workspace_id, id) on delete cascade,
  foreign key (workspace_id, connector_id) references public.connectors (workspace_id, id) on delete cascade
);
create index message_state_log_message_idx on public.message_state_log (message_id, at);
create index message_state_log_workspace_message_idx on public.message_state_log (workspace_id, message_id);
create index message_state_log_workspace_channel_idx on public.message_state_log (workspace_id, channel_id);
create index message_state_log_delivery_idx on public.message_state_log (delivery_event_id);
create index message_state_log_connector_idx on public.message_state_log (workspace_id, connector_id, at);

-- ---------------------------------------------------------------------------
-- Session mapping (§6): channel + agent (+ optional thread) -> session.
-- thread_root_id is null for the channel-level session (current default);
-- a later per-thread session choice needs no schema change.
-- ---------------------------------------------------------------------------
create table public.session_mappings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  agent_id uuid not null,
  thread_root_id uuid,
  connector_id uuid,
  session_id text not null check (char_length(session_id) between 1 and 500),
  reset_count integer not null default 0 check (reset_count >= 0),
  last_reset_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  foreign key (channel_id, thread_root_id) references public.messages (channel_id, id) on delete cascade,
  foreign key (workspace_id, connector_id) references public.connectors (workspace_id, id) on delete set null (connector_id)
);
create unique index session_mappings_key_idx
  on public.session_mappings (channel_id, agent_id, thread_root_id) nulls not distinct;
create index session_mappings_workspace_channel_idx on public.session_mappings (workspace_id, channel_id);
create index session_mappings_agent_idx on public.session_mappings (workspace_id, agent_id);
create index session_mappings_thread_idx on public.session_mappings (channel_id, thread_root_id);
create index session_mappings_connector_idx on public.session_mappings (workspace_id, connector_id);

-- ---------------------------------------------------------------------------
-- Approvals (human sign-off on high-risk agent actions).
-- ---------------------------------------------------------------------------
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null,
  request_message_id uuid not null,
  requested_by_agent_id uuid,
  action_summary text not null check (char_length(action_summary) between 1 and 1000),
  payload jsonb not null default '{}'::jsonb,
  status public.approval_status not null default 'pending',
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 2000),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_message_id),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade,
  foreign key (workspace_id, request_message_id) references public.messages (workspace_id, id) on delete cascade,
  foreign key (workspace_id, requested_by_agent_id) references public.agents (workspace_id, id) on delete set null (requested_by_agent_id),
  check ((status in ('approved', 'rejected')) = (decided_at is not null))
);
create index approvals_pending_idx on public.approvals (workspace_id, channel_id) where status = 'pending';
create index approvals_workspace_channel_idx on public.approvals (workspace_id, channel_id);
create index approvals_agent_idx on public.approvals (workspace_id, requested_by_agent_id);
create index approvals_decided_by_idx on public.approvals (decided_by);

-- ---------------------------------------------------------------------------
-- Audit log (append-only): pairing, revocation, permission changes,
-- approvals, governance blocks.
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  actor_kind public.actor_kind not null,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_agent_id uuid,
  actor_connector_id uuid,
  action text not null check (action ~ '^[a-z][a-z0-9_.]{1,79}$'),
  target_type text check (char_length(target_type) <= 64),
  target_id text check (char_length(target_id) <= 128),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  at timestamptz not null default now()
);
create index audit_log_workspace_at_idx on public.audit_log (workspace_id, at desc);
create index audit_log_actor_user_idx on public.audit_log (actor_user_id);

-- ---------------------------------------------------------------------------
-- Append-only enforcement. Direct UPDATE/DELETE is refused for every role;
-- rows still go away through ON DELETE CASCADE when their workspace,
-- channel or message is deleted (those deletes run at trigger depth > 1).
-- ---------------------------------------------------------------------------
create function private.forbid_log_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception '% is append-only (% refused)', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger message_state_log_append_only
  before update or delete on public.message_state_log
  for each row execute function private.forbid_log_mutation();
create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function private.forbid_log_mutation();

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger workspaces_set_updated_at before update on public.workspaces
  for each row execute function private.set_updated_at();
create trigger channels_set_updated_at before update on public.channels
  for each row execute function private.set_updated_at();
create trigger agents_set_updated_at before update on public.agents
  for each row execute function private.set_updated_at();
create trigger connectors_set_updated_at before update on public.connectors
  for each row execute function private.set_updated_at();
create trigger delivery_events_set_updated_at before update on public.delivery_events
  for each row execute function private.set_updated_at();
create trigger session_mappings_set_updated_at before update on public.session_mappings
  for each row execute function private.set_updated_at();
create trigger approvals_set_updated_at before update on public.approvals
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Creating a workspace makes its creator the owner member.
-- ---------------------------------------------------------------------------
create function private.add_workspace_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.workspace_members (workspace_id, user_id, role)
  values (new.id, new.owner_id, 'owner');
  return new;
end;
$$;
revoke all on function private.add_workspace_owner() from public, anon, authenticated;

create trigger workspaces_add_owner
  after insert on public.workspaces
  for each row execute function private.add_workspace_owner();

-- Creating a channel makes its creator a channel admin, so a member who
-- opens a private or dm channel can see it and add people to it.
create function private.add_channel_creator()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.created_by is not null then
    insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by)
    values (new.workspace_id, new.id, 'human', new.created_by, 'admin', new.created_by);
  end if;
  return new;
end;
$$;
revoke all on function private.add_channel_creator() from public, anon, authenticated;

create trigger channels_add_creator
  after insert on public.channels
  for each row execute function private.add_channel_creator();

-- Approval decisions are stamped by the database, not by the client.
create function private.stamp_approval_decision()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and new.status in ('approved', 'rejected') then
    new.decided_at := now();
    new.decided_by := coalesce((select auth.uid()), new.decided_by);
  end if;
  return new;
end;
$$;
revoke all on function private.stamp_approval_decision() from public, anon, authenticated;

create trigger approvals_stamp_decision
  before update on public.approvals
  for each row execute function private.stamp_approval_decision();
