-- People's own pictures for their bots, on plans that have it.
--
--   Plan      private.plans.own_icon says which plans have it (Pro). A bot's plan
--             is its owner's, as for everything else (private.bot_owner,
--             private.account_plan). While limits are off (plan_settings.enforce)
--             nobody can set a picture and none is shown.
--   Picture   one file of 256 x 256 in the private Storage bucket `bot-icons`, at
--             <workspace_id>/<uuid>.webp or .png. Only the api function writes
--             there, after it read the file itself (functions/api/icon.ts). A new
--             picture gets a new name, so a browser keeps what it has for good.
--             The name of the file someone picked is not sent and not stored.
--   Reading   agents.icon, a computed column: the path, or null when the page is to
--             draw the built-in face. The file itself comes from Storage under a
--             policy with the same rule, so who is not in the workspace gets
--             nothing, and neither does anyone once the plan has ended.
--   Plan ends the picture stays stored and is not shown; back on the plan it is
--             there again. Taking it away never needs a plan.
--   Who       as for the bot's name: its owner, and a workspace owner or admin.

alter table private.plans add column own_icon boolean not null default false;
update private.plans set own_icon = true where id = 'pro';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bot-icons', 'bot-icons', false, 307200, array['image/webp', 'image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table private.bot_icons (
  agent_id uuid primary key references public.agents (id) on delete cascade,
  path text not null unique check (path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|png)$')
);
alter table private.bot_icons enable row level security;
revoke all on private.bot_icons from public, anon, authenticated;
grant select, insert, update, delete on private.bot_icons to service_role;

