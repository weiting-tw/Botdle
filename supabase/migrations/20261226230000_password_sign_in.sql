-- Signing in with a password is only for the accounts on a list; everyone else signs in with a mail or a passkey.
--
-- A Custom Access Token hook: Auth calls public.password_sign_in(event) each time it gives out a
-- token, also when it renews one. It looks at how the sign-in began (claims.amr), so one that began
-- with a password is also not renewed. The answer reads as for a wrong password.
--
-- Applying this file changes nothing yet: the hook has to be switched on in the dashboard
-- (supabase/README.md, "Password sign-in").
--
-- !! While the hook is on, this function has to be there under this name. Without it Auth gives out no
-- !! token at all: nobody can sign in, and nobody's sign-in is renewed. To take it away, switch the hook
-- !! off in the dashboard first, then drop the function. To change it, `create or replace`, never drop it first.
--
-- An error inside the function does not do that: the token is given out as without the hook, with a
-- warning in the log. It waits at most 0.5 s for each of its two tables; Auth gives a hook 2 s.
--
-- To switch the check off, and on again with true (the hook may stay on):
--   update private.password_sign_in_check set enabled = false;
-- To let an account sign in with a password:
--   insert into private.password_sign_in_allowed (user_id, note) select id, 'why' from auth.users where email = '...';
--
-- Changes no data. Touches no table of Auth.

create table private.password_sign_in_check (
  only_row boolean primary key default true check (only_row),
  enabled boolean not null default true
);
insert into private.password_sign_in_check default values;
alter table private.password_sign_in_check enable row level security;
revoke all on private.password_sign_in_check from public, anon, authenticated, service_role;

-- No foreign key to auth.users: that would put a trigger of ours on Auth's table. An id that is gone lets nobody in.
create table private.password_sign_in_allowed (
  user_id uuid primary key,
  note text not null,
  added_at timestamptz not null default now()
);
alter table private.password_sign_in_allowed enable row level security;
revoke all on private.password_sign_in_allowed from public, anon, authenticated, service_role;

-- In public, where the dashboard offers it. Security definer, so that Auth needs no right on the schema private.
create function public.password_sign_in(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
begin
  if event #> '{claims,amr}' @> '[{"method": "password"}]'
     and exists (select 1 from private.password_sign_in_check c where c.enabled)
     and not exists (select 1 from private.password_sign_in_allowed a where a.user_id = (event ->> 'user_id')::uuid) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Invalid login credentials'));
  end if;
  return event;
exception when query_canceled or others then  -- others leaves out a statement that ran out of time
  raise warning 'password_sign_in: % %', sqlstate, sqlerrm;
  return event;
end;
$$;
revoke all on function public.password_sign_in(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.password_sign_in(jsonb) to supabase_auth_admin;
