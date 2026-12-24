-- Emoji on messages, so that "got it" needs no message of its own.
--
-- 1. message_reactions: one row per (message, person or bot, emoji). Who may
--    read a channel sees who reacted; who may post in it may react, as themselves,
--    and take their own back. A reaction is not a message: it wakes no bot, has no
--    hop and doesn't count towards a channel's budget.
-- 2. A bot reacts by ending an event with "read" and an emoji, in place of a reply
--    that says nothing: hub_report_status, detail.reaction. Not for a task, which
--    needs a result.
-- 3. Bots are told what people put on their messages: a thumbs-up can be the
--    answer to a question. hub_poll has `reactions` on each event, hub_bot_read
--    on each message.
--
-- The emoji is stored in the clear, also while message text is encrypted
-- (20261223180000_message_encryption): like who wrote when, it can be seen in a
-- stolen copy of the database. What the message says can't.
--
-- Pages and connectors from before this keep working, and new connectors work
-- with a hub from before it: that one ends the event as read, without an emoji.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
-- One emoji and nothing else, or a reaction would be a way to write past the
-- rules for messages: a symbol, with a skin tone or variation selector, joined
-- ones (families, professions), or a flag.
create function private.is_one_emoji(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text ~ ('^([\u2190-\u2BFF\u3030\u303D\u3297\u3299\U0001F000-\U0001FAFF][\uFE0F\U0001F3FB-\U0001F3FF]{0,2}'
    || '(\u200D[\u2190-\u2BFF\U0001F000-\U0001FAFF][\uFE0F\U0001F3FB-\U0001F3FF]{0,2}){0,3}'
    || '|[\U0001F1E6-\U0001F1FF]{2})$');
$$;
revoke all on function private.is_one_emoji(text) from public, anon;
grant execute on function private.is_one_emoji(text) to authenticated, service_role;

create table public.message_reactions (
  id uuid primary key default gen_random_uuid(),
  -- These two come from the message, whatever the client says.
  workspace_id uuid not null,
  channel_id uuid not null,
  message_id uuid not null,
  emoji text not null check (private.is_one_emoji(emoji)),
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid,
  created_at timestamptz not null default now(),
  check (num_nonnulls(user_id, agent_id) = 1),
  unique (message_id, user_id, emoji),
  unique (message_id, agent_id, emoji),
  foreign key (channel_id, message_id) references public.messages (channel_id, id) on delete cascade,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade
);
create index message_reactions_channel_created_idx on public.message_reactions (channel_id, created_at);
create index message_reactions_message_idx on public.message_reactions (channel_id, message_id);
create index message_reactions_user_idx on public.message_reactions (user_id);
create index message_reactions_agent_idx on public.message_reactions (workspace_id, agent_id);

-- Runs before the policy is checked. For a message that isn't there, and for a
-- notice ("Orca joined"), the channel stays empty and the policy refuses it, in
-- the same words as for a message this person may not see.
create function private.message_reactions_fill()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.workspace_id := null;
  new.channel_id := null;
  select m.workspace_id, m.channel_id into new.workspace_id, new.channel_id
    from public.messages m where m.id = new.message_id and m.sender_kind <> 'system';
  if (select count(*) from public.message_reactions r
       where r.message_id = new.message_id and (r.user_id = new.user_id or r.agent_id = new.agent_id)) >= 10 then
    raise exception 'too many reactions to one message' using errcode = '54000';
  end if;
  return new;
end;
$$;
create trigger message_reactions_fill
  before insert on public.message_reactions
  for each row execute function private.message_reactions_fill();

-- Open pages already listen to `messages`, so that a changed message is how they
-- hear of a reaction. The new table is not in the Realtime publication: a page
-- that asks for a table Realtime doesn't know loses its live connection, and
-- Realtime sends deletes to everyone, whatever the policies say.
alter table public.messages add column reacted_at timestamptz;
create function private.message_reactions_touch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.messages set reacted_at = clock_timestamp() where id = coalesce(new.message_id, old.message_id);
  return null;
end;
$$;
create trigger message_reactions_touch
  after insert or delete on public.message_reactions
  for each row execute function private.message_reactions_touch();
revoke all on function private.message_reactions_fill(), private.message_reactions_touch() from public, anon, authenticated;

alter table public.message_reactions enable row level security;
revoke all on public.message_reactions from public, anon, authenticated;
grant select, delete on public.message_reactions to authenticated;
grant insert (message_id, emoji, user_id) on public.message_reactions to authenticated;
grant select, insert, update, delete on public.message_reactions to service_role;
create policy message_reactions_select on public.message_reactions
  for select to authenticated
  using ((select private.can_read_channel(channel_id)));
create policy message_reactions_insert on public.message_reactions
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.can_post_channel(channel_id)));
create policy message_reactions_delete on public.message_reactions
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id)));
create policy no_oauth_clients on public.message_reactions
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- ---------------------------------------------------------------------------
-- 2. A bot ends an event with an emoji
-- ---------------------------------------------------------------------------
-- Same as in 20261223170000_read_without_reply, plus detail.reaction for "read".
create or replace function public.hub_report_status(
  p_token text, p_event_id bigint, p_state text, p_reason text, p_detail jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  st public.lifecycle_state;
  rc public.reason_code;
  emoji text := case when p_state = 'read' then nullif(btrim(p_detail->>'reaction'), '') end;
begin
  if p_state is null or p_state not in ('accepted', 'processing', 'failed', 'read') then
    raise exception 'state must be accepted, processing, failed or read' using errcode = '22023';
  end if;
  -- "read" is not a state of its own: the event is answered, by nothing or by
  -- an emoji.
  st := case p_state when 'read' then 'replied' else p_state end::public.lifecycle_state;
  begin
    rc := nullif(p_reason, '')::public.reason_code;
  exception when invalid_text_representation then
    rc := 'other';
  end;
  if st = 'failed' and rc is null then
    rc := 'other';
  end if;

  select * into d from public.delivery_events where id = p_event_id and connector_id = c.id for update;
  if d.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;

  if p_state = 'read' and (select m.type from public.messages m where m.id = d.message_id) = 'task_request' then
    raise exception 'a task needs a reply with its result' using errcode = '22023';
  end if;
  if emoji is not null and not private.is_one_emoji(emoji) then
    raise exception 'reaction must be one emoji' using errcode = '22023';
  end if;
  if emoji is not null and not exists (
    select 1 from public.channel_members cm
    where cm.channel_id = d.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
      and cm.permission in ('post', 'task')
  ) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;

  -- A time-out only says that nothing had come yet, so "read" still ends it.
  if private.hub_state_rank(d.state) >= private.hub_state_rank(st)
     and not (p_state = 'read' and d.state = 'timeout') then
    return jsonb_build_object('event_id', d.id, 'state', d.state, 'changed', false);
  end if;

  if d.state = 'dispatched' then
    -- Reporting progress implies receipt.
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
  end if;

  update public.delivery_events
     set state = st, leased_until = null, next_attempt_at = null,
         last_error_code = case st when 'failed' then rc when 'replied' then null else last_error_code end,
         last_error = case st when 'failed' then left(coalesce(p_detail->>'message', p_reason), 2000) when 'replied' then null else last_error end
   where id = d.id;

  if emoji is not null then
    insert into public.message_reactions (message_id, emoji, agent_id) values (d.message_id, emoji, c.agent_id)
    on conflict do nothing;
  end if;

  perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
    st, case when st = 'processing' then 'agent' else 'connector' end::public.lifecycle_component,
    d.attempt, case when st = 'failed' then rc else null end,
    case when jsonb_typeof(p_detail) = 'object' then p_detail - 'body' - 'reaction' else '{}'::jsonb end
      || case when p_state = 'read' then '{"no_reply": true}'::jsonb else '{}'::jsonb end
      || case when emoji is not null then jsonb_build_object('reaction', emoji) else '{}'::jsonb end);

  if st = 'failed' and rc in ('model_auth_failed') then
    update public.connectors set self_status = 'model_auth_failed', last_error_code = rc where id = c.id;
  elsif p_state = 'read' then
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  return jsonb_build_object('event_id', d.id, 'state', st, 'changed', true)
    || case when emoji is not null then jsonb_build_object('reaction', emoji) else '{}'::jsonb end;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Bots see reactions
