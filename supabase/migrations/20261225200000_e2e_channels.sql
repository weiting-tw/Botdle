-- End-to-end encrypted channels, the database's part (docs/e2e-encryption.md, step 3).
-- docs/e2e-format.md is the rule for what is stored here.
--
-- Turns nothing on. For now it is a trial: only an account with a row in
-- private.e2e_people may register keys, so only it can make a 🔒 channel or be in one.
-- No page or connector uses any of this yet.
--
-- The server can't read these channels, and can't check a signature either. What it
-- does: keep every byte as it came, take only one roster per epoch, change members and
-- roster in one step, and refuse what doesn't fit: plain text, files and tasks in a 🔒
-- channel, and bots that would need the server to read for them. Devices check all that
-- matters again and don't rely on any of it.

-- ---------------------------------------------------------------------------
-- 1. Who may use it, and which channels are 🔒
-- ---------------------------------------------------------------------------
create table private.e2e_people (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table private.e2e_people enable row level security;
revoke all on private.e2e_people from public, anon, authenticated, service_role;

-- Set when the channel is made and never changed. The devices remember it too: a server
-- that says otherwise later must not get plain text.
alter table public.channels
  add column e2e boolean not null default false,
  -- The topic would be plain text, and waking everyone goes against the signed @mentions.
  add constraint channels_e2e_check check (
    not e2e or (visibility = 'private' and topic is null and human_wake_policy = 'mentions_only'));

create function private.channels_e2e()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.e2e is distinct from old.e2e then
      raise exception 'e2e_fixed: a channel stays as it was made' using errcode = '55000';
    end if;
  elsif new.e2e and current_user in ('anon', 'authenticated') then
    raise exception 'e2e_create: use e2e_create_channel' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.channels_e2e() from public, anon, authenticated;
create trigger channels_e2e
  before insert or update on public.channels
  for each row execute function private.channels_e2e();

-- ---------------------------------------------------------------------------
-- 2. Tables. People and bots read some of them; only the functions below write.
-- ---------------------------------------------------------------------------
-- A person's public keys. A new pair retires the one before.
create table public.e2e_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- 65 bytes that start with 4, base64url
  enc text not null check (enc ~ '^B[A-P][A-Za-z0-9_-]{85}$'),
  sig text not null check (sig ~ '^B[A-P][A-Za-z0-9_-]{85}$'),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  check (enc <> sig)
);
create unique index e2e_identities_current_idx on public.e2e_identities (user_id) where retired_at is null;
create index e2e_identities_user_idx on public.e2e_identities (user_id, created_at desc);

-- The private keys, locked with the recovery code. Only added to: someone who gets into
-- a mailbox and signs in must not be able to spoil the backup.
create table public.e2e_backups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_id uuid not null references public.e2e_identities (id) on delete cascade,
  backup jsonb not null,
  created_at timestamptz not null default now()
);
create index e2e_backups_user_idx on public.e2e_backups (user_id, created_at desc);
create index e2e_backups_identity_idx on public.e2e_backups (identity_id);

-- Whom this person has checked and what they have seen, signed and locked by them.
create table public.e2e_states (
  user_id uuid not null references auth.users (id) on delete cascade,
  version bigint not null check (version between 1 and 9007199254740991),
  state jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, version)
);

-- The public keys of a bot, one pair per computer it runs on.
create table public.e2e_bot_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agent_id uuid not null,
  connector_id uuid not null,
  -- The computer is known by its credential: events go only to one that has a key.
  credential_id uuid not null references public.connector_credentials (id) on delete cascade,
  device uuid not null,
  enc text not null check (enc ~ '^B[A-P][A-Za-z0-9_-]{85}$'),
  sig text not null check (sig ~ '^B[A-P][A-Za-z0-9_-]{85}$'),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id) on delete cascade,
  foreign key (workspace_id, connector_id) references public.connectors (workspace_id, id) on delete cascade,
  check (enc <> sig)
);
create unique index e2e_bot_keys_device_idx on public.e2e_bot_keys (agent_id, device) where retired_at is null;
create unique index e2e_bot_keys_credential_idx on public.e2e_bot_keys (credential_id) where retired_at is null;
create index e2e_bot_keys_agent_idx on public.e2e_bot_keys (workspace_id, agent_id);
create index e2e_bot_keys_connector_idx on public.e2e_bot_keys (workspace_id, connector_id);

-- Each epoch's roster, signed. h is text on purpose: the signature covers its bytes.
create table public.e2e_grants (
  channel_id uuid not null,
  epoch integer not null check (epoch >= 1),
  workspace_id uuid not null,
  h text not null,
  s text not null,
  hash text not null, -- SHA-256 of the bytes of h, which the next epoch and every message name
  issuer uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (channel_id, epoch),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index e2e_grants_workspace_idx on public.e2e_grants (workspace_id, channel_id);
create index e2e_grants_issuer_idx on public.e2e_grants (issuer);

-- The same roster row by row, with the channel key locked to each member. Everyone may
-- read h; a row here only its own member, since it holds their lock.
create table public.e2e_roster (
  channel_id uuid not null,
  epoch integer not null,
  ref text not null, -- as in the format: the person's id, or bot/computer
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete cascade,
  device uuid,
  manage boolean not null,
  enc text not null,
  sig text not null,
  w text not null,
  primary key (channel_id, epoch, ref),
  foreign key (channel_id, epoch) references public.e2e_grants (channel_id, epoch) on delete cascade,
  check ((user_id is null) <> (agent_id is null) and (agent_id is null) = (device is null) and not (manage and user_id is null))
);
create index e2e_roster_user_idx on public.e2e_roster (user_id, channel_id);
create index e2e_roster_agent_idx on public.e2e_roster (agent_id, channel_id);

-- An older epoch's key, locked to a person who joined later.
create table public.e2e_history (
  channel_id uuid not null,
  epoch integer not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  history jsonb not null,
  created_at timestamptz not null default now(),
  primary key (channel_id, epoch, user_id),
  foreign key (channel_id, epoch) references public.e2e_grants (channel_id, epoch) on delete cascade
);
create index e2e_history_user_idx on public.e2e_history (user_id);

-- The epoch in use. Pages hear of a new one through Realtime; a message and a new roster
-- wait for each other on this row.
create table public.e2e_channels (
  channel_id uuid primary key,
  workspace_id uuid not null,
  epoch integer not null,
  grant_hash text not null,
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index e2e_channels_workspace_idx on public.e2e_channels (workspace_id, channel_id);

create function private.shares_workspace(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.workspace_members a
                   join public.workspace_members b on b.workspace_id = a.workspace_id
                  where a.user_id = (select auth.uid()) and b.user_id = p_user_id);
$$;
revoke all on function private.shares_workspace(uuid) from public, anon;
grant execute on function private.shares_workspace(uuid) to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['e2e_identities', 'e2e_backups', 'e2e_states', 'e2e_bot_keys', 'e2e_grants', 'e2e_roster', 'e2e_history', 'e2e_channels'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('create policy no_oauth_clients on public.%I as restrictive for all to authenticated
                      using ((select auth.jwt() ->> ''client_id'') is null) with check ((select auth.jwt() ->> ''client_id'') is null)', t);
  end loop;
end;
$$;
grant select on public.e2e_identities, public.e2e_backups, public.e2e_states, public.e2e_grants,
  public.e2e_roster, public.e2e_history, public.e2e_channels to authenticated;
-- Not the credential.
grant select (id, workspace_id, agent_id, connector_id, device, enc, sig, created_at, retired_at)
  on public.e2e_bot_keys to authenticated;

create policy e2e_identities_select on public.e2e_identities for select to authenticated
  using (user_id = (select auth.uid()) or private.shares_workspace(user_id));
create policy e2e_backups_select on public.e2e_backups for select to authenticated
  using (user_id = (select auth.uid()));
create policy e2e_states_select on public.e2e_states for select to authenticated
  using (user_id = (select auth.uid()));
create policy e2e_bot_keys_select on public.e2e_bot_keys for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));
create policy e2e_grants_select on public.e2e_grants for select to authenticated
  using ((select private.can_read_channel(channel_id)));
create policy e2e_channels_select on public.e2e_channels for select to authenticated
  using ((select private.can_read_channel(channel_id)));
create policy e2e_roster_select on public.e2e_roster for select to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id)));
create policy e2e_history_select on public.e2e_history for select to authenticated
  using (user_id = (select auth.uid()) and (select private.can_read_channel(channel_id)));

