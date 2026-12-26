-- Before a passkey is added, the person confirms that it is them: they have signed in with a mail
-- (its link or its code) within the last 10 minutes. The page asks for the code when that is longer ago.
--
-- A trigger on auth.webauthn_credentials, on INSERT only. Signing in, with a passkey too, mails,
-- renewing a token, renaming or deleting a passkey and signing out write other tables or only
-- UPDATE and DELETE here, so nothing of this runs for them, also when it is broken.
--
-- When the question can't be answered (a column of Auth is gone or has another name, its tables
-- are locked for longer than 0.5 s, the switch is missing), no passkey is added.
--
-- To take it back: Auth owns the table, and postgres can add a trigger there but not drop one, so
-- there is a switch. Off, and on again with true:
--   update private.confirm_first set enabled = false where action = 'passkey';
--
-- Changes no data. Nothing has to be published or deployed with it.

-- Less than deadlock_timeout (1 s): when a table is busy this gives up, not somebody's sign-in. Then apply it again.
set local lock_timeout = '800ms';

create table private.confirm_first (
  action text primary key,
  enabled boolean not null default true
);
insert into private.confirm_first (action) values ('passkey');
alter table private.confirm_first enable row level security;
revoke all on private.confirm_first from public, anon, authenticated, service_role;

-- A sign-in of their own by mail, not one of an AI assistant (OAuth). Raises when Auth's tables are not as expected.
-- 'otp' is the code or the link; the others are what Auth writes when a link comes back with a code of its own (PKCE).
-- created_at is when they signed in; renewing the token does not move it.
create function private.confirmed_lately(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
begin
  return exists (
    select 1
      from auth.sessions s
      join auth.mfa_amr_claims c on c.session_id = s.id
     where s.user_id = p_user
       and s.oauth_client_id is null
       and c.authentication_method in ('otp', 'magiclink', 'recovery', 'invite', 'email/signup')
       and c.created_at > now() - interval '10 minutes');
end;
$$;
revoke all on function private.confirmed_lately(uuid) from public, anon, authenticated, service_role;

create function private.confirm_first_passkey()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from private.confirm_first f where f.action = 'passkey' and not f.enabled) then
    return new;
  end if;
  if private.confirmed_lately(new.user_id) is not true then
    raise exception 'confirm_first: sign in with a mail first' using errcode = 'PT403';
  end if;
  return new;
end;
$$;
revoke all on function private.confirm_first_passkey() from public, anon, authenticated, service_role;

create trigger confirm_first before insert on auth.webauthn_credentials
  for each row execute function private.confirm_first_passkey();
