-- Which rule keeps a message from waking a bot, for every combination of the rules, on the
-- two ways to a bot: a message is posted, and a task is given to another bot
-- (hub_reassign_task). Run as the database owner on a scratch database that has every
-- migration applied (e.g. `supabase start`); everything is rolled back. Runs every check,
-- then raises if any failed.
--
-- `outcomes` keeps what each case left behind, with names in place of ids and times, so
-- it reads the same on any database. To print it, put this before the last line:
--   copy (select * from outcomes order by "case" collate "C") to stdout;
begin;

-- These refuse a message to a channel that is archived, paused or over its budget, or whose
-- envelope is made up, before the rules here are asked. They get in when things change at once.
-- Before anything is written: a job that runs meanwhile would be a deadlock.
alter table public.messages disable trigger messages_a_channel_archived;
alter table public.messages disable trigger messages_a_channel_open;
alter table public.messages disable trigger messages_a_e2e;

create temp table outcomes ("case" text primary key, outcome jsonb);
create temp table wanted ("case" text primary key, outcome jsonb);

-- The rules in order: the first one with a tag of the case in on_, and none in unless, decides.
create temp table rules (path text, n int, on_ text[], unless text[], says text, keys text[]);
insert into rules values
  ('message', 1, '{archived}', '{}', 'channel_archived', '{hop,hop_limit}'),
  ('message', 2, '{paused}', '{}', 'channel_paused', '{hop,hop_limit}'),
  ('message', 3, '{hop}', '{}', 'hop_limit', '{hop,hop_limit}'),
  ('message', 4, '{budget}', '{decision}', 'budget_exceeded', '{hop,hop_limit}'),
  ('message', 5, '{muted}', '{}', 'bot_permission', '{hop,hop_limit,denied_by}'),
  ('message', 6, '{absent}', '{}', 'not_in_channel', '{}'),
  ('message', 7, '{human_only}', '{direct}', 'human_only', '{hop}'),
  ('message', 8, '{audience}', '{decision}', 'bot_audience', '{owner_id}'),
  ('message', 9, '{plan}', '{}', 'plan_paused', '{plan}'),
  ('message', 10, '{offline}', '{}', 'agent_not_running', '{why}'),
  ('task', 0, '{done}', '{}', 'this task is already done', null),
  ('task', 1, '{archived}', '{}', 'channel_archived: this channel is archived; nobody can post in it, and bots cannot read it, until it is restored', null),
  ('task', 2, '{paused}', '{}', 'channel_paused: the channel is paused', null),
  ('task', 3, '{hop}', '{}', 'hop_limit: the task is at the channel''s hop limit', null),
  ('task', 4, '{budget}', '{}', 'budget_exceeded: the bots of this channel have used up its 1 messages for today; it starts over at <midnight> UTC (days are counted in UTC)', null),
  ('task', 5, '{self}', '{}', 'the bot that sent a task cannot be given it', null),
  ('task', 6, '{absent,read}', '{}', 'not_in_channel: the bot is not in this channel or may not post in it', null),
  ('task', 7, '{human_only}', '{direct}', 'human_only: the bot only takes a person''s direct @mention', null),
  ('task', 8, '{audience}', '{}', 'bot_audience: the bot only listens to its owner', null),
  ('task', 9, '{plan}', '{}', 'plan_paused: the bot is paused by its plan (rate)', null),
  ('task', 10, '{had}', '{}', 'the bot already has or had this task', null),
  ('task', 11, '{offline}', '{}', 'agent_not_running: the bot has no paired connector', null);

-- Set-up -----------------------------------------------------------------------
-- Written straight into the tables: no notices, pauses or events of its own.
set local session_replication_role = replica;

