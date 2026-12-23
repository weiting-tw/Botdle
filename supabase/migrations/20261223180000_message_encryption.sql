-- Message text can be stored encrypted, so that a stolen copy of the database (a
-- dump, a backup, the rows of public.messages) does not show what was said.
--
--   * messages.body_enc holds the text, encrypted (OpenPGP, AES-256, with an
--     integrity check), and messages.body_key says with which key. body is then
--     ''. Rows without body_key are plain text in body, as before.
--   * The key is a random 256-bit secret in Vault. Vault encrypts it with the
--     project's root key, which Supabase keeps outside the database, so a dump
--     holds neither key in the clear. Saving a copy of the message key elsewhere
--     is on the project's owner: see "Message encryption" in README.md.
--   * This migration turns nothing on. Text is encrypted from the moment
--     private.message_key_use() makes a key the active one, and old messages when
--     private.messages_seal() is run.
--
-- It does not hide messages from whoever can run SQL as the owner of this
-- project, who can read Vault. End-to-end encryption would: such messages can use
-- the same two columns, with keys the server does not have.
--
-- Everyone who reads or writes messages keeps doing so: writers send body and a
-- trigger encrypts it, before anything reaches the table or the write-ahead log.
-- Readers get the text from private.message_text (the hub's functions),
-- public.body_text (the web page, a computed column) or public.search_messages.

-- ---------------------------------------------------------------------------
-- 1. Keys and columns
-- ---------------------------------------------------------------------------
create table private.message_keys (
  id uuid primary key default gen_random_uuid(),
  -- The Vault secret with the key. It can be another one after a restore.
  secret_id uuid not null unique,
  -- Tells whether a saved copy is this key, without telling the key.
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{16}$'),
  -- New text is encrypted with the active key. The others only decrypt.
  active boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index message_keys_one_active_idx on private.message_keys (active) where active;
alter table private.message_keys enable row level security;
revoke all on private.message_keys from public, anon, authenticated, service_role;

-- People and the hub's writers have no insert or update right on these two (the
-- grants on messages name the columns), so nobody can plant someone else's
-- ciphertext in a channel of their own to have it read out.
alter table public.messages
  add column body_enc bytea,
  add column body_key uuid references private.message_keys (id) on delete restrict,
  add constraint messages_body_enc_check
    check ((body_enc is null) = (body_key is null) and (body_enc is null or body = ''));
create index messages_body_key_idx on public.messages (body_key);
-- Search reads the newest messages of a workspace first.
create index messages_workspace_created_idx on public.messages (workspace_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. Encrypting and decrypting
-- ---------------------------------------------------------------------------
-- The key itself, checked against its fingerprint; null when Vault can't give it.
-- One secret at a time: after a restore, reading another one of the view's rows
-- can fail.
create function private.message_key_secret(p_key uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k private.message_keys;
  s text;
begin
  select * into k from private.message_keys where id = p_key;
  select v.decrypted_secret into s from vault.decrypted_secrets v where v.id = k.secret_id;
  if left(encode(extensions.digest(s, 'sha256'), 'hex'), 16) = k.fingerprint then
    return s;
  end if;
  return null;
exception when others then
  return null;
end;
$$;

-- Raises when the text can't be read. For re-encrypting, which must never take a
-- note about an unreadable message for its text.
create function private.message_open_strict(p_enc bytea, p_key uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k text := private.message_key_secret(p_key);
begin
  if k is null then
    raise exception 'message key % is missing or is not the right one', p_key using errcode = '55000';
  end if;
  return extensions.pgp_sym_decrypt(p_enc, k);
end;
$$;

-- For readers: one message that can't be read must not hide the others.
create function private.message_open(p_enc bytea, p_key uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return private.message_open_strict(p_enc, p_key);
exception when others then
  return '（這則訊息無法解密）';
end;
$$;

-- The random key is not a passphrase, so stretching it (s2k-mode 3) would only
-- cost time on every message.
create function private.message_seal(p_text text, p_key uuid)
returns bytea
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  k text := private.message_key_secret(p_key);
begin
  if k is null then
    raise exception 'message key % is missing or is not the right one', p_key using errcode = '55000';
  end if;
  return extensions.pgp_sym_encrypt(p_text, k, 'cipher-algo=aes256, compress-algo=0, s2k-mode=1, s2k-digest-algo=sha256');
end;
$$;

create function private.message_text(m public.messages)
returns text
language sql
stable
set search_path = ''
as $$
  select case when m.body_key is null then m.body else private.message_open(m.body_enc, m.body_key) end;
$$;

revoke all on function
  private.message_key_secret(uuid), private.message_open_strict(bytea, uuid), private.message_open(bytea, uuid),
  private.message_seal(text, uuid), private.message_text(public.messages)
from public, anon, authenticated, service_role;
-- `private` is not exposed by the Data API: people reach these two only through
-- the functions of section 4, which read the message under Row Level Security.
grant execute on function private.message_open(bytea, uuid), private.message_text(public.messages)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Writing
-- ---------------------------------------------------------------------------
-- The last BEFORE trigger ("zz"; they fire in name order): @mentions are read
-- from the body first. Without the active key nothing is stored: a message must
-- not land in plain text because a secret went missing.
create function private.messages_seal_body()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid;
begin
  new.body_enc := null;
  new.body_key := null;
  select id into k from private.message_keys where active;
  if k is not null and new.body <> '' then
    -- The table's own check sees the emptied body.
    if char_length(new.body) > 32000 then
      raise exception 'message too long' using errcode = '23514';
    end if;
    new.body_enc := private.message_seal(new.body, k);
    new.body_key := k;
    new.body := '';
  end if;
  return new;
end;
$$;
revoke all on function private.messages_seal_body() from public, anon, authenticated;
create trigger messages_zz_seal_body
  before insert on public.messages
  for each row execute function private.messages_seal_body();

-- When a bot fails, its connector reports up to 500 characters of what the agent
-- printed, which can be part of an answer. No page shows it, and the bot's own
-- computer logs it, so it is not kept while messages are encrypted. The reason
-- code stays.
create function private.drop_error_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from private.message_keys where active) then
    if tg_table_name = 'message_state_log' then
      new.detail := new.detail - 'message';
    else
      new.last_error := null;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.drop_error_text() from public, anon, authenticated;
create trigger message_state_log_drop_error_text
  before insert on public.message_state_log
  for each row when (new.detail ? 'message') execute function private.drop_error_text();
create trigger delivery_events_drop_error_text
  before update of last_error on public.delivery_events
  for each row when (new.last_error is distinct from old.last_error) execute function private.drop_error_text();
create trigger connectors_drop_error_text
  before update of last_error on public.connectors
  for each row when (new.last_error is distinct from old.last_error) execute function private.drop_error_text();

-- ---------------------------------------------------------------------------
-- 4. Reading
-- ---------------------------------------------------------------------------
-- The web page: select=id,body:body_text. The row a caller hands over is only
-- believed for its id; the text comes from the table, under Row Level Security.
-- Otherwise anyone with an account and a stolen dump could have it decrypted here.
create function public.body_text(public.messages)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return (select private.message_text(m) from public.messages m where m.id = $1.id);
end;
$$;

-- Newest first; every word has to be in the text, in any case. The messages have
-- to be decrypted one by one, so a rare word costs a look at all of them.
create function public.search_messages(p_workspace_id uuid, p_words text[], p_channel_id uuid default null, p_limit integer default 51)
returns table (id uuid, channel_id uuid, sender_kind public.sender_kind, sender_user_id uuid,
               sender_agent_id uuid, body text, created_at timestamptz)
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
     and cardinality(p_words) between 1 and 8
     and not exists (select 1 from unnest(p_words) w where position(lower(w) in lower(t.body)) = 0)
   order by m.created_at desc
   limit least(greatest(coalesce(p_limit, 51), 1), 101);
$$;

-- Not for service_role: no server code needs them, and it passes RLS.
revoke all on function public.body_text(public.messages), public.search_messages(uuid, text[], uuid, integer)
  from public, anon, service_role;
grant execute on function public.body_text(public.messages), public.search_messages(uuid, text[], uuid, integer)
  to authenticated;

-- The hub. Same functions as before, except where the text comes from.
create or replace function private.task_event_body(m public.messages, p_agent_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select '（任務改派：這件事原本交給 ＠' || coalesce(g.deleted_handle, g.handle) || '，現在由你負責，請處理並回覆結果。）' || chr(10)
     from public.task_assignments n
     join public.task_assignments o on o.message_id = n.message_id and o.reassigned_to = n.id
     join public.agents g on g.id = o.agent_id
     where m.type = 'task_request' and n.message_id = m.id and n.agent_id = p_agent_id),
    '') || private.message_text(m);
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
    from public.messages q
    cross join lateral (select private.message_text(q) as body offset 0) t
    left join public.agents a on a.id = q.sender_agent_id
   where m.sender_kind = 'human' and q.channel_id = m.channel_id and q.id = m.reply_to_id
     and q.sender_kind <> 'system';
$$;

-- Three long functions differ in one expression each. As in
-- 20261222065831_bot_join_notices, change just that, and stop if it isn't there.
do $$
declare
  e record;
  def text;
begin
  for e in select * from (values
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       '''body'', left(r.body, 600), ''truncated'', char_length(r.body) > 600',
       '''body'', left(private.message_text(r.m), 600), ''truncated'', char_length(private.message_text(r.m)) > 600'),
      ('public.hub_poll(text, bigint, integer, boolean)'::regprocedure,
       'from (select * from public.messages rm',
       'from (select rm as m, rm.* from public.messages rm'),
      ('public.hub_bot_read(text, uuid, integer)'::regprocedure,
       '''text'', r.body)',
       '''text'', private.message_text(r.m))'),
      ('public.hub_bot_read(text, uuid, integer)'::regprocedure,
       'from (select * from public.messages where',
       'from (select msg as m, msg.* from public.messages msg where'),
      ('public.hub_mcp_webhook_claim(text, integer)'::regprocedure,
       '''text'', left(m.body, 280), ''truncated'', char_length(m.body) > 280',
       '''text'', left(private.message_text(m), 280), ''truncated'', char_length(private.message_text(m)) > 280'))
    as t (fn, was, now_) loop
    def := pg_get_functiondef(e.fn);
    if length(def) - length(replace(def, e.was, '')) <> length(e.was) then
      raise exception '% has changed: cannot make it read encrypted messages', e.fn;
    end if;
    execute replace(def, e.was, e.now_);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. For the project's owner, in the SQL editor. No key is ever an argument or a
--    result: those would end up in saved queries and logs.
-- ---------------------------------------------------------------------------
-- A new key, not in use yet: first save a copy of it from Vault.
create function private.message_key_new()
returns table (key_id uuid, vault_name text, fingerprint text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  kid uuid := gen_random_uuid();
  k text := encode(extensions.gen_random_bytes(32), 'hex');
  sid uuid;
begin
  sid := vault.create_secret(k, 'botdle_message_key_' || kid, 'Botdle: decrypts message text. Keep a copy outside Supabase.');
  return query
    insert into private.message_keys (id, secret_id, fingerprint)
    values (kid, sid, left(encode(extensions.digest(k, 'sha256'), 'hex'), 16))
    returning id, 'botdle_message_key_' || id, fingerprint;
end;
$$;

-- From now on, encrypt with this key. Also how to rotate: use a new one, then
-- messages_seal() until it returns 0, then message_key_drop() the old one.
create function private.message_key_use(p_key uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.message_open_strict(private.message_seal('ok', p_key), p_key) is distinct from 'ok' then
    raise exception 'message key % does not work', p_key;
  end if;
  update private.message_keys set active = false where active and id <> p_key;
  update private.message_keys set active = true where id = p_key;
end;
$$;

-- New messages are plain text again. Encrypted ones stay readable.
create function private.message_key_stop()
returns void
language sql
security definer
set search_path = ''
as $$
  update private.message_keys set active = false where active;
$$;

-- Encrypts older messages with the active key, those of older keys too. Returns
-- how many it did; run it until it returns 0. Stops at a message it can't read.
create function private.messages_seal(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid;
  n integer;
begin
  select id into k from private.message_keys where active;
  if k is null then
    raise exception 'no message key is in use' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages
     where (body_key is null and body <> '') or body_key <> k
     order by created_at limit p_limit for update
  )
  update public.messages m
     set body_enc = private.message_seal(
           case when m.body_key is null then m.body else private.message_open_strict(m.body_enc, m.body_key) end, k),
         body_key = k, body = ''
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The way back: writes the text into body again. Only with no key in use.
create function private.messages_unseal(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if exists (select 1 from private.message_keys where active) then
    raise exception 'first select private.message_key_stop()' using errcode = '55000';
  end if;
  with todo as (
    select id from public.messages where body_key is not null order by created_at limit p_limit for update
  )
  update public.messages m
     set body = private.message_open_strict(m.body_enc, m.body_key), body_enc = null, body_key = null
    from todo where m.id = todo.id;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Failure texts from before (see drop_error_text). They are gone after this.
create function private.error_texts_clear()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  alter table public.message_state_log disable trigger message_state_log_append_only;
  update public.message_state_log set detail = detail - 'message' where detail ? 'message';
  get diagnostics n = row_count;
  alter table public.message_state_log enable trigger message_state_log_append_only;
  update public.delivery_events set last_error = null where last_error is not null;
  update public.connectors set last_error = null where last_error is not null;
  return n;
end;
$$;

-- After a restore into a project whose Vault can't read the old secret: save the
-- copy of the key as a new secret in the dashboard (Vault), then name it here.
-- False when that is another key; nothing is changed then.
create function private.message_key_relink(p_key uuid, p_vault_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
  copy text;
begin
  select id into sid from vault.secrets where name = p_vault_name;
  select btrim(decrypted_secret, E' \t\r\n') into copy from vault.decrypted_secrets where id = sid;
  if not exists (select 1 from private.message_keys
                 where id = p_key and fingerprint = left(encode(extensions.digest(copy, 'sha256'), 'hex'), 16)) then
    return false;
  end if;
  perform vault.update_secret(sid, copy); -- without the line break of a pasted copy
  update private.message_keys set secret_id = sid where id = p_key;
  return true;
end;
$$;

-- Deletes an old key for good, from Vault too. Refused while a message needs it.
create function private.message_key_drop(p_key uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if exists (select 1 from private.message_keys where id = p_key and active)
     or exists (select 1 from public.messages where body_key = p_key) then
    raise exception 'message key % is still needed', p_key using errcode = '55000';
  end if;
  delete from private.message_keys where id = p_key returning secret_id into sid;
  delete from vault.secrets where id = sid;
end;
$$;

create function private.message_encryption_status()
returns table (key_id uuid, fingerprint text, active boolean, readable boolean, messages bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.fingerprint, k.active, private.message_key_secret(k.id) is not null,
         (select count(*) from public.messages m where m.body_key = k.id)
    from private.message_keys k
  union all
  select null, '(plain text)', null, null, (select count(*) from public.messages m where m.body_key is null and m.body <> '');
$$;

revoke all on function
  private.message_key_new(), private.message_key_use(uuid), private.message_key_stop(), private.messages_seal(integer),
  private.messages_unseal(integer), private.error_texts_clear(), private.message_key_relink(uuid, text),
  private.message_key_drop(uuid), private.message_encryption_status()
from public, anon, authenticated, service_role;
