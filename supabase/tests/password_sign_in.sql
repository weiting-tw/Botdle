-- What public.password_sign_in answers to Auth, and who may ask it. Run on a scratch database that has every migration
-- applied; everything is rolled back. With the real Auth: http_password_sign_in.py.
begin;
do $test$
declare
  n int := 0; failed text := '';
  u uuid := gen_random_uuid();
  by_password jsonb := jsonb_build_object('user_id', u, 'claims', jsonb_build_object('sub', u, 'amr', '[{"method": "password", "timestamp": 1}]'::jsonb), 'authentication_method', 'token_refresh');
  e jsonb; got jsonb; r record; def text;
begin
  got := public.password_sign_in(by_password);
  n := n + 1; if got is distinct from '{"error": {"http_code": 400, "message": "Invalid login credentials"}}'::jsonb then failed := failed || ' | a password: ' || got; end if;
  n := n + 1; if public.password_sign_in(jsonb_set(by_password, '{claims,amr}', '[{"method": "otp"}, {"method": "password"}]')) -> 'error' is null then failed := failed || ' | a password among others'; end if;
  foreach e in array array['[{"method": "otp"}]', '[{"method": "magiclink"}]', '[{"method": "recovery"}]', '[{"method": "invite"}]', '[{"method": "passkey"}]', '[{"method": "oauth_provider/authorization_code"}]', '[{"method": "token_refresh"}]', '[]', 'null', '"password"']::jsonb[] loop
    n := n + 1; got := jsonb_set(by_password, '{claims,amr}', e);
    if public.password_sign_in(got) is distinct from got then failed := failed || ' | ' || e; end if;
  end loop;
  n := n + 1; if public.password_sign_in(by_password #- '{claims,amr}') -> 'error' is not null then failed := failed || ' | no amr'; end if;
  n := n + 1; if public.password_sign_in('{}') <> '{}' then failed := failed || ' | nothing'; end if;
  n := n + 1; if public.password_sign_in(by_password || '{"user_id": "x"}') -> 'error' is not null then failed := failed || ' | an id that is none'; end if;

  insert into private.password_sign_in_allowed (user_id, note) values (u, 'test');
  n := n + 1; if public.password_sign_in(by_password) is distinct from by_password then failed := failed || ' | on the list'; end if;
  n := n + 1; if public.password_sign_in(by_password || jsonb_build_object('user_id', gen_random_uuid())) -> 'error' is null then failed := failed || ' | the list is for that account alone'; end if;
  delete from private.password_sign_in_allowed;
  update private.password_sign_in_check set enabled = false;
  n := n + 1; if public.password_sign_in(by_password) is distinct from by_password then failed := failed || ' | switched off'; end if;
  update private.password_sign_in_check set enabled = true;

  n := n + 1; if not has_function_privilege('supabase_auth_admin', 'public.password_sign_in(jsonb)', 'execute') then failed := failed || ' | Auth may not ask'; end if;
  for r in select x from unnest(array['anon', 'authenticated', 'service_role']) x loop
    n := n + 1; if has_function_privilege(r.x, 'public.password_sign_in(jsonb)', 'execute') then failed := failed || ' | may ask: ' || r.x; end if;
    n := n + 1; if has_table_privilege(r.x, 'private.password_sign_in_allowed', 'select, insert, update, delete') or has_table_privilege(r.x, 'private.password_sign_in_check', 'select, insert, update, delete') then failed := failed || ' | reaches the tables: ' || r.x; end if;
  end loop;
  n := n + 1; if exists (select 1 from pg_catalog.pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.password_sign_in(jsonb)'::regprocedure and a.grantee = 0) then failed := failed || ' | everyone may ask'; end if;

  if failed <> '' then raise exception 'password_sign_in: FAILED%', failed; end if;
  raise notice 'password_sign_in: all % checks passed', n;
end $test$;
rollback;
