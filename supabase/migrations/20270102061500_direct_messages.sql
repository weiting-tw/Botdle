-- Direct messages between people: who is in which, how far each has read, and the functions the page uses. Off: nobody
-- can open one until private.dm_settings says so, and then nothing is any different for anybody.
--
--   public.dm_open            finds or makes the conversation of these people. One for the same people, however often and
--                             by whomever it is opened
--   public.my_dms             one's own: who is in it, who left, how many messages are new, whether one can write
--   public.dm_seen, dm_hide   read up to here; off the list until there is a new message
--   public.search_messages    takes p_dms. Without it, as pages from before call it, no direct message is found
--   notifications             every message tells the others in it, as the kind 'dm': never as a reply or a mention, also
--                             when several go as one, and never with the channel's name. An api from before #380 would
--                             word them wrongly: it has to be deployed before this is turned on
--
-- Who is in one is in public.channel_members, as for a channel, and that alone decides who reads and writes.
-- public.dm_members is whose conversation it is: it keeps those who left. private.channel_members_dm lets in only who is
-- in that list and has not left. Never a bot.
--
-- Who leaves the workspace leaves its direct messages. Two people: both can read on what they still may, nobody can
-- write, and when the one comes back they have it again; nothing was said in between. More than two: the others go on, and
-- who comes back is not in it again, or they would read what was said meanwhile. The same people then get a new one.
-- When an account is deleted, its name goes from the list too.
--
-- The names of channels are unique among ordinary channels only, so that "there is a channel of that name" says nothing
-- of a direct message. The index keeps the name of the constraint, which pages know.
--
-- Changes no messages and no channels. Nothing has to be deployed first, and pages, api, mcp and connectors from before go
-- on as they are. Needs 20270102030000_channel_kind. It stops, and nothing has changed, when one of the 6 functions it
-- replaces is not as it was when this was written, or when it can't get its locks in about 10 seconds. Then run it again.
--
-- Locks, from section 0 to the end: public.channels and private.push_deliveries against reading and writing;
-- public.messages, public.workspaces, public.workspace_members and auth.users against writing. Whoever reads messages in
-- the app waits as well, since the rules for that read channels. All at once or not at all. Only channels (a new unique
-- index) and push_deliveries (a check) are read through: under a tenth of a second here.
-- Apply the whole file in one transaction.
--
-- To turn it on, and how to go back: supabase/README.md, "Direct messages". Going back is
-- supabase/rollbacks/20270102061500_direct_messages.sql, which refuses once there is a direct message. From then on turn it
-- off instead: what was written can still be read.

-- ---------------------------------------------------------------------------
-- 0. Tables
-- ---------------------------------------------------------------------------
do $$
begin
  for try in 1..100 loop
    begin
      lock table public.channels, private.push_deliveries in access exclusive mode nowait;
      lock table public.messages, public.workspaces, public.workspace_members, auth.users in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
end;
$$;

-- After the locks: nothing can have changed them while this waited.
do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.channel_members_dm()', 'cc094462441a657ced58a367a8a1e8b0'),
    ('private.messages_dm()', 'ba4df039355e22f938e5366ee1b8d123'),
    ('private.push_on_message()', '84f1e0b93408b21cd5abea22734251e4'),
    ('private.push_on_mention()', '2b0812d753d440ec2a1aa63c2d06bf34'),
    ('public.hub_push_claim(text,integer)', '3cd6d48a7dd659419b4076ee4ddd6d31'),
    ('public.search_messages(uuid,text[],uuid,integer)', 'e3c282ce44a67a46c5d465a631b8e4c1')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

alter table public.channels drop constraint channels_workspace_id_name_key;
create unique index channels_workspace_id_name_key on public.channels (workspace_id, name) where kind = 'channel';

create table private.dm_settings (
  only_one boolean primary key default true check (only_one),
  enabled boolean not null default false,
  workspaces uuid[],                       -- null: all of them
  max_people integer not null default 2 check (max_people between 2 and 8)  -- with oneself
);
insert into private.dm_settings default values;

