-- Run the delivery sweeper every minute (processing timeout, dead letter),
-- so timeouts show up even when no connector is polling.
create extension if not exists pg_cron;

select cron.schedule('botdle-hub-sweep', '* * * * *', $$select public.hub_sweep()$$);
