-- People are called with @, by people and by bots, and get a notification for it.
--
--   Written:  <@USER_ID> in a message. A bot may also write <@owner>: the person who owns it.
--             Nothing else calls a person: "@Ann" typed by hand is only text.
--   Stored:   "@Ann" in the text, and in messages.mentioned_people whose name stands where.
--             The text keeps the name of that day; the id stays when they change it.
--   Told:     whoever can read the channel. Someone else is named in the text and not called.
--
-- Whom a message wakes among the bots does not change: a person's name put in here is never
-- read as a bot's, and neither is what stands in <@...> (private.messages_resolve_mentions).
-- Nothing is read in 🔒 channels, approval requests, the hub's own messages and a person's status.
--
-- mentioned_people holds ids and places, no names. It can be read as the rest of the row
-- (Row Level Security), goes out with Realtime as every column does, and nobody but the
-- trigger below writes it. An account that is deleted leaves its id in what others wrote, as
-- it does in approvals.approver_ids: it leads to nobody any more.
--
-- Apply it before deploying `api` and `mcp`. Until then `api` calls a mention a reply.
-- Changes no message that is there. Apply the whole file in one transaction, as `supabase db push`
-- does. Every message waits for the locks taken here: when one can't be had at once, this gives up
-- and not the messages. Then run it again.
--
-- To take it back: put `api` and `mcp` back, drop the triggers messages_s_people and
-- messages_mention_push, and put messages_resolve_mentions, hub_push_claim, hub_push_result,
-- hub_send_message and hub_bot_channels back as they were. The column can stay.
set local lock_timeout = '800ms';

alter table public.messages add column mentioned_people jsonb not null default '[]'::jsonb;
alter table private.push_deliveries
  drop constraint push_deliveries_kind_check,
  add constraint push_deliveries_kind_check check (kind in ('reply', 'mention', 'approval'));

