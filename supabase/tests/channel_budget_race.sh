#!/usr/bin/env bash
# Two bot messages at the same time with one left in the channel's budget:
# exactly one goes out.
#
# Session A posts and keeps its transaction open for 3 seconds. Session B posts
# meanwhile: it must wait (checked in pg_stat_activity) and, once A commits, be
# refused with budget_exceeded. Then the built-in @echo has to answer while a bot
# is posting: it must not wait (its run holds rows the other one may need) but
# leave the event for later. Last, someone pauses the channel while B waits: B
# must be refused, though the channel was open when it began. Two sessions need committed rows, so this
# creates a throwaway owner and deletes it (and its workspace) at the end.
# Scratch database only.
#
#   PSQL='psql postgresql://postgres:postgres@127.0.0.1:54322/postgres' bash supabase/tests/channel_budget_race.sh
set -euo pipefail
PSQL=${PSQL:-psql postgresql://postgres:postgres@127.0.0.1:54322/postgres}
q() { $PSQL -qtAX -v ON_ERROR_STOP=1 "$@"; }
tmp=$(mktemp -d)
fail() { echo "channel_budget_race: FAILED: $*"; exit 1; }

read -r uid ws gen one two < <(q <<'SQL'
insert into auth.users (id, email, aud, role)
values (gen_random_uuid(), 'budget-race@example.test', 'authenticated', 'authenticated') returning id as uid \gset
select public.hub_bootstrap(:'uid')->'workspace'->>'id' as ws \gset
select id as gen from public.channels where workspace_id = :'ws' and name = 'general' \gset
select public.hub_pair_token(public.hub_connect_create(:'uid', :'ws', 'race-one', null, array[:'gen']::uuid[], '[]'::jsonb)->>'connect_code')->>'token' as one \gset
select public.hub_pair_token(public.hub_connect_create(:'uid', :'ws', 'race-two', null, array[:'gen']::uuid[], '[]'::jsonb)->>'connect_code')->>'token' as two \gset
update public.channels set daily_message_budget = 1 where id = :'gen';
\echo :uid :ws :gen :one :two
SQL
)
cleanup() {
  q -c "delete from public.workspaces where id = '$ws'; delete from auth.users where id = '$uid';" >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

q > "$tmp/a.out" 2>&1 <<SQL &
begin;
select public.hub_send_message('$one', '$gen', 'from one', null, null, 'text');
select pg_sleep(3);
commit;
SQL
a=$!
sleep 1
q > "$tmp/b.out" 2>&1 <<SQL &
set application_name = 'budget-race-b';
select public.hub_send_message('$two', '$gen', 'from two', null, null, 'text');
SQL
b=$!
sleep 1
waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = 'budget-race-b' and state = 'active'")
wait $a || fail "session A: $(cat "$tmp/a.out")"
wait $b && fail "session B posted too: $(cat "$tmp/b.out")"
[ "$waiting" = "Lock" ] || fail "session B was not waiting for A (wait_event_type='$waiting')"
grep -q 'budget_exceeded' "$tmp/b.out" || fail "session B: want budget_exceeded, got: $(cat "$tmp/b.out")"
n=$(q -c "select count(*) from public.messages where channel_id = '$gen' and sender_kind = 'agent'")
[ "$n" = "1" ] || fail "want 1 bot message, got $n"

q -c "update public.channels set daily_message_budget = 100 where id = '$gen'"
q > "$tmp/c.out" 2>&1 <<SQL &
begin;
select public.hub_send_message('$one', '$gen', 'slow', null, null, 'text');
select pg_sleep(4);
commit;
SQL
c=$!
sleep 1
msg=$(q -c "insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ('$ws', '$gen', 'human', '$uid', '@echo hi') returning id")
q -c "set lock_timeout = '1s'; select private.hosted_echo_run()" > "$tmp/d.out" 2>&1 || fail "@echo's run: $(cat "$tmp/d.out")"
kill -0 $c 2>/dev/null || fail "the slow message was over too early to tell"
got=$(q -c "select state || ' ' || (attempt > 0) from public.delivery_events where message_id = '$msg'")
wait $c || fail "session C: $(cat "$tmp/c.out")"
[ "$got" = "dispatched true" ] || fail "@echo's event while a bot is posting: want it fetched and left, got '$got'"
q > "$tmp/e.out" 2>&1 <<SQL &
begin;
select public.hub_send_message('$one', '$gen', 'before the pause', null, null, 'text');
select pg_sleep(4);
commit;
SQL
e=$!
sleep 1
q > "$tmp/f.out" 2>&1 <<SQL &
set application_name = 'budget-race-f';
select public.hub_send_message('$two', '$gen', 'after the pause', null, null, 'text');
SQL
f=$!
sleep 1
waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = 'budget-race-f' and state = 'active'")
q -c "set lock_timeout = '1s'; update public.channels set paused_at = now() where id = '$gen'" || fail "pausing had to wait for a bot"
kill -0 $e 2>/dev/null || fail "session E was over before the pause"
wait $e || fail "session E: $(cat "$tmp/e.out")"
[ "$waiting" = "Lock" ] || fail "session F was not waiting for E (wait_event_type='$waiting')"
wait $f && fail "session F posted in a paused channel: $(cat "$tmp/f.out")"
grep -q 'channel_paused' "$tmp/f.out" || fail "session F: want channel_paused, got: $(cat "$tmp/f.out")"
echo "channel_budget_race: all checks passed (B waited for A, then got budget_exceeded; @echo did not wait; a pause during the wait counts)"
