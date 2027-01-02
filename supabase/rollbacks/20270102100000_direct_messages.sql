-- Goes back from 20270102100000_direct_messages. Not a migration: nothing applies it by itself.
-- First publish the web page from before the one that lists direct messages: a page that listens to public.dm_members gets
-- nothing live once the table is gone.
-- Apply the whole file in one transaction (psql -1), and take its row out of supabase_migrations.schema_migrations.
-- Find that row by name = 'direct_messages', not by the number of this file: the hosted project records the time it was
-- applied as the version.
--
-- It refuses, and nothing has changed, when
--   there is a direct message, or was opened. Turn them off instead: update private.dm_settings set enabled = false;
--   a later migration changed one of the functions. Go back from that one first;
--   it can't get its locks in about 10 seconds: those of the migration, and public.messages and public.workspace_members
--     against reading too.

do $$
begin
  for try in 1..100 loop
    begin
      lock table public.channels, public.messages, public.workspace_members, private.push_deliveries, private.dms, public.dm_members,
        private.dm_settings in access exclusive mode nowait;
      -- The foreign keys that go have a trigger on these.
      lock table public.workspaces, auth.users in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if try = 100 then raise; end if;
      perform pg_sleep(0.1);
    end;
  end loop;
  if exists (select 1 from public.channels where kind <> 'channel') then
    raise exception 'there are direct messages: turn them off instead (private.dm_settings)';
  end if;
end;
$$;

do $guard$
declare
  f record;
begin
  for f in select * from (values
    ('private.channel_members_dm()', 'f96faaea2cf5d4b708df2a06d5146eef'),
    ('private.messages_dm()', '0ec54cd901e3a2ebdc84ec891f4218b8'),
    ('private.push_on_message()', 'e6e75f58db62bf9b4ff392bb94e68b9a'),
    ('private.push_on_mention()', '929f653904cb293d6840b6b6b46033cc'),
    ('public.hub_push_claim(text,integer)', '72ec43009b21e44673a2a97f11d64003'),
    ('public.search_messages(uuid,text[],uuid,integer,boolean)', '354bb8fa9d972618440c51666fd29578')
  ) x (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
          from pg_proc where oid = to_regprocedure(f.signature)) is distinct from f.stamp then
      raise exception '% is not as it was after 20270102100000_direct_messages: go back from what changed it first', f.signature;
    end if;
  end loop;
end
$guard$;

drop trigger messages_dm_told on public.messages;
drop trigger workspace_members_dm_left on public.workspace_members;
drop trigger workspace_members_dm_back on public.workspace_members;
drop function public.dm_open(uuid, uuid[]), public.my_dms(uuid), public.dm_seen(uuid, uuid), public.dm_hide(uuid),
  public.search_messages(uuid, text[], uuid, integer, boolean);

CREATE OR REPLACE FUNCTION private.channel_members_dm()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.is_dm(new.channel_id) then
    return new;
  end if;
  -- The row policy's own words: others would tell that there is a direct message.
  if (select auth.role()) = 'authenticated' then
    raise exception 'new row violates row-level security policy for table "channel_members"' using errcode = '42501';
  end if;
  raise exception 'dm_members: nobody can be put in a direct message' using errcode = '55000';
end;
$function$;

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
  end if;
  return new;
end;
$function$;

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
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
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
$function$;

CREATE OR REPLACE FUNCTION public.search_messages(p_workspace_id uuid, p_words text[], p_channel_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 51)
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
     and m.sender_kind <> 'system'
     and m.e2e is null -- the page searches those itself
     and cardinality(p_words) between 1 and 8
     and not exists (select 1 from unnest(p_words) w where position(lower(w) in lower(t.body)) = 0)
   order by m.created_at desc
   limit least(greatest(coalesce(p_limit, 51), 1), 101);
$function$;
revoke all on function public.search_messages(uuid, text[], uuid, integer) from public, anon, service_role;
grant execute on function public.search_messages(uuid, text[], uuid, integer) to authenticated;

drop table public.dm_members, private.dms, private.dm_settings;
drop function private.dm_member_gone(), private.dm_person_left(), private.dm_person_back(), private.dm_on_message(), private.dm_on(uuid);

delete from private.push_deliveries where kind = 'dm';
alter table private.push_deliveries
  drop constraint push_deliveries_kind_check,
  add constraint push_deliveries_kind_check check (kind in ('reply', 'mention', 'approval'));
drop index public.channels_workspace_id_name_key;
alter table public.channels add constraint channels_workspace_id_name_key unique (workspace_id, name);
