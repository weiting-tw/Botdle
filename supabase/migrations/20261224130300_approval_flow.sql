-- Approvals that work: a bot or a person asks, a person decides, the bot is told.
--
-- 1. public.approvals (20261220165629) gets who may decide besides the
--    workspace's owner and admins (approver_ids), a person as the one who asks,
--    and the message that tells the result. Rows from before keep their columns
--    and can be decided: without approver_ids, owner and admins decide.
-- 2. What is asked is the text of the request's message, and the reason of a
--    decision that of the result's message. approvals keeps no copy, so both are
--    encrypted whenever messages are. action_summary, payload and decision_note
--    are only read, for rows from before.
-- 3. Deciding goes through hub_decide_approval. Owners and admins could update
--    the row directly; that left no audit entry, told no bot and passed over the
--    time limit, so that right is taken back.
-- 4. The result is a message of the person who decided, a reply to the request
--    that mentions only the bot that asked. So private.messages_dispatch makes
--    its event, with every rule it has, and it reaches connectors, MCP and
--    webhooks like any other, also of versions from before this. hub_poll and
--    the webhook add `approval`, which only the hub can set: words in a message
--    that say "approved" don't have it.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
alter table public.approvals
  alter column action_summary drop not null,
  add column requested_by_user_id uuid references auth.users (id) on delete set null,
  add column approver_ids uuid[] not null default '{}' check (cardinality(approver_ids) <= 20),
  add column result_message_id uuid,
  add constraint approvals_one_requester_check check (requested_by_agent_id is null or requested_by_user_id is null),
  add constraint approvals_result_message_fkey
    foreign key (workspace_id, result_message_id) references public.messages (workspace_id, id)
    on delete set null (result_message_id);
create index approvals_requested_by_user_idx on public.approvals (requested_by_user_id);
create index approvals_result_message_idx on public.approvals (workspace_id, result_message_id);

drop policy approvals_decide on public.approvals;
revoke update on public.approvals from authenticated;
-- It named whoever is signed in as the one who decided, for those updates.
drop trigger approvals_stamp_decision on public.approvals;
drop function private.stamp_approval_decision();

-- ---------------------------------------------------------------------------
-- 2. Who may
-- ---------------------------------------------------------------------------
-- As private.can_read_channel and can_post_channel, which only answer for
-- auth.uid(); the role comes from the same check.
create function private.person_in_channel(p_user_id uuid, p_channel_id uuid, p_post boolean)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.channels c
    left join public.channel_members cm
      on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = p_user_id
    where c.id = p_channel_id
      and (private.has_workspace_role(p_user_id, c.workspace_id, 'admin')
           or (private.has_workspace_role(p_user_id, c.workspace_id, 'member')
               and (cm.permission in ('post', 'task', 'admin')
                    or (cm.permission is not null and not p_post)
                    or (c.visibility = 'public' and cm.permission is null)))));
$$;

-- The person a bot's work was started by: up through what bots wrote, as
-- private.hub_origin, and on from a decision to what its request was about. Else
-- a bot that asks again after one would seem to work for the person who decided.
create function private.work_started_by(p_message_id uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  with recursive chain as (
    select m.reply_to_id, m.sender_kind, m.sender_user_id, m.type
      from public.messages m where m.id = p_message_id
    union all
    select p.reply_to_id, p.sender_kind, p.sender_user_id, p.type
      from chain c join public.messages p on p.id = c.reply_to_id
     where c.sender_kind = 'agent' or c.type = 'status'
  )
  select sender_user_id from chain where sender_kind = 'human' and type <> 'status';
$$;

-- ---------------------------------------------------------------------------
-- 3. What is told about one
-- ---------------------------------------------------------------------------
-- The reason, or null: all of the result's message after its first line, which
-- hub_decide_approval writes.
create function private.approval_note(a public.approvals)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(a.decision_note,
    (select nullif(substr(x.body, nullif(strpos(x.body, chr(10)), 0) + 1), '')
       from (select private.message_text(m) as body from public.messages m where m.id = a.result_message_id) x));
$$;
-- For the web page. As public.body_text: the row handed over is only believed
-- for its id.
create function public.approval_note(public.approvals)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return (select private.approval_note(a) from public.approvals a where a.id = $1.id);
end;
$$;

create function private.approval_json(a public.approvals)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'approval_id', a.id, 'message_id', a.request_message_id, 'channel_id', a.channel_id,
    'status', case when a.status = 'pending' and a.expires_at <= now() then 'expired' else a.status::text end,
    -- All of it: message.reply_to of an event is cut at 600 characters.
    'text', coalesce(a.action_summary, (select private.message_text(m) from public.messages m where m.id = a.request_message_id)),
    'approver_ids', to_jsonb(a.approver_ids), 'created_at', a.created_at, 'expires_at', a.expires_at,
    'decided_at', a.decided_at,
    'decided_by', case when a.decided_by is not null
                       then private.hub_sender(a.workspace_id, 'human', a.decided_by, null, null) - 'kind' - 'agent_handle' end,
    'note', private.approval_note(a));
