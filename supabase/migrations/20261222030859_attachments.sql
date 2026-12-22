-- Images and videos in messages.
--
-- Files live in one private Storage bucket, `attachments`, at
--   <workspace_id>/<channel_id>/<uuid>-<ascii-name>
-- There are no Storage policies for anon or authenticated, so nobody reaches
-- the bucket directly. The `api` and `mcp` Edge Functions (service role) hand
-- out signed upload URLs after the checks below, and signed download URLs only
-- for files attached to messages the caller may read.
--
--   * hub_attachment_slot (bots) and attachment_slot_for_me (signed-in
--     people): may this bot or person post in the channel, is the type allowed
--     and the size within its limit. Returns the path to upload to.
--   * A BEFORE INSERT trigger on messages checks every attachment, for people
--     (direct insert under RLS) and bots (hub_send_message) alike: the path is
--     under this message's workspace and channel, the object was uploaded, and
--     its stored type and size are allowed and match what the sender said.
--     It keeps only {path, name, mime, size}, with type and size from Storage.
--   * hub_send_message takes attachments; a message may have attachments and
--     no text.
--   * hub_message_attachments gives the files of messages by id; the
--     functions add them, with signed URLs, to what hub_poll (the message and
--     "recent") and hub_bot_read return.
--
-- Allowed: png, jpeg, webp, gif up to 10 MB; mp4, webm up to 50 MB; at most
-- 10 per message.

-- ---------------------------------------------------------------------------
-- 1. Bucket
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attachments', 'attachments', false, 52428800,
        array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Rules
