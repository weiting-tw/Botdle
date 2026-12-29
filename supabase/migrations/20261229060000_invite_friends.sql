-- A person's own invite code opens the account of the friend who got it. OFF until
-- private.invite_settings.open_accounts is true; member_codes_enabled (20261224150902)
-- says whether people have codes to give away.
--
--   Sign-up    stays closed in Supabase Auth. The api makes the account, and only after
--              hub_invite_open said that the code is good. Without one there is no account
--              and no sign-in mail.
--   Codes      that work once. A trial code for a hundred people would be open sign-up for
--              whoever finds it; its people are added by hand as before.
--   Opening    does not use the code up: anyone can type any address, so nobody has shown
--              yet that it is theirs. Signing in does (the mail), and only then
--              hub_invite_redeem uses the code, without it being typed again, on any device.
--   Typos      a code opens at most 3 accounts, and lets in only the first who signs in. The
--              others stay out of every workspace, a link into somebody's included
--              (workspace_members_need_invite). An account that nobody signed
--              in to is deleted after 7 days, for its address was perhaps someone else's.
--   Failures   the account itself says that a code made it, from the moment it exists.
--
-- Which invites worked: invite_redemptions.first_reply_at, when the friend's own bot
-- answered someone. The person who invited sees that, and not who it was: no name, no
-- address. Nothing is given for it yet.
set local lock_timeout = '800ms'; -- when a table is busy this gives up, not somebody's request; then apply it again

alter table private.invite_settings add column open_accounts boolean not null default false;
alter table private.invite_redemptions add column first_reply_at timestamptz;
create index invite_redemptions_code_idx on private.invite_redemptions (code_id);
create index invite_redemptions_waiting_idx on private.invite_redemptions (user_id) where first_reply_at is null;
create index invite_codes_created_by_idx on private.invite_codes (created_by) where by_member;

create table private.invite_openings (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references private.invite_codes (id) on delete cascade,
  -- null until the api has made the account.
  user_id uuid references auth.users (id) on delete cascade,
  opened_at timestamptz not null default now()
);
create unique index invite_openings_once_idx on private.invite_openings (code_id, user_id);
create index invite_openings_user_idx on private.invite_openings (user_id, opened_at desc);
revoke all on private.invite_openings from public, anon, authenticated;
grant select, insert, update, delete on private.invite_openings to service_role;

-- service_role can't read auth.users. Auth keeps addresses in lower case.
create function private.user_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$ select u.id from auth.users u where u.email = lower(p_email) and u.deleted_at is null order by u.created_at limit 1 $$;

