-- Before a password is set or changed, the person confirms that it is them, as before a passkey is added
-- (20261226200000_confirm_first_passkey): they have signed in with a mail within the last 10 minutes. After
-- "forgot password", and after signing in with a mail for the first time, they just have.
--
-- A trigger on auth.users that runs only when a statement of Auth writes encrypted_password. Signing in,
-- mails, renewing a token and signing out write other columns. Let through without asking:
--   a sign-in that stores the hash of the same password anew, as Auth does after its keys change. It is told by
--     its statement, which names the hash that it replaces. First, so that nothing after it can stop a sign-in;
--   taking the password away;
--   an account whose address was never confirmed: nobody is signed in to it, and an invitation gets a random one.
-- Making an account with a password is an INSERT and does not come here. Auth's admin API does, and is asked too:
-- for the operator, see supabase/README.md, "Confirm first".
--
-- When the question can't be answered, no password is set. To take it back (postgres can't drop a trigger on a
-- table of Auth), and on again with true:
--   update private.confirm_first set enabled = false where action = 'password';
--
-- Changes no data. Nothing has to be published or deployed with it.

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's sign-in. Then apply it again.
set local lock_timeout = '800ms';

insert into private.confirm_first (action) values ('password');

create function private.confirm_first_password()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_query() ~* '^\s*update\s+\S+\s+set\s+encrypted_password\s*=\s*(\$\d+|''[^'']*'')\s*,\s*updated_at\s*=\s*(\$\d+|''[^'']*'')\s+where\s+id\s*=\s*(\$\d+|''[^'']*'')\s+and\s+encrypted_password\s*=\s*(\$\d+|''[^'']*'')\s*;?\s*$' then
    return new;
  end if;
  if new.encrypted_password is not distinct from old.encrypted_password or coalesce(new.encrypted_password, '') = '' then
    return new;
  end if;
  if old.email_confirmed_at is null then
    return new;
  end if;
  if exists (select 1 from private.confirm_first f where f.action = 'password' and not f.enabled) then
    return new;
  end if;
  if private.confirmed_lately(new.id) is not true then
    raise exception 'confirm_first: sign in with a mail first' using errcode = 'PT403';
  end if;
  return new;
end;
$$;
revoke all on function private.confirm_first_password() from public, anon, authenticated, service_role;

create trigger confirm_first before update of encrypted_password on auth.users
  for each row execute function private.confirm_first_password();