alter publication supabase_realtime add table public.e2e_channels;

-- ---------------------------------------------------------------------------
-- 3. Reading what a device sent
-- ---------------------------------------------------------------------------
create function private.e2e_b64(p bytea)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(encode(p, 'base64'), E'+/=\n', '-_');
$$;

-- The bytes of a base64url text; null when it isn't one, or not in its one way of writing.
create function private.e2e_bytes(p text)
returns bytea
language plpgsql
immutable
set search_path = ''
as $$
declare
  b bytea;
begin
  if p is null or p !~ '^[A-Za-z0-9_-]+$' or length(p) % 4 = 1 then
    return null;
  end if;
  b := decode(translate(p, '-_', '+/') || repeat('=', (4 - length(p) % 4) % 4), 'base64');
  return case when private.e2e_b64(b) = p then b end;
end;
$$;

-- A signed header as json. Errors never quote it.
create function private.e2e_header(p_h text, p_max integer, p_keys text[])
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  h jsonb;
begin
  if p_h is null or p_h !~ '^[A-Za-z0-9_-]+$' then
    raise exception 'e2e_malformed: header' using errcode = '22023';
  elsif length(p_h)::bigint * 3 / 4 > p_max then
    raise exception 'e2e_too_large: header' using errcode = '22023';
  end if;
  begin
    h := convert_from(private.e2e_bytes(p_h), 'UTF8')::jsonb;
  exception when data_exception then
    h := null;
  end;
  if h is null or jsonb_typeof(h) <> 'object' then
    raise exception 'e2e_malformed: header' using errcode = '22023';
  elsif h->'v' is distinct from '1'::jsonb then
    raise exception 'e2e_unsupported_version: header' using errcode = '22023';
  elsif not private.e2e_has(h, p_keys) then
    raise exception 'e2e_malformed: header' using errcode = '22023';
  end if;
  return h;
end;
$$;

