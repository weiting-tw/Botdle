-- The minute check of the limits with many bots: 1,200 bots of 300 people, each
-- with a webhook subscription and a third of them over their plan. Prints the
-- times and fails when it is slow: once it went from 0.2 to about 20 seconds
-- because every bot asked for its owner's plan again. The limit is far above the
-- normal time, for a busy computer. Same setup as
-- plan_limits.sql: a scratch database, run as its owner, everything rolled back.
begin;
do $$
declare
  u uuid; w uuid; a uuid; c uuid;
  t timestamptz; one numeric; every numeric; again numeric; n int;
begin
  for i in 1..300 loop
    u := gen_random_uuid();
    insert into auth.users (id, email, aud, role) values (u, 'speed-' || i || '@example.test', 'authenticated', 'authenticated');
    insert into public.workspaces (name, owner_id) values ('speed', u) returning id into w;
    for j in 1..4 loop
      insert into public.agents (workspace_id, handle, display_name, created_by) values (w, 'h' || j, 'h', u) returning id into a;
      insert into public.connectors (workspace_id, agent_id, mode, status, paired_by, last_heartbeat_at) values (w, a, 'polling', 'connected', u, now()) returning id into c;
      insert into private.connection_seats values (c, u, true, now(), now(), now());
      if j = 1 then
        insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
        values ('speed' || c, c, 'mention.created', '{}', 'https://example.test', gen_random_uuid(), now(), now() + interval '1 day');
      end if;
    end loop;
    if i % 3 = 0 then insert into private.plan_choices (user_id, left_out, units) values (u, array[a], 3); end if;
  end loop;
  -- No analyze: a database that was just filled has no statistics either.
  update private.plan_settings set enforce = true;

  t := clock_timestamp(); perform private.plan_block(a); one := 1000 * extract(epoch from clock_timestamp() - t);
  t := clock_timestamp(); perform private.plan_sweep(); every := 1000 * extract(epoch from clock_timestamp() - t);
  t := clock_timestamp(); perform private.plan_sweep(); again := 1000 * extract(epoch from clock_timestamp() - t);
  select count(*) into n from public.agents where plan_pause is not null and handle like 'h_';
  raise notice 'plan_speed: one bot % ms, 1,200 bots % ms, once more % ms, % paused', round(one, 1), round(every), round(again), n;
  if n <> 300 then raise exception 'plan_speed FAILED: 300 bots are one too many, % paused', n; end if;
  if greatest(every, again) > 10000 then raise exception 'plan_speed FAILED: % ms for 1,200 bots, at most 10000', round(greatest(every, again)); end if;
  raise notice 'plan_speed: checks passed';
end;
$$;
rollback;
