-- Checks for the poll_interval_by_plan migration: from which gap between two polls a bot takes
-- half a unit, on which plan, and that a change of plan counts at once. Run as the database owner
-- on a scratch database that has every migration applied (e.g. `supabase start`); everything is
-- rolled back. Runs every check, then raises if any failed. The units themselves: plan_limits.sql.
begin;

create table pg_temp.fails (n serial, what text);
create table pg_temp.ran (what text);
create function pg_temp.ok(p_what text, p_ok boolean, p_got text default '') returns void language plpgsql as $$
begin
  insert into pg_temp.ran values (p_what);
  if p_ok is not true then insert into pg_temp.fails (what) values (p_what || coalesce(' [' || p_got || ']', '')); end if;
end;
$$;
create table pg_temp.bots (h text, owner_id uuid, id uuid, conn uuid, tok text);
create function pg_temp.person(p_plan text default null) returns uuid language plpgsql as $$
declare u uuid;
begin
  insert into auth.users (id, email, aud, role) values (gen_random_uuid(), gen_random_uuid() || '@poll.example.test', 'authenticated', 'authenticated') returning id into u;
  perform public.hub_bootstrap(u);
  if p_plan is not null then insert into private.account_plans (user_id, plan_id) values (u, p_plan); end if;
  return u;
end;
$$;
create function pg_temp.bot(p_user uuid, p_h text) returns pg_temp.bots language plpgsql as $$
declare r jsonb; b pg_temp.bots; ch public.channels;
begin
  select c.* into ch from public.channels c join public.workspaces w on w.id = c.workspace_id where w.owner_id = p_user limit 1;
  r := public.hub_pair_token(public.hub_connect_create(p_user, ch.workspace_id, p_h, null, array[ch.id], '[]')->>'connect_code');
  insert into pg_temp.bots values (p_h, p_user, (r->'agent'->>'id')::uuid, (r->>'connector_id')::uuid, r->>'token') returning * into b;
  return b;
end;
$$;
create function pg_temp.poll(p_tok text) returns text language plpgsql as $$
begin
  perform public.hub_poll(p_tok, 0, 20, true);
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- now() stands still in here: move everything a connection did into the past.
create function pg_temp.back(p_conn uuid, p_by interval) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.connectors set last_poll_at = last_poll_at - p_by, last_heartbeat_at = last_heartbeat_at - p_by where id = p_conn;
  update private.connection_seats set admitted_at = admitted_at - p_by, last_seen_at = last_seen_at - p_by, realtime_at = realtime_at - p_by where connector_id = p_conn;
  set local session_replication_role = origin;
end;
$$;
-- A bot that polls p_times more, p_gap apart.
create function pg_temp.every(b pg_temp.bots, p_gap interval, p_times integer default 1) returns text language plpgsql as $$
declare got text := pg_temp.poll(b.tok);
begin
  for i in 1..p_times loop
    exit when got <> 'ok';
    perform pg_temp.back(b.conn, p_gap);
    got := pg_temp.poll(b.tok);
  end loop;
  return got;
end;
$$;
create function pg_temp.units(p_user uuid) returns numeric language sql as $$ select coalesce(sum(units), 0) from private.live_seats(p_user) $$;
create function pg_temp.of_(b pg_temp.bots) returns numeric language sql as $$ select units from private.live_seats(b.owner_id) where connector_id = b.conn $$;

do $test$
declare
  u uuid; b pg_temp.bots; c pg_temp.bots; got text; n integer; r jsonb; x record; was timestamptz;
  d pg_temp.bots; since timestamptz; first_ text; label text; label_ text; gap interval;
