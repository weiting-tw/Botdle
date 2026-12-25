-- Checks for the message_summaries migration: who gets the main point of a message,
-- how often, how it is kept and when it goes. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything is
-- rolled back. Runs every check, then raises if any failed.
begin;

-- What the function gets, as the role it has: the answer, or the first word of the error.
create function pg_temp.api(p_sql text) returns text language plpgsql as $$
declare r text;
begin
  set local role service_role;
  begin
    execute p_sql into r;
  exception when others then
    r := sqlstate || ' ' || split_part(sqlerrm, ':', 1);
  end;
  reset role;
  return r;
end;
$$;
create function pg_temp.open(p_user uuid, p_msg uuid, p_lang text default 'en', p_person int default 100, p_ws int default 100) returns text language sql as $$
  select pg_temp.api(format('select public.hub_summary_open(%L, %L, %L, %s, %s)', p_user, p_msg, p_lang, p_person, p_ws));
$$;
create function pg_temp.save(p_user uuid, p_msg uuid, p_text text, p_said text, p_lang text default 'en') returns text language sql as $$
  select pg_temp.api(format('select public.hub_summary_save(%L, %L, %L, %L, %L)', p_user, p_msg, p_lang, encode(sha256(convert_to(p_text, 'UTF8')), 'hex'), p_said));
$$;

do $test$
declare
  long text := repeat('請在週五前決定要不要部署。', 30);
  owner_ uuid := gen_random_uuid(); admin_ uuid := gen_random_uuid(); inside uuid := gen_random_uuid(); beside uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  ws uuid; ch uuid; locked uuid := gen_random_uuid(); m uuid; m2 uuid; short uuid; sys uuid; sealed uuid; old_ uuid; k1 uuid; k2 uuid;
  s private.message_summaries; r text; n int; who record;
  checks int := 0; failures text[] := '{}';