-- A code made this account; nobody added it by hand. Written on the account itself, as the api
-- makes it, because what comes after that can fail. People can't change their app metadata.
create function private.made_by_invite(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select exists (select 1 from auth.users u where u.id = p_user_id and u.raw_app_meta_data ? 'invite_opening') $$;

-- The opening that made an account, when the api could not say so any more.
create function private.invite_found(p_opening uuid default null, p_user_id uuid default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.invite_openings o set user_id = u.id from auth.users u
   where o.user_id is null and u.raw_app_meta_data->>'invite_opening' = o.id::text
     and (p_opening is null or o.id = p_opening) and (p_user_id is null or u.id = p_user_id)
     and not exists (select 1 from private.invite_openings x where x.code_id = o.code_id and x.user_id = u.id);
$$;

-- The person connected a bot of their own (@echo, which every account starts with, runs
-- in Botdle and is not one), and it answered someone.
create function private.own_bot_answered(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.connectors c
    join public.messages m on m.workspace_id = c.workspace_id and m.sender_connector_id = c.id
    where c.paired_by = p_user_id and m.sender_kind = 'agent' and m.reply_to_id is not null and m.type <> 'status'
      and not exists (select 1 from private.hosted_connectors h where h.connector_id = c.id));
$$;

-- Why a code can't be used, or 'ok'. A person's codes end with their account.
create function private.invite_code_status(c private.invite_codes)
returns text
language sql
stable
set search_path = ''
as $$
  select case when c.id is null then 'invalid' when c.revoked_at is not null or (c.by_member and c.created_by is null) then 'revoked'
              when c.uses >= c.max_uses then 'used_up' when c.expires_at <= now() then 'expired' else 'ok' end;
$$;

-- May this code open accounts now: both switches, and codes that are needed and work once.
create function private.invite_opens(c private.invite_codes)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from private.invite_settings s
    where s.open_accounts and s.required_from <= now() and (s.member_codes_enabled or not coalesce(c.by_member, false)))
    and coalesce(c.max_uses, 1) = 1;
$$;

-- ---------------------------------------------------------------------------
-- Before there is an account: the api calls these for anyone who has a code.
-- No limit on guessing: a code has over 110 bits.
-- ---------------------------------------------------------------------------
-- {status: ok | off | invalid | revoked | used_up | expired, invited_by?}
-- invited_by: the name that person has in a workspace of their own, never the one they have in
-- somebody else's, nor a part of their address.
create function public.hub_invite_look(p_code text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c private.invite_codes;
  st text;
begin
  select * into c from private.invite_codes where code_hash = private.hub_sha256(private.hub_norm_code(p_code));
  st := case when private.invite_opens(c) then private.invite_code_status(c) else 'off' end;
  return jsonb_strip_nulls(jsonb_build_object('status', st, 'invited_by', case when st = 'ok' and c.by_member then (
    select m.display_name from public.workspace_members m join public.workspaces w on w.id = m.workspace_id and w.owner_id = m.user_id
    where m.user_id = c.created_by and m.display_name is not null order by m.created_at limit 1) end));
end;
$$;

-- The same, and too_many: this code opened 3 accounts already. ok with `opening`: make
-- the account, with `opening` in its app metadata as invite_opening, and tell hub_invite_opened. ok without: the address has an account. Such an
-- address counts as well, or a code would tell which addresses are in Botdle.
create function public.hub_invite_open(p_code text, p_email text)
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
  insert into private.invite_openings (code_id, user_id) values (c.id, who) returning * into o;
  return jsonb_strip_nulls(jsonb_build_object('status', 'ok', 'opening', case when who is null then o.id end));
end;
$$;

-- What became of it: the account, or null when Auth did not say that it made one. It may have
-- made it all the same. Another request for the
-- same address may have found the account before this one could say that it made it.
create function public.hub_invite_opened(p_opening uuid, p_user_id uuid)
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
  else
    delete from private.invite_openings where code_id = o.code_id and user_id = p_user_id and id <> o.id;
    update private.invite_openings set user_id = p_user_id where id = o.id and user_id is null;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- After signing in
-- ---------------------------------------------------------------------------
-- As in 20261224150902, and: without a code it takes the one that opened the account;
-- 'none' when there is none. That is no guess, so it is not counted as a try. Such a code
-- may have run out since the account was opened.
create or replace function public.hub_invite_redeem(p_user_id uuid, p_code text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.invite_settings;
  c private.invite_codes;
  v_email text;
  until timestamptz;
  now_on text;
  st text;
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  select * into s from private.invite_settings;
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text));
  perform private.invite_found(p_user_id => p_user_id);
  if p_code is null then
    if not private.needs_invite(p_user_id) then
      return jsonb_build_object('status', 'none');
    end if;
    select x.* into c from private.invite_openings o join private.invite_codes x on x.id = o.code_id
     where o.user_id = p_user_id order by private.invite_code_status(x) in ('ok', 'expired') desc, o.opened_at desc limit 1 for update of x;
    if c.id is null then
      return jsonb_build_object('status', 'none');
    end if;
  else
    delete from private.invite_attempts where user_id = p_user_id and at < now() - interval '1 day';
    if (select count(*) from private.invite_attempts a
        where a.user_id = p_user_id and a.at > now() - interval '10 minutes') >= s.attempts_per_10_minutes then
      return jsonb_build_object('status', 'rate_limited');
    end if;
    insert into private.invite_attempts (user_id) values (p_user_id);
    select * into c from private.invite_codes
     where code_hash = private.hub_sha256(private.hub_norm_code(p_code)) for update;
  end if;
  st := private.invite_code_status(c);
  -- Switched off: the accounts that it opened and that are not in yet stay out as well.
  -- A code for many people opens no accounts, and still lets them in.
  if c.max_uses = 1 and not private.invite_opens(c) and private.made_by_invite(p_user_id) and private.needs_invite(p_user_id) then
    st := 'off';
  end if;
  if st <> 'ok' and not (st = 'expired' and p_code is null) then
    return jsonb_build_object('status', st);
  end if;

  v_email := private.user_email(p_user_id);
  if c.kind = 'free' then
    if exists (select 1 from private.invite_redemptions r where r.user_id = p_user_id) then
      return jsonb_build_object('status', 'already_redeemed');
    end if;
  elsif v_email is null then
    return jsonb_build_object('status', 'no_email');
  end if;
  -- On a plan already: a trial adds nothing. But who can't get in without a code
  -- gets in with this one, on the plan they have.
  select t.source, t.expires_at into now_on, until from private.account_term(p_user_id) t;
  if c.kind = 'trial' and now_on <> 'default'
     and (not private.needs_invite(p_user_id) or exists (select 1 from public.workspaces w where w.owner_id = p_user_id)) then
    return jsonb_build_object('status', 'already_on_plan');
  end if;

  begin
    insert into private.invite_redemptions (code_id, user_id, kind, email, email_normalized)
    values (c.id, p_user_id, c.kind, v_email, private.normalize_email(v_email));
  exception when unique_violation then
    return jsonb_build_object('status', 'trial_used');
  end;
  update private.invite_codes set uses = uses + 1 where id = c.id;
  if c.kind = 'trial' and now_on = 'default' then
    until := now() + make_interval(days => s.trial_days);
    insert into private.account_plans (user_id, plan_id, expires_at, source)
    values (p_user_id, s.trial_plan, until, 'trial')
    on conflict (user_id) do update
      set plan_id = excluded.plan_id, expires_at = excluded.expires_at, source = excluded.source, leaving = false, updated_at = now();
  end if;
  return jsonb_build_object('status', 'ok', 'kind', c.kind)
    || case when c.kind = 'trial' then jsonb_build_object('plan', (private.account_plan(p_user_id)).id, 'expires_at', until) else '{}'::jsonb end;
end;
$$;

-- A link into somebody's workspace lets in everyone who has an account, and codes make
-- accounts: one code would bring in 3 people that way, and go on being unused. So joining
-- uses up the code that made the account, and without one that still counts there is no
-- way in. Nobody else is asked: accounts added by hand, or in before.
create function private.workspace_members_need_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.made_by_invite(new.user_id) and private.needs_invite(new.user_id)
     and public.hub_invite_redeem(new.user_id, null)->>'status' <> 'ok' then
    raise exception 'invite_required: enter an invite code to start using Botdle' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger workspace_members_need_invite before insert on public.workspace_members
  for each row execute function private.workspace_members_need_invite();

-- As in 20261224150902, and: codes are for people whose own bot has answered (`ready`).
-- Having a workspace was enough, so one person could open accounts with their own codes
-- and get more codes with each. `invites` has the codes that are out or worked, without
-- the code and without who used it: state open | joined | connected. A code that was taken
-- back unused comes back like one that ran out, but only 10 can be made in 30 days: each
-- can open accounts.
create or replace function public.hub_invite_mine(p_user_id uuid, p_create boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.invite_settings;
  n integer;
  code text;
  until timestamptz;
  ready boolean;
begin
  select * into s from private.invite_settings;
  if not s.member_codes_enabled and not p_create then
    return jsonb_build_object('enabled', false);
  end if;
  if not s.member_codes_enabled or not exists (select 1 from public.workspaces w where w.owner_id = p_user_id) then
    raise exception 'you have no invite codes to give away' using errcode = '42501';
  end if;
  ready := private.own_bot_answered(p_user_id);
  if p_create and not ready then
    raise exception 'invite_not_ready: connect a bot of your own and get its first reply, then you can invite people' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text));
  select s.member_codes - count(*) into n from private.invite_codes c
   where c.created_by = p_user_id and c.by_member
     and (c.uses > 0 or (c.expires_at > now() and c.revoked_by is distinct from p_user_id));
  if p_create then
    if n <= 0 then
      raise exception 'invite_none_left: you gave away all your invite codes' using errcode = '54000';
    end if;
    if (select count(*) from private.invite_codes c
        where c.created_by = p_user_id and c.by_member and c.created_at > now() - interval '30 days') >= 10 then
      raise exception 'invite_too_many: you made 10 invite codes in 30 days, wait before you make another' using errcode = '54000';
    end if;
    code := private.invite_new_code();
    until := now() + make_interval(days => s.valid_days);
    insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at, created_by, by_member)
    values (private.hub_sha256(private.hub_norm_code(code)), left(code, 4), 'free', 1, until, p_user_id, true);
    n := n - 1;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('enabled', true, 'left', greatest(n, 0), 'code', code, 'expires_at', until, 'ready', ready,
    'invites', (
      select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', c.id, 'created_at', c.created_at,
        'expires_at', case when c.uses = 0 then c.expires_at end,
        'state', case when c.uses = 0 then 'open'
                      when r.first_reply_at is not null or private.own_bot_answered(r.user_id) then 'connected' else 'joined' end))
        order by c.created_at desc), '[]'::jsonb)
      from private.invite_codes c left join private.invite_redemptions r on r.code_id = c.id
      where c.created_by = p_user_id and c.by_member and (c.uses > 0 or (c.revoked_at is null and c.expires_at > now())))));
