-- Checks for the invite_friends migration: a person's own code opens the account of the
-- friend who got it, and nothing else does. Run as the database owner on a scratch
-- database that has every migration applied (e.g. `supabase start`); everything is
-- rolled back. Runs every check, then raises if any failed. What the api does with it, with
-- Auth's sign-up closed, is in http_invite_friends.py.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.person(p_email text, p_created timestamptz default now(), p_opening text default null) returns uuid language sql as $$
  insert into auth.users (id, email, aud, role, created_at, email_confirmed_at, raw_app_meta_data)
  values (gen_random_uuid(), p_email, 'authenticated', 'authenticated', p_created, now(),
    jsonb_strip_nulls(jsonb_build_object('provider', 'email', 'invite_opening', p_opening))) returning id;
$$;
-- What the api does: ask, make the account, say which.
create function pg_temp.open(p_code text, p_email text) returns text language plpgsql as $$
declare r jsonb := public.hub_invite_open(p_code, p_email);
begin
  if r ? 'opening' then perform public.hub_invite_opened((r->>'opening')::uuid, pg_temp.person(p_email, p_opening => r->>'opening')); end if;
  return r->>'status' || case when r ? 'opening' then '+' else '' end;
end;
$$;
create function pg_temp.who(p_email text) returns uuid language sql as $$ select id from auth.users where email = p_email $$;
create function pg_temp.enters(p_user uuid) returns text language sql as $$ select left(pg_temp.outcome(format('select public.hub_bootstrap(%L)', p_user)), 21) $$;
create function pg_temp.redeem(p_user uuid, p_code text default null) returns text language sql as $$ select public.hub_invite_redeem(p_user, p_code)->>'status' $$;
create function pg_temp.code(p_user uuid) returns text language sql as $$ select public.hub_invite_mine(p_user, true)->>'code' $$;
create function pg_temp.states(p_user uuid) returns text language sql as $$
  select coalesce(string_agg(x->>'state', ',' order by x->>'state'), '') from jsonb_array_elements(public.hub_invite_mine(p_user, false)->'invites') x;
$$;
create function pg_temp.unused(p_mine jsonb) returns uuid language sql as $$ select (x->>'id')::uuid from jsonb_array_elements(p_mine->'invites') x where x->>'state' = 'open' $$;
create function pg_temp.bot(p_user uuid) returns uuid language plpgsql as $$
declare w uuid; bot uuid; con uuid;
begin
  select x.id into w from public.workspaces x where x.owner_id = p_user;
  insert into public.agents (workspace_id, handle, display_name, created_by) values (w, 'own', 'Own', p_user) returning id into bot;
  insert into public.channel_members (workspace_id, channel_id, kind, agent_id) select w, c.id, 'agent', bot from public.channels c where c.workspace_id = w and c.name = 'general';
  insert into public.connectors (workspace_id, agent_id, mode, status, paired_by) values (w, bot, 'polling', 'connected', p_user) returning id into con;
  return con;
end;
$$;
create function pg_temp.says(p_con uuid, p_type text, p_reply boolean) returns void language plpgsql as $$
declare c public.connectors; ch uuid; msg uuid;
begin
  select * into c from public.connectors where id = p_con;
  select x.id into ch from public.channels x where x.workspace_id = c.workspace_id and x.name = 'general';
  if p_reply then
    insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (c.workspace_id, ch, 'human', c.paired_by, 'hi') returning id into msg;
  end if;
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, reply_to_id, type, body)
  values (c.workspace_id, ch, 'agent', c.agent_id, c.id, msg, p_type::public.message_type, 'hello');
end;
$$;

do $test$
declare
  boss uuid := pg_temp.person('boss@example.test', now() - interval '1 day');
  ann uuid := pg_temp.person('ann@example.test', now() - interval '1 day');
  p uuid; q uuid; con uuid; c text; c2 text; got text; r jsonb; n int; codes text[];
  checks int := 0; failures text[] := '{}';
