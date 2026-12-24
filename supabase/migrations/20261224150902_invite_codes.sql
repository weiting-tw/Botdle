-- Invite codes. OFF until private.invite_settings is filled in:
--   required_from      people who signed up at or after this time need a code
--                      before they get a workspace; null = nobody does. Accounts
--                      from before it never need one.
--   admin_user_id      the one person who manages the codes; null = nobody can.
--                      A person, not a role: everyone is the owner of their own
--                      workspace, and could hand themselves trials.
--   member_codes_enabled  every account may make member_codes free codes too.
--
-- Codes: free (one use) lets a person in; trial (max_uses) also puts their
-- account on a plan for some days. Only a hash is kept. Taking codes back does
-- not end trials that already started.
--
-- A refused code is an answer, not an exception: raising would roll back the
-- record of the attempt, and with it the limit on guessing.

create table private.invite_settings (
  only_row boolean primary key default true check (only_row),
  required_from timestamptz,
  admin_user_id uuid references auth.users (id) on delete set null,
  member_codes_enabled boolean not null default false,
  member_codes integer not null default 3 check (member_codes >= 0),
  valid_days integer not null default 30 check (valid_days between 1 and 365),
  trial_plan text not null default 'pro' references private.plans (id),
  trial_days integer not null default 14 check (trial_days between 1 and 365),
  attempts_per_10_minutes integer not null default 5 check (attempts_per_10_minutes > 0)
);
insert into private.invite_settings default values;

create table private.invite_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  -- The first characters, to tell codes apart in a list.
  code_prefix text not null,
  kind text not null check (kind in ('free', 'trial')),
  -- Codes made for one purpose, taken back together if they leak.
  label text not null default '' check (char_length(label) <= 80),
  max_uses integer not null check (max_uses between 1 and 10000),
  uses integer not null default 0 check (uses between 0 and max_uses),
  expires_at timestamptz not null,
  created_by uuid references auth.users (id) on delete set null,
  -- One of a person's own codes (hub_invite_mine).
  by_member boolean not null default false,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  revoke_reason text check (char_length(revoke_reason) between 1 and 500),
  check (kind = 'trial' or max_uses = 1),
  check ((revoked_at is null) = (revoke_reason is null))
);

-- Kept when the account is deleted, so that its address gets no second trial.
create table private.invite_redemptions (
  id bigint generated always as identity primary key,
  code_id uuid not null references private.invite_codes (id),
  user_id uuid references auth.users (id) on delete set null,
  kind text not null check (kind in ('free', 'trial')),
  email text,
  email_normalized text,
  redeemed_at timestamptz not null default now()
);
create unique index invite_redemptions_trial_email_idx on private.invite_redemptions (email_normalized) where kind = 'trial';
create unique index invite_redemptions_trial_user_idx on private.invite_redemptions (user_id) where kind = 'trial';
create index invite_redemptions_user_idx on private.invite_redemptions (user_id);

