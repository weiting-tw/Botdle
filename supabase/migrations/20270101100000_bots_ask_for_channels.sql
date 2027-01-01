-- A bot can ask for a new channel, and a person decides.
--
-- 1. How far a bot may go is one more action beside wake_bots, create_tasks and
--    attach_files, in the same table and the same two layers: `create_channels`.
--    It has three answers: `off`, `ask` (no row, so every bot starts with it) and
--    `allow`. The stricter layer counts: without asking only when both allow it.
-- 2. public.hub_create_channel, for a bot by any way it is connected. With `ask` it
--    is an approval request like any other, with what will be made in its columns;
--    only the workspace's owner and admins decide it, and it ends after 7 days.
-- 3. hub_decide_approval makes the channel in the same transaction as the decision,
--    so an approval makes one channel, once, and a request that was rejected, taken
--    back or ran out makes none. It is the channel of the person who approved.
--
-- What signed-in people and the sign-ins of AI assistants may write stays as it
-- was: the row policies of channels are not touched.

set local lock_timeout = '800ms'; -- when a table is busy this gives up, not somebody's request; then apply it again

-- The functions this writes anew have to be the ones it was written from. Those of part 5 have their own check.
do $guard$
declare
  f record;
begin
  for f in select * from (values
      ('private.approval_json(public.approvals)', '0382237d035cce57b3787d7c4db14648'),
      ('public.hub_decide_approval(uuid,uuid,text,text)', '1ed8a83bf5c0df1448b05bdd728ddbe7'),
      ('public.hub_set_bot_permission(uuid,uuid,text,uuid,text,boolean)', '1d9e2e5b5e633f8af0106121ca8d5863')) v (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. How far a bot may go
-- ---------------------------------------------------------------------------
alter table public.bot_permission_blocks
  add column mode text not null default 'off' check (mode in ('off', 'allow')),
  drop constraint bot_permission_blocks_action_check,
  add constraint bot_permission_blocks_action_check
    check (action in ('wake_bots', 'create_tasks', 'attach_files', 'create_channels')),
  add constraint bot_permission_blocks_mode_action check (mode = 'off' or action = 'create_channels'),
  -- A channel that is not there yet has no rule of its own.
  add constraint bot_permission_blocks_channels_everywhere check (action <> 'create_channels' or channel_id is null);
comment on column public.bot_permission_blocks.mode is
  'off: taken away. allow: only for create_channels, which asks a person as long as there is no row.';

create function private.bot_channel_rule(p_agent_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when count(*) filter (where b.mode = 'off') > 0 then 'off'
              -- One row of each layer. The channels are in the name of the bot's owner, so the
              -- yes of who had the bot before does not count.
              when count(*) filter (where b.mode = 'allow'
                                      and (b.layer = 'workspace' or b.set_by = private.bot_owner(p_agent_id))) = 2 then 'allow'
              else 'ask' end
    from public.bot_permission_blocks b
   where b.agent_id = p_agent_id and b.action = 'create_channels';
$$;
revoke all on function private.bot_channel_rule(uuid) from public, anon, authenticated;
grant execute on function private.bot_channel_rule(uuid) to service_role;

-- As it was, with p_mode for create_channels. A new argument needs a new function;
-- calls without it still find it.
drop function public.hub_set_bot_permission(uuid, uuid, text, uuid, text, boolean);
create function public.hub_set_bot_permission(
  p_user_id uuid, p_agent_id uuid, p_layer text, p_channel_id uuid, p_action text, p_allowed boolean, p_mode text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
  was text;
  n integer;
begin
  perform 1 from public.workspaces w where w.id = (select g.workspace_id from public.agents g where g.id = p_agent_id) for share;
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_layer = 'bot_owner' then
    if p_user_id is distinct from private.bot_owner(a.id) then
      raise exception 'only the owner of the bot can change this' using errcode = '42501';
    end if;
    if p_channel_id is not null then
      raise exception 'the bot''s owner sets it for every channel' using errcode = '22023';
    end if;
  elsif p_layer = 'workspace' then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
    if p_channel_id is not null and not exists (
      select 1 from public.channels c where c.id = p_channel_id and c.workspace_id = a.workspace_id) then
      raise exception 'channel not found' using errcode = 'P0002';
    end if;
  else
    raise exception 'layer must be bot_owner or workspace' using errcode = '22023';
  end if;

  if p_action = 'create_channels' then
    if p_channel_id is not null then
      raise exception 'create_channels is set for the whole workspace, not for one channel' using errcode = '22023';
    end if;
    if p_mode is null or p_mode not in ('off', 'ask', 'allow') then
      raise exception 'mode must be off, ask or allow' using errcode = '22023';
    end if;
    select b.mode into was from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action
       and (b.mode = 'off' or b.layer = 'workspace' or b.set_by = p_user_id); -- as private.bot_channel_rule
    was := coalesce(was, 'ask');
    -- Also when it stays the same: whose yes it is counts.
    delete from public.bot_permission_blocks b where b.agent_id = a.id and b.layer = p_layer and b.action = p_action;
    if p_mode <> 'ask' then
      insert into public.bot_permission_blocks (workspace_id, agent_id, layer, action, mode, set_by)
      values (a.workspace_id, a.id, p_layer, p_action, p_mode, p_user_id);
    end if;
    if was <> p_mode then
      perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
        'agent.permission_changed', 'agent', a.id::text,
        jsonb_build_object('layer', p_layer, 'action', p_action, 'from', was, 'mode', p_mode));
    end if;
    return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'action', p_action, 'mode', p_mode, 'changed', was <> p_mode);
  end if;

  if p_action is null or p_action not in ('wake_bots', 'create_tasks', 'attach_files') then
    raise exception 'action must be wake_bots, create_tasks, attach_files or create_channels' using errcode = '22023';
  end if;
  if p_allowed is null then
    raise exception 'allowed must be true or false' using errcode = '22023';
  end if;

  if p_allowed then
    delete from public.bot_permission_blocks b
     where b.agent_id = a.id and b.layer = p_layer and b.action = p_action and b.channel_id is not distinct from p_channel_id;
  else
    insert into public.bot_permission_blocks (workspace_id, agent_id, channel_id, layer, action, set_by)
    values (a.workspace_id, a.id, p_channel_id, p_layer, p_action, p_user_id)
    on conflict on constraint bot_permission_blocks_once do nothing;
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      'agent.permission_changed', 'agent', a.id::text,
      jsonb_build_object('layer', p_layer, 'channel_id', p_channel_id, 'action', p_action, 'allowed', p_allowed));
  end if;
  return jsonb_build_object('agent_id', a.id, 'layer', p_layer, 'channel_id', p_channel_id, 'action', p_action,
                            'allowed', p_allowed, 'changed', n > 0);
