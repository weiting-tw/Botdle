-- Checks for the idle_load migration. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

do $test$
declare
  u uuid := gen_random_uuid();
  ws uuid; gen uuid; bot uuid; conn uuid; m1 uuid; m2 uuid;
  late bigint; fresh bigint; old_run bigint; new_run bigint;
  line text; plan text := ''; cmd text;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role)
  values (u, 'idle-owner@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  perform public.hub_pair_token(public.hub_connect_create(u, ws, 'idle', null, array[gen], '[]')->>'connect_code');
  select c.id, c.agent_id into conn, bot from public.connectors c where c.workspace_id = ws
     and c.agent_id = (select id from public.agents where workspace_id = ws and handle = 'idle');

  -- The messages of the two events in flight are real: hub_sweep() changes one
  -- and logs that, which checks its foreign keys.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (ws, gen, 'human', u, 'late') returning id into m1;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
  values (ws, gen, 'human', u, 'fresh') returning id into m2;

  -- A long history, and two events in flight. Without triggers and foreign keys:
  -- only the rows matter here.
  set local session_replication_role = replica;
  insert into public.delivery_events
    (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq, state, updated_at)
  select ws, gen, gen_random_uuid(), conn, bot, 1000000 + i, 'replied', now() - interval '30 days'
    from generate_series(1, 20000) i;
  insert into public.delivery_events
    (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq, state, updated_at)
  values (ws, gen, m1, conn, bot, 2000001, 'processing', now() - interval '30 days')
  returning id into late;
  insert into public.delivery_events
    (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq, state, updated_at)
  values (ws, gen, m2, conn, bot, 2000002, 'processing', now())
  returning id into fresh;
  set local session_replication_role = origin;
  analyze public.delivery_events;

  -- 1. The time-out update of hub_sweep() ------------------------------------
  for line in execute $q$
    explain (costs off)
    update public.delivery_events d
       set state = 'timeout'
      from public.channels c
     where c.id = d.channel_id
       and d.state in ('delivered', 'accepted', 'processing')
       and d.updated_at < now() - make_interval(secs => c.processing_timeout_seconds)
  $q$ loop
    plan := plan || line || chr(10);
  end loop;
  checks := checks + 1;
  if plan not like '%delivery_events_in_flight_idx%' or plan like '%Seq Scan on delivery_events%' then
    failures := failures || ('the time-out update must use the index: ' || plan); end if;

  perform public.hub_sweep();
  checks := checks + 1;
  if (select state from public.delivery_events where id = late) <> 'timeout' then
    failures := failures || 'an overdue event must time out'::text; end if;
  checks := checks + 1;
  if (select state from public.delivery_events where id = fresh) <> 'processing' then
    failures := failures || 'an event that is not overdue must stay'::text; end if;

  -- 2. The history of pg_cron ------------------------------------------------
  select command into cmd from cron.job where jobname = 'botdle-cron-history';
  checks := checks + 1;
  if cmd is null then failures := failures || 'the clean-up job must exist'::text; end if;
  insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
  values (0, -1, 'idle_load test', 'succeeded', now() - interval '4 days', now() - interval '4 days')
  returning runid into old_run;
  insert into cron.job_run_details (jobid, runid, command, status, start_time, end_time)
  values (0, -2, 'idle_load test', 'succeeded', now() - interval '2 days', now() - interval '2 days')
  returning runid into new_run;
  if cmd is not null then execute cmd; end if;
  checks := checks + 1;
  if exists (select 1 from cron.job_run_details where runid = old_run) then
    failures := failures || 'a run older than three days must be deleted'::text; end if;
  checks := checks + 1;
  if not exists (select 1 from cron.job_run_details where runid = new_run) then
    failures := failures || 'a newer run must stay'::text; end if;

  -- 3. Realtime ----------------------------------------------------------------
  checks := checks + 1;
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'channels') then
    failures := failures || 'channels must be published'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'idle_load: % of % FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'idle_load: all % checks passed', checks;
end $test$;
rollback;
