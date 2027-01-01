-- Deleting an account that has 🔒 keys. Until now hub_delete_account refused every one (e2e_account).
--
--   The database's part takes the person out of their 🔒 channels, as out of all others: from then on the server
--   gives them nothing of these. Keys and backups go with the account itself, through their foreign keys, so a
--   deletion that is cancelled leaves the person with what they need to come back.
--   Whoever is left goes on reading and writing. The person still holds the key the channel uses, until somebody
--   who manages it changes it on their own device: the server can't, and must not be able to. e2e_outdated asks
--   for that, now also after the account is gone.
--   Only someone who manages a channel can change its key. So who is the last one hands it over or deletes the
--   channel first: hub_delete_account refuses with e2e_sole_manager and names the channels in its detail.
--
-- Changes no data. Apply it before publishing the web page that hands a channel over; no function needs a deploy.
-- Delete no account that has 🔒 keys before that page is published.
-- What to look at before and after, and how to take it back: supabase/README.md, "🔒 channels and deleting an account".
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
      ('public.e2e_outdated(uuid)', '4983ae18a7cc51a1ef40b7d898afc26c'),
      ('public.hub_delete_account_look(text,uuid)', '10a3ee5ddd63690a68283a4ae21ccf2d'),
      ('public.hub_delete_account(uuid,uuid[],uuid[])', 'c2d16661558c2a038e9a62b5372fa86c')) v (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) is distinct from f.stamp then
      raise exception '% is not as it was when this migration was written', f.signature;
    end if;
  end loop;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. Who can change a channel's key
