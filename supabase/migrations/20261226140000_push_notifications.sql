-- Web Push (docs/push-notifications.md): with the page closed, a phone or computer tells
-- its person that someone replied to them, or that an approval waits for their decision.
--
--   a message or an approval is inserted
--     -> its trigger queues one row per subscription (a browser) of each person it is for,
--        and calls the api function (pg_net, sent after commit)
--     -> the function claims what is due (hub_push_claim asks everything again right before
--        the send), encrypts, POSTs to the browser's push service, and reports each result.
--   pg_cron runs every minute for what waits or is retried, and to clean up.
--
-- Turns nothing on: until the owner runs `select private.push_start();` nothing is queued,
-- called or sent, and no page offers it. After that only people in private.push_people may
-- subscribe, or everyone once push_setup.open_to_all is set.
--
-- The queue holds ids, never what a message says, and no words of a message leave the
-- database here. The address and keys of a subscription let their holder send to that
-- device: pages can't read them back. The VAPID private key and what is signed with it are
-- only in Vault. The structure is that of 20261222063419_mcp_events_webhook; no table or
-- function is shared with it.

-- ---------------------------------------------------------------------------
-- 1. Tables. Nobody but the functions below reads or writes them.
-- ---------------------------------------------------------------------------
create table private.push_setup (
  only_row boolean primary key default true check (only_row),
  enabled boolean not null default false,
  -- false: only the people in private.push_people.
  open_to_all boolean not null default false,
  -- Whom a push service can write to about what we send (the `sub` of the signature).
  contact text not null default 'https://botdle.com' check (contact ~ '^(https://|mailto:)[^[:space:]]+$'),
  -- The only address where it can be switched on: a subscription does not move to another one.
  site text not null default 'https://app.botdle.com' check (site ~ '^https?://[^/[:space:]]+$'),
  -- The VAPID key browsers subscribe with. The private half is in Vault.
  public_key text check (public_key ~ '^[A-Za-z0-9_-]{87}$')
);
insert into private.push_setup default values;

create table private.push_people (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

create table private.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Which sign-in made it. It goes with that sign-in, however that ends: signed out here, from
  -- another device, or with the account. One that ran out keeps its row in Auth: that is looked
  -- at before each send.
  session_id uuid not null references auth.sessions (id) on delete cascade,
  kind text not null default 'webpush' check (kind = 'webpush'),
  endpoint text not null unique check (char_length(endpoint) <= 2048),
  p256dh text not null,
  auth text not null,
  vapid_key text not null, -- what it was made with; another key can't send to it
  origin text not null,
  lang text not null check (lang in ('zh-Hant', 'en')),
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);
create index push_subscriptions_user_idx on private.push_subscriptions (user_id);
create index push_subscriptions_session_idx on private.push_subscriptions (session_id);

create table private.push_mutes (
  user_id uuid not null references auth.users (id) on delete cascade,
  channel_id uuid not null references public.channels (id) on delete cascade,
  primary key (user_id, channel_id)
);
create index push_mutes_channel_idx on private.push_mutes (channel_id);

create table private.push_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- Say only that there is a new message: neither who nor where.
  hide_names boolean not null default false
);

-- The channel a sign-in is looking at. Gone after an hour, or with the sign-in.
create table private.push_presence (
  session_id uuid primary key references auth.sessions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  channel_id uuid not null,
  seen_at timestamptz not null
);
create index push_presence_user_idx on private.push_presence (user_id, channel_id);

