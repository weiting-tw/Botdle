-- The main point of a long message ("看重點"), made by an AI service when someone who can
-- read the message asks for it. The `api` function calls the service; here is who
-- may ask, how often, and what is kept.
--
--   * Off until the function has a key (supabase/README.md, "Main points of long
--     messages"). This migration turns nothing on.
--   * A summary is kept as its message is: in plain text, or encrypted with the very
--     key of the message. So it never needs a key that no message needs, which is
--     what private.message_key_drop asks about.
--   * It goes when the message goes, and when anything about the message's text
--     changes, encrypting it again with a new key included.
--   * Never for a 🔒 channel, whose text the server can't read anyway.

create table private.message_summaries (
  message_id uuid not null references public.messages (id) on delete cascade,
  lang text not null check (lang in ('zh-Hant', 'en')),
  body text not null,
  body_enc bytea,
  body_key uuid references private.message_keys (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (message_id, lang),
  check ((body_enc is null) = (body_key is null) and (body_enc is null) = (body <> ''))
);
create index message_summaries_body_key_idx on private.message_summaries (body_key);
alter table private.message_summaries enable row level security;
revoke all on private.message_summaries from public, anon, authenticated, service_role;

-- How many were asked of the service on a day (UTC, as the service counts): one row
-- for each person and one for each workspace, used again every day.
create table private.summary_uses (
  user_id uuid unique references auth.users (id) on delete cascade,
  workspace_id uuid unique references public.workspaces (id) on delete cascade,
  day date not null,
  uses integer not null,
  check (num_nonnulls(user_id, workspace_id) = 1)
);
alter table private.summary_uses enable row level security;
revoke all on private.summary_uses from public, anon, authenticated;
grant select, insert, update on private.summary_uses to service_role;

create function private.message_summaries_drop()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.message_summaries where message_id = new.id;
  return null;
end;
$$;
revoke all on function private.message_summaries_drop() from public, anon, authenticated, service_role;
create trigger messages_summaries_drop
  after update of body, body_enc, body_key on public.messages
  for each row
  when ((old.body, old.body_enc, old.body_key) is distinct from (new.body, new.body_enc, new.body_key))
  execute function private.message_summaries_drop();

-- Long enough to be worth it: about a minute and a quarter of reading, which is 300
-- Chinese characters or 300 English words (1,500 letters). web/app.js (isLong)
-- counts the same way.
create function private.is_long_text(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select char_length(cjk) * 5 + char_length(regexp_replace(p_text, '[ \t\r\n]', '', 'g')) - char_length(cjk) >= 1500
    from (select regexp_replace(p_text, '[^\u3400-\u9fff\uf900-\ufaff]', '', 'g') as cjk) c;
$$;

-- The message, when this person may have its summary; locked against changes of its
-- text until the transaction ends. To someone who can't read it there is none.
create function private.summary_message(p_user_id uuid, p_message_id uuid)
returns public.messages
language plpgsql
set search_path = ''
as $$
declare
  m public.messages;
begin
  select * into m from public.messages where id = p_message_id for share;
  if m.id is null or not private.person_in_channel(p_user_id, m.channel_id, false) then
    raise exception 'summary_gone: no such message' using errcode = 'P0002';
  end if;
  if m.e2e is not null or (select c.e2e from public.channels c where c.id = m.channel_id) then
    raise exception 'summary_e2e: not in an end-to-end encrypted channel' using errcode = '42501';
  end if;
  return m;
end;
$$;

-- These two may use the message keys; the hub functions around them have checked who asks.
create function private.summary_text(p_message_id uuid, p_lang text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  -- Strict: a note that it can't be read is no summary.
  select case when s.body_key is null then s.body else private.message_open_strict(s.body_enc, s.body_key) end
    from private.message_summaries s where s.message_id = p_message_id and s.lang = p_lang;
$$;

create function private.summary_keep(m public.messages, p_lang text, p_summary text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.message_summaries (message_id, lang, body, body_enc, body_key)
    values (m.id, p_lang, case when m.body_key is null then p_summary else '' end,
            case when m.body_key is not null then private.message_seal(p_summary, m.body_key) end, m.body_key)
    on conflict do nothing;
$$;

-- {summary} when there is one. Else {text, digest} for the service, and the use is
-- counted now: also one that then fails may have cost something.
create function public.hub_summary_open(p_user_id uuid, p_message_id uuid, p_lang text, p_person_limit integer, p_workspace_limit integer)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  m public.messages := private.summary_message(p_user_id, p_message_id);
  today date := (now() at time zone 'utc')::date;
  said text;
begin
  said := private.summary_text(m.id, p_lang);
  if said is not null then
    return jsonb_build_object('summary', said);
  end if;
  said := private.message_text(m);
  if m.sender_kind = 'system' or not private.is_long_text(said) then
    raise exception 'summary_short: the message is not long enough' using errcode = '22023';
  end if;
  insert into private.summary_uses as u (user_id, day, uses) values (p_user_id, today, 1)
    on conflict (user_id) do update set day = today, uses = case when u.day = today then u.uses + 1 else 1 end
    where u.day <> today or u.uses < p_person_limit;
  if not found then
    raise exception 'summary_person_limit: % a day for one person', p_person_limit using errcode = '54000';
  end if;
  insert into private.summary_uses as u (workspace_id, day, uses) values (m.workspace_id, today, 1)
    on conflict (workspace_id) do update set day = today, uses = case when u.day = today then u.uses + 1 else 1 end
    where u.day <> today or u.uses < p_workspace_limit;
  if not found then
    raise exception 'summary_workspace_limit: % a day for one workspace', p_workspace_limit using errcode = '54000';
  end if;
  return jsonb_build_object('text', said, 'digest', encode(sha256(convert_to(said, 'UTF8')), 'hex'));
end;
$$;

-- Keeps it, unless the message changed or went, or the person lost sight of it,
-- while the service was at work. Of two made at once the first one stays.
create function public.hub_summary_save(p_user_id uuid, p_message_id uuid, p_lang text, p_digest text, p_summary text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  m public.messages := private.summary_message(p_user_id, p_message_id);
begin
  if encode(sha256(convert_to(private.message_text(m), 'UTF8')), 'hex') is distinct from p_digest then
    raise exception 'summary_changed: the message was changed meanwhile' using errcode = '55000';
  end if;
  perform private.summary_keep(m, p_lang, p_summary);
  return jsonb_build_object('summary', private.summary_text(m.id, p_lang));
end;
$$;

revoke all on function
  private.is_long_text(text), private.summary_message(uuid, uuid), private.summary_text(uuid, text),
  private.summary_keep(public.messages, text, text),
  public.hub_summary_open(uuid, uuid, text, integer, integer), public.hub_summary_save(uuid, uuid, text, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  private.is_long_text(text), private.summary_message(uuid, uuid), private.summary_text(uuid, text),
  private.summary_keep(public.messages, text, text),
  public.hub_summary_open(uuid, uuid, text, integer, integer), public.hub_summary_save(uuid, uuid, text, text, text)
to service_role;
