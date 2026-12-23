-- Workspace roles: one role check for RLS and hub functions, and member
-- management (change a role, remove a member).
--
-- workspace_members.role (owner / admin / member, default member) and the
-- trigger that makes a workspace's creator its owner are from p0_schema.
--
-- 1. private.role_at_least is the only place that compares roles, and
--    private.has_workspace_role asks it for a person in a workspace. The RLS
--    helpers, hub_require_admin, hub_set_human_only and can_reassign_task keep
--    their signatures and now use them.
-- 2. A trigger refuses to demote or remove a workspace's last owner, whoever asks.
-- 3. hub_set_member_role / hub_remove_member, called by the `api` function.
--    Signed-in users could update and delete workspace_members rows directly;
--    that left no audit entry and left the person's channel access and bots
--    behind, so those grants are taken back.

-- ---------------------------------------------------------------------------
-- 1. One role check
-- ---------------------------------------------------------------------------
-- The enum is declared from most to least powerful (owner, admin, member), hence
-- <=. No "set search_path" on purpose: with it Postgres cannot inline the
-- function, and the channel helpers below run once per message row.
create function private.role_at_least(p_role public.workspace_role, p_min public.workspace_role)
returns boolean
language sql
immutable
as $$ select p_role operator(pg_catalog.<=) p_min $$;
revoke all on function private.role_at_least(public.workspace_role, public.workspace_role)
from public, anon, authenticated;

-- True when the person has p_min or a higher role in the workspace.
create function private.has_workspace_role(
  p_user_id uuid, p_workspace_id uuid, p_min public.workspace_role
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = p_user_id
      and private.role_at_least(m.role, p_min)
  );
$$;
-- It answers for any user id, so signed-in users only get the is_* wrappers.
revoke all on function private.has_workspace_role(uuid, uuid, public.workspace_role)
from public, anon, authenticated;
grant execute on function private.has_workspace_role(uuid, uuid, public.workspace_role) to service_role;

create or replace function private.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_workspace_role((select auth.uid()), p_workspace_id, 'member');
$$;