-- ---------------------------------------------------------------------------
-- Largest size in bytes for a type, or null when the type is not allowed.
create function private.attachment_max_size(p_mime text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_mime in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') then 10485760
    when p_mime in ('video/mp4', 'video/webm') then 52428800
  end::bigint;
$$;

-- Checks the type and size a client declares and returns where to upload.
-- The key is ASCII only (Storage refuses some characters); the original name
-- is kept in the message.
create function private.attachment_slot(
  p_workspace_id uuid, p_channel_id uuid, p_name text, p_mime text, p_size bigint
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  mime text := lower(trim(coalesce(p_mime, '')));
  lim bigint := private.attachment_max_size(lower(trim(coalesce(p_mime, ''))));
  base text;
begin
  if lim is null then
    raise exception 'file type "%" is not allowed: use png, jpeg, webp or gif images (up to 10 MB) or mp4 or webm videos (up to 50 MB)',
      coalesce(nullif(p_mime, ''), '(none)') using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 then
    raise exception 'size (in bytes) is required' using errcode = '22023';
  end if;
  if p_size > lim then
    raise exception 'file is % bytes, over the % MB limit for %', p_size, lim / 1048576, mime
      using errcode = '22023';
  end if;
  base := lower(regexp_replace(coalesce(p_name, ''), '[^A-Za-z0-9._-]+', '-', 'g'));
  base := left(regexp_replace(base, '^[-.]+|[-.]+$', '', 'g'), 60);
  if base = '' then
    base := 'file';
  end if;
  return jsonb_build_object(
    'path', p_workspace_id || '/' || p_channel_id || '/' || gen_random_uuid() || '-' || base,
    'name', coalesce(nullif(left(trim(coalesce(p_name, '')), 200), ''), base),
    'mime', mime, 'size', p_size, 'max_size', lim);
end;
$$;

-- Checks attachments as written by a client and returns them as stored:
-- [{path, name, mime, size}], type and size taken from Storage.
create function private.attachments_check(p_workspace_id uuid, p_channel_id uuid, p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a jsonb;
  p text;
  nm text;
  obj_mime text;
  obj_size bigint;
  lim bigint;
  ws_prefix text := p_workspace_id || '/';
  ch_prefix text := p_workspace_id || '/' || p_channel_id || '/';
  result jsonb := '[]'::jsonb;
begin
  if p_items is null or p_items = 'null'::jsonb then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 10 then
    raise exception 'at most 10 attachments per message' using errcode = '22023';
  end if;
  for a in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(a) <> 'object' or jsonb_typeof(a->'path') is distinct from 'string' then
      raise exception 'each attachment needs a path (from the upload slot)' using errcode = '22023';
    end if;
    p := a->>'path';
    if left(p, length(ws_prefix)) <> ws_prefix then
      raise exception 'attachment % is not from this workspace', p using errcode = '42501';
    end if;
    if left(p, length(ch_prefix)) <> ch_prefix then
      raise exception 'attachment % was uploaded for another channel', p using errcode = '42501';
    end if;
    if p !~ ('^' || ch_prefix || '[0-9a-f-]{36}-[a-z0-9._-]{1,60}$') then
      raise exception 'attachment path % was not made by the upload slot', p using errcode = '22023';
    end if;

    select o.metadata->>'mimetype', (o.metadata->>'size')::bigint
      into obj_mime, obj_size
    from storage.objects o
    where o.bucket_id = 'attachments' and o.name = p;
    if obj_size is null then
      raise exception 'attachment % was not uploaded (or the upload did not finish)', p using errcode = 'P0002';
    end if;
    obj_mime := lower(coalesce(obj_mime, ''));
    lim := private.attachment_max_size(obj_mime);
    if lim is null then
      raise exception 'attachment % has type "%", which is not allowed', p, obj_mime using errcode = '22023';
    end if;
    if obj_size > lim then
      raise exception 'attachment % is % bytes, over the % MB limit for %', p, obj_size, lim / 1048576, obj_mime
        using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(a->'mime'), 'null') <> 'null' and lower(a->>'mime') <> obj_mime then
      raise exception 'attachment % was uploaded as %, not %', p, obj_mime, a->>'mime' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(a->'size'), 'null') <> 'null'
       and (jsonb_typeof(a->'size') <> 'number' or (a->>'size')::numeric <> obj_size) then
      raise exception 'attachment % is % bytes, not %', p, obj_size, a->>'size' using errcode = '22023';
    end if;

    nm := case when jsonb_typeof(a->'name') = 'string' then a->>'name' end;
    nm := left(trim(regexp_replace(coalesce(nm, ''), '[[:cntrl:]]', '', 'g')), 200);
    if nm = '' then
      nm := substr(p, length(ch_prefix) + 38);
    end if;
    result := result || jsonb_build_array(jsonb_build_object('path', p, 'name', nm, 'mime', obj_mime, 'size', obj_size));
  end loop;
  return result;
end;
$$;

create function private.messages_check_attachments()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.attachments := private.attachments_check(new.workspace_id, new.channel_id, new.attachments);
  return new;
end;
$$;

revoke all on function private.attachment_max_size(text) from public, anon, authenticated;
revoke all on function private.attachment_slot(uuid, uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function private.attachments_check(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.messages_check_attachments() from public, anon, authenticated;

create trigger messages_check_attachments
  before insert on public.messages
  for each row execute function private.messages_check_attachments();

-- ---------------------------------------------------------------------------
-- 3. Upload slots
-- ---------------------------------------------------------------------------
-- A bot asks where to upload a file for a channel (or for its reply to an event).
create function public.hub_attachment_slot(
  p_token text, p_channel_id uuid, p_reply_to_event_id bigint, p_name text, p_mime text, p_size bigint
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  ch_id uuid := p_channel_id;
begin
  if p_reply_to_event_id is not null then
    select d.channel_id into ch_id from public.delivery_events d
    where d.id = p_reply_to_event_id and d.connector_id = c.id;
    if ch_id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
  end if;
  if ch_id is null then
    raise exception 'channel_id or reply_to_event_id required' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = ch_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;
  return private.attachment_slot(c.workspace_id, ch_id, p_name, p_mime, p_size)
         || jsonb_build_object('channel_id', ch_id);
end;
$$;

-- A signed-in person asks the same. Called by the api function with the
-- person's own access token, so the channel rule is the RLS one.
create function public.attachment_slot_for_me(p_channel_id uuid, p_name text, p_mime text, p_size bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  if (select auth.uid()) is null or (select auth.jwt() ->> 'client_id') is not null
     or not private.can_post_channel(p_channel_id) then
    raise exception 'you cannot post in this channel' using errcode = '42501';
  end if;
  select c.workspace_id into ws from public.channels c where c.id = p_channel_id;
  return private.attachment_slot(ws, p_channel_id, p_name, p_mime, p_size)
         || jsonb_build_object('channel_id', p_channel_id);
end;
$$;

-- The attachments of one of this connector's events (fresh URLs after a restart).
create function public.hub_event_attachments(p_token text, p_event_id bigint)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  att jsonb;
begin
  select m.attachments into att
  from public.delivery_events d join public.messages m on m.id = d.message_id
  where d.id = p_event_id and d.connector_id = c.id;
  if att is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('event_id', p_event_id, 'attachments', att);
end;
$$;

-- One attachment, if it is on a message in a channel this bot is in.
create function public.hub_bot_attachment(p_token text, p_path text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  ch uuid;
  att jsonb;
begin
  if coalesce(p_path, '') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}-[a-z0-9._-]{1,60}$' then
    raise exception 'not an attachment path' using errcode = '22023';
  end if;
  ch := split_part(p_path, '/', 2)::uuid;
  if not exists (select 1 from public.channel_members cm
                 where cm.channel_id = ch and cm.kind = 'agent' and cm.agent_id = c.agent_id) then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  select x.value into att
  from public.messages m, jsonb_array_elements(m.attachments) x
  where m.channel_id = ch and m.workspace_id = c.workspace_id
    and m.attachments @> jsonb_build_array(jsonb_build_object('path', p_path))
    and x.value->>'path' = p_path
  limit 1;
  if att is null then
    raise exception 'no message in that channel has this attachment' using errcode = 'P0002';
  end if;
  return att;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sending with attachments
-- ---------------------------------------------------------------------------
-- Dropped and made again with one more argument (a default keeps the six
-- argument calls in hosted echo, the test bot and the deployed functions working).
drop function public.hub_send_message(text, uuid, text, text, bigint, text);

create function public.hub_send_message(
  p_token text, p_channel_id uuid, p_body text, p_idempotency_key text,
  p_reply_to_event_id bigint, p_type text, p_attachments jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  parent public.messages;
  msg public.messages;
  ch_id uuid := p_channel_id;
  mtype public.message_type;
  new_hop smallint := 1;
  dup boolean := false;
  att jsonb := coalesce(p_attachments, '[]'::jsonb);
begin
  if jsonb_typeof(att) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if coalesce(trim(p_body), '') = '' and jsonb_array_length(att) = 0 then
    raise exception 'body required' using errcode = '22023';
  end if;
  begin
    mtype := coalesce(nullif(p_type, ''), 'text')::public.message_type;
  exception when invalid_text_representation then
    raise exception 'bad message type' using errcode = '22023';
  end;
  if mtype = 'approval_request' then
    raise exception 'approval requests are not in the MVP' using errcode = '22023';
  end if;

  if p_reply_to_event_id is not null then
    select * into d from public.delivery_events
    where id = p_reply_to_event_id and connector_id = c.id for update;
    if d.id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
    select * into parent from public.messages where id = d.message_id;
    ch_id := d.channel_id;
    new_hop := least(parent.hop + 1, 100);
  end if;

  if ch_id is null then
    raise exception 'channel_id or reply_to_event_id required' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = ch_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;

  if p_idempotency_key is not null then
    select * into msg from public.messages
    where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
      and sender_kind = 'agent';
    dup := msg.id is not null;
  end if;

  if not dup then
    begin
      -- The messages_check_attachments trigger checks and rewrites `attachments`.
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, attachments)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, coalesce(p_body, ''), new_hop, left(p_idempotency_key, 200), att)
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      dup := true;
    end;
  end if;

  if d.id is not null and d.state not in ('replied', 'failed', 'timeout') then
    if d.state = 'dispatched' then
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
    end if;
    update public.delivery_events
       set state = 'replied', reply_message_id = msg.id, leased_until = null, next_attempt_at = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'replied', 'connector', d.attempt, null, jsonb_build_object('reply_message_id', msg.id));
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Reading attachments
-- ---------------------------------------------------------------------------
-- Attachments of the given messages, keyed by message id (only messages that
-- have any). hub_poll and hub_bot_read stay as they are: the api and mcp
-- functions pass the message ids those just returned to a bot (so ones it may
-- read) and add the files and their signed URLs. A path outside the message's
-- own workspace/channel folder is never returned.
create function public.hub_message_attachments(p_message_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(m.id, f.items), '{}'::jsonb)
  from public.messages m
  cross join lateral (
    select jsonb_agg(a order by n) as items
    from jsonb_array_elements(m.attachments) with ordinality as e(a, n)
    where a->>'path' like m.workspace_id::text || '/' || m.channel_id::text || '/%'
  ) f
  where m.id = any (p_message_ids[1:500])
    and jsonb_array_length(m.attachments) > 0
    and f.items is not null;
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
revoke all on function public.hub_attachment_slot(text, uuid, bigint, text, text, bigint) from public, anon, authenticated;
revoke all on function public.hub_event_attachments(text, bigint) from public, anon, authenticated;
revoke all on function public.hub_bot_attachment(text, text) from public, anon, authenticated;
revoke all on function public.hub_message_attachments(uuid[]) from public, anon, authenticated;
revoke all on function public.hub_send_message(text, uuid, text, text, bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.attachment_slot_for_me(uuid, text, text, bigint) from public, anon;
grant execute on function public.hub_attachment_slot(text, uuid, bigint, text, text, bigint) to service_role;
grant execute on function public.hub_event_attachments(text, bigint) to service_role;
grant execute on function public.hub_bot_attachment(text, text) to service_role;
grant execute on function public.hub_message_attachments(uuid[]) to service_role;
grant execute on function public.hub_send_message(text, uuid, text, text, bigint, text, jsonb) to service_role;
grant execute on function public.attachment_slot_for_me(uuid, text, text, bigint) to authenticated;
-- hub_attachment_slot runs as service_role and builds the path with these.
grant execute on function private.attachment_max_size(text), private.attachment_slot(uuid, uuid, text, text, bigint)
to service_role;