end;
$$;
revoke all on function public.hub_set_bot_permission(uuid, uuid, text, uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.hub_set_bot_permission(uuid, uuid, text, uuid, text, boolean, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. What an approval does when it is given
-- ---------------------------------------------------------------------------
-- Null for all that a bot does itself once it has the answer. What the channel is
-- for is not here: it is the request's message after its first line, encrypted
-- whenever messages are, like the reason of a decision (private.approval_note).
alter table public.approvals
  add column action text check (action = 'create_channel'),
  add column action_args jsonb, -- name, agent_ids
  add column made_channel_id uuid,
  add constraint approvals_action_args_check check ((action is null) = (action_args is null)),
  add constraint approvals_made_channel_fkey
    foreign key (workspace_id, made_channel_id) references public.channels (workspace_id, id)
    on delete set null (made_channel_id);
create index approvals_made_channel_idx on public.approvals (workspace_id, made_channel_id);

create or replace function private.approval_json(a public.approvals)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'approval_id', a.id, 'message_id', a.request_message_id, 'channel_id', a.channel_id,
    'status', case when a.status = 'pending' and a.expires_at <= now() then 'expired' else a.status::text end,
    -- All of it: message.reply_to of an event is cut at 600 characters.
    'text', coalesce(a.action_summary, r.body),
    'approver_ids', to_jsonb(a.approver_ids), 'created_at', a.created_at, 'expires_at', a.expires_at,
    'decided_at', a.decided_at,
    'decided_by', case when a.decided_by is not null
                       then private.hub_sender(a.workspace_id, 'human', a.decided_by, null, null) - 'kind' - 'agent_handle' end,
    'note', private.approval_note(a))
    || case when a.action is null then '{}'::jsonb else jsonb_build_object(a.action, jsonb_build_object(
         'name', a.action_args->>'name',
         'purpose', nullif(substr(r.body, nullif(strpos(r.body, chr(10)), 0) + 1), ''),
         'bots', (select coalesce(jsonb_agg(g.handle order by g.handle), '[]') from public.agents g
                   where g.workspace_id = a.workspace_id and a.action_args->'agent_ids' ? g.id::text and g.archived_at is null),
         'channel_id', a.made_channel_id)) end
    from (select 1) one
    left join lateral (select private.message_text(m) as body from public.messages m where m.id = a.request_message_id) r on true;
$$;

-- ---------------------------------------------------------------------------
-- 3. Making it
-- ---------------------------------------------------------------------------
-- For a person, as the web page does: they are its admin (channels_add_creator),
-- and the bots can post. A bot that was deleted since is left out: the lock waits
-- for one that is being deleted.
create function private.channel_make(p_workspace_id uuid, p_name text, p_user_id uuid, p_agent_ids uuid[])
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  made uuid;
begin
  begin
    insert into public.channels (workspace_id, name, created_by) values (p_workspace_id, p_name, p_user_id) returning id into made;
  exception when unique_violation then
    raise exception 'channel_exists: there is already a channel #%, maybe an archived one', p_name using errcode = '55000';
  end;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission, added_by)
  select g.workspace_id, made, 'agent', g.id, 'post', p_user_id
    from public.agents g
   where g.workspace_id = p_workspace_id and g.id = any (p_agent_ids) and g.archived_at is null
   order by g.id
     for share;
  return made;
