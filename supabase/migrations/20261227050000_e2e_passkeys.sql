-- Opening 🔒 channels with a passkey, the database's part. docs/e2e-format.md, "passkey 備份", is the rule
-- for what is stored here.
--
-- A second way to get one's own keys back on a new device, beside the recovery code: the private keys,
-- locked with something only the passkey can give, and only on the person's device. That never comes here,
-- so the server can't open a copy, and can't tell whether one opens.
--
-- Still the trial: only an account with a row in private.e2e_people may add one. The recovery backups
-- (e2e_backups) are not touched, and stay the last way in.
--
-- Copies go with the passkey, with the account, and when the person makes new keys. Nothing changes one.
--
-- Changes no data. Apply it before publishing the web page that uses it; no function needs a deploy.
-- What to look at before and after, and how to take it back: supabase/README.md, "Opening 🔒 with a passkey".
-- Apply the whole file in one transaction, as `supabase db push` does: set local holds only inside one.

-- The foreign keys lock two tables of Auth for a moment. Less than deadlock_timeout (1 s): when one is busy
-- this gives up, not somebody's sign-in. Then apply it again.
set local lock_timeout = '800ms';

-- ---------------------------------------------------------------------------
-- 1. The table. Its owner reads it; only the function below writes.
-- ---------------------------------------------------------------------------
create table public.e2e_passkey_backups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_id uuid not null references public.e2e_identities (id) on delete cascade,
  -- Auth deletes the passkey, and its copies with it.
  passkey_id uuid not null references auth.webauthn_credentials (id) on delete cascade,
  backup jsonb not null,
  -- Not now(), which is when the transaction began: the oldest has to be the one that was added first.
  created_at timestamptz not null default clock_timestamp()
);
create index e2e_passkey_backups_user_idx on public.e2e_passkey_backups (user_id);
create index e2e_passkey_backups_identity_idx on public.e2e_passkey_backups (identity_id);
create index e2e_passkey_backups_passkey_idx on public.e2e_passkey_backups (passkey_id, identity_id, created_at);

alter table public.e2e_passkey_backups enable row level security;
revoke all on public.e2e_passkey_backups from public, anon, authenticated, service_role;
create policy no_oauth_clients on public.e2e_passkey_backups as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy e2e_passkey_backups_select on public.e2e_passkey_backups for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.e2e_passkey_backups to authenticated;

-- ---------------------------------------------------------------------------
-- 2. New keys: the copies of the ones before go
-- ---------------------------------------------------------------------------
create function private.e2e_drop_passkey_backups()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.e2e_passkey_backups b where b.identity_id = new.id;
  return null;
end;
$$;
revoke all on function private.e2e_drop_passkey_backups() from public, anon, authenticated, service_role;
create trigger e2e_identities_drop_passkey_backups
  after update of retired_at on public.e2e_identities
  for each row when (new.retired_at is not null) execute function private.e2e_drop_passkey_backups();

-- ---------------------------------------------------------------------------
-- 3. Adding one
-- ---------------------------------------------------------------------------
-- One passkey can need more than one: the same passkey may answer differently on two devices. When there are
-- 5 for these keys, p_replaces has to name the oldest, which goes in the same step; before that nothing goes.
-- The new one first, then the old one: Auth, deleting the passkey, locks the passkey first and its copies after
-- it, and so does this. The other way round the two could wait for each other.
create function public.e2e_add_passkey_backup(p_identity_id uuid, p_backup jsonb, p_replaces uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
  credential bytea;
  passkey uuid;
  stored integer;
  oldest uuid;
  new_id uuid;
begin
  if not public.e2e_enabled() then
    raise exception 'e2e_off: not open to this account yet' using errcode = '42501';
  end if;
  -- The recovery backup's shape, and the passkey's id: 1 to 1023 bytes.
  perform private.e2e_check_backup(case when jsonb_typeof(p_backup) = 'object' then p_backup - 'passkey' end, me);
  if private.e2e_text(p_backup->'passkey', 2, 1364) then
    credential := private.e2e_bytes(p_backup->>'passkey');
  end if;
  if credential is null then
    raise exception 'e2e_malformed: passkey' using errcode = '22023';
  end if;
  -- The one e2e_set_identity takes: no copy for keys that are being replaced, and one count at a time.
  perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_identity.' || me, 0));
  if not exists (select 1 from public.e2e_identities i where i.id = p_identity_id and i.user_id = me and i.retired_at is null) then
    raise exception 'e2e_identity_changed: this account has other keys now' using errcode = '55000';
  end if;
  select c.id into passkey from auth.webauthn_credentials c where c.credential_id = credential and c.user_id = me;
  if passkey is null then
    raise exception 'e2e_passkey_gone: this account does not have this passkey' using errcode = '55000';
  end if;
  select count(*), (array_agg(b.id order by b.created_at, b.id))[1] into stored, oldest
    from public.e2e_passkey_backups b where b.passkey_id = passkey and b.identity_id = p_identity_id;
  if stored < 5 and p_replaces is not null then
    raise exception 'e2e_malformed: there is room, nothing to replace' using errcode = '22023';
  elsif stored >= 5 and p_replaces is distinct from oldest then
    raise exception 'e2e_limit: 5 for each passkey at most, name the oldest to replace it' using errcode = '54000';
  end if;
  begin
    insert into public.e2e_passkey_backups (user_id, identity_id, passkey_id, backup)
    values (me, p_identity_id, passkey, p_backup) returning id into new_id;
  exception when foreign_key_violation then -- deleted since the look above
    raise exception 'e2e_passkey_gone: this account does not have this passkey' using errcode = '55000';
  end;
  delete from public.e2e_passkey_backups b where b.id = p_replaces;
  return new_id;
end;
$$;
revoke all on function public.e2e_add_passkey_backup(uuid, jsonb, uuid) from public, anon, service_role;
grant execute on function public.e2e_add_passkey_backup(uuid, jsonb, uuid) to authenticated;
