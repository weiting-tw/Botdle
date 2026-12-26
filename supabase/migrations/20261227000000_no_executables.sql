-- No programs or installers in messages (decided 2026-12-26).
--
-- A file is refused with 22023 file_blocked when
--   * its name ends in one of the extensions below. Upper and lower case are the same, only the
--     last extension counts ("report.pdf.exe" is an exe), and spaces and dots at the end and
--     characters that can't be seen or that turn the writing direction are left out first; or
--   * the type it is sent with is that of a program.
-- Both are asked when an upload slot is made (private.attachment_slot) and again when the message
-- is written (private.attachments_check), whose name may be another one. People, bots, MCP and the
-- connector all go through these two, so the lists are here and nowhere else in the database. The
-- web page has a copy (web/app.js) to say so before uploading; web/tests/blocked-files.test.mjs
-- compares them.
--
-- Source that the page shows as text (sh, ps1, py, js, ...) and archives are taken as before. Only
-- the name and the type are looked at, not what is in the file. Files that are on messages already
-- stay and can be downloaded: nothing here is asked about them.

-- Lower-case extension, or ''. Without what can't be seen in a name, and without the dots and
-- spaces at its end.
create or replace function private.attachment_ext(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(lower(substring(rtrim(
    regexp_replace(p_name,
      '[\u0001-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U0001d173-\U0001d17a\U000e0000-\U000e0fff]',
      '', 'g'),
    E'. \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u2800\u3000'
  ) from '\.([^.]+)$')), '');
$$;

-- The extensions of programs and installers.
create or replace function private.attachment_blocked(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select private.attachment_ext(p_name) in (
    -- Windows
    'exe', 'com', 'scr', 'pif', 'msi', 'msp', 'msix', 'msixbundle', 'appx', 'appxbundle', 'bat', 'cmd',
    'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'hta', 'cpl', 'lnk', 'reg', 'dll', 'msc', 'ocx',
    -- macOS
    'dmg', 'pkg', 'mpkg', 'app', 'command',
    -- phones
    'apk', 'apks', 'xapk', 'aab', 'ipa',
    -- Linux and others
    'deb', 'rpm', 'appimage', 'run', 'jar', 'jnlp', 'iso', 'img');
$$;

-- The types browsers and systems give to them. Not here: types that source files have too
-- (application/x-sh, text/x-python, ...) and application/octet-stream, which says nothing.
create function private.attachment_type_blocked(p_mime text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(trim(split_part(coalesce(p_mime, ''), ';', 1))) in (
    -- Windows
    'application/x-msdownload', 'application/vnd.microsoft.portable-executable', 'application/x-msdos-program',
    'application/x-ms-dos-executable', 'application/x-dosexec', 'application/x-exe', 'application/exe', 'application/x-winexe',
    'application/x-msi', 'application/x-ms-installer', 'application/x-ms-shortcut', 'application/msix', 'application/msixbundle',
    'application/appx', 'application/appxbundle', 'application/vnd.ms-appx', 'application/hta', 'application/x-bat', 'application/bat',
    'text/x-msdos-batch', 'text/x-ms-regedit', 'text/vbscript',
    -- macOS
    'application/x-apple-diskimage', 'application/vnd.apple.installer+xml', 'application/x-newton-compatible-pkg',
    'application/x-mach-binary',
    -- phones
    'application/vnd.android.package-archive', 'application/x-itunes-ipa', 'application/x-ios-app',
    -- Linux and others
    'application/vnd.debian.binary-package', 'application/x-debian-package', 'application/x-deb', 'application/x-rpm',
    'application/x-redhat-package-manager', 'application/vnd.appimage', 'application/x-iso9660-appimage', 'application/x-makeself',
    'application/x-executable', 'application/x-pie-executable', 'application/x-sharedlib', 'application/x-elf',
    'application/java-archive', 'application/x-java-archive', 'application/x-java-jnlp-file',
    'application/x-iso9660-image', 'application/x-cd-image', 'application/x-raw-disk-image');
$$;

-- Refuses a program. Connectors know the words "programs and installers" (`refusal` in
-- connector/botdle.py) and say them in the person's language: keep them.
create function private.attachment_no_program(p_name text, p_mime text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  -- The name as it came and as it is kept, which is cut at 200 characters.
  nm text := case when private.attachment_blocked(p_name) then p_name else private.attachment_name(p_name) end;
begin
  if private.attachment_blocked(nm) or private.attachment_type_blocked(p_mime) then
    raise exception 'file_blocked: programs and installers (%) are not allowed. Don''t send this file again: leave it out, or post a link to where it can be downloaded',
      case when private.attachment_blocked(nm) then '.' || private.attachment_ext(nm) else lower(trim(split_part(p_mime, ';', 1))) end
      using errcode = '22023';
  end if;
end;
$$;

-- As in 20261225200000_e2e_channels, but asks private.attachment_no_program.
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
  perform private.attachment_no_program(p_name, p_mime);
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
  -- The name it is stored under follows the same rule.
  if private.attachment_blocked(base) then
    base := left(base, 59) || '_';
  end if;
  return jsonb_build_object(
    'path', p_workspace_id || '/' || p_channel_id || '/' || gen_random_uuid() || '-' || base,
    'name', coalesce(nullif(nm, ''), base),
    'mime', mime, 'size', p_size, 'max_size', lim);
end;
$function$;

-- As in 20261226120000_files_r2, but asks private.attachment_no_program, before it looks for the file.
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

    nm := private.attachment_name(case when jsonb_typeof(a->'name') = 'string' then a->>'name' end);
    if nm = '' then
      nm := substr(p, length(ch_prefix) + 38);
    end if;
    perform private.attachment_no_program(a->>'name', a->>'mime');
    perform private.attachment_no_program(nm, null); -- without a name, it is the one in the path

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

    result := result || jsonb_build_array(jsonb_build_object('path', p, 'name', nm, 'mime', obj_mime, 'size', obj_size));
  end loop;
  return result;
end;
$$;

-- hub_attachment_slot runs as service_role and calls these.
revoke all on function private.attachment_type_blocked(text), private.attachment_no_program(text, text)
  from public, anon, authenticated;
grant execute on function private.attachment_type_blocked(text), private.attachment_no_program(text, text) to service_role;