end;
$$;
revoke all on function private.channel_make(uuid, text, uuid, uuid[]) from public, anon, authenticated;
grant execute on function private.channel_make(uuid, text, uuid, uuid[]) to service_role;

-- p_channel_id or p_event_id: where the bot is, and the card shows. Everything that
-- keeps a bot from posting there (a pause, the day's limit, its plan, a 🔒 channel)
-- keeps it from this too, because both ways write a message there.
create function public.hub_create_channel(
  p_token text, p_channel_id uuid, p_event_id bigint, p_name text, p_purpose text default null, p_bots text[] default '{}'
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  most constant integer := 3;       -- requests of one bot that wait for a person
  most_a_day constant integer := 10; -- channels that a bot makes without asking
  c public.connectors;
  at_id uuid := p_channel_id;
  rule text;
  -- As on the web page.
  v_name text := regexp_replace(regexp_replace(lower(btrim(coalesce(p_name, ''), E' \t\r\n')), '^#', ''), '\s+', '-', 'g');
  purpose text := btrim(replace(coalesce(p_purpose, ''), E'\r\n', E'\n'), E' \t\r\n');
  unseen text;
  bots text[] := array(select distinct ltrim(lower(btrim(x)), '@') from unnest(p_bots) x where btrim(x) <> '');
  ids uuid[];
  missing text;
  args jsonb;
  said text;
  a public.approvals;
  owner uuid;
  made uuid;
  r jsonb;
begin
  -- Before the token, as hub_remove_member: each would wait for the other.
  perform 1 from public.workspaces w
   where w.id = (select x.workspace_id from public.connector_credentials k join public.connectors x on x.id = k.connector_id
                  where k.token_hash = private.hub_sha256(coalesce(p_token, ''))) for share;
  c := private.hub_connector(p_token);
  if p_event_id is not null then
    select m.channel_id into at_id from public.delivery_events d join public.messages m on m.id = d.message_id
     where d.id = p_event_id and d.connector_id = c.id;
    if at_id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
  end if;
  if at_id is null then
    raise exception 'channel_id or event_id required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.channel_members cm
                  where cm.channel_id = at_id and cm.kind = 'agent' and cm.agent_id = c.agent_id and cm.permission in ('post', 'task')) then
    raise exception 'agent is not allowed to post in this channel' using errcode = '42501';
  end if;
  if exists (select 1 from public.channels ch where ch.id = at_id and ch.e2e) then
    raise exception 'e2e_not_yet: this does not work in an end-to-end encrypted channel' using errcode = '55000';
  end if;

  -- One call of a bot at a time, so that a repeat finds what the first one made, and
  -- nobody passes the limits. Not with a stronger lock of the bot: a message that calls
  -- it waits for that one with the channel's budget taken, which this needs next.
  perform pg_advisory_xact_lock(hashtextextended('botdle.create_channel.' || c.agent_id, 0));
  -- Waits for hub_set_bot_permission, and the other way round.
  perform 1 from public.agents g where g.id = c.agent_id and g.archived_at is null for share;
  if not found then
    raise exception 'this bot was deleted' using errcode = '42501';
  end if;
  rule := private.bot_channel_rule(c.agent_id);
  if rule = 'off' then
    raise exception 'bot_permission: this bot may not create channels; % turned it off. Nothing was made, and nobody was asked.',
      (select string_agg(case b.layer when 'bot_owner' then 'its owner' else 'an owner or admin of the workspace' end, ' and ' order by b.layer)
         from public.bot_permission_blocks b where b.agent_id = c.agent_id and b.action = 'create_channels' and b.mode = 'off')
      using errcode = '42501';
  end if;

  if v_name !~ '^[a-z0-9][a-z0-9_-]{0,79}$' then
    raise exception 'the name takes a-z, 0-9, - and _, starts with a letter or a digit, and has at most 80 characters' using errcode = '22023';
  end if;
  if char_length(purpose) > 500 then
    raise exception 'purpose is over the 500 character limit' using errcode = '22023';
  end if;
  -- A person decides by what the card shows: nothing in it that can't be seen, or that turns the text
  -- around. Control characters but the line break, and those without a width or for the direction.
  unseen := substring(purpose from '[\u0001-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\U000e0000-\U000e007f]');
  if unseen is not null then
    raise exception 'purpose has a character that people can''t see (U+%); only line breaks are allowed besides visible text',
      upper(lpad(to_hex(ascii(unseen)), 4, '0')) using errcode = '22023';
  end if;
  if cardinality(bots) > 20 then
    raise exception 'at most 20 bots' using errcode = '22023';
  end if;
  -- Only bots it can know: those it shares a channel with, and the others of its owner.
  owner := private.bot_owner(c.agent_id);
  select array_agg(g.id), (select x from unnest(bots) x where x <> all (coalesce(array_agg(g.handle), '{}')) order by x limit 1)
    into ids, missing
    from public.agents g
   where g.workspace_id = c.workspace_id and g.handle = any (bots) and g.archived_at is null
     and (g.id = c.agent_id or private.bot_owner(g.id) = owner
          or exists (select 1 from public.channel_members me join public.channel_members b on b.channel_id = me.channel_id
                      where me.kind = 'agent' and me.agent_id = c.agent_id and b.kind = 'agent' and b.agent_id = g.id));
  if missing is not null then
    raise exception 'there is no bot @% in the channels of this bot', left(missing, 80) using errcode = 'P0002';
  end if;
  ids := array(select x from unnest(coalesce(ids, '{}') || c.agent_id) x group by x order by x);
  args := jsonb_build_object('name', v_name, 'agent_ids', to_jsonb(ids));

  -- The same call again, or one for a name that this bot already asks for.
  select * into a from public.approvals x
   where x.workspace_id = c.workspace_id and x.requested_by_agent_id = c.agent_id and x.action = 'create_channel'
     and x.status = 'pending' and x.expires_at > now() and x.action_args->>'name' = v_name;
  if a.id is not null then
    r := private.approval_json(a);
    if a.action_args = args and coalesce(r->'create_channel'->>'purpose', '') = purpose then
      return r || '{"duplicate": true}';
    end if;
    raise exception 'channel_asked: this bot already asks for #% with another purpose or other bots, in approval %; that one has to be cancelled or decided first',
      v_name, a.id using errcode = '55000';
  end if;
  if exists (select 1 from public.channels ch where ch.workspace_id = c.workspace_id and ch.name = v_name) then
    raise exception 'channel_exists: there is already a channel #%; %', v_name,
      case when exists (select 1 from public.channels ch join public.channel_members m on m.channel_id = ch.id
                         where ch.workspace_id = c.workspace_id and ch.name = v_name and ch.archived_at is null
                           and m.kind = 'agent' and m.agent_id = c.agent_id)
           then 'this bot is in it' else 'this bot is not in it, or it is archived: people of the workspace can change that' end
      using errcode = '55000';
  end if;

  said := '建立頻道 #' || v_name || '，加入 '
          || (select string_agg('@' || g.handle, ' ' order by g.handle) from public.agents g where g.id = any (ids))
          || case when purpose <> '' then chr(10) || purpose else '' end;

  if rule = 'ask' then
    if (select count(*) from public.approvals x
         where x.workspace_id = c.workspace_id and x.requested_by_agent_id = c.agent_id and x.action = 'create_channel'
           and x.status = 'pending' and x.expires_at > now()) >= most then
      raise exception 'channel_requests: % channels that this bot asked for still wait for a person', most using errcode = '54000';
    end if;
    r := public.hub_request_approval(p_token, null, case when p_event_id is null then at_id end, p_event_id, said, '{}',
                                     now() + interval '7 days', null);
    update public.approvals set action = 'create_channel', action_args = args where id = (r->>'approval_id')::uuid returning * into a;
    return private.approval_json(a) || '{"duplicate": false}';
  end if;

  if (select count(*) from public.audit_log l
       where l.workspace_id = c.workspace_id and l.at > now() - interval '1 day' and l.action = 'channel.created'
         and l.actor_agent_id = c.agent_id) >= most_a_day then
    raise exception 'channel_requests: this bot made % channels within a day, which is the most', most_a_day using errcode = '54000';
  end if;
  -- Said where the bot is, so that people see it. Without a half-width @: it calls nobody.
  r := public.hub_send_message(p_token, at_id, replace('已' || said, '@', '＠'), null, null, 'status');
  made := private.channel_make(c.workspace_id, v_name, owner, ids);
  -- The bot's own words, which no person has read: not in the channel's brief, which has a person as its author.
  update public.channels set topic = nullif(purpose, '') where id = made;
  update public.messages set meta = jsonb_build_object('event', 'channel_made', 'channel_id', made, 'name', v_name)
   where id = (r->>'message_id')::uuid;
  perform private.hub_audit(c.workspace_id, 'agent', null, c.agent_id, c.id, 'channel.created', 'channel', made::text,
    jsonb_build_object('name', v_name, 'agent_ids', to_jsonb(ids), 'manager', owner));
  return jsonb_build_object('status', 'created', 'create_channel', jsonb_build_object(
    'name', v_name, 'purpose', nullif(purpose, ''),
    'bots', (select jsonb_agg(g.handle order by g.handle) from public.agents g where g.id = any (ids)), 'channel_id', made));
end;
$$;
revoke all on function public.hub_create_channel(text, uuid, bigint, text, text, text[]) from public, anon, authenticated;
grant execute on function public.hub_create_channel(text, uuid, bigint, text, text, text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Deciding
-- ---------------------------------------------------------------------------
-- As it was, with the channel. When it can't be made (the name was taken since),
-- all is undone: the request still waits, and the person reads why.
create or replace function public.hub_decide_approval(p_user_id uuid, p_approval_id uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.approvals;
  req public.messages;
  res uuid;
  made uuid;
  purpose text;
  ids uuid[]; -- the bots of the channel, with the one that asked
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

  if a.action = 'create_channel' and p_decision = 'approved' then
    ids := array(select x::uuid from jsonb_array_elements_text(a.action_args->'agent_ids') x);
    -- Waits for a change of what the bot may do, and the other way round. All of them, in
    -- the order that others lock several bots in.
    perform 1 from public.agents g where g.id = any (ids) order by g.id for share;
    if not exists (select 1 from public.agents g join public.connectors c on c.agent_id = g.id and c.status <> 'revoked'
                    where g.id = a.requested_by_agent_id and g.archived_at is null) then
      raise exception 'channel_asker_gone: the bot that asked for this channel is no longer connected' using errcode = '55000';
    end if;
    if private.bot_channel_rule(a.requested_by_agent_id) = 'off' then
      raise exception 'channel_asker_off: this bot may no longer create channels' using errcode = '55000';
    end if;
    made := private.channel_make(a.workspace_id, a.action_args->>'name', p_user_id, ids);
    -- The person read it on the card, and it is their channel: it becomes its goal.
    purpose := private.approval_json(a)->'create_channel'->>'purpose';
    if purpose is not null then
      perform public.hub_set_channel_brief(p_user_id, made, jsonb_build_object('goal', purpose));
    end if;
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, null, null, 'channel.created', 'channel', made::text,
      jsonb_build_object('name', a.action_args->>'name', 'agent_ids', a.action_args->'agent_ids', 'approval_id', a.id,
                         'requested_by_agent_id', a.requested_by_agent_id));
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
     set status = p_decision::public.approval_status, decided_by = p_user_id, decided_at = now(), result_message_id = res, made_channel_id = made
   where id = a.id
  returning * into a;
  -- Without the note, which may be encrypted: it is in the result's message.
  perform private.hub_audit(a.workspace_id, 'human', p_user_id, null, null, 'approval.' || p_decision, 'approval', a.id::text,
    jsonb_build_object('channel_id', a.channel_id, 'message_id', req.id, 'result_message_id', res, 'has_note', note is not null,
                       'requested_by_agent_id', a.requested_by_agent_id, 'requested_by_user_id', a.requested_by_user_id));
  return private.approval_json(a) || '{"changed": true}';
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Told beforehand
-- ---------------------------------------------------------------------------
-- From supabase/db-functions/public.hub_bot_channels.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_channels(text)'::regprocedure) is distinct from 'd3ed3254e63f4b02f6dd0b220cd5c817' then
    raise exception 'public.hub_bot_channels is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_bot_channels(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  me public.agents;
begin
  select * into me from public.agents where id = c.agent_id;
  return jsonb_build_object(
    'you', jsonb_build_object('handle', me.handle, 'display_name', me.display_name, 'create_channels', private.bot_channel_rule(me.id)),
    'workspace', (select jsonb_build_object('name', w.name) from public.workspaces w where w.id = c.workspace_id),
    'channels', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit, 'paused', ch.paused_at is not null,
        'permissions', private.bot_permissions(me.id, ch.id),
        'channel_context', private.channel_context(ch.id), 'roster', private.channel_roster(ch.id, me.id),
        'bots', (select coalesce(jsonb_agg(a.handle order by a.handle), '[]'::jsonb)
                   from public.channel_members m2 join public.agents a on a.id = m2.agent_id
                  where m2.channel_id = ch.id and m2.kind = 'agent' and a.id <> me.id and a.archived_at is null))
        order by ch.name), '[]'::jsonb)
      from public.channel_members m join public.channels ch on ch.id = m.channel_id
      where m.agent_id = me.id and m.kind = 'agent' and ch.archived_at is null));
