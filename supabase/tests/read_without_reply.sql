-- Checks for the read_without_reply migration. Run as the database owner on a
-- scratch database that has every migration applied (e.g. `supabase start`);
-- everything is rolled back. Runs every check, then raises if any failed.
begin;

create function pg_temp.outcome(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
create function pg_temp.say(p_ws uuid, p_ch uuid, p_user uuid, p_body text, p_type public.message_type default 'text')
returns uuid language sql as $$
  insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, type)
  values (p_ws, p_ch, 'human', p_user, p_body, p_type) returning id;
$$;
create function pg_temp.ev(p_msg uuid) returns public.delivery_events language sql as $$
  select * from public.delivery_events where message_id = p_msg;
$$;
-- Hands the event out, and has it run into the channel's processing timeout.
create function pg_temp.late(p_token text, p_msg uuid) returns void language plpgsql as $$
begin
  perform public.hub_report_status(p_token, (pg_temp.ev(p_msg)).id, 'accepted', null, '{}');
  alter table public.delivery_events disable trigger user;
  update public.delivery_events set updated_at = now() - interval '1 hour' where message_id = p_msg;
  alter table public.delivery_events enable trigger user;
  perform public.hub_sweep();
end;
$$;
create function pg_temp.log(p_msg uuid) returns text language sql as $$
  select string_agg(l.state::text, ',' order by l.id) from public.message_state_log l
  where l.message_id = p_msg and l.state <> 'published';
$$;

do $test$
declare
  u uuid := gen_random_uuid();
  ws uuid; gen uuid; t_ann text; t_bob text;
  m uuid; e public.delivery_events; r jsonb; n int;
  checks int := 0; failures text[] := '{}';
