#!/usr/bin/env bash
# Two bot messages at the same time with one left in the channel's budget:
# exactly one goes out.
#
# Session A posts and keeps its transaction open until session B, posting
# too, waits for it (checked in pg_stat_activity). Once A commits, B must be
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
  rm -rf "$tmp" # first: this also lets go of a transaction that is still open
  q -c "delete from public.workspaces where id = '$ws'; delete from auth.users where id = '$uid';" >/dev/null || true
}
trap cleanup EXIT

# No fixed times here, so a slow machine only makes it slower.
# first <name> <sql>: runs it, says so with its application_name, and keeps the transaction open until let_go.
first() { : > "$tmp/open"
  { echo "begin; $2"; echo "set application_name = '$1';"; while [ -e "$tmp/open" ]; do sleep 0.1; done; echo "commit;"; } | q > "$tmp/$1" 2>&1 & a=$!
  until [ "$(q -c "select count(*) from pg_stat_activity where application_name = '$1'")" = "1" ]; do
    kill -0 $a 2>/dev/null || fail "$1: $(cat "$tmp/$1")"; done; }
let_go() { rm "$tmp/open"; wait $a || fail "$1: $(cat "$tmp/$1")"; }
# second <name> <sql>: runs it meanwhile, until it waits for a lock or is over; $waiting says which.
second() { { echo "set application_name = '$1';"; echo "$2"; } | q > "$tmp/$1" 2>&1 & b=$!; waiting=
  while [ "$waiting" != "Lock" ] && kill -0 $b 2>/dev/null; do
    waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = '$1' and state = 'active'"); done; }

first budget-race-a "select public.hub_send_message('$one', '$gen', 'from one', null, null, 'text');"
second budget-race-b "select public.hub_send_message('$two', '$gen', 'from two', null, null, 'text');"
let_go budget-race-a
wait $b && fail "session B posted too: $(cat "$tmp/budget-race-b")"
[ "$waiting" = "Lock" ] || fail "session B was not waiting for A (wait_event_type='$waiting')"
grep -q 'budget_exceeded' "$tmp/budget-race-b" || fail "session B: want budget_exceeded, got: $(cat "$tmp/budget-race-b")"
n=$(q -c "select count(*) from public.messages where channel_id = '$gen' and sender_kind = 'agent'")
[ "$n" = "1" ] || fail "want 1 bot message, got $n"

q -c "update public.channels set daily_message_budget = 100 where id = '$gen'"
first budget-race-c "select public.hub_send_message('$one', '$gen', 'slow', null, null, 'text');"
msg=$(q -c "insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ('$ws', '$gen', 'human', '$uid', '@echo hi') returning id")
q -c "set lock_timeout = '1s'; select private.hosted_echo_run()" > "$tmp/d.out" 2>&1 || fail "@echo's run: $(cat "$tmp/d.out")"
kill -0 $a 2>/dev/null || fail "the slow message was over too early to tell"
got=$(q -c "select state || ' ' || (attempt > 0) from public.delivery_events where message_id = '$msg'")
let_go budget-race-c
[ "$got" = "dispatched true" ] || fail "@echo's event while a bot is posting: want it fetched and left, got '$got'"

first budget-race-e "select public.hub_send_message('$one', '$gen', 'before the pause', null, null, 'text');"
second budget-race-f "select public.hub_send_message('$two', '$gen', 'after the pause', null, null, 'text');"
q -c "set lock_timeout = '1s'; update public.channels set paused_at = now() where id = '$gen'" || fail "pausing had to wait for a bot"
kill -0 $a 2>/dev/null || fail "session E was over before the pause"
let_go budget-race-e
[ "$waiting" = "Lock" ] || fail "session F was not waiting for E (wait_event_type='$waiting')"
wait $b && fail "session F posted in a paused channel: $(cat "$tmp/budget-race-f")"
grep -q 'channel_paused' "$tmp/budget-race-f" || fail "session F: want channel_paused, got: $(cat "$tmp/budget-race-f")"
echo "channel_budget_race: all checks passed (B waited for A, then got budget_exceeded; @echo did not wait; a pause during the wait counts)"