create table private.dms (
  channel_id uuid primary key,
  workspace_id uuid not null,
  -- Of the ids in order. Null: the same people get a new one.
  people_key text check (people_key ~ '^[0-9a-f]{64}$'),
  people_count integer not null check (people_count between 2 and 8),
  opened_by uuid references auth.users (id) on delete set null,
  opened_at timestamptz not null default now(),
  unique (workspace_id, people_key),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index dms_opened_by_idx on private.dms (opened_by, opened_at);
create index dms_workspace_channel_idx on private.dms (workspace_id, channel_id);

create table public.dm_members (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references private.dms (channel_id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null, -- null: the account is gone
  left_at timestamptz,
  left_name text,
  seen_at timestamptz,
  hidden_at timestamptz,
  last_message_at timestamptz,             -- changes with each message: this is how a page hears of it
  unique (channel_id, user_id),
  check (user_id is not null or (left_at is not null and left_name is null))
);
create index dm_members_user_idx on public.dm_members (user_id, workspace_id);
create index dm_members_workspace_idx on public.dm_members (workspace_id);

alter table private.dm_settings enable row level security;
alter table private.dms enable row level security;
alter table public.dm_members enable row level security;
revoke all on private.dm_settings, private.dms, public.dm_members from public, anon, authenticated, service_role;
-- One's own row. Who else is in it: public.my_dms.
grant select on public.dm_members to authenticated;
create policy dm_members_select on public.dm_members for select to authenticated
  using (user_id = (select auth.uid()) and left_at is null);
create policy no_oauth_clients on public.dm_members as restrictive to authenticated
  using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy sign_in_not_ended on public.dm_members as restrictive to authenticated
  using ((select nullif(private.sign_in_ended(), true)) is not null) with check ((select nullif(private.sign_in_ended(), true)) is not null);
alter publication supabase_realtime add table public.dm_members;

alter table private.push_deliveries
  drop constraint push_deliveries_kind_check,
  add constraint push_deliveries_kind_check check (kind in ('reply', 'mention', 'approval', 'dm'));

-- ---------------------------------------------------------------------------
-- 1. Who is in one
-- ---------------------------------------------------------------------------
create function private.dm_on(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.enabled and (s.workspaces is null or p_workspace_id = any (s.workspaces)) from private.dm_settings s), false);
$$;

CREATE OR REPLACE FUNCTION private.channel_members_dm()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.is_dm(new.channel_id) and (tg_op = 'INSERT' or not private.is_dm(old.channel_id)) then
    return new;
  -- Who added somebody can go: their account is deleted.
  elsif tg_op = 'UPDATE' and to_jsonb(new) - 'added_by' = to_jsonb(old) - 'added_by' then
    return new;
  elsif new.kind = 'human' and new.permission = 'post' and (tg_op = 'INSERT' or new.channel_id = old.channel_id)
     and exists (select 1 from public.dm_members x where x.channel_id = new.channel_id and x.user_id = new.user_id and x.left_at is null) then
    return new;
  end if;
  -- The row policy's own words: others would tell that there is a direct message.
  if (select auth.role()) = 'authenticated' then
    raise exception 'new row violates row-level security policy for table "channel_members"' using errcode = '42501';
  end if;
  raise exception 'dm_members: only the people of a direct message can be in it' using errcode = '55000';
end;
$function$;

create trigger dm_members_not_while_deleting before insert or update of user_id on public.dm_members
  for each row execute function private.not_while_deleting('user_id');

-- The account is deleted. Nothing in private.dms is changed here: accounts deleted at once would wait for each other's
-- conversations. people_key can stay: dm_open finds one only by people who are all in the workspace.
create function private.dm_member_gone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.left_at := coalesce(new.left_at, now());
  new.left_name := null;
  return new;
end;
$$;
create trigger dm_members_gone before update of user_id on public.dm_members
  for each row when (new.user_id is null) execute function private.dm_member_gone();

-- Whichever way somebody leaves the workspace: hub_remove_member, or the end of the account.
create function private.dm_person_left()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    return null; -- it is being deleted
  end if;
  update private.dms d set people_key = null
   where d.people_count > 2 and d.channel_id in (
     select x.channel_id from public.dm_members x
      where x.user_id = old.user_id and x.workspace_id = old.workspace_id and x.left_at is null);
  update public.dm_members x
     set left_at = now(), left_name = case when exists (select 1 from auth.users u where u.id = old.user_id) then old.display_name end
   where x.user_id = old.user_id and x.workspace_id = old.workspace_id and x.left_at is null;
  delete from public.channel_members cm
   where cm.user_id = old.user_id and cm.kind = 'human'
     and cm.channel_id in (select x.channel_id from public.dm_members x where x.user_id = old.user_id and x.workspace_id = old.workspace_id);
  return null;
end;
$$;
create trigger workspace_members_dm_left after delete on public.workspace_members
  for each row execute function private.dm_person_left();

create function private.dm_person_back()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  again uuid[];
begin
  with back as (
    update public.dm_members x set left_at = null, left_name = null
      from private.dms d
     where x.user_id = new.user_id and x.workspace_id = new.workspace_id and x.left_at is not null
       and d.channel_id = x.channel_id and d.people_count = 2
    returning x.channel_id
  )
  select array_agg(b.channel_id) into again from back b;
  -- After that statement: private.channel_members_dm has to see them in the list.
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission)
  select new.workspace_id, x, 'human', new.user_id, 'post' from unnest(again) x
  on conflict (channel_id, user_id) where kind = 'human' do nothing;
  return null;