create temp table people (label text, id uuid default gen_random_uuid(), role public.workspace_role);
insert into people (label, role) values ('other', 'owner'), ('me', 'admin');
create temp table ws as select gen_random_uuid() as id;
insert into auth.users (id, email, aud, role) select id, id || '@example.test', 'authenticated', 'authenticated' from people;
insert into public.workspaces (id, name, owner_id) select ws.id, 'Wake', p.id from ws, people p where p.label = 'other';
insert into public.workspace_members (workspace_id, user_id, role) select ws.id, p.id, p.role from ws, people p;
update private.plan_settings set enforce = true, enforced_at = now();
update private.message_keys set active = false;   -- sealing would also drop delivery_events.last_error

-- Every subset of some tags.
create function pg_temp.subsets(p text[]) returns setof text[] language sql as $$
  select array(select t from unnest(p) with ordinality as x (t, i) where mask & (1 << i::int - 1) > 0 order by i)
    from generate_series(0, (1 << cardinality(p)) - 1) mask;
$$;

create temp table chans (label text primary key, id uuid default gen_random_uuid(), tags text[], hop_limit int);
insert into chans (label, tags, hop_limit)
select concat_ws(' ', nullif(array_to_string(t, ' '), ''), 'limit ' || l), t, l from pg_temp.subsets('{archived,paused,budget}') t, unnest('{1,2}'::int[]) l
union all values ('all_agents', '{}'::text[], 2), ('e2e', '{}', 2);
insert into public.channels (id, workspace_id, name, visibility, e2e, human_wake_policy, hop_limit, archived_at, paused_at, daily_message_budget)
select c.id, ws.id, 'c-' || row_number() over (), 'private', label = 'e2e', case label when 'all_agents' then 'all_agents' else 'mentions_only' end::public.human_wake_policy,
       hop_limit, case when 'archived' = any (tags) then now() end, case when 'paused' = any (tags) then now() end, case when 'budget' = any (tags) then 1 else 3 end
  from ws, chans c;

-- 'place' is what a bot may do in the channels. An owner_only bot listens only to its owner.
create temp table bots (label text primary key, id uuid default gen_random_uuid(), handle text, owner text, place text, tags text[]);
insert into bots (label, owner, place, tags)
select concat_ws(' ', place, nullif(array_to_string(t, ' '), '')), 'other', place, t
  from pg_temp.subsets('{human_only,owner_only,plan,offline}') t, unnest('{post,read,absent}'::text[]) place
union all values ('sender', 'me', 'post', '{owner_only}'::text[]), ('muted', 'me', 'post', '{owner_only}'), ('old', 'me', 'post', '{}'),
  ('one', 'me', 'task', '{}'), ('mine', 'me', 'post', '{owner_only}'), ('keyed', 'me', 'post', '{}'), ('keyless', 'me', 'post', '{}');
update bots set handle = 'b' || left(id::text, 8);
insert into public.agents (id, workspace_id, handle, display_name, created_by, human_only, audience, plan_pause)
select b.id, ws.id, b.handle, b.label, p.id, 'human_only' = any (tags), case when 'owner_only' = any (tags) then 'owner' else 'members' end,
       case when 'plan' = any (tags) then 'rate' end
  from ws, bots b join people p on p.label = b.owner;
insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action) select ws.id, b.id, 'workspace', 'wake_bots' from ws, bots b where label = 'muted';
insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission)
select ws.id, c.id, 'agent', b.id, b.place::public.channel_permission from ws, chans c, bots b
 where b.place <> 'absent'
   and case c.label when 'e2e' then b.label in ('keyed', 'keyless', 'old')
       when 'all_agents' then b.label in ('one', 'mine', 'sender', 'post', 'read', 'post human_only', 'post owner_only', 'post plan') else true end;

-- Connector n of a bot is at event n * 10. The third is revoked, except of the bot the tasks start with.
create temp table conns (id uuid default gen_random_uuid(), bot text, n int, label text, live boolean, has_key boolean);
insert into conns (bot, n, label, live, has_key)
select b.label, n, b.label || ' c' || n, n <> 3 or b.label = 'old', b.label = 'keyed' and n = 1
  from bots b, generate_series(1, 5) n
 where case when b.label = 'old' then true when b.label in ('one', 'mine', 'sender', 'muted', 'keyless') then n = 1
            when 'offline' = any (b.tags) then n = 3 else n <= 3 end;
