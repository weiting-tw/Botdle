#!/usr/bin/env bash
# Two exchanges of one connect code at the same time: exactly one gets a token.
#
# Session A exchanges the code and keeps its transaction open for 3 seconds.
# Session B asks for the same code meanwhile: it must wait for A's row lock
# (checked in pg_stat_activity) and, once A commits, fail with 55000 (HTTP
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
  q -c "delete from public.workspaces where id = '$ws'; delete from auth.users where id = '$uid';" >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

q > "$tmp/a.out" 2>&1 <<SQL &
begin;
select public.hub_pair_token('$code')->>'token';
select pg_sleep(3);
commit;
SQL
a=$!
sleep 1
q > "$tmp/b.out" 2>&1 <<SQL &
\set VERBOSITY verbose
set application_name = 'race-check-b';
select public.hub_pair_token('$code');
SQL
b=$!
sleep 1
waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = 'race-check-b' and state = 'active'")
wait $a || fail "session A: $(cat "$tmp/a.out")"
wait $b && fail "session B got a token too: $(cat "$tmp/b.out")"

tok=$(grep -o 'bdl_[A-Za-z0-9_-]*' "$tmp/a.out" | head -1)
[ -n "$tok" ] || fail "session A got no token: $(cat "$tmp/a.out")"
[ "$waiting" = "Lock" ] || fail "session B was not waiting for A's lock (wait_event_type='$waiting')"
grep -q '55000' "$tmp/b.out" || fail "session B: want 55000, got: $(cat "$tmp/b.out")"
n=$(q -c "select count(*) from public.connector_credentials k join public.connectors c on c.id = k.connector_id
          join public.agents ag on ag.id = c.agent_id where ag.workspace_id = '$ws' and ag.handle = 'race-check'")
[ "$n" = "1" ] || fail "want 1 credential, got $n"
[ "$(q -c "select (private.hub_connector('$tok')).id is not null")" = "t" ] || fail "A's token does not work"
echo "connect_code_race: all checks passed (B waited for A's lock, then got 55000; one credential)"