create table private.push_deliveries (
  id bigint generated always as identity primary key,
  subscription_id uuid not null references private.push_subscriptions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  message_id uuid not null references public.messages (id) on delete cascade,
  kind text not null check (kind in ('reply', 'approval')),
  -- The message's own, kept here to tell what belongs together.
  channel_id uuid not null,
  sender_id uuid,
  -- dropped = not sent, for the reason in last_error; failed = the push service didn't take it.
  state text not null default 'pending' check (state in ('pending', 'sent', 'dropped', 'failed')),
  attempt integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  -- The delivery whose notification tells of this one too.
  merged_into bigint,
  -- A short code. The check keeps an address, which is a secret here, from getting in.
  last_error text check (last_error ~ '^[a-z0-9_]{1,40}$'),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (message_id, subscription_id)
);
create index push_deliveries_due_idx on private.push_deliveries (next_attempt_at) where state = 'pending';
create index push_deliveries_group_idx on private.push_deliveries (subscription_id, channel_id);
create index push_deliveries_user_idx on private.push_deliveries (user_id, channel_id);
create index push_deliveries_merged_idx on private.push_deliveries (merged_into) where merged_into is not null;

-- Signatures in use, one per push service: Apple wants no new one for each message. The
-- signature itself is in Vault, since it can send until it ends.
create table private.push_signatures (
  host text primary key,
  secret_id uuid not null,
  public_key text not null,
  contact text not null,
  expires_at timestamptz not null
);

