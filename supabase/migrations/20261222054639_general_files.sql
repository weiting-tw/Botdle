-- PDF and general files in messages, next to images and videos.
--
-- Every file is stored as one of five kinds of type. The type decides what a
-- browser would do with the file, so nothing that can run in a page keeps a
-- type that lets it:
--   * image/png, jpeg, webp, gif (10 MB) and video/mp4, webm (50 MB): as before.
--   * application/pdf (25 MB).
--   * text/plain (25 MB): text, data and source files. HTML, SVG, XML and
--     scripts are here too: they are only ever shown as their source.
--   * application/octet-stream (25 MB): everything else (Office, zip, audio,
--     ...). Download only.
-- Programs and installers (exe, msi, apk, dmg, ...) are refused by file name:
-- they start with one tap after a download.
--
-- The hub picks the type from the declared type and the file name
-- (private.attachment_type) and returns it from the upload slot; the client
-- uploads with that type. The check when a message is written goes by the type
-- and size Storage recorded, as before, and now checks the name too.
--
-- 50 MB is the largest file Storage takes on the Free plan, whose total is
-- 1 GB, so the new kinds stop at 25 MB.

update storage.buckets
   set allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm',
                                  'application/pdf', 'text/plain', 'application/octet-stream']
 where id = 'attachments';

-- ---------------------------------------------------------------------------
-- 1. Names and types
-- ---------------------------------------------------------------------------
-- The name as shown: no control characters, and none of the characters that
-- reverse the writing direction ("gpj.exe" shown as "exe.jpg").
create function private.attachment_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(trim(regexp_replace(coalesce(p_name, ''),
    '[\u0001-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]', '', 'g')), 200);
$$;

-- Lower-case extension, or ''. Windows ignores dots and spaces at the end.
create function private.attachment_ext(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(lower(substring(rtrim(p_name, '. ') from '\.([^.]+)$')), '');
$$;

-- Programs and installers, which are never accepted.
create function private.attachment_blocked(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select private.attachment_ext(p_name) in (
    'exe', 'msi', 'msp', 'msix', 'appx', 'com', 'scr', 'pif', 'cpl', 'hta', 'lnk', 'vbs', 'vbe', 'jse', 'wsf', 'wsh',
    'apk', 'apks', 'xapk', 'aab', 'ipa', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'jar');
$$;

-- The type a file is stored as.
create function private.attachment_type(p_mime text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when m in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm') then m
    when m = 'application/pdf' or ext = 'pdf' then 'application/pdf'
    when m like 'text/%' or m ~ '\+(xml|json)$'
      or m in ('application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
               'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql', 'application/x-sh')
      or ext in ('txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini',
                 'conf', 'env', 'diff', 'patch', 'srt', 'vtt', 'ics', 'html', 'htm', 'svg', 'css', 'js', 'mjs', 'cjs',
                 'jsx', 'ts', 'tsx', 'vue', 'py', 'rb', 'php', 'java', 'kt', 'swift', 'go', 'rs', 'c', 'h', 'cpp', 'hpp',
                 'cs', 'csproj', 'sln', 'sql', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'lua', 'r', 'tex')
      then 'text/plain'
    else 'application/octet-stream'
  end
  from (select lower(trim(split_part(coalesce(p_mime, ''), ';', 1))) as m, private.attachment_ext(p_name) as ext) x;
$$;

-- Largest size in bytes for a stored type, or null when it is not allowed.
create or replace function private.attachment_max_size(p_mime text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_mime in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') then 10485760
    when p_mime in ('video/mp4', 'video/webm') then 52428800
    when p_mime in ('application/pdf', 'text/plain', 'application/octet-stream') then 26214400
  end::bigint;
$$;

-- ---------------------------------------------------------------------------
-- 2. The upload slot and the check when a message is written
-- ---------------------------------------------------------------------------
-- Checks the type, name and size a client declares and returns where to upload
-- and the type to upload with. The key is ASCII only (Storage refuses some
-- characters); the original name is kept in the message.
create or replace function private.attachment_slot(
  p_workspace_id uuid, p_channel_id uuid, p_name text, p_mime text, p_size bigint
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  nm text := private.attachment_name(p_name);
  mime text := private.attachment_type(p_mime, nm);
  lim bigint := private.attachment_max_size(mime);
  base text;
begin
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
$$;

-- Checks attachments as written by a client and returns them as stored:
-- [{path, name, mime, size}], type and size taken from Storage. The name is
-- the client's, so it is cleaned and checked here as in the slot.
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

    select o.metadata->>'mimetype', (o.metadata->>'size')::bigint
      into obj_mime, obj_size
    from storage.objects o
    where o.bucket_id = 'attachments' and o.name = p;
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

-- ---------------------------------------------------------------------------
-- 3. Grants (hub_attachment_slot runs as service_role and calls these)
-- ---------------------------------------------------------------------------
revoke all on function private.attachment_name(text), private.attachment_ext(text), private.attachment_blocked(text),
  private.attachment_type(text, text) from public, anon, authenticated;
grant execute on function private.attachment_name(text), private.attachment_ext(text), private.attachment_blocked(text),
  private.attachment_type(text, text) to service_role;
