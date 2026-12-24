-- Checks for the limit on guessed pairing codes (*_pair_code_lockout.sql):
-- ten wrong codes in ten minutes, over lookup, approve and cancel together,
-- lock that person out. Run as the database owner on a scratch database that
-- has every migration applied (e.g. `supabase start`); everything is rolled
-- back. Raises on the first failing check.
begin;

-- One API request: runs as service_role, and an error undoes everything the
-- call wrote, like the rollback of the HTTP request. `code` is the returned
-- error code, else the sqlstate raised, else 'ok'.
create function pg_temp.call(q text, out code text, out raised boolean, out body jsonb,
                             out message text, out http text)
language plpgsql as $$
begin
  perform set_config('response.status', '', true);
  raised := false;
  begin
    set local role service_role;
    execute q into body;
    code := coalesce(body->>'code', 'ok');
    message := body->>'message';
  exception when others then
    code := sqlstate; message := sqlerrm; raised := true;
  end;
  reset role;
  http := coalesce(current_setting('response.status', true), '');
end;
$$;

-- A code shown on somebody else's machine `age` ago.
create function pg_temp.code(age interval default '5 seconds') returns jsonb
language plpgsql as $$
declare ps jsonb := public.hub_pair_start('Someone', 'polling', '[]'::jsonb, 'test');
begin
  update public.pairing_codes
     set created_at = now() - age, expires_at = now() - age + interval '5 minutes'
   where device_code_hash = private.hub_sha256(ps->>'device_code');
  return ps;
end;
$$;

create function pg_temp.row_of(ps jsonb) returns public.pairing_codes
language sql as $$
  select * from public.pairing_codes where device_code_hash = private.hub_sha256(ps->>'device_code');
$$;

create function pg_temp.misses(u uuid) returns bigint
language plpgsql as $$
begin
  return (select count(*) from private.pair_code_misses where user_id = u);
end;
$$;

create function pg_temp.old_misses(u uuid, n integer, age interval) returns void
language plpgsql as $$
begin
  insert into private.pair_code_misses (user_id, at) select u, now() - age from generate_series(1, n);
end;
$$;

do $$
declare
  u uuid := gen_random_uuid();       -- guesses with lookup only
  mixed uuid := gen_random_uuid();   -- guesses with all three
  nine uuid := gen_random_uuid();    -- one guess short of the limit
  loner uuid := gen_random_uuid();   -- in no workspace
  not_found constant jsonb :=
    '{"code": "P0002", "message": "code not found or expired", "details": null, "hint": null}';
  used_up constant jsonb :=
    '{"code": "54000", "message": "too many attempts on this code; start pairing again", "details": null, "hint": null}';
  too_many constant text := 'too many wrong codes, wait a few minutes';
  wrong constant text := 'AAAA-0000';   -- letters and digits no real code uses
  look text; appr text; canc text;      -- the three calls; %1$L user, %2$L code
  q text; c text;
  who uuid; ws uuid;
  ps jsonb;
  r record;
  n bigint;
