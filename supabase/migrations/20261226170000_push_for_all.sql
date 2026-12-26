-- Notifications are for everyone, not only for the people in private.push_people. They stay
-- off until the owner runs `select private.push_start();`: `enabled` is not touched here.
-- The list is kept. It counts again if open_to_all is ever set back to false.
alter table private.push_setup alter column open_to_all set default true;
update private.push_setup set open_to_all = true where only_row;

-- With everyone's rows of a day in it, the clean-up of every minute (private.push_tick) read the
-- whole table to find what is older than that.
create index push_deliveries_created_idx on private.push_deliveries (created_at);
