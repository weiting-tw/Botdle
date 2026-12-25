-- Files may be in Cloudflare R2 instead of Supabase Storage (docs/files-r2.md).
--
-- storage.objects knows only what is in Supabase Storage. For files in R2,
-- private.files says the same: that the file is there, its type, size and age.
-- The api and mcp functions write it, from what R2 itself answers after an
-- upload. No row: the file is in Supabase Storage, as before. So nothing
-- changes until the functions have the R2 settings.
--
-- Path, checks and who may read are the same for both. New here:
--   * private.file_stored   is a file there, and what is it (either place)
--   * hub_file_*            what the functions write and ask about files in R2
--   * private.files_move()  copies files between the two places, for the owner

create table private.files (
  bucket text not null check (bucket in ('attachments', 'bot-icons')),
  path text not null,
  mime text not null,
  size bigint not null check (size > 0),
  created_at timestamptz not null default now(),
  -- When R2 was seen to have it, with this type and size. Null: an upload was allowed, no more.
  stored_at timestamptz,
  -- 'supabase': moved back. The copy in R2 is still there, and is deleted with the file.
  read_from text not null default 'r2' check (read_from in ('r2', 'supabase')),
  -- Of a file that was moved: its hash, the same in both places at that time.
  sha256 text,
  checked_at timestamptz,
  primary key (bucket, path)
);
create index files_age on private.files (created_at);
alter table private.files enable row level security;
revoke all on private.files from public, anon, authenticated;
grant select, insert, update, delete on private.files to service_role;

-- What went wrong with a file while moving. It is left out until files_move is called again.
create table private.files_problems (
  bucket text not null,
  path text not null,
  problem text not null,
  at timestamptz not null default now(),
  primary key (bucket, path)
);
alter table private.files_problems enable row level security;
revoke all on private.files_problems from public, anon, authenticated;
grant select, insert, update, delete on private.files_problems to service_role;

-- ---------------------------------------------------------------------------
-- 1. Is the file there
-- ---------------------------------------------------------------------------
-- One row with the type and size the storage recorded, or none.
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
    where o.bucket_id = p_bucket and o.name = p_path)
  limit 1;
$$;
revoke all on function private.file_stored(text, text) from public, anon, authenticated;
grant execute on function private.file_stored(text, text) to service_role;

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

-- As in 20261224150936_bot_icons, but asks private.file_stored.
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
  return jsonb_build_object('agent_id', a.id, 'icon', p_path, 'old', nullif(old, p_path));
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. For the api and mcp functions
-- ---------------------------------------------------------------------------
-- An upload to R2 is about to be allowed. A path is made for one upload, so a second row is an error.
create function public.hub_file_new(p_bucket text, p_path text, p_mime text, p_size bigint)
returns void
language sql
set search_path = ''
as $$
  insert into private.files (bucket, path, mime, size) values (p_bucket, p_path, p_mime, p_size);
$$;

-- Of these paths, the uploads that were allowed and not yet seen in R2: [{path, mime, size}].
create function public.hub_files_waiting(p_bucket text, p_paths text[])
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('path', f.path, 'mime', f.mime, 'size', f.size)), '[]'::jsonb)
  from private.files f
  where f.bucket = p_bucket and f.path = any (p_paths[1:10]) and f.stored_at is null;
$$;

-- R2 has the file, with the type and size that were allowed.
create function public.hub_file_arrived(p_bucket text, p_path text)
returns void
language sql
set search_path = ''
as $$
  update private.files set stored_at = now() where bucket = p_bucket and path = p_path and stored_at is null;
$$;

-- Of these paths, those to read from R2.
create function public.hub_files_in_r2(p_bucket text, p_paths text[])
returns jsonb
language sql
stable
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
      order by f.created_at
      limit 500
    ) o);
end;
$$;

