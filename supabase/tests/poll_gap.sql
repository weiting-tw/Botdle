-- Checks for the poll_gap_not_negative migration: polls that overlap. Run as
-- the database owner on a scratch database that has every migration applied;
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

do $test$
declare
  u uuid := gen_random_uuid(); ws uuid; gen uuid; c uuid; m uuid;
  tok text; way text; got text; gap integer; r jsonb; x record;
  failures text[] := '{}'; checks integer := 0;
begin
  insert into auth.users (id, email, aud, role) values (u, 'gap@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  tok := public.hub_pair_token(public.hub_connect_create(u, ws, 'gap', null, array[gen], '[]')->>'connect_code')->>'token';
  select k.id into c from public.connectors k join public.agents a on a.id = k.agent_id where a.workspace_id = ws and a.handle = 'gap';

  -- Both ways a bot asks for messages.
  foreach way in array array['select public.hub_poll(%L, 0, 20, true)', 'select public.connector_sync(%L)'] loop
    for x in select * from (values
      -- `ago`: when the last poll was, seen from this one's now(). Negative: the
      -- other poll began later and finished first.
      (interval '-5 seconds', 0), (interval '-2 days', 0), (interval '0', 0),
      (interval '15 seconds', 15), (interval '3 days', 86400)) v(ago, want)
    loop
      update public.connectors set last_poll_at = now() - x.ago, observed_poll_interval_seconds = 7 where id = c;
      insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
      values (ws, gen, 'human', u, '@gap hi') returning id into m;
      checks := checks + 1;
      begin
        execute format(way, tok) into r;
        select observed_poll_interval_seconds into gap from public.connectors where id = c;
        got := format('gap %s, message %s', gap, r->'events' @> jsonb_build_array(jsonb_build_object('message', jsonb_build_object('id', m))));
      exception when others then
        got := sqlstate || ' ' || sqlerrm;
      end;
      if got <> format('gap %s, message t', x.want) then
        failures := failures || format('%s, last poll %s ago: %s', split_part(way, '(', 1), x.ago, got);
      end if;
    end loop;
  end loop;

  if cardinality(failures) > 0 then
    raise exception 'poll_gap: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, '; ');
  end if;
  raise notice 'poll_gap: all % checks passed', checks;
end;
$test$;

rollback;