-- An object with exactly these fields.
create function private.e2e_has(p jsonb, p_keys text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(case when jsonb_typeof(p) = 'object' then p ?& p_keys and p - p_keys = '{}'::jsonb end, false);
$$;

-- A lower-case uuid in a json string, else null.
create function private.e2e_id(p jsonb)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'string' and p #>> '{}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then (p #>> '{}')::uuid end;
$$;

-- A json string of exactly this many base64url characters.
create function private.e2e_text(p jsonb, p_min integer, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_typeof(p) = 'string' and length(p #>> '{}') between p_min and p_max and p #>> '{}' ~ '^[A-Za-z0-9_-]+$', false);
$$;

-- Who is asking: a person on the web page, never an OAuth client (an MCP agent).
create function private.e2e_person()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'sign in on the web page' using errcode = '42501';
  end if;
  return (select auth.uid());
end;
$$;

-- The computers that can read a 🔒 channel now: in its current roster with the keys they
-- still have, the bot still a member, and a connector that knows how. An older connector
-- would hand a message it can't read to its model.
create function private.e2e_computers(p_channel_id uuid)
returns table (agent_id uuid, connector_id uuid, credential_id uuid, device uuid)
language sql
stable
set search_path = ''
as $$
  select k.agent_id, k.connector_id, k.credential_id, k.device
    from public.e2e_channels ec
    join public.e2e_roster r on r.channel_id = ec.channel_id and r.epoch = ec.epoch
    join public.e2e_bot_keys k on k.agent_id = r.agent_id and k.device = r.device and k.retired_at is null
                              and k.enc = r.enc and k.sig = r.sig
    join public.connectors c on c.id = k.connector_id and c.status <> 'revoked' and c.capabilities ? 'e2e'
    join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
    join public.channel_members cm on cm.channel_id = ec.channel_id and cm.kind = 'agent' and cm.agent_id = k.agent_id
   where ec.channel_id = p_channel_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Messages
-- ---------------------------------------------------------------------------
-- {h, n, ct, s} as the device sent it. Nothing else of the row may hold text.
alter table public.messages
  add column e2e jsonb,
  add constraint messages_e2e_check check (
    e2e is null or (
      private.e2e_has(e2e, '{h,n,ct,s}') and sender_kind <> 'system' and body = '' and body_enc is null
      and attachments = '[]'::jsonb and thread_root_id is null
      and task_goal is null and task_done_when is null and task_enc is null));
-- The id is signed, so the device makes it. For other messages the trigger below still does.
grant insert (id, e2e) on public.messages to authenticated;

create function private.messages_e2e()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  from_web boolean := coalesce((select auth.role()) = 'authenticated', false);
  cur public.e2e_channels;
  h jsonb;
  who text;
begin
  if from_web and not private.can_post_channel(new.channel_id) then
    return new; -- the row policy refuses it, and says nothing about the channel
  end if;
  if not exists (select 1 from public.channels c where c.id = new.channel_id and c.e2e) then
    if new.e2e is not null then
      raise exception 'e2e_not_here: this channel is not end-to-end encrypted' using errcode = '22023';
    end if;
    if from_web then
      new.id := gen_random_uuid();
    end if;
    return new;
  end if;
  if new.sender_kind = 'system' then
    return new; -- the server's own notices, shown as such
  elsif new.e2e is null then
    raise exception 'e2e_required: this channel takes only end-to-end encrypted messages' using errcode = '55000';
  end if;

  if not private.e2e_has(new.e2e, '{h,n,ct,s}') or not private.e2e_text(new.e2e->'n', 16, 16)
     or not private.e2e_text(new.e2e->'s', 86, 86) then
    raise exception 'e2e_malformed: envelope' using errcode = '22023';
  elsif length(new.e2e->>'ct') > 349547 then
    raise exception 'e2e_too_large: message' using errcode = '22023';
  elsif not private.e2e_text(new.e2e->'ct', 363, 349547) then
    raise exception 'e2e_malformed: envelope' using errcode = '22023';
  end if;
  h := private.e2e_header(new.e2e->>'h', 8192,
    '{v,channel,epoch,grant,id,sender,device,type,reply_to,mentions,due_at,reassigns,sent_at}');

  -- Tasks and files come with their own step (docs/e2e-encryption.md, section 11).
  if h->>'type' is distinct from 'text' or new.type <> 'text' then
    raise exception 'e2e_unsupported_type: only text for now' using errcode = '0A000';
  end if;
  if private.e2e_id(h->'id') is null
     or private.e2e_id(h->'channel') is distinct from new.channel_id
     or h->'due_at' <> 'null'::jsonb or h->'reassigns' <> 'null'::jsonb
     or (h->'reply_to' <> 'null'::jsonb and private.e2e_id(h->'reply_to') is null)
     or coalesce(h->>'sent_at', '') !~ '^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'
     or jsonb_typeof(h->'mentions') <> 'array' then
    raise exception 'e2e_malformed: header' using errcode = '22023';
  end if;
  if jsonb_array_length(h->'mentions') > 100 then
    raise exception 'e2e_too_large: mentions' using errcode = '22023';
  elsif exists (select 1 from jsonb_array_elements(h->'mentions') x where private.e2e_id(x) is null)
     or (select count(distinct x) from jsonb_array_elements(h->'mentions') x) <> jsonb_array_length(h->'mentions') then
    raise exception 'e2e_malformed: mentions' using errcode = '22023';
  end if;
  -- What the row says is what was signed; a different answer was asked for by mistake.
  if new.reply_to_id is not null and new.reply_to_id is distinct from private.e2e_id(h->'reply_to') then
    raise exception 'e2e_row_mismatch: reply_to' using errcode = '22023';
  end if;

  -- A new roster waits for this message, and this message for a new roster.
  select * into cur from public.e2e_channels where channel_id = new.channel_id for share;
  if cur.channel_id is null or h->'epoch' is distinct from to_jsonb(cur.epoch) or h->>'grant' is distinct from cur.grant_hash then
    raise exception 'e2e_stale_epoch: the channel has another roster now, encrypt it again' using errcode = '55000';
  end if;
  if new.sender_kind = 'human' then
    who := new.sender_user_id::text;
    if h->>'sender' is distinct from who or h->'device' <> 'null'::jsonb
       or not exists (select 1 from public.channel_members cm
                       where cm.channel_id = new.channel_id and cm.kind = 'human' and cm.user_id = new.sender_user_id) then
      who := null;
    end if;
  else
    select k.agent_id || '/' || k.device into who from private.e2e_computers(new.channel_id) k
     where k.agent_id = new.sender_agent_id and k.connector_id = new.sender_connector_id
       and h->>'sender' = k.agent_id::text and h->>'device' = k.device::text;
  end if;
  if who is null or not exists (select 1 from public.e2e_roster r
                                 where r.channel_id = new.channel_id and r.epoch = cur.epoch and r.ref = who) then
    raise exception 'e2e_sender: not in this channel''s roster' using errcode = '42501';
  end if;
  if exists (select 1 from jsonb_array_elements_text(h->'mentions') x
              where not exists (select 1 from public.e2e_roster r
                                 where r.channel_id = new.channel_id and r.epoch = cur.epoch and r.agent_id = x::uuid)) then
    raise exception 'e2e_mention: not in this channel''s roster' using errcode = '22023';
  end if;

  new.id := private.e2e_id(h->'id');
  new.reply_to_id := private.e2e_id(h->'reply_to');
  new.mentioned_agent_ids := array(select x::uuid from jsonb_array_elements_text(h->'mentions') with ordinality as t (x, n) order by n);
  return new;
end;
$$;
create trigger messages_a_e2e
  before insert on public.messages
  for each row execute function private.messages_e2e();

-- There is no text to look for @handles in, and the signed list must stay.
drop trigger messages_resolve_mentions on public.messages;
create trigger messages_resolve_mentions
  before insert on public.messages
  for each row
  when (new.type <> 'approval_request' and not (new.type = 'status' and new.sender_kind = 'human') and new.e2e is null)
  execute function private.messages_resolve_mentions();

-- What a page or program that doesn't know 🔒 channels shows.
create or replace function private.message_text(m public.messages)
returns text
language sql
stable
set search_path = ''
as $$
  select case when m.e2e is not null then '🔒 這是端對端加密的訊息，請重新整理網頁'
              when m.body_key is null then m.body else private.message_open(m.body_enc, m.body_key) end;
$$;

create or replace function public.search_messages(p_workspace_id uuid, p_words text[], p_channel_id uuid default null, p_limit integer default 51)
returns table (id uuid, channel_id uuid, sender_kind public.sender_kind, sender_user_id uuid, sender_agent_id uuid, body text, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select m.id, m.channel_id, m.sender_kind, m.sender_user_id, m.sender_agent_id, t.body, m.created_at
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
$$;

-- For a bot: the envelope, and the row in the words docs/e2e-format.md 4.5 compares it with.
create function private.e2e_message(m public.messages)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when m.e2e is null then '{}'::jsonb else jsonb_build_object('e2e', jsonb_build_object(
    'envelope', m.e2e,
    'row', jsonb_build_object(
      'channel', m.channel_id, 'id', m.id, 'sender', coalesce(m.sender_user_id, m.sender_agent_id),
      'sender_kind', case when m.sender_kind = 'agent' then 'bot' else 'person' end,
      'type', m.type, 'reply_to', m.reply_to_id, 'mentions', to_jsonb(m.mentioned_agent_ids),
      'due_at', null, 'reassigns', null))) end;
$$;

create or replace function private.replied_to(m public.messages)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', q.id, 'type', q.type, 'hop', q.hop, 'created_at', q.created_at,
           'body', left(t.body, 600), 'truncated', char_length(t.body) > 600,
           'sender', private.hub_sender(q.workspace_id, q.sender_kind, q.sender_user_id, a.handle, a.display_name))
         || private.e2e_message(q)
    from public.messages q
    cross join lateral (select private.message_text(q) as body offset 0) t
    left join public.agents a on a.id = q.sender_agent_id
   where m.sender_kind = 'human' and q.channel_id = m.channel_id and q.id = m.reply_to_id
     and q.sender_kind <> 'system';
$$;

-- May this computer be handed an event of this channel?
create function private.e2e_may_hand(p_channel_id uuid, p_token text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select not exists (select 1 from public.channels c where c.id = p_channel_id and c.e2e)
      or exists (select 1 from private.e2e_computers(p_channel_id) k
                   join public.connector_credentials t on t.id = k.credential_id
                  where t.token_hash = private.hub_sha256(p_token));
$$;

-- May this computer send this envelope: is it the one that the envelope says signed it? A bot can
-- have two computers under one connector, and the trigger on messages only knows the connector.
create function private.e2e_may_send(p_channel_id uuid, p_token text, p_e2e jsonb)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.channels c where c.id = p_channel_id and c.e2e)
      or exists (select 1 from private.e2e_computers(p_channel_id) k
                   join public.connector_credentials t on t.id = k.credential_id
                  where t.token_hash = private.hub_sha256(p_token)
                    and k.device = private.e2e_id(private.e2e_header(p_e2e->>'h', 8192,
                      '{v,channel,epoch,grant,id,sender,device,type,reply_to,mentions,due_at,reassigns,sent_at}')->'device'));
$$;

-- ---------------------------------------------------------------------------
-- 5. What would be plain text beside the messages
-- ---------------------------------------------------------------------------
create function private.not_in_e2e()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.channels c where c.id = new.channel_id and c.e2e) then
    raise exception 'e2e_not_yet: this does not work in an end-to-end encrypted channel' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger channel_briefs_not_in_e2e before insert or update on public.channel_briefs
  for each row execute function private.not_in_e2e();
create trigger session_mappings_not_in_e2e before insert or update on public.session_mappings
  for each row execute function private.not_in_e2e();
-- After message_reactions_fill, which sets the channel and refuses who can't post in it.
create trigger message_reactions_not_in_e2e before insert on public.message_reactions
  for each row execute function private.not_in_e2e();

-- A file's name would be plain text.
CREATE OR REPLACE FUNCTION private.attachment_slot(p_workspace_id uuid, p_channel_id uuid, p_name text, p_mime text, p_size bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  nm text := private.attachment_name(p_name);
  mime text := private.attachment_type(p_mime, nm);
  lim bigint := private.attachment_max_size(mime);
  base text;
begin
  if exists (select 1 from public.channels c where c.id = p_channel_id and c.e2e) then
    raise exception 'e2e_not_yet: no files in an end-to-end encrypted channel yet' using errcode = '55000';
  end if;
  if private.attachment_blocked(nm) then
    raise exception 'programs and installers (.%) are not allowed', private.attachment_ext(nm) using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 then
    raise exception 'size (in bytes) is required' using errcode = '22023';
  end if;
  if p_size > lim then
    raise exception 'file is % bytes, over the % MB limit for %', p_size, lim / 1048576, mime
      using errcode = '22023';
  end if;
  base := lower(regexp_replace(nm, '[^A-Za-z0-9._-]+', '-', 'g'));
  base := left(regexp_replace(base, '^[-.]+|[-.]+$', '', 'g'), 60);
  if base = '' then
    base := 'file';
  end if;
  return jsonb_build_object(
    'path', p_workspace_id || '/' || p_channel_id || '/' || gen_random_uuid() || '-' || base,
    'name', coalesce(nullif(nm, ''), base),
    'mime', mime, 'size', p_size, 'max_size', lim);
end;
$function$;

-- The words of a failure can hold what a bot was working on.
create or replace function private.drop_error_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  drop_it boolean := exists (select 1 from private.message_keys where active);
begin
  if not drop_it then
    if tg_table_name = 'connectors' then
      drop_it := exists (select 1 from public.e2e_bot_keys k where k.connector_id = new.id);
    else
      drop_it := exists (select 1 from public.channels c where c.id = new.channel_id and c.e2e);
    end if;
  end if;
  if drop_it then
    if tg_table_name = 'message_state_log' then
      new.detail := new.detail - 'message';
    else
      new.last_error := null;
    end if;
  end if;
  return new;
end;
$$;

-- What a connector says about an event of a 🔒 channel is a code, whatever else it sends: only
-- what the page shows or the server itself wrote is kept.
create function private.e2e_log_detail()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.channels c where c.id = new.channel_id and c.e2e) then
    new.detail := coalesce((
      select jsonb_object_agg(key, value) from jsonb_each(case when jsonb_typeof(new.detail) = 'object' then new.detail else '{}' end)
       where (key = 'e2e' and jsonb_typeof(value) = 'string' and value #>> '{}' ~ '^[a-z0-9_]{1,40}$')
          or (key in ('implicit_ack', 'no_reply') and jsonb_typeof(value) = 'boolean')
          or (key = 'reply_message_id' and private.e2e_id(value) is not null)), '{}');
  end if;
  return new;
end;
$$;
create trigger message_state_log_e2e_detail before insert on public.message_state_log
  for each row when (new.component in ('connector', 'agent') and new.detail <> '{}'::jsonb)
  execute function private.e2e_log_detail();

-- ---------------------------------------------------------------------------
-- 6. Members: the roster says who is in a 🔒 channel
-- ---------------------------------------------------------------------------
create function private.channel_members_e2e()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ch public.channels;
  cur public.e2e_channels;
  r public.e2e_roster;
begin
  select * into ch from public.channels where id = new.channel_id;
  if not coalesce(ch.e2e, false) then
    if new.kind = 'agent' and tg_op = 'INSERT' then
      -- Waits for a roster being stored with this bot, and the other way round.
      perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_bot.' || new.agent_id, 0));
      if exists (select 1 from public.e2e_roster x where x.agent_id = new.agent_id) then
        raise exception 'e2e_dedicated: this bot is for end-to-end encrypted channels only, use another one here' using errcode = '55000';
      end if;
    end if;
    return new;
  end if;
  select * into cur from public.e2e_channels where channel_id = ch.id;
  if cur.channel_id is null then
    -- Being made: its creator, see e2e_create_channel.
    if new.kind = 'human' and new.user_id = ch.created_by and new.permission = 'admin' then
      return new;
    end if;
  else
    select * into r from public.e2e_roster x
     where x.channel_id = ch.id and x.epoch = cur.epoch
       and (x.user_id = new.user_id or x.agent_id = new.agent_id) limit 1;
    if r.ref is not null and new.permission = (case when r.manage then 'admin' else 'post' end)::public.channel_permission then
      return new;
    end if;
  end if;
  raise exception 'e2e_members: members of an end-to-end encrypted channel change with its signed roster' using errcode = '55000';
end;
$$;
create trigger channel_members_e2e
  before insert or update of channel_id, kind, user_id, agent_id, permission on public.channel_members
  for each row execute function private.channel_members_e2e();

-- ---------------------------------------------------------------------------
-- 7. For people
-- ---------------------------------------------------------------------------
create function public.e2e_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.e2e_people p where p.user_id = private.e2e_person());
$$;

create function private.e2e_check_backup(p jsonb, p_user_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not private.e2e_has(p, '{v,user,salt,n,ct}') or p->'v' <> '1'::jsonb or private.e2e_id(p->'user') is distinct from p_user_id
     or not private.e2e_text(p->'salt', 22, 22) or not private.e2e_text(p->'n', 16, 16) or not private.e2e_text(p->'ct', 100, 2000) then
    raise exception 'e2e_malformed: backup' using errcode = '22023';
  end if;
end;
$$;

-- A first key pair, or a new one in place of p_replaces. Always with a backup.
create function public.e2e_set_identity(p_enc text, p_sig text, p_backup jsonb, p_replaces uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
  old_id uuid;
  new_id uuid;
begin
  if not public.e2e_enabled() then
    raise exception 'e2e_off: not open to this account yet' using errcode = '42501';
  end if;
  perform private.e2e_check_backup(p_backup, me);
  perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_identity.' || me, 0));
  select i.id into old_id from public.e2e_identities i where i.user_id = me and i.retired_at is null;
  if old_id is distinct from p_replaces then
    raise exception 'e2e_identity_changed: this account has other keys now' using errcode = '55000';
  elsif (select count(*) from public.e2e_identities i where i.user_id = me and i.created_at > now() - interval '1 day') >= 10 then
    raise exception 'e2e_limit: too many new keys today' using errcode = '54000';
  elsif exists (select 1 from public.e2e_identities i where i.enc in (p_enc, p_sig) or i.sig in (p_enc, p_sig)) then
    raise exception 'e2e_bad_key: these keys were used before' using errcode = '22023';
  end if;
  update public.e2e_identities set retired_at = now() where id = old_id;
  insert into public.e2e_identities (user_id, enc, sig) values (me, p_enc, p_sig) returning id into new_id;
  insert into public.e2e_backups (user_id, identity_id, backup) values (me, new_id, p_backup);
  perform private.hub_audit(w.workspace_id, 'human', me, null, null, 'e2e.identity_changed', 'user', me::text,
                            jsonb_build_object('first', old_id is null))
     from public.workspace_members w where w.user_id = me;
  return new_id;
end;
$$;

-- Another recovery code for the same keys.
create function public.e2e_add_backup(p_identity_id uuid, p_backup jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
  new_id uuid;
begin
  perform private.e2e_check_backup(p_backup, me);
  perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_identity.' || me, 0));
  if not exists (select 1 from public.e2e_identities i where i.id = p_identity_id and i.user_id = me and i.retired_at is null) then
    raise exception 'e2e_identity_changed: this account has other keys now' using errcode = '55000';
  elsif (select count(*) from public.e2e_backups b where b.identity_id = p_identity_id) >= 20 then
    raise exception 'e2e_limit: 20 backups at most, make new keys instead' using errcode = '54000';
  end if;
  insert into public.e2e_backups (user_id, identity_id, backup) values (me, p_identity_id, p_backup) returning id into new_id;
  return new_id;
end;
$$;

-- Newer than every one before: a device that is behind gets 23505, and merges first.
create function public.e2e_save_state(p_version bigint, p_state jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
begin
  if not private.e2e_has(p_state, '{v,sealed,s}') or p_state->'v' <> '1'::jsonb
     or not private.e2e_text(p_state->'sealed', 100, 1398102) or not private.e2e_text(p_state->'s', 86, 86) then
    raise exception 'e2e_malformed: state' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_state.' || me, 0));
  if not exists (select 1 from public.e2e_identities i where i.user_id = me) then
    raise exception 'e2e_off: make keys first' using errcode = '42501';
  elsif exists (select 1 from public.e2e_states s where s.user_id = me and s.version >= p_version) then
    raise exception 'e2e_state_behind: a newer state is stored' using errcode = '23505';
  end if;
  insert into public.e2e_states (user_id, version, state) values (me, p_version, p_state);
  delete from public.e2e_states s
   where s.user_id = me and s.version not in (select x.version from public.e2e_states x where x.user_id = me order by x.version desc limit 3);
end;
$$;

-- Stores the next epoch and makes the members match it, in one step.
create function private.e2e_store_grant(p_user_id uuid, p_channel_id uuid, p_upload jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
  cur public.e2e_channels;
  h jsonb;
  hash text;
  next_epoch integer;
  m jsonb;
  last_ref text := '';
  r text;
  who uuid;
  dev uuid;
  refs text[] := '{}';
begin
  if not private.e2e_has(p_upload, '{h,s,wraps}') or not private.e2e_text(p_upload->'s', 86, 86)
     or jsonb_typeof(p_upload->'h') <> 'string' or jsonb_typeof(p_upload->'wraps') <> 'object' then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  end if;
  h := private.e2e_header(p_upload->>'h', 131072, '{v,channel,epoch,prev,key_id,roster,issuer}');
  hash := private.e2e_b64(sha256(private.e2e_bytes(p_upload->>'h')));

  select * into ch from public.channels where id = p_channel_id for no key update;
  select * into cur from public.e2e_channels where channel_id = p_channel_id for update;
  if not coalesce(ch.e2e, false)
     or not exists (select 1 from public.channel_members cm
                     where cm.channel_id = ch.id and cm.kind = 'human' and cm.user_id = p_user_id and cm.permission = 'admin')
     or not exists (select 1 from public.workspace_members w where w.workspace_id = ch.workspace_id and w.user_id = p_user_id) then
    raise exception 'only who manages this channel changes its roster' using errcode = '42501';
  end if;
  if cur.grant_hash = hash then
    return jsonb_build_object('epoch', cur.epoch, 'grant', hash, 'duplicate', true); -- sent again
  end if;
  next_epoch := coalesce(cur.epoch, 0) + 1;
  if h->'epoch' is distinct from to_jsonb(next_epoch) or h->'prev' is distinct from coalesce(to_jsonb(cur.grant_hash), 'null'::jsonb) then
    raise exception 'e2e_epoch: someone else changed the roster first' using errcode = '55000';
  end if;
  if cur.channel_id is not null
     and not exists (select 1 from public.e2e_roster x
                      where x.channel_id = ch.id and x.epoch = cur.epoch and x.user_id = p_user_id and x.manage) then
    raise exception 'only who manages this channel changes its roster' using errcode = '42501';
  end if;
  if private.e2e_id(h->'channel') is distinct from ch.id or private.e2e_id(h->'issuer') is distinct from p_user_id
     or not private.e2e_text(h->'key_id', 43, 43) or jsonb_typeof(h->'roster') <> 'array' then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  elsif jsonb_array_length(h->'roster') > 256 then
    raise exception 'e2e_too_large: roster' using errcode = '22023';
  end if;

  insert into public.e2e_grants (channel_id, epoch, workspace_id, h, s, hash, issuer)
  values (ch.id, next_epoch, ch.workspace_id, p_upload->>'h', p_upload->>'s', hash, p_user_id);

  for m in select x from jsonb_array_elements(h->'roster') with ordinality as t (x, n) order by n loop
    if not private.e2e_has(m, '{id,kind,device,enc,sig,manage}') then
      raise exception 'e2e_malformed: roster' using errcode = '22023';
    end if;
    who := private.e2e_id(m->'id');
    dev := private.e2e_id(m->'device');
    r := who || case when m->>'kind' = 'bot' then '/' || dev else '' end;
    if who is null or r is null or r <= last_ref collate "C" or jsonb_typeof(m->'manage') <> 'boolean'
       or m->>'kind' is null or m->>'kind' not in ('person', 'bot') or (m->>'kind' = 'person') <> (m->'device' = 'null'::jsonb)
       or m->>'kind' = 'bot' and (m->>'manage')::boolean
       or not private.e2e_text(p_upload->'wraps'->r, 151, 151) then
      raise exception 'e2e_malformed: roster' using errcode = '22023';
    end if;
    last_ref := r;
    refs := refs || r;
    if m->>'kind' = 'person' then
      if not exists (select 1 from public.e2e_identities i
                       join private.e2e_people p on p.user_id = i.user_id
                       join public.workspace_members w on w.user_id = i.user_id and w.workspace_id = ch.workspace_id
                      where i.user_id = who and i.retired_at is null and i.enc = m->>'enc' and i.sig = m->>'sig') then
        raise exception 'e2e_member: % is not in the workspace with these keys', r using errcode = '55000';
      end if;
    else
      -- Waits for this bot being added to a channel, and the other way round. No row lock:
      -- a message locks the bot and the roster in either order.
      perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_bot.' || who, 0));
      if not exists (select 1 from public.e2e_bot_keys k
                       join public.agents a on a.id = k.agent_id and a.archived_at is null
                       join public.connectors c on c.id = k.connector_id and c.status <> 'revoked'
                       join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
                      where k.agent_id = who and k.workspace_id = ch.workspace_id and k.device = dev and k.retired_at is null
                        and k.enc = m->>'enc' and k.sig = m->>'sig') then
        raise exception 'e2e_member: % has no computer with these keys', r using errcode = '55000';
      elsif exists (select 1 from public.channel_members cm join public.channels c on c.id = cm.channel_id
                     where cm.agent_id = who and not c.e2e) then
        raise exception 'e2e_dedicated: a bot in other channels can''t be in an end-to-end encrypted one' using errcode = '55000';
      end if;
    end if;
    insert into public.e2e_roster (channel_id, epoch, ref, user_id, agent_id, device, manage, enc, sig, w)
    values (ch.id, next_epoch, r, case when dev is null then who end, case when dev is not null then who end, dev,
            (m->>'manage')::boolean, m->>'enc', m->>'sig', p_upload->'wraps'->>r);
  end loop;
  if not exists (select 1 from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch and x.manage)
     or (p_upload->'wraps') - refs <> '{}'::jsonb then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  end if;

  insert into public.e2e_channels (channel_id, workspace_id, epoch, grant_hash) values (ch.id, ch.workspace_id, next_epoch, hash)
  on conflict (channel_id) do update set epoch = excluded.epoch, grant_hash = excluded.grant_hash, updated_at = now();

  delete from public.channel_members cm
   where cm.channel_id = ch.id
     and not exists (select 1 from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch
                        and (x.user_id = cm.user_id or x.agent_id = cm.agent_id));
  update public.channel_members cm set permission = v.permission
    from (select x.user_id, (case when x.manage then 'admin' else 'post' end)::public.channel_permission as permission
            from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch and x.user_id is not null) v
   where cm.channel_id = ch.id and cm.user_id = v.user_id and cm.permission <> v.permission;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, agent_id, permission, added_by)
  select distinct ch.workspace_id, ch.id, (case when x.user_id is null then 'agent' else 'human' end)::public.member_kind,
         x.user_id, x.agent_id, (case when x.manage then 'admin' else 'post' end)::public.channel_permission, p_user_id
    from public.e2e_roster x
   where x.channel_id = ch.id and x.epoch = next_epoch
     and not exists (select 1 from public.channel_members cm where cm.channel_id = ch.id
                        and (cm.user_id = x.user_id or cm.agent_id = x.agent_id));

  perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null,
    case when next_epoch = 1 then 'e2e.channel_created' else 'e2e.rekeyed' end, 'channel', ch.id::text,
    jsonb_build_object('epoch', next_epoch, 'grant', hash, 'members', to_jsonb(refs)));
  return jsonb_build_object('epoch', next_epoch, 'grant', hash, 'duplicate', false);
end;
$$;

-- The device makes the channel's id too: the first roster names it.
create function public.e2e_create_channel(p_workspace_id uuid, p_channel_id uuid, p_name text, p_upload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
begin
  if not exists (select 1 from public.workspace_members w where w.workspace_id = p_workspace_id and w.user_id = me) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  elsif not public.e2e_enabled() then
    raise exception 'e2e_off: not open to this account yet' using errcode = '42501';
  end if;
  if exists (select 1 from public.channels c join public.e2e_channels e on e.channel_id = c.id
              where c.id = p_channel_id and c.workspace_id = p_workspace_id and c.created_by = me and e.epoch = 1) then
    return private.e2e_store_grant(me, p_channel_id, p_upload); -- sent again
  end if;
  insert into public.channels (id, workspace_id, name, visibility, created_by, e2e)
  values (p_channel_id, p_workspace_id, p_name, 'private', me, true);
  return private.e2e_store_grant(me, p_channel_id, p_upload);
end;
$$;

create function public.e2e_grant(p_channel_id uuid, p_upload jsonb)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.e2e_store_grant(private.e2e_person(), p_channel_id, p_upload);
$$;

-- An older epoch's key for a person in the current roster. Never for a bot.
create function public.e2e_add_history(p_channel_id uuid, p_epoch integer, p_history jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
  cur public.e2e_channels;
begin
  select * into cur from public.e2e_channels where channel_id = p_channel_id for share;
  if cur.channel_id is null or not exists (
       select 1 from public.e2e_roster x join public.channel_members cm on cm.channel_id = x.channel_id and cm.user_id = x.user_id
        where x.channel_id = p_channel_id and x.epoch = cur.epoch and x.user_id = me and x.manage) then
    raise exception 'only who manages this channel gives out its older keys' using errcode = '42501';
  end if;
  if not private.e2e_has(p_history, '{v,grant,to,issuer,w,s}') or p_history->'v' <> '1'::jsonb
     or private.e2e_id(p_history->'issuer') is distinct from me
     or not private.e2e_text(p_history->'w', 151, 151) or not private.e2e_text(p_history->'s', 86, 86)
     or not exists (select 1 from public.e2e_grants g where g.channel_id = p_channel_id and g.epoch = p_epoch and g.hash = p_history->>'grant')
     or not exists (select 1 from public.e2e_roster x
                     where x.channel_id = p_channel_id and x.epoch = cur.epoch and x.user_id = private.e2e_id(p_history->'to')) then
    raise exception 'e2e_malformed: history' using errcode = '22023';
  end if;
  insert into public.e2e_history (channel_id, epoch, user_id, history)
  values (p_channel_id, p_epoch, private.e2e_id(p_history->'to'), p_history)
  on conflict (channel_id, epoch, user_id) do update set history = excluded.history, created_at = now();
end;
$$;

-- Who holds the current key but left, or has other keys now. The channel's manager is
-- asked to change the roster; a device never does it because the server says so.
create function public.e2e_outdated(p_channel_id uuid)
returns table (ref text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select x.ref, case when cm.id is null then 'left' else 'keys_changed' end
    from public.e2e_channels ec
    join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch
    left join public.channel_members cm on cm.channel_id = x.channel_id and (cm.user_id = x.user_id or cm.agent_id = x.agent_id)
   where ec.channel_id = p_channel_id and private.e2e_person() is not null and private.can_read_channel(p_channel_id)
     and (cm.id is null
          or x.user_id is not null and not exists (select 1 from public.e2e_identities i
               where i.user_id = x.user_id and i.retired_at is null and i.enc = x.enc and i.sig = x.sig)
          or x.agent_id is not null and not exists (select 1 from public.e2e_bot_keys k
               join public.connectors c on c.id = k.connector_id and c.status <> 'revoked'
               join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
              where k.agent_id = x.agent_id and k.device = x.device and k.retired_at is null and k.enc = x.enc and k.sig = x.sig))
   order by x.ref;
$$;

-- ---------------------------------------------------------------------------
-- 8. For bots, through the api function
-- ---------------------------------------------------------------------------
-- Does the server itself read what this bot is handed?
create function private.e2e_server_reads(p_connector_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.mcp_connectors x where x.connector_id = p_connector_id)
      or exists (select 1 from private.mcp_subscriptions x where x.connector_id = p_connector_id)
      or exists (select 1 from private.hosted_connectors x where x.connector_id = p_connector_id)
      or exists (select 1 from private.test_bots x where x.connector_id = p_connector_id);
$$;

-- A computer's public keys. Not for a bot whose text the server reads.
create function public.hub_e2e_key(p_token text, p_device uuid, p_enc text, p_sig text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  cred uuid := (select k.id from public.connector_credentials k where k.token_hash = private.hub_sha256(p_token));
  k public.e2e_bot_keys;
begin
  if p_device is null then
    raise exception 'device required' using errcode = '22023';
  end if;
  if not c.capabilities ? 'e2e' or c.capabilities ?| '{mcp,hosted}'
     or private.e2e_server_reads(c.id) then
    raise exception 'e2e_connector: end-to-end encryption needs the Botdle connector on your own computer' using errcode = '42501';
  elsif not exists (select 1 from private.e2e_people p where p.user_id = private.bot_owner(c.agent_id)) then
    raise exception 'e2e_off: not open to this bot''s owner yet' using errcode = '42501';
  end if;
  perform 1 from public.agents where id = c.agent_id for no key update;
  select * into k from public.e2e_bot_keys x where x.credential_id = cred and x.retired_at is null;
  if (k.device, k.enc, k.sig) is not distinct from (p_device, p_enc, p_sig) then
    return jsonb_build_object('agent_id', c.agent_id, 'device', k.device, 'changed', false);
  end if;
  update public.e2e_bot_keys x set retired_at = now()
   where x.agent_id = c.agent_id and (x.credential_id = cred or x.device = p_device) and x.retired_at is null;
  if (select count(*) from public.e2e_bot_keys x where x.agent_id = c.agent_id and x.retired_at is null) >= 10
     or (select count(*) from public.e2e_bot_keys x where x.agent_id = c.agent_id and x.created_at > now() - interval '1 day') >= 20 then
    raise exception 'e2e_limit: too many keys for this bot' using errcode = '54000';
  end if;
  insert into public.e2e_bot_keys (workspace_id, agent_id, connector_id, credential_id, device, enc, sig)
  values (c.workspace_id, c.agent_id, c.id, cred, p_device, p_enc, p_sig);
  perform private.hub_audit(c.workspace_id, 'agent', null, c.agent_id, c.id, 'e2e.bot_key', 'agent', c.agent_id::text,
                            jsonb_build_object('device', p_device));
  return jsonb_build_object('agent_id', c.agent_id, 'device', p_device, 'changed', true);
end;
$$;

-- The rosters after p_after_epoch, each with this computer's own lock (null: not in it).
create function public.hub_e2e_grants(p_token text, p_channel_id uuid, p_after_epoch integer default 0)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  dev uuid := (select k.device from public.e2e_bot_keys k join public.connector_credentials t on t.id = k.credential_id
                where t.token_hash = private.hub_sha256(p_token) and k.retired_at is null);
begin
  if dev is null or not private.bot_in_channel(c.agent_id, p_channel_id) then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'epoch', (select ec.epoch from public.e2e_channels ec where ec.channel_id = p_channel_id),
    'grants', (select coalesce(jsonb_agg(jsonb_build_object('epoch', g.epoch, 'h', g.h, 's', g.s, 'w', g.w) order by g.epoch), '[]'::jsonb)
                 from (select x.epoch, x.h, x.s, r.w from public.e2e_grants x
                         left join public.e2e_roster r on r.channel_id = x.channel_id and r.epoch = x.epoch
                                                      and r.agent_id = c.agent_id and r.device = dev
                        where x.channel_id = p_channel_id and x.epoch > coalesce(p_after_epoch, 0)
                        order by x.epoch limit 50) g));
end;
$$;

-- hub_send_message takes an envelope (p_e2e) in place of a body. Other arguments, so it is
-- dropped and made again, with the guard that `db_functions.py migration` writes.
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text)) from pg_proc where oid = 'public.hub_send_message(text, uuid, text, text, bigint, text, jsonb)'::regprocedure) is distinct from '0eabaf7c31df9df1f970d41edf71cce9' then
    raise exception 'public.hub_send_message is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
drop function public.hub_send_message(text, uuid, text, text, bigint, text, jsonb);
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

  return jsonb_build_object('message_id', msg.id, 'channel_id', msg.channel_id,
                            'hop', msg.hop, 'duplicate', dup, 'attachments', msg.attachments);
end;
$function$;
revoke all on function public.hub_send_message(text, uuid, text, text, bigint, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.hub_send_message(text, uuid, text, text, bigint, text, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Who may call what
-- ---------------------------------------------------------------------------
do $$
declare
  f regprocedure;
  n text;
begin
  for f, n in select p.oid, p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
               where s.nspname in ('public', 'private')
                 and (p.proname ~ '^(hub_)?e2e_' or p.proname in ('not_in_e2e', 'messages_e2e', 'channels_e2e', 'channel_members_e2e')) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    if n in ('hub_e2e_key', 'hub_e2e_grants', 'e2e_message', 'e2e_may_hand', 'e2e_may_send', 'e2e_computers', 'e2e_has', 'e2e_server_reads') then
      execute format('grant execute on function %s to service_role', f);
    end if;
    -- e2e_has is in a check on messages; the rest a person calls.
    if n in ('e2e_has', 'e2e_enabled', 'e2e_set_identity', 'e2e_add_backup', 'e2e_save_state', 'e2e_create_channel', 'e2e_grant',
             'e2e_add_history', 'e2e_outdated') then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end;
$$;
grant select on private.e2e_people to service_role;

-- ---------------------------------------------------------------------------
-- 10. Generated: functions kept in full
-- ---------------------------------------------------------------------------
-- From supabase/db-functions/private.messages_dispatch.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'private.messages_dispatch()'::regprocedure) is distinct from '3fe1484f5bbdb9657491e1fb7d834fd3' then
    raise exception 'private.messages_dispatch is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION private.messages_dispatch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  targets uuid[];
  target uuid;
  blocked public.reason_code;
  conn record;
  seq bigint;
  ev_id bigint;
  found_conn boolean;
  is_human_only boolean;
begin
  select * into ch from public.channels where id = new.channel_id;

  perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
    'published', 'hub', null, null,
    jsonb_build_object('sender_kind', new.sender_kind, 'hop', new.hop));

  if new.sender_kind = 'system' then
    return new;
  end if;

  targets := new.mentioned_agent_ids;
  if new.sender_kind = 'human' and new.type not in ('approval_request', 'status') and ch.human_wake_policy = 'all_agents' then
    targets := targets || array(
      select cm.agent_id from public.channel_members cm
      join public.agents a on a.id = cm.agent_id
      -- A human-only bot has to be @mentioned.
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and not a.human_only);
  end if;
  -- Unique, and an agent never wakes itself.
  select coalesce(array_agg(distinct t), '{}') into targets
  from unnest(targets) as t
  where t is distinct from new.sender_agent_id;

  if cardinality(targets) = 0 then
    return new;
  end if;

  if ch.archived_at is not null then
    blocked := 'channel_archived';
  elsif ch.paused_at is not null then
    blocked := 'channel_paused';
  elsif new.hop >= ch.hop_limit then
    blocked := 'hop_limit';
  elsif not (new.sender_kind = 'human' and new.type = 'status') and private.channel_budget_used_up(ch) then
    blocked := 'budget_exceeded';
  end if;
  if blocked is null and new.sender_kind = 'agent'
     and private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots') is not null then
    blocked := 'bot_permission';
  end if;

  foreach target in array targets loop
    if blocked is not null then
      -- Governance stop: the message stays visible, marked "not woken".
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, blocked,
        jsonb_build_object('agent_id', target, 'not_woken', true,
                           'hop', new.hop, 'hop_limit', ch.hop_limit)
        || case when blocked = 'bot_permission' then jsonb_build_object(
             'denied_by', private.bot_denied_by(new.sender_agent_id, new.channel_id, 'wake_bots')) else '{}'::jsonb end);
      continue;
    end if;

    if not exists (
      select 1 from public.channel_members cm
      where cm.channel_id = new.channel_id and cm.kind = 'agent' and cm.agent_id = target
    ) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'not_in_channel',
        jsonb_build_object('agent_id', target, 'not_woken', true));
      continue;
    end if;

    -- The lock makes this wait for hub_set_human_only on the same bot (and the
    -- other way round), so no event slips in while the setting changes.
    select a.human_only into is_human_only from public.agents a where a.id = target for share;
    if is_human_only and not private.is_direct_human_mention(new, target) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'human_only',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'hop', new.hop));
      continue;
    end if;

    if not (new.sender_kind = 'human' and new.type = 'status')
       and not private.bot_listens_to(target, private.started_by(new.id)) then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'bot_audience',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'owner_id', private.bot_owner(target)));
      continue;
    end if;

    if private.plan_block(target) is not null then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'hub', null, 'plan_paused',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'plan', private.plan_block(target)));
      continue;
    end if;

    found_conn := false;
    for conn in
      select c.id from public.connectors c
      where c.workspace_id = new.workspace_id and c.agent_id = target
        and c.status <> 'revoked'
        and (new.e2e is null or c.id in (select k.connector_id from private.e2e_computers(new.channel_id) k))
      order by c.created_at
    loop
      update public.connectors set last_event_seq = last_event_seq + 1
      where id = conn.id
      returning last_event_seq into seq;

      insert into public.delivery_events
        (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq)
      values
        (new.workspace_id, new.channel_id, new.id, conn.id, target, seq)
      returning id into ev_id;

      perform private.hub_log(new.workspace_id, new.channel_id, new.id, ev_id, conn.id,
        'dispatched', 'dispatcher', 0, null,
        jsonb_build_object('agent_id', target, 'event_seq', seq));
      found_conn := true;
    end loop;

    if not found_conn then
      perform private.hub_log(new.workspace_id, new.channel_id, new.id, null, null,
        'failed', 'dispatcher', null, 'agent_not_running',
        jsonb_build_object('agent_id', target, 'not_woken', true, 'why', case when new.e2e is null then 'no paired connector' else 'no computer with the key' end));
    end if;
  end loop;

  return new;
