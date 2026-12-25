#!/usr/bin/env bash
# Two exchanges of one connect code at the same time: exactly one gets a token.
#
# Session A exchanges the code and keeps its transaction open until
# session B, asking for the same code, waits for A's row lock (checked in
# pg_stat_activity). Once A commits, B must fail with 55000 (HTTP
# 409). Two sessions need committed rows, so this creates a throwaway owner
# and deletes it (and its workspace) at the end. Scratch database only.
#
#   PSQL='psql postgresql://postgres:postgres@127.0.0.1:54322/postgres' bash supabase/tests/connect_code_race.sh
#   PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' bash supabase/tests/connect_code_race.sh
set -euo pipefail
PSQL=${PSQL:-psql postgresql://postgres:postgres@127.0.0.1:54322/postgres}
q() { $PSQL -qtAX -v ON_ERROR_STOP=1 "$@"; }
tmp=$(mktemp -d)
fail() { echo "connect_code_race: FAILED: $*"; exit 1; }

read -r uid ws code < <(q <<'SQL'
insert into auth.users (id, email, aud, role)
values (gen_random_uuid(), 'race-check@example.test', 'authenticated', 'authenticated') returning id as uid \gset
select public.hub_bootstrap(:'uid')->'workspace'->>'id' as ws \gset
select id as gen from public.channels where workspace_id = :'ws' and name = 'general' \gset
select public.hub_connect_create(:'uid', :'ws', 'race-check', 'Race Check', array[:'gen']::uuid[], '[]'::jsonb)->>'connect_code' as code \gset
\echo :uid :ws :code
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

first race-check-a "select public.hub_pair_token('$code')->>'token';"
second race-check-b "\\set VERBOSITY verbose
select public.hub_pair_token('$code');"
let_go race-check-a
wait $b && fail "session B got a token too: $(cat "$tmp/race-check-b")"

tok=$(grep -o 'bdl_[A-Za-z0-9_-]*' "$tmp/race-check-a" | head -1)
[ -n "$tok" ] || fail "session A got no token: $(cat "$tmp/race-check-a")"
[ "$waiting" = "Lock" ] || fail "session B was not waiting for A's lock (wait_event_type='$waiting')"
grep -q '55000' "$tmp/race-check-b" || fail "session B: want 55000, got: $(cat "$tmp/race-check-b")"
n=$(q -c "select count(*) from public.connector_credentials k join public.connectors c on c.id = k.connector_id
          join public.agents ag on ag.id = c.agent_id where ag.workspace_id = '$ws' and ag.handle = 'race-check'")
[ "$n" = "1" ] || fail "want 1 credential, got $n"
[ "$(q -c "select (private.hub_connector('$tok')).id is not null")" = "t" ] || fail "A's token does not work"
echo "connect_code_race: all checks passed (B waited for A's lock, then got 55000; one credential)"
