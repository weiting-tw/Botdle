-- Whom a bot may name as an approver goes by who started its work as
-- bot_audience records it (private.started_by), not only by whose message it
-- answers. Nothing else in hub_request_approval changes.
create or replace function public.hub_request_approval(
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
  counted uuid[];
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
      counted := array(select d.message_id from public.delivery_events d
                        where d.agent_id = c.agent_id
                          and (d.id = p_reply_to_event_id or d.state not in ('replied', 'failed')));
      -- Both: started_by knows whom a bot speaks for of its own accord, and
      -- work_started_by whom it answers while it has work of others too.
      starters := array(select private.started_by(x) from unnest(counted) x
                        union select private.work_started_by(x) from unnest(counted) x);
      -- Where nobody is known to have started it, it may be any of them. Not so
      -- for the decision on a request this bot made about no message: it could
      -- name a member in that one too.
      if exists (
        select 1 from unnest(counted) x
         where private.started_by(x) is null
           and not exists (
             select 1 from public.approvals own join public.messages req on req.id = own.request_message_id
              where own.result_message_id = x and own.requested_by_agent_id = c.agent_id and req.reply_to_id is null)
      ) then
        select x into stranger from unnest(approvers) x where not private.has_workspace_role(x, ws, 'admin') limit 1;
        if stranger is not null then
          raise exception 'approver % cannot be named: nobody is known to have started this, or something you have not answered yet (leave approver_ids out: the owner and admins decide)',
            stranger using errcode = '22023';
        end if;
        approvers := '{}';
      end if;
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
