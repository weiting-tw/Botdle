-- Signing a device out counts from its next request: a token whose sign-in is gone from
-- auth.sessions is refused, though it has not expired yet.
--
-- One question, private.sign_in_ended(), asked in the two places a token can come in:
--   Data API   PostgREST calls public.check_sign_in() before every request (db_pre_request), so
--              tables and functions are covered alike, also those that go around RLS. 401, "signed_out".
--   Realtime and Storage   do not call it, but follow RLS: a policy on every table that is sent live
--              and on storage.objects. Realtime asks again for each change and each listener, so one
--              that was connected already gets nothing from the next change on.
-- Only a token that names a sign-in is asked about: not the publishable key (connector_sync), not
-- service_role. The sign-ins of AI assistants (OAuth) are rows of auth.sessions like any other.
--
-- When the question itself fails, the answer is "not ended", with a warning in the log: nobody is
-- locked out by it. To switch all of it off, and on again, at once:
--   update private.sign_in_check set enabled = false;
-- To take PostgREST's part out altogether (do this before dropping the function: PostgREST refuses
-- every request when it is set and missing):
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
--
-- Changes no data. The web page may be published before or after; no edge function needs a deploy.

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's request. Then apply it again.
set local lock_timeout = '800ms';

create table private.sign_in_check (
  only_row boolean primary key default true check (only_row),
  enabled boolean not null default true
);
insert into private.sign_in_check default values;
alter table private.sign_in_check enable row level security;
revoke all on private.sign_in_check from public, anon, authenticated, service_role;

-- Never raises: one error in a policy would stop the live changes of everyone (Realtime reads them
-- for all listeners together). The switch is only looked at when the answer would be yes. It does
-- not wait long for auth.sessions when Auth is changing the table.
create function private.sign_in_ended()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
declare
  sid text;
begin
  sid := auth.jwt() ->> 'session_id';
  if sid is null then
    return false;  -- by itself: a query that names auth.sessions waits for its lock, whatever comes before the "or"
  end if;
  if exists (select 1 from auth.sessions s where s.id = sid::uuid and (s.not_after is null or s.not_after > now())) then
    return false;
  end if;
  return exists (select 1 from private.sign_in_check c where c.enabled);
exception when others then
  raise warning 'sign_in_ended: % %', sqlstate, sqlerrm;
  return false;
end;
$$;
revoke all on function private.sign_in_ended() from public, anon, authenticated, service_role;
grant execute on function private.sign_in_ended() to authenticated;

-- In public because every role that PostgREST can take has to reach it. Called by hand it says nothing.
create function public.check_sign_in()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ended boolean;
begin
  -- Caught here as well: without private.sign_in_ended() every request would fail, service_role's too.
  begin
    ended := private.sign_in_ended();
  exception when others then
    raise warning 'check_sign_in: % %', sqlstate, sqlerrm;
  end;
  if ended then
    raise exception 'signed_out: this device is signed out' using errcode = 'PT401';
  end if;
end;
$$;
revoke all on function public.check_sign_in() from public;
grant execute on function public.check_sign_in() to anon, authenticated, service_role;

-- Every table in the publication of Realtime has to have this one: supabase/tests/sign_out_now.sql looks.
-- "Not ended", asked once per query. Written this way because for "not (select ...)" Postgres expects that half of the
-- rows go, and then reads the latest messages of a big channel the slow way; "is not null" leaves its estimate as it was.
do $$
declare
  r record;
begin
  for r in select schemaname, tablename from pg_catalog.pg_publication_tables where pubname = 'supabase_realtime' loop
    execute format('create policy sign_in_not_ended on %I.%I as restrictive for all to authenticated
                      using ((select nullif(private.sign_in_ended(), true)) is not null) with check ((select nullif(private.sign_in_ended(), true)) is not null)', r.schemaname, r.tablename);
  end loop;
end;
$$;
create policy sign_in_not_ended on storage.objects as restrictive for all to authenticated
  using ((select nullif(private.sign_in_ended(), true)) is not null) with check ((select nullif(private.sign_in_ended(), true)) is not null);

-- Last, when all that it needs is there. It takes one function: another one that is set already is not replaced.
do $$
begin
  if exists (select 1 from pg_catalog.pg_db_role_setting s, unnest(s.setconfig) c
              where c like 'pgrst.db\_pre\_request=%' and c not in ('pgrst.db_pre_request=', 'pgrst.db_pre_request=public.check_sign_in')) then
    raise exception 'pgrst.db_pre_request is set to something else: call public.check_sign_in() from there';
  end if;
end;
$$;
alter role authenticator set pgrst.db_pre_request = 'public.check_sign_in';
notify pgrst, 'reload config';
