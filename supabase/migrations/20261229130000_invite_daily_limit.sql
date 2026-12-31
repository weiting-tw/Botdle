-- At most 20 accounts a day are opened by invite codes, all codes together
-- (private.invite_settings.open_per_day). A person gives away 3 codes, and each account
-- can give away 3 more, so without this nothing holds back how fast that goes.
--
--   A day      begins at midnight in Taipei.
--   Counted    when hub_invite_open says yes, in a row of its own: deleting an account or a
--              code makes no room. An address that has an account counts as well, as it does
--              for the 3 addresses of a code, or the count would tell which ones have one.
--              Only when Auth says that it did not make the account is its place given back.
--   Full       the code is not used up and works again the next day. Who was opened already
--              can ask again and sign in.
--
-- Nothing changes for who has an account, and invite codes stay off (20261229060000).
set local lock_timeout = '800ms'; -- when a table is busy this gives up, not somebody's request; then apply it again

alter table private.invite_settings add column open_per_day integer not null default 20 check (open_per_day >= 0);

-- How many, and not who: a number for each day.
create table private.invite_open_days (
  day date primary key,
  opened integer not null check (opened >= 0)
);
revoke all on private.invite_open_days from public, anon, authenticated;
grant select, insert, update, delete on private.invite_open_days to service_role;

create function private.invite_day(p_at timestamptz default now())
returns date
language sql
stable
set search_path = ''
as $$ select (p_at at time zone 'Asia/Taipei')::date $$;
revoke all on function private.invite_day(timestamptz) from public, anon, authenticated;
grant execute on function private.invite_day(timestamptz) to service_role;

-- As in 20261229060000, and full: no more accounts today. The row of the day is locked by
-- whoever takes a place, so two codes can't both get the last one.
create or replace function public.hub_invite_open(p_code text, p_email text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c private.invite_codes;
  o private.invite_openings;
  who uuid;
  st text;
begin
  select * into c from private.invite_codes where code_hash = private.hub_sha256(private.hub_norm_code(p_code)) for update; -- one at a time, or more than 3 get through
  st := case when private.invite_opens(c) then private.invite_code_status(c) else 'off' end;
  if st <> 'ok' then
    return jsonb_build_object('status', st);
  end if;
  who := private.user_by_email(p_email);
  if who is not null then perform private.invite_found(p_user_id => who); end if;
  update private.invite_openings set opened_at = now() where code_id = c.id and user_id = who; -- asked again: 7 days from now
  if found then
    return jsonb_build_object('status', 'ok');
  end if;
  if (select count(*) from private.invite_openings x where x.code_id = c.id) >= 3 then
    return jsonb_build_object('status', 'too_many');
  end if;
  insert into private.invite_open_days as d (day, opened) select private.invite_day(), 1 from private.invite_settings s where s.open_per_day > 0
    on conflict (day) do update set opened = d.opened + 1 where d.opened < (select s.open_per_day from private.invite_settings s);
  if not found then
    return jsonb_build_object('status', 'full');
  end if;
  insert into private.invite_openings (code_id, user_id) values (c.id, who) returning * into o;
  return jsonb_strip_nulls(jsonb_build_object('status', 'ok', 'opening', case when who is null then o.id end));
end;
$$;

-- As in 20261229060000, and an account that Auth did not make gives its place back.
create or replace function public.hub_invite_opened(p_opening uuid, p_user_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  o private.invite_openings;
begin
  select * into o from private.invite_openings where id = p_opening and user_id is null;
  perform 1 from private.invite_codes where id = o.code_id for update; -- as hub_invite_open: one at a time
  if p_user_id is null then
    perform private.invite_found(o.id) where o.id is not null;
    delete from private.invite_openings where id = o.id and user_id is null;
    if found then
      update private.invite_open_days set opened = opened - 1 where day = private.invite_day(o.opened_at) and opened > 0;
    end if;
  else
    delete from private.invite_openings where code_id = o.code_id and user_id = p_user_id and id <> o.id;
    update private.invite_openings set user_id = p_user_id where id = o.id and user_id is null;
  end if;
end;
$$;
