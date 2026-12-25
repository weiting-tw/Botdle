-- Deleting an account, step 1 of docs/design/account-deletion.md: the operator does it
-- with scripts/delete-account.py. Nothing here runs by itself and no page uses it.
--
-- Until now an account could not go: workspaces.owner_id refuses it, and so does the
-- audit log, which refused the foreign key that empties actor_user_id.
--
-- The order: hub_delete_account (the database's part, in one transaction), the files of
-- the deleted workspaces through Storage, the account itself through Auth, then
-- hub_delete_account_done. Each can be run again after a stop halfway. Who changes their
-- mind before the account is gone: hub_delete_account_cancel.

-- ---------------------------------------------------------------------------
-- 1. Which accounts are being deleted, or were
-- ---------------------------------------------------------------------------
-- No email and no foreign key: the row outlives the account, so that a restored backup
-- can be put right again.
create table private.account_deletions (
  user_id uuid primary key,
  state text not null default 'running' check (state in ('running', 'cancelled', 'done')),
  -- Deleted with the account; their files are found by these ids.
  workspace_ids uuid[] not null default '{}',
  started_at timestamptz not null default now(),
  done_at timestamptz,
  check ((state = 'done') = (done_at is not null))
);
alter table private.account_deletions enable row level security;
revoke all on private.account_deletions from public, anon, authenticated, service_role;

-- While an account is being deleted it gets nothing new. On the tables, because pages write
-- some of them past the functions. The lock is the one hub_delete_account takes alone: a
-- change that began before is waited for and then seen, one that begins later sees `running`.
-- The deletion itself passes: it only takes away.
create function private.account_deletion_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select hashtextextended('botdle.delete_account.' || p_user_id::text, 0);
$$;

create function private.not_while_deleting()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  n jsonb := to_jsonb(new);
  who uuid := (n->>tg_argv[0])::uuid; -- the column that says whose it is
begin
  if who is null then
    return new;
  end if;
  -- Someone else's workspace is refused by its policy; don't answer more than that here.
  if tg_table_name = 'workspaces' and who <> coalesce(auth.uid(), who) then
    return new;
  end if;
  if tg_op = 'UPDATE' and n->tg_argv[0] = o->tg_argv[0]
     and not (tg_table_name = 'workspace_members' and n->'display_name' <> o->'display_name')
     and not (tg_table_name = 'pairing_codes' and n->>'status' = 'approved' and o->>'status' <> 'approved') then
    return new;
  end if;
  perform pg_advisory_xact_lock_shared(private.account_deletion_key(who));
  if exists (select 1 from private.account_deletions d where d.user_id = who and d.state = 'running') then
    raise exception 'account_deleting: this account is being deleted' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger workspaces_not_while_deleting
  before insert or update of owner_id on public.workspaces
  for each row execute function private.not_while_deleting('owner_id');
create trigger workspace_members_not_while_deleting
  before insert or update of user_id, display_name on public.workspace_members
  for each row execute function private.not_while_deleting('user_id');
create trigger pairing_codes_not_while_deleting
  before insert or update of approved_by, status on public.pairing_codes
  for each row execute function private.not_while_deleting('approved_by');
create trigger connectors_not_while_deleting
  before insert or update of paired_by on public.connectors
  for each row execute function private.not_while_deleting('paired_by');
-- These two would bring back what the deletion looked at or took away: 🔒 keys, the address.
create trigger e2e_identities_not_while_deleting
  before insert on public.e2e_identities
  for each row execute function private.not_while_deleting('user_id');
create trigger invite_redemptions_not_while_deleting
  before insert on private.invite_redemptions
  for each row execute function private.not_while_deleting('user_id');

-- ---------------------------------------------------------------------------
-- 2. The audit log lets go of a person, and of nothing else
-- ---------------------------------------------------------------------------
-- As before, but for two updates, and only while that person's account is being deleted:
-- the foreign key empties who did it, and the names in "changed their name" are erased.
-- Security definer: Auth's own role deletes the account and may not read `private`.
create or replace function private.forbid_log_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'audit_log' then
    if pg_trigger_depth() > 1 and new.actor_user_id is null
       and to_jsonb(new) - 'actor_user_id' = to_jsonb(old) - 'actor_user_id'
       and exists (select 1 from private.account_deletions d
                   where d.user_id = old.actor_user_id and d.state = 'running') then
      return new;
    end if;
    if old.action = 'member.renamed' and new.detail = '{"erased": true}'::jsonb
       and to_jsonb(new) - 'detail' = to_jsonb(old) - 'detail'
       and exists (select 1 from private.account_deletions d
                   where d.user_id::text = old.target_id and d.state = 'running') then
      return new;
    end if;
  end if;
  raise exception '% is append-only (% refused)', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. What stayed behind
-- ---------------------------------------------------------------------------
-- The token of an OAuth agent stayed in Vault when its row went.
create trigger mcp_connectors_drop_secret
  after delete on private.mcp_connectors
  for each row execute function private.hosted_connector_drop_secret();

-- A trial is one per address, also after its account is gone. Then only this is kept of
-- the address: without the key in Vault nobody can try addresses against it.
create function private.trial_email_mark(p_email_normalized text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text;
begin
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'botdle_trial_email_key';
  if k is null then
    perform pg_advisory_xact_lock(hashtext('botdle.trial_email_key'));
    select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'botdle_trial_email_key';
    if k is null then
      k := encode(extensions.gen_random_bytes(32), 'hex');
      perform vault.create_secret(k, 'botdle_trial_email_key',
        'Marks the addresses of deleted accounts that had a trial. Without it they could have another');
    end if;
  end if;
  return 'deleted:' || encode(extensions.hmac(lower(p_email_normalized), k, 'sha256'), 'hex');
end;
$$;

-- hub_invite_redeem answers `trial_used` to a unique_violation, as for the same address twice.
create function private.trial_once()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'trial' and new.email_normalized is not null
     and exists (select 1 from private.invite_redemptions r where r.kind = 'trial' and r.email_normalized like 'deleted:%')
     and exists (select 1 from private.invite_redemptions r
                 where r.kind = 'trial' and r.email_normalized = private.trial_email_mark(new.email_normalized)) then
    raise exception 'this address had a trial' using errcode = 'unique_violation';
  end if;
  return new;
end;
$$;
-- After: the unique index has then waited for a deletion that is changing the first one's address.
create trigger invite_redemptions_trial_once
  after insert on private.invite_redemptions
  for each row execute function private.trial_once();

-- ---------------------------------------------------------------------------
-- 4. For the operator's script
-- ---------------------------------------------------------------------------
-- What would go. By address, or by id for an account that is gone or has no address.
create function public.hub_delete_account_look(p_email text default null, p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  u uuid;
  d private.account_deletions;
begin
  if (p_email is null) = (p_user_id is null) then
    raise exception 'an address or an id' using errcode = '22023';
  end if;
  select a.id into u from auth.users a
   where a.id = p_user_id or (p_email <> '' and lower(a.email) = lower(p_email));
  select * into d from private.account_deletions x where x.user_id = coalesce(u, p_user_id);
  if u is null and d.user_id is null then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'user_id', coalesce(u, p_user_id),
    'email', (select a.email from auth.users a where a.id = u),
    'exists', u is not null,
    'state', d.state,
    'e2e', private.used_e2e(u),
    'owns', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', w.id, 'name', w.name,
               'others', (select count(*) from public.workspace_members m where m.workspace_id = w.id and m.user_id <> u),
               'messages', (select count(*) from public.messages m where m.workspace_id = w.id),
               'files', (select count(*) from storage.objects o where o.bucket_id = 'attachments' and o.name like w.id || '/%'))
               order by w.created_at), '[]') from public.workspaces w where w.owner_id = u),
    'member_of', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', w.id, 'name', w.name,
               'bots', (select count(*) from public.connectors c
                         where c.workspace_id = w.id and c.paired_by = u and c.status <> 'revoked'))
               order by m.created_at), '[]')
             from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
            where m.user_id = u and w.owner_id <> u),
    'messages_kept', (select count(*) from public.messages m join public.workspaces w on w.id = m.workspace_id
                       where m.sender_user_id = u and w.owner_id <> u));