end;
$$;
create trigger workspace_members_dm_back after insert on public.workspace_members
  for each row execute function private.dm_person_back();

-- ---------------------------------------------------------------------------
-- 2. Messages
-- ---------------------------------------------------------------------------

-- Turned off: what was written can be read, and nobody writes.
CREATE OR REPLACE FUNCTION private.messages_dm()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.is_dm(new.channel_id)
     -- The row policy, checked after this, refuses it, and says nothing about the channel.
     or ((select auth.role()) = 'authenticated'
         and ((select auth.jwt() ->> 'client_id') is not null or not private.can_post_channel(new.channel_id))) then
    return new;
  end if;
  if new.sender_kind <> 'human' or new.type <> 'text' then
    raise exception 'dm_text_only: a direct message takes only what people write in it' using errcode = '55000';
  elsif new.sender_user_id is null or not private.person_in_channel(new.sender_user_id, new.channel_id, true) then
    raise exception 'permission_denied: you may not post in this channel' using errcode = '42501';
  elsif not private.dm_on(new.workspace_id) then
    raise exception 'dm_off: direct messages are not turned on here' using errcode = '55000';
  end if;
  return new;
end;
$function$;

-- Everybody in a direct message is told of every message, by private.dm_on_message.
CREATE OR REPLACE FUNCTION private.push_on_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  -- What a person decided about a request is a message of theirs too, but nothing they said.
  thread uuid := case when not (new.sender_kind = 'human' and new.type = 'status') then new.thread_root_id end;
  people uuid[];
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null)
     or private.is_dm(new.channel_id) then
    return new;
  end if;
  people := array(
    select m.sender_user_id from public.messages m
     where m.id in (new.reply_to_id, thread) and m.sender_kind = 'human'
    union
    select m.sender_user_id from public.messages m
     where m.channel_id = new.channel_id and m.thread_root_id = thread and m.sender_kind = 'human' and m.type <> 'status');
  people := array_remove(people, new.sender_user_id);
  if cardinality(people) > 0
     -- What gives a task to a bot answers the message the task came from, but is for the
     -- bot. A task_request that a person writes is its own source, and tells as before.
     and not exists (select 1 from public.tasks t where t.message_id = new.id and t.source_message_id <> new.id) then
    perform private.push_queue('reply', new.id, new.channel_id, coalesce(new.sender_agent_id, new.sender_user_id), people);
  end if;
  return new;
exception when others then
  raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.push_on_mention()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  people uuid[];
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null)
     or private.is_dm(new.channel_id) then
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
$function$;

