-- Less to do while nothing happens.

-- hub_sweep() runs on every poll. Its time-out update found the events in
-- flight by reading all of delivery_events, which only grows. This index holds
-- just the ones in flight. (Its dead-letter update has delivery_events_pending_idx.)
create index delivery_events_in_flight_idx
  on public.delivery_events (updated_at)
  where state in ('delivered', 'accepted', 'processing');

-- pg_cron keeps a row for every run and never removes one; the jobs here add
-- thousands a day. Keep three days. RLS shows a role only the runs of its own
-- jobs, and all of ours belong to postgres.
select cron.schedule('botdle-cron-history', '23 3 * * *',
  $$delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval '3 days'$$);

-- The web page now reads everything once a minute instead of every 15 seconds.
-- A channel made or changed by someone else comes with no write to a table that
-- is already published, so publish channels too. Row Level Security applies to
-- what each subscriber is sent.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'channels') then
    alter publication supabase_realtime add table public.channels;
  end if;
end;
$$;