create or replace function private.is_workspace_admin(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_workspace_role((select auth.uid()), p_workspace_id, 'admin');
$$;

create function private.is_workspace_owner(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_workspace_role((select auth.uid()), p_workspace_id, 'owner');
$$;
revoke all on function private.is_workspace_owner(uuid) from public, anon;
grant execute on function private.is_workspace_owner(uuid) to authenticated;

-- Waits for a role change or removal in progress in the workspace, and makes the
-- next one wait for the caller's transaction: otherwise someone being removed
-- could still approve a connect code that the removal does not see.
create or replace function private.hub_require_admin(p_user_id uuid, p_workspace_id uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform 1 from public.workspaces w where w.id = p_workspace_id for share;
  if not private.has_workspace_role(p_user_id, p_workspace_id, 'admin') then
    raise exception 'workspace owner or admin required' using errcode = '42501';
  end if;
end;
$$;

-- As in 20261222060955_human_only_bots (owner only), with the shared check.
create or replace function public.hub_set_human_only(p_user_id uuid, p_agent_id uuid, p_human_only boolean)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  a public.agents;
  n integer := 0;
begin
  if p_human_only is null then
    raise exception 'human_only must be true or false' using errcode = '22023';
  end if;
  select * into a from public.agents where id = p_agent_id for update;
  if a.id is null or a.deleted_at is not null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if not private.has_workspace_role(p_user_id, a.workspace_id, 'owner') then
    raise exception 'workspace owner required' using errcode = '42501';
  end if;
  if a.human_only = p_human_only then
    return jsonb_build_object('agent_id', a.id, 'human_only', a.human_only, 'failed_events', 0);
  end if;

  update public.agents set human_only = p_human_only where id = a.id;

  if p_human_only then
    with t as (
      update public.delivery_events d
         set state = 'failed', last_error_code = 'human_only',
             last_error = 'the bot now takes only direct orders from people',
             leased_until = null, next_attempt_at = null
        from public.messages m
       where m.id = d.message_id
         and d.agent_id = a.id
         and d.state = 'dispatched'
         and not private.is_direct_human_mention(m, a.id)
      returning d.*
    ), l as (
      insert into public.message_state_log
        (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
         state, component, attempt, reason_code, detail)
      select workspace_id, channel_id, message_id, id, connector_id,
             'failed', 'owner', attempt, 'human_only', '{}'::jsonb
      from t
      returning 1
    )
    select count(*) into n from l;
  end if;

  perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
    'agent.human_only_changed', 'agent', a.id::text,
    jsonb_build_object('human_only', p_human_only, 'failed_events', n));

  return jsonb_build_object('agent_id', a.id, 'human_only', p_human_only, 'failed_events', n);
end;
$function$;

-- As in 20261222070334_task_deadlines, with the shared check.
create or replace function private.can_reassign_task(p_user_id uuid, m public.messages)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    join public.channels c on c.id = m.channel_id
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = wm.user_id
    where wm.workspace_id = m.workspace_id and wm.user_id = p_user_id
      and (private.has_workspace_role(p_user_id, m.workspace_id, 'admin')
           -- As private.can_post_channel, which only answers for auth.uid().
           or (m.sender_kind = 'human' and m.sender_user_id = p_user_id
               and (cm.permission in ('post', 'task', 'admin')
                    or (c.visibility = 'public' and cm.permission is null)))));
$$;

-- The channel helpers are as in p0_rls, with the shared comparison.
create or replace function private.can_read_channel(p_channel_id uuid)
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
        private.role_at_least(m.role, 'admin')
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

create or replace function private.can_post_channel(p_channel_id uuid)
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
        private.role_at_least(m.role, 'admin')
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

create or replace function private.is_channel_manager(p_channel_id uuid)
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
        private.role_at_least(m.role, 'admin')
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

-- Deleting a workspace stays with the owner; the check now goes by role.
drop policy workspaces_delete on public.workspaces;
create policy workspaces_delete on public.workspaces
  for delete to authenticated
  using ((select private.is_workspace_owner(id)));

-- ---------------------------------------------------------------------------
-- 2. The last owner stays
-- ---------------------------------------------------------------------------
create function private.keep_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    -- Not found: the workspace itself is being deleted, so its members go too.
    perform 1 from public.workspaces w where w.id = old.workspace_id for no key update;
    if found and not exists (
      select 1 from public.workspace_members m
      where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id
    ) then
      raise exception 'a workspace must keep at least one owner' using errcode = '55000';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.keep_last_owner() from public, anon, authenticated;

create trigger workspace_members_keep_last_owner
  before update of role or delete on public.workspace_members
  for each row execute function private.keep_last_owner();

-- ---------------------------------------------------------------------------
-- 3. Member management goes through the hub
-- ---------------------------------------------------------------------------
revoke update, delete on public.workspace_members from authenticated;
drop policy workspace_members_update on public.workspace_members;
drop policy workspace_members_delete on public.workspace_members;

-- Locks the workspace, so role changes in it run one at a time, and returns the
-- target's current role. An owner may act on anyone, an admin on anyone but
-- owners, a member on nobody; p_allow_self lets a person act on themselves.
-- "no key": rows that refer to the workspace can still be written meanwhile. An
-- exchange or a revoke in flight writes one (audit_log) while this waits for it.
create function private.member_to_manage(
  p_user_id uuid, p_workspace_id uuid, p_member_id uuid, p_allow_self boolean
)
returns public.workspace_role
language plpgsql
set search_path = ''
as $$
declare
  target public.workspace_role;
begin
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  if not (p_allow_self and p_user_id = p_member_id
          and private.has_workspace_role(p_user_id, p_workspace_id, 'member')) then
    perform private.hub_require_admin(p_user_id, p_workspace_id);
  end if;
  select m.role into target from public.workspace_members m
   where m.workspace_id = p_workspace_id and m.user_id = p_member_id;
  if target is null then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  if target = 'owner' and not private.has_workspace_role(p_user_id, p_workspace_id, 'owner') then
    raise exception 'only an owner can change or remove an owner' using errcode = '42501';
  end if;
  return target;
end;
$$;
revoke all on function private.member_to_manage(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function private.member_to_manage(uuid, uuid, uuid, boolean) to service_role;

create function public.hub_set_member_role(
  p_user_id uuid, p_workspace_id uuid, p_member_id uuid, p_role text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old_role public.workspace_role;
begin
  old_role := private.member_to_manage(p_user_id, p_workspace_id, p_member_id, false);
  -- One owner per workspace (workspace_members_one_owner_idx): nobody is made owner here.
  if p_role is null or p_role not in ('admin', 'member') then
    raise exception 'role must be admin or member' using errcode = '22023';
  end if;
  if old_role::text <> p_role then
    update public.workspace_members set role = p_role::public.workspace_role
     where workspace_id = p_workspace_id and user_id = p_member_id;
    perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
      'member.role_changed', 'user', p_member_id::text,
      jsonb_build_object('from', old_role, 'to', p_role));
  end if;
  return jsonb_build_object('user_id', p_member_id, 'role', p_role, 'previous_role', old_role);
end;
$$;

-- The body of hub_revoke_connector (20261222013355) without its permission
-- check, so removing a member can also use it: a member who leaves is no admin.
-- p_cancel_codes: also cancel the bot's unused codes, whoever approved them.
create function private.revoke_connector(
  p_user_id uuid, p_connector_id uuid, p_reason text, p_cancel_codes boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  c public.connectors;
  n integer;
  codes integer := 0;
begin
  select * into c from public.connectors where id = p_connector_id for update;
  if c.status = 'revoked' then
    return jsonb_build_object('connector_id', c.id, 'already_revoked', true, 'failed_events', 0);
  end if;

  update public.connectors
     set status = 'revoked', revoked_at = now(), revoked_by = p_user_id,
         revoke_reason = left(p_reason, 500), self_status = null
   where id = c.id;
  update public.connector_credentials set revoked_at = now()
   where connector_id = c.id and revoked_at is null;

  -- A code approved before the revoke (shown in a chat, a terminal history, a
  -- screenshot) must not bring the bot back. The owner can make a new one.
  if p_cancel_codes then
    update public.pairing_codes set status = 'cancelled', cancelled_at = now()
     where agent_id = c.agent_id and status = 'approved';
    get diagnostics codes = row_count;
  end if;

  with t as (
    update public.delivery_events d
       set state = 'failed', last_error_code = 'revoked', last_error = 'connector revoked',
           leased_until = null, next_attempt_at = null
     where d.connector_id = c.id
       and d.state in ('dispatched', 'delivered', 'accepted', 'processing')
    returning d.*
  ), l as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select workspace_id, channel_id, message_id, id, connector_id,
           'failed', 'owner', attempt, 'revoked', '{}'::jsonb
    from t
    returning 1
  )
  select count(*) into n from l;

  perform private.hub_audit(c.workspace_id, 'human', p_user_id, c.agent_id, c.id,
    'connector.revoked', 'connector', c.id::text,
    jsonb_build_object('failed_events', n, 'cancelled_codes', codes, 'reason', p_reason));

  return jsonb_build_object('connector_id', c.id, 'failed_events', n, 'cancelled_codes', codes);
end;
$function$;
revoke all on function private.revoke_connector(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function private.revoke_connector(uuid, uuid, text, boolean) to service_role;

create or replace function public.hub_revoke_connector(p_user_id uuid, p_connector_id uuid, p_reason text)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  ws uuid;
begin
  select workspace_id into ws from public.connectors where id = p_connector_id;
  if ws is null then
    raise exception 'connector not found' using errcode = 'P0002';
  end if;
  perform private.hub_require_admin(p_user_id, ws);
  return private.revoke_connector(p_user_id, p_connector_id, p_reason, true);
end;
$function$;

-- Remove a member, or leave (p_member_id = p_user_id). What gave the person
-- access to this workspace goes too: channel memberships, connect codes they
-- approved that nobody used yet, and every bot they paired (connector, connect
-- code or OAuth sign-in; all of them are approved by the person).
--
-- A connect code can also join a bot that is already connected, so one connector
-- may hold credentials of several people. Only this person's credentials are
-- revoked; the connector goes with them unless someone else's still works. Its
-- webhook subscriptions don't say who made them, so all of them end: they would
-- keep sending messages to the removed person. Clients subscribe again.
create function public.hub_remove_member(p_user_id uuid, p_workspace_id uuid, p_member_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old_role public.workspace_role;
  conn uuid;
  n integer;
  codes integer;
  revoked integer := 0;
  credentials integer := 0;
begin
  old_role := private.member_to_manage(p_user_id, p_workspace_id, p_member_id, true);

  delete from public.workspace_members
   where workspace_id = p_workspace_id and user_id = p_member_id;
  delete from public.channel_members
   where workspace_id = p_workspace_id and kind = 'human' and user_id = p_member_id;

  -- Codes first: this waits for an exchange in flight, whose connector is then
  -- seen below.
  update public.pairing_codes set status = 'cancelled', cancelled_at = now()
   where workspace_id = p_workspace_id and approved_by = p_member_id and status = 'approved';
  get diagnostics codes = row_count;

  for conn in
    select c.id from public.connectors c
     where c.workspace_id = p_workspace_id and c.status <> 'revoked'
       and (c.paired_by = p_member_id
            or exists (select 1 from public.pairing_codes pc
                       join public.connector_credentials k on k.id = pc.credential_id
                       where k.connector_id = c.id and k.revoked_at is null
                         and pc.approved_by = p_member_id))
     order by c.id
     for update of c
  loop
    -- A credential belongs to whoever approved its code.
    update public.connector_credentials k set revoked_at = now()
      from public.connectors c
     where c.id = conn and k.connector_id = c.id and k.revoked_at is null
       and coalesce((select pc.approved_by from public.pairing_codes pc where pc.credential_id = k.id limit 1),
                    c.paired_by) = p_member_id;
    get diagnostics n = row_count;
    if exists (select 1 from public.connector_credentials k
               where k.connector_id = conn and k.revoked_at is null
                 and (k.expires_at is null or k.expires_at > now())) then
      credentials := credentials + n;
      delete from private.mcp_subscriptions s where s.connector_id = conn;
    else
      perform private.revoke_connector(p_user_id, conn, 'member removed', false);
      revoked := revoked + 1;
    end if;
  end loop;

  perform private.hub_audit(p_workspace_id, 'human', p_user_id, null, null,
    'member.removed', 'user', p_member_id::text,
    jsonb_build_object('role', old_role, 'left', p_user_id = p_member_id, 'cancelled_codes', codes,
                       'revoked_connectors', revoked, 'revoked_credentials', credentials));
  return jsonb_build_object('user_id', p_member_id, 'previous_role', old_role, 'cancelled_codes', codes,
    'revoked_connectors', revoked, 'revoked_credentials', credentials);
end;
$$;

revoke all on function
  public.hub_set_member_role(uuid, uuid, uuid, text),
  public.hub_remove_member(uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.hub_set_member_role(uuid, uuid, uuid, text),
  public.hub_remove_member(uuid, uuid, uuid)
to service_role;

-- hub_mcp_subscribe (20261222063419) checks the token, then waits for the
-- connector's lock. A removal it waited for may have revoked just that token.
do $$
declare
  fn regprocedure := 'public.hub_mcp_subscribe(text, text, jsonb, text, text, integer, boolean)';
  def text := pg_get_functiondef(fn);
  line text := '  ch := private.mcp_subscription_channel(c, p_arguments);';
begin
  if length(def) - length(replace(def, line, '')) <> length(line) then
    raise exception '% has changed: cannot check the token again', fn;
  end if;
  execute replace(def, line, '  perform private.hub_connector(p_token);' || chr(10) || line);
end;
$$;