$$;

-- What a message tells the result of; null for every other message.
create function private.approval_result(p_message_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.approval_json(a)
    from public.messages m
    join public.approvals a on a.workspace_id = m.workspace_id and a.result_message_id = m.id
   where m.id = p_message_id;
$$;

revoke all on function
  private.person_in_channel(uuid, uuid, boolean), private.work_started_by(uuid),
  private.approval_note(public.approvals), private.approval_json(public.approvals), private.approval_result(uuid),
  public.approval_note(public.approvals)
from public, anon, authenticated, service_role;
grant execute on function
  private.person_in_channel(uuid, uuid, boolean), private.work_started_by(uuid),
  private.approval_json(public.approvals), private.approval_result(uuid)
to service_role;
grant execute on function private.approval_note(public.approvals) to authenticated, service_role;
grant execute on function public.approval_note(public.approvals) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. These messages wake only who they are for
-- ---------------------------------------------------------------------------
-- A request wakes no bot, whatever it quotes, and a result only the one that
-- asked (hub_decide_approval names it): so neither has its text read for @names,
-- and a channel that wakes every bot on a person's message leaves them out.
-- Until now nothing wrote a person's `status` or a request.
drop trigger messages_resolve_mentions on public.messages;
create trigger messages_resolve_mentions
  before insert on public.messages
  for each row when (new.type <> 'approval_request' and not (new.type = 'status' and new.sender_kind = 'human'))
  execute function private.messages_resolve_mentions();

-- ---------------------------------------------------------------------------
-- 5. Asking, looking, taking back
-- ---------------------------------------------------------------------------
-- p_token: a bot asks. Without it p_user_id, a signed-in person, does. A bot may
-- give the event it is working on; asking does not end that event.
create function public.hub_request_approval(
  p_token text, p_user_id uuid, p_channel_id uuid, p_reply_to_event_id bigint, p_text text,
  p_approver_ids uuid[], p_expires_at timestamptz, p_idempotency_key text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors;
  parent public.messages;
  msg public.messages;
  a public.approvals;
  ch_id uuid := p_channel_id;
  ws uuid;
  say text := btrim(coalesce(p_text, ''), E' \t\r\n');
  key text := left(nullif(p_idempotency_key, ''), 200);
  approvers uuid[] := array(select distinct x from unnest(p_approver_ids) x where x is not null);
  starters uuid[];
  stranger uuid;
begin
  if p_token is not null then
    c := private.hub_connector(p_token);
    if p_reply_to_event_id is not null then
      select m.* into parent from public.delivery_events d join public.messages m on m.id = d.message_id
       where d.id = p_reply_to_event_id and d.connector_id = c.id;
      if parent.id is null then
        raise exception 'event not found' using errcode = 'P0002';
      end if;
      ch_id := parent.channel_id;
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
  elsif not private.person_in_channel(p_user_id, ch_id, true) then
    raise exception 'you cannot post in this channel' using errcode = '42501';
  elsif p_user_id = any(approvers) then
    raise exception 'you cannot name yourself as an approver' using errcode = '22023';
  end if;
  select ch.workspace_id into ws from public.channels ch where ch.id = ch_id;

  -- Twice: when another call with the same key gets there first, the second
  -- round finds what it made.
  for round in 1..2 loop
    if key is not null then
      select x.* into a from public.approvals x join public.messages m on m.id = x.request_message_id
       where m.idempotency_key = key
         and (p_token is not null and m.sender_kind = 'agent' and m.sender_agent_id = c.agent_id
              or p_token is null and m.sender_kind = 'human' and m.sender_user_id = p_user_id);
      if a.id is not null then
        if private.approval_json(a)->>'text' is distinct from say then
          raise exception 'this idempotency_key belongs to a request with another text' using errcode = '55000';
        end if;
        return private.approval_json(a) || '{"duplicate": true}';
      end if;
    end if;

    if say = '' or char_length(say) > 4000 then
      raise exception 'text must say what is to be approved, in at most 4000 characters' using errcode = '22023';
    end if;
    if cardinality(approvers) > 20 then
      raise exception 'at most 20 approvers' using errcode = '22023';
    end if;
    select x into stranger from unnest(approvers) x where not private.person_in_channel(x, ch_id, false) limit 1;
    if stranger is not null then
      raise exception 'approver % is not a person who can read this channel', stranger using errcode = '22023';
    end if;
    if p_token is not null then
      -- Nobody approves through a bot what they told it to do. Which message a
      -- request is about is only what the bot says, so everyone it has not
      -- answered yet counts, besides who started the event it gives. Owners and
      -- admins decide anyway; they are left out, so that none does by name once
      -- a member.
      starters := array(select private.work_started_by(d.message_id) from public.delivery_events d
                         where d.agent_id = c.agent_id
                           and (d.id = p_reply_to_event_id or d.state not in ('replied', 'failed')));
      select x into stranger from unnest(approvers) x
       where x = any(starters) and not private.has_workspace_role(x, ws, 'admin') limit 1;
      if stranger is not null then
        raise exception 'approver % is who asked for this, or for something you have not answered yet: only someone else can approve it (leave approver_ids out for the owner and admins)',
          stranger using errcode = '22023';
      end if;
      approvers := array(select x from unnest(approvers) x where (x = any(starters)) is not true);
    end if;
    if p_expires_at is not null then
      perform private.task_due_at(ch_id, p_expires_at); -- in the future, at most a year away
    end if;

    begin
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_user_id, sender_agent_id, sender_connector_id, type, body, hop, idempotency_key)
      values
        (ws, ch_id, parent.thread_root_id, parent.id, case when p_token is null then 'human' else 'agent' end::public.sender_kind,
         case when p_token is null then p_user_id end, c.agent_id, c.id, 'approval_request', say,
         case when p_token is null then 0 else least(coalesce(parent.hop, 0) + 1, 100) end, key)
      returning * into msg;
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;
  if msg.id is null then
    raise exception 'this idempotency_key belongs to another message' using errcode = '55000';
  end if;

  insert into public.approvals
    (workspace_id, channel_id, request_message_id, requested_by_agent_id, requested_by_user_id, approver_ids, expires_at)
  values (ws, ch_id, msg.id, c.agent_id, case when p_token is null then p_user_id end, approvers, p_expires_at)
  returning * into a;
  perform private.hub_audit(ws, case when p_token is null then 'human' else 'agent' end::public.actor_kind,
    a.requested_by_user_id, c.agent_id, c.id, 'approval.requested', 'approval', a.id::text,
    jsonb_build_object('channel_id', ch_id, 'message_id', msg.id, 'approver_ids', to_jsonb(approvers), 'expires_at', p_expires_at));
  return private.approval_json(a) || '{"duplicate": false}';
end;
$$;

-- The bot that asked, or for people whoever may read its channel.
create function public.hub_approval(p_token text, p_user_id uuid, p_approval_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors;
  a public.approvals;
begin
  if p_token is not null then
    c := private.hub_connector(p_token);
  end if;
  select * into a from public.approvals where id = p_approval_id;
  if a.id is null or not coalesce(case when p_token is not null then a.requested_by_agent_id = c.agent_id
                                       else private.person_in_channel(p_user_id, a.channel_id, false) end, false) then
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  return private.approval_json(a);
end;
$$;

-- Only who asked. Asks for no other permission, so that nothing keeps a request
-- standing that its sender wants gone.
create function public.hub_cancel_approval(p_token text, p_user_id uuid, p_approval_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors;
  a public.approvals;
begin
  if p_token is not null then
    c := private.hub_connector(p_token);
  end if;
  select * into a from public.approvals where id = p_approval_id for update;
  if a.id is null or not coalesce(case when p_token is not null then a.requested_by_agent_id = c.agent_id
                                       else a.requested_by_user_id = p_user_id end, false) then
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  if a.status = 'cancelled' then
    return private.approval_json(a) || '{"changed": false}';
  elsif a.status <> 'pending' then
    raise exception 'this approval request is already %', a.status using errcode = '55000';
  end if;
  update public.approvals set status = 'cancelled' where id = a.id returning * into a;
  perform private.hub_audit(a.workspace_id, case when p_token is null then 'human' else 'agent' end::public.actor_kind,
    a.requested_by_user_id, c.agent_id, c.id, 'approval.cancelled', 'approval', a.id::text,
    jsonb_build_object('channel_id', a.channel_id, 'message_id', a.request_message_id));
  return private.approval_json(a) || '{"changed": true}';
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Deciding
-- ---------------------------------------------------------------------------
-- Once: the row's lock settles two people, or a decision and a withdrawal, that
-- come together. The second one gets 55000, or for the very same decision by the
-- same person (a double click) the result as it stands.
create function public.hub_decide_approval(p_user_id uuid, p_approval_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.approvals;
  req public.messages;
  res uuid;
  note text := nullif(btrim(coalesce(p_note, ''), E' \t\r\n'), '');
begin
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'decision must be approved or rejected' using errcode = '22023';
  end if;
  if char_length(note) > 2000 then
    raise exception 'the note is over the 2000 character limit' using errcode = '22023';
  end if;
  select * into a from public.approvals where id = p_approval_id;
  -- Waits for a role change or removal in progress, as private.hub_require_admin.
  perform 1 from public.workspaces w where w.id = a.workspace_id for share;
  if a.id is null or not private.person_in_channel(p_user_id, a.channel_id, false) then
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  -- Always a signed-in person: the function takes no bot.
  if not (private.has_workspace_role(p_user_id, a.workspace_id, 'admin') or p_user_id = any(a.approver_ids)) then
    raise exception 'only a workspace owner or admin, or someone the request names, may decide it' using errcode = '42501';
  end if;

  select * into a from public.approvals where id = p_approval_id for update;
  if a.id is null then -- its channel was deleted during the wait
    raise exception 'approval request not found' using errcode = 'P0002';
  end if;
  if a.status::text = p_decision and a.decided_by = p_user_id then
    return private.approval_json(a) || '{"changed": false}';
  elsif a.status <> 'pending' then
    raise exception 'this approval request is already %', a.status using errcode = '55000';
  elsif a.expires_at <= clock_timestamp() then -- now() is from before the wait
    raise exception 'this approval request is already expired' using errcode = '55000';
  end if;

  select * into req from public.messages where id = a.request_message_id;
  insert into public.messages
    (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind, sender_user_id, type, body, mentioned_agent_ids, meta)
  values
    (a.workspace_id, a.channel_id, req.thread_root_id, req.id, 'human', p_user_id, 'status',
     -- One line, then the note: see private.approval_note. Not what was asked:
     -- a bot's words would stand under the person's name. The reply quotes it.
     case p_decision when 'approved' then '已核准' else '已拒絕' end || coalesce(chr(10) || note, ''),
     array_remove(array[a.requested_by_agent_id], null),
     jsonb_build_object('event', 'approval_decided', 'approval_id', a.id, 'status', p_decision))
  returning id into res;
  update public.approvals
     set status = p_decision::public.approval_status, decided_by = p_user_id, decided_at = now(), result_message_id = res
   where id = a.id
  returning * into a;
  -- Without the note, which may be encrypted: it is in the result's message.
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, null, null, 'approval.' || p_decision, 'approval', a.id::text,
    jsonb_build_object('channel_id', a.channel_id, 'message_id', req.id, 'result_message_id', res, 'has_note', note is not null,
                       'requested_by_agent_id', a.requested_by_agent_id, 'requested_by_user_id', a.requested_by_user_id));
  return private.approval_json(a) || '{"changed": true}';
end;
$$;

revoke all on function
  public.hub_request_approval(text, uuid, uuid, bigint, text, uuid[], timestamptz, text),
  public.hub_approval(text, uuid, uuid), public.hub_cancel_approval(text, uuid, uuid),
  public.hub_decide_approval(uuid, uuid, text, text)
from public, anon, authenticated;
grant execute on function
  public.hub_request_approval(text, uuid, uuid, bigint, text, uuid[], timestamptz, text),
  public.hub_approval(text, uuid, uuid), public.hub_cancel_approval(text, uuid, uuid),
  public.hub_decide_approval(uuid, uuid, text, text)
to service_role;

-- Nobody can decide a request past its time, swept or not; this makes the row
-- say so.
select cron.schedule('botdle-approval-sweep', '* * * * *',
  $$update public.approvals set status = 'expired' where status = 'pending' and expires_at <= now()$$);

-- ---------------------------------------------------------------------------
-- 7. Handing it over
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
      ('private.messages_dispatch()'::regprocedure,
       $a$if new.sender_kind = 'human' and ch.human_wake_policy = 'all_agents' then$a$,
       $b$if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents' then$b$),
      -- The request may have used up the day's last message: its result still
      -- wakes the bot, and is not dropped while it waits. A pause stops it.
      ('private.messages_dispatch()'::regprocedure,
       $a$private.channel_budget_used_up(ch) then$a$,
       $b$not (new.sender_kind = 'human' and new.type = 'status') and private.channel_budget_used_up(ch) then$b$),
      ('private.channel_close_waiting(uuid)'::regprocedure,
       $a$c.why is not null and e.state = 'dispatched'$a$,
       $b$c.why is not null and e.state = 'dispatched'
       and not (c.why = 'budget_exceeded' and exists (select 1 from public.messages m
                 where m.id = e.message_id and m.sender_kind = 'human' and m.type = 'status'))$b$),
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       $a$'task', private.task_spec(m),$a$,
       $b$'task', private.task_spec(m),
             'approval', private.approval_result(m.id),$b$),
      ('public.hub_mcp_webhook_claim(text, integer)'::regprocedure,
       $a$'event_id', e.id, 'message_id', m.id, 'channel', ch.name,$a$,
       $b$'event_id', e.id, 'message_id', m.id, 'channel', ch.name, 'approval', private.approval_result(m.id) - 'text',$b$)) as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot hand over approvals', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$do$;