insert into public.connectors (id, workspace_id, agent_id, mode, status, revoked_at, last_event_seq, created_at, capabilities)
select c.id, ws.id, b.id, 'polling', case when not live then 'revoked' when n = 2 then 'offline' else 'connected' end::public.connector_status,
       case when not live then now() end, n * 10, now() - interval '1 day' + n * interval '1 minute', '["e2e"]'
  from ws, conns c join bots b on b.label = c.bot;

-- In the encrypted channel only 'keyed' has a key, on the first of its two connectors.
insert into public.e2e_channels (channel_id, workspace_id, epoch, grant_hash) select c.id, ws.id, 1, 'x' from ws, chans c where label = 'e2e';
insert into public.connector_credentials (id, connector_id, token_hash, token_prefix) select id, id, md5(id::text), 'test' from conns where has_key;
insert into public.e2e_bot_keys (workspace_id, agent_id, connector_id, credential_id, device, enc, sig)
select ws.id, b.id, c.id, c.id, c.id, 'BA' || repeat('A', 85), 'BB' || repeat('A', 85) from ws, conns c join bots b on b.label = c.bot where has_key;
insert into public.e2e_roster (channel_id, epoch, ref, agent_id, device, manage, enc, sig, w)
select c.id, 1, k.agent_id || '/' || k.device, k.agent_id, k.device, false, k.enc, k.sig, 'x' from chans c, public.e2e_bot_keys k, ws where c.label = 'e2e' and k.workspace_id = ws.id;

-- One bot message of today in each channel: over a budget of 1, within one of 3.
insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body) select ws.id, c.id, 'agent', b.id, 'x' from ws, chans c, bots b where b.label = 'sender';

-- The messages to post. targets: whom it mentions; reaches: whom that should concern, if not the same.
create temp table msgs (n int generated always as identity, name text, ch text, sender text, type text, hop int, targets text[], reaches text[]);
insert into msgs (name, ch, sender, type, hop, targets)
select concat_ws(' ', sender, type, 'hop', hop), c.label, sender, type, hop, (select array_agg(label) from bots where owner = 'other')
  from chans c, unnest('{0,1}'::int[]) hop,
       (values ('me', 'text'), ('me', 'approval_request'), ('me', 'status'), ('sender', 'text'), ('sender', 'status'), ('muted', 'text')) k (sender, type)
 where c.label like '%limit%';
insert into msgs (name, ch, sender, type, hop, targets, reaches) values
  ('nobody', 'limit 2', 'me', 'text', 0, '{}', null),
  ('from the system', 'limit 2', 'system', 'text', 0, '{one}', '{}'),
  ('a bot, itself', 'limit 2', 'sender', 'text', 0, '{sender}', '{}'),
  ('a bot, itself and others', 'limit 2', 'sender', 'text', 0, '{sender,one,mine}', '{one,mine}'),
  ('over the hop limit', 'limit 1', 'me', 'text', 2, '{one}', null),
  ('the owner', 'limit 2', 'me', 'text', 0, '{one,mine}', null),
  ('not the owner', 'limit 2', 'other', 'text', 0, '{one,mine,post owner_only}', null),
  ('a task', 'limit 2', 'me', 'task_request', 0, '{one,absent,post plan,post owner_only}', null),
  ('all: a person', 'all_agents', 'me', 'text', 0, '{}', '{one,mine,sender,post,read,post owner_only,post plan}'),
  ('all: another person', 'all_agents', 'other', 'text', 1, '{}', '{one,mine,sender,post,read,post owner_only,post plan}'),
  ('all: and mentions', 'all_agents', 'me', 'text', 0, '{one,post human_only,absent}', '{one,mine,sender,post,read,post owner_only,post plan,post human_only,absent}'),
  ('all: a task', 'all_agents', 'me', 'task_request', 0, '{post plan}', '{one,mine,sender,post,read,post owner_only,post plan}'),
  ('all: an approval request', 'all_agents', 'me', 'approval_request', 0, '{}', null),
  ('all: a decision', 'all_agents', 'me', 'status', 0, '{one}', null),
  ('all: a bot', 'all_agents', 'sender', 'text', 0, '{one}', null),
  ('encrypted', 'e2e', 'me', 'text', 0, '{keyed,keyless}', null);