-- ---------------------------------------------------------------------------
-- 1. Rules
-- ---------------------------------------------------------------------------
-- The one place that asks the plan.
create function private.icon_allowed(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.plan_enforced() and coalesce((private.account_plan(private.bot_owner(p_agent_id))).own_icon, false);
$$;

create function private.icon_shown(p_agent_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select i.path from private.bot_icons i join public.agents a on a.id = i.agent_id
   where i.agent_id = p_agent_id and a.deleted_at is null and private.icon_allowed(i.agent_id);
$$;

-- The web page: select=*,icon. As with body_text, the row a caller hands over is
-- only believed for its id: the bot is read under Row Level Security.
create function public.icon(public.agents)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return (select private.icon_shown(a.id) from public.agents a where a.id = $1.id);
end;
$$;

-- For the Storage policy: may the signed-in person see this file now?
create function private.icon_readable(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.jwt() ->> 'client_id') is null and exists (
    select 1 from private.bot_icons i join public.agents a on a.id = i.agent_id
     where i.path = p_path and private.is_workspace_member(a.workspace_id)
       and private.icon_shown(a.id) is not null);
$$;

revoke all on function private.icon_allowed(uuid), private.icon_shown(uuid), private.icon_readable(text)
  from public, anon, authenticated;
grant execute on function private.icon_allowed(uuid), private.icon_shown(uuid) to service_role;
grant execute on function private.icon_shown(uuid), private.icon_readable(text) to authenticated;
revoke all on function public.icon(public.agents) from public, anon, service_role;
grant execute on function public.icon(public.agents) to authenticated;

create policy bot_icons_read on storage.objects for select to authenticated
  using (bucket_id = 'bot-icons' and (select private.icon_readable(name)));

-- ---------------------------------------------------------------------------
-- 2. Setting and taking away, for the api function
-- ---------------------------------------------------------------------------
create function private.icon_agent(p_user_id uuid, p_agent_id uuid)
returns public.agents
language plpgsql
set search_path = ''
as $$
declare
  a public.agents;
begin
  select * into a from public.agents where id = p_agent_id and deleted_at is null for no key update;
  if a.id is null then
    raise exception 'bot not found' using errcode = 'P0002';
  end if;
  if p_user_id is distinct from private.bot_owner(a.id) then
    perform private.hub_require_admin(p_user_id, a.workspace_id);
  end if;
  return a;
end;
$$;

-- What the page says about it: whether the plan has it, and whether a picture is stored.
create function public.hub_icon_state(p_user_id uuid, p_agent_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents := private.icon_agent(p_user_id, p_agent_id);
begin
  return jsonb_build_object('agent_id', a.id, 'allowed', private.icon_allowed(a.id),
    'stored', exists (select 1 from private.bot_icons i where i.agent_id = a.id),
    -- Whose plan it is about.
    'yours', p_user_id = private.bot_owner(a.id));
end;
$$;

-- Where to put a new picture. Asked before the upload, so that nothing is
-- uploaded for someone who may not; hub_set_icon asks everything again.
create function public.hub_icon_slot(p_user_id uuid, p_agent_id uuid, p_mime text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  a public.agents := private.icon_agent(p_user_id, p_agent_id);
begin
  if not private.icon_allowed(a.id) then
    raise exception 'plan_icon: the plan of this bot''s owner has no pictures of their own for bots' using errcode = '42501';
  end if;
  return a.workspace_id || '/' || gen_random_uuid() || case p_mime when 'image/webp' then '.webp' else '.png' end;
end;
$$;

-- p_path null takes the picture away. `old`: the file that is not needed any more.
create function public.hub_set_icon(p_user_id uuid, p_agent_id uuid, p_path text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  a public.agents := private.icon_agent(p_user_id, p_agent_id);
  old text;
begin
  select i.path into old from private.bot_icons i where i.agent_id = a.id;
  if p_path is null then
    delete from private.bot_icons where agent_id = a.id;
  else
    if not private.icon_allowed(a.id) then
      raise exception 'plan_icon: the plan of this bot''s owner has no pictures of their own for bots' using errcode = '42501';
    end if;
    if split_part(p_path, '/', 1) <> a.workspace_id::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'bot-icons' and o.name = p_path) then
      raise exception 'the picture was not uploaded' using errcode = 'P0002';
    end if;
    insert into private.bot_icons (agent_id, path) values (a.id, p_path)
    on conflict (agent_id) do update set path = excluded.path;
  end if;
  if p_path is not null or old is not null then
    perform private.hub_audit(a.workspace_id, 'human', p_user_id, a.id, null,
      case when p_path is null then 'agent.icon_removed' else 'agent.icon_changed' end, 'agent', a.id::text, '{}'::jsonb);
  end if;
  return jsonb_build_object('agent_id', a.id, 'icon', p_path, 'old', nullif(old, p_path));
end;
$$;

-- Files that no bot has: replaced, taken away, of a deleted bot, or uploaded
-- without the last step. Read by the hourly attachment clean-up with its key.
create function public.hub_icon_orphans(p_key text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_attachment_sweep_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
  return (
    select coalesce(jsonb_agg(f.name), '[]'::jsonb)
    from (
      select o.name from storage.objects o
      where o.bucket_id = 'bot-icons' and o.created_at < now() - interval '1 hour'
        and not exists (select 1 from private.bot_icons i join public.agents a on a.id = i.agent_id
                        where i.path = o.name and a.deleted_at is null)
      order by o.created_at
      limit 500
    ) f);
end;
$$;

revoke all on function private.icon_agent(uuid, uuid), public.hub_icon_state(uuid, uuid), public.hub_icon_slot(uuid, uuid, text),
  public.hub_set_icon(uuid, uuid, text), public.hub_icon_orphans(text) from public, anon, authenticated;
grant execute on function private.icon_agent(uuid, uuid), public.hub_icon_state(uuid, uuid), public.hub_icon_slot(uuid, uuid, text),
  public.hub_set_icon(uuid, uuid, text), public.hub_icon_orphans(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The page lists it with what a plan has
-- ---------------------------------------------------------------------------
do $do$
declare
  def text := pg_get_functiondef('public.hub_plan_status(uuid)'::regprocedure);
  line constant text := $q$'bot_messages_per_month', p.bot_messages_per_month)$q$;
begin
  if length(def) - length(replace(def, line, '')) <> length(line) then
    raise exception 'hub_plan_status has changed: cannot add own_icon';
  end if;
  execute replace(def, line, $q$'bot_messages_per_month', p.bot_messages_per_month, 'own_icon', p.own_icon)$q$);
end;
$do$;
