-- Files can be encrypted by Botdle and kept in Cloudflare R2 (docs/files-r2.md).
--
-- As with messages (20261223180000_message_encryption) this turns nothing on:
-- files go to Supabase Storage in the clear, as before, until the owner puts a key
-- in use with private.file_key_use(). From then on every new file is encrypted by
-- the api or mcp function and put in R2, and refused when that is not possible.
--
--   Keys      private.file_keys, the keys themselves in Vault: not where the files
--             are, so access to R2 alone shows only ciphertext. Each workspace has
--             its own key, made from the one in use and the workspace's id, and each
--             file its own, made from that (functions/_shared/seal.ts). The functions
--             get a workspace's key for one file at a time, never the key in Vault.
--   Files     storage.objects knows only Supabase Storage. For files in R2
--             private.files says the same: that the file is there, type, size, age.
--             No row: the file is in Supabase Storage.
--   Rules     path, checks and who may read are the same for both places.
--   Moving    private.files_move() copies files between the places, for the owner.

-- ---------------------------------------------------------------------------
-- 1. Keys, as for messages
-- ---------------------------------------------------------------------------
create table private.file_keys (
  id uuid primary key default gen_random_uuid(),
  -- The Vault secret with the key. It can be another one after a restore.
  secret_id uuid not null unique,
  -- Tells whether a saved copy is this key, without telling the key.
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{16}$'),
  -- New files are encrypted with the active key. The others only decrypt.
  active boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index file_keys_one_active_idx on private.file_keys (active) where active;
alter table private.file_keys enable row level security;
revoke all on private.file_keys from public, anon, authenticated, service_role;

-- When new files were encrypted, whichever key was in use: until is null while they are. No file that was
-- stored in the clear in such a time is taken.
create table private.files_encrypted (
  since timestamptz not null default now(),
  until timestamptz check (until >= since)
);
create unique index files_encrypted_one_open_idx on private.files_encrypted ((true)) where until is null;
alter table private.files_encrypted enable row level security;
revoke all on private.files_encrypted from public, anon, authenticated, service_role;

create table private.files (
  bucket text not null check (bucket in ('attachments', 'bot-icons')),
  path text not null,
  mime text not null,
  size bigint not null check (size > 0), -- before encryption
  key_id uuid not null references private.file_keys (id) on delete restrict,
  created_at timestamptz not null default now(),
  -- When R2 had it, whole and of the size and type that were allowed. Null: an upload was allowed, no more.
  stored_at timestamptz,
  -- 'supabase': moved back. The copy in R2 is still there, and is deleted with the file.
  read_from text not null default 'r2' check (read_from in ('r2', 'supabase')),
  -- Of a file that was moved: the hash of the file as people get it, the same in both places at that time.
  sha256 text,
  checked_at timestamptz,
  -- When a round of moving took this file, and that round's claim on it. Emptied when it is done with the file,
  -- also with deleting the copy that was replaced.
  moving_at timestamptz,
  moving uuid,
  stopped integer not null default 0, -- how many rounds in a row were stopped at it
  primary key (bucket, path)
);
create index files_created_at_idx on private.files (created_at);
create index files_key_id_idx on private.files (key_id);
alter table private.files enable row level security;
revoke all on private.files from public, anon, authenticated, service_role;

-- What went wrong with a file while moving. It is left out until files_move is called again.
create table private.files_problems (
  bucket text not null,
  path text not null,
  problem text not null,
  at timestamptz not null default now(),
  primary key (bucket, path)
);
alter table private.files_problems enable row level security;
revoke all on private.files_problems from public, anon, authenticated, service_role;

-- The key itself, checked against its fingerprint; null when Vault can't give it.
-- One secret at a time: after a restore, reading another one of the view's rows can fail.
create function private.file_key_secret(p_key uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k private.file_keys;
  s text;
begin
  select * into k from private.file_keys where id = p_key;
  select v.decrypted_secret into s from vault.decrypted_secrets v where v.id = k.secret_id;
  if left(encode(extensions.digest(s, 'sha256'), 'hex'), 16) = k.fingerprint then
    return s;
  end if;
  return null;
exception when others then
  return null;
end;
$$;

-- A workspace's own key under this one, in hex. Raises when the key can't be had.
create function private.file_key_of(p_key uuid, p_workspace_id text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k text := private.file_key_secret(p_key);
begin
  if k is null then
    raise exception 'files_key: file key % is missing or is not the right one', p_key using errcode = '55000';
  end if;
  return encode(extensions.hmac(convert_to('botdle workspace files 1:' || p_workspace_id, 'UTF8'), decode(k, 'hex'), 'sha256'), 'hex');
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Is the file there
-- ---------------------------------------------------------------------------
-- One row with type and size, or none. A file that was put in Supabase Storage while new files
-- were encrypted does not count.
create function private.file_stored(p_bucket text, p_path text)
returns table (mime text, size bigint)
language sql
stable
security definer
set search_path = ''
as $$
  (select f.mime, f.size from private.files f
    where f.bucket = p_bucket and f.path = p_path and f.stored_at is not null)
  union all
  (select o.metadata->>'mimetype', (o.metadata->>'size')::bigint from storage.objects o
    where o.bucket_id = p_bucket and o.name = p_path
      and not exists (select 1 from private.files_encrypted e where o.created_at >= e.since and (e.until is null or o.created_at < e.until)))
  limit 1;
$$;

-- As in 20261222054639_general_files, but asks private.file_stored.
create or replace function private.attachments_check(p_workspace_id uuid, p_channel_id uuid, p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a jsonb;
  p text;
  nm text;
  obj_mime text;
  obj_size bigint;
  lim bigint;
  ws_prefix text := p_workspace_id || '/';
  ch_prefix text := p_workspace_id || '/' || p_channel_id || '/';
  result jsonb := '[]'::jsonb;
begin
  if p_items is null or p_items = 'null'::jsonb then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'attachments must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 10 then
    raise exception 'at most 10 attachments per message' using errcode = '22023';
  end if;
  for a in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(a) <> 'object' or jsonb_typeof(a->'path') is distinct from 'string' then
      raise exception 'each attachment needs a path (from the upload slot)' using errcode = '22023';
    end if;
    p := a->>'path';
    if left(p, length(ws_prefix)) <> ws_prefix then
      raise exception 'attachment % is not from this workspace', p using errcode = '42501';
    end if;
    if left(p, length(ch_prefix)) <> ch_prefix then
      raise exception 'attachment % was uploaded for another channel', p using errcode = '42501';
    end if;
    if p !~ ('^' || ch_prefix || '[0-9a-f-]{36}-[a-z0-9._-]{1,60}$') then
      raise exception 'attachment path % was not made by the upload slot', p using errcode = '22023';
    end if;

    select f.mime, f.size into obj_mime, obj_size from private.file_stored('attachments', p) f;
    if obj_size is null then
      raise exception 'attachment % was not uploaded (or the upload did not finish)', p using errcode = 'P0002';
    end if;
    obj_mime := lower(trim(split_part(coalesce(obj_mime, ''), ';', 1)));
    lim := private.attachment_max_size(obj_mime);
    if lim is null then
      raise exception 'attachment % has type "%", which is not allowed', p, obj_mime using errcode = '22023';
    end if;
    if obj_size > lim then
      raise exception 'attachment % is % bytes, over the % MB limit for %', p, obj_size, lim / 1048576, obj_mime
        using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(a->'mime'), 'null') <> 'null' and lower(a->>'mime') <> obj_mime then
      raise exception 'attachment % was uploaded as %, not %', p, obj_mime, a->>'mime' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(a->'size'), 'null') <> 'null'
       and (jsonb_typeof(a->'size') <> 'number' or (a->>'size')::numeric <> obj_size) then
      raise exception 'attachment % is % bytes, not %', p, obj_size, a->>'size' using errcode = '22023';
    end if;

    nm := private.attachment_name(case when jsonb_typeof(a->'name') = 'string' then a->>'name' end);
    if nm = '' then
      nm := substr(p, length(ch_prefix) + 38);
    end if;
    if private.attachment_blocked(nm) then
      raise exception 'programs and installers (.%) are not allowed', private.attachment_ext(nm) using errcode = '22023';
    end if;
    result := result || jsonb_build_array(jsonb_build_object('path', p, 'name', nm, 'mime', obj_mime, 'size', obj_size));
  end loop;
  return result;
end;
$$;

-- A picture as the page is told of it: "r2/" before the path when the hub has to be asked for a link.
create function private.icon_place(p_path text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (select 1 from private.files f where f.bucket = 'bot-icons' and f.path = p_path
                             and f.stored_at is not null and f.read_from = 'r2') then 'r2/' else '' end || p_path;
$$;

-- As in 20261224150936_bot_icons, but with private.file_stored and private.icon_place.
create or replace function public.hub_set_icon(p_user_id uuid, p_agent_id uuid, p_path text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents := private.icon_agent(p_user_id, p_agent_id);
  old text;
begin
  select i.path into old from private.bot_icons i where i.agent_id = a.id;
  if p_path is null then
    delete from private.bot_icons where agent_id = a.id;
  else
    if not private.icon_allowed(a.id) then
      raise exception 'plan_icon: the plan of this bot''s owner has no pictures of their own for bots' using errcode = '42501';
    end if;
    if split_part(p_path, '/', 1) <> a.workspace_id::text
       or not exists (select 1 from private.file_stored('bot-icons', p_path)) then
      raise exception 'the picture was not uploaded' using errcode = 'P0002';
    end if;
    insert into private.bot_icons (agent_id, path) values (a.id, p_path)
    on conflict (agent_id) do update set path = excluded.path;
  end if;
  if p_path is not null or old is not null then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      case when p_path is null then 'agent.icon_removed' else 'agent.icon_changed' end, 'agent', a.id::text, '{}'::jsonb);
  end if;
  return jsonb_build_object('agent_id', a.id, 'icon', private.icon_place(p_path), 'old', nullif(old, p_path));
end;
$$;

create or replace function public.icon(public.agents)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return (select private.icon_place(private.icon_shown(a.id)) from public.agents a where a.id = $1.id);
end;
$$;

-- Of these pictures, those the signed-in person may see now: the rule of the Storage policy bot_icons_read.
create function public.icon_files_for_me(p_paths text[])
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(p), '{}') from unnest(p_paths[1:100]) p where private.icon_readable(p);
$$;

-- ---------------------------------------------------------------------------
-- 3. For the api and mcp functions. Definer, as service_role has no right on the
--    tables: it gets one file at a time, and never a key of Vault's
-- ---------------------------------------------------------------------------
-- A new file is about to be taken. True: it goes to R2, encrypted. False: no key is in use, it goes
-- to Supabase Storage as before. Raises when the key in use can't be had. A path is made for one
-- upload, so a second row is an error.
create function public.hub_file_new(p_bucket text, p_path text, p_mime text, p_size bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  k uuid;
begin
  select id into k from private.file_keys where active;
  if k is null then
    return false;
  end if;
  perform private.file_key_of(k, split_part(p_path, '/', 1));
  insert into private.files (bucket, path, mime, size, key_id) values (p_bucket, p_path, p_mime, p_size, k);
  return true;
end;
$$;

-- A file's name in R2: its path without the name its sender gave it (<uuid>-<name>), which can say what is inside.
create function private.file_object(p_key uuid, p_bucket text, p_path text)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_key || '/' || p_bucket || '/' || regexp_replace(p_path, '([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})-[^/]*$', '\1');
$$;

create function private.file_sealed(p_bucket text, p_path text, p_mime text, p_size bigint, p_key uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('object', private.file_object(p_key, p_bucket, p_path), 'mime', p_mime, 'size', p_size,
                            'key', private.file_key_of(p_key, split_part(p_path, '/', 1)));
$$;

-- One file in R2: its name there, type, size and its workspace's key. p_new: an upload that was allowed
-- and has not come yet; otherwise a file to read. Null when there is none. Who may have it was checked
-- when the link was made.
create function public.hub_file(p_bucket text, p_path text, p_new boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.file_sealed(f.bucket, f.path, f.mime, f.size, f.key_id) from private.files f
  where f.bucket = p_bucket and f.path = p_path
    and case when p_new then f.stored_at is null else f.stored_at is not null and f.read_from = 'r2' end;
$$;

create function public.hub_file_arrived(p_bucket text, p_path text)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.files set stored_at = now() where bucket = p_bucket and path = p_path and stored_at is null;
$$;

-- Of these paths, those to read from R2.
create function public.hub_files_in_r2(p_bucket text, p_paths text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(f.path), '[]'::jsonb) from private.files f
  where f.bucket = p_bucket and f.path = any (p_paths) and f.stored_at is not null and f.read_from = 'r2';
$$;

-- Files in R2 that nothing uses any more, as hub_attachment_orphans and hub_icon_orphans
-- say it for Supabase Storage: [{bucket, path}]. A row that never got its file is among them.
create function public.hub_file_orphans(p_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_attachment_sweep_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket, 'path', o.path)), '[]'::jsonb)
    from (
      select f.bucket, f.path from private.files f
      where case f.bucket
        when 'attachments' then f.created_at < now() - interval '24 hours'
          and not exists (select 1 from public.messages m, jsonb_array_elements(m.attachments) a
                          where a->>'path' = f.path)
        else f.created_at < now() - interval '1 hour'
          and not exists (select 1 from private.bot_icons i join public.agents a on a.id = i.agent_id
                          where i.path = f.path and a.deleted_at is null)
        end
        -- Of a workspace that was deleted: at once. One that has not come yet: when nothing can come any more. A link
        -- to upload is good for 2 hours; without the row, a file that comes later would stay in R2 and nobody would know.
        or (f.stored_at is not null or f.created_at < now() - interval '3 hours')
          and not exists (select 1 from public.workspaces w where w.id::text = split_part(f.path, '/', 1))
      order by f.created_at
      limit 500
    ) o);
end;
$$;

-- Every name these files can have in R2: while a key is changed there can be two.
create function public.hub_file_objects(p_bucket text, p_paths text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(private.file_object(k.id, f.bucket, f.path)), '[]'::jsonb)
  from private.files f cross join private.file_keys k
  where f.bucket = p_bucket and f.path = any (p_paths);
$$;

-- They are deleted from R2.
create function public.hub_files_gone(p_bucket text, p_paths text[])
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.files where bucket = p_bucket and path = any (p_paths);
$$;

-- ---------------------------------------------------------------------------
-- 4. Moving files from one place to the other
-- ---------------------------------------------------------------------------
-- What is left to move, oldest first. key_id: it is in R2 under this key now.
create function private.files_left(p_to text)
returns table (bucket text, path text, mime text, size bigint, created_at timestamptz, key_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select l.* from (
    select o.bucket_id, o.name, o.metadata->>'mimetype', (o.metadata->>'size')::bigint, o.created_at, null::uuid
    from storage.objects o left join private.files f on f.bucket = o.bucket_id and f.path = o.name
    where p_to = 'r2' and o.bucket_id in ('attachments', 'bot-icons')
      and (f.path is null or f.stored_at is null or f.read_from = 'supabase')
    union all
    select f.bucket, f.path, f.mime, f.size, f.created_at, f.key_id from private.files f
    where f.stored_at is not null and f.read_from = 'r2'
      and case p_to when 'supabase' then true when 'r2' then f.key_id <> (select k.id from private.file_keys k where k.active) end
  ) l (bucket, path, mime, size, created_at, key_id)
  order by l.created_at;
$$;

-- The next file for the api function, or null. The row is there before the copy is, so that
-- the hourly clean-up finds the copy if the file is deleted in the middle of this.
--   was: it is read from R2; else from Supabase Storage. into: its name and key in R2, or null for the way back.
--   old: the copy that this one replaces. sha256: the original is still in Supabase Storage, and must have this hash;
--   nothing in R2 is needed then, and no key.
-- A file that can't be made ready is named in the report, and the next one is taken.
create function public.hub_file_move_next(p_key text, p_to text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n record;
  k uuid;
  claim uuid;
  f private.files;
  here boolean;
  bad integer := 0;
  began timestamptz := clock_timestamp();
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_attachment_sweep_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  perform private.files_move_check(p_to);
  -- A round can take longer than the minute until the next one. One file at a time in all: two of 50 MB are
  -- more than a function has memory for. A function is stopped after 400 seconds at the latest.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('botdle-files-move'));
  if exists (select 1 from private.files m where m.moving_at > now() - interval '7 minutes') then
    return null;
  end if;
  if p_to = 'r2' then
    select id into k from private.file_keys where active;
  end if;
  loop
    select l.*, trim(split_part(lower(l.mime), ';', 1)) as type into n from private.files_left(p_to) l
    where not exists (select 1 from private.files_problems x where x.bucket = l.bucket and x.path = l.path)
    -- Those that a round was stopped at come last, and take turns: they must not keep the others waiting.
    order by (select m.moving_at from private.files m where m.bucket = l.bucket and m.path = l.path) nulls first, l.created_at
    limit 1;
    -- Not too many bad ones at once: past the time limit of a call none of them would be on record.
    if n.path is null or bad >= 100 or (bad > 0 and clock_timestamp() > began + interval '3 seconds') then
      return null;
    end if;
    begin
      if k is not null then
        insert into private.files (bucket, path, mime, size, created_at, key_id) values (n.bucket, n.path, n.type, n.size, n.created_at, k)
        on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size;
      end if;
      claim := gen_random_uuid();
      update private.files m set moving_at = now(), moving = claim, stopped = case when m.moving_at is null then 0 else m.stopped + 1 end
      where m.bucket = n.bucket and m.path = n.path returning * into f;
      if f.stopped >= 3 then
        raise exception 'the function was stopped % times while it moved this file', f.stopped;
      end if;
      here := p_to = 'supabase' and f.sha256 is not null
              and exists (select 1 from storage.objects o where o.bucket_id = n.bucket and o.name = n.path);
      return jsonb_build_object('bucket', n.bucket, 'path', n.path, 'mime', n.type, 'size', n.size, 'claim', claim,
        'was', case when n.key_id is not null and not here then private.file_sealed(n.bucket, n.path, n.type, n.size, n.key_id) end,
        'into', case when k is not null then private.file_sealed(n.bucket, n.path, n.type, n.size, k) end,
        'old', case when k is not null and f.stored_at is not null and f.key_id <> k then private.file_object(f.key_id, n.bucket, n.path) end,
        'sha256', case when here then f.sha256 end);
    exception when others then
      bad := bad + 1;
      update private.files m set moving_at = null, moving = null, stopped = 0 where m.bucket = n.bucket and m.path = n.path;
      insert into private.files_problems (bucket, path, problem) values (n.bucket, n.path, left(sqlerrm, 300))
      on conflict (bucket, path) do update set problem = excluded.problem, at = now();
    end;
  end loop;
end;
$$;

-- Both places have the file, with this hash: from now on it is read from p_to. p_object: its name in R2,
-- which says the key. The claim stays until hub_file_move_end.
--   moved; gone: the file was deleted meanwhile; taken: the claim is another round's now, and nothing is changed.
create function public.hub_file_moved(p_bucket text, p_path text, p_claim uuid, p_to text, p_sha256 text, p_object text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.files set read_from = p_to, stored_at = coalesce(stored_at, now()), sha256 = p_sha256, checked_at = now(),
         key_id = coalesce(split_part(p_object, '/', 1)::uuid, key_id)
  where bucket = p_bucket and path = p_path and moving = p_claim;
  if found then
    return 'moved';
  end if;
  return case when exists (select 1 from private.files where bucket = p_bucket and path = p_path) then 'taken' else 'gone' end;
end;
$$;

-- The round is done with this file, also with deleting what it replaced. p_problem: what went wrong, or null.
create function public.hub_file_move_end(p_bucket text, p_path text, p_claim uuid, p_problem text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.files set moving_at = null, moving = null, stopped = 0 where bucket = p_bucket and path = p_path and moving = p_claim;
  if found and p_problem is not null then
    insert into private.files_problems (bucket, path, problem) values (p_bucket, p_path, left(p_problem, 300))
    on conflict (bucket, path) do update set problem = excluded.problem, at = now();
  end if;
end;
$$;

-- Into R2 only with a key in use, out of it only without: otherwise one undoes the other.
create function private.files_move_check(p_to text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k uuid;
begin
  if p_to is null or p_to not in ('r2', 'supabase') then
    raise exception 'say r2, supabase, or null to stop' using errcode = '22023';
  end if;
  select id into k from private.file_keys where active;
  if p_to = 'r2' then
    if k is null then
      raise exception 'no file key is in use: first select private.file_key_use(...)' using errcode = '55000';
    end if;
    perform private.file_key_of(k, '');
  elsif k is not null then
    raise exception 'first select private.file_key_stop()' using errcode = '55000';
  end if;
end;
$$;

-- One round, every minute while there is something left: the api function moves files for up to 40 seconds.
create function private.files_move_step(p_to text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_url text;
  sweep_key text;
begin
  if not exists (select 1 from private.files_left(p_to) l
                 where not exists (select 1 from private.files_problems x where x.bucket = l.bucket and x.path = l.path)) then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'botdle-files-move';
    return null;
  end if;
  select s.decrypted_secret into api_url from vault.decrypted_secrets s where s.name = 'botdle_api_url';
  select s.decrypted_secret into sweep_key from vault.decrypted_secrets s where s.name = 'botdle_attachment_sweep_key';
  if api_url is null then
    raise exception 'moving files is not set up: add the Vault secret botdle_api_url';
  end if;
  return net.http_post(
    url := api_url || '/internal/files/move', body := jsonb_build_object('to', p_to),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || sweep_key),
    timeout_milliseconds := 60000);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. For the project's owner, in the SQL editor. No key is ever an argument or a
--    result: those would end up in saved queries and logs.
-- ---------------------------------------------------------------------------
-- A new key, not in use yet: first save a copy of it from Vault.
create function private.file_key_new()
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
  sid := vault.create_secret(k, 'botdle_file_key_' || kid, 'Botdle: decrypts files. Keep a copy outside Supabase and outside Cloudflare.');
  return query
    insert into private.file_keys (id, secret_id, fingerprint)
    values (kid, sid, left(encode(extensions.digest(k, 'sha256'), 'hex'), 16))
    returning id, 'botdle_file_key_' || id, fingerprint;
end;
$$;

-- From now on new files are encrypted with this key and go to R2. Also how to change the key:
-- use a new one, then files_move('r2'), then file_key_drop() the old one.
create function private.file_key_use(p_key uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.file_key_of(p_key, '');
  update private.file_keys set active = false where active and id <> p_key;
  update private.file_keys set active = true where id = p_key and not active;
  -- Another key does not start this anew.
  insert into private.files_encrypted (since) select now() where not exists (select 1 from private.files_encrypted where until is null);
end;
$$;

-- New files go to Supabase Storage in the clear again. Encrypted ones stay readable.
create function private.file_key_stop()
returns void
language sql
security definer
set search_path = ''
as $$
  update private.file_keys set active = false where active;
  update private.files_encrypted set until = now() where until is null;
$$;

-- After a restore into a project whose Vault can't read the old secret: save the
-- copy of the key as a new secret in the dashboard (Vault), then name it here.
-- False when that is another key; nothing is changed then.
create function private.file_key_relink(p_key uuid, p_vault_name text)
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
  if not exists (select 1 from private.file_keys
                 where id = p_key and fingerprint = left(encode(extensions.digest(copy, 'sha256'), 'hex'), 16)) then
    return false;
  end if;
  perform vault.update_secret(sid, copy); -- without the line break of a pasted copy
  update private.file_keys set secret_id = sid where id = p_key;
  return true;
end;
$$;

-- Deletes an old key for good, from Vault too. Refused while a file needs it.
create function private.file_key_drop(p_key uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if exists (select 1 from private.file_keys where id = p_key and active)
     or exists (select 1 from private.files where key_id = p_key) then
    raise exception 'file key % is still needed', p_key using errcode = '55000';
  end if;
  delete from private.file_keys where id = p_key returning secret_id into sid;
  delete from vault.secrets where id = sid;
end;
$$;

create function private.file_key_status()
returns table (key_id uuid, fingerprint text, active boolean, readable boolean, files bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.fingerprint, k.active, private.file_key_secret(k.id) is not null,
         (select count(*) from private.files f where f.key_id = k.id)
    from private.file_keys k;
$$;

-- select private.files_move('r2'), or 'supabase' for the way back, or null to stop. Copies, and never deletes
-- in Supabase Storage. Safe to call again at any time: what is done stays done, what failed is tried again.
create function private.files_move(p_to text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_to is not null then
    perform private.files_move_check(p_to);
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'botdle-files-move';
  if p_to is null then
    return 'stopped';
  end if;
  delete from private.files_problems;
  update private.files set stopped = 0 where stopped > 0;
  perform cron.schedule('botdle-files-move', '* * * * *', format('select private.files_move_step(%L)', p_to));
  return format('%s files to move, a round every minute; see select * from private.files_report()',
    (select count(*) from private.files_left(p_to)));
end;
$$;

-- How it stands. Moved: the copy was read back, decrypted, and has the same size and hash.
create function private.files_report()
returns table (what text, files bigint, bytes numeric, detail text)
language sql
stable
security definer
set search_path = ''
as $$
  select 'in Supabase Storage', count(*), coalesce(sum((o.metadata->>'size')::bigint), 0), null
    from storage.objects o where o.bucket_id in ('attachments', 'bot-icons')
  union all
  select 'read from R2, encrypted', count(*), coalesce(sum(f.size), 0), null
    from private.files f where f.stored_at is not null and f.read_from = 'r2'
  union all
  select 'moved, same size and hash', count(*), coalesce(sum(f.size), 0), 'last ' || max(f.checked_at)
    from private.files f where f.sha256 is not null
  union all
  select 'left to move to R2', count(*), coalesce(sum(l.size), 0), null from private.files_left('r2') l
  union all
  select 'only in R2', count(*), coalesce(sum(f.size), 0), null
    from private.files f where f.stored_at is not null
     and not exists (select 1 from storage.objects o where o.bucket_id = f.bucket and o.name = f.path)
  union all
  select 'moving now', count(*), 0, max(j.command) from cron.job j where j.jobname = 'botdle-files-move'
  union all
  select 'problem', 1, 0, x.bucket || '/' || x.path || ': ' || x.problem from private.files_problems x
  union all
  select 'problem', 1, 0, 'file key ' || k.id || ' is in use, and is missing or is not the right one: nothing can be moved'
    from private.file_keys k where k.active and private.file_key_secret(k.id) is null;
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
revoke all on function
  private.file_key_secret(uuid), private.file_key_of(uuid, text), private.file_stored(text, text), private.icon_place(text),
  private.file_object(uuid, text, text), private.file_sealed(text, text, text, bigint, uuid), private.files_left(text), private.files_move_check(text),
  private.files_move_step(text), private.file_key_new(), private.file_key_use(uuid), private.file_key_stop(),
  private.file_key_relink(uuid, text), private.file_key_drop(uuid), private.file_key_status(), private.files_move(text),
  private.files_report()
from public, anon, authenticated, service_role;
grant execute on function private.file_stored(text, text), private.icon_place(text) to service_role;
grant execute on function private.icon_place(text) to authenticated;
revoke all on function public.hub_file_new(text, text, text, bigint), public.hub_file(text, text, boolean),
  public.hub_file_arrived(text, text), public.hub_files_in_r2(text, text[]), public.hub_file_orphans(text),
  public.hub_file_objects(text, text[]), public.hub_files_gone(text, text[]), public.hub_file_move_next(text, text),
  public.hub_file_moved(text, text, uuid, text, text, text), public.hub_file_move_end(text, text, uuid, text),
  public.icon_files_for_me(text[]) from public, anon, authenticated;
grant execute on function public.hub_file_new(text, text, text, bigint), public.hub_file(text, text, boolean),
  public.hub_file_arrived(text, text), public.hub_files_in_r2(text, text[]), public.hub_file_orphans(text),
  public.hub_file_objects(text, text[]), public.hub_files_gone(text, text[]), public.hub_file_move_next(text, text),
  public.hub_file_moved(text, text, uuid, text, text, text), public.hub_file_move_end(text, text, uuid, text) to service_role;
revoke all on function public.icon_files_for_me(text[]) from service_role;
grant execute on function public.icon_files_for_me(text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Deleting an account (20261226115000_account_deletion)
-- ---------------------------------------------------------------------------
-- As before, but files in R2 are counted too. The hourly clean-up deletes those; files_waiting
-- says how many are left for it, and it is not done before that is 0.
create or replace function public.hub_delete_account_look(p_email text default null, p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  u uuid;
  d private.account_deletions;
begin
  if (p_email is null) = (p_user_id is null) then
    raise exception 'an address or an id' using errcode = '22023';
  end if;
  select a.id into u from auth.users a
   where a.id = p_user_id or (p_email <> '' and lower(a.email) = lower(p_email));
  select * into d from private.account_deletions x where x.user_id = coalesce(u, p_user_id);
  if u is null and d.user_id is null then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'user_id', coalesce(u, p_user_id),
    'email', (select a.email from auth.users a where a.id = u),
    'exists', u is not null,
    'state', d.state,
    'e2e', private.used_e2e(u),
    'owns', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', w.id, 'name', w.name,
               'others', (select count(*) from public.workspace_members m where m.workspace_id = w.id and m.user_id <> u),
               'messages', (select count(*) from public.messages m where m.workspace_id = w.id),
               'files', (select count(*) from (
                  select o.name from storage.objects o where o.bucket_id = 'attachments' and o.name like w.id || '/%'
                  union
                  select f.path from private.files f
                   where f.bucket = 'attachments' and f.path like w.id || '/%' and f.stored_at is not null) x))
               order by w.created_at), '[]') from public.workspaces w where w.owner_id = u),
    'member_of', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', w.id, 'name', w.name,
               'bots', (select count(*) from public.connectors c
                         where c.workspace_id = w.id and c.paired_by = u and c.status <> 'revoked'))
               order by m.created_at), '[]')
             from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
            where m.user_id = u and w.owner_id <> u),
    'messages_kept', (select count(*) from public.messages m join public.workspaces w on w.id = m.workspace_id
                       where m.sender_user_id = u and w.owner_id <> u));
end;
$$;

create or replace function public.hub_delete_account_done(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d private.account_deletions;
  waiting bigint;
begin
  select * into d from private.account_deletions x where x.user_id = p_user_id for update;
  if d.user_id is null then
    raise exception 'this account is not being deleted' using errcode = 'P0002';
  elsif exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'account_left: the account still exists' using errcode = '55000';
  elsif public.hub_delete_account_files(p_user_id) is not null then
    raise exception 'files_left: files of its workspaces are still there' using errcode = '55000';
  end if;
  -- A line that is about someone else too stays, without this person's address. The zero id is Auth's own.
  update auth.audit_log_entries e
     set payload = (case when e.payload->>'actor_id' = p_user_id::text
                         then e.payload::jsonb - 'actor_username' - 'actor_name'
                         else (e.payload::jsonb) #- '{traits,user_email}' #- '{traits,user_phone}' end)::json
   where p_user_id::text in (e.payload->>'actor_id', e.payload->'traits'->>'user_id')
     and exists (select 1 from (values (e.payload->>'actor_id'), (e.payload->'traits'->>'user_id')) o (id)
                  where o.id <> '' and o.id not in (p_user_id::text, '00000000-0000-0000-0000-000000000000'));
  delete from auth.audit_log_entries e
   where p_user_id::text in (e.payload->>'actor_id', e.payload->'traits'->>'user_id')
     and not exists (select 1 from (values (e.payload->>'actor_id'), (e.payload->'traits'->>'user_id')) o (id)
                      where o.id <> '' and o.id not in (p_user_id::text, '00000000-0000-0000-0000-000000000000'));
  select count(*) into waiting from unnest(d.workspace_ids) w (id) join private.files f on f.path like w.id || '/%'
   where not exists (select 1 from public.workspaces x where x.id = w.id);
  if waiting = 0 then
    update private.account_deletions x set state = 'done', done_at = coalesce(x.done_at, now())
     where x.user_id = p_user_id returning * into d;
  end if;
  return jsonb_build_object('user_id', d.user_id, 'state', d.state, 'done_at', d.done_at, 'files_waiting', waiting);
end;
$$;