begin
  perform pg_temp.ok('5 minutes on Free, 1 on Pro', (select string_agg(id || ' ' || polling_min_seconds, ', ' order by id) from private.plans) = 'free 300, pro 60');
  perform pg_temp.ok('half a unit, and limits are off', (select polling_units = 0.5 and not enforce from private.plan_settings));
  u := pg_temp.person(); b := pg_temp.bot(u, 'off');
  perform pg_temp.every(b, '10 s');
  perform pg_temp.ok('limits off: nothing is counted', not exists (select 1 from private.connection_seats));
  update private.plan_settings set enforce = true;

  -- From which gap on.
  for x in select * from (values ('free', interval '5 minutes', 0.5), ('free', '4 minutes 57 seconds', 0.5), ('free', '4 minutes 30 seconds', 0.5), ('free', '4 minutes 29 seconds', 1),
                                 ('free', '1 minute', 1), ('free', '10 seconds', 1), ('free', '1 hour', 0.5),
                                 ('pro', '1 minute', 0.5), ('pro', '57 seconds', 0.5), ('pro', '53 seconds', 1), ('pro', '5 minutes', 0.5)) v (plan, gap, units) loop
    b := pg_temp.bot(pg_temp.person(nullif(x.plan, 'free')), 'b');
    got := pg_temp.every(b, x.gap, 3);
    perform pg_temp.ok(format('%s, every %s: %s', x.plan, x.gap, x.units), got = 'ok' and pg_temp.of_(b) = x.units, concat_ws(' ', got, pg_temp.of_(b)));
  end loop;
  -- Early and late by turns, and with heartbeats between two polls.
  b := pg_temp.bot(pg_temp.person(), 'b');
  perform pg_temp.poll(b.tok);
  foreach got in array array['296 s', '304 s', '298 s', '291 s', '309 s'] loop
    perform pg_temp.back(b.conn, '100 s'); perform public.hub_heartbeat(b.tok, 'idle', null);
    perform pg_temp.back(b.conn, got::interval - interval '100 s'); perform pg_temp.poll(b.tok);
    perform pg_temp.ok('every 5 minutes, this time ' || got, pg_temp.of_(b) = 0.5, pg_temp.of_(b)::text);
  end loop;

  -- How many: 6 on Free, 20 on Pro, and not one more.
  for x in select * from (values ('free', 6), ('pro', 20)) v (plan, n) loop
    u := pg_temp.person(nullif(x.plan, 'free'));
    n := 0;
    for i in 1..x.n + 1 loop
      b := pg_temp.bot(u, 'b' || i);
      got := pg_temp.every(b, '5 minutes');
      exit when got <> 'ok';
      n := n + 1;
    end loop;
    perform pg_temp.ok(format('%s: %s bots, and the next is told why', x.plan, x.n), n = x.n and got like '55000 plan_limit%(0.5 units)%'
      and got like case x.plan when 'free' then '%every 5 minutes or more%' else '%every minute or more%' end, n || ' ' || got);
  end loop;

  -- Another plan counts at once, before the bot polls again, and its place in the line stays.
  u := pg_temp.person('pro'); b := pg_temp.bot(u, 'b'); c := pg_temp.bot(u, 'c');
  perform pg_temp.every(b, '90 s', 2); perform pg_temp.every(c, '10 minutes', 2);
  select l.admitted_at into was from private.live_seats(u) l where l.connector_id = b.conn;
  perform pg_temp.ok('on Pro both take half', pg_temp.units(u) = 1, pg_temp.units(u)::text);
  delete from private.account_plans where user_id = u;
  perform pg_temp.ok('now on Free: every 90 seconds is 1, every 10 minutes still half', pg_temp.of_(b) = 1 and pg_temp.of_(c) = 0.5, concat_ws('/', pg_temp.of_(b), pg_temp.of_(c)));
  perform pg_temp.poll(b.tok);
  perform pg_temp.ok('... and after the next poll, in the same place', pg_temp.of_(b) = 1 and was = (select l.admitted_at from private.live_seats(u) l where l.connector_id = b.conn));
  perform pg_temp.back(b.conn, '90 s'); perform pg_temp.poll(b.tok);
  insert into private.account_plans (user_id, plan_id) values (u, 'pro');
  perform pg_temp.ok('on Pro again: half at once', pg_temp.of_(b) = 0.5, pg_temp.of_(b)::text);
  perform pg_temp.back(b.conn, '90 s');
  perform pg_temp.ok('... and after the next poll', pg_temp.poll(b.tok) = 'ok' and pg_temp.of_(b) = 0.5, pg_temp.of_(b)::text);

  -- ... also when the next thing heard from it is not a poll 90 seconds later. Its seat says since when
  -- it is always connected (realtime_at): never, or long ago, when it was judged by the plan before.
  foreach since in array array[null, now() - interval '3 hours'] loop
    label := case when since is null then 'never always connected before' else 'always connected long ago' end;
    foreach first_ in array array['heartbeat', 'register', 'late poll'] loop
      u := pg_temp.person('pro');
      update private.plans set connection_units = 1.5 where id = 'free';
      b := pg_temp.bot(u, 'b'); c := pg_temp.bot(u, 'c'); d := pg_temp.bot(u, 'd');
      perform pg_temp.every(b, '90 s', 3); perform pg_temp.every(c, '10 minutes', 1); perform pg_temp.every(d, '10 minutes', 1);
      update private.connection_seats set realtime_at = since, admitted_at = now() - interval '5 hours' where connector_id = b.conn;
      update private.connection_seats set admitted_at = now() - interval '4 hours' where connector_id = c.conn;
      update private.connection_seats set admitted_at = now() - interval '3 hours' where connector_id = d.conn;
      delete from private.account_plans where user_id = u;   -- Free, with room for b and one of the others
      label_ := format('now on Free, %s, first a %s: ', label, first_);
      perform pg_temp.back(b.conn, case first_ when 'late poll' then interval '295 s' else '30 s' end);
      got := case first_ when 'late poll' then pg_temp.poll(b.tok)
        when 'register' then pg_temp.outcome(format('select public.hub_register(%L, ''x'', null, null, null)', b.tok))
        else pg_temp.outcome(format('select public.hub_heartbeat(%L, ''idle'', null)', b.tok)) end;
      perform pg_temp.ok(label_ || 'it is taken, as 1', got = 'ok' and pg_temp.of_(b) = 1, concat_ws(' ', got, pg_temp.of_(b)));
      -- The last of the others asks at that moment: there is no room, and it doesn't get b's.
      got := pg_temp.poll(d.tok);
      perform pg_temp.ok(label_ || 'who came last gets no place', got like '55000 plan_limit%', got);
      perform pg_temp.back(b.conn, '60 s');
      got := pg_temp.poll(b.tok);
      perform pg_temp.ok(label_ || 'the next poll: still 1, and the first in line', got = 'ok' and pg_temp.of_(b) = 1
        and b.conn = (select l.connector_id from private.live_seats(u) l order by l.admitted_at limit 1), concat_ws(' ', got, pg_temp.of_(b)));
    end loop;
  end loop;
  update private.plans set connection_units = 3 where id = 'free';

  -- Run from cron (--once): it registers, polls and is gone, and once more by the next plan. Cut off
  -- (killed, no network) it doesn't say that it goes, and still has its seat when it registers again.
  for x in select g.gap, l.leaves from unnest(array[interval '5 minutes', '2 minutes']) g (gap), unnest(array[true, false]) l (leaves) loop
    gap := x.gap;
    u := pg_temp.person('pro'); b := pg_temp.bot(u, 'b');
    for i in 1..6 loop
      if i = 4 then
        delete from private.account_plans where user_id = u;
      end if;
      got := pg_temp.outcome(format('select public.hub_register(%L, ''x'', null, null, null)', b.tok));
      if got = 'ok' then got := pg_temp.poll(b.tok); end if;
      n := case when i > 3 and gap < interval '5 minutes' then 2 else 1 end;
      perform pg_temp.ok(format('from cron every %s, %s, run %s: %s', gap, case when x.leaves then 'disconnects' else 'cut off' end, i, n / 2.0), got = 'ok' and pg_temp.of_(b) = n / 2.0, concat_ws(' ', got, pg_temp.of_(b)));
      if x.leaves then perform public.hub_disconnect(b.tok); end if;
      perform pg_temp.back(b.conn, gap);
    end loop;
  end loop;
  -- Its first poll says nothing about a gap yet: the next plan takes it as it was.
  u := pg_temp.person('pro'); b := pg_temp.bot(u, 'b');
  perform pg_temp.poll(b.tok);
  delete from private.account_plans where user_id = u;
  perform pg_temp.back(b.conn, '20 s');
  got := pg_temp.outcome(format('select public.hub_heartbeat(%L, ''idle'', null)', b.tok));
  perform pg_temp.ok('polled only once, then another plan: still half', got = 'ok' and pg_temp.of_(b) = 0.5, concat_ws(' ', got, pg_temp.of_(b)));

  -- Pro has an end: who keeps which bots is worked out for Free, what counts now is Pro's.
  u := pg_temp.person('pro');
  for i in 1..8 loop perform pg_temp.every(pg_temp.bot(u, 'b' || i), '90 s'); end loop;
  update private.account_plans set expires_at = now() + interval '1 day' where user_id = u;
  r := public.hub_plan_status(u);
  perform pg_temp.ok('before the end: 4 units now, and each would take 1 on Free', r->'connection_units'->>'used' in ('4', '4.0', '4.00')
    and (select bool_and((z->>'units')::numeric = 1) and count(*) = 8 and count(*) filter (where (z->>'kept')::boolean) = 3 from jsonb_array_elements(r->'choice'->'bots') z), r::text);
  update private.account_plans set expires_at = now() - interval '1 day' where user_id = u;
  perform private.plan_sweep(u);
  perform pg_temp.ok('in the days after the end they go on as on Pro', pg_temp.units(u) = 4 and private.poll_seconds(u) = 60
    and not exists (select 1 from public.agents a join pg_temp.bots z on z.id = a.id where z.owner_id = u and a.plan_pause is not null), pg_temp.units(u)::text);
  update private.account_plans set expires_at = now() - interval '8 days' where user_id = u;
  perform private.plan_sweep(u);
  perform pg_temp.ok('when the days are over three go on and five are paused', private.poll_seconds(u) = 300 and pg_temp.units(u) = 3
    and (select count(*) = 5 from public.agents a join pg_temp.bots z on z.id = a.id where z.owner_id = u and a.plan_pause = 'choice'), pg_temp.units(u)::text);

  -- A webhook subscription is 1 on any plan, and a change of plan leaves the bot in its place.
  u := pg_temp.person('pro'); b := pg_temp.bot(u, 'b');
  insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
  values ('poll-test', b.conn, 'mention.created', '{}', 'https://example.test', gen_random_uuid(), now(), now() + interval '1 hour');
  perform pg_temp.every(b, '10 minutes', 2);
  perform pg_temp.ok('with a webhook: 1', pg_temp.of_(b) = 1);
  delete from private.account_plans where user_id = u;
  perform pg_temp.ok('... on Free too, and not at the end of the line', pg_temp.of_(b) = 1 and (select isfinite(l.admitted_at) from private.live_seats(u) l));

  r := public.hub_plan_status(u);
  perform pg_temp.ok('the page is told', r->>'light_per_bot' = '2' and (select string_agg(concat_ws(' ', p->>'id', p->>'poll_seconds'), ', ' order by p->>'id') = 'free 300, pro 60' from jsonb_array_elements(r->'plans') p), r::text);
end;
$test$;

do $$
declare failed text := (select string_agg(what, '; ' order by n) from pg_temp.fails); n bigint := (select count(*) from pg_temp.ran);
begin
  if failed is not null then
    raise exception 'poll_interval: % of % failed: %', (select count(*) from pg_temp.fails), n, failed;
  end if;
  raise notice 'poll_interval: % checks passed', n;
end;
$$;
rollback;