begin
  -- What other tests left is not looked at below; the rollback brings it back.
  delete from private.message_summaries; delete from private.summary_uses;
  insert into auth.users (id, email, aud, role)
    select u, 'sum-' || u || '@example.test', 'authenticated', 'authenticated' from unnest(array[owner_, admin_, inside, beside, outsider]) u;
  ws := (public.hub_bootstrap(owner_)->'workspace'->>'id')::uuid;
  perform public.hub_bootstrap(outsider);
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, admin_, 'admin'), (ws, inside, 'member'), (ws, beside, 'member');
  insert into public.channels (workspace_id, name, visibility, created_by) values (ws, 'plans', 'private', owner_) returning id into ch;
  insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values (ws, ch, 'human', inside, 'read');
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, ch, 'human', owner_, long) returning id into m;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, ch, 'human', owner_, 'short') returning id into short;
  insert into public.messages (workspace_id, channel_id, sender_kind, body) values (ws, ch, 'system', long) returning id into sys;

  -- 1. Who -----------------------------------------------------------------------
  for who in select * from (values ('the owner', owner_, true), ('an admin', admin_, true), ('a member who may only read', inside, true),
                                   ('a member who is not in the channel', beside, false), ('someone of another workspace', outsider, false), ('nobody', null, false)) v (name, id, may) loop
    checks := checks + 1;
    r := pg_temp.open(who.id, m);
    if who.may and (r::jsonb->>'text') is distinct from long then failures := failures || (who.name || ' may read it and gets: ' || left(r, 60)); end if;
    if not who.may and r is distinct from 'P0002 summary_gone' then failures := failures || (who.name || ' gets: ' || left(r, 60)); end if;
  end loop;
  checks := checks + 1;
  if pg_temp.open(owner_, gen_random_uuid()) <> 'P0002 summary_gone' then failures := failures || 'a message that is not there'::text; end if;
  checks := checks + 1;
  if pg_temp.save(beside, m, long, 'mine') <> 'P0002 summary_gone' or exists (select 1 from private.message_summaries) then failures := failures || 'someone who can''t read it keeps a summary'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.summary_uses where user_id in (beside, outsider)) then failures := failures || 'a refusal is counted'::text; end if;
  checks := checks + 1;
  if has_function_privilege('authenticated', 'public.hub_summary_open(uuid, uuid, text, integer, integer)', 'execute')
     or has_function_privilege('authenticated', 'public.hub_summary_save(uuid, uuid, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'private.summary_text(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.hub_summary_open(uuid, uuid, text, integer, integer)', 'execute')
     or has_table_privilege('authenticated', 'private.message_summaries', 'select') or has_table_privilege('service_role', 'private.message_summaries', 'select') then
    failures := failures || 'reached past the hub'::text; end if;

  -- 2. Which ---------------------------------------------------------------------
  checks := checks + 1;
  if pg_temp.open(owner_, short) <> '22023 summary_short' then failures := failures || 'a short message'::text; end if;
  checks := checks + 1;
  if pg_temp.open(owner_, sys) <> '22023 summary_short' then failures := failures || 'a system message'::text; end if;
  checks := checks + 1;
  if private.is_long_text(repeat('字', 299)) or not private.is_long_text(repeat('字', 300))
     or private.is_long_text(repeat('ab ', 749) || 'a') or not private.is_long_text(repeat('ab ', 750)) then failures := failures || 'where long begins'::text; end if;
  insert into public.channels (id, workspace_id, name, visibility, human_wake_policy, created_by, e2e) values (locked, ws, 'locked', 'private', 'mentions_only', owner_, true);
  -- No text gets into a 🔒 channel; put some there past the checks, as if one had failed.
  alter table public.messages disable trigger user;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, locked, 'human', owner_, long) returning id into m2;
  alter table public.messages enable trigger user;
  checks := checks + 1;
  if pg_temp.open(owner_, m2) <> '42501 summary_e2e' then failures := failures || 'a 🔒 channel'::text; end if;
  checks := checks + 1;
  if pg_temp.save(owner_, m2, long, 'x') <> '42501 summary_e2e' then failures := failures || 'kept for a 🔒 channel'::text; end if;

  -- 3. Kept once, for each language ------------------------------------------------
  delete from private.summary_uses;
  checks := checks + 1;
  if pg_temp.save(owner_, m, long, 'Decide by Friday.')::jsonb->>'summary' <> 'Decide by Friday.' then failures := failures || 'not kept'::text; end if;
  checks := checks + 1;
  if pg_temp.open(inside, m)::jsonb <> '{"summary": "Decide by Friday."}' then failures := failures || 'not used again'::text; end if;
  checks := checks + 1;
  if pg_temp.save(inside, m, long, 'Another.')::jsonb->>'summary' <> 'Decide by Friday.' then failures := failures || 'the first one stays'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.summary_uses) then failures := failures || 'one that was there is counted'::text; end if;
  checks := checks + 1;
  if pg_temp.open(beside, m) <> 'P0002 summary_gone' then failures := failures || 'a kept one is given to someone who can''t read the message'::text; end if;
  checks := checks + 1;
  if (pg_temp.open(owner_, m, 'zh-Hant')::jsonb ? 'text') is not true then failures := failures || 'one language is taken for the other'::text; end if;
  checks := checks + 1;
  if pg_temp.save(owner_, m, long, 'x', 'fr') not like '23514%' then failures := failures || 'a language the page has not'::text; end if;

  -- 4. Gone with the text it is about ------------------------------------------------
  update public.messages set reacted_at = now() where id = m;
  checks := checks + 1;
  if not exists (select 1 from private.message_summaries where message_id = m) then failures := failures || 'an emoji takes it away'::text; end if;
  update public.messages set body = long || '改了' where id = m;
  checks := checks + 1;
  if exists (select 1 from private.message_summaries where message_id = m) then failures := failures || 'it outlives an edit'::text; end if;
  checks := checks + 1;
  if pg_temp.save(owner_, m, long, 'Old.') <> '55000 summary_changed' then failures := failures || 'one of the text from before is kept'::text; end if;
  perform pg_temp.save(owner_, m, long || '改了', 'New.');
  delete from public.messages where id = m;
  checks := checks + 1;
  if exists (select 1 from private.message_summaries) then failures := failures || 'it outlives its message'::text; end if;
  checks := checks + 1;
  if pg_temp.save(owner_, m, long || '改了', 'New.') <> 'P0002 summary_gone' then failures := failures || 'kept for a message that went'::text; end if;

  -- 5. Limits --------------------------------------------------------------------------
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, ch, 'human', owner_, long) returning id into old_;
  delete from private.summary_uses;
  perform pg_temp.open(owner_, old_, 'en', 2, 3), pg_temp.open(owner_, old_, 'en', 2, 3);
  checks := checks + 1;
  if pg_temp.open(owner_, old_, 'en', 2, 3) <> '54000 summary_person_limit' then failures := failures || 'the third of two for a person'::text; end if;
  checks := checks + 1;
  if (pg_temp.open(inside, old_, 'en', 2, 3)::jsonb ? 'text') is not true then failures := failures || 'someone else still has theirs'::text; end if;
  checks := checks + 1;
  if pg_temp.open(inside, old_, 'en', 2, 3) <> '54000 summary_workspace_limit' then failures := failures || 'the fourth of three for a workspace'::text; end if;
  checks := checks + 1;
  if (select array_agg(uses order by uses) from private.summary_uses) <> '{1,2,3}' then failures := failures || 'a refusal takes one away'::text; end if;
  update private.summary_uses set day = day - 1;
  r := pg_temp.open(owner_, old_, 'en', 2, 3);
  checks := checks + 1;
  if (r::jsonb ? 'text') is not true or (select uses from private.summary_uses where user_id = owner_) <> 1 then failures := failures || 'the next day starts from 0'::text; end if;

  -- 6. Encrypted as its message is -------------------------------------------------------
  select key_id into k1 from private.message_key_new();
  perform private.message_key_use(k1);
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (ws, ch, 'human', owner_, long) returning id into sealed;
  checks := checks + 1;
  if pg_temp.open(owner_, sealed)::jsonb->>'text' is distinct from long then failures := failures || 'an encrypted message is not read'::text; end if;
  perform pg_temp.save(owner_, sealed, long, 'Launch-Code-7F');
  select * into s from private.message_summaries where message_id = sealed;
  checks := checks + 1;
  if s.body <> '' or s.body_key is distinct from k1 or s.body_enc is null or s::text like '%Launch%'
     or s.body_enc::text like '%' || encode(convert_to('Launch-Code-7F', 'UTF8'), 'hex') || '%' then failures := failures || 'not encrypted'::text; end if;
  checks := checks + 1;
  if pg_temp.open(inside, sealed)::jsonb->>'summary' is distinct from 'Launch-Code-7F' then failures := failures || 'an encrypted one is not read'::text; end if;
  -- A new key: older messages are encrypted again, and the old key can go.
  perform pg_temp.save(owner_, old_, long, 'Plain, as its message.');
  select key_id into k2 from private.message_key_new();
  perform private.message_key_use(k2);
  loop
    n := private.messages_seal();
    exit when n = 0;
  end loop;
  checks := checks + 1;
  if exists (select 1 from private.message_summaries) then failures := failures || 'one in plain text or of the old key is left'::text; end if;
  perform private.message_key_drop(k1);
  checks := checks + 1;
  if exists (select 1 from private.message_keys where id = k1) then failures := failures || 'the old key can''t go'::text; end if;

  if cardinality(failures) > 0 then
    raise exception 'FAILED % of %: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'message summaries: all % checks passed', checks;
end;
$test$;
rollback;