begin
  insert into auth.users (id, email, aud, role) values (u, 'read@example.test', 'authenticated', 'authenticated');
  ws := (public.hub_bootstrap(u)->'workspace'->>'id')::uuid;
  select id into gen from public.channels where workspace_id = ws and name = 'general';
  t_ann := public.hub_pair_token(public.hub_connect_create(u, ws, 'ann', null, array[gen], '[]')->>'connect_code')->>'token';
  t_bob := public.hub_pair_token(public.hub_connect_create(u, ws, 'bob', null, array[gen], '[]')->>'connect_code')->>'token';

  -- 1. read
  m := pg_temp.say(ws, gen, u, '@ann thanks');
  select count(*) into n from public.messages where channel_id = gen;
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'accepted', null, '{}');
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'processing', null, '{}');
  r := public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'read', null, '{"note": "x", "body": "secret"}');
  e := pg_temp.ev(m);
  checks := checks + 1; if (r->>'state', (r->>'changed')::boolean) is distinct from ('replied', true) then failures := failures || format('read answers: %s', r); end if;
  checks := checks + 1; if e.state <> 'replied' or e.reply_message_id is not null then failures := failures || format('read ends the event: %s', e.state); end if;
  checks := checks + 1; if (select count(*) from public.messages where channel_id = gen) <> n then failures := failures || 'read posts nothing'::text; end if;
  checks := checks + 1; if (select detail from public.message_state_log where message_id = m and state = 'replied') is distinct from '{"note": "x", "no_reply": true}'::jsonb then failures := failures || 'read is marked in the log'::text; end if;
  checks := checks + 1; if (select self_status::text from public.connectors where id = e.connector_id) is distinct from 'idle' then failures := failures || 'read leaves the bot idle'::text; end if;
  r := public.hub_report_status(t_ann, e.id, 'read', null, '{}');
  checks := checks + 1; if (r->>'changed')::boolean or pg_temp.log(m) <> 'dispatched,delivered,accepted,processing,replied' then failures := failures || format('read twice changes nothing: %s', pg_temp.log(m)); end if;
  update public.delivery_events set updated_at = now() - interval '1 hour' where id = e.id;
  perform public.hub_sweep();
  checks := checks + 1; if (pg_temp.ev(m)).state <> 'replied' then failures := failures || 'a read event does not time out'::text; end if;

  -- straight from dispatched: receipt is implied, and it is not handed out again
  m := pg_temp.say(ws, gen, u, '@ann ok');
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'read', null, '{}');
  checks := checks + 1; if pg_temp.log(m) <> 'dispatched,delivered,replied' then failures := failures || format('read implies receipt: %s', pg_temp.log(m)); end if;
  checks := checks + 1; if jsonb_array_length(public.hub_poll(t_ann, 0, 50, true)->'events') <> 0 then failures := failures || 'a read event is not handed out again'::text; end if;

  -- not for a task, another bot's event, or a word it doesn't know
  m := pg_temp.say(ws, gen, u, '@ann make a table', 'task_request');
  checks := checks + 1; if pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, ''{}'')', t_ann, (pg_temp.ev(m)).id)) <> '22023'
    or (pg_temp.ev(m)).state <> 'dispatched' then failures := failures || 'a task cannot be read away'::text; end if;
  m := pg_temp.say(ws, gen, u, '@ann hi');
  checks := checks + 1; if pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''read'', null, ''{}'')', t_bob, (pg_temp.ev(m)).id)) <> 'P0002' then failures := failures || 'another bot cannot read it away'::text; end if;
  checks := checks + 1; if pg_temp.outcome(format('select public.hub_report_status(%L, %s, ''replied'', null, ''{}'')', t_ann, (pg_temp.ev(m)).id)) <> '22023'
    or pg_temp.outcome(format('select public.hub_report_status(%L, %s, null, null, ''{}'')', t_ann, (pg_temp.ev(m)).id)) <> '22023' then failures := failures || 'other states are still refused'::text; end if;

  -- 2. after a time-out
  m := pg_temp.say(ws, gen, u, '@ann a long job');
  perform pg_temp.late(t_ann, m);
  checks := checks + 1; if (pg_temp.ev(m)).state <> 'timeout' then failures := failures || format('it times out first: %s', (pg_temp.ev(m)).state); end if;
  r := public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'processing', null, '{}');
  checks := checks + 1; if (r->>'changed')::boolean then failures := failures || 'only an answer ends a time-out'::text; end if;
  r := public.hub_send_message(t_ann, null, 'done', 'late-1', (pg_temp.ev(m)).id, 'text');
  e := pg_temp.ev(m);
  checks := checks + 1; if e.state <> 'replied' or e.reply_message_id is distinct from (r->>'message_id')::uuid or e.last_error_code is not null then failures := failures || format('a late reply counts: %s', to_jsonb(e)); end if;
  checks := checks + 1; if pg_temp.log(m) not like '%timeout,replied' then failures := failures || format('the log keeps the time-out: %s', pg_temp.log(m)); end if;
  m := pg_temp.say(ws, gen, u, '@ann fyi');
  perform pg_temp.late(t_ann, m);
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'read', null, '{}');
  checks := checks + 1; if (pg_temp.ev(m)).state <> 'replied' or (pg_temp.ev(m)).last_error_code is not null then failures := failures || 'a late read counts'::text; end if;

  -- failed is final
  m := pg_temp.say(ws, gen, u, '@ann fails');
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'failed', 'other', '{}');
  perform public.hub_report_status(t_ann, (pg_temp.ev(m)).id, 'read', null, '{}');
  perform public.hub_send_message(t_ann, null, 'oh', 'late-2', (pg_temp.ev(m)).id, 'text');
  checks := checks + 1; if (pg_temp.ev(m)).state <> 'failed' then failures := failures || 'failed stays failed'::text; end if;

  -- 3. what the connector sends for a hand-off: a reply, then a task, both to the same event
  m := pg_temp.say(ws, gen, u, '@ann plan it');
  perform public.hub_send_message(t_ann, null, 'planned', 'reply:1', (pg_temp.ev(m)).id, 'text');
  r := public.hub_send_message(t_ann, null, '@bob write it up', 'task:1:0', (pg_temp.ev(m)).id, 'task_request');
  checks := checks + 1; if (r->>'hop')::int <> 1 or (r->>'duplicate')::boolean then failures := failures || format('a task after the reply: %s', r); end if;
  m := (r->>'message_id')::uuid;
  perform public.hub_send_message(t_bob, null, 'written', 'reply:2', (pg_temp.ev(m)).id, 'task_result');
  checks := checks + 1; if (select state from public.task_assignments where message_id = m) <> 'done' then failures := failures || 'its result closes the task'::text; end if;

  if cardinality(failures) > 0 then
    raise exception '% of % checks failed: %', cardinality(failures), checks, array_to_string(failures, ' | ');
  end if;
  raise notice 'READ WITHOUT REPLY: % checks passed', checks;
end;
$test$;
rollback;