-- Test notifications sent, for the limit.
create table private.push_tests (
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index push_tests_user_idx on private.push_tests (user_id, created_at);

do $$
declare
  t text;
begin
  foreach t in array array['push_setup', 'push_people', 'push_subscriptions', 'push_mutes', 'push_settings',
                           'push_presence', 'push_deliveries', 'push_signatures', 'push_tests'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('revoke all on private.%I from public, anon, authenticated, service_role', t);
  end loop;
end;
$$;

create function private.push_signature_drop_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;
create trigger push_signatures_drop_secret
  after delete on private.push_signatures
  for each row execute function private.push_signature_drop_secret();

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'botdle_push_key',
                           'database -> api function: send due notifications');

-- ---------------------------------------------------------------------------
-- 2. Who may
-- ---------------------------------------------------------------------------
-- Is it on for this person?
create function private.push_offered(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.push_setup c
                  where c.enabled and c.public_key is not null
                    and (c.open_to_all or exists (select 1 from private.push_people p where p.user_id = p_user_id)));
$$;

-- A sign-in of this person on the web page that has not ended, of an account that is not banned. An access token is still
-- accepted for a while after its sign-in is gone, so the token alone says nothing.
create function private.push_session_live(p_user_id uuid, p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.sessions s join auth.users u on u.id = s.user_id
                  where s.id = p_session_id and s.user_id = p_user_id and s.oauth_client_id is null
                    and (s.not_after is null or s.not_after > now())
                    and (u.banned_until is null or u.banned_until <= now()) and u.deleted_at is null);
$$;

-- For the calls below that act for a person.
create function private.push_check_person(p_user_id uuid, p_session_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.push_session_live(p_user_id, p_session_id) then
    raise exception 'push_session: this sign-in has ended' using errcode = '28000';
  end if;
  if not private.push_offered(p_user_id) then
    raise exception 'push_off: notifications are not available' using errcode = '42501';
  end if;
end;
$$;

create function private.push_check_key(p_key text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_push_key' and s.decrypted_secret = p_key) then
    raise exception 'push_unauthorized: invalid key' using errcode = '28000';
  end if;
end;
$$;

-- Is this an address of a push service we know? It comes from a browser, and must not make
-- the server call anything else.
create function private.push_known_service(p_endpoint text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(char_length(p_endpoint) <= 2048 and p_endpoint ~
    '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com))/[^[:space:][:cntrl:]\\]+$', false);
$$;

create function private.push_host(p_endpoint text)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(substring(p_endpoint from '^https?://([^/:]+)'));
$$;

-- May this person decide it, and is it for them to be told? Who is named is told; without
-- names the owner and admins; never the person who asks. (hub_decide_approval lets owners
-- and admins decide in both cases.)
create function private.push_decides(p_user_id uuid, a public.approvals)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is distinct from a.requested_by_user_id
     and case when cardinality(a.approver_ids) > 0 then p_user_id = any (a.approver_ids)
              else private.has_workspace_role(p_user_id, a.workspace_id, 'admin') end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Called by the web page itself
-- ---------------------------------------------------------------------------
-- The person and the sign-in are taken from the token, never from an argument: else one
-- could keep notifications from someone else.
create function private.push_person()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  who uuid := private.e2e_person();
begin
  if not private.push_session_live(who, (select nullif(auth.jwt()->>'session_id', '')::uuid)) then
    raise exception 'push_session: this sign-in has ended' using errcode = '28000';
  end if;
  return who;
end;
$$;

create function public.push_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  who uuid := private.push_person();
begin
  if not private.push_offered(who) then
    return '{"offered": false}';
  end if;
  return (select jsonb_build_object(
      'offered', true, 'site', c.site, 'public_key', c.public_key,
      'hide_names', coalesce((select s.hide_names from private.push_settings s where s.user_id = who), false),
      'muted', (select coalesce(jsonb_agg(m.channel_id order by m.channel_id), '[]') from private.push_mutes m where m.user_id = who),
      'devices', (select count(*) from private.push_subscriptions s where s.user_id = who))
    from private.push_setup c);
end;
$$;

-- "This sign-in is looking at this channel now"; null: at none. What waits to be sent about
-- the channel is settled right here, so that it stays settled when the page closes a moment
-- later and takes its note away.
create function public.push_seen(p_channel_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid;
  login uuid := (select nullif(auth.jwt()->>'session_id', '')::uuid);
begin
  if not private.push_offered((select auth.uid())) then
    return;
  end if;
  who := private.push_person();
  if p_channel_id is null then
    delete from private.push_presence p where p.session_id = login;
    return;
  end if;
  if not private.person_in_channel(who, p_channel_id, false) then
    raise exception 'push_channel: no such channel' using errcode = '42501';
  end if;
  insert into private.push_presence as p (session_id, user_id, channel_id, seen_at) values (login, who, p_channel_id, now())
  on conflict (session_id) do update set user_id = excluded.user_id, channel_id = excluded.channel_id, seen_at = excluded.seen_at;
  update private.push_deliveries d set state = 'dropped', last_error = 'seen'
    from (select x.id from private.push_deliveries x
           where x.user_id = who and x.channel_id = p_channel_id and x.state = 'pending' and x.created_at <= now()
           order by x.id for update) q
   where d.id = q.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Called by the api function for a signed-in person
-- ---------------------------------------------------------------------------
-- The same browser again: only brought up to date. Another person on it: what waits for the
-- one before goes with their row, and never reaches the new one.
create function public.hub_push_subscribe(
  p_user_id uuid, p_session_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_vapid_key text, p_origin text, p_lang text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.push_setup;
  sub uuid;
begin
  perform private.push_check_person(p_user_id, p_session_id);
  select * into c from private.push_setup;
  if not private.push_known_service(p_endpoint) then
    raise exception 'push_host: not the address of a known push service' using errcode = '22023';
  elsif p_origin is distinct from c.site then
    raise exception 'push_site: notifications are switched on at %', c.site using errcode = '22023';
  elsif p_vapid_key is distinct from c.public_key then
    raise exception 'push_key: made with another key, subscribe again' using errcode = '55000';
  elsif coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'push_malformed: the keys of the subscription' using errcode = '22023';
  end if;
  -- One at a time, so that two calls can't both add the 21st, or both take over an address.
  perform pg_advisory_xact_lock(hashtext('botdle.push_subscribe'));
  delete from private.push_subscriptions s where s.endpoint = p_endpoint and s.user_id <> p_user_id;
  insert into private.push_subscriptions as s (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang)
  values (p_user_id, p_session_id, p_endpoint, p_p256dh, p_auth, p_vapid_key, p_origin,
          case when p_lang = 'zh-Hant' then p_lang else 'en' end)
  on conflict (endpoint) do update
    set session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth,
        vapid_key = excluded.vapid_key, origin = excluded.origin, lang = excluded.lang
  returning s.id into sub;
  -- 20 a person: the one that got nothing for the longest time goes.
  delete from private.push_subscriptions s
   where s.id in (select x.id from private.push_subscriptions x where x.user_id = p_user_id and x.id <> sub
                   order by coalesce(x.last_ok_at, x.created_at) desc, x.id offset 19);
  return '{"ok": true}';
end;
$$;

-- Asks for no sign-in and not whether it is on: whoever signs out must always get rid of it.
create function public.hub_push_unsubscribe(p_user_id uuid, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = p_user_id;
  return '{"ok": true}';
end;
$$;

create function public.hub_push_settings(p_user_id uuid, p_session_id uuid, p_hide_names boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.push_check_person(p_user_id, p_session_id);
  if p_hide_names is null then
    raise exception 'push_malformed: hide_names must be true or false' using errcode = '22023';
  end if;
  insert into private.push_settings (user_id, hide_names) values (p_user_id, p_hide_names)
  on conflict (user_id) do update set hide_names = excluded.hide_names;
  return jsonb_build_object('hide_names', p_hide_names);
end;
$$;

create function public.hub_push_mute(p_user_id uuid, p_session_id uuid, p_channel_id uuid, p_muted boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.push_check_person(p_user_id, p_session_id);
  if p_channel_id is null or p_muted is null then
    raise exception 'push_malformed: channel_id, and muted true or false' using errcode = '22023';
  end if;
  if not p_muted then
    delete from private.push_mutes m where m.user_id = p_user_id and m.channel_id = p_channel_id;
  elsif not private.person_in_channel(p_user_id, p_channel_id, false) then
    raise exception 'push_channel: no such channel' using errcode = 'P0002';
  else
    insert into private.push_mutes (user_id, channel_id) values (p_user_id, p_channel_id) on conflict do nothing;
  end if;
  return jsonb_build_object('muted', p_muted);
end;
$$;

-- What a send needs besides the subscription. Null when there is no private key.
create function private.push_keys(p_hosts text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('public_key', c.public_key, 'private_key', k.decrypted_secret, 'contact', c.contact,
    'signatures', (select coalesce(jsonb_object_agg(g.host, jsonb_build_object('header', v.decrypted_secret, 'expires_at', g.expires_at)), '{}')
                     from private.push_signatures g join vault.decrypted_secrets v on v.id = g.secret_id
                    where g.host = any (p_hosts) and g.expires_at > now() + interval '10 minutes'
                      and g.public_key = c.public_key and g.contact = c.contact))
    from private.push_setup c
    join vault.decrypted_secrets k on k.name = 'botdle_push_private_key'
   where c.public_key is not null;
$$;

create function private.push_signature_store(p_host text, p_header text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.push_setup;
  sid uuid;
begin
  select * into c from private.push_setup;
  if p_host is null or p_host !~ '^[a-z0-9.-]{1,253}$' or c.public_key is null
     or strpos(coalesce(p_header, ''), 'k=' || c.public_key) = 0 or char_length(p_header) > 2000
     or p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '24 hours' then
    raise exception 'push_malformed: not a signature with the current key' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.push_signature'));
  select g.secret_id into sid from private.push_signatures g where g.host = p_host;
  if sid is null then
    insert into private.push_signatures (host, secret_id, public_key, contact, expires_at)
    values (p_host, vault.create_secret(p_header, 'botdle_push_signature_' || p_host, 'VAPID signature, until it ends'),
            c.public_key, c.contact, p_expires_at);
  else
    perform vault.update_secret(sid, p_header);
    update private.push_signatures g set public_key = c.public_key, contact = c.contact, expires_at = p_expires_at where g.host = p_host;
  end if;
end;
$$;

-- For one test notification, which is sent at once and not through the queue.
create function public.hub_push_test(p_user_id uuid, p_session_id uuid, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.push_subscriptions;
  keys jsonb;
begin
  perform private.push_check_person(p_user_id, p_session_id);
  select * into s from private.push_subscriptions x where x.endpoint = p_endpoint and x.user_id = p_user_id;
  if s.id is null then
    raise exception 'push_gone: this device is not subscribed' using errcode = 'P0002';
  elsif s.vapid_key is distinct from (select c.public_key from private.push_setup c) then
    raise exception 'push_key: made with another key, subscribe again' using errcode = '55000';
  end if;
  keys := private.push_keys(array[private.push_host(s.endpoint)]);
  if keys is null then
    raise exception 'push_keys: the private key is not in Vault' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.push_test'), hashtext(p_user_id::text));
  if (select count(*) from private.push_tests t where t.user_id = p_user_id and t.created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'push_rate: too many tests, try again in 10 minutes' using errcode = '54000';
  end if;
  insert into private.push_tests (user_id) values (p_user_id);
  return keys || jsonb_build_object('site', s.origin, 'lang', s.lang,
    'subscription', jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth));
end;
$$;

create function public.hub_push_test_result(p_user_id uuid, p_endpoint text, p_outcome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_outcome = 'sent' then
    update private.push_subscriptions s set last_ok_at = now() where s.endpoint = p_endpoint and s.user_id = p_user_id;
  elsif p_outcome = 'gone' then
    delete from private.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = p_user_id;
  else
    raise exception 'push_malformed: outcome must be sent or gone' using errcode = '22023';
  end if;
end;
$$;

-- As hub_push_signature_save, for the test: that call has no key of the database's.
create function public.hub_push_test_signature(
  p_user_id uuid, p_session_id uuid, p_host text, p_header text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.push_check_person(p_user_id, p_session_id);
  if not exists (select 1 from private.push_subscriptions s where s.user_id = p_user_id and private.push_host(s.endpoint) = p_host) then
    raise exception 'push_gone: no device of this person is there' using errcode = 'P0002';
  end if;
  perform private.push_signature_store(p_host, p_header, p_expires_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Queue
-- ---------------------------------------------------------------------------
-- Calls the api function, after commit. p_what: send, or keys (make the key pair). Never
-- raises: a message must be posted even when this can't be; the next minute tries again.
create function private.push_kick(p_what text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_url text;
  hook_key text;
begin
  select s.decrypted_secret into api_url from vault.decrypted_secrets s where s.name = 'botdle_api_url';
  select s.decrypted_secret into hook_key from vault.decrypted_secrets s where s.name = 'botdle_push_key';
  if api_url is null or hook_key is null then
    raise warning 'notifications are not set up: add the Vault secret botdle_api_url';
    return;
  end if;
  perform net.http_post(
    url := rtrim(api_url, '/') || '/internal/push/' || p_what,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || hook_key),
    timeout_milliseconds := 60000);
exception when others then
  raise warning 'notification call failed: %', sqlerrm;
end;
$$;

-- One row per subscription of these people. Someone who looked at the channel just now most
-- likely sees it there: their rows start a minute later, and nothing is called for them.
create function private.push_queue(p_kind text, p_message_id uuid, p_channel_id uuid, p_sender_id uuid, p_people uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  now_due boolean;
begin
  with added as (
    insert into private.push_deliveries (subscription_id, user_id, message_id, kind, channel_id, sender_id, next_attempt_at)
    select s.id, s.user_id, p_message_id, p_kind, p_channel_id, p_sender_id,
           case when exists (select 1 from private.push_presence p
                              where p.user_id = s.user_id and p.channel_id = p_channel_id and p.seen_at > now() - interval '90 seconds')
                then now() + interval '1 minute' else now() end
      from private.push_subscriptions s
     where s.user_id = any (p_people) and private.push_offered(s.user_id)
       and not exists (select 1 from private.push_mutes m where m.user_id = s.user_id and m.channel_id = p_channel_id)
       -- A device that is signing out right now is left out: its row would fail, and everybody else's with it.
       for key share of s skip locked
    on conflict do nothing
    returning next_attempt_at
  )
  select bool_or(a.next_attempt_at <= now()) into now_due from added a;
  if now_due then
    perform private.push_kick('send');
  end if;
end;
$$;

create function private.push_on_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  author uuid;
begin
  if not exists (select 1 from private.push_setup c where c.enabled and c.public_key is not null) then
    return new;
  end if;
  select m.sender_user_id into author from public.messages m
   where m.id = new.reply_to_id and m.sender_kind = 'human';
  if author is not null and author is distinct from new.sender_user_id then
    perform private.push_queue('reply', new.id, new.channel_id, coalesce(new.sender_agent_id, new.sender_user_id), array[author]);
  end if;
  return new;
exception when others then
  raise warning 'no notification queued for message %: %', new.id, sqlerrm;
  return new;
end;
$$;

create function private.push_on_approval()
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
  people := array(select m.user_id from public.workspace_members m
                   where m.workspace_id = new.workspace_id and private.push_decides(m.user_id, new));
  perform private.push_queue('approval', new.request_message_id, new.channel_id,
                             coalesce(new.requested_by_agent_id, new.requested_by_user_id), people);
  return new;
exception when others then
  raise warning 'no notification queued for approval %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Send
-- ---------------------------------------------------------------------------
-- Why a queued notification must not be sent any more, or null. `session`: its sign-in is over.
create function private.push_why_not(d private.push_deliveries)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s private.push_subscriptions;
  a public.approvals;
begin
  select * into s from private.push_subscriptions x where x.id = d.subscription_id;
  if s.user_id is distinct from d.user_id then
    return 'other_person';
  elsif not private.push_session_live(s.user_id, s.session_id) then
    return 'session';
  elsif not private.push_offered(d.user_id) then
    return 'off';
  elsif s.vapid_key is distinct from (select c.public_key from private.push_setup c) then
    return 'old_key';
  elsif d.created_at <= now() - interval '30 minutes' then
    return 'too_old';
  elsif d.attempt >= 5 then
    return 'attempts';
  elsif not private.person_in_channel(d.user_id, d.channel_id, false) then
    return 'no_access';
  elsif exists (select 1 from private.push_mutes m where m.user_id = d.user_id and m.channel_id = d.channel_id) then
    return 'muted';
  elsif exists (select 1 from private.push_presence p
                 where p.user_id = d.user_id and p.channel_id = d.channel_id and p.seen_at >= d.created_at) then
    return 'seen';
  end if;
  if d.kind = 'approval' then
    select * into a from public.approvals x where x.request_message_id = d.message_id;
    if a.status is distinct from 'pending' or a.expires_at <= now() then
      return 'not_pending'; -- the sweep that writes `expired` runs only every minute
    elsif private.push_decides(d.user_id, a) is not true then
      return 'not_approver';
    elsif exists (select 1 from public.channels c where c.id = d.channel_id and c.archived_at is not null) then
      return 'archived'; -- can be read, but nothing can be decided in it
    end if;
  end if;
  return null;
end;
$$;

-- The person was there shortly before the message, so their page may be about to say that it
-- was seen: until when to wait for that, or null.
create function private.push_watching(d private.push_deliveries)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select d.created_at + interval '1 minute'
   where d.created_at + interval '1 minute' > now()
     and exists (select 1 from private.push_presence p
                  where p.user_id = d.user_id and p.channel_id = d.channel_id
                    and p.seen_at > d.created_at - interval '90 seconds');
$$;

-- Whom a notification names. For a person without a name their role, in the device's
-- language: it begins a sentence.
create function private.push_who(p_message_id uuid, p_lang text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(case
      when m.sender_kind = 'agent' then '@' || a.handle
      when wm.display_name is not null then wm.display_name
      when p_lang = 'zh-Hant' then
        case wm.role::text when 'owner' then '擁有者' when 'admin' then '管理員' when 'member' then '成員' else '以前的成員' end
      else case wm.role::text when 'owner' then 'The owner' when 'admin' then 'An admin' when 'member' then 'A member' else 'A former member' end
    end, 40)
    from public.messages m
    left join public.agents a on a.id = m.sender_agent_id
    left join public.workspace_members wm on wm.workspace_id = m.workspace_id and wm.user_id = m.sender_user_id
   where m.id = p_message_id;
$$;

-- Takes what is due, for one attempt each. Attempts: at once, then after 1, 2, 3 and 4
-- minutes (5 in all). The next time is set before sending, so what a function took that then
-- died is sent again too.
--
-- Replies of one sender in one channel to one device belong together: for a minute after one
-- was sent, or while one is on its way, the next ones wait, and then go as one notification
-- that says how many. That one stands for the others (merged_into); each keeps its own row
-- and count of attempts, so that none is lost when it fails. Approvals wait for nobody.
create function public.hub_push_claim(p_key text, p_limit integer)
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
      if d.kind = 'reply' then
        select max(case when x.state = 'sent' then x.sent_at + interval '1 minute' else x.next_attempt_at end) into after
          from private.push_deliveries x
         where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind = 'reply'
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
      if d.kind = 'reply' then
        for mate in select * from private.push_deliveries x
                     where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind = 'reply'
                       and x.sender_id is not distinct from d.sender_id and x.id <> d.id and x.state = 'pending'
                     order by x.id for update skip locked loop
          why := private.push_why_not(mate);
          if why is not null then
            update private.push_deliveries x set state = 'dropped', last_error = why where x.id = mate.id;
          elsif private.push_watching(mate) is null then
            mates := mates || mate.id;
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
        'id', d.id, 'attempt', d.attempt + 1, 'kind', d.kind, 'plain', plain, 'locked', ch.e2e,
        'who', case when d.kind = 'reply' and not plain and not ch.e2e then private.push_who(d.message_id, s.lang) end,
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
create function public.hub_push_result(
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
    if d.kind = 'reply' then
      update private.push_deliveries x set next_attempt_at = now() + interval '1 minute'
       where x.subscription_id = d.subscription_id and x.channel_id = d.channel_id and x.kind = 'reply'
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
-- 7. Keys
-- ---------------------------------------------------------------------------
-- Once. Another key would end every subscription there is, so an existing one stays.
create function public.hub_push_keys_save(p_key text, p_public text, p_private text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.push_setup;
begin
  perform private.push_check_key(p_key);
  if coalesce(p_public, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_private, '') !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'push_malformed: not a P-256 key pair' using errcode = '22023';
  end if;
  select * into c from private.push_setup for update;
  if c.public_key is not null or exists (select 1 from vault.secrets s where s.name = 'botdle_push_private_key') then
    return jsonb_build_object('saved', false, 'public_key', c.public_key);
  end if;
  perform vault.create_secret(p_private, 'botdle_push_private_key',
    'VAPID private key. Without it everyone has to switch notifications on again');
  update private.push_setup set public_key = p_public where public_key is null; -- the hub's API refuses an update without a condition
  return jsonb_build_object('saved', true, 'public_key', p_public);
end;
$$;

create function public.hub_push_signature_save(p_key text, p_host text, p_header text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.push_check_key(p_key);
  perform private.push_signature_store(p_host, p_header, p_expires_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. For the owner, in the SQL editor
-- ---------------------------------------------------------------------------
create function private.push_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'enabled', c.enabled, 'open_to_all', c.open_to_all, 'site', c.site,
    'keys', c.public_key is not null and exists (select 1 from vault.secrets s where s.name = 'botdle_push_private_key'),
    'api_url', exists (select 1 from vault.secrets s where s.name = 'botdle_api_url'),
    'trial_people', (select count(*) from private.push_people),
    'people', (select count(distinct s.user_id) from private.push_subscriptions s),
    'devices', (select count(*) from private.push_subscriptions),
    -- Of the last day; older rows are deleted.
    'waiting', (select count(*) from private.push_deliveries d where d.state = 'pending'),
    'sent', (select count(*) from private.push_deliveries d where d.state = 'sent'),
    'errors', (select coalesce(jsonb_object_agg(e.last_error, e.n), '{}') from (
                 select d.last_error, count(*) as n from private.push_deliveries d
                  where d.state in ('pending', 'failed') and d.last_error is not null group by 1) e),
    'not_sent', (select coalesce(jsonb_object_agg(e.last_error, e.n), '{}') from (
                 select d.last_error, count(*) as n from private.push_deliveries d where d.state = 'dropped' group by 1) e))
  from private.push_setup c;
$$;

create function private.push_start()
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.secrets s where s.name = 'botdle_api_url') then
    raise exception 'add the Vault secret botdle_api_url first, see supabase/README.md';
  end if;
  update private.push_setup set enabled = true where only_row;
  if (private.push_status()->>'keys')::boolean then
    return 'On.';
  end if;
  perform private.push_kick('keys');
  return 'On. The keys are being made: in a few seconds `select private.push_status();` should say "keys": true.';
end;
$$;

-- Keeps the keys and the subscriptions: started again, everyone gets notifications as before.
create function private.push_stop()
returns text
language sql
security definer
set search_path = ''
as $$
  update private.push_setup set enabled = false where only_row returning 'Off. Nothing is queued or sent.';
$$;

-- Every minute: what is due, and clean-up. The clean-up also while it is off, so that nothing
-- old goes out when it is switched on.
create function private.push_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c private.push_setup;
begin
  delete from private.push_subscriptions s where not private.push_session_live(s.user_id, s.session_id);
  delete from private.push_deliveries d where d.created_at < now() - interval '1 day';
  update private.push_deliveries d set state = 'dropped', last_error = 'too_old'
   where d.state = 'pending' and d.created_at <= now() - interval '30 minutes';
  delete from private.push_presence p where p.seen_at < now() - interval '1 hour';
  delete from private.push_tests t where t.created_at < now() - interval '1 hour';
  delete from private.push_signatures g where g.expires_at < now();
  select * into c from private.push_setup;
  if not c.enabled then
    return;
  elsif c.public_key is null then
    perform private.push_kick('keys');
  elsif exists (select 1 from private.push_deliveries d where d.state = 'pending' and d.next_attempt_at <= now()) then
    perform private.push_kick('send');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Rights, and what sets it going
-- ---------------------------------------------------------------------------
-- The api function gets hub_push_*, a signed-in page push_state and push_seen, nobody the rest.
do $$
declare
  f record;
begin
  for f in select p.oid::regprocedure as fn, n.nspname as home, p.proname as name
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname like 'push\_%'
               or n.nspname = 'public' and (p.proname in ('push_state', 'push_seen') or p.proname like 'hub\_push\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.fn);
    if f.home = 'public' then
      execute format('grant execute on function %s to %I', f.fn,
                     case when f.name like 'hub\_%' then 'service_role' else 'authenticated' end);
    end if;
  end loop;
end;
$$;

-- The conditions are here and not in the functions: most messages answer nobody, and cost nothing.
create trigger messages_push
  after insert on public.messages
  for each row when (new.reply_to_id is not null and new.sender_kind <> 'system' and new.type <> 'approval_request')
  execute function private.push_on_message();
create trigger approvals_push
  after insert on public.approvals
  for each row when (new.status = 'pending')
  execute function private.push_on_approval();

select cron.schedule('botdle-push', '* * * * *', $$select private.push_tick()$$);
