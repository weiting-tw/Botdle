-- A person changes the text of a message they sent. Off: private.edit_settings.enabled is false, and no page asks yet.
--
--   Who, and what     the person who wrote it, their own plain text message, while they may post in the channel. Nobody
--                     else, whatever their role, and no bot. Not in a 🔒 channel.
--   How long          24 hours (private.edit_settings.time_limit), and only what was sent since the hub keeps note of which
--                     text a bot got (private.edit_settings.since).
--   Not any more      when it is a task, or when a request for approval rests on it, also once that is decided.
--   What it said      stays in private.message_versions. Who can read the channel can read it (message_versions).
--   Nobody is told    no bot is woken, and no one gets a notification, whatever "@" is added. Whom it called when it was
--                     sent stays. A bot that has not fetched it gets the new text; one that has keeps the one it was given.
--
-- What a request for approval rests on is looked for in the channel of the request only (private.approvals_lock_messages in
-- 20270102090000_message_versions). A bot can have been told something in another channel: that message can still be
-- changed, and what it said before can be read there. Taking in every channel would lock, for good, all that a busy bot
-- has not answered anywhere, each time it asks for something.
--
-- Locks, in this order: the workspace and the channel (share), the person, the person's changes (one at a time), the turns of the
-- accounts whose bots were sent the message, those bots (share), and last the row of the message, for update. Nothing is
-- waited for after that. It is the order in which a bot's answer takes them. Never a row of delivery_events: hub_poll
-- passes over one that is in use, its cursor moves on, and the bot would not get that message any more.
--
-- Replaces hub_task_add, which reads the message again when it was changed just before it became a task, and
-- private.message_at, which says so when a version is missing instead of giving another text for it.
--
-- While direct messages are off, those that are there can be read and not changed, as nobody can write one.
--
-- Needs 20270102090000_message_versions and 20270102100000_direct_messages. Apply it before the api that has /owner/messages/:id/edit. It stops, and nothing
-- has changed, when one of the two functions is not as it was when this was written. It keeps no message waiting. A vacuum of
-- delivery_events can stop it after 0.8 seconds: run it again. Apply the whole file in one transaction.
--
-- To go back: supabase/rollbacks/20270102130000_edit_message.sql, in one transaction, after the api. Then
-- supabase/rollbacks/20270102110000_plan_limits_once.sql, and only then that of 20270102090000_message_versions.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('public.hub_task_add(uuid,uuid,text,uuid,uuid,timestamptz)', 'bfd9306fbea209672230115d24b2f290'),
    ('private.message_at(public.messages,smallint)', 'b6c9f78a4557b077fbebf55571e9691d')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

comment on column public.delivery_events.handed_version is
  'Which text of the message the bot was handed first, and is handed again. This is the one that says what the bot saw. null: not handed out yet, or before there were versions (then 1)';
comment on column private.mcp_webhook_deliveries.version is
  'Which text the start that went to the webhook is from. hub_poll then hands out the same. Only when the message is changed while the webhook is being claimed, and the bot fetches it before the claim is through, can this be older than delivery_events.handed_version: that one counts';

