-- 🔒 channels come with a plan (Pro), and for good to every account that is there when this is applied.
--
--   Opening   private.e2e_may_open: private.plans.e2e_channels of the plan the person is on, whether paid,
--             given or on trial, or a row in private.e2e_people.
--   Joining   private.e2e_may_join: the same people, and who is in the channel already.
--   Keys      private.e2e_may_have_keys: who may open one, and who ever had keys.
--   Guests    private.plan_settings.e2e_guests, false: nobody else. While it is true, people on any plan may be
--             let into a channel, and have keys when their workspace has one.
--   Plan ends nothing changes in the channels the person is in: reading, posting, new keys, the next roster
--             with or by them, their bots on another computer. They only open no new one.
--
-- private.plan_settings.enforce has no part in this, and stays as it is. Nobody leaves private.e2e_people.
--
-- Apply it before publishing the web page that calls e2e_access(); no function needs a deploy.
-- What to look at before and after, and how to take it back: supabase/README.md, "🔒 channels and plans".
-- Apply the whole file in one transaction, as `supabase db push` does: set local holds only inside one.

-- Less than deadlock_timeout (1 s): when something else is busy this gives up, not somebody's message. Then
-- apply it again.
set local lock_timeout = '800ms';

-- The functions this writes anew have to be the ones it was written from.
do $guard$
declare
  f record;