-- The tasks to give to another bot; 'old' has them. mentioned: the task names the new bot too; had: that bot has an assignment already.
create temp table tasks (n int generated always as identity, name text, msg uuid default gen_random_uuid(), asg bigint,
                         ch text, bot text, sender text, hop int, mentioned boolean, had boolean, type text default 'task_request', state text default 'open', by_ text default 'me');
insert into tasks (name, ch, bot, sender, hop, mentioned, had)
select k.name || case when had then ' had' else '' end, c.label, b.label, coalesce(k.sender, b.label), 2 - c.hop_limit, k.name <> 'a person', had
  from chans c, bots b, unnest('{f,t}'::boolean[]) had, (values ('a person', 'me'), ('a mention', 'me'), ('a bot', 'sender'), ('itself', null)) k (name, sender)
 where c.label like '%limit%' and b.owner = 'other'
 order by 1, 2, 3;
insert into tasks (name, ch, bot, sender, hop, mentioned, had, type, state, by_) values
  ('one connector', 'limit 2', 'one', 'me', 0, false, false, 'task_request', 'open', 'me'),
  ('over the hop limit', 'limit 1', 'one', 'me', 2, false, false, 'task_request', 'open', 'me'),
  ('a mention at hop 1', 'limit 2', 'post human_only', 'me', 1, true, false, 'task_request', 'open', 'me'),
  ('from a bot that may not wake bots', 'limit 2', 'one', 'muted', 0, false, false, 'task_request', 'open', 'me'),
  ('the owner gives away another''s task', 'limit 2', 'mine', 'other', 0, false, false, 'task_request', 'open', 'me'),
  ('another gives away the owner''s task', 'limit 2', 'mine', 'me', 0, false, false, 'task_request', 'open', 'other'),
  ('overdue', 'limit 2', 'one', 'me', 0, false, false, 'task_request', 'timeout', 'me'),
  ('paused by a plan', 'limit 2', 'one', 'me', 0, false, false, 'task_request', 'plan_paused', 'me'),
  ('done', 'archived limit 2', 'one', 'me', 0, false, false, 'task_request', 'done', 'me'),
  -- No assignment is made for these two kinds of message; here there is one.
  ('a decision over the budget', 'budget limit 2', 'one', 'me', 0, false, false, 'status', 'open', 'me'),
  ('a decision of another', 'limit 2', 'mine', 'me', 0, false, false, 'status', 'open', 'other'),
  ('encrypted', 'e2e', 'keyed', 'me', 0, false, false, 'text', 'open', 'me'),
  ('encrypted, no key', 'e2e', 'keyless', 'me', 0, false, false, 'text', 'open', 'me');

create temp table labels (id text primary key, label text);
insert into labels
select id::text, label from people union all select id::text, label from chans union all select id::text, label from bots
union all select id::text, label from conns union all select id::text, 'ws' from ws
union all select to_jsonb(now() + t) #>> '{}', l from (values (interval '0', 'now'), ('1 hour', 'before'), ('86400 s', 'due')) x (t, l);
create function pg_temp.id(p_label text) returns uuid language sql stable as $$
  select id from bots where label = p_label union all select id from people where label = p_label union all select id from chans where label = p_label;