-- ---------------------------------------------------------------------------
-- 1. In the text
-- ---------------------------------------------------------------------------
-- What calls a person, for regexp_*. "owner" is for bots: from a person it is only text.
create function private.person_token(p_from_bot boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select '(?i)<@(' || case when p_from_bot then 'owner|' else '' end || '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})>';
$$;

-- As in 20261223160000, but what calls a person is left out: <@owner> is not the bot @owner.
create or replace function private.messages_resolve_mentions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  handles text[];
begin
  -- Mentions come from the body only; a client-supplied list is ignored.
  handles := array(
    select lower(m[1])
    from regexp_matches(regexp_replace(new.body, private.person_token(new.sender_kind = 'agent'), ' ', 'g'),
                        '(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})', 'g') as m);
  select coalesce(array_agg(distinct a.id), '{}')
    into new.mentioned_agent_ids
  from public.agents a
  where a.workspace_id = new.workspace_id
    and a.archived_at is null
    and (a.handle = any(handles)
      or (new.sender_kind = 'human' and 'all' = any(handles) and not a.human_only
          and exists (select 1 from public.channel_members cm
                      where cm.channel_id = new.channel_id and cm.kind = 'agent' and cm.agent_id = a.id)));
  return new;
end;
$$;

-- mentioned_people: [{"id", "at", "len"}], one for each place. at and len say where "@Name" stands
-- in the text, in characters (code points) from 0. "quiet": true when the bot had called this
-- person too often: the message is posted, and no notification goes out for it.
-- Refuses no message: losing a bot's answer is worse than calling nobody.
create function private.messages_people()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_people constant integer := 10; -- of one message
  max_places constant integer := 100;
  max_calls constant integer := 6;   -- messages of one bot to one person, in an hour
  from_bot constant boolean := new.sender_kind = 'agent';
  pattern constant text := private.person_token(from_bot);
  owner constant uuid := case when from_bot then private.bot_owner(new.sender_agent_id) end;
  tokens text[]; -- what stands in each <@...>
  parts text[];  -- the text around them
  ids uuid[];
  names jsonb;   -- "@Name" of each id that is in the workspace
  called jsonb;  -- of those: who is called, and whether quietly
  room integer := 32000 - char_length(new.body); -- the longest a message may be
  body text := '';
  at_ integer := 0;
  places jsonb[] := '{}';
  place jsonb;
  say text;
begin
  new.mentioned_people := '[]';
  if new.e2e is not null or new.sender_kind = 'system' or new.type = 'approval_request'
     or (new.type = 'status' and new.sender_kind = 'human') or new.body !~ pattern then
    return new;
  end if;

  tokens := array(select t.m[1] from regexp_matches(new.body, pattern, 'g') with ordinality t (m, n) order by t.n);
  parts := regexp_split_to_array(new.body, pattern);
  ids := array(select case when lower(x.token) = 'owner' then owner else x.token::uuid end
                 from unnest(tokens) with ordinality x (token, n) order by x.n);
  select coalesce(jsonb_object_agg(wm.user_id, '@' || replace(coalesce(wm.display_name, wm.role::text), '@', '＠')), '{}') into names
    from public.workspace_members wm where wm.workspace_id = new.workspace_id and wm.user_id = any (ids);
  -- No lock: messages at the same moment may go over the limit by a few.
  select coalesce(jsonb_object_agg(p.id, from_bot and (
           select count(*) from public.messages m
            where m.sender_kind = 'agent' and m.sender_agent_id = new.sender_agent_id
              and m.created_at > now() - interval '1 hour' and m.mentioned_people <> '[]'
              and exists (select 1 from jsonb_array_elements(m.mentioned_people) e
                           where e->>'id' = p.id::text and not e ? 'quiet')) >= max_calls), '{}') into called
    from (select x.id from unnest(ids) with ordinality x (id, n)
           where names ? x.id::text
           group by x.id having private.person_in_channel(x.id, new.channel_id, false)
           order by min(x.n) limit max_people) p;

  for i in 1..cardinality(ids) loop
    body := body || parts[i];
    at_ := at_ + char_length(parts[i]);
    say := names->>(ids[i]::text);
    -- Nobody here, or the name would make the message too long: as it was written.
    if say is null or char_length(say) - char_length(tokens[i]) - 3 > greatest(room, 0) then
      say := '<@' || tokens[i] || '>';
    elsif called ? ids[i]::text and cardinality(places) < max_places then
      place := jsonb_build_object('id', ids[i], 'at', at_, 'len', char_length(say));
      if (called->>(ids[i]::text))::boolean then
        place := place || '{"quiet": true}';
      end if;
      places := places || place;
    end if;
    room := room + char_length(tokens[i]) + 3 - char_length(say);
    body := body || say;
    at_ := at_ + char_length(say);
  end loop;
  new.body := body || parts[cardinality(parts)];
  new.mentioned_people := to_jsonb(places);
  return new;
exception when others then
  raise warning 'nobody called by message %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- By its name after messages_resolve_mentions, which must not read these names, and before
-- messages_zz_seal_body, which takes the text away.
create trigger messages_s_people
  before insert on public.messages
  for each row when (new.body like '%<@%' or new.mentioned_people <> '[]')
  execute function private.messages_people();

-- ---------------------------------------------------------------------------
-- 2. The notification
-- ---------------------------------------------------------------------------
create function private.push_on_mention()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  people uuid[];
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
    return new;
  end if;
  people := array(select distinct (e->>'id')::uuid from jsonb_array_elements(new.mentioned_people) e
                   where not e ? 'quiet' and (e->>'id')::uuid is distinct from new.sender_user_id);
  if cardinality(people) > 0 then
    perform private.push_queue('mention', new.id, new.channel_id, coalesce(new.sender_agent_id, new.sender_user_id), people);
  end if;
  return new;
exception when others then
  raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  return new;
end;
$$;
-- By its name before messages_push: a message that answers a person and calls them is one row
-- for each of their devices, and the first one stays.
create trigger messages_mention_push
  after insert on public.messages
  for each row when (new.mentioned_people <> '[]')
  execute function private.push_on_mention();

revoke all on function private.person_token(boolean), private.messages_people(), private.push_on_mention()
  from public, anon, authenticated, service_role;
grant execute on function private.person_token(boolean) to service_role; -- hub_send_message

-- As in 20261226140000, but a mention goes with the replies: the item's kind is reply or mention when
-- all it stands for are, else mixed.
--
-- Takes what is due, for one attempt each. Attempts: at once, then after 1, 2, 3 and 4
-- minutes (5 in all). The next time is set before sending, so what a function took that then
-- died is sent again too.
--
-- Replies and mentions of one sender in one channel to one device belong together: for a minute after one
-- was sent, or while one is on its way, the next ones wait, and then go as one notification
-- that says how many. That one stands for the others (merged_into); each keeps its own row
-- and count of attempts, so that none is lost when it fails. Approvals wait for nobody.
create or replace function public.hub_push_claim(p_key text, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  want integer := least(greatest(coalesce(p_limit, 1), 1), 50);
  items jsonb := '[]';
  hosts text[] := '{}';
  due bigint[];
  one bigint;
  mates bigint[];
  d private.push_deliveries;
  mate private.push_deliveries;
  s private.push_subscriptions;
  ch public.channels;
  why text;
  until timestamptz;
  after timestamptz;
  kind_ text;
  plain boolean;
begin
  perform private.push_check_key(p_key);
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
    return '{"items": []}';
  end if;
  if private.push_keys('{}') is null then
    raise exception 'push_keys: the private key is not in Vault' using errcode = '55000';
  end if;
  -- One at a time: two senders could take replies that belong together. It is held only for
  -- this call, not while anything is sent.
  perform pg_advisory_xact_lock(hashtext('botdle.push_claim'));
  <<fill>>
  loop
    due := array(select x.id from private.push_deliveries x
                  where x.state = 'pending' and x.next_attempt_at <= now()
                  order by x.next_attempt_at, x.id limit 100 for update skip locked);
    exit fill when cardinality(due) = 0;
    foreach one in array due loop
      exit fill when jsonb_array_length(items) >= want;
      -- Again: it may have gone with one before it.
      select * into d from private.push_deliveries x where x.id = one and x.state = 'pending' and x.next_attempt_at <= now();
      continue when not found;

      why := private.push_why_not(d);
      if why = 'session' then
        delete from private.push_subscriptions x where x.id = d.subscription_id;
        continue;
      elsif why is not null then
        update private.push_deliveries x set state = 'dropped', last_error = why where x.id = d.id;
        continue;
      end if;

      until := private.push_watching(d);
      if d.kind <> 'approval' then
        select max(case when x.state = 'sent' then x.sent_at + interval '1 minute' else x.next_attempt_at end) into after
          from private.push_deliveries x
         where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind <> 'approval'
           and x.sender_id is not distinct from d.sender_id and x.id <> d.id
           and (x.state = 'sent' and x.sent_at > now() - interval '1 minute'
                or x.state = 'pending' and x.attempt > 0 and x.next_attempt_at > now());
        until := greatest(until, after);
      end if;
      if until is not null then
        update private.push_deliveries x set next_attempt_at = until where x.id = d.id;
        continue;
      end if;

      mates := '{}';
      kind_ := d.kind;
      if d.kind <> 'approval' then
        for mate in select * from private.push_deliveries x
                     where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind <> 'approval'
                       and x.sender_id is not distinct from d.sender_id and x.id <> d.id and x.state = 'pending'
                     order by x.id for update skip locked loop
          why := private.push_why_not(mate);
          if why is not null then
            update private.push_deliveries x set state = 'dropped', last_error = why where x.id = mate.id;
          elsif private.push_watching(mate) is null then
            mates := mates || mate.id;
            if mate.kind <> d.kind then
              kind_ := 'mixed';
            end if;
          end if;
        end loop;
      end if;

      update private.push_deliveries x
         set attempt = x.attempt + 1,
             next_attempt_at = now() + make_interval(mins => least(d.attempt + 1, 4)),
             merged_into = case when x.id <> d.id then d.id end
       where x.id = d.id or x.id = any (mates);
      select * into s from private.push_subscriptions x where x.id = d.subscription_id;
      select * into ch from public.channels x where x.id = d.channel_id;
      plain := coalesce((select x.hide_names from private.push_settings x where x.user_id = d.user_id), false);
      hosts := hosts || private.push_host(s.endpoint);
      items := items || jsonb_build_object(
        'id', d.id, 'attempt', d.attempt + 1, 'kind', kind_, 'plain', plain, 'locked', ch.e2e,
        'who', case when d.kind <> 'approval' and not plain and not ch.e2e then private.push_who(d.message_id, s.lang) end,
        'channel', case when not plain and not ch.e2e then left(ch.name, 40) end,
        'channel_id', d.channel_id, 'count', 1 + cardinality(mates),
        -- How long the push service keeps it for a device that is off.
        'ttl', greatest(1, least(86400, case when d.kind = 'approval' then
                 (select floor(extract(epoch from p.expires_at - now()))::integer from public.approvals p where p.request_message_id = d.message_id) end)),
        'site', s.origin, 'lang', s.lang,
        'subscription', jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth));
    end loop;
  end loop;
  if items = '[]' then
    return '{"items": []}';
  end if;
  return private.push_keys(hosts) || jsonb_build_object('items', items);
end;
$$;

-- What became of one attempt; of an earlier one it says nothing any more. The person may have
-- seen the message while it was on its way: then it is done anyway, but a notification that
-- did go out still makes the next one wait.
create or replace function public.hub_push_result(
  p_key text, p_id bigint, p_attempt integer, p_outcome text, p_error text, p_retry_after integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d private.push_deliveries;
  code text := case when p_error ~ '^[a-z0-9_]{1,40}$' then p_error else 'other' end;
  next_at timestamptz;
begin
  perform private.push_check_key(p_key);
  if p_outcome is null or p_outcome not in ('sent', 'gone', 'retry', 'refused') then
    raise exception 'push_malformed: outcome must be sent, gone, retry or refused' using errcode = '22023';
  end if;
  perform 1 from private.push_deliveries x where x.id = p_id or x.merged_into = p_id order by x.id for update;
  select * into d from private.push_deliveries x
   where x.id = p_id and x.attempt = p_attempt and x.attempt > 0 and x.merged_into is null
     and (x.state = 'pending' or x.state = 'dropped' and x.last_error = 'seen');
  if d.id is null then
    return;
  end if;

  if p_outcome = 'gone' then
    delete from private.push_subscriptions s where s.id = d.subscription_id;
  elsif p_outcome = 'sent' then
    update private.push_deliveries x set state = 'sent', sent_at = now(), last_error = null
     where x.id = d.id or x.merged_into = d.id and x.state = 'pending';
    -- What came meanwhile waits from now on, not from when this one was taken.
    if d.kind <> 'approval' then
      update private.push_deliveries x set next_attempt_at = now() + interval '1 minute'
       where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind <> 'approval'
         and x.sender_id is not distinct from d.sender_id and x.state = 'pending';
    end if;
    update private.push_subscriptions s set last_ok_at = now() where s.id = d.subscription_id;
  else
    next_at := now() + case when p_retry_after is null then make_interval(mins => least(d.attempt, 4))
                            else make_interval(secs => greatest(p_retry_after, 60)) end;
    update private.push_deliveries x
       set state = case when p_outcome = 'retry' and x.attempt < 5 and next_at < x.created_at + interval '30 minutes'
                        then 'pending' else 'failed' end,
           next_attempt_at = next_at, last_error = code
     where (x.id = d.id or x.merged_into = d.id) and x.state = 'pending';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. What bots are told
-- ---------------------------------------------------------------------------
-- From supabase/db-functions/public.hub_bot_channels.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_channels(text)'::regprocedure) is distinct from '1ad02b1b24880c4bf6fb74e5b268732a' then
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
    'you', jsonb_build_object('handle', me.handle, 'display_name', me.display_name),
    'channels', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', ch.id, 'name', ch.name, 'topic', ch.topic, 'hop_limit', ch.hop_limit, 'paused', ch.paused_at is not null,
        'permissions', private.bot_permissions(me.id, ch.id),
        'channel_context', private.channel_context(ch.id), 'roster', private.channel_roster(ch.id, me.id),
        -- Who can read it, and so can be called with <@user_id>. Nobody can in a 🔒 channel.
        'people', case when ch.e2e then '[]'::jsonb else (
          select coalesce(jsonb_agg(private.hub_sender(ch.workspace_id, 'human', wm.user_id, null, null) - 'kind' - 'agent_handle'
                                    order by wm.role, wm.display_name, wm.user_id), '[]'::jsonb)
            from public.workspace_members wm
           where wm.workspace_id = ch.workspace_id and private.person_in_channel(wm.user_id, ch.id, false)) end,
        'bots', (select coalesce(jsonb_agg(a.handle order by a.handle), '[]'::jsonb)
                   from public.channel_members m2 join public.agents a on a.id = m2.agent_id
                  where m2.channel_id = ch.id and m2.kind = 'agent' and a.id <> me.id and a.archived_at is null))
        order by ch.name), '[]'::jsonb)
      from public.channel_members m join public.channels ch on ch.id = m.channel_id
      where m.agent_id = me.id and m.kind = 'agent' and ch.archived_at is null));
