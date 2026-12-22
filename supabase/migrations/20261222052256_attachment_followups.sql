-- Two attachment follow-ups.
--
--   1. Files that were uploaded but never sent (or whose message is gone) are
--      deleted once they are 24 hours old. SQL cannot do that alone: Storage
--      refuses a direct delete from storage.objects, and it would leave the
--      file itself behind. So pg_cron calls the api function every hour
--      (pg_net), which asks hub_attachment_orphans what to delete and removes
--      it through the Storage API (file and row).
--      The call carries a key made here and kept only in Vault. The function's
--      address differs per project, so it is set once per project:
--        select vault.create_secret('https://<ref>.supabase.co/functions/v1/api', 'botdle_api_url');
--      Until then the job fails with a message in cron.job_run_details.
--   2. hub_bot_attachment checks that the path's ids are uuids before casting
--      one, so a malformed path is 22023 (bad request), not an internal error.

-- ---------------------------------------------------------------------------
-- 1. Clean-up of files on no message
-- ---------------------------------------------------------------------------
create extension if not exists pg_net with schema extensions;

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'botdle_attachment_sweep_key',
                           'pg_cron -> api function: attachment clean-up');

-- Paths of files older than 24 hours that no message lists, oldest first.
create function public.hub_attachment_orphans(p_key text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_attachment_sweep_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  return (
    select coalesce(jsonb_agg(f.name), '[]'::jsonb)
    from (
      select o.name
      from storage.objects o
      where o.bucket_id = 'attachments'
        and o.created_at < now() - interval '24 hours'
        and not exists (
          select 1 from public.messages m, jsonb_array_elements(m.attachments) a
          where a->>'path' = o.name)
      order by o.created_at
      limit 500
    ) f);
end;
$$;

create function private.attachment_sweep()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_url text;
  sweep_key text;
begin
  select s.decrypted_secret into api_url from vault.decrypted_secrets s where s.name = 'botdle_api_url';
  select s.decrypted_secret into sweep_key from vault.decrypted_secrets s where s.name = 'botdle_attachment_sweep_key';
  if api_url is null then
    raise exception 'attachment clean-up is not set up: add the Vault secret botdle_api_url';
  end if;
  return net.http_post(
    url := api_url || '/internal/attachments/sweep',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || sweep_key),
    timeout_milliseconds := 60000);
end;
$$;

revoke all on function public.hub_attachment_orphans(text) from public, anon, authenticated;
revoke all on function private.attachment_sweep() from public, anon, authenticated;
grant execute on function public.hub_attachment_orphans(text) to service_role;

select cron.schedule('botdle-attachment-sweep', '17 * * * *', $$select private.attachment_sweep()$$);

-- ---------------------------------------------------------------------------
-- 2. Malformed ids in an attachment path
-- ---------------------------------------------------------------------------
-- One attachment, if it is on a message in a channel this bot is in.
create or replace function public.hub_bot_attachment(p_token text, p_path text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  uuid_re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  ch uuid;
  att jsonb;
begin
  if coalesce(p_path, '') !~ ('^' || uuid_re || '/' || uuid_re || '/' || uuid_re || '-[a-z0-9._-]{1,60}$') then
    raise exception 'not an attachment path' using errcode = '22023';
  end if;
  ch := split_part(p_path, '/', 2)::uuid;
  if not exists (select 1 from public.channel_members cm
                 where cm.channel_id = ch and cm.kind = 'agent' and cm.agent_id = c.agent_id) then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  select x.value into att
  from public.messages m, jsonb_array_elements(m.attachments) x
  where m.channel_id = ch and m.workspace_id = c.workspace_id
    and m.attachments @> jsonb_build_array(jsonb_build_object('path', p_path))
    and x.value->>'path' = p_path
  limit 1;
  if att is null then
    raise exception 'no message in that channel has this attachment' using errcode = 'P0002';
  end if;
  return att;
end;
$$;