$$;
create function pg_temp.is_person(p_label text) returns boolean language sql stable as $$ select exists (select 1 from people where label = p_label) $$;

insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, type, body, hop, mentioned_agent_ids, created_at, e2e)
select t.msg, ws.id, c.id, case when p.id is null then 'agent' else 'human' end::public.sender_kind, p.id, s.id, t.type::public.message_type, '', t.hop,
       case when t.mentioned then array[b.id] else '{}' end, now() - interval '1 day', case when t.ch = 'e2e' then '{"h":"","n":"","ct":"","s":""}'::jsonb end
  from ws, tasks t join chans c on c.label = t.ch join bots b on b.label = t.bot
  left join people p on p.label = t.sender left join bots s on s.label = t.sender;
insert into public.task_assignments (workspace_id, channel_id, message_id, agent_id, state, due_at)
select ws.id, c.id, t.msg, b.id, case when b.label = 'old' then t.state else 'reassigned' end, now() + interval '1 hour'
  from ws, tasks t join chans c on c.label = t.ch join bots b on b.label = 'old' or (t.had and b.label = t.bot);
update tasks t set asg = a.id from public.task_assignments a where a.message_id = t.msg and a.agent_id = pg_temp.id('old');
-- The old bot has an event in each of these states, on a connector each.
create temp table held (n int, state public.lifecycle_state);
insert into held values (1, 'dispatched'), (2, 'processing'), (3, 'replied'), (4, 'failed'), (5, 'timeout');
insert into public.delivery_events (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq, state, attempt, leased_until, next_attempt_at)
select ws.id, c.id, t.msg, k.id, b.id, t.n, h.state, h.n, now() + interval '1 hour', now() + interval '1 hour'
  from ws, tasks t join chans c on c.label = t.ch join bots b on b.label = 'old' join conns k on k.bot = 'old' join held h on h.n = k.n
 order by t.n, h.n;

set local session_replication_role = origin;
analyze pg_temp.labels, pg_temp.conns, pg_temp.bots, public.messages, public.task_assignments, public.delivery_events, public.connectors, public.channel_members;

-- What happened -------------------------------------------------------------------
create function pg_temp.say(p_id uuid, p_n int) returns void language sql as $$
  insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, sender_agent_id, type, hop, body, mentioned_agent_ids, e2e)
  select p_id, ws.id, pg_temp.id(m.ch), case when m.sender = 'system' then 'system' when s.id is null then 'human' else 'agent' end::public.sender_kind,
         p.id, s.id, m.type::public.message_type, m.hop,
         case when m.ch = 'e2e' then '' else 'x ' || coalesce((select string_agg('@' || handle, ' ') from bots where label = any (m.targets)), '') end,
         array(select id from bots where label = any (m.targets)), case when m.ch = 'e2e' then '{"h":"","n":"","ct":"","s":""}'::jsonb end
    from ws, msgs m left join people p on p.label = m.sender left join bots s on s.label = m.sender where m.n = p_n;