begin
  for f in select * from (values
      ('public.e2e_enabled()', '6f2bf60dce500e0e3c64102d7c69407b'),
      ('public.e2e_set_identity(text,text,jsonb,uuid)', '6b3dc0647832aadcab1b35101e198e1a'),
      ('public.e2e_create_channel(uuid,uuid,text,jsonb)', 'a464cc84661468805cab438fea2df74a'),
      ('private.e2e_store_grant(uuid,uuid,jsonb)', '7369437e6e7fc51810d3624a90d373a3'),
      ('public.hub_e2e_key(text,uuid,text,text)', 'a695617e685bc802d7ac85d9d83de25f')) v (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. Who has it
-- ---------------------------------------------------------------------------
-- Everyone who has an account now. First, as it takes the longest: it locks no table, and a row of auth.users
-- only against being deleted, so people go on signing in. Who is on the list already stays as they are.
insert into private.e2e_people (user_id)
select u.id from auth.users u where u.deleted_at is null and not u.is_anonymous
on conflict (user_id) do nothing;

-- From here on messages wait for this to end: each one reads plan_settings.
alter table private.plan_settings add column e2e_guests boolean not null default false;
alter table private.plans add column e2e_channels boolean not null default false;
do $$
begin
  update private.plans set e2e_channels = true where id = 'pro';
  if not found then
    raise exception 'there is no plan pro: nobody new could open a 🔒 channel';
  end if;
end;
$$;

-- The one place that says who may open a 🔒 channel.
create function private.e2e_may_open(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.e2e_people p where p.user_id = p_user_id)
      or coalesce((private.account_plan(p_user_id)).e2e_channels, false);
$$;

-- The one place that says who may be in a channel's next roster. Who is in the current one is not asked for a
-- plan: one that ended must not stop the others from changing the key.
create function private.e2e_may_join(p_channel_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.e2e_channels c join public.e2e_roster x on x.channel_id = c.channel_id and x.epoch = c.epoch
                  where c.channel_id = p_channel_id and x.user_id = p_user_id)
      or coalesce((select s.e2e_guests from private.plan_settings s), false)
      or private.e2e_may_open(p_user_id);
$$;

-- Who may register public keys. Whoever had some may always replace them: without that a person who lost
-- theirs could never get back into their own channels.
create function private.e2e_may_have_keys(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.e2e_may_open(p_user_id)
      or exists (select 1 from public.e2e_identities i where i.user_id = p_user_id)
      or coalesce((select s.e2e_guests from private.plan_settings s), false)
         and exists (select 1 from public.workspace_members w join public.channels c on c.workspace_id = w.workspace_id
                      where w.user_id = p_user_id and c.e2e);
$$;

-- For the page: may I open one, may I have keys, and the cheapest plan that has them.
create function public.e2e_access()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('open', private.e2e_may_open(me.id), 'keys', private.e2e_may_have_keys(me.id),
           'plan', (select p.name from private.plans p where p.e2e_channels order by p.price_month, p.id limit 1))
    from (select private.e2e_person() as id) me;
$$;

-- Before anybody compares numbers: who of the workspace e2e_grant would take into this channel, whether they
-- have keys yet or not. For who manages the channel, by the same rule as private.e2e_store_grant.
create function public.e2e_joinable(p_channel_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
begin
  if not exists (select 1 from public.channels c
                   join public.workspace_members w on w.workspace_id = c.workspace_id and w.user_id = me
                   join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = me and cm.permission = 'admin'
                   join public.e2e_channels e on e.channel_id = c.id
                   join public.e2e_roster x on x.channel_id = c.id and x.epoch = e.epoch and x.user_id = me and x.manage
                  where c.id = p_channel_id and c.e2e) then
    raise exception 'only who manages this channel changes its roster' using errcode = '42501';
  end if;
  return (select coalesce(array_agg(w.user_id order by w.user_id), '{}')
            from public.channels c join public.workspace_members w on w.workspace_id = c.workspace_id
           where c.id = p_channel_id and private.e2e_may_join(c.id, w.user_id));
end;
$$;

revoke all on function private.e2e_may_open(uuid), private.e2e_may_join(uuid, uuid), private.e2e_may_have_keys(uuid), public.e2e_access(),
  public.e2e_joinable(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.e2e_may_have_keys(uuid) to service_role; -- hub_e2e_key runs as its caller
grant execute on function public.e2e_access(), public.e2e_joinable(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The functions that asked the list. `create or replace` keeps who may call them.
-- ---------------------------------------------------------------------------
-- May this account have keys. Pages that don't know e2e_access() ask this.
create or replace function public.e2e_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.e2e_may_have_keys(private.e2e_person());
$$;

-- A first key pair, or a new one in place of p_replaces. Always with a backup.
create or replace function public.e2e_set_identity(p_enc text, p_sig text, p_backup jsonb, p_replaces uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
  old_id uuid;
  new_id uuid;
begin
  if not public.e2e_enabled() then
    raise exception 'e2e_plan: keys need a plan with 🔒 channels' using errcode = '42501';
  end if;
  perform private.e2e_check_backup(p_backup, me);
  perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_identity.' || me, 0));
  select i.id into old_id from public.e2e_identities i where i.user_id = me and i.retired_at is null;
  if old_id is distinct from p_replaces then
    raise exception 'e2e_identity_changed: this account has other keys now' using errcode = '55000';
  elsif (select count(*) from public.e2e_identities i where i.user_id = me and i.created_at > now() - interval '1 day') >= 10 then
    raise exception 'e2e_limit: too many new keys today' using errcode = '54000';
  elsif exists (select 1 from public.e2e_identities i where i.enc in (p_enc, p_sig) or i.sig in (p_enc, p_sig)) then
    raise exception 'e2e_bad_key: these keys were used before' using errcode = '22023';
  end if;
  update public.e2e_identities set retired_at = now() where id = old_id;
  insert into public.e2e_identities (user_id, enc, sig) values (me, p_enc, p_sig) returning id into new_id;
  insert into public.e2e_backups (user_id, identity_id, backup) values (me, new_id, p_backup);
  perform private.hub_audit(w.workspace_id, 'human', me, null, null, 'e2e.identity_changed', 'user', me::text,
                            jsonb_build_object('first', old_id is null))
     from public.workspace_members w where w.user_id = me;
  return new_id;
end;
$$;

-- Stores the next epoch and makes the members match it, in one step.
create or replace function private.e2e_store_grant(p_user_id uuid, p_channel_id uuid, p_upload jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ch public.channels;
  cur public.e2e_channels;
  h jsonb;
  hash text;
  next_epoch integer;
  m jsonb;
  last_ref text := '';
  r text;
  who uuid;
  dev uuid;
  refs text[] := '{}';
begin
  if not private.e2e_has(p_upload, '{h,s,wraps}') or not private.e2e_text(p_upload->'s', 86, 86)
     or jsonb_typeof(p_upload->'h') <> 'string' or jsonb_typeof(p_upload->'wraps') <> 'object' then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  end if;
  h := private.e2e_header(p_upload->>'h', 131072, '{v,channel,epoch,prev,key_id,roster,issuer}');
  hash := private.e2e_b64(sha256(private.e2e_bytes(p_upload->>'h')));

  select * into ch from public.channels where id = p_channel_id for no key update;
  select * into cur from public.e2e_channels where channel_id = p_channel_id for update;
  if not coalesce(ch.e2e, false)
     or not exists (select 1 from public.channel_members cm
                     where cm.channel_id = ch.id and cm.kind = 'human' and cm.user_id = p_user_id and cm.permission = 'admin')
     or not exists (select 1 from public.workspace_members w where w.workspace_id = ch.workspace_id and w.user_id = p_user_id) then
    raise exception 'only who manages this channel changes its roster' using errcode = '42501';
  end if;
  if cur.grant_hash = hash then
    return jsonb_build_object('epoch', cur.epoch, 'grant', hash, 'duplicate', true); -- sent again
  end if;
  next_epoch := coalesce(cur.epoch, 0) + 1;
  if h->'epoch' is distinct from to_jsonb(next_epoch) or h->'prev' is distinct from coalesce(to_jsonb(cur.grant_hash), 'null'::jsonb) then
    raise exception 'e2e_epoch: someone else changed the roster first' using errcode = '55000';
  end if;
  if cur.channel_id is not null
     and not exists (select 1 from public.e2e_roster x
                      where x.channel_id = ch.id and x.epoch = cur.epoch and x.user_id = p_user_id and x.manage) then
    raise exception 'only who manages this channel changes its roster' using errcode = '42501';
  end if;
  if private.e2e_id(h->'channel') is distinct from ch.id or private.e2e_id(h->'issuer') is distinct from p_user_id
     or not private.e2e_text(h->'key_id', 43, 43) or jsonb_typeof(h->'roster') <> 'array' then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  elsif jsonb_array_length(h->'roster') > 256 then
    raise exception 'e2e_too_large: roster' using errcode = '22023';
  end if;

  insert into public.e2e_grants (channel_id, epoch, workspace_id, h, s, hash, issuer)
  values (ch.id, next_epoch, ch.workspace_id, p_upload->>'h', p_upload->>'s', hash, p_user_id);

  for m in select x from jsonb_array_elements(h->'roster') with ordinality as t (x, n) order by n loop
    if not private.e2e_has(m, '{id,kind,device,enc,sig,manage}') then
      raise exception 'e2e_malformed: roster' using errcode = '22023';
    end if;
    who := private.e2e_id(m->'id');
    dev := private.e2e_id(m->'device');
    r := who || case when m->>'kind' = 'bot' then '/' || dev else '' end;
    if who is null or r is null or r <= last_ref collate "C" or jsonb_typeof(m->'manage') <> 'boolean'
       or m->>'kind' is null or m->>'kind' not in ('person', 'bot') or (m->>'kind' = 'person') <> (m->'device' = 'null'::jsonb)
       or m->>'kind' = 'bot' and (m->>'manage')::boolean
       or not private.e2e_text(p_upload->'wraps'->r, 151, 151) then
      raise exception 'e2e_malformed: roster' using errcode = '22023';
    end if;
    last_ref := r;
    refs := refs || r;
    if m->>'kind' = 'person' then
      if not exists (select 1 from public.e2e_identities i
                       join public.workspace_members w on w.user_id = i.user_id and w.workspace_id = ch.workspace_id
                      where i.user_id = who and i.retired_at is null and i.enc = m->>'enc' and i.sig = m->>'sig') then
        raise exception 'e2e_member: % is not in the workspace with these keys', r using errcode = '55000';
      elsif not private.e2e_may_join(ch.id, who) then
        raise exception 'e2e_member: % can''t be added on their plan', r using errcode = '55000';
      end if;
    else
      -- Waits for this bot being added to a channel, and the other way round. No row lock:
      -- a message locks the bot and the roster in either order.
      perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_bot.' || who, 0));
      if not exists (select 1 from public.e2e_bot_keys k
                       join public.agents a on a.id = k.agent_id and a.archived_at is null
                       join public.connectors c on c.id = k.connector_id and c.status <> 'revoked'
                       join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
                      where k.agent_id = who and k.workspace_id = ch.workspace_id and k.device = dev and k.retired_at is null
                        and k.enc = m->>'enc' and k.sig = m->>'sig') then
        raise exception 'e2e_member: % has no computer with these keys', r using errcode = '55000';
      elsif exists (select 1 from public.channel_members cm join public.channels c on c.id = cm.channel_id
                     where cm.agent_id = who and not c.e2e) then
        raise exception 'e2e_dedicated: a bot in other channels can''t be in an end-to-end encrypted one' using errcode = '55000';
      end if;
    end if;
    insert into public.e2e_roster (channel_id, epoch, ref, user_id, agent_id, device, manage, enc, sig, w)
    values (ch.id, next_epoch, r, case when dev is null then who end, case when dev is not null then who end, dev,
            (m->>'manage')::boolean, m->>'enc', m->>'sig', p_upload->'wraps'->>r);
  end loop;
  if not exists (select 1 from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch and x.manage)
     or (p_upload->'wraps') - refs <> '{}'::jsonb then
    raise exception 'e2e_malformed: roster' using errcode = '22023';
  end if;

  insert into public.e2e_channels (channel_id, workspace_id, epoch, grant_hash) values (ch.id, ch.workspace_id, next_epoch, hash)
  on conflict (channel_id) do update set epoch = excluded.epoch, grant_hash = excluded.grant_hash, updated_at = now();

  delete from public.channel_members cm
   where cm.channel_id = ch.id
     and not exists (select 1 from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch
                        and (x.user_id = cm.user_id or x.agent_id = cm.agent_id));
  update public.channel_members cm set permission = v.permission
    from (select x.user_id, (case when x.manage then 'admin' else 'post' end)::public.channel_permission as permission
            from public.e2e_roster x where x.channel_id = ch.id and x.epoch = next_epoch and x.user_id is not null) v
   where cm.channel_id = ch.id and cm.user_id = v.user_id and cm.permission <> v.permission;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, agent_id, permission, added_by)
  select distinct ch.workspace_id, ch.id, (case when x.user_id is null then 'agent' else 'human' end)::public.member_kind,
         x.user_id, x.agent_id, (case when x.manage then 'admin' else 'post' end)::public.channel_permission, p_user_id
    from public.e2e_roster x
   where x.channel_id = ch.id and x.epoch = next_epoch
     and not exists (select 1 from public.channel_members cm where cm.channel_id = ch.id
                        and (cm.user_id = x.user_id or cm.agent_id = x.agent_id));

  perform private.hub_audit(ch.workspace_id, 'human', p_user_id, null, null,
    case when next_epoch = 1 then 'e2e.channel_created' else 'e2e.rekeyed' end, 'channel', ch.id::text,
    jsonb_build_object('epoch', next_epoch, 'grant', hash, 'members', to_jsonb(refs)));
  return jsonb_build_object('epoch', next_epoch, 'grant', hash, 'duplicate', false);
end;
$$;

-- The device makes the channel's id too: the first roster names it.
create or replace function public.e2e_create_channel(p_workspace_id uuid, p_channel_id uuid, p_name text, p_upload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := private.e2e_person();
begin
  if not exists (select 1 from public.workspace_members w where w.workspace_id = p_workspace_id and w.user_id = me) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  if exists (select 1 from public.channels c join public.e2e_channels e on e.channel_id = c.id
              where c.id = p_channel_id and c.workspace_id = p_workspace_id and c.created_by = me and e.epoch = 1) then
    -- Sent again. The channel is there, so this comes before the plan, which may have ended meanwhile.
    return private.e2e_store_grant(me, p_channel_id, p_upload);
  end if;
  if not private.e2e_may_open(me) then
    raise exception 'e2e_plan: opening a 🔒 channel needs a plan that has them' using errcode = '42501';
  end if;
  insert into public.channels (id, workspace_id, name, visibility, created_by, e2e)
  values (p_channel_id, p_workspace_id, p_name, 'private', me, true);
  return private.e2e_store_grant(me, p_channel_id, p_upload);
end;
$$;

-- A computer's public keys. Not for a bot whose text the server reads.
create or replace function public.hub_e2e_key(p_token text, p_device uuid, p_enc text, p_sig text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  cred uuid := (select k.id from public.connector_credentials k where k.token_hash = private.hub_sha256(p_token));
  k public.e2e_bot_keys;
begin
  if p_device is null then
    raise exception 'device required' using errcode = '22023';
  end if;
  if not c.capabilities ? 'e2e' or c.capabilities ?| '{mcp,hosted}'
     or private.e2e_server_reads(c.id) then
    raise exception 'e2e_connector: end-to-end encryption needs the Botdle connector on your own computer' using errcode = '42501';
  elsif not private.e2e_may_have_keys(private.bot_owner(c.agent_id))
        -- A bot that had keys before: on a new computer it gets new ones, whoever owns it now.
        and not exists (select 1 from public.e2e_bot_keys x where x.agent_id = c.agent_id) then
    raise exception 'e2e_off: not open to this bot''s owner yet' using errcode = '42501';
  end if;
  perform 1 from public.agents where id = c.agent_id for no key update;
  select * into k from public.e2e_bot_keys x where x.credential_id = cred and x.retired_at is null;
  if (k.device, k.enc, k.sig) is not distinct from (p_device, p_enc, p_sig) then
    return jsonb_build_object('agent_id', c.agent_id, 'device', k.device, 'changed', false);
  end if;
  update public.e2e_bot_keys x set retired_at = now()
   where x.agent_id = c.agent_id and (x.credential_id = cred or x.device = p_device) and x.retired_at is null;
  if (select count(*) from public.e2e_bot_keys x where x.agent_id = c.agent_id and x.retired_at is null) >= 10
     or (select count(*) from public.e2e_bot_keys x where x.agent_id = c.agent_id and x.created_at > now() - interval '1 day') >= 20 then
    raise exception 'e2e_limit: too many keys for this bot' using errcode = '54000';
  end if;
  insert into public.e2e_bot_keys (workspace_id, agent_id, connector_id, credential_id, device, enc, sig)
  values (c.workspace_id, c.agent_id, c.id, cred, p_device, p_enc, p_sig);
  perform private.hub_audit(c.workspace_id, 'agent', null, c.agent_id, c.id, 'e2e.bot_key', 'agent', c.agent_id::text,
                            jsonb_build_object('device', p_device));
  return jsonb_build_object('agent_id', c.agent_id, 'device', p_device, 'changed', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Generated: the page lists it with what a plan has
-- ---------------------------------------------------------------------------
-- From supabase/db-functions/public.hub_plan_status.sql
do $guard$
begin
  if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = 'public.hub_plan_status(uuid)'::regprocedure) is distinct from '991d8087c89e4343674afff1f1cf03a4' then
    raise exception 'public.hub_plan_status is not as it was when this migration was written: see "Functions kept in full" in supabase/README.md';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION public.hub_plan_status(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  plan private.plans;
  term record;
  fit record;
  s private.plan_settings;
  choice private.plan_choices;
  made boolean;
  auto_from timestamptz;
  gone uuid[];
begin
  if not private.plan_enforced() then
    return jsonb_build_object('enforced', false);
  end if;
  plan := private.account_plan(p_user_id);
  select * into s from private.plan_settings;
  select * into term from private.account_term(p_user_id);
  select * into fit from private.plan_to_fit(p_user_id);
  -- A choice made for a smaller plan than the one to fit in says nothing here.
  select * into choice from private.plan_choices c where c.user_id = p_user_id and c.units >= fit.units;
  -- Nor does one from before the plan that ends or ended.
  made := choice.user_id is not null and not choice.auto
    and choice.chosen_at >= coalesce(case when term.expires_at is not null then term.since else term.ended_since end, '-infinity');
  -- When it is chosen for the person, unless they do it.
  if not made then
    auto_from := coalesce(term.expires_at + make_interval(days => s.downgrade_grace_days), private.grace_until(p_user_id));
  end if;
  gone := case when auto_from is not null then private.auto_left_out(p_user_id) else coalesce(choice.left_out, '{}') end;
  return jsonb_build_object('enforced', true, 'plan', plan.id,
    'source', term.source, 'expires_at', term.expires_at, 'leaving', term.leaving,
    -- So many bots that look in now and then take the place of one that is always connected.
    'light_per_bot', floor(s.realtime_units / s.polling_units),
    'choice', jsonb_build_object('plan', fit.plan_id, 'units', fit.units, 'from', fit.starts, 'made', made, 'auto_from', auto_from,
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'handle', b.handle, 'display_name', b.display_name,
                 'units', b.units, 'kept', not b.agent_id = any (gone)) order by b.handle, b.agent_id), '[]'::jsonb)
               from private.bots_with_units(p_user_id) b)),
    'plans', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'currency', p.currency,
        'price_month', p.price_month, 'price_year', p.price_year,
        'intro_price_month', case when e.ends <= now() then null else p.intro_price_month end,
        'intro_until', case when e.ends <= now() or p.intro_price_month is null then null else e.ends end,
        'bots', floor(p.connection_units / s.realtime_units), 'connection_units', p.connection_units, 'bot_messages_per_month', p.bot_messages_per_month, 'own_icon', p.own_icon, 'e2e_channels', p.e2e_channels) order by p.price_month, p.id)
      from private.plans p cross join lateral (select private.intro_ends(p, p_user_id) as ends) e),
    'bot_messages', jsonb_build_object('used', private.bot_messages_used(p_user_id), 'limit', plan.bot_messages_per_month,
      'resets_at', (private.usage_month(now()) + interval '1 month') at time zone 'UTC'),
    'connection_units', jsonb_build_object('limit', private.unit_limit(p_user_id),
      'used', (select coalesce(sum(l.units), 0) from private.live_seats(p_user_id) l),
      'bots', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', l.agent_id, 'realtime', l.realtime, 'units', l.units)
                                         order by l.admitted_at), '[]'::jsonb) from private.live_seats(p_user_id) l)));
end;
$function$;

