#!/usr/bin/env bash
# Two bot messages at the same time with one left in the channel's budget:
# exactly one goes out.
#
# Session A posts and keeps its transaction open for 3 seconds. Session B posts
# meanwhile: it must wait (checked in pg_stat_activity) and, once A commits, be
# refused with budget_exceeded. Two sessions need committed rows, so this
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
echo "channel_budget_race: all checks passed (B waited for A, then got budget_exceeded; one message)"