$$;
-- Labels for ids and times; a row loses its empty columns, a detail keeps them.
create function pg_temp.plain(p jsonb) returns jsonb language sql stable as $$
  select jsonb_object_agg(e.key, coalesce(to_jsonb(l.label), e.value))
    from jsonb_each(p) e
    left join labels l on l.id = case when e.key = 'delivery_event_id' then 'event ' when e.key in ('assignment_id', 'reassigned_to', 'from_assignment_id', 'to_assignment_id') then 'task ' else '' end
                                 || (e.value #>> '{}')
   where e.value <> 'null' or not p ? 'workspace_id';
$$;
-- Runs p_sql and undoes it: everything that is there of the message afterwards, or the error (which has undone all by itself).
create function pg_temp.run(p_msg uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  returned jsonb;
  r jsonb;
  w uuid := (select id from ws);
begin
  execute p_sql into returned;
  insert into labels values (p_msg::text, 'message');
  insert into labels select 'event ' || e.id, 'event of ' || c.label from public.delivery_events e join conns c on c.id = e.connector_id where e.message_id = p_msg;
  insert into labels select 'task ' || a.id, 'task of ' || b.label from public.task_assignments a join bots b on b.id = a.agent_id where a.message_id = p_msg;
  select jsonb_agg(x.r order by x.r::text collate "C") into r from (
    select jsonb_build_object('in', t) || pg_temp.plain(j - '{id,created_at,updated_at,detail,handed_twice}'::text[])
           || case when j ? 'detail' then jsonb_build_object('detail', pg_temp.plain(j->'detail')) else '{}' end as r
      from (select 'task' as t, to_jsonb(a) - 'task_id' as j from public.task_assignments a where a.message_id = p_msg
            union all select 'event', to_jsonb(e) || jsonb_build_object('nth', rank() over (partition by e.agent_id order by e.id)) from public.delivery_events e where e.message_id = p_msg
            union all select 'connector', jsonb_build_object('workspace_id', w, 'agent_id', agent_id, 'connector_id', id, 'last_event_seq', last_event_seq)
                        from public.connectors where workspace_id = w and last_event_seq % 10 <> 0
            union all select 'log', to_jsonb(l) from public.message_state_log l where l.workspace_id = w
            union all select 'audit', to_jsonb(l) from public.audit_log l where l.workspace_id = w
            union all select 'returned', returned where returned is not null) y) x;
  raise exception using errcode = 'UNDO0';
exception
  when sqlstate 'UNDO0' then
    return r;
  when others then
    return jsonb_build_array(jsonb_build_object('in', 'error', 'sqlstate', sqlstate, 'text',
      replace(sqlerrm, to_char(date_trunc('day', now() at time zone 'UTC') + interval '1 day', 'YYYY-MM-DD HH24:MI'), '<midnight>')));
end;
$$;

-- What should happen ----------------------------------------------------------------
-- The tags of a bot in a channel, for work that p_by started.
create function pg_temp.tags(p_ch text, p_bot text, p_hop int, p_by text) returns text[] language sql stable as $$
  select array_remove(c.tags || b.tags || array[
           coalesce((select permission::text from public.channel_members where channel_id = c.id and agent_id = b.id), 'absent'),
           case when p_hop >= c.hop_limit then 'hop' end,
           case when 'owner_only' = any (b.tags) and b.owner <> p_by then 'audience' end], null)
    from chans c, bots b where c.label = p_ch and b.label = p_bot;
$$;
create function pg_temp.rule(p_path text, p_tags text[]) returns rules language sql stable as $$
  select * from rules where path = p_path and on_ && p_tags and not unless && p_tags order by n limit 1;
$$;
-- A bot is woken: an event, a log row and a step of the counter for each live connector.
create function pg_temp.woken(p_ch text, p_bot text, p_keyed boolean, p_detail jsonb) returns setof jsonb language sql stable as $$
  select v.r from conns c cross join lateral (values
    (jsonb_build_object('in', 'event', 'workspace_id', 'ws', 'channel_id', p_ch, 'message_id', 'message', 'connector_id', c.label, 'agent_id', p_bot,
                        'event_seq', c.n * 10 + 1, 'state', 'dispatched', 'attempt', 0, 'nth', c.n)),
    (jsonb_build_object('in', 'connector', 'workspace_id', 'ws', 'agent_id', p_bot, 'connector_id', c.label, 'last_event_seq', c.n * 10 + 1)),
    (jsonb_build_object('in', 'log', 'workspace_id', 'ws', 'channel_id', p_ch, 'message_id', 'message', 'delivery_event_id', 'event of ' || c.label, 'connector_id', c.label,
                        'state', 'dispatched', 'component', 'dispatcher', 'attempt', 0, 'at', 'now', 'detail', jsonb_build_object('agent_id', p_bot, 'event_seq', c.n * 10 + 1) || p_detail))) v (r)
   where c.bot = p_bot and c.live and (c.has_key or not p_keyed);
$$;
create function pg_temp.task(p_ch text, p_bot text, p_more jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('in', 'task', 'workspace_id', 'ws', 'channel_id', p_ch, 'message_id', 'message', 'agent_id', p_bot, 'state', 'open', 'due_at', 'due') || p_more;
$$;

create function pg_temp.want_message(m msgs, p_bot text) returns jsonb language plpgsql stable as $$
declare
  person boolean := pg_temp.is_person(m.sender);
  e2e boolean := m.ch = 'e2e';
  tags text[] := pg_temp.tags(m.ch, p_bot, m.hop, case when person then m.sender else 'me' end);
  r rules;
begin
  r := pg_temp.rule('message', tags || array_remove(array[
    case when person and m.type = 'status' then 'decision' end,
    case when person and m.hop = 0 and p_bot = any (m.targets) then 'direct' end,
    case when m.sender = 'muted' then 'muted' end,
    case when not exists (select 1 from conns c where c.bot = p_bot and c.live and (c.has_key or not e2e)) then 'offline' end], null));
  return (select jsonb_agg(x order by x::text collate "C") from (
    select pg_temp.woken(m.ch, p_bot, e2e, '{}') as x where r.n is null
    union all
    select jsonb_build_object('in', 'log', 'workspace_id', 'ws', 'channel_id', m.ch, 'message_id', 'message', 'state', 'failed', 'at', 'now',
             'component', case r.says when 'agent_not_running' then 'dispatcher' else 'hub' end, 'reason_code', r.says,
             'detail', jsonb_build_object('agent_id', p_bot, 'not_woken', true) || (
               select coalesce(jsonb_object_agg(key, value), '{}') from jsonb_each(jsonb_build_object(
                 'hop', m.hop, 'hop_limit', (select hop_limit from chans where label = m.ch), 'denied_by', 'workspace', 'plan', 'rate',
                 'owner_id', (select owner from bots where label = p_bot),
                 'why', case when e2e then 'no computer with the key' else 'no paired connector' end)) where key = any (r.keys)))
     where r.n is not null
    union all
    select pg_temp.task(m.ch, p_bot, case when 'plan' = any (tags) then '{"state": "plan_paused"}'::jsonb else '{}' end)
     where m.type = 'task_request' and (r.n is null or p_bot = any (m.targets))) y);
end;
$$;

create function pg_temp.want_task(t tasks) returns jsonb language plpgsql stable as $$
declare
  r rules := pg_temp.rule('task', pg_temp.tags(t.ch, t.bot, t.hop, t.by_) || array_remove(array[
    t.state,
    case when pg_temp.is_person(t.sender) and t.hop = 0 and t.mentioned then 'direct' end,
    case when t.sender = t.bot then 'self' end,
    case when t.had then 'had' end], null));
begin
  if r.n is not null then
    return jsonb_build_array(jsonb_build_object('in', 'error', 'sqlstate', '55000', 'text', r.says));
  end if;
  return (select jsonb_agg(x order by x::text collate "C") from (
    select pg_temp.woken(t.ch, t.bot, false, '{"reassigned_from": "old"}') as x
    union all select pg_temp.task(t.ch, t.bot, '{}')
    union all select pg_temp.task(t.ch, 'old', jsonb_build_object('state', 'reassigned', 'due_at', 'before', 'closed_at', 'now', 'reassigned_to', 'task of ' || t.bot, 'reassigned_by', t.by_))
    union all
    select jsonb_build_object('in', 'event', 'workspace_id', 'ws', 'channel_id', t.ch, 'message_id', 'message', 'connector_id', 'old c' || n, 'agent_id', 'old',
                              'event_seq', t.n, 'attempt', n, 'nth', n)
           || case when n > 2 then jsonb_build_object('state', state, 'leased_until', 'before', 'next_attempt_at', 'before')
              else '{"state": "failed", "last_error_code": "reassigned"}'::jsonb
                   || case when t.ch = 'e2e' then '{}' else '{"last_error": "the task was given to another bot"}'::jsonb end end
      from held
    union all
    select jsonb_build_object('in', 'log', 'workspace_id', 'ws', 'channel_id', t.ch, 'message_id', 'message', 'delivery_event_id', 'event of old c' || n, 'connector_id', 'old c' || n,
                              'state', 'failed', 'component', 'owner', 'attempt', n, 'reason_code', 'reassigned', 'at', 'now',
                              'detail', jsonb_build_object('agent_id', 'old', 'to_agent_id', t.bot))
      from held where n <= 2
    union all
    select jsonb_build_object('in', 'audit', 'workspace_id', 'ws', 'actor_kind', 'human', 'actor_user_id', t.by_, 'actor_agent_id', t.bot, 'action', 'task.reassigned',
                              'target_type', 'message', 'target_id', 'message', 'at', 'now',
                              'detail', jsonb_build_object('from_assignment_id', 'task of old', 'from_agent_id', 'old', 'from_state', t.state,
                                                           'to_assignment_id', 'task of ' || t.bot, 'to_agent_id', t.bot, 'due_at', 'due'))
    union all
    select jsonb_build_object('in', 'returned', 'assignment_id', 'task of ' || t.bot, 'message_id', 'message', 'agent_id', t.bot, 'due_at', 'due')) y);
end;
$$;

do $test$
declare
  m msgs; t tasks; msg uuid; got jsonb; k text;
  checks int; failed int; first_ text;
begin
  for m in select * from msgs order by n loop
    msg := gen_random_uuid();
    k := concat_ws(' | ', 'message', m.name, m.ch, '');
    got := pg_temp.run(msg, format('select pg_temp.say(%L, %s)', msg, m.n));
    -- One case for each bot, and one for what belongs to none.
    insert into outcomes select k || coalesce(x->>'agent_id', x->'detail'->>'agent_id', '-'), jsonb_agg(x order by i)
      from jsonb_array_elements(got) with ordinality y (x, i) group by 1;
    insert into wanted select k || b, pg_temp.want_message(m, b) from unnest(coalesce(m.reaches, m.targets)) b;
    insert into wanted values (k || '-', jsonb_build_array(jsonb_build_object('in', 'log', 'workspace_id', 'ws', 'channel_id', m.ch, 'message_id', 'message',
      'state', 'published', 'component', 'hub', 'at', 'now', 'detail', jsonb_build_object('hop', m.hop, 'sender_kind',
        case when m.sender = 'system' then 'system' when pg_temp.is_person(m.sender) then 'human' else 'agent' end))));
  end loop;

  for t in select * from tasks order by n loop
    k := concat_ws(' | ', 'task', t.name, t.ch, t.bot);
    insert into outcomes values (k, pg_temp.run(t.msg, format('select public.hub_reassign_task(%L, %s, %L, null)', pg_temp.id(t.by_), t.asg, pg_temp.id(t.bot))));
    insert into wanted values (k, pg_temp.want_task(t));
  end loop;

  select count(*), count(*) filter (where bad), string_agg(format('%s: got %s, want %s', c, left(o::text, 700), left(w::text, 700)), E'\n' order by i) filter (where bad and i <= 20)
    into checks, failed, first_
    from (select "case" as c, o.outcome as o, w.outcome as w, o.outcome is distinct from w.outcome as bad,
                 row_number() over (partition by o.outcome is distinct from w.outcome order by "case" collate "C") as i
            from outcomes o full join wanted w using ("case")) x;
  if failed > 0 then
    raise exception 'wake_block: % of % checks FAILED: %', failed, checks, first_;
  end if;
  raise notice 'wake_block: all % checks passed', checks;
end;
$test$;
rollback;