-- These files are deleted from R2.
create function public.hub_files_gone(p_bucket text, p_paths text[])
returns void
language sql
set search_path = ''
as $$
  delete from private.files where bucket = p_bucket and path = any (p_paths);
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
-- 3. Moving files from one place to the other
-- ---------------------------------------------------------------------------
-- What is left to move, oldest first.
create function private.files_left(p_to text)
returns table (bucket text, path text, mime text, size bigint, created_at timestamptz, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.*, (select a->>'name' from public.messages m, jsonb_array_elements(m.attachments) a
               where l.bucket = 'attachments' and m.channel_id::text = split_part(l.path, '/', 2) and a->>'path' = l.path limit 1)
  from (
    select o.bucket_id, o.name, o.metadata->>'mimetype', (o.metadata->>'size')::bigint, o.created_at
    from storage.objects o left join private.files f on f.bucket = o.bucket_id and f.path = o.name
    where p_to = 'r2' and o.bucket_id in ('attachments', 'bot-icons')
      and (f.path is null or f.stored_at is null or f.read_from = 'supabase')
    union all
    select f.bucket, f.path, f.mime, f.size, f.created_at from private.files f
    where p_to = 'supabase' and f.stored_at is not null and f.read_from = 'r2'
  ) l (bucket, path, mime, size, created_at)
  order by l.created_at;
$$;

-- The next file for the api function, or null. The row is there before the copy is, so that
-- the hourly clean-up finds the copy if the file is deleted in the middle of this.
create function public.hub_file_move_next(p_key text, p_to text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  n record;
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_attachment_sweep_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  if coalesce(p_to, '') not in ('r2', 'supabase') then
    raise exception 'to must be r2 or supabase' using errcode = '22023';
  end if;
  select l.* into n from private.files_left(p_to) l
  where not exists (select 1 from private.files_problems x where x.bucket = l.bucket and x.path = l.path)
  limit 1;
  if n.path is null then
    return null;
  end if;
  if p_to = 'r2' then
    insert into private.files (bucket, path, mime, size, created_at) values (n.bucket, n.path, n.mime, n.size, n.created_at)
    on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size;
  end if;
  return to_jsonb(n);
end;
$$;

-- Both places have the file, with this hash: from now on it is read from p_to. False when it was deleted meanwhile.
create function public.hub_file_moved(p_bucket text, p_path text, p_to text, p_sha256 text)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  update private.files set read_from = p_to, stored_at = coalesce(stored_at, now()), sha256 = p_sha256, checked_at = now()
  where bucket = p_bucket and path = p_path;
  return found;
end;
$$;

create function public.hub_file_problem(p_bucket text, p_path text, p_problem text)
returns void
language sql
set search_path = ''
as $$
  insert into private.files_problems (bucket, path, problem) values (p_bucket, p_path, left(p_problem, 300))
  on conflict (bucket, path) do update set problem = excluded.problem, at = now();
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

-- For the owner, in the SQL editor: select private.files_move('r2'), or 'supabase' for the way back, or null to stop.
-- Copies, never deletes. Safe to call again at any time: what is done stays done, what failed is tried again.
create function private.files_move(p_to text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_to is not null and p_to not in ('r2', 'supabase') then
    raise exception 'say r2, supabase, or null to stop' using errcode = '22023';
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'botdle-files-move';
  if p_to is null then
    return 'stopped';
  end if;
  delete from private.files_problems;
  perform cron.schedule('botdle-files-move', '* * * * *', format('select private.files_move_step(%L)', p_to));
  return format('%s files to move, a round every minute; see select * from private.files_report()',
    (select count(*) from private.files_left(p_to)));
end;
$$;

-- How it stands. Moved: the copy was read back and has the same size and hash.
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
  select 'read from R2', count(*), coalesce(sum(f.size), 0), null
    from private.files f where f.stored_at is not null and f.read_from = 'r2'
  union all
  select 'moved, same size and hash in both', count(*), coalesce(sum(f.size), 0), 'last ' || max(f.checked_at)
    from private.files f where f.sha256 is not null
  union all
  select 'not in R2 yet', count(*), coalesce(sum(l.size), 0), null from private.files_left('r2') l
  union all
  select 'only in R2', count(*), coalesce(sum(f.size), 0), null
    from private.files f where f.stored_at is not null
     and not exists (select 1 from storage.objects o where o.bucket_id = f.bucket and o.name = f.path)
  union all
  select 'moving now', count(*), 0, max(j.command) from cron.job j where j.jobname = 'botdle-files-move'
  union all
  select 'problem', 1, 0, x.bucket || '/' || x.path || ': ' || x.problem from private.files_problems x;
$$;

-- ---------------------------------------------------------------------------
-- 4. Grants
-- ---------------------------------------------------------------------------
revoke all on function public.hub_file_new(text, text, text, bigint), public.hub_files_waiting(text, text[]),
  public.hub_file_arrived(text, text), public.hub_files_in_r2(text, text[]), public.hub_file_orphans(text),
  public.hub_files_gone(text, text[]), public.hub_file_move_next(text, text), public.hub_file_moved(text, text, text, text),
  public.hub_file_problem(text, text, text), public.icon_files_for_me(text[]) from public, anon, authenticated;
grant execute on function public.hub_file_new(text, text, text, bigint), public.hub_files_waiting(text, text[]),
  public.hub_file_arrived(text, text), public.hub_files_in_r2(text, text[]), public.hub_file_orphans(text),
  public.hub_files_gone(text, text[]), public.hub_file_move_next(text, text), public.hub_file_moved(text, text, text, text),
  public.hub_file_problem(text, text, text) to service_role;
grant execute on function public.icon_files_for_me(text[]) to authenticated;
revoke all on function private.files_left(text), private.files_move_step(text), private.files_move(text), private.files_report()
  from public, anon, authenticated;
grant execute on function private.files_left(text) to service_role;