create table private.invite_attempts (
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index invite_attempts_user_idx on private.invite_attempts (user_id, at);

revoke all on private.invite_settings, private.invite_codes, private.invite_redemptions, private.invite_attempts
  from public, anon, authenticated;
grant select on private.invite_settings to service_role;
grant select, insert, update on private.invite_codes, private.invite_redemptions to service_role;
grant select, insert, delete on private.invite_attempts to service_role;

-- One person's addresses at Gmail: dots and +tags don't matter there, and
-- googlemail.com is the same mailbox. Other providers have other rules, so any
-- other address is left exactly as it is.
create function private.normalize_email(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when lower(split_part(p_email, '@', 2)) in ('gmail.com', 'googlemail.com')
    then replace(split_part(split_part(lower(p_email), '@', 1), '+', 1), '.', '') || '@gmail.com'
    else p_email end;
$$;

-- service_role can't read auth.users.
create function private.user_email(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select nullif(u.email, '') from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null $$;

-- The person signed up when codes were needed, and has not redeemed one.
create function private.needs_invite(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.invite_settings s join auth.users u on u.id = p_user_id
                 where s.required_from is not null and coalesce(u.created_at, now()) >= s.required_from)
     and not exists (select 1 from private.invite_redemptions r where r.user_id = p_user_id);
$$;

-- On the table, not in hub_bootstrap: signed-in people may insert a workspace
-- themselves (workspaces_insert).
create function private.workspaces_need_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.needs_invite(new.owner_id) then
    raise exception 'invite_required: enter an invite code to start using Botdle' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger workspaces_need_invite
  before insert on public.workspaces
  for each row execute function private.workspaces_need_invite();

-- ---------------------------------------------------------------------------
-- Managing codes
-- ---------------------------------------------------------------------------
create function private.invite_admin(p_user_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from private.invite_settings s where s.admin_user_id = p_user_id) then
    raise exception 'only the person who manages invite codes can do this' using errcode = '42501';
  end if;
end;
$$;

-- In the log of the person's own workspace; the codes say who and when too.
create function private.invite_audit(p_user_id uuid, p_action text, p_detail jsonb)
returns void
language sql
set search_path = ''
as $$
  select private.hub_audit(w.id, 'human', p_user_id, null, null, p_action, 'invite', null, p_detail)
  from public.workspaces w where w.owner_id = p_user_id order by w.created_at limit 1;
$$;

-- 24 characters out of 28: over 110 bits.
create function private.invite_new_code()
returns text
language sql
volatile
set search_path = ''
as $$ select private.hub_user_code() || '-' || private.hub_user_code() || '-' || private.hub_user_code() $$;

-- The codes themselves are shown in this answer only.
create function public.hub_invite_create(
  p_user_id uuid, p_kind text, p_count integer, p_label text, p_max_uses integer, p_valid_days integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.invite_settings;
  n integer := coalesce(p_count, 1);
  uses integer := coalesce(p_max_uses, 1);
  days integer;
  code text;
  codes jsonb := '[]'::jsonb;
  c private.invite_codes;
begin
  perform private.invite_admin(p_user_id);
  select * into s from private.invite_settings;
  days := coalesce(p_valid_days, s.valid_days);
  if p_kind is null or p_kind not in ('free', 'trial') then
    raise exception 'kind must be free or trial' using errcode = '22023';
  elsif n not between 1 and 100 then
    raise exception 'count must be 1 to 100' using errcode = '22023';
  elsif p_kind = 'free' and uses <> 1 then
    raise exception 'a free code works once' using errcode = '22023';
  elsif uses not between 1 and 10000 then
    raise exception 'max_uses must be 1 to 10000' using errcode = '22023';
  elsif days not between 1 and (case when p_kind = 'free' then s.valid_days else 365 end) then
    raise exception 'valid_days is out of range' using errcode = '22023';
  end if;
  for i in 1..n loop
    code := private.invite_new_code();
    insert into private.invite_codes (code_hash, code_prefix, kind, label, max_uses, expires_at, created_by)
    values (private.hub_sha256(private.hub_norm_code(code)), left(code, 4), p_kind, left(coalesce(trim(p_label), ''), 80),
            uses, now() + make_interval(days => days), p_user_id)
    returning * into c;
    codes := codes || jsonb_build_object('id', c.id, 'code', code);
  end loop;
  perform private.invite_audit(p_user_id, 'invite.created',
    jsonb_build_object('kind', p_kind, 'count', n, 'label', c.label, 'max_uses', uses));
  return jsonb_build_object('kind', p_kind, 'label', c.label, 'max_uses', uses, 'expires_at', c.expires_at, 'codes', codes);
end;
$$;

create function public.hub_invite_list(p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  perform private.invite_admin(p_user_id);
  return jsonb_build_object('codes', (
    select coalesce(jsonb_agg(to_jsonb(c) - 'code_hash' order by c.created_at desc), '[]'::jsonb)
    from (select * from private.invite_codes order by created_at desc limit 1000) c));
end;
$$;

-- By id, or every code with a label.
create function public.hub_invite_revoke(p_user_id uuid, p_ids uuid[], p_label text, p_reason text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_reason text := left(nullif(trim(p_reason), ''), 500);
  v_label text := nullif(left(trim(p_label), 80), ''); -- as it was kept
  done jsonb;
begin
  perform private.invite_admin(p_user_id);
  if v_reason is null then
    raise exception 'say why (reason)' using errcode = '22023';
  end if;
  if (coalesce(cardinality(p_ids), 0) = 0) = (v_label is null) then
    raise exception 'give either ids or a label' using errcode = '22023';
  end if;
  with t as (
    update private.invite_codes c
       set revoked_at = now(), revoked_by = p_user_id, revoke_reason = v_reason
     where c.revoked_at is null and (c.id = any (p_ids) or c.label = v_label)
    returning c.id
  )
  select coalesce(jsonb_agg(t.id), '[]'::jsonb) into done from t;
  perform private.invite_audit(p_user_id, 'invite.revoked',
    jsonb_build_object('ids', done, 'label', v_label, 'reason', v_reason));
  return jsonb_build_object('revoked', jsonb_array_length(done), 'ids', done);
end;
$$;

-- A person's own free codes, while member_codes_enabled: how many are left, and
-- with p_create one more. A code that nobody used in time comes back. Only for
-- someone who is in already, or a person without a code could make their own.
create function public.hub_invite_mine(p_user_id uuid, p_create boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s private.invite_settings;
  n integer;
  code text;
  until timestamptz;
begin
  select * into s from private.invite_settings;
  if not s.member_codes_enabled and not p_create then
    return jsonb_build_object('enabled', false);
  end if;
  if not s.member_codes_enabled or not exists (select 1 from public.workspaces w where w.owner_id = p_user_id) then
    raise exception 'you have no invite codes to give away' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text));
  select s.member_codes - count(*) into n from private.invite_codes c
   where c.created_by = p_user_id and c.by_member and (c.uses > 0 or c.revoked_at is not null or c.expires_at > now());
  if p_create then
    if n <= 0 then
      raise exception 'invite_none_left: you gave away all your invite codes' using errcode = '54000';
    end if;
    code := private.invite_new_code();
    until := now() + make_interval(days => s.valid_days);
    insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at, created_by, by_member)
    values (private.hub_sha256(private.hub_norm_code(code)), left(code, 4), 'free', 1, until, p_user_id, true);
    n := n - 1;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('enabled', true, 'left', greatest(n, 0), 'code', code, 'expires_at', until));
end;
$$;

-- ---------------------------------------------------------------------------
-- Redeeming
-- ---------------------------------------------------------------------------
-- {status: ok | rate_limited | invalid | revoked | expired | used_up |
--          already_redeemed | trial_used | no_email | already_on_plan}
create function public.hub_invite_redeem(p_user_id uuid, p_code text)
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
begin
  if p_user_id is null then
    raise exception 'user required' using errcode = '28000';
  end if;
  select * into s from private.invite_settings;
  perform pg_advisory_xact_lock(hashtext('botdle.invite.' || p_user_id::text));
  delete from private.invite_attempts where user_id = p_user_id and at < now() - interval '1 day';
  if (select count(*) from private.invite_attempts a
      where a.user_id = p_user_id and a.at > now() - interval '10 minutes') >= s.attempts_per_10_minutes then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  insert into private.invite_attempts (user_id) values (p_user_id);

  select * into c from private.invite_codes
   where code_hash = private.hub_sha256(private.hub_norm_code(p_code)) for update;
  if c.id is null then
    return jsonb_build_object('status', 'invalid');
  elsif c.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  elsif c.expires_at <= now() then
    return jsonb_build_object('status', 'expired');
  elsif c.uses >= c.max_uses then
    return jsonb_build_object('status', 'used_up');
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

revoke all on function
  private.normalize_email(text), private.user_email(uuid), private.needs_invite(uuid), private.workspaces_need_invite(), private.invite_admin(uuid),
  private.invite_audit(uuid, text, jsonb), private.invite_new_code(), public.hub_invite_mine(uuid, boolean),
  public.hub_invite_create(uuid, text, integer, text, integer, integer), public.hub_invite_list(uuid),
  public.hub_invite_revoke(uuid, uuid[], text, text), public.hub_invite_redeem(uuid, text)
from public, anon, authenticated;
grant execute on function
  private.normalize_email(text), private.user_email(uuid), private.needs_invite(uuid), private.invite_admin(uuid),
  private.invite_audit(uuid, text, jsonb), private.invite_new_code(), public.hub_invite_mine(uuid, boolean),
  public.hub_invite_create(uuid, text, integer, text, integer, integer), public.hub_invite_list(uuid),
  public.hub_invite_revoke(uuid, uuid[], text, text), public.hub_invite_redeem(uuid, text)
to service_role;