end;
$$;

-- Has keys for 🔒 channels. Those need a new channel key when someone goes, which only a
-- person who manages the channel can make.
create function private.used_e2e(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.e2e_identities i where i.user_id = p_user_id)
      or exists (select 1 from public.e2e_grants g where g.issuer = p_user_id)
      or exists (select 1 from public.e2e_roster r where r.user_id = p_user_id);
$$;

-- Every workspace the person owns or is in.
create function private.account_workspaces(p_user_id uuid)
returns uuid[]
language sql
volatile -- sees what was committed while the caller waited for a lock
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.id order by x.id), '{}') from public.workspaces x
   where x.owner_id = p_user_id
      or exists (select 1 from public.workspace_members m where m.workspace_id = x.id and m.user_id = p_user_id);
$$;

-- Everything but the files and the account itself. Every workspace the person owns has to
-- be named: in p_shared when other people are in it, so that nobody loses theirs unseen.
create function public.hub_delete_account(p_user_id uuid, p_workspaces uuid[] default '{}', p_shared uuid[] default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  w record;
  touched uuid[];
  gone uuid[] := '{}';
  given uuid[] := coalesce(p_workspaces, '{}') || coalesce(p_shared, '{}');
  others boolean;
  lefts integer := 0;
begin
  perform 1 from auth.users u where u.id = p_user_id;
  if not found then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  -- The locks in the order everything else takes them: the workspace (joining, approving,
  -- renaming), the code (its exchange), and only then the account (not_while_deleting).
  -- The other way round, each could wait for the other. No key update, as in
  -- private.member_to_manage: an exchange in flight still writes to the audit log.
  touched := private.account_workspaces(p_user_id);
  perform 1 from public.workspaces x where x.id = any (touched) order by x.id for no key update;
  perform 1 from public.pairing_codes c
    where c.status = 'approved' and (c.approved_by = p_user_id
          or c.workspace_id in (select x.id from public.workspaces x where x.owner_id = p_user_id))
    order by c.id for update;
  perform pg_advisory_xact_lock(private.account_deletion_key(p_user_id));
  if touched is distinct from private.account_workspaces(p_user_id) then
    raise exception 'account_busy: its workspaces changed just now, run this again' using errcode = '55000';
  end if;
  if private.used_e2e(p_user_id) then
    raise exception 'e2e_account: this account has used end-to-end encrypted channels, see docs/account-deletion.md' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(given) g (id)
             where not exists (select 1 from public.workspaces x where x.id = g.id and x.owner_id = p_user_id)
               -- Gone already: the same command again, after a stop halfway.
               and not exists (select 1 from private.account_deletions d
                               where d.user_id = p_user_id and g.id = any (d.workspace_ids)
                                 and not exists (select 1 from public.workspaces x where x.id = g.id))) then
    raise exception 'not_theirs: a workspace named here is not owned by this account' using errcode = '22023';
  end if;

  for w in select x.id, x.name from public.workspaces x where x.owner_id = p_user_id order by x.id loop
    others := exists (select 1 from public.workspace_members m where m.workspace_id = w.id and m.user_id <> p_user_id);
    if others and not (w.id = any (coalesce(p_shared, '{}'))) then
      raise exception 'workspace_shared: other people are in workspace % (%)', w.id, w.name using errcode = '55000';
    elsif not (w.id = any (given)) then
      raise exception 'workspace_owned: this account owns workspace % (%)', w.id, w.name using errcode = '55000';
    end if;
    gone := gone || w.id;
  end loop;

  if exists (select 1 from private.invite_settings s where s.admin_user_id = p_user_id) then
    raise exception 'invite_admin: this account manages the invite codes, give that to someone else first' using errcode = '55000';
  end if;

  -- The bots that end, in the order a bot's own call takes them: its token (private.hub_connector
  -- notes when it was used), what it is answering (hub_send_message), and last the connector.
  perform 1 from public.connector_credentials k join public.connectors c on c.id = k.connector_id
    where k.revoked_at is null
      and (c.workspace_id = any (gone) or c.paired_by = p_user_id
           or c.id in (select x.connector_id from public.pairing_codes x where x.approved_by = p_user_id))
    order by k.id for no key update of k;
  perform 1 from public.delivery_events e
    where e.state in ('dispatched', 'delivered', 'accepted', 'processing')
      and (e.workspace_id = any (gone)
           or e.connector_id in (select c.id from public.connectors c where c.paired_by = p_user_id
                                 union select c.connector_id from public.pairing_codes c where c.approved_by = p_user_id))
    order by e.id for update;

  insert into private.account_deletions as d (user_id, workspace_ids) values (p_user_id, gone)
  on conflict (user_id) do update
    set state = 'running', done_at = null,
        workspace_ids = array(select distinct unnest(d.workspace_ids || excluded.workspace_ids));

  delete from public.workspaces x where x.id = any (gone);
  -- Leaves the others, which ends the bots and codes they connected there.
  for w in select m.workspace_id as id from public.workspace_members m where m.user_id = p_user_id order by m.workspace_id loop
    perform public.hub_remove_member(p_user_id, w.id, p_user_id);
    lefts := lefts + 1;
  end loop;
  -- Leaving cancels these. One left over would refuse the account's end: an approved code needs its person.
  update public.pairing_codes c set status = 'cancelled', cancelled_at = now()
   where c.approved_by = p_user_id and c.status = 'approved';
  delete from private.mcp_connectors c where c.user_id = p_user_id;
  update private.invite_redemptions r
     set email = null,
         email_normalized = case when r.kind = 'trial' and r.email_normalized is not null
                                 then private.trial_email_mark(r.email_normalized) end
   where r.user_id = p_user_id and r.email is not null;
  update public.audit_log a set detail = '{"erased": true}'::jsonb
   where a.action = 'member.renamed' and a.target_type = 'user' and a.target_id = p_user_id::text
     and a.detail <> '{"erased": true}'::jsonb;

  return jsonb_build_object('user_id', p_user_id, 'deleted_workspaces', to_jsonb(gone), 'left_workspaces', lefts);
