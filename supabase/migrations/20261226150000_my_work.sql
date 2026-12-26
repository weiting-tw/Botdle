-- "Work" (工作) on the web page: what the signed-in person asked bots to do, over all the channels
-- of a workspace, and what waits for them. Read only. All of it is worked out from what is there:
-- messages, delivery events, their log, tasks and approvals. No new state, no new index.
--
-- Changes no data and no function that exists. Apply it before publishing the web page that calls
-- it; a page without it leaves the list out. No edge function needs a deploy. To take it back:
--   drop function public.my_work(uuid);
--   drop function private.my_work(uuid);
--
-- Under Row Level Security the tables ask private.can_read_channel once for every row, some
-- thousands of messages and as many events here. So this reads past the policies and asks the same
-- function once for each channel; the rest hangs on that list. It checks what the policies check:
-- a person in the workspace, no OAuth client (no_oauth_clients), channels they can read. Someone
-- else gets no rows, as from a table.
--
-- One row for each message, in the first of these groups that fits:
--   you    an approval request the person may decide (as hub_decide_approval), or a message where
--          a bot failed or timed out in the last 2 days
--   going  a bot has not answered; 👀 ("on it, I answer later") is no answer. Sent in the last 30 days
--   done   the last answer came in the last 24 hours
-- At most 101 of each: the page shows 100, and one more says that there are more.
--
-- A bot is as far as the page says under the message (chainFor and taskStatus in web/app.js):
-- a change there belongs here too.
create function private.my_work(p_workspace_id uuid)
returns table (kind text, grp text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
               body text, files jsonb, bots jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with me as materialized (
    select m.user_id, private.role_at_least(m.role, 'admin') as is_admin
      from public.workspace_members m
     where m.workspace_id = p_workspace_id and m.user_id = (select auth.uid())
       and (select auth.jwt() ->> 'client_id') is null
  ), chans as materialized (
    select c.id, c.e2e
      from me join public.channels c on c.workspace_id = p_workspace_id
     where c.archived_at is null and private.can_read_channel(c.id)
  ), asked as materialized (
    -- "is true" makes the list of channels a filter. As a join, the planner may go through a
    -- person's messages again for each channel: it doesn't know how many channels there are.
    -- 30 days, and the 2 days that a task with the longest deadline a channel can set is listed after it.
    select m.id, m.channel_id, m.created_at, m.type, m.mentioned_agent_ids
      from public.messages m
     where m.sender_kind = 'human' and m.sender_user_id = (select user_id from me)
       and m.created_at >= now() - interval '32 days'
       and m.workspace_id = p_workspace_id and m.type in ('text', 'task_request')
       and (m.type = 'task_request' or m.mentioned_agent_ids <> '{}')
       and (m.channel_id in (select id from chans)) is true
    union all
    -- Older ones that a bot has only now answered.
    select m.id, m.channel_id, m.created_at, m.type, m.mentioned_agent_ids
      from public.messages m
     where m.id in (select r.reply_to_id from public.messages r
                     where r.workspace_id = p_workspace_id and r.created_at >= now() - interval '24 hours'
                       and r.sender_kind = 'agent' and r.reply_to_id is not null)
       and m.sender_kind = 'human' and m.sender_user_id = (select user_id from me)
       and m.created_at < now() - interval '32 days'
       and m.workspace_id = p_workspace_id and m.type in ('text', 'task_request')
       and (m.type = 'task_request' or m.mentioned_agent_ids <> '{}')
       and (m.channel_id in (select id from chans)) is true
  ), unsettled as materialized (
    -- Most are answered long ago by every bot: those are in no group, and a look at their events says so.
    select a.*
      from asked a
     cross join lateral (
       select array_agg(d.agent_id) filter (where d.state = 'replied' and d.reply_message_id is not null) as answered,
              max(d.updated_at) as touched_at
         from public.delivery_events d
        where d.message_id = a.id) e
     where a.type = 'task_request' or e.touched_at >= now() - interval '24 hours'
        or (a.mentioned_agent_ids <@ e.answered) is not true
  ), who as (
    -- A task has its own list of bots. Tasks from before 20261222070334 have none and count as messages.
    select a.id, a.channel_id, a.created_at, a.type, t.agent_id, t.state as task, t.due_at, t.closed_at,
           t.created_at as given_at, coalesce(array_position(a.mentioned_agent_ids, t.agent_id), 1000) as pos
      from unsettled a join public.task_assignments t on t.message_id = a.id
     where a.type = 'task_request'
    union all
    select a.id, a.channel_id, a.created_at, a.type, x.agent_id, null, null, null, null, x.pos
      from unsettled a
     cross join lateral (select u.agent_id, min(u.n) as pos
                           from unnest(a.mentioned_agent_ids) with ordinality u (agent_id, n) group by u.agent_id) x
     where a.type = 'text' or (select t.id from public.task_assignments t where t.message_id = a.id limit 1) is null
  ), reached as (
    -- On several computers: the one that got furthest, and answered in words before one that did not.
    select distinct on (w.id, w.agent_id) w.*, d.connector_id, coalesce(d.state::text, no.state) as state,
           case when d.state in ('failed', 'timeout') then d.last_error_code else no.reason_code end::text as reason,
           case when d.state = 'failed' then l.detail ->> 'e2e' end as sealed,
           case when o.is_read then l.detail ->> 'reaction' end as reaction, o.is_read as no_reply,
           coalesce(back.at, l.at, d.updated_at, no.at) as at
      from who w
      left join public.delivery_events d on d.message_id = w.id and d.agent_id = w.agent_id
      -- When it ended, and how. Not needed for a real answer from before the last day.
      left join lateral (
        select g.at, g.detail from public.message_state_log g
         where g.delivery_event_id = d.id and g.state = d.state
           and (d.state in ('failed', 'timeout')
                or (d.state = 'replied' and (d.reply_message_id is null or d.updated_at >= now() - interval '24 hours')))
         order by g.id desc limit 1) l on true
      -- Words after it had ended the message without any: no event says so.
      left join lateral (
        select min(r.created_at) as at from public.messages r
         where r.channel_id = w.channel_id and r.reply_to_id = w.id and r.sender_agent_id = w.agent_id
           and d.state = 'replied' and l.detail ? 'no_reply' and r.created_at > l.at) back on true
      -- Not woken: there is no event, only the reason in the log.
      left join lateral (
        select 'failed' as state, g.reason_code, g.at from public.message_state_log g
         where d.id is null and g.message_id = w.id and g.connector_id is null and g.state = 'failed'
           and g.detail ->> 'agent_id' = w.agent_id::text and g.detail ? 'not_woken'
         order by g.id desc limit 1) no on true
     cross join lateral (
       select d.state is not distinct from 'replied' and back.at is null and coalesce(l.detail ? 'no_reply', false) as is_read) o
     where w.task is distinct from 'reassigned'
     order by w.id, w.agent_id,
              array_position(array['replied', 'processing', 'accepted', 'delivered', 'dispatched', 'failed', 'timeout']::public.lifecycle_state[], d.state),
              o.is_read, (l.detail ->> 'reaction' like '👀%') desc nulls last, at desc
  ), bot as (
    -- A task that is settled says more than its last event.
    select r.id, r.channel_id, r.created_at, r.type, r.agent_id, r.pos, r.connector_id,
           case r.task when 'done' then 'replied' when 'timeout' then 'timeout' when 'plan_paused' then 'failed'
                       -- What it said so far was about its progress: the task is open.
                       when 'open' then case when r.state = 'replied' then 'processing' else coalesce(r.state, 'dispatched') end
                       else r.state end as state,
           case r.task when 'done' then null when 'timeout' then 'task_overdue' when 'plan_paused' then 'plan_paused'
                       else r.reason end as reason,
           case when r.task is null or r.task = 'open' then r.sealed end as sealed,
           case when r.task is null then r.reaction end as reaction,
           r.task is null and r.no_reply as no_reply,
           case r.task when 'done' then r.closed_at when 'timeout' then r.due_at
                       when 'plan_paused' then coalesce(
                         (select max(l.at) from public.message_state_log l
                           where l.message_id = r.id and l.state = 'failed' and l.reason_code = 'plan_paused'
                             and l.detail ->> 'agent_id' = r.agent_id::text), r.given_at)
                       else coalesce(r.at, r.given_at) end as at
      from reached r
  ), message as (
    select b.id, b.channel_id, b.created_at, b.type,
           max(b.at) filter (where b.state in ('failed', 'timeout') and b.at >= now() - interval '2 days') as failed_at,
           bool_or(b.state in ('dispatched', 'delivered', 'accepted', 'processing')
                   or (b.no_reply and b.reaction like '👀%')) as is_waiting,
           max(b.at) filter (where b.state = 'replied' and not b.no_reply) as answered_at,
           jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'connector_id', b.connector_id, 'state', b.state,
             'reason', b.reason, 'sealed', b.sealed, 'reaction', b.reaction, 'no_reply', b.no_reply, 'at', b.at)
             order by b.pos, b.agent_id) as bots
      from bot b
     where b.state is not null
     group by b.id, b.channel_id, b.created_at, b.type
  ), item as (
    select case m.type when 'task_request' then 'task' else 'message' end as kind, g.grp, m.id, m.channel_id, m.created_at,
           case g.grp when 'you' then m.failed_at when 'going' then m.created_at else m.answered_at end as at,
           null as summary, m.bots
      from message m
     cross join lateral (select case
       when m.failed_at is not null then 'you'
       when m.is_waiting and m.created_at >= now() - interval '30 days' then 'going'
       when m.answered_at >= now() - interval '24 hours' then 'done' end as grp) g
     where g.grp is not null
    union all
    select 'approval', 'you', a.request_message_id, a.channel_id, null, a.created_at, a.action_summary,
           case when a.requested_by_agent_id is null then '[]' else jsonb_build_array(jsonb_build_object('agent_id', a.requested_by_agent_id)) end
      from me join public.approvals a on a.workspace_id = p_workspace_id
     where a.status = 'pending' and (a.expires_at is null or a.expires_at > now())
       and (me.is_admin or me.user_id = any (a.approver_ids))
       and a.channel_id in (select id from chans)
  ), top as materialized (
    select n.* from (
      select i.*, row_number() over (partition by i.grp order by i.at desc, i.id) as n from item i) n
     where n.n <= 101
  )
  -- Texts are read, and decrypted, only for the rows that are sent. Never of a 🔒 channel.
  select t.kind, t.grp, t.id, t.channel_id, m.created_at, t.at,
         case when not s.is_sealed then left(coalesce(t.summary, private.message_text(m)), 600) end,
         case when s.is_sealed then '[]' else (
           select coalesce(jsonb_agg(f.value -> 'name' order by f.ordinality), '[]')
             from jsonb_array_elements(m.attachments) with ordinality f) end,
         t.bots
    from top t
    join public.messages m on m.id = t.id
    join chans c on c.id = t.channel_id
   cross join lateral (select c.e2e or m.e2e is not null as is_sealed) s
   order by array_position(array['you', 'going', 'done'], t.grp), t.at desc, t.id;
$$;

create function public.my_work(p_workspace_id uuid)
returns table (kind text, grp text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
               body text, files jsonb, bots jsonb)
language sql
stable
set search_path = ''
as $$
  select * from private.my_work(p_workspace_id);
$$;

-- Not for service_role: no server code needs them.
revoke all on function private.my_work(uuid), public.my_work(uuid) from public, anon, authenticated, service_role;
grant execute on function private.my_work(uuid), public.my_work(uuid) to authenticated;
