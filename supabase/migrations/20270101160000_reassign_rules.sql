-- Whom a bot can't name to approve something, for a task that is not on the list. Of one that is on
-- it private.task_work_people says it.
--
--   Whose     who gave the task, and who handed it to this bot.
--   How long  while the bot has it, until it answers: also when it said that it failed, or its time
--             ran out. After the task was handed on, for a day or until this bot answers it.
--
-- A bot that was named but not woken never got the task: it does not have it. The event that a
-- request gives always counts.
--
-- Not on the list are the tasks from before it (20261227040000), those that were sent while it was
-- full (20261227075000), and what is left of one that was deleted (20261228090000): of that
-- private.deleted_task_people says it too, and it counts when either does. It is the same in a
-- thread and in the channel. Owners and admins decide as ever, named or not, and any other
-- member can be named. Whom a bot listens to and for whom it speaks stays as it is.
--
-- Who hands a task on also stays as it is: who gave it, while they can post in the channel, and an
-- owner or admin; for a task on the list that has a bot, those of hub_task_give.
--
-- Changes one function and no data, takes no locks on tables. Needs 20261227040000_tasks. Safe to
-- apply at any time, before or after the api, mcp and page.
--
-- To go back: a new migration with public.hub_request_approval as in 20261227040000_tasks.

do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_request_approval(text,uuid,uuid,bigint,text,uuid[],timestamptz,text)'::regprocedure) is distinct from '9902d05bc1311ab8e0b75707624cdffd' then
    raise exception 'public.hub_request_approval is not as it was when this migration was written: put the change into the new text below first';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_request_approval(p_token text, p_user_id uuid, p_channel_id uuid, p_reply_to_event_id bigint, p_text text, p_approver_ids uuid[], p_expires_at timestamp with time zone, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  unknown boolean;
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
                          and (d.id = p_reply_to_event_id
                               or d.state not in ('replied', 'failed')
                                  -- Handed on: how long that counts is said below.
                                  and not exists (select 1 from public.task_assignments x
                                                   where x.message_id = d.message_id and x.agent_id = d.agent_id
                                                     and x.state = 'reassigned'))
                       union
                       -- Not answered, and it has the task, also when it failed. Without an event it
                       -- never got it. Of the tasks on the list private.task_work_people says it.
                       select x.message_id from public.task_assignments x
                        where x.workspace_id = c.workspace_id and x.agent_id = c.agent_id and x.task_id is null
                          and x.state in ('open', 'timeout', 'plan_paused') and not private.task_answered(x)
                          and exists (select 1 from public.delivery_events d
                                       where d.message_id = x.message_id and d.agent_id = x.agent_id)
                       union
                       -- Nor answered, and the task went to another bot less than a day ago. Apart from
                       -- the one above: in one condition every task of the bot is looked up.
                       select x.message_id from public.task_assignments x
                        where x.workspace_id = c.workspace_id and x.agent_id = c.agent_id and x.task_id is null
                          and x.state = 'reassigned' and x.closed_at > now() - interval '1 day'
                          and not private.task_answered(x));
      -- Both: started_by knows whom a bot speaks for of its own accord, and
      -- work_started_by whom it answers while it has work of others too.
      -- And the people of the tasks it has: a task it claimed is in no event.
      starters := array(select private.started_by(x) from unnest(counted) x
                        union select private.work_started_by(x) from unnest(counted) x
                        union select private.handed_by(x, c.agent_id) from unnest(counted) x
                        union select x from private.task_work_people(c.agent_id) x);
      -- Where nobody is known to have started it, it may be any of them.
      unknown := exists (select 1 from unnest(counted) x where private.started_by(x) is null)
              or exists (select 1 from private.task_work_people(c.agent_id) x where x is null);
      if unknown then
        select x into stranger from unnest(approvers) x where not private.has_workspace_role(x, ws, 'admin') limit 1;
        if stranger is not null then
          raise exception 'approver % cannot be named: nobody is known to have started this, or something you have not answered or handed in yet (leave approver_ids out: the owner and admins decide)',
            stranger using errcode = '22023';
        end if;
        approvers := '{}';
      end if;
      select x into stranger from unnest(approvers) x
       where x = any(starters) and not private.has_workspace_role(x, ws, 'admin') limit 1;
      if stranger is not null then
        raise exception 'approver % is who asked for this, or for something you have not answered or handed in yet: only someone else can approve it (leave approver_ids out for the owner and admins)',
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
$function$;
