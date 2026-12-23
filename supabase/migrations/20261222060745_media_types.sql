-- More picture, video and audio formats, so that the web page can show them and
-- a bot sees what they are (before, they were stored as application/octet-stream).
--   * image/heic, avif, bmp: 25 MB
--   * video/quicktime (mov), 3gpp, x-matroska (mkv): 50 MB, like mp4 and webm
--   * audio/mpeg, mp4 (m4a), aac, ogg, wav, flac, webm: 25 MB
-- A browser runs no code from any of these. SVG, which can carry scripts, is
-- still stored as text/plain. Files already stored keep their type.
--
-- 50 MB is the largest file Storage takes on the Free plan.

update storage.buckets
   set allowed_mime_types = array[
     'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/avif', 'image/bmp',
     'video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-matroska',
     'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/flac', 'audio/webm',
     'application/pdf', 'text/plain', 'application/octet-stream']
 where id = 'attachments';

-- Largest size in bytes for a stored type, or null when it is not allowed.
create or replace function private.attachment_max_size(p_mime text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_mime in ('image/png', 'image/jpeg', 'image/webp', 'image/gif') then 10485760
    when p_mime in ('video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-matroska') then 52428800
    when p_mime in ('image/heic', 'image/avif', 'image/bmp',
                    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/flac', 'audio/webm',
                    'application/pdf', 'text/plain', 'application/octet-stream') then 26214400
  end::bigint;
$$;

-- The type a file is stored as: from the declared type (browsers and systems
-- have several names for one format), else from the name's extension.
create or replace function private.attachment_type(p_mime text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when m ~ '^(image|video|audio)/' and private.attachment_max_size(m) is not null then m
    when m = 'application/pdf' or ext = 'pdf' then 'application/pdf'
    when m like 'text/%' or m ~ '\+(xml|json)$'
      or m in ('application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
               'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql', 'application/x-sh')
      then 'text/plain'
    when ext = 'png' then 'image/png'
    when ext in ('jpg', 'jpeg') then 'image/jpeg'
    when ext in ('webp', 'gif', 'avif', 'bmp') then 'image/' || ext
    when ext in ('heic', 'heif') then 'image/heic'
    when ext in ('mp4', 'm4v') then 'video/mp4'
    when ext = 'webm' then 'video/webm'
    when ext = 'mov' then 'video/quicktime'
    when ext in ('3gp', '3g2') then 'video/3gpp'
    when ext = 'mkv' then 'video/x-matroska'
    when ext = 'mp3' then 'audio/mpeg'
    when ext = 'm4a' then 'audio/mp4'
    when ext in ('ogg', 'oga', 'opus') then 'audio/ogg'
    when ext in ('aac', 'wav', 'flac') then 'audio/' || ext
    when ext in ('txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini',
                 'conf', 'env', 'diff', 'patch', 'srt', 'vtt', 'ics', 'html', 'htm', 'svg', 'css', 'js', 'mjs', 'cjs',
                 'jsx', 'ts', 'tsx', 'vue', 'py', 'rb', 'php', 'java', 'kt', 'swift', 'go', 'rs', 'c', 'h', 'cpp', 'hpp',
                 'cs', 'csproj', 'sln', 'sql', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'lua', 'r', 'tex')
      then 'text/plain'
    else 'application/octet-stream'
  end
  from (
    select case t
        when 'image/jpg' then 'image/jpeg'
        when 'image/heif' then 'image/heic'
        when 'image/heic-sequence' then 'image/heic'
        when 'image/heif-sequence' then 'image/heic'
        when 'image/x-ms-bmp' then 'image/bmp'
        when 'video/x-m4v' then 'video/mp4'
        when 'video/3gpp2' then 'video/3gpp'
        when 'video/matroska' then 'video/x-matroska'
        when 'audio/mp3' then 'audio/mpeg'
        when 'audio/m4a' then 'audio/mp4'
        when 'audio/x-m4a' then 'audio/mp4'
        when 'audio/x-aac' then 'audio/aac'
        when 'audio/opus' then 'audio/ogg'
        when 'application/ogg' then 'audio/ogg'
        when 'audio/x-wav' then 'audio/wav'
        when 'audio/wave' then 'audio/wav'
        when 'audio/vnd.wave' then 'audio/wav'
        when 'audio/x-flac' then 'audio/flac'
        else t
      end as m, ext
    from (select lower(trim(split_part(coalesce(p_mime, ''), ';', 1))) as t, private.attachment_ext(p_name) as ext) y
  ) x;
$$;