-- ---------------------------------------------------------------------------
-- 1. Why a message can't be changed
-- ---------------------------------------------------------------------------
-- null when this person can change it now. Without the row of settings nobody can. What was sent before "since" can't be
-- either: for the person that is too late as well.
create function private.edit_block(m public.messages, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s private.edit_settings;
  ch public.channels;
begin
  select * into s from private.edit_settings;
  if not coalesce(s.enabled, false) then
    return 'edit_off';
  elsif m.sender_kind <> 'human' or m.sender_user_id is distinct from p_user_id or p_user_id is null then
    return 'edit_not_yours';
  end if;
  select * into ch from public.channels c where c.id = m.channel_id;
  if m.e2e is not null or ch.e2e then
    return 'edit_e2e';
  elsif m.type <> 'text' then
    return 'edit_kind';
  elsif ch.archived_at is not null then
    return 'channel_archived';
  elsif ch.kind = 'dm' and not private.dm_on(m.workspace_id) then
    return 'dm_off';
  elsif not private.person_in_channel(p_user_id, m.channel_id, true) then
    return 'permission_denied';
  elsif exists (select 1 from public.tasks t where t.source_message_id = m.id) then
    return 'edit_task';
  elsif exists (select 1 from private.message_locks l where l.message_id = m.id) then
    return 'edit_approval';
  elsif m.created_at < s.since or clock_timestamp() >= m.created_at + s.time_limit then
    return 'edit_late';
  elsif m.version > 20 then
    return 'edit_often';
  end if;
  return null;
end;
$$;
revoke all on function private.edit_block(public.messages, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Changing it
-- ---------------------------------------------------------------------------
-- p_version: the one the person began with. p_text: <@USER_ID> stands for a person, as when sending.
create function public.hub_edit_message(p_user_id uuid, p_message_id uuid, p_text text, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a_minute constant integer := 20; -- changes of one person
  max_places constant integer := 100;
  pattern constant text := private.person_token(false);
  m public.messages;
  bots uuid[];
  who uuid;
  was text;
  now_ timestamptz;
  k uuid;
  tokens text[]; -- what stands in each <@...>
  parts text[];  -- the text around them
  called jsonb;  -- "@Name" of whom it called before, as it stands there
  names jsonb;   -- and of the others who can read the channel
  says text := '';
  places jsonb[] := '{}';
  say text;
begin
  if not coalesce((select s.enabled from private.edit_settings s), false) then
    raise exception 'edit_off: messages can''t be changed on this hub' using errcode = '55000';
  end if;
  select * into m from public.messages where id = p_message_id;
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;

  perform 1 from public.workspaces w where w.id = m.workspace_id for share;
  perform 1 from public.channels c where c.id = m.channel_id for share;
  -- The log refers to the person: the account before its messages.
  perform 1 from auth.users u where u.id = p_user_id for key share;
  perform pg_advisory_xact_lock(hashtextextended('botdle.edits.' || p_user_id, 0));
  bots := array(select distinct d.agent_id from public.delivery_events d where d.workspace_id = m.workspace_id and d.message_id = m.id);
  -- In the order of private.bots_in_turn, and whether the limits are on or off: one order for every change.
  for who in select distinct private.agent_owner(b.id) as o from unnest(bots) b (id) order by o loop
    perform pg_advisory_xact_lock(hashtextextended('botdle.bot_messages.' || who, 0));
  end loop;
  perform 1 from public.agents a where a.id = any (bots) order by a.id for share;
  select * into m from public.messages where id = p_message_id for update;
  -- Each query from here on sees what was committed while this waited.
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;

  case private.edit_block(m, p_user_id)
    when 'edit_off' then
      raise exception 'edit_off: messages can''t be changed on this hub' using errcode = '55000';
    when 'edit_not_yours' then
      raise exception 'edit_not_yours: only who wrote a message can change it' using errcode = '42501';
    when 'edit_e2e' then
      raise exception 'edit_e2e: a message in an end-to-end encrypted channel can''t be changed' using errcode = '55000';
    when 'edit_kind' then
      raise exception 'edit_kind: only a plain text message can be changed' using errcode = '55000';
    when 'channel_archived' then
      perform private.channel_not_archived(m.channel_id);
    when 'dm_off' then
      raise exception 'dm_off: direct messages are not turned on here' using errcode = '55000';
    when 'permission_denied' then
      raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
    when 'edit_task' then
      raise exception 'edit_task: this message is a task' using errcode = '55000';
    when 'edit_approval' then
      raise exception 'edit_approval: a request for approval rests on this message' using errcode = '55000';
    when 'edit_late' then
      raise exception 'edit_late: this message was sent too long ago to be changed' using errcode = '55000';
    when 'edit_often' then
      raise exception 'edit_often: this message was changed too many times' using errcode = '55000';
    else
      null;
  end case;

  -- <@...> becomes the name, as private.messages_people does it. Only whom the message called before is still called by it;
  -- their name is the one that stands there. Anyone else is text, and nobody is told.
  was := case when m.body_key is null then m.body else private.message_open_strict(m.body_enc, m.body_key) end;
  p_text := coalesce(p_text, '');
  tokens := array(select t.m[1] from regexp_matches(p_text, pattern, 'g') with ordinality t (m, n) order by t.n);
  parts := regexp_split_to_array(p_text, pattern);
  select coalesce(jsonb_object_agg(e->>'id', substr(was, (e->>'at')::integer + 1, (e->>'len')::integer)), '{}') into called
    from jsonb_array_elements(m.mentioned_people) e;
  select coalesce(jsonb_object_agg(wm.user_id, '@' || replace(coalesce(wm.display_name, wm.role::text), '@', '＠')), '{}') into names
    from public.workspace_members wm
   where wm.workspace_id = m.workspace_id and wm.user_id = any (tokens::uuid[]) and private.person_in_channel(wm.user_id, m.channel_id, false);
  for i in 1..cardinality(tokens) loop
    says := says || parts[i];
    say := coalesce(called->>lower(tokens[i]), names->>lower(tokens[i]), '<@' || tokens[i] || '>');
    if called ? lower(tokens[i]) and cardinality(places) < max_places then
      places := places || jsonb_build_object('id', lower(tokens[i]), 'at', char_length(says), 'len', char_length(say));
    end if;
    says := says || say;
  end loop;
  says := says || parts[cardinality(parts)];

  -- Nothing to do, also when the answer to the same call was lost.
  if says = was then
    return jsonb_build_object('version', m.version, 'edited_at', m.edited_at);
  elsif m.version is distinct from p_version then
    raise exception 'edit_conflict: this message was changed meanwhile' using errcode = '55000';
  elsif says !~ '\S' and jsonb_array_length(m.attachments) = 0 then
    raise exception 'edit_empty: the message would be empty' using errcode = '22023';
  elsif char_length(says) > 32000 then
    raise exception 'edit_long: a message has at most 32000 characters' using errcode = '22023';
  end if;
  now_ := clock_timestamp();
  -- Only what was sent within the time limit can have been changed in the last minute.
  if (select count(*) filter (where x.edited_at > now_ - interval '1 minute')
             + coalesce(sum((select count(*) from private.message_versions v
                              where v.message_id = x.id and v.version > 1 and v.written_at > now_ - interval '1 minute')), 0)
        from public.messages x
       where x.sender_kind = 'human' and x.sender_user_id = p_user_id and x.version > 1
         and x.created_at > now_ - interval '1 minute' - (select s.time_limit from private.edit_settings s)) >= a_minute then
    raise exception 'edit_rate: at most % changes a minute, wait a moment', a_minute using errcode = '54000';
  end if;

  -- What it said goes as it is stored.
  insert into private.message_versions (message_id, version, body, body_enc, body_key, mentioned_people, written_at)
  values (m.id, m.version, m.body, m.body_enc, m.body_key, m.mentioned_people, coalesce(m.edited_at, m.created_at));
  -- As private.messages_seal_body: with a key in use and no way to read it, nothing is stored.
  select x.id into k from private.message_keys x where x.active;
  if says = '' then
    k := null;
  end if;
  update public.messages x
     set body = case when k is null then says else '' end,
         body_enc = case when k is not null then private.message_seal(says, k) end,
         body_key = k, mentioned_people = to_jsonb(places), version = m.version + 1, edited_at = now_
   where x.id = m.id;
  -- The workspace's owner and admins read that log, and are not in a direct message.
  if not private.is_dm(m.channel_id) then
    perform private.hub_audit(m.workspace_id, 'human', p_user_id, null, null, 'message.edited', 'message', m.id::text,
                              jsonb_build_object('version', m.version + 1));
  end if;
  return jsonb_build_object('version', m.version + 1, 'edited_at', now_);
end;
$$;
revoke all on function public.hub_edit_message(uuid, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.hub_edit_message(uuid, uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 3. What the page shows
-- ---------------------------------------------------------------------------
-- For the messages the person can read, at most 200 of those asked for.
--   blocked    why they can't change it (private.edit_block), or null
--   until      when the time for it is over; null when it is not theirs to change
--   bots       the bots that were given it, and which text: [{"agent_id", "version"}]
create function public.message_edits(p_message_ids uuid[])
returns table (message_id uuid, version smallint, edited_at timestamptz, blocked text, until timestamptz, bots jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := (select auth.uid());
  return query
    select m.id, m.version, m.edited_at, b.why,
           case when b.why is null then m.created_at + (select s.time_limit from private.edit_settings s) end,
           coalesce((select jsonb_agg(jsonb_build_object('agent_id', g.agent_id, 'version', g.v) order by g.id)
                       from (select d.id, d.agent_id,
                                    -- Handed out before there were versions: the first.
                                    coalesce(d.handed_version, case when d.attempt > 0 then 1 end,
                                             (select min(w.version) from private.mcp_webhook_deliveries w where w.event_id = d.id)) as v
                               from public.delivery_events d where d.workspace_id = m.workspace_id and d.message_id = m.id) g
                      where g.v is not null), '[]')
      from public.messages m
      cross join lateral (select private.edit_block(m, me) as why offset 0) b
     where m.id = any (array(select x.id from unnest(p_message_ids) x (id) limit 200)) and private.can_read_channel(m.channel_id);
end;
$$;

-- Every text a message had, the last one with them. For whoever can read the channel, also while changing is off.
create function public.message_versions(p_message_id uuid)
returns table (version smallint, body text, mentioned_people jsonb, written_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.signed_in_now();
  if not exists (select 1 from public.messages m where m.id = p_message_id and private.can_read_channel(m.channel_id)) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  return query
    select v.version, case when v.body_key is null then v.body else private.message_open(v.body_enc, v.body_key) end,
           v.mentioned_people, v.written_at
      from private.message_versions v where v.message_id = p_message_id
    union all
    select m.version, private.message_text(m), m.mentioned_people, coalesce(m.edited_at, m.created_at)
      from public.messages m where m.id = p_message_id
    order by 1;
end;
$$;
revoke all on function public.message_edits(uuid[]), public.message_versions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.message_edits(uuid[]), public.message_versions(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Two that were there
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.hub_task_add(p_user_id uuid, p_message_id uuid, p_title text DEFAULT NULL::text, p_goal_id uuid DEFAULT NULL::uuid, p_agent_id uuid DEFAULT NULL::uuid, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  m public.messages;
  ch public.channels;
  t public.tasks;
  found_id uuid;
begin
  select * into m from public.messages where id = p_message_id;
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  perform 1 from public.workspaces w where w.id = m.workspace_id for share;
  select * into ch from public.channels where id = m.channel_id for share;
  if ch.id is null or not private.person_in_channel(p_user_id, ch.id, false) then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  perform private.channel_not_archived(ch.id);
  if ch.e2e then
    raise exception 'task_e2e: a message of an end-to-end encrypted channel can''t be a task: its title would be stored where the server can read it'
      using errcode = '55000';
  elsif not private.person_in_channel(p_user_id, ch.id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  elsif m.sender_kind = 'system' or m.type = 'approval_request' then
    raise exception 'a notice or an approval request can''t be a task' using errcode = '22023';
  end if;

  -- The message that gave a task is that task.
  select x.id into found_id from public.tasks x where x.source_message_id = m.id;
  if found_id is null then
    select a.task_id into found_id from public.task_assignments a where a.message_id = m.id and a.task_id is not null limit 1;
  end if;
  if found_id is null then
    if p_goal_id is not null and not exists (select 1 from public.goals g where g.id = p_goal_id and g.channel_id = ch.id) then
      raise exception 'goal not found' using errcode = 'P0002';
    elsif p_due_at is not null and p_agent_id is null then
      raise exception 'a deadline needs a bot that gets the task' using errcode = '22023';
    end if;
    if p_agent_id is not null then
      perform private.task_bot_known(p_agent_id, ch.id);
    end if;
    if m.type = 'task_request' then
      -- Sent before there was a task list. A bot that is still at it goes on with it,
      -- under the message's own title; its answer waits for this, or this for it.
      perform 1 from public.delivery_events e where e.workspace_id = m.workspace_id and e.message_id = m.id order by e.id for update;
      t := private.task_of_request(m, p_user_id);
      if t.id is not null then
        if t.state = 'doing' and p_agent_id <> t.agent_id then
          raise exception 'task_taken: @% has this task already', (select a.handle from public.agents a where a.id = t.agent_id) using errcode = '55000';
        end if;
        if p_goal_id is not null then
          update public.tasks set goal_id = p_goal_id where id = t.id;
        end if;
        if p_agent_id is not null and t.state = 'open' then
          perform private.task_give(t, p_user_id, p_agent_id, null, p_due_at, 'given');
        end if;
        return (private.tasks_json(array[t.id])->0) || '{"duplicate": false}';
      end if;
    end if;
    insert into public.tasks (workspace_id, channel_id, goal_id, source_message_id, title, confirm_user_id, added_by_user_id)
    values (ch.workspace_id, ch.id, p_goal_id, m.id,
            case when p_title is null then private.task_title(m) else private.task_line(p_title, 200, 'the title') end,
            p_user_id, p_user_id)
    on conflict (source_message_id) do nothing
    returning * into t;
    if t.id is null then -- someone else added it at the same moment
      select x.id into found_id from public.tasks x where x.source_message_id = m.id;
    elsif p_title is null and m.version <> (select x.version from public.messages x where x.id = m.id) then
      -- Changed since it was read above. From the insert on it can't be: the row of the task holds the message, and
      -- hub_edit_message then finds the task. The message comes last here, too, after the owner's place.
      select * into m from public.messages where id = m.id;
      update public.tasks set title = private.task_title(m) where id = t.id returning * into t;
    end if;
  end if;
  if found_id is not null then
    return (private.tasks_json(array[found_id])->0) || '{"duplicate": true}';
  end if;

  update public.task_assignments a set task_id = t.id where a.message_id = m.id and a.task_id is null;
  perform private.task_log(t, 'added', null, p_user_id, null, null);
  if p_agent_id is not null then
    perform private.task_give(t, p_user_id, p_agent_id, null, p_due_at, 'given');
  end if;
  return (private.tasks_json(array[t.id])->0) || '{"duplicate": false}';
end;
$function$;

CREATE OR REPLACE FUNCTION private.message_at(m public.messages, p_version smallint)
 RETURNS public.messages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  was record;
begin
  if p_version is null or p_version = m.version then
    return m;
  end if;
  -- One query: the text moves from one table to the other.
  select x.* into was from (
    select v.body, v.body_enc, v.body_key, v.mentioned_people, case when v.version > 1 then v.written_at end as edited_at
      from private.message_versions v where v.message_id = m.id and v.version = p_version
    union all
    select n.body, n.body_enc, n.body_key, n.mentioned_people, n.edited_at
      from public.messages n where n.id = m.id and n.version = p_version) x;
  if not found then
    -- Said in place of the text: another one would pass for what the bot was given. No error: one message must not keep
    -- a bot from all the others.
    raise warning 'message % has no version %', m.id, p_version;
    m.body := '（這則訊息原本的內容找不到了，請到頻道看現在的內容。The text this was sent with is gone: read the channel for what it says now.）';
    m.body_enc := null;
    m.body_key := null;
    m.mentioned_people := '[]';
    return m;
  end if;
  m.version := p_version;
  m.body := was.body;
  m.body_enc := was.body_enc;
  m.body_key := was.body_key;
  m.mentioned_people := was.mentioned_people;
  m.edited_at := was.edited_at;
  return m;
end;
$function$;
