-- Bots get more room to discuss: the default per-channel hop limit goes from
-- 5 to 10, and channels still on the old default move to 10. The owner can
-- change it per channel on the web page (1 to 20, the existing check).
alter table public.channels alter column hop_limit set default 10;
update public.channels set hop_limit = 10 where hop_limit = 5;