end;
$$;

-- An unused code of one's own, taken back: a link sent to the wrong person, or lost, as it
-- is shown once. An account that it opened and that nobody signed in to goes with the sweep.
create function public.hub_invite_take_back(p_user_id uuid, p_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text));
  update private.invite_codes c
     set revoked_at = now(), revoked_by = p_user_id, revoke_reason = 'taken back by the person who made it'
   where c.id = p_id and c.created_by = p_user_id and c.by_member and c.uses = 0 and c.revoked_at is null;
  if not found then
    raise exception 'invite_gone: this invite was used or taken back already' using errcode = '55000';
  end if;
  return public.hub_invite_mine(p_user_id, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Every 10 minutes
-- ---------------------------------------------------------------------------
-- Kept on the redemption, not looked up later: it stays when the friend deletes the bot
-- or the account.
create function private.invite_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.invite_redemptions r set first_reply_at = now()
   where r.first_reply_at is null and r.user_id is not null and private.own_bot_answered(r.user_id);
  perform private.invite_found();
  -- Locked first: a code that opens one of them at this moment is waited for, and seen below.
  perform 1 from auth.users u where u.last_sign_in_at is null and u.created_at < now() - interval '7 days'
     and u.raw_app_meta_data ? 'invite_opening' for update;
  perform 1 from private.invite_openings o join auth.users u on u.id = o.user_id
   where u.last_sign_in_at is null and u.created_at < now() - interval '7 days' and u.raw_app_meta_data ? 'invite_opening' for update of o;
  -- Only accounts that a code made, that no code opened in the last 7 days, that nobody ever
  -- signed in to, and that are in nothing.
  delete from auth.users u
   where u.raw_app_meta_data ? 'invite_opening' and u.created_at < now() - interval '7 days' and u.last_sign_in_at is null
     and not exists (select 1 from private.invite_openings x where x.user_id = u.id and x.opened_at >= now() - interval '7 days')
     and not exists (select 1 from private.invite_redemptions r where r.user_id = u.id)
     and not exists (select 1 from public.workspace_members m where m.user_id = u.id);
  -- The api stopped before there was an account.
  delete from private.invite_openings o where o.user_id is null and o.opened_at < now() - interval '1 hour';
end;
$$;
select cron.schedule('botdle-invites', '*/10 * * * *', $$select private.invite_sweep()$$);

revoke all on function
  private.user_by_email(text), private.made_by_invite(uuid), private.invite_found(uuid, uuid), private.own_bot_answered(uuid), private.invite_code_status(private.invite_codes), private.invite_opens(private.invite_codes), private.invite_sweep(),
  private.workspace_members_need_invite(),
  public.hub_invite_look(text), public.hub_invite_open(text, text), public.hub_invite_opened(uuid, uuid), public.hub_invite_take_back(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  private.user_by_email(text), private.made_by_invite(uuid), private.invite_found(uuid, uuid), private.own_bot_answered(uuid), private.invite_code_status(private.invite_codes), private.invite_opens(private.invite_codes),
  public.hub_invite_look(text), public.hub_invite_open(text, text), public.hub_invite_opened(uuid, uuid), public.hub_invite_take_back(uuid, uuid)
to service_role;