-- ---------------------------------------------------------------------------
-- By the rules of private.e2e_store_grant: manages it by its current roster and as a member, is in the workspace.
-- And has the keys the roster names: who made new ones can't sign the next roster until another manager has
-- checked them again.
create function private.e2e_managers(p_channel_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select x.user_id
    from public.e2e_channels ec
    join public.channels c on c.id = ec.channel_id
    join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch and x.manage
    join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = x.user_id and cm.permission = 'admin'
    join public.workspace_members w on w.workspace_id = c.workspace_id and w.user_id = x.user_id
    join public.e2e_identities i on i.user_id = x.user_id and i.retired_at is null and i.enc = x.enc and i.sig = x.sig
   where ec.channel_id = p_channel_id;
$$;

-- The channels nobody could change the key of once this person is gone. Not those they left already, where they
-- can do nothing any more, and not those in a workspace they own, which goes with the account.
create function private.e2e_sole_manager(p_user_id uuid)
returns table (channel_id uuid, name text, workspace text, people integer, bots integer)
language sql
volatile -- sees what was committed while the caller waited for a lock
security definer
set search_path = ''
as $$
  select c.id, c.name, w.name,
         (select count(*)::integer from public.channel_members m where m.channel_id = c.id and m.kind = 'human' and m.user_id <> p_user_id),
         (select count(*)::integer from public.channel_members m where m.channel_id = c.id and m.kind = 'agent')
    from public.e2e_roster x
    join public.e2e_channels ec on ec.channel_id = x.channel_id and ec.epoch = x.epoch
    join public.channels c on c.id = ec.channel_id
    join public.workspaces w on w.id = c.workspace_id and w.owner_id <> p_user_id
    join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'human' and cm.user_id = p_user_id
   where x.user_id = p_user_id and x.manage
     and not exists (select 1 from private.e2e_managers(c.id) m (id) where m.id <> p_user_id);
$$;

revoke all on function private.e2e_managers(uuid), private.e2e_sole_manager(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Nobody opens a new one while their account is being deleted
-- ---------------------------------------------------------------------------
-- It waits for a deletion that has begun, and a deletion for it, and then sees it.
create trigger channels_e2e_not_while_deleting
  before insert on public.channels
  for each row when (new.e2e) execute function private.not_while_deleting('created_by');

-- ---------------------------------------------------------------------------
-- 3. Who holds a channel's key but should not
-- ---------------------------------------------------------------------------
-- As before, but by the signed roster: the rows of e2e_roster go with an account, or a bot, that is deleted, the
-- key they had does not. Also `left`: a bot's computer that was disconnected, which nobody can check again.
create or replace function public.e2e_outdated(p_channel_id uuid)
returns table (ref text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.ref, case when cm.id is null or x.agent_id is not null and k.enc is null then 'left' else 'keys_changed' end
    from public.e2e_channels ec
    join public.e2e_grants g on g.channel_id = ec.channel_id and g.epoch = ec.epoch
    cross join lateral (select (m->>'id') || coalesce('/' || (m->>'device'), '') as ref
                          from jsonb_array_elements(convert_from(private.e2e_bytes(g.h), 'UTF8')::jsonb->'roster') m) s
    left join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch and x.ref = s.ref
    left join public.channel_members cm on cm.channel_id = x.channel_id and (cm.user_id = x.user_id or cm.agent_id = x.agent_id)
    left join lateral (select b.enc, b.sig from public.e2e_bot_keys b
                         join public.connectors c on c.id = b.connector_id and c.status <> 'revoked'
                         join public.connector_credentials t on t.id = b.credential_id and t.revoked_at is null
                        where b.agent_id = x.agent_id and b.device = x.device and b.retired_at is null) k on true
   where ec.channel_id = p_channel_id and private.e2e_person() is not null and private.can_read_channel(p_channel_id)
     and (cm.id is null
          or x.user_id is not null and not exists (select 1 from public.e2e_identities i
               where i.user_id = x.user_id and i.retired_at is null and i.enc = x.enc and i.sig = x.sig)
          or x.agent_id is not null and (k.enc, k.sig) is distinct from (x.enc, x.sig))
   order by s.ref;
$$;

-- ---------------------------------------------------------------------------
-- 4. For the operator's script
-- ---------------------------------------------------------------------------
-- As before, and: e2e_channels, which have to be handed over or deleted first, and e2e_rekey, whose key has to be
-- changed afterwards, with how many can do that.
create or replace function public.hub_delete_account_look(p_email text default null, p_user_id uuid default null)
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
               'files', (select count(*) from (
                  select o.name from storage.objects o where o.bucket_id = 'attachments' and o.name like w.id || '/%'
                  union
                  select f.path from private.files f
                   where f.bucket = 'attachments' and f.path like w.id || '/%' and f.stored_at is not null) x))
               order by w.created_at), '[]') from public.workspaces w where w.owner_id = u),
    'member_of', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', w.id, 'name', w.name,
               'bots', (select count(*) from public.connectors c
                         where c.workspace_id = w.id and c.paired_by = u and c.status <> 'revoked'))
               order by m.created_at), '[]')
             from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
            where m.user_id = u and w.owner_id <> u),
    'messages_kept', (select count(*) from public.messages m join public.workspaces w on w.id = m.workspace_id
                       where m.sender_user_id = u and w.owner_id <> u),
    'e2e_channels', (select coalesce(jsonb_agg(to_jsonb(s) order by s.workspace, s.name, s.channel_id), '[]') from private.e2e_sole_manager(u) s),
    'e2e_rekey', (select coalesce(jsonb_agg(jsonb_build_object(
               'channel_id', c.id, 'name', c.name, 'workspace', w.name,
               'managers', (select count(*) from private.e2e_managers(c.id) m (id) where m.id <> u))
               order by w.name, c.name, c.id), '[]')
             from public.e2e_channels ec
             join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch and x.user_id = u
             join public.channels c on c.id = ec.channel_id
             join public.workspaces w on w.id = c.workspace_id and w.owner_id <> u
            where c.id not in (select s.channel_id from private.e2e_sole_manager(u) s)));
end;
$$;

-- As before, but an account with 🔒 keys is refused only while it is the last to manage a channel.
CREATE OR REPLACE FUNCTION public.hub_delete_account(p_user_id uuid, p_workspaces uuid[] DEFAULT '{}'::uuid[], p_shared uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w record;
  touched uuid[];
  gone uuid[] := '{}';
  given uuid[] := coalesce(p_workspaces, '{}') || coalesce(p_shared, '{}');
  others boolean;
  lefts integer := 0;
  stuck jsonb;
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
  -- Before the events: a bot's call on a task holds its channel and then wants them. All 🔒 channels of the
  -- workspaces that stay too, not only those the person is in: a roster on its way (private.e2e_store_grant)
  -- holds its channel, and may be the one that lets them in, or that makes somebody else manage it.
  perform 1 from public.channels ch
    where ch.workspace_id = any (gone) or ch.e2e and ch.workspace_id = any (touched)
    order by ch.id for no key update;
  select jsonb_agg(to_jsonb(s) order by s.workspace, s.name, s.channel_id) into stuck from private.e2e_sole_manager(p_user_id) s;
  if stuck is not null then
    raise exception 'e2e_sole_manager: 🔒 channels that only this account manages need another manager or have to be deleted first'
      using errcode = '55000', detail = stuck::text;
  end if;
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
$function$;