end;
$$;

-- Files of the deleted workspaces that are still in Storage, up to 500 at a time:
-- {bucket, names}, or null when none are left.
create function public.hub_delete_account_files(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('bucket', f.bucket_id, 'names', jsonb_agg(f.name))
    from (select o.bucket_id, o.name
            from private.account_deletions d
            cross join unnest(d.workspace_ids) w (id)
            join storage.objects o on o.bucket_id in ('attachments', 'bot-icons') and o.name like w.id || '/%'
           where d.user_id = p_user_id and d.state <> 'done'
             and not exists (select 1 from public.workspaces x where x.id = w.id)
           limit 500) f
   group by f.bucket_id order by f.bucket_id limit 1;
$$;

-- Closes the audit log again. Refuses while anything is left. Auth's own log goes here and
-- not before: Auth writes the address into it once more when it deletes the account.
create function public.hub_delete_account_done(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d private.account_deletions;
begin
  select * into d from private.account_deletions x where x.user_id = p_user_id for update;
  if d.user_id is null then
    raise exception 'this account is not being deleted' using errcode = 'P0002';
  elsif exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'account_left: the account still exists' using errcode = '55000';
  elsif public.hub_delete_account_files(p_user_id) is not null then
    raise exception 'files_left: files of its workspaces are still there' using errcode = '55000';
  end if;
  -- A line that is about someone else too stays, without this person's address. The zero id is Auth's own.
  update auth.audit_log_entries e
     set payload = (case when e.payload->>'actor_id' = p_user_id::text
                         then e.payload::jsonb - 'actor_username' - 'actor_name'
                         else (e.payload::jsonb) #- '{traits,user_email}' #- '{traits,user_phone}' end)::json
   where p_user_id::text in (e.payload->>'actor_id', e.payload->'traits'->>'user_id')
     and exists (select 1 from (values (e.payload->>'actor_id'), (e.payload->'traits'->>'user_id')) o (id)
                  where o.id <> '' and o.id not in (p_user_id::text, '00000000-0000-0000-0000-000000000000'));
  delete from auth.audit_log_entries e
   where p_user_id::text in (e.payload->>'actor_id', e.payload->'traits'->>'user_id')
     and not exists (select 1 from (values (e.payload->>'actor_id'), (e.payload->'traits'->>'user_id')) o (id)
                      where o.id <> '' and o.id not in (p_user_id::text, '00000000-0000-0000-0000-000000000000'));
  update private.account_deletions x set state = 'done', done_at = coalesce(x.done_at, now())
   where x.user_id = p_user_id returning * into d;
  return jsonb_build_object('user_id', d.user_id, 'state', d.state, 'done_at', d.done_at);
end;
$$;

-- Stops a deletion while the account still exists: the person can use it again, and the audit
-- log is closed. What the deletion took is gone. The row stays: the files of the deleted
-- workspaces are found by it (hub_delete_account_files).
create function public.hub_delete_account_cancel(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Waits for Auth, when it is deleting the account right now.
  perform 1 from auth.users u where u.id = p_user_id for key share;
  if not found then
    raise exception 'account_gone: the account no longer exists, finish the deletion' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(private.account_deletion_key(p_user_id));
  update private.account_deletions x set state = 'cancelled' where x.user_id = p_user_id and x.state = 'running';
  if not found then
    raise exception 'this account is not being deleted' using errcode = 'P0002';
  end if;
  -- With their connections went the note of which agents the person had revoked: each signs in again.
  delete from auth.sessions s where s.user_id = p_user_id and s.oauth_client_id is not null;
  return jsonb_build_object('user_id', p_user_id, 'state', 'cancelled');
end;
$$;

revoke all on function private.account_deletion_key(uuid), private.not_while_deleting(), private.account_workspaces(uuid),
  public.hub_delete_account_cancel(uuid), private.trial_email_mark(text), private.trial_once(), private.used_e2e(uuid),
  public.hub_delete_account_look(text, uuid), public.hub_delete_account(uuid, uuid[], uuid[]),
  public.hub_delete_account_files(uuid), public.hub_delete_account_done(uuid)
from public, anon, authenticated;
grant execute on function
  public.hub_delete_account_look(text, uuid), public.hub_delete_account(uuid, uuid[], uuid[]),
  public.hub_delete_account_files(uuid), public.hub_delete_account_done(uuid),
  public.hub_delete_account_cancel(uuid)
to service_role;