CREATE OR REPLACE FUNCTION public.hub_push_claim(p_key text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      if ch.kind = 'dm' then
        kind_ := 'dm';
      end if;
      plain := coalesce((select x.hide_names from private.push_settings x where x.user_id = d.user_id), false);
      hosts := hosts || private.push_host(s.endpoint);
      items := items || (jsonb_build_object(
        'id', d.id, 'attempt', d.attempt + 1, 'kind', kind_, 'plain', plain, 'locked', ch.e2e,
        'who', case when d.kind <> 'approval' and not plain and not ch.e2e then private.push_who(d.message_id, s.lang) end,
        'channel', case when not plain and not ch.e2e and ch.kind = 'channel' then left(ch.name, 40) end,
        'channel_id', d.channel_id, 'count', 1 + cardinality(mates),
        -- How long the push service keeps it for a device that is off.
        'ttl', greatest(1, least(86400, case when d.kind = 'approval' then
                 (select floor(extract(epoch from p.expires_at - now()))::integer from public.approvals p where p.request_message_id = d.message_id) end)),
        'site', s.origin, 'lang', s.lang,
        'subscription', jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
        || case when ch.kind = 'dm' then jsonb_build_object('group', exists (
             select 1 from private.dms x where x.channel_id = ch.id and x.people_count > 2)) else '{}' end);
    end loop;
  end loop;
  if items = '[]' then
    return '{"items": []}';
  end if;
  return private.push_keys(hosts) || jsonb_build_object('items', items);
end;
$function$;

-- Keeps the list of each person, and tells the others.
create function private.dm_on_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from private.dms d where d.channel_id = new.channel_id) then
    return null;
  end if;
  -- In the order of the ids: two messages at once wait, and never for each other. Also who left: they can be back by the update.
  perform 1 from public.dm_members x where x.channel_id = new.channel_id order by x.id for no key update;
  update public.dm_members x
     set last_message_at = greatest(x.last_message_at, new.created_at), hidden_at = null
   where x.channel_id = new.channel_id and x.left_at is null;
  begin
    if exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
      perform private.push_queue('dm', new.id, new.channel_id, new.sender_user_id, array(
        select cm.user_id from public.channel_members cm
         where cm.channel_id = new.channel_id and cm.kind = 'human' and cm.user_id <> new.sender_user_id));
    end if;
  exception when others then
    raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
create trigger messages_dm_told after insert on public.messages
  for each row when (new.sender_kind = 'human') execute function private.dm_on_message();

-- ---------------------------------------------------------------------------
-- 3. For the page
-- ---------------------------------------------------------------------------
create function public.dm_open(p_workspace_id uuid, p_people uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
  people uuid[];
  key_ text;
  ch uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  -- Before the lock: nobody from elsewhere waits for, or holds up, a workspace.
  if not private.has_workspace_role(me, p_workspace_id, 'member') then
    raise exception 'you are not in this workspace' using errcode = '42501';
  end if;
  -- Again after it. Somebody who is leaving, or being removed, at this moment is waited for.
  perform 1 from public.workspaces w where w.id = p_workspace_id for share;
  if not private.has_workspace_role(me, p_workspace_id, 'member') then
    raise exception 'you are not in this workspace' using errcode = '42501';
  end if;
  people := array(select distinct x from unnest(p_people || me) x where x is not null order by x);
  if cardinality(people) < 2 then
    raise exception 'pick at least one other person' using errcode = '22023';
  elsif cardinality(people) > 8 then
    raise exception 'dm_people: at most 8 people in a direct message, with you' using errcode = '22023';
  elsif exists (select 1 from unnest(people) x where not private.has_workspace_role(x, p_workspace_id, 'member')) then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  key_ := encode(sha256(convert_to(array_to_string(people, ','), 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('botdle.dm:' || p_workspace_id || ':' || key_, 0));
  select d.channel_id into ch from private.dms d where d.workspace_id = p_workspace_id and d.people_key = key_;
  if ch is not null then
    update public.dm_members x set hidden_at = null where x.channel_id = ch and x.user_id = me and x.hidden_at is not null;
    return jsonb_build_object('channel_id', ch, 'made', false);
  end if;

  if not private.dm_on(p_workspace_id) then
    raise exception 'dm_off: direct messages are not turned on here' using errcode = '55000';
  elsif cardinality(people) > (select s.max_people from private.dm_settings s) then
    raise exception 'dm_people: at most % people in a direct message, with you', (select s.max_people from private.dm_settings s) using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('botdle.dm_open:' || me, 0));
  if (select count(*) from private.dms d where d.opened_by = me and d.opened_at > now() - interval '1 hour') >= 30 then
    raise exception 'dm_rate: at most 30 new conversations an hour, try again later' using errcode = '54000';
  end if;
  -- The name is shown to nobody. No created_by: who made it would manage it.
  insert into public.channels (workspace_id, name, visibility, kind)
  values (p_workspace_id, 'dm-' || replace(gen_random_uuid()::text, '-', ''), 'private', 'dm') returning id into ch;
  insert into private.dms (channel_id, workspace_id, people_key, people_count, opened_by)
  values (ch, p_workspace_id, key_, cardinality(people), me);
  -- The others have it on their list from the first message on.
  insert into public.dm_members (channel_id, workspace_id, user_id, hidden_at)
  select ch, p_workspace_id, x, case when x <> me then now() end from unnest(people) x;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission, added_by)
  select p_workspace_id, ch, 'human', x, 'post', me from unnest(people) x;
  return jsonb_build_object('channel_id', ch, 'made', true);
end;
$$;

create function public.my_dms(p_workspace_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  perform private.signed_in_now();
  me := auth.uid();
  if not private.has_workspace_role(me, p_workspace_id, 'member') then
    raise exception 'you are not in this workspace' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', private.dm_on(p_workspace_id),
    'max_people', (select s.max_people from private.dm_settings s),
    'dms', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'channel_id', x.channel_id, 'group', d.people_count > 2,
               -- The others. Of who left, the name they had; without user_id the account is gone.
               'people', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                            'user_id', o.user_id, 'left', case when o.left_at is not null then true end, 'name', o.left_name)) order by o.id)
                            from public.dm_members o where o.channel_id = x.channel_id and o.id <> x.id),
               'at', coalesce(x.last_message_at, d.opened_at), 'seen_at', x.seen_at, 'hidden', x.hidden_at is not null,
               -- Up to 100. Counted now: a count that is kept would be wrong once a message can go.
               'unread', (select count(*) from (
                            select 1 from public.messages m
                             where m.channel_id = x.channel_id and m.created_at > coalesce(x.seen_at, '-infinity')
                               and m.sender_user_id is distinct from me limit 100) n),
               'can_post', private.dm_on(p_workspace_id) and private.person_in_channel(me, x.channel_id, true))
               order by coalesce(x.last_message_at, d.opened_at) desc, x.channel_id), '[]')
        from public.dm_members x join private.dms d on d.channel_id = x.channel_id
       where x.user_id = me and x.workspace_id = p_workspace_id and x.left_at is null
         and (x.hidden_at is null or x.last_message_at is not null))); -- else: somebody opened it, and wrote nothing