-- ---------------------------------------------------------------------------
-- What people put on this bot's messages in a channel since it last wrote there,
-- the newest 8, oldest first. Not what bots did: their emoji ends a conversation.
-- Nor what is on a request for approval: only the decision on it answers that.
create function private.reactions_to(p_agent_id uuid, p_channel_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'emoji', r.emoji, 'created_at', r.created_at,
           'sender', private.hub_sender(r.workspace_id, 'human', r.user_id, null, null),
           'message', jsonb_build_object('id', r.message_id, 'body', left(r.body, 200), 'truncated', char_length(r.body) > 200))
         order by r.created_at), '[]'::jsonb)
    from (select x.*, private.message_text(m) as body
            from public.message_reactions x
            join public.messages m on m.id = x.message_id
           where x.channel_id = p_channel_id and x.user_id is not null and m.sender_agent_id = p_agent_id
             and m.type <> 'approval_request'
             and x.created_at > coalesce((select max(o.created_at) from public.messages o
                                           where o.channel_id = p_channel_id and o.sender_agent_id = p_agent_id), '-infinity')
           order by x.created_at desc limit 8) r;
$$;

-- Everything on one message, for read_channel. `sender` is who it is, as on a
-- message there; `from` is the same in short: a bot's @handle, or a person's name
-- and role (the role alone without a name).
create function private.reactions_on(p_message_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'emoji', r.emoji, 'from', coalesce('@' || a.handle, s.sender->>'display_name'), 'sender', s.sender)
         order by r.created_at), '[]'::jsonb)
    from public.message_reactions r
    left join public.agents a on a.id = r.agent_id
   cross join lateral (select private.hub_sender(r.workspace_id,
           case when r.agent_id is null then 'human' else 'agent' end::public.sender_kind,
           r.user_id, a.handle, a.display_name) as sender) s
   where r.message_id = p_message_id;
$$;
revoke all on function private.reactions_to(uuid, uuid), private.reactions_on(uuid) from public, anon, authenticated;
grant execute on function private.reactions_to(uuid, uuid), private.reactions_on(uuid) to service_role;

-- As in 20261222065831_bot_join_notices: add just that to the two long
-- functions, and stop if the line it goes next to isn't there exactly once.
do $$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       '''session_id'', sm.session_id,',
       ' ''reactions'', private.reactions_to(l.agent_id, l.channel_id),'),
      ('public.hub_bot_read(text, uuid, integer)'::regprocedure,
       '''text'', private.message_text(r.m)',
       ', ''reactions'', private.reactions_on(r.id)'))
    as t (fn, line, extra) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.line, '')) <> length(e.line) then
      raise exception '% has changed: cannot add reactions', e.fn;
    end if;
    execute replace(def, e.line, e.line || e.extra);
  end loop;
end;
$$;