begin
  insert into auth.users (id, email, aud, role)
  select x, 'lockout-' || x || '@example.test', 'authenticated', 'authenticated'
    from unnest(array[u, mixed, nine, loner]) x;
  foreach who in array array[u, mixed, nine] loop
    perform public.hub_bootstrap(who);
  end loop;
  look := 'select public.hub_pair_lookup(%1$L, %2$L)';
  appr := 'select public.hub_pair_approve(%1$L, %2$L, (select id from public.workspaces where owner_id = %1$L), ''guess'', null, ''{}'')';
  canc := 'select public.hub_pair_cancel(%1$L, %2$L, null)';

  -- 1. Every wrong lookup is answered "not found" and is still on record
  --    after the request ends, so the next one is refused.
  for i in 1..10 loop
    r := pg_temp.call(format(look, u, wrong));
    assert r.code = 'P0002', format('wrong lookup %s: %s', i, r);
  end loop;
  r := pg_temp.call(format(look, u, wrong));
  assert r.code = '54000', 'the 11th wrong code must be refused, got ' || r::text;
  n := pg_temp.misses(u);
  assert n = 10, '10 wrong codes must leave 10 rows, got ' || n;

  -- 2. Then all three refuse, a right code with the same words as a wrong one,
  --    and the right code is left alone.
  ps := pg_temp.code();
  foreach q in array array[look, appr, canc] loop
    foreach c in array array[wrong, ps->>'user_code'] loop
      r := pg_temp.call(format(q, u, c));
      assert r.raised and r.code = '54000' and r.message = too_many,
        format('locked out, %s code: %s gave %s', case c when wrong then 'wrong' else 'right' end, q, r);
    end loop;
  end loop;
  assert (pg_temp.row_of(ps)).status = 'pending' and (pg_temp.row_of(ps)).attempts = 0,
    'a refused code is untouched: ' || pg_temp.row_of(ps)::text;

  -- 3. Connecting one's own bot is not guessing, and works while locked out.
  select id into ws from public.workspaces where owner_id = u;
  r := pg_temp.call(format('select public.hub_connect_create(%L, %L, ''own-bot'', null, ''{}'', ''[]'')', u, ws));
  assert r.code = 'ok' and r.body->>'connect_code' is not null, 'connect while locked out: ' || r::text;
  assert public.hub_pair_token(r.body->>'connect_code')->>'status' = 'ok', 'and its code works';

  -- 4. A machine cancelling with its device code is neither counted nor blocked.
  n := (select count(*) from private.pair_code_misses);
  for i in 1..11 loop
    r := pg_temp.call('select public.hub_pair_cancel(null, null, ''bdd_nope'')');
    assert r.body = '{"cancelled": false}', 'unknown device code: ' || r::text;
  end loop;
  r := pg_temp.call(format('select public.hub_pair_cancel(null, null, %L)', ps->>'device_code'));
  assert r.body = '{"cancelled": true}' and (pg_temp.row_of(ps)).status = 'cancelled', 'cancel by device code: ' || r::text;
  assert n = (select count(*) from private.pair_code_misses), 'device codes are not counted';

  -- 5. Someone else is not affected by u's lockout. The exact answers, one row
  --    per miss, and one budget over the three calls.
  ps := pg_temp.code();
  r := pg_temp.call(format(look, mixed, ps->>'user_code'));
  assert r.code = 'ok' and r.body->>'requested_name' = 'Someone' and r.http = '', 'another user: ' || r::text;
  assert pg_temp.misses(mixed) = 0, 'a right code is not a miss';
  for i in 1..10 loop
    q := (array[look, appr, canc])[1 + i % 3];
    -- The first round uses a code that ran out a minute ago, for lookup and approve.
    c := case when i < 4 and q <> canc then pg_temp.code('6 minutes')->>'user_code' else wrong end;
    r := pg_temp.call(format(q, mixed, c));
    if q = canc then
      assert not r.raised and r.body = '{"cancelled": false}' and r.http = '', 'wrong cancel: ' || r::text;
    else
      assert not r.raised and r.body = not_found and r.http = '404', format('%s: %s', q, r);
    end if;
    assert pg_temp.misses(mixed) = i, format('miss %s must leave one row: %s, got %s in all', i, q, pg_temp.misses(mixed));
  end loop;
  foreach q in array array[look, appr, canc] loop
    r := pg_temp.call(format(q, mixed, ps->>'user_code'));
    assert r.raised and r.code = '54000' and r.message = too_many, format('one shared budget: %s gave %s', q, r);
  end loop;

  -- 6. Misses older than ten minutes do not count, and nine recent ones still
  --    let a right code through. The tenth does not.
  perform pg_temp.old_misses(nine, 20, '10 minutes 1 second');
  perform pg_temp.old_misses(nine, 9, '9 minutes 59 seconds');
  ps := pg_temp.code();
  r := pg_temp.call(format(look, nine, ps->>'user_code'));
  assert r.code = 'ok', 'lookup after 9 misses: ' || r::text;
  r := pg_temp.call(format(appr, nine, ps->>'user_code'));
  assert r.code = 'ok' and (pg_temp.row_of(ps)).status = 'approved', 'approve after 9 misses: ' || r::text;
  ps := pg_temp.code();
  r := pg_temp.call(format(canc, nine, ps->>'user_code'));
  assert r.body = '{"cancelled": true}' and (pg_temp.row_of(ps)).status = 'cancelled', 'cancel after 9 misses: ' || r::text;

  -- 7. A right code that was tried too often is really cancelled, and says so.
  foreach q in array array[look, appr] loop
    ps := pg_temp.code();
    update public.pairing_codes set attempts = max_attempts
     where device_code_hash = private.hub_sha256(ps->>'device_code');
    r := pg_temp.call(format(q, nine, ps->>'user_code'));
    assert not r.raised and r.body = used_up and r.http = '429', format('used-up code: %s gave %s', q, r);
    assert (pg_temp.row_of(ps)).status = 'cancelled', 'a used-up code ends up cancelled, got ' || (pg_temp.row_of(ps)).status;
  end loop;

  ps := pg_temp.code();
  r := pg_temp.call(format(look, nine, wrong));
  assert r.code = 'P0002', 'the tenth miss: ' || r::text;
  r := pg_temp.call(format(look, nine, ps->>'user_code'));
  assert r.raised and r.code = '54000' and r.message = too_many, 'after the tenth miss: ' || r::text;

  -- 8. Admins of the user's workspaces are not told, and deleting a workspace
  --    does not start the count again, before or after making a new one.
  assert not exists (select 1 from public.audit_log where action = 'pairing.code_miss'),
    'a wrong code is in no workspace''s audit log';
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from public.workspaces where owner_id = u;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  assert not exists (select 1 from public.workspaces where owner_id = u), 'the workspace is gone';
  r := pg_temp.call(format(look, u, ps->>'user_code'));
  assert r.raised and r.code = '54000', 'after deleting the workspace: ' || r::text;
  perform public.hub_bootstrap(u);
  r := pg_temp.call(format(look, u, ps->>'user_code'));
  assert r.raised and r.code = '54000', 'after a new workspace: ' || r::text;

  -- 9. Someone in no workspace is counted too.
  for i in 1..10 loop
    r := pg_temp.call(format(case when i % 2 = 0 then look else canc end, loner, wrong));
    assert not r.raised, format('no workspace, miss %s: %s', i, r);
  end loop;
  r := pg_temp.call(format(look, loner, ps->>'user_code'));
  assert r.raised and r.code = '54000', 'no workspace, locked out: ' || r::text;
  assert (pg_temp.row_of(ps)).status = 'pending', 'and the code is untouched';

  -- 10. Only the server may call them with a user id of its choice.
  foreach q in array array['hub_pair_lookup(uuid, text)', 'hub_pair_cancel(uuid, text, text)',
                           'hub_pair_approve(uuid, text, uuid, text, text, uuid[])'] loop
    assert not has_function_privilege('anon', 'public.' || q, 'execute')
       and not has_function_privilege('authenticated', 'public.' || q, 'execute'), q || ' is open to the web';
  end loop;

  raise notice 'pair_lockout: all checks passed';
end;
$$;
rollback;