end;
$function$;

-- From supabase/db-functions/public.hub_send_message.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_send_message(text,uuid,text,text,bigint,text,jsonb,jsonb)'::regprocedure) is distinct from '65de624b3740b91b1b7c34ec2fc2e746' then
    raise exception 'public.hub_send_message is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_send_message(p_token text, p_channel_id uuid, p_body text, p_idempotency_key text, p_reply_to_event_id bigint, p_type text, p_attachments jsonb DEFAULT '[]'::jsonb, p_e2e jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  d public.delivery_events;
  parent public.messages;
  msg public.messages;
  ch_id uuid := p_channel_id;
  mtype public.message_type;
  new_hop smallint := 1;
  dup boolean := false;
  att jsonb := coalesce(p_attachments, '[]'::jsonb);
  people jsonb := '{}';
begin
  if jsonb_typeof(att) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if p_e2e is not null and (coalesce(p_body, '') <> '' or jsonb_array_length(att) > 0) then
    raise exception 'e2e takes no body and no attachments' using errcode = '22023';
  end if;
  if p_e2e is null and coalesce(trim(p_body), '') = '' and jsonb_array_length(att) = 0 then
    raise exception 'body required' using errcode = '22023';
  end if;
  begin
    mtype := coalesce(nullif(p_type, ''), 'text')::public.message_type;
  exception when invalid_text_representation then
    raise exception 'bad message type' using errcode = '22023';
  end;
  if mtype = 'approval_request' then
    raise exception 'approval requests are not in the MVP' using errcode = '22023';
  end if;

  if p_reply_to_event_id is not null then
    select * into d from public.delivery_events
    where id = p_reply_to_event_id and connector_id = c.id for update;
    if d.id is null then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
    select * into parent from public.messages where id = d.message_id;
    ch_id := d.channel_id;
    new_hop := least(parent.hop + 1, 100);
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

  -- The computer that signed it is the one that sends it: the trigger only knows the connector.
  if p_e2e is not null and not private.e2e_may_send(ch_id, p_token, p_e2e) then
    raise exception 'e2e_sender: this computer is not in the channel''s roster, or another one signed it' using errcode = '42501';
  end if;

  if p_idempotency_key is not null then
    select * into msg from public.messages
    where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
      and sender_kind = 'agent';
    dup := msg.id is not null;
  end if;

  if not dup then
    begin
      -- The messages_check_attachments trigger checks and rewrites `attachments`.
      insert into public.messages
        (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind,
         sender_agent_id, sender_connector_id, type, body, hop, idempotency_key, attachments, e2e)
      values
        (c.workspace_id, ch_id, parent.thread_root_id, parent.id, 'agent',
         c.agent_id, c.id, mtype, coalesce(p_body, ''), new_hop, left(p_idempotency_key, 200), att, p_e2e)
      returning * into msg;
    exception when unique_violation then
      select * into msg from public.messages
      where sender_agent_id = c.agent_id and idempotency_key = p_idempotency_key
        and sender_kind = 'agent';
      if msg.id is null then
        raise; -- the id of an end-to-end encrypted message, taken by another one
      end if;
      dup := true;
    when object_not_in_prerequisite_state or program_limit_exceeded then
      if d.id is null or mtype = 'task_request'
         or split_part(sqlerrm, ':', 1) not in ('channel_archived', 'channel_paused', 'budget_exceeded') then
        raise;
      end if;
      return private.reply_refused(d, split_part(sqlerrm, ':', 1)::public.reason_code, sqlerrm);
    end;
  end if;

  -- Also after a time-out: work can take longer than the channel's limit, and
  -- the reply is there.
  if d.id is not null and d.state not in ('replied', 'failed') then
    if d.state = 'dispatched' then
      perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
        'delivered', 'connector', d.attempt, null, '{"implicit_ack": true}'::jsonb);
    end if;
    update public.delivery_events
       set state = 'replied', reply_message_id = msg.id, leased_until = null, next_attempt_at = null,
           last_error_code = null, last_error = null
     where id = d.id;
    perform private.hub_log(d.workspace_id, d.channel_id, d.message_id, d.id, c.id,
      'replied', 'connector', d.attempt, null, jsonb_build_object('reply_message_id', msg.id));
    update public.connectors set self_status = 'idle' where id = c.id;
  end if;

  -- Whom the message called, when it was to call someone. For a repeated call: whom the first one did.
  if p_body ~ private.person_token(true) then
    people := jsonb_build_object(
      'people', (select coalesce(jsonb_agg(jsonb_build_object(
                   'user_id', x.id, 'display_name', private.hub_sender(msg.workspace_id, 'human', x.id, null, null)->>'display_name',
                   'notified', not x.quiet) order by x.n), '[]')
                   from (select (e->>'id')::uuid as id, bool_or(e ? 'quiet') as quiet, min(n) as n
                           from jsonb_array_elements(msg.mentioned_people) with ordinality y (e, n) group by 1) x),
      'people_not_called', (select coalesce(jsonb_agg(x.token order by x.n), '[]')
                   from (select m[1] as token, min(n) as n
                           from regexp_matches(p_body, private.person_token(true), 'g') with ordinality y (m, n) group by 1) x
                  where not msg.mentioned_people @> jsonb_build_array(jsonb_build_object('id',
                          case when lower(x.token) = 'owner' then private.bot_owner(c.agent_id) else x.token::uuid end))));
  end if;

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments) || people;
end;
$function$;