end;
$$;

create function public.dm_seen(p_channel_id uuid, p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  at_ timestamptz;
begin
  perform private.signed_in_now();
  select m.created_at into at_ from public.messages m
   where m.id = p_message_id and m.channel_id = p_channel_id and private.person_in_channel(auth.uid(), p_channel_id, false);
  update public.dm_members x set seen_at = greatest(x.seen_at, at_)
   where at_ is not null and x.channel_id = p_channel_id and x.user_id = auth.uid() and x.left_at is null;
  if not found then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
end;
$$;

create function public.dm_hide(p_channel_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.signed_in_now();
  update public.dm_members x set hidden_at = now()
   where x.channel_id = p_channel_id and x.user_id = auth.uid() and x.left_at is null;
  if not found then
    raise exception 'channel not found' using errcode = 'P0002';
  end if;
end;
$$;

-- With another parameter it is another function: two would leave open which one a page from before means.
drop function public.search_messages(uuid, text[], uuid, integer);
CREATE OR REPLACE FUNCTION public.search_messages(p_workspace_id uuid, p_words text[], p_channel_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 51, p_dms boolean DEFAULT false)
 RETURNS TABLE(id uuid, channel_id uuid, sender_kind public.sender_kind, sender_user_id uuid, sender_agent_id uuid, body text, created_at timestamp with time zone, thread_root_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select m.id, m.channel_id, m.sender_kind, m.sender_user_id, m.sender_agent_id, t.body, m.created_at, m.thread_root_id
    from public.messages m
    cross join lateral (select private.message_text(m) as body offset 0) t
   where m.workspace_id = p_workspace_id
     and (p_channel_id is null or m.channel_id = p_channel_id)
     and (p_dms or m.channel_id = any (array(select c.id from public.channels c where c.workspace_id = p_workspace_id and c.kind = 'channel')))
     and m.sender_kind <> 'system'
     and m.e2e is null -- the page searches those itself
     and cardinality(p_words) between 1 and 8
     and not exists (select 1 from unnest(p_words) w where position(lower(w) in lower(t.body)) = 0)
   order by m.created_at desc
   limit least(greatest(coalesce(p_limit, 51), 1), 101);
$function$;

revoke all on function private.dm_on(uuid), private.dm_member_gone(), private.dm_person_left(), private.dm_person_back(), private.dm_on_message()
  from public, anon, authenticated, service_role;
revoke all on function public.dm_open(uuid, uuid[]), public.my_dms(uuid), public.dm_seen(uuid, uuid), public.dm_hide(uuid),
  public.search_messages(uuid, text[], uuid, integer, boolean) from public, anon, service_role;
grant execute on function public.dm_open(uuid, uuid[]), public.my_dms(uuid), public.dm_seen(uuid, uuid), public.dm_hide(uuid),
  public.search_messages(uuid, text[], uuid, integer, boolean) to authenticated;