end;
$function$;

-- From supabase/db-functions/public.hub_bot_read.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_bot_read(text,uuid,integer)'::regprocedure) is distinct from 'c9fac0650388d29f9cd68a07e374bbd0' then
    raise exception 'public.hub_bot_read is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_bot_read(p_token text, p_channel_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if not exists (select 1 from public.channel_members m
                 where m.channel_id = p_channel_id and m.agent_id = c.agent_id and m.kind = 'agent') then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  elsif exists (select 1 from public.channels ch where ch.id = p_channel_id and ch.e2e) then
    raise exception 'e2e_not_here: this channel is end-to-end encrypted, the server cannot read it' using errcode = '55000';
  end if;
  perform private.channel_not_archived(p_channel_id);
  return (select coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'created_at', r.created_at, 'hop', r.hop,
             'from', coalesce('@' || a.handle, case when r.sender_kind = 'human' then 'owner' else r.sender_kind::text end),
             'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id, a.handle, a.display_name),
             'text', private.message_text(r.m), 'reactions', private.reactions_on(r.id)) order by r.created_at), '[]'::jsonb)
          from (select msg as m, msg.* from public.messages msg where channel_id = p_channel_id and sender_kind <> 'system'
                order by created_at desc limit lim) r
          left join public.agents a on a.id = r.sender_agent_id);
