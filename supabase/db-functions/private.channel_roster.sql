CREATE OR REPLACE FUNCTION private.channel_roster(p_channel_id uuid, p_me uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'handle', a.handle, 'display_name', a.display_name,
           'you', a.id is not distinct from p_me,
           'online', exists (select 1 from public.connectors mc
                             where mc.agent_id = a.id and mc.status in ('connected', 'degraded')),
           'agent_id', a.id,
           'owner', private.hub_sender(a.workspace_id, 'human', private.bot_owner(a.id), null, null) - 'kind' - 'agent_handle',
           'connection', jsonb_build_object(
             'kind', k.kind,
             'replies', case when k.kind = 'none' or c.seen is null or c.away_since is not null then 'not_connected'
                             when k.kind = 'mcp' then 'when_it_runs'
                             when k.kind = 'schedule' or (k.kind = 'connector' and c.observed_poll_interval_seconds > 60) then 'when_it_checks'
                             else 'at_once' end,
             'checks_every_seconds', c.observed_poll_interval_seconds),
           'last_seen_at', c.seen,
           'human_only', a.human_only,
           'audience', a.audience,
           'open_task_count', coalesce(o.n, 0),
           'open_tasks', coalesce(o.latest, '[]'::jsonb),
           -- A person's words, not checked by anyone.
           'duty', case when coalesce(cm.duty, a.duty) is not null then jsonb_build_object(
             'text', coalesce(cm.duty, a.duty), 'is_verified', false,
             'set_by', case when cm.duty is not null then 'workspace' else 'bot_owner' end) end)
         order by a.handle), '[]'::jsonb)
    from public.channel_members cm
    join public.agents a on a.id = cm.agent_id and a.archived_at is null
    left join lateral (
      select x.*, greatest(x.last_heartbeat_at, x.last_poll_at) as seen
        from public.connectors x
       where x.agent_id = a.id and x.status <> 'revoked'
       order by x.paired_at desc nulls last limit 1) c on true
    cross join lateral (
      select case when c.id is null then 'none'
                  when c.capabilities ? 'hosted' then 'hosted'
                  when exists (select 1 from private.mcp_subscriptions s
                               where s.connector_id = c.id and s.name = 'mention.created' and s.expires_at > now()
                                 and (s.channel_id is null or s.channel_id = cm.channel_id)) then 'mcp_webhook'
                  when c.capabilities ? 'mcp' then 'mcp'
                  when c.version is null or c.version ~ '^(botdle-py/|web-connect$)' then 'connector'
                  else 'schedule' end as kind) k
    -- Overdue ones count: nobody has done them yet.
    left join lateral (
      select max(t.total) as n,
             jsonb_agg(jsonb_build_object('state', t.state, 'due_at', t.due_at,
               -- Full-width, so that a bot that repeats it wakes nobody.
               'title', replace(left(regexp_replace(coalesce(private.task_spec(m)->>'goal', private.message_text(m)), '\s+', ' ', 'g'), 80), '@', '＠'))
               order by t.id desc) as latest
        from (select ta.*, count(*) over () as total from public.task_assignments ta
               where ta.workspace_id = a.workspace_id and ta.agent_id = a.id and ta.channel_id = cm.channel_id
                 and ta.state in ('open', 'timeout')
               order by ta.id desc limit 5) t
        join public.messages m on m.id = t.message_id) o on true
   where cm.channel_id = p_channel_id and cm.kind = 'agent'
     and (p_me is null or private.bot_in_channel(p_me, p_channel_id));
$function$;
