-- What waits for the signed-in person besides their tasks, over all the channels of a workspace: approval
-- requests they may decide, and messages in which they asked a bot by @ and a bot failed or timed out in the
-- last 2 days. Read only, worked out from messages, delivery events, their log and approvals.
-- A message that is a task (20261226180000_tasks) is left out: public.task_list has it, with its state.
--
-- Changes no data and no function that exists, and adds no index. Needs 20261226180000_tasks. To take it back:
--   drop function public.waiting_on_me(uuid);
--   drop function private.waiting_on_me(uuid);
--
-- Under Row Level Security the tables ask private.can_read_channel once for every row, some thousands of
-- messages and as many events here. So this reads past the policies and asks the same function once for each
-- channel; the rest hangs on that list. It checks what the policies check: a person in the workspace, no OAuth
-- client (no_oauth_clients), channels they can read. Someone else gets no rows, as from a table.
--
-- One row for each message, the latest first, at most 101: the page shows 100, and one more says there are more.
--   kind   approval, or message
--   at     when it was asked, or when the last bot failed
--   body   what is asked, or the first 600 characters of the message; null in a 🔒 channel
--   files  names of the message's files, for one that has no words
--   bots   every bot the message has an @ of, as far as the page says under the message (chainFor in
--          web/app.js: a change there belongs here too); of an approval only who asks
create function private.waiting_on_me(p_workspace_id uuid)
returns table (kind text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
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
    -- 30 days: a bot that was off may get a message, and fail, long after it was sent.
    -- "is true" makes the list of channels a filter. As a join, the planner may go through a person's
    -- messages again for each channel: it doesn't know how many channels there are.
    select m.id, m.channel_id, m.created_at, m.mentioned_agent_ids
      from public.messages m
     where m.sender_kind = 'human' and m.sender_user_id = (select user_id from me)
       and m.created_at >= now() - interval '30 days'
       and m.workspace_id = p_workspace_id and m.type = 'text' and m.mentioned_agent_ids <> '{}'
       and (m.channel_id in (select id from chans)) is true
  ), suspect as materialized (
    -- Few of them went wrong. One look at the events says which; a bot that was not woken has none, only
    -- a line in the log, from when the message was sent or its channel closed.
    select a.*
      from asked a
     cross join lateral (
       select array_agg(d.agent_id) as reached,
              bool_or(d.state in ('failed', 'timeout') and d.updated_at >= now() - interval '2 days') as is_failed
         from public.delivery_events d
        where d.workspace_id = p_workspace_id and d.message_id = a.id) e
     where e.is_failed or (a.mentioned_agent_ids <@ e.reached) is not true
  ), who as (
    select s.id, s.channel_id, s.created_at, u.agent_id, min(u.n) as pos
      from suspect s
     cross join lateral unnest(s.mentioned_agent_ids) with ordinality u (agent_id, n)
      join public.agents g on g.id = u.agent_id -- not one that was deleted
     where not exists (select 1 from public.tasks t where t.source_message_id = s.id)
       and not exists (select 1 from public.task_assignments t where t.message_id = s.id and t.task_id is not null)
     group by s.id, s.channel_id, s.created_at, u.agent_id
  ), bot as (
    -- On several computers: the one that got furthest.
    select distinct on (w.id, w.agent_id) w.*, d.connector_id,
           case when back.is_there then 'replied' else coalesce(d.state::text, no.state) end as state,
           case when back.is_there then null
                when d.state in ('failed', 'timeout') then d.last_error_code else no.reason_code end::text as reason,
           case when d.state = 'failed' and not back.is_there then l.detail ->> 'e2e' end as sealed,
           case when o.is_read then l.detail ->> 'reaction' end as reaction, o.is_read as no_reply,
           coalesce(l.at, d.updated_at, no.at) as at
      from who w
      left join public.delivery_events d
        on d.workspace_id = p_workspace_id and d.message_id = w.id and d.agent_id = w.agent_id
      -- When it ended, and how.
      left join lateral (
        select g.at, g.detail from public.message_state_log g
         where g.delivery_event_id = d.id and g.state = d.state and d.state in ('failed', 'timeout', 'replied')
         order by g.id desc limit 1) l on true
      left join lateral (
        select 'failed' as state, g.reason_code, g.at from public.message_state_log g
         where d.id is null and g.message_id = w.id and g.connector_id is null and g.state = 'failed'
           and g.detail ->> 'agent_id' = w.agent_id::text and g.detail ? 'not_woken'
         order by g.id desc limit 1) no on true
      -- An answer that came late counts, whatever its event says.
     cross join lateral (
       select exists (select 1 from public.messages r
                       where r.channel_id = w.channel_id and r.reply_to_id = w.id and r.sender_agent_id = w.agent_id) as is_there) back
     cross join lateral (
       select d.state is not distinct from 'replied' and not back.is_there and coalesce(l.detail ? 'no_reply', false) as is_read) o
     order by w.id, w.agent_id,
              array_position(array['replied', 'processing', 'accepted', 'delivered', 'dispatched', 'failed', 'timeout']::public.lifecycle_state[], d.state),
              o.is_read, at desc
  ), item as (
    select 'message' as kind, b.id, b.channel_id,
           max(b.at) filter (where b.state in ('failed', 'timeout')) as at,
           null as summary,
           jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'connector_id', b.connector_id, 'state', b.state,
             'reason', b.reason, 'sealed', b.sealed, 'reaction', b.reaction, 'no_reply', b.no_reply, 'at', b.at)
             order by b.pos, b.agent_id) as bots
      from bot b
     where b.state is not null
     group by b.id, b.channel_id
    having max(b.at) filter (where b.state in ('failed', 'timeout')) >= now() - interval '2 days'
    union all
    -- Who may decide it: as public.hub_decide_approval.
    select 'approval', a.request_message_id, a.channel_id, a.created_at, a.action_summary,
           case when a.requested_by_agent_id is null then '[]' else jsonb_build_array(jsonb_build_object('agent_id', a.requested_by_agent_id)) end
      from me join public.approvals a on a.workspace_id = p_workspace_id
     where a.status = 'pending' and (a.expires_at is null or a.expires_at > now())
       and (me.is_admin or me.user_id = any (a.approver_ids))
       and (a.channel_id in (select id from chans)) is true
  ), top as materialized (
    select i.* from item i order by i.at desc, i.id limit 101
  )
  -- Texts are read, and decrypted, only for the rows that are sent. Never of a 🔒 channel.
  select t.kind, t.id, t.channel_id, m.created_at, t.at,
         case when not s.is_sealed then left(coalesce(t.summary, private.message_text(m)), 600) end,
         case when s.is_sealed then '[]' else (
           select coalesce(jsonb_agg(f.value -> 'name' order by f.ordinality), '[]')
             from jsonb_array_elements(m.attachments) with ordinality f) end,
         t.bots
    from top t
    join public.messages m on m.id = t.id
    join chans c on c.id = t.channel_id
   cross join lateral (select c.e2e or m.e2e is not null as is_sealed) s
   order by t.at desc, t.id;
$$;

create function public.waiting_on_me(p_workspace_id uuid)
returns table (kind text, message_id uuid, channel_id uuid, created_at timestamptz, at timestamptz,
               body text, files jsonb, bots jsonb)
language sql
stable
set search_path = ''
as $$
  select * from private.waiting_on_me(p_workspace_id);
$$;

-- Not for service_role: no server code needs them.
revoke all on function private.waiting_on_me(uuid), public.waiting_on_me(uuid) from public, anon, authenticated, service_role;
grant execute on function private.waiting_on_me(uuid), public.waiting_on_me(uuid) to authenticated;