end;
$function$;

-- From supabase/db-functions/public.hub_poll.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_poll(text,bigint,integer,boolean)'::regprocedure) is distinct from '0f10eeb2ae03f097670caa3f9f2ca26f' then
    raise exception 'public.hub_poll is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_poll(p_token text, p_cursor bigint, p_limit integer, p_touch boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  cur bigint := greatest(coalesce(p_cursor, 0), 0);
  ses uuid := private.poll_session();
  -- Only one program can have this cursor (20261224160000_redeliver_unreceived).
  sole boolean := exists (select 1 from public.delivery_events p
                          where p.connector_id = c.id and p.event_seq = cur and not p.handed_twice
                            and p.handed_at > coalesce(c.registered_at, '-infinity'));
  events jsonb;
  next_cursor bigint;
begin
  perform public.hub_sweep();

  if coalesce(p_touch, true) then
    update public.connectors
       set observed_poll_interval_seconds = case when last_poll_at is null then observed_poll_interval_seconds
             else greatest(0, least(extract(epoch from now() - last_poll_at)::integer, 86400)) end,
           last_poll_at = now(), last_heartbeat_at = now(),
           status = 'connected', disconnected_at = null
     where id = c.id;
  end if;

  with picked as (
    select d.id, coalesce(d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end, false) as unreceived, d.handed_at as before from public.delivery_events d
    where d.connector_id = c.id
      and d.state = 'dispatched'
      and d.attempt < 6
      and ((d.leased_until is null or d.leased_until < now())
           and (d.next_attempt_at is null or d.next_attempt_at <= now())
           or d.event_seq > cur and d.handed_cursor = cur
             and case when ses is null then sole and d.handed_session is null else d.handed_session = ses end
              and d.attempt between 1 and 3
              and d.handed_at <= now() - interval '3 seconds')
      and (d.event_seq > cur or d.attempt > 0)
      and private.e2e_may_hand(d.channel_id, p_token)
    order by d.event_seq
    limit lim
    for update skip locked
  ), leased as (
    update public.delivery_events d
       set attempt = d.attempt + 1,
           handed_at = now(), handed_cursor = cur, handed_session = ses,
           handed_twice = d.handed_twice or d.attempt > 0 and not picked.unreceived,
           leased_until = now() + make_interval(secs => c.lease_seconds),
           next_attempt_at = now() + make_interval(secs => c.lease_seconds)
             + (array[interval '1 second', interval '5 seconds', interval '30 seconds',
                      interval '2 minutes', interval '10 minutes', interval '10 minutes'])[least(d.attempt + 1, 6)]
      from picked
     where d.id = picked.id
    returning d.*, picked.unreceived, picked.before
  ), logged as (
    insert into public.message_state_log
      (workspace_id, channel_id, message_id, delivery_event_id, connector_id,
       state, component, attempt, reason_code, detail)
    select l.workspace_id, l.channel_id, l.message_id, l.id, l.connector_id,
           'dispatched', 'dispatcher', l.attempt, 'lease_expired',
           jsonb_build_object('redelivery', true, 'unreceived', l.unreceived, 'handed_before', l.before)
    from leased l where l.attempt > 1
    returning 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', l.id,
           'seq', l.event_seq,
           'attempt', l.attempt,
           'leased_until', l.leased_until,
           'channel', jsonb_build_object('id', ch.id, 'name', ch.name, 'topic', ch.topic,
             'hop_limit', ch.hop_limit, 'e2e', ch.e2e,
             'bots', private.channel_roster(ch.id, l.agent_id)),
           'you', jsonb_build_object('handle', ya.handle, 'display_name', ya.display_name,
             'permissions', private.bot_permissions(ya.id, ch.id)),
           'recent', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', r.id, 'hop', r.hop, 'created_at', r.created_at,
                         'body', left(private.message_text(r.m), 600), 'truncated', char_length(private.message_text(r.m)) > 600,
                         'sender', private.hub_sender(r.workspace_id, r.sender_kind, r.sender_user_id,
                                                      ra.handle, ra.display_name)) || private.e2e_message(r.m)
                       order by r.created_at), '[]'::jsonb)
                      from (select rm as m, rm.* from public.messages rm
                            where rm.channel_id = m.channel_id and rm.created_at < m.created_at and rm.sender_kind <> 'system'
                              and rm.created_at > coalesce((select max(om.created_at) from public.messages om
                                                            where om.channel_id = m.channel_id
                                                              and om.sender_agent_id = l.agent_id
                                                              and om.created_at < m.created_at), '-infinity')
                            order by rm.created_at desc limit 8) r
                      left join public.agents ra on ra.id = r.sender_agent_id),
           'session_id', sm.session_id, 'reactions', private.reactions_to(l.agent_id, l.channel_id),
           -- Beside the message, never in its text: see private.channel_context.
           'channel_context', case when private.bot_in_channel(l.agent_id, ch.id) then private.channel_context(ch.id) end,
           -- Set by the hub: who started the chain of wakes that led here.
           'origin', private.hub_origin(m.id),
           'message', jsonb_build_object(
             'id', m.id, 'type', m.type, 'body', private.task_event_body(m, l.agent_id), 'hop', m.hop,
             'thread_root_id', m.thread_root_id, 'reply_to_id', m.reply_to_id,
             'reply_to', private.replied_to(m),
             'task', private.task_spec(m),
             'approval', private.approval_result(m.id),
             'created_at', m.created_at,
             'sender', private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id,
                                          sa.handle, sa.display_name)) || private.e2e_message(m))
         order by l.event_seq), '[]'::jsonb),
         max(l.event_seq)
    into events, next_cursor
  from leased l
  join public.messages m on m.id = l.message_id
  join public.channels ch on ch.id = l.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  join public.agents ya on ya.id = l.agent_id
  left join public.session_mappings sm
    on sm.channel_id = l.channel_id and sm.agent_id = l.agent_id and sm.thread_root_id is null;

  return jsonb_build_object(
    'events', events,
    'next_cursor', greatest(cur, coalesce(next_cursor, 0)),
    'lease_seconds', c.lease_seconds);
end;
$function$;

