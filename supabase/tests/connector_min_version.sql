-- Checks for the connector_min_version migration: which programs are refused once
-- private.connector_settings.min_version is set, and that nobody is before. Run as the
-- database owner on a scratch database that has every migration applied (e.g. `supabase
-- start`); everything is rolled back. Runs every check, then raises if any failed.
begin;

-- What hub_poll and connector_sync say to a program: 'ok', or SQLSTATE and message.
create function pg_temp.asks(p_token text, p_headers json, p_way text default 'hub') returns text language plpgsql as $$
declare
  got text := 'ok';
begin
  perform set_config('request.headers', coalesce(p_headers::text, ''), true);
  execute format('set local role %I', case p_way when 'sync' then 'anon' else 'service_role' end);
  begin
    if p_way = 'sync' then
      perform public.connector_sync(p_token);
    else
      perform public.hub_poll(p_token, 0, 20, true);
    end if;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  perform set_config('request.headers', '', true);
  return got;
end;
$$;
create function pg_temp.outcome(p_sql text, p_role text default null) returns text language plpgsql as $$
begin
  if p_role is not null then execute format('set local role %I', p_role); end if;
  execute p_sql;
  reset role;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

do $test$
declare
  u uuid := gen_random_uuid(); ws uuid; gen uuid; t text; c uuid;
  got text; v text; way text; h json;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values (u, 'min-' || u || '@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  t := public.hub_pair_token(public.hub_connect_create(u, ws, 'old', null, array[gen], '[]')->>'connect_code')->>'token';
  select id into c from public.connectors where agent_id = (select id from public.agents where workspace_id = ws and handle = 'old');

  -- 1. Off, as the migration leaves it ----------------------------------------
  checks := checks + 1;
  if (select count(*) from private.connector_settings where min_version is null) <> 1 then failures := failures || 'it is not off after the migration'::text; end if;
  foreach way in array array['hub', 'sync'] loop
    checks := checks + 1;
    got := pg_temp.asks(t, json_build_object('user-agent', 'botdle-py/0.8.0', 'x-botdle-client', 'botdle-py/0.8.0'), way);
    if got <> 'ok' then failures := failures || format('off, but 0.8.0 is refused (%s): %s', way, got); end if;
  end loop;

  -- 2. The line: who may change it, and how far -------------------------------
  foreach v in array array['anon', 'authenticated', 'service_role'] loop
    checks := checks + 1;
    got := pg_temp.outcome('update private.connector_settings set min_version = ''0.15.0''', v);
    if got <> '42501' then failures := failures || format('%s changes the line: %s', v, got); end if;
  end loop;
  foreach v in array array['0.15.1', '0.18.0', '1.0.0', '0.15', '0.15.0 ', 'botdle-py/0.15.0', ''] loop
    checks := checks + 1;
    got := pg_temp.outcome(format('update private.connector_settings set min_version = %L', v));
    if got <> '23514' then failures := failures || format('a line of "%s" is taken: %s', v, got); end if;
  end loop;
  checks := checks + 1;
  got := pg_temp.outcome('insert into private.connector_settings (only_row) values (true)');
  if got <> '23505' then failures := failures || format('a second row: %s', got); end if;

  -- 3. On -----------------------------------------------------------------------
  update private.connector_settings set min_version = '0.15.0';
  foreach way in array array['hub', 'sync'] loop
    foreach v in array array['botdle-py/0.1.0', 'botdle-py/0.8.0', 'botdle-py/0.9.0', 'botdle-py/0.11.0', 'botdle-py/0.14.0', 'botdle-py/0.14.99'] loop
      checks := checks + 1;
      got := pg_temp.asks(t, case way when 'sync' then json_build_object('user-agent', v)
                                      else json_build_object('user-agent', 'Deno/2', 'x-botdle-client', v) end, way);
      if got not like (case way when 'sync' then 'PT401' else '28000' end) || ' connector_too_old: %' || split_part(v, '/', 2) || '%' then
        failures := failures || format('%s is not refused (%s): %s', v, way, got);
      end if;
    end loop;
    -- 0.100.0 is newer than 0.15.0; the rest is not the connector, or doesn't say.
    foreach v in array array['botdle-py/0.15.0', 'botdle-py/0.18.1', 'botdle-py/0.100.0', 'botdle-py/1.0.0', 'botdle-py/dev', 'botdle-py/0.8',
                             'botdle-mcp/1', 'hosted-echo/1', 'claude-duet-test/1', 'my-bot/0.1.0', 'x botdle-py/0.8.0', 'Python-urllib/3.12', '', null] loop
      checks := checks + 1;
      h := case way when 'sync' then json_build_object('user-agent', v) else json_build_object('user-agent', 'Deno/2', 'x-botdle-client', v) end;
      got := pg_temp.asks(t, h, way);
      if got <> 'ok' then failures := failures || format('%s is refused (%s): %s', coalesce(v, 'no name'), way, got); end if;
    end loop;
  end loop;

  -- 4. What a bot registered as doesn't count: @echo and the test bot call from SQL, MCP says no version.
  update public.connectors set version = 'botdle-py/0.11.0' where id = c;
  checks := checks + 1;
  got := pg_temp.asks(t, null);
  if got <> 'ok' then failures := failures || format('a call from SQL is refused for the version on record: %s', got); end if;
  checks := checks + 1;
  got := pg_temp.asks(t, '{"user-agent": "Deno/2"}');
  if got <> 'ok' then failures := failures || format('MCP is refused for the version on record: %s', got); end if;
  checks := checks + 1;
  got := pg_temp.asks(t, '{"user-agent": "botdle-py/0.18.1"}', 'sync');
  if got <> 'ok' then failures := failures || format('the updated connector is refused for the version on record: %s', got); end if;

  -- 5. Nothing is revoked, and a wrong token says nothing new -------------------
  checks := checks + 1;
  perform pg_temp.asks(t, '{"user-agent": "botdle-py/0.8.0"}', 'sync');
  if exists (select 1 from public.connectors where id = c and (revoked_at is not null or status = 'revoked'))
     or exists (select 1 from public.connector_credentials where connector_id = c and revoked_at is not null) then
    failures := failures || 'refusing revoked something'::text;
  end if;
  checks := checks + 1;
  got := pg_temp.asks('bdl_wrong', '{"user-agent": "botdle-py/0.18.1"}', 'sync');
  if got <> 'PT401 invalid or revoked connector token' then failures := failures || format('a wrong token: %s', got); end if;
  checks := checks + 1;
  if pg_temp.asks('bdl_wrong', '{"user-agent": "botdle-py/0.8.0"}', 'sync') is distinct from pg_temp.asks(t, '{"user-agent": "botdle-py/0.8.0"}', 'sync') then
    failures := failures || 'an old connector learns whether its token is good'::text;
  end if;

  -- 6. Off again ------------------------------------------------------------------
  update private.connector_settings set min_version = null;
  foreach way in array array['hub', 'sync'] loop
    checks := checks + 1;
    got := pg_temp.asks(t, json_build_object('user-agent', 'botdle-py/0.8.0', 'x-botdle-client', 'botdle-py/0.8.0'), way);
    if got <> 'ok' then failures := failures || format('off again, but 0.8.0 is refused (%s): %s', way, got); end if;
  end loop;

  if cardinality(failures) > 0 then
    raise exception E'% of % checks failed:\n%', cardinality(failures), checks, array_to_string(failures, E'\n');
  end if;
  raise notice 'connector_min_version: all % checks passed', checks;
end;
$test$;
rollback;