end;
$function$;

-- From supabase/db-functions/public.hub_mcp_webhook_claim.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_mcp_webhook_claim(text,integer)'::regprocedure) is distinct from '1a611f54c15c68a3db7b243d8a37de57' then
    raise exception 'public.hub_mcp_webhook_claim is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_mcp_webhook_claim(p_key text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  items jsonb;
begin
  perform private.mcp_webhook_check_key(p_key);
  perform private.channel_close_waiting();
  with due as (
    select d.id from private.mcp_webhook_deliveries d
    where d.state = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ), allowed as (
    select d.id
    from due
    join private.mcp_webhook_deliveries d on d.id = due.id
    join private.mcp_subscriptions s on s.id = d.subscription_id and s.expires_at > now()
    join public.connectors c on c.id = s.connector_id and c.status <> 'revoked'
    join public.agents a on a.id = c.agent_id and a.archived_at is null
    join public.delivery_events e on e.id = d.event_id and e.connector_id = c.id and e.workspace_id = c.workspace_id
      and e.state not in ('replied', 'failed', 'timeout')
      and (s.channel_id is null or s.channel_id = e.channel_id)
    join public.channel_members cm on cm.channel_id = e.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
    where d.attempt < 5
      and not exists (select 1 from public.channels x where x.id = e.channel_id and x.archived_at is not null)
      and exists (select 1 from public.connector_credentials k
                  where k.connector_id = c.id and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()))
  ), taken as (
    update private.mcp_webhook_deliveries d
       set state = case when al.id is null then 'abandoned' else 'pending' end,
           last_error = case when al.id is null and d.attempt < 5 then 'not_allowed' else d.last_error end,
           attempt = d.attempt + case when al.id is null then 0 else 1 end,
           next_attempt_at = now() + make_interval(mins => least(d.attempt + 1, 4))
      from due left join allowed al on al.id = due.id
     where d.id = due.id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'attempt', t.attempt, 'webhook_id', t.webhook_id,
           'subscription_id', s.id, 'url', s.url,
           'secrets', case when s.old_secret_until > now() then to_jsonb(string_to_array(v.decrypted_secret, ' '))
                           else jsonb_build_array(split_part(v.decrypted_secret, ' ', 1)) end,
           'name', s.name, 'timestamp', e.created_at,
           'data', jsonb_build_object(
             'event_id', e.id, 'message_id', m.id, 'channel', ch.name, 'approval', private.approval_result(m.id) - 'text' - 'create_channel',
             'from', case when m.sender_kind = 'agent' then '@' || sa.handle
                          else private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id, null, null)->>'display_name' end,
             'text', left(private.message_text(m), 280), 'truncated', char_length(private.message_text(m)) > 280, 'hop', m.hop, 'channel_context', private.channel_context(ch.id)))), '[]'::jsonb)
    into items
  from taken t
  join private.mcp_subscriptions s on s.id = t.subscription_id
  join vault.decrypted_secrets v on v.id = s.secret_id
  join public.delivery_events e on e.id = t.event_id
  join public.messages m on m.id = e.message_id
  join public.channels ch on ch.id = e.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  where t.state = 'pending';
  return items;
end;
$function$;
