-- Goes back from 20270102130000_edit_message. Not a migration: nothing applies it by itself.
-- Apply the whole file in one transaction (psql -1), and take its row out of supabase_migrations.schema_migrations.
-- Find that row by name = 'edit_message', not by the number of this file: the hosted project records the time it was
-- applied as the version.
--
-- The order: the page and the api that use it first, then this one, then 20270102110000_plan_limits_once, and then
-- 20270102090000_message_versions, which refuses while hub_edit_message is there, or while plan_limits_once is. To stop changes only, switch them off and keep all of it:
--   update private.edit_settings set enabled = false;
--
-- Messages that were changed stay as they are now, and what they said before stays in private.message_versions; no page
-- can read it then. Bots are handed the text they had first as before. 20270102090000_message_versions can't be gone back from
-- any more once a message was changed.
--
-- It stops, and nothing has changed, when a later migration changed one of the functions: go back from that one first.
-- It keeps no message waiting. A vacuum of delivery_events can stop it after 0.8 seconds: run it again.

set local lock_timeout = '800ms';

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('public.hub_task_add(uuid,uuid,text,uuid,uuid,timestamptz)', 'abb2c769f872d0db76dc37ade7a635d4'),
    ('private.message_at(public.messages,smallint)', 'b517937e146b45e068ac64201a51ff10'),
    ('public.hub_edit_message(uuid,uuid,text,integer)', 'f2ac9f5076700544d35c2ad77f34fd91'),
    ('public.message_edits(uuid[])', '2990c470448fe3b1bc6b60d4813cd8f1'),
    ('public.message_versions(uuid)', '550558505186f840e315d35fce22db07'),
    ('private.edit_block(public.messages,uuid)', '96cd4d00cabca8c981d9c28965f433ab')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was after 20270102130000_edit_message: go back from what changed it first', f.signature;
    end if;
  end loop;
end
$guard$;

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
    raise warning 'message % has no version %', m.id, p_version;
    return m; -- one message must not keep a bot from all the others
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

drop function public.hub_edit_message(uuid, uuid, text, integer), public.message_edits(uuid[]), public.message_versions(uuid),
  private.edit_block(public.messages, uuid);
comment on column public.delivery_events.handed_version is null;
comment on column private.mcp_webhook_deliveries.version is null;