begin
  perform public.hub_bootstrap(boss), public.hub_bootstrap(ann);
  checks := checks + 1;
  if (select open_per_day from private.invite_settings) <> 20 then failures := failures || '20 accounts a day until somebody changes it'::text; end if;
  update private.invite_settings set required_from = now() - interval '1 hour', admin_user_id = boss, member_codes_enabled = true, attempts_per_10_minutes = 3, open_per_day = 1000;

  -- 1. Who has codes to give away ------------------------------------------------
  con := pg_temp.bot(ann);
  got := concat_ws('/', left(pg_temp.outcome(format('select pg_temp.code(%L)', ann)), 22), public.hub_invite_mine(ann, false)->>'ready');
  perform pg_temp.says(con, 'text', false), pg_temp.says(con, 'status', true);
  got := concat_ws('/', got, public.hub_invite_mine(ann, false)->>'ready');
  -- @echo answers every new person.
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, reply_to_id, body)
  select m.workspace_id, m.channel_id, 'agent', x.agent_id, x.id, m.id, 'echo' from public.connectors x join private.hosted_connectors h on h.connector_id = x.id
  join public.messages m on m.workspace_id = x.workspace_id and m.sender_user_id = ann where x.workspace_id = (select workspace_id from public.connectors where id = con) limit 1;
  get diagnostics n = row_count;
  got := concat_ws('/', got, n, public.hub_invite_mine(ann, false)->>'ready');
  perform pg_temp.says(con, 'text', true);
  got := concat_ws('/', got, public.hub_invite_mine(ann, false)->>'ready');
  checks := checks + 1;
  if got <> '55000 invite_not_ready/false/false/1/false/true' then
    failures := failures || format('only when a bot of their own has answered: not what it says by itself, not a sign of life, not @echo (%s)', got); end if;

  -- 2. Off ------------------------------------------------------------------------
  c := pg_temp.code(ann);
  checks := checks + 1;
  if (select open_accounts from private.invite_settings) or public.hub_invite_look(c) <> '{"status": "off"}' or pg_temp.open(c, 'early@example.test') <> 'off' or pg_temp.who('early@example.test') is not null then
    failures := failures || 'off at first: a good code opens nothing'::text; end if;
  update private.invite_settings set open_accounts = true;
  got := '';
  -- Nobody needs a code: it would never be used up, and let in everyone who has it.
  update private.invite_settings set required_from = null;
  got := concat_ws('/', pg_temp.open(c, 'early@example.test'), public.hub_invite_look(c)->>'status');
  update private.invite_settings set required_from = now() + interval '1 day';
  got := concat_ws('/', got, pg_temp.open(c, 'early@example.test'));
  update private.invite_settings set required_from = now() - interval '1 hour', member_codes_enabled = false;
  got := concat_ws('/', got, pg_temp.open(c, 'early@example.test'), public.hub_invite_look(c)->>'status');
  update private.invite_settings set member_codes_enabled = true;
  checks := checks + 1;
  if got <> 'off/off/off/off/off' or pg_temp.who('early@example.test') is not null then
    failures := failures || format('nor while no code is needed, nor a person''s code while people have none to give away (%s)', got); end if;

  -- 3. Without a good code there is no account ---------------------------------------
  c2 := pg_temp.code(ann);
  update private.invite_codes set expires_at = now() where created_by = ann and code_prefix = left(c2, 4);
  got := concat_ws('/', pg_temp.open('', 'x1@example.test'), pg_temp.open(null, 'x1@example.test'), pg_temp.open('AAAA-AAAA-AAAA', 'x1@example.test'), pg_temp.open(c2, 'x1@example.test'));
  c2 := public.hub_invite_create(boss, 'free', 1, 'gone', 1, null)->'codes'->0->>'code';
  perform public.hub_invite_revoke(boss, null, 'gone', 'test');
  got := concat_ws('/', got, pg_temp.open(c2, 'x1@example.test'));
  c2 := public.hub_invite_create(boss, 'trial', 1, 'press', 50, null)->'codes'->0->>'code';
  got := concat_ws('/', got, pg_temp.open(c2, 'x1@example.test'), public.hub_invite_look(c2)->>'status');
  checks := checks + 1;
  if got <> 'invalid/invalid/invalid/expired/revoked/off/off' or pg_temp.who('x1@example.test') is not null or exists (select 1 from private.invite_openings) then
    failures := failures || format('no code, a wrong one, one that ran out, one taken back, one for many people: nothing (%s)', got); end if;

  -- 4. With one -------------------------------------------------------------------
  checks := checks + 1;
  if public.hub_invite_look(c) <> '{"status": "ok"}' then failures := failures || format('without a name of their own nobody is named, and no part of the address (%s)', public.hub_invite_look(c)); end if;
  update public.workspace_members set display_name = 'Ann' where user_id = ann;
  checks := checks + 1;
  if public.hub_invite_look(' ' || lower(c)) <> '{"status": "ok", "invited_by": "Ann"}' then failures := failures || format('else who invites (%s)', public.hub_invite_look(c)); end if;
  insert into public.workspace_members (workspace_id, user_id, role, display_name, created_at)
  select w.id, ann, 'member', 'Ann of Secret Co', now() - interval '9 days' from public.workspaces w where w.owner_id = boss;
  checks := checks + 1;
  if public.hub_invite_look(c)->>'invited_by' <> 'Ann' then failures := failures || format('not by the name they have in somebody else''s workspace (%s)', public.hub_invite_look(c)); end if;
  delete from public.workspace_members m using public.workspaces w where w.id = m.workspace_id and w.owner_id = boss and m.user_id = ann;
  got := pg_temp.open(c, 'typo@example.test') || '/' || pg_temp.open(c, 'ben@example.test') || '/' || pg_temp.open(c, 'Ben@Example.test');
  p := pg_temp.who('ben@example.test');
  checks := checks + 1;
  if got <> 'ok+/ok+/ok' or (select uses from private.invite_codes where code_prefix = left(c, 4) and created_by = ann) <> 0 or pg_temp.states(ann) <> 'open' then
    failures := failures || format('it opens the account, once for an address, and is not used up by that (%s, %s)', got, pg_temp.states(ann)); end if;
  checks := checks + 1;
  if pg_temp.enters(p) <> '42501 invite_required' then failures := failures || 'the account alone does not let in'::text; end if;
  checks := checks + 1;
  if pg_temp.redeem(p) <> 'ok' or pg_temp.enters(p) <> 'ok' or pg_temp.states(ann) <> 'joined' or (public.hub_invite_mine(ann, false)->>'left')::int <> 2 then
    failures := failures || format('signed in, they come in without typing it (%s)', pg_temp.states(ann)); end if;
  checks := checks + 1;
  q := pg_temp.who('typo@example.test');
  if pg_temp.redeem(q) <> 'used_up' or pg_temp.enters(q) <> '42501 invite_required' or pg_temp.open(c, 'later@example.test') <> 'used_up' or public.hub_invite_look(c)->>'status' <> 'used_up' then
    failures := failures || 'one person for one code'::text; end if;
  checks := checks + 1;
  if exists (select 1 from private.account_plans where user_id = p) then failures := failures || 'a free account, no plan'::text; end if;
  checks := checks + 1;
  if public.hub_invite_mine(ann, false)::text ~* 'ben|example' or public.hub_invite_mine(ann, false)::text like '%' || p || '%' then failures := failures || 'who invited is not told who it was'::text; end if;

  -- 5. Limits -----------------------------------------------------------------------
  c := pg_temp.code(ann);
  got := concat_ws('/', pg_temp.open(c, 'a1@example.test'), pg_temp.open(c, 'boss@example.test'), pg_temp.open(c, 'a3@example.test'), pg_temp.open(c, 'a4@example.test'), pg_temp.open(c, 'a1@example.test'));
  checks := checks + 1;
  if got <> 'ok+/ok/ok+/too_many/ok' or pg_temp.who('a4@example.test') is not null then
    failures := failures || format('three addresses for one code, those that have an account count and are not told apart by it (%s)', got); end if;
  q := pg_temp.person('stranger@example.test');
  got := concat_ws('/', pg_temp.redeem(q), pg_temp.redeem(q), pg_temp.redeem(q), pg_temp.redeem(q), pg_temp.redeem(q, 'nope'));
  checks := checks + 1;
  if got <> 'none/none/none/none/invalid' or pg_temp.enters(q) <> '42501 invite_required' then failures := failures || format('an account that no code opened gets nothing, and it is no try at one (%s)', got); end if;
  checks := checks + 1;
  if pg_temp.redeem(boss) <> 'none' then failures := failures || 'who needs no code uses none up'::text; end if;
  -- Opened in time, signed in after it ran out.
  update private.invite_codes set expires_at = now() where created_by = ann and code_prefix = left(c, 4);
  checks := checks + 1;
  if pg_temp.redeem(pg_temp.who('a1@example.test'), c) <> 'expired' or pg_temp.redeem(pg_temp.who('a1@example.test')) <> 'ok' then failures := failures || 'an account opened in time still comes in'::text; end if;

  -- Switched off after it opened an account that is not in yet.
  c := public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code';
  perform pg_temp.open(c, 'late@example.test');
  q := pg_temp.who('late@example.test');
  update private.invite_settings set open_accounts = false;
  got := concat_ws('/', pg_temp.redeem(q), pg_temp.redeem(q, c), pg_temp.enters(q));
  update private.invite_settings set open_accounts = true;
  got := concat_ws('/', got, pg_temp.redeem(q));
  checks := checks + 1;
  if got <> 'off/off/42501 invite_required/ok' then failures := failures || format('switched off, the accounts it opened stay out too (%s)', got); end if;
  -- One account, two codes: the one that made it is taken back, the other one counts; not when it is switched off.
  c := public.hub_invite_create(boss, 'free', 1, 'first', 1, null)->'codes'->0->>'code';
  c2 := public.hub_invite_create(boss, 'free', 1, 'second', 1, null)->'codes'->0->>'code';
  got := concat_ws('/', pg_temp.open(c, 'both@example.test'), pg_temp.open(c2, 'both@example.test'));
  q := pg_temp.who('both@example.test');
  update private.invite_settings set open_accounts = false;
  got := concat_ws('/', got, pg_temp.redeem(q), pg_temp.redeem(q, c2), pg_temp.enters(q));
  update private.invite_settings set open_accounts = true;
  -- Whichever of them was asked for last.
  perform public.hub_invite_revoke(boss, null, 'first', 'test');
  update private.invite_openings o set opened_at = now() + interval '1 minute' from private.invite_codes x where x.id = o.code_id and x.label = 'first' and o.user_id = q;
  got := concat_ws('/', got, pg_temp.redeem(q));
  checks := checks + 1;
  if got <> 'ok+/ok/off/off/42501 invite_required/ok' then failures := failures || format('two codes for one account: the one that still counts, and none when switched off (%s)', got); end if;

  -- Into somebody's workspace by a link.
  c := public.hub_invite_create(boss, 'free', 1, 'joins', 1, null)->'codes'->0->>'code';
  c2 := public.hub_workspace_invite_create(boss, (select w.id from public.workspaces w where w.owner_id = boss), 'member',
    array(select x.id from public.channels x join public.workspaces w on w.id = x.workspace_id where w.owner_id = boss and x.name = 'general'), 10, 1)->>'token';
  perform pg_temp.open(c, 'j1@example.test'), pg_temp.open(c, 'j2@example.test'), pg_temp.person('hand@example.test');
  got := concat_ws('/', pg_temp.outcome(format('select public.hub_workspace_invite_accept(%L, %L)', pg_temp.who('j1@example.test'), c2)),
    left(pg_temp.outcome(format('select public.hub_workspace_invite_accept(%L, %L)', pg_temp.who('j2@example.test'), c2)), 21),
    pg_temp.outcome(format('select public.hub_workspace_invite_accept(%L, %L)', pg_temp.who('hand@example.test'), c2)));
  got := concat_ws('/', got, (select x.uses from private.invite_codes x where x.label = 'joins'),
    (select string_agg(split_part(u.email, '@', 1), ',' order by u.email) from public.workspace_members m join auth.users u on u.id = m.user_id
      where m.workspace_id = (select w.id from public.workspaces w where w.owner_id = boss) and u.id <> boss));
  checks := checks + 1;
  if got <> 'ok/42501 invite_required/ok/1/hand,j1' then failures := failures || format('one person for one code there too, and it uses the code up; an account added by hand is asked for none (%s)', got); end if;

  -- Two requests for one address at once: the second finds the account before the first said that it made it.
  c := public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code';
  r := public.hub_invite_open(c, 'twice@example.test');
  q := pg_temp.person('twice@example.test', p_opening => r->>'opening');
  got := public.hub_invite_open(c, 'twice@example.test')::text || '/' || pg_temp.outcome(format('select public.hub_invite_opened(%L, %L)', r->>'opening', q))
    || (select '/' || count(*) from private.invite_openings o where o.code_id = (select x.code_id from private.invite_openings x where x.id = (r->>'opening')::uuid));
  checks := checks + 1;
  if got <> '{"status": "ok"}/ok/1' then failures := failures || format('two at once for one address are one account (%s)', got); end if;

  -- The account was made, and the api never heard of it (it says null, and asks again), or could not say so.
  c := public.hub_invite_create(boss, 'free', 1, 'lost', 1, null)->'codes'->0->>'code';
  r := public.hub_invite_open(c, 'unheard@example.test');
  perform pg_temp.person('unheard@example.test', p_opening => r->>'opening');
  perform public.hub_invite_opened((r->>'opening')::uuid, null);
  r := public.hub_invite_open(c, 'unsaid@example.test');
  perform pg_temp.person('unsaid@example.test', p_opening => r->>'opening');
  perform pg_temp.open(c, 'usual@example.test');
  got := concat_ws('/', pg_temp.open(c, 'unheard@example.test'), pg_temp.open(c, 'fourth@example.test'), (select count(*) from private.invite_openings o join private.invite_codes x on x.id = o.code_id where x.label = 'lost'));
  update private.invite_settings set open_accounts = false;
  got := concat_ws('/', got, pg_temp.redeem(pg_temp.who('unheard@example.test')), pg_temp.redeem(pg_temp.who('unsaid@example.test')), pg_temp.redeem(pg_temp.who('unsaid@example.test'), c));
  update private.invite_settings set open_accounts = true;
  got := concat_ws('/', got, pg_temp.redeem(pg_temp.who('unsaid@example.test')), pg_temp.redeem(pg_temp.who('unheard@example.test')),
    left(pg_temp.outcome(format('select public.hub_workspace_invite_accept(%L, %L)', pg_temp.who('unheard@example.test'), c2)), 21));
  checks := checks + 1;
  c := public.hub_invite_create(boss, 'free', 1, 'lost2', 1, null)->'codes'->0->>'code';
  r := public.hub_invite_open(c, 'asks@example.test');
  perform pg_temp.person('asks@example.test', p_opening => r->>'opening');
  got := concat_ws('/', got, pg_temp.open(c, 'asks@example.test'));
  got := concat_ws('/', got, (select count(*) from private.invite_openings o join private.invite_codes x on x.id = o.code_id where x.label = 'lost2'));
  -- And one that was made only after the api had given up: no opening says so, only the account.
  c := public.hub_invite_create(boss, 'free', 1, 'lost3', 1, null)->'codes'->0->>'code';
  r := public.hub_invite_open(c, 'slow@example.test');
  perform public.hub_invite_opened((r->>'opening')::uuid, null);
  perform pg_temp.person('slow@example.test', p_opening => r->>'opening');
  update private.invite_settings set open_accounts = false;
  got := concat_ws('/', got, pg_temp.redeem(pg_temp.who('slow@example.test'), c));
  update private.invite_settings set open_accounts = true;
  got := concat_ws('/', got, left(pg_temp.outcome(format('select public.hub_workspace_invite_accept(%L, %L)', pg_temp.who('slow@example.test'), c2)), 21));
  if got <> 'ok/too_many/3/off/off/off/ok/used_up/42501 invite_required/ok/1/off/42501 invite_required' then failures := failures || format('the api lost its answer: the account counts as one that the code made (%s)', got); end if;

  -- 6. The invite worked ---------------------------------------------------------------
  con := pg_temp.bot(p);
  perform private.invite_sweep();
  got := pg_temp.states(ann);
  perform pg_temp.says(con, 'text', true);
  got := got || '/' || pg_temp.states(ann);
  perform private.invite_sweep();
  delete from public.workspaces where owner_id = p;
  got := got || '/' || pg_temp.states(ann);
  delete from auth.users where id = p;
  got := got || '/' || pg_temp.states(ann);
  checks := checks + 1;
  if got <> 'joined,joined/connected,joined/connected,joined/connected,joined' then failures := failures || format('when their own bot answered, also after they left (%s)', got); end if;

  -- 7. Taking one's own code back ---------------------------------------------------------
  r := public.hub_invite_mine(ann, true); c := r->>'code';
  got := concat_ws('/', r->>'left', left(pg_temp.outcome(format('select public.hub_invite_take_back(%L, %L)', boss, pg_temp.unused(r))), 17),
    public.hub_invite_take_back(ann, pg_temp.unused(r))->>'left', pg_temp.open(c, 'b1@example.test'),
    left(pg_temp.outcome(format('select public.hub_invite_take_back(%L, %L)', ann, pg_temp.unused(r))), 17),
    left(pg_temp.outcome(format('select public.hub_invite_take_back(%L, (select code_id from private.invite_redemptions where user_id is null))', ann)), 17));
  checks := checks + 1;
  if got <> '0/55000 invite_gone/1/revoked/55000 invite_gone/55000 invite_gone' then failures := failures || format('an unused one, by who made it; it can be made again (%s)', got); end if;
  for i in 1..20 loop
    got := pg_temp.outcome(format('select public.hub_invite_take_back(%1$L, pg_temp.unused(public.hub_invite_mine(%1$L, true)))', ann));
    exit when got <> 'ok';
  end loop;
  checks := checks + 1;
  if got not like '54000 invite_too_many%' or (select count(*) from private.invite_codes where created_by = ann) <> 10 then failures := failures || format('but not without end (%s)', got); end if;

  -- An account that is deleted takes its codes along.
  q := pg_temp.person('gone@example.test', now() - interval '1 day');
  c := private.invite_new_code();
  insert into private.invite_codes (code_hash, code_prefix, kind, max_uses, expires_at, created_by, by_member)
  values (private.hub_sha256(private.hub_norm_code(c)), left(c, 4), 'free', 1, now() + interval '1 day', q, true);
  got := public.hub_invite_look(c)->>'status';
  delete from auth.users where id = q;
  got := concat_ws('/', got, public.hub_invite_look(c)->>'status', pg_temp.open(c, 'b2@example.test'));
  checks := checks + 1;
  if got <> 'ok/revoked/revoked' then failures := failures || format('the codes of a deleted account open nothing (%s)', got); end if;

  -- 8. Accounts that nobody signed in to ------------------------------------------------------
  c := public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code';
  perform pg_temp.open(c, 'never@example.test'), pg_temp.open(c, 'came@example.test'), pg_temp.open(c, 'stranger@example.test');
  update auth.users set last_sign_in_at = now() where email = 'came@example.test';
  update private.invite_openings set opened_at = now() - interval '6 days';
  update auth.users set created_at = created_at - interval '6 days';
  perform private.invite_sweep();
  got := (pg_temp.who('never@example.test') is not null)::text;
  update private.invite_openings set opened_at = now() - interval '8 days';
  update auth.users set created_at = created_at - interval '2 days';
  -- Never signed in as far as Auth says, but in somebody's workspace; and one that a newer code opened just now.
  c2 := public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code';
  -- Or that was asked for again. And one that the api could not say it made, with nothing about it in the openings.
  perform pg_temp.open(c2, 'member@example.test'), pg_temp.open(c2, 'again@example.test'), pg_temp.open(c2, 'renewed@example.test'),
    pg_temp.person('nothing@example.test', p_opening => gen_random_uuid()::text), pg_temp.person('fresh@example.test', p_opening => gen_random_uuid()::text);
  update private.invite_openings set opened_at = now() - interval '8 days' where user_id in (select u.id from auth.users u where u.email ~ '^(member|again|renewed)@');
  update auth.users set created_at = now() - interval '8 days' where email ~ '^(member|again|renewed|nothing)@';
  perform pg_temp.open(c2, 'renewed@example.test');
  update private.invite_settings set required_from = null; -- else joining uses the code up
  insert into public.workspace_members (workspace_id, user_id, role) select w.id, pg_temp.who('member@example.test'), 'member' from public.workspaces w where w.owner_id = boss;
  update private.invite_settings set required_from = now() - interval '1 hour';
  perform pg_temp.open(public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code', 'again@example.test');
  perform public.hub_invite_open(public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code', 'stopped@example.test');
  update private.invite_openings set opened_at = now() - interval '2 hours' where user_id is null;
  perform private.invite_sweep();
  got := concat_ws('/', got, pg_temp.who('never@example.test') is not null, pg_temp.who('came@example.test') is not null, pg_temp.who('stranger@example.test') is not null,
    pg_temp.who('a1@example.test') is not null, pg_temp.who('boss@example.test') is not null, (select count(*) from private.invite_openings where user_id is null));
  checks := checks + 1;
  got := concat_ws('/', got, pg_temp.who('member@example.test') is not null, pg_temp.who('again@example.test') is not null,
    pg_temp.who('renewed@example.test') is not null, pg_temp.who('nothing@example.test') is not null, pg_temp.who('fresh@example.test') is not null);
  if got <> 'true/f/t/t/t/t/0/t/t/t/f/t' then
    failures := failures || format('go after 7 days; not who signed in, not an account from before, not who is in (%s)', got); end if;
  checks := checks + 1;
  if not exists (select 1 from cron.job where jobname = 'botdle-invites') then failures := failures || 'by itself'::text; end if;

  -- 9. Out of reach ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', ann, 'role', 'authenticated')::text, true);
  set local role authenticated;
  got := concat_ws('/', left(pg_temp.outcome('select * from private.invite_openings'), 5), left(pg_temp.outcome('select public.hub_invite_look(''x'')'), 5),
    left(pg_temp.outcome('select public.hub_invite_open(''x'', ''y'')'), 5), left(pg_temp.outcome(format('select public.hub_invite_opened(%L, %L)', ann, ann)), 5),
    left(pg_temp.outcome(format('select public.hub_invite_take_back(%L, %L)', ann, ann)), 5), left(pg_temp.outcome('select private.user_by_email(''boss@example.test'')'), 5));
  reset role;
  set local role anon;
  got := concat_ws('/', got, left(pg_temp.outcome('select public.hub_invite_open(''x'', ''y'')'), 5), left(pg_temp.outcome('select public.hub_invite_look(''x'')'), 5));
  reset role;
  checks := checks + 1;
  if got <> '42501/42501/42501/42501/42501/42501/42501/42501' then failures := failures || format('nobody reaches it past the api (%s)', got); end if;
  c := public.hub_invite_create(boss, 'free', 1, '', 1, null)->'codes'->0->>'code';
  set local role service_role;
  got := concat_ws('/', public.hub_invite_look(c)->>'status', pg_temp.outcome(format('select public.hub_invite_opened((public.hub_invite_open(%L, ''svc@example.test'')->>''opening'')::uuid, null)', c)),
    pg_temp.outcome(format('select public.hub_invite_redeem(%L, null)', q)), pg_temp.outcome(format('select public.hub_invite_mine(%L, false)', ann)));
  reset role;
  checks := checks + 1;
  if got <> 'ok/ok/ok/ok' or exists (select 1 from private.invite_openings where user_id is null) then failures := failures || format('service_role can run them, and an account that could not be made leaves nothing (%s)', got); end if;

  -- 10. All codes together, in a day ------------------------------------------------------------
  delete from private.invite_open_days;
  update private.invite_settings set open_per_day = 2;
  select array_agg(x->>'code') into codes from jsonb_array_elements(public.hub_invite_create(boss, 'free', 9, 'day', 1, null)->'codes') x;
  got := concat_ws('/', pg_temp.open(codes[1], 'd1@example.test'), pg_temp.open('nope', 'd0@example.test'), pg_temp.open(codes[1], 'd1@example.test'),
    pg_temp.open(codes[2], 'd2@example.test'), pg_temp.open(codes[3], 'd3@example.test'), pg_temp.open(codes[3], 'boss@example.test'), pg_temp.open(codes[1], 'd1@example.test'));
  checks := checks + 1;
  if got <> 'ok+/invalid/ok/ok+/full/full/ok' or pg_temp.who('d3@example.test') is not null
     or exists (select 1 from private.invite_openings o join private.invite_codes x on x.id = o.code_id where x.code_hash = private.hub_sha256(private.hub_norm_code(codes[3]))) then
    failures := failures || format('the third account of a day with 2 is not opened, whatever the code; who was opened can ask again (%s)', got); end if;
  -- What is refused for another reason takes none.
  update private.invite_settings set open_per_day = 1000;
  perform pg_temp.open(codes[2], 'e1@example.test'), pg_temp.open(codes[2], 'e2@example.test');
  n := (select opened from private.invite_open_days);
  got := concat_ws('/', pg_temp.open(codes[2], 'e3@example.test'), pg_temp.open('nope', 'e3@example.test'));
  got := concat_ws('/', got, (select opened from private.invite_open_days) - n);
  checks := checks + 1;
  if got <> 'too_many/invalid/0' then failures := failures || format('a refused address takes no place (%s)', got); end if;
  update private.invite_open_days set opened = 2;
  update private.invite_settings set open_per_day = 2;
  delete from auth.users where email = 'd1@example.test';
  got := pg_temp.open(codes[3], 'd3@example.test');
  update private.invite_settings set open_per_day = 3;
  got := concat_ws('/', got, pg_temp.open(codes[3], 'd3@example.test'), pg_temp.open(codes[4], 'd4@example.test'));
  checks := checks + 1;
  if got <> 'full/ok+/full' then failures := failures || format('deleting an account makes no room, and the code is still good (%s)', got); end if;
  update private.invite_settings set open_per_day = 4;
  p := (public.hub_invite_open(codes[4], 'd4@example.test')->>'opening')::uuid;
  got := public.hub_invite_open(codes[5], 'd5@example.test')->>'status';
  perform public.hub_invite_opened(p, null);
  perform public.hub_invite_opened(p, null);
  got := concat_ws('/', got, pg_temp.open(codes[5], 'd5@example.test'), pg_temp.open(codes[6], 'd6@example.test'));
  checks := checks + 1;
  if got <> 'full/ok+/full' then failures := failures || format('an account that could not be made gives its place back, once (%s)', got); end if;
  update private.invite_open_days set day = day - 1;
  got := pg_temp.open(codes[6], 'd6@example.test');
  got := concat_ws('/', got, (select string_agg(d.opened::text, ',' order by d.day) from private.invite_open_days d));
  p := (public.hub_invite_open(codes[7], 'd7@example.test')->>'opening')::uuid;
  update private.invite_openings set opened_at = opened_at - interval '1 day' where id = p;
  perform public.hub_invite_opened(p, null);
  got := concat_ws('/', got, (select string_agg(d.opened::text, ',' order by d.day) from private.invite_open_days d));
  checks := checks + 1;
  if got <> 'ok+/4,1/3,2' then failures := failures || format('the next day starts from 0, and a place goes back to its own day (%s)', got); end if;
  -- Auth made the account and its answer was lost: it counts.
  n := (select opened from private.invite_open_days where day = private.invite_day());
  p := (public.hub_invite_open(codes[9], 'd9@example.test')->>'opening')::uuid;
  perform pg_temp.person('d9@example.test', p_opening => p::text);
  perform public.hub_invite_opened(p, null);
  checks := checks + 1;
  if (select opened from private.invite_open_days where day = private.invite_day()) <> n + 1 then failures := failures || 'an account that was made after all keeps its place'::text; end if;
  update private.invite_settings set open_per_day = 0;
  delete from private.invite_open_days;
  got := concat_ws('/', pg_temp.open(codes[8], 'd8@example.test'), left(pg_temp.outcome('update private.invite_settings set open_per_day = -1'), 5), left(pg_temp.outcome('update private.invite_settings set open_per_day = null'), 5));
  checks := checks + 1;
  if got <> 'full/23514/23502' then failures := failures || format('0 opens nothing, and there is always a limit (%s)', got); end if;
  checks := checks + 1;
  if (private.invite_day('2026-12-29 15:59:59+00'), private.invite_day('2026-12-29 16:00:00+00')) <> ('2026-12-29'::date, '2026-12-30'::date) then failures := failures || 'a day begins at midnight in Taipei'::text; end if;
  checks := checks + 1;
  set local role authenticated;
  got := concat_ws('/', left(pg_temp.outcome('select * from private.invite_open_days'), 5), left(pg_temp.outcome('select private.invite_day()'), 5));
  reset role;
  if got <> '42501/42501' then failures := failures || format('nobody reads or changes the count (%s)', got); end if;

  if cardinality(failures) > 0 then
    raise exception 'invite_friends: % of % checks FAILED: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'invite_friends: all % checks passed', checks;
end;
$test$;

rollback;
