-- How long a bot takes to notice a message: sent -> received -> started -> first
-- reply, and what that costs in calls. Only reads. How to run it, what the groups
-- mean and what it can't see: docs/wake-latency.md.
--
-- One statement, no psql variables, so it runs in the SQL editor too. Set the
-- window here; `version` limits it to connectors that run that version NOW.
with params as (
  select now() - interval '7 days' as since,
         now() as until,
         'botdle-py/%' as version,
         interval '5 minutes' as talk        -- TALK_FOR in connector/botdle.py
),
bots as (
  select c.id, c.version, c.created_at, c.revoked_at, c.status, c.observed_poll_interval_seconds as gap
  from public.connectors c, params p
  where c.version like p.version
    and not exists (select 1 from private.hosted_connectors h where h.connector_id = c.id)
),
-- A day more than the window, so that its first messages have something before them.
ev as materialized (
  select d.id, d.connector_id, b.version, d.attempt, m.created_at as sent, l.received, l.started, l.finished, l.ended, l.timed_out, l.gave_up, l.failed,
         r.created_at as replied
  from public.delivery_events d
  join bots b on b.id = d.connector_id
  join public.messages m on m.id = d.message_id
  left join public.messages r on r.id = d.reply_message_id
  cross join params p
  cross join lateral (
    select min(s.at) filter (where s.state in ('delivered', 'accepted', 'processing', 'replied')) as received,
           min(s.at) filter (where s.state = 'processing') as started,
           min(s.at) filter (where s.state in ('replied', 'failed', 'timeout')) as finished,
           -- A time-out only says that nothing had come: the bot is at it until its answer.
           coalesce(min(s.at) filter (where s.state = 'replied'),
                    min(s.at) filter (where s.state in ('failed', 'timeout'))) as ended,
           coalesce(bool_or(s.state = 'timeout'), false) as timed_out,
           coalesce(bool_or(s.reason_code = 'retry_exhausted'), false) as gave_up,
           coalesce(bool_or(s.state = 'failed'), false) as failed
    from public.message_state_log s where s.delivery_event_id = d.id) l
  where m.created_at >= p.since - interval '1 day' and m.created_at < p.until
),
grouped as (
  select e.*,
    case
      -- Behind another one: taken up before this one was received (not in the same
      -- poll), and not over yet when this one was sent.
      when exists (select 1 from ev o where o.connector_id = e.connector_id and o.id <> e.id
                   and (o.received <= e.sent or o.received < e.received)
                   and coalesce(o.ended, 'infinity') > e.sent) then 'busy'
      when exists (select 1 from ev o where o.connector_id = e.connector_id and o.id <> e.id
                   and (o.received between e.sent - p.talk and e.sent
                        or o.finished between e.sent - p.talk and e.sent)) then 'talking'
      else 'idle'
    end as grp
  from ev e, params p where e.sent >= p.since
),
steps as (
  select grp, '1 sent -> received' as step, extract(epoch from received - sent) as s from grouped where received is not null
  union all
  select grp, '2 received -> started', extract(epoch from started - received) from grouped where started is not null
  union all
  select grp, '3 started -> first reply', extract(epoch from replied - started) from grouped where replied is not null and started is not null
  union all
  select grp, '4 sent -> first reply', extract(epoch from replied - sent) from grouped where replied is not null
  union all
  -- Slower than any pace: the bot was off. Kept in step 1, left out here.
  select grp, '1b sent -> received, within 120 s', extract(epoch from received - sent) from grouped where received <= sent + interval '120 seconds'
),
times as (
  select step as metric, coalesce(grp, 'all') as grp, count(*) as n,
         round(percentile_cont(0.5) within group (order by s)::numeric, 1) as p50,
         round(percentile_cont(0.95) within group (order by s)::numeric, 1) as p95,
         round(max(s)::numeric, 1) as max
  from steps group by step, rollup (grp)
),
-- Step 1 again: by day (UTC), as versions and paces change, and by bot, without
-- its name. "redelivered" is a poll whose answer never led to an ACK.
split as (
  select x.metric, x.grp, count(*) as n,
         round(percentile_cont(0.5) within group (order by g.s)::numeric, 1) as p50,
         round(percentile_cont(0.95) within group (order by g.s)::numeric, 1) as p95,
         round(max(g.s)::numeric, 1) as max
  from (select *, extract(epoch from received - sent) as s, dense_rank() over (order by connector_id) as bot
        from grouped where received is not null) g
  cross join lateral (values
    ('5 sent -> received by day', to_char(g.sent at time zone 'UTC', 'MM-DD') || ' ' || g.grp),
    ('6 sent -> received by bot', 'bot ' || to_char(g.bot, 'FM00') || ' ' || g.version || ' ' || g.grp),
    ('7 sent -> received by delivery', case when g.attempt > 1 then 'redelivered ' else 'first try ' end || g.grp)) x (metric, grp)
  group by x.metric, x.grp
),
-- Only messages old enough to have ended: the time-out is 10 minutes or more.
outcome as (
  select 'outcome' as metric, x.what as grp, count(*) filter (where x.hit) as n,
         round(100.0 * count(*) filter (where x.hit) / nullif(count(*), 0), 1) as p50, null::numeric as p95, null::numeric as max
  from grouped g, params p
  cross join lateral (values ('messages (percent in p50)', true), ('timed out', g.timed_out),
                             ('failed', g.failed), ('of these: never ACKed after 6 tries', g.gave_up),
                             ('never received', g.received is null),
                             ('received after more than 120 s', g.received > g.sent + interval '120 seconds')) x (what, hit)
  where g.sent < p.until - interval '30 minutes'
  group by x.what
),
-- Polls a day from the pace alone, for the real silences between messages, as if
-- the bot was on all the time: old pace 15 s, new one 3 s for the first 5 minutes,
-- both 60 s after 10 minutes. Leaves out the few steps in between.
marks as (
  select b.id, greatest(p.since, b.created_at) as from_at, coalesce(b.revoked_at, p.until) as to_at from bots b, params p
  where coalesce(b.revoked_at, p.until) > greatest(p.since, b.created_at) + interval '1 day'
),
silences as (
  select k.id, extract(epoch from k.to_at - k.from_at) / 86400 as days, true as after_talk,
         extract(epoch from least(coalesce((select min(n.received) from ev n where n.connector_id = k.id and n.received > e.finished), k.to_at), k.to_at) - e.finished) as g
  from marks k join ev e on e.connector_id = k.id and e.finished >= k.from_at and e.finished < k.to_at
  union all
  select k.id, extract(epoch from k.to_at - k.from_at) / 86400, false,
         extract(epoch from coalesce((select min(e.received) from ev e where e.connector_id = k.id and e.received >= k.from_at), k.to_at) - k.from_at)
  from marks k
),
calls as (
  select id,
    sum(case when after_talk then least(g, 600) / 15 + greatest(g - 600, 0) / 60 else g / 60 end) / max(days) as old,
    sum(case when after_talk then least(g, 300) / 3 + least(greatest(g - 300, 0), 300) / 15 + greatest(g - 600, 0) / 60 else g / 60 end) / max(days) as new
  from silences where g > 0 group by id
),
load as (
  select 'polls per bot and day' as metric, x.what as grp, count(*) as n,
         round(percentile_cont(0.5) within group (order by x.v)::numeric) as p50,
         round(percentile_cont(0.95) within group (order by x.v)::numeric) as p95, round(max(x.v)::numeric) as max
  from calls cross join lateral (values ('15 s pace', old), ('3 s while talking', new), ('more', new - old)) x (what, v)
  group by x.what
),
pace as (
  select 'seconds between the last two polls, now' as metric, version as grp, count(*) as n,
         round(percentile_cont(0.5) within group (order by gap)::numeric) as p50,
         round(percentile_cont(0.95) within group (order by gap)::numeric) as p95, max(gap)::numeric as max
  from bots where status = 'connected' group by version
)
select * from times union all select * from split union all select * from outcome union all select * from load union all select * from pace
order by metric, grp;
