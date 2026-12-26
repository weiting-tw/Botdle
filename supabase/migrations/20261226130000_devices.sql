-- Where am I signed in, and sign out there: the devices of one's own account, and the AI
-- assistants that signed in through OAuth. auth.sessions itself stays closed: these functions
-- answer for the person of the token only, and leave out the IP address.
--
-- Changes no data. Apply it before publishing the web page that calls it; no edge function
-- needs a deploy.

-- Which sign-in is asking, for a person on the web page. The token of a device that was signed
-- out is still accepted until it expires, so whatever lets a device act on the person's other
-- sign-ins (or keep something for later, like a push subscription) asks here first.
create function private.signed_in_now()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if (select auth.uid()) is null or (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'sign in on the web page' using errcode = '42501';
  end if;
  select s.id into sid from auth.sessions s
   where s.user_id = (select auth.uid()) and s.id::text = (select auth.jwt() ->> 'session_id')
     and s.oauth_client_id is null and (s.not_after is null or s.not_after > now());
  if sid is null then
    raise exception 'signed_out: this device is signed out' using errcode = '28000';
  end if;
  return sid;
end;
$$;

-- One of a person's devices at a time: two that sign each other out don't wait for each other,
-- and the second finds itself signed out. Hence the lock before the question who is asking.
create function private.sign_ins_begin()
returns uuid
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('botdle.sign_ins:' || (select auth.uid())::text, 0));
  return private.signed_in_now();
end;
$$;

-- The one place where Botdle ends sign-ins. Auth's refresh tokens go with the row.
--
-- Whatever belongs to one sign-in goes the same way: its table has
--   session_id uuid not null references auth.sessions (id) on delete cascade
-- (push subscriptions, docs/push-notifications.md). Then it is gone too when Auth itself deletes
-- the row, as the sign-out button does, or with the account. supabase/tests/devices.sql and
-- http_devices.py show both. What has to happen besides that goes here.
create function private.end_sign_ins(p_user_id uuid, p_session_ids uuid[])
returns integer
language plpgsql
set search_path = ''
as $$
declare
  n integer;
begin
  delete from auth.sessions s where s.user_id = p_user_id and s.id = any (p_session_ids);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The OAuth clients (AI assistants) of a person, with the connection of the bot that stands for
-- each, while it is not revoked. use: a sign-in from before the revoke can do nothing any more
-- (private.mcp_token_for).
create function private.assistant_sign_ins(p_user_id uuid)
returns table (session_id uuid, client_id uuid, connector_id uuid, signed_in_at timestamptz, last_used_at timestamptz, use boolean)
language sql
stable
set search_path = ''
as $$
  select s.id, s.oauth_client_id, case when c.status <> 'revoked' then c.id end,
         s.created_at, greatest(s.refreshed_at at time zone 'utc', s.updated_at, s.created_at),
         c.id is null or c.status <> 'revoked' or s.created_at > c.revoked_at
    from auth.sessions s
    left join private.mcp_connectors m on m.user_id = s.user_id and m.client_id = s.oauth_client_id
    left join public.connectors c on c.id = m.connector_id
   where s.user_id = p_user_id and s.oauth_client_id is not null and (s.not_after is null or s.not_after > now());
$$;

-- {devices: [{id, user_agent, signed_in_at, last_used_at, current}],
--  assistants: [{session_id, name, signed_in_at, last_used_at, connector_id, workspace_id, workspace, handle}]}
-- An assistant is there once, however often it signed in. With a connector_id it is stopped as
-- every bot is (hub_revoke_connector); without one, by sign_out_device(session_id).
-- last_used_at moves when a device renews its token, about once an hour while it is open.
create function public.my_sign_ins()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := private.signed_in_now();
  uid uuid := (select auth.uid());
begin
  return jsonb_build_object(
    'devices', (
      select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'user_agent', d.user_agent, 'signed_in_at', d.created_at,
                                                   'last_used_at', d.used, 'current', d.id = me)
                                order by d.id = me desc, d.used desc, d.id), '[]'::jsonb)
        from (select s.id, left(s.user_agent, 500) as user_agent, s.created_at,
                     greatest(s.refreshed_at at time zone 'utc', s.updated_at, s.created_at) as used
                from auth.sessions s
               where s.user_id = uid and s.oauth_client_id is null and (s.not_after is null or s.not_after > now())) d),
    'assistants', (
      select coalesce(jsonb_agg(jsonb_build_object('session_id', x.session_id, 'name', left(o.client_name, 200), 'signed_in_at', x.signed_in_at,
                                                   'last_used_at', x.used, 'connector_id', x.connector_id, 'workspace_id', w.id,
                                                   'workspace', w.name, 'handle', a.handle)
                                order by x.used desc, x.session_id), '[]'::jsonb)
        from (select distinct on (i.client_id) i.*, max(i.last_used_at) over (partition by i.client_id) as used
                from private.assistant_sign_ins(uid) i where i.use
               order by i.client_id, i.signed_in_at desc, i.session_id) x
        join auth.oauth_clients o on o.id = x.client_id
        left join public.connectors c on c.id = x.connector_id
        left join public.agents a on a.id = c.agent_id
        left join public.workspaces w on w.id = c.workspace_id));
end;
$$;

-- Ends one sign-in: {signed_out: how many}. 0 for one that is over already (pressed twice), is
-- someone else's or never was: the answer doesn't say which. Not the one that asks, which has
-- more to do on the device itself (the sign-out button). Of an assistant all its sign-ins go,
-- unless its bot is still connected: then only hub_revoke_connector stops it, webhooks included.
create function public.sign_out_device(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.sign_ins_begin();
  uid uuid := (select auth.uid());
  ids uuid[];
begin
  if p_session_id = me then
    raise exception 'this device signs out by itself' using errcode = '22023';
  end if;
  select array_agg(s.id) into ids from auth.sessions s where s.id = p_session_id and s.user_id = uid and s.oauth_client_id is null;
  if ids is null then
    select array_agg(i.session_id) into ids from private.assistant_sign_ins(uid) i
     where i.connector_id is null
       and i.client_id = (select s.oauth_client_id from auth.sessions s where s.id = p_session_id and s.user_id = uid);
  end if;
  return jsonb_build_object('signed_out', private.end_sign_ins(uid, ids));
end;
$$;

-- Ends every other device's sign-in. AI assistants and bots go on.
create function public.sign_out_other_devices()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.sign_ins_begin();
  uid uuid := (select auth.uid());
begin
  return jsonb_build_object('signed_out', private.end_sign_ins(uid, array(
    select s.id from auth.sessions s where s.user_id = uid and s.id <> me and s.oauth_client_id is null)));
end;
$$;

revoke all on function private.signed_in_now(), private.sign_ins_begin(), private.end_sign_ins(uuid, uuid[]),
  private.assistant_sign_ins(uuid), public.my_sign_ins(), public.sign_out_device(uuid), public.sign_out_other_devices()
from public, anon, authenticated, service_role;
grant execute on function public.my_sign_ins(), public.sign_out_device(uuid), public.sign_out_other_devices() to authenticated;
