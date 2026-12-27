-- A bot may be in 🔒 channels and in ordinary ones at the same time (Weiting, 2026-12-27).
--
-- Until now the database kept a bot in 🔒 channels out of every other channel, so that nobody could ask
-- it there for what it had read. Now the connector keeps the two apart, as far as it can: what it can't
-- do is in docs/e2e-encryption.md, section 7. Bots without the connector (MCP, webhooks, echo) still
-- can't be in a 🔒 channel: they have no keys.
--
-- Two functions lose the check e2e_dedicated, and the lock that only served it. Nothing else in them
-- changes: private.e2e_store_grant is that of 20261227070000_e2e_pro.sql, private.channel_members_e2e that of
-- 20261225200000_e2e_channels.sql.
--
-- Changes no data. An older connector (0.18.0 and before) has no keys, so nothing changes for it.
-- Apply it before the web page that says that such a bot can be added.
-- What to look at before and after, and how to take it back: supabase/README.md, "Bots in both kinds of channel".
-- Apply the whole file in one transaction, as `supabase db push` does.
set local lock_timeout = '800ms';

-- The functions this writes anew have to be the ones it was written from.
do $guard$
declare
  f record;
begin
  for f in select * from (values
      ('private.channel_members_e2e()', '2724d9d2dd3f7a483186750b81ba8f62'),
      ('private.e2e_store_grant(uuid,uuid,jsonb)', '3a14e5515581b368a803f9189295a14b')) v (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

create or replace function private.channel_members_e2e()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ch public.channels;
  cur public.e2e_channels;
  r public.e2e_roster;
begin
  select * into ch from public.channels where id = new.channel_id;
  if not coalesce(ch.e2e, false) then
    return new;
  end if;
  select * into cur from public.e2e_channels where channel_id = ch.id;
  if cur.channel_id is null then
    -- Being made: its creator, see e2e_create_channel.
    if new.kind = 'human' and new.user_id = ch.created_by and new.permission = 'admin' then
      return new;
    end if;
  else
    select * into r from public.e2e_roster x
     where x.channel_id = ch.id and x.epoch = cur.epoch
       and (x.user_id = new.user_id or x.agent_id = new.agent_id) limit 1;
    if r.ref is not null and new.permission = (case when r.manage then 'admin' else 'post' end)::public.channel_permission then
      return new;
    end if;
  end if;
  raise exception 'e2e_members: members of an end-to-end encrypted channel change with its signed roster' using errcode = '55000';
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
      if not exists (select 1 from public.e2e_bot_keys k
                       join public.agents a on a.id = k.agent_id and a.archived_at is null
                       join public.connectors c on c.id = k.connector_id and c.status <> 'revoked'
                       join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
                      where k.agent_id = who and k.workspace_id = ch.workspace_id and k.device = dev and k.retired_at is null
                        and k.enc = m->>'enc' and k.sig = m->>'sig') then
        raise exception 'e2e_member: % has no computer with these keys', r using errcode = '55000';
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
