#!/usr/bin/env bash
# Every test in supabase/tests/ against a Supabase stack of its own, with all migrations applied from scratch.
# Before them, supabase/db_functions.py check: the function files in supabase/db-functions against that database.
# SHARD=1/2 and SHARD=2/2 run half of the files each (run-tests.sh), on two computers; the check is in the first.
# CI runs this on every pull request (.github/workflows/database.yml). Needs Docker, Node, python3, openssl, curl.
# The stack is the project botdle-dbtests on ports 253xx, built from a copy of supabase/ and removed at the end.
# The tests run one at a time: http_plan_limits.py switches limits on for the whole database.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

project=botdle-dbtests
cli=(npx --yes supabase@3.8.0)

# Left out by name; every other file is run, and one of an unknown type fails.
# Both were written against data that exists in the hosted project and have no pass or fail of their own.
left_out=(rls_web_user_isolation.sql concurrency_isolation.ts)
sql=(); sh=(); py=(); other=()
for file in supabase/tests/*; do
  [ -f "$file" ] || continue
  if [[ " ${left_out[*]} " == *" ${file##*/} "* ]]; then
    echo "not run: $file (needs data of the hosted project, has no pass/fail of its own)"
    continue
  fi
  case "$file" in
    *.sql) sql+=("$file") ;;
    *.sh) sh+=("$file") ;;
    *.py) py+=("$file") ;;
    *) other+=("$file") ;;
  esac
done
files=("${sql[@]}" "${sh[@]}" "${py[@]}" "${other[@]}")

# The files that wait the longest go last, in an order that gives both halves about as much of them: the files are dealt
# out in turn. This is only about time: a file that is not named here is run just the same, and a name without a file
# does nothing. Seconds: 12, 3, 13, 39, 11 to 61 (it waits for the next full minute), 42.
slow=(channel_budget_race.sh connect_code_race.sh bot_permission_race.sh http_mcp_events.py http_task_reassign.py http_redelivery.py)
first=(); last=()
for file in "${files[@]}"; do [[ " ${slow[*]} " == *" ${file##*/} "* ]] || first+=("$file"); done
for name in "${slow[@]}"; do [ ! -f "supabase/tests/$name" ] || last+=("supabase/tests/$name"); done
files=("${first[@]}" "${last[@]}")
echo "test files: ${#sql[@]} sql, ${#sh[@]} sh, ${#py[@]} py, ${#other[@]} other"
[ ${#files[@]} -gt 0 ] || { echo "::error::no test files found"; exit 1; }

running="$(docker ps -aq --filter "label=com.supabase.cli.project=$project")"
if [ -n "$running" ]; then
  echo "There are containers of $project already. When nobody uses them:" >&2
  echo "  ${cli[*]} stop --no-backup --project-id $project" >&2
  exit 1
fi

# From here on the stack is ours to remove.
tmp="$(mktemp -d)"
cleanup() {
  local status=$?
  trap '' INT TERM
  "${cli[@]}" --workdir "$tmp" stop --no-backup --project-id "$project" >"$tmp/stop.log" 2>&1 ||
    { cat "$tmp/stop.log"; echo "could not stop: ${cli[*]} stop --no-backup --project-id $project"; status=1; }
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$tmp/supabase"
cp -R supabase/config.toml supabase/migrations supabase/functions "$tmp/supabase/"
config="$tmp/supabase/config.toml"
sed "s/^project_id *=.*/project_id = \"$project\"/" supabase/config.toml >"$config"
cat >>"$config" <<TOML

# Below the ports Linux gives to outgoing connections (32768 and up), so that none of them is taken.
[api]
port = 25321
[db]
port = 25322
shadow_port = 25320
[local_smtp]
port = 25324
[studio]
enabled = false
[analytics]
enabled = false
[edge_runtime]
inspector_port = 25383
# The tests sign many people up from one address.
[auth.rate_limit]
email_sent = 1000
sign_in_sign_ups = 1000
token_verifications = 1000
token_refresh = 1000
TOML

# The webhook receiver of http_mcp_events.py runs on this machine; the functions have to be told about it
# before they start. 172.17.0.1 is this machine as Linux containers see it.
export RECEIVER_DIR="$tmp/receiver" RECEIVER_PORT=25443
python3 supabase/tests/http_mcp_events.py setup "$RECEIVER_DIR" 172.17.0.1 >"$tmp/supabase/functions/.env"

echo "starting the stack"
SECONDS=0
if ! "${cli[@]}" --workdir "$tmp" start -x studio,postgres-meta,imgproxy,logflare,vector,supavisor >"$tmp/start.log" 2>&1; then
  tail -n 60 "$tmp/start.log"
  echo "::error::the stack did not start; the log above says why, and names a migration that fails"
  exit 1
fi

"${cli[@]}" --workdir "$tmp" status -o env >"$tmp/status.env" 2>>"$tmp/start.log" || { tail -n 60 "$tmp/start.log"; exit 1; }
value() { sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" "$tmp/status.env"; }
SUPABASE_URL="$(value API_URL)"
SUPABASE_ANON_KEY="$(value PUBLISHABLE_KEY)"
[ -n "$SUPABASE_ANON_KEY" ] || SUPABASE_ANON_KEY="$(value ANON_KEY)"
SUPABASE_JWT_SECRET="$(value JWT_SECRET)"
MAILPIT_URL="$(value MAILPIT_URL)"
if [ -z "$SUPABASE_URL" ] || [ -z "$SUPABASE_ANON_KEY" ] || [ -z "$SUPABASE_JWT_SECRET" ] || [ -z "$MAILPIT_URL" ]; then
  echo "supabase status gave no API_URL, key, JWT_SECRET or MAILPIT_URL" >&2
  exit 1
fi
export SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_JWT_SECRET MAILPIT_URL
export PSQL="docker exec -i supabase_db_$project psql -U postgres -d postgres"

wanted="$(find supabase/migrations -type f | wc -l | tr -d ' ')"
applied="$($PSQL -qtAX -c 'select count(*) from supabase_migrations.schema_migrations' </dev/null)"
if [ "$applied" != "$wanted" ]; then
  tail -n 60 "$tmp/start.log"
  echo "::error::$wanted files in supabase/migrations, $applied migrations applied"
  exit 1
fi

# On the database as the migrations left it, before any test. The tests run also when it fails.
functions=0
if [[ "${SHARD:-1/1}" == 1/* ]]; then
  python3 supabase/db_functions.py check || functions=$?
fi
[ "$functions" -eq 0 ] || echo "::error::supabase/db-functions and the database differ (db_functions.py check, above)"

limit=$((SECONDS + 180))
until curl -fsS -m 5 -o /dev/null "$SUPABASE_URL/functions/v1/api/v1/health" 2>/dev/null; do
  if [ "$SECONDS" -ge "$limit" ]; then
    tail -n 60 "$tmp/start.log"
    echo "::error::the api function did not answer"
    exit 1
  fi
  sleep 2
done
echo "the stack started in ${SECONDS}s, $applied migrations applied"

status=0
.github/run-tests.sh .github/run-supabase-test.sh "${files[@]}" || status=$?
if [ "$functions" -ne 0 ]; then
  echo "::error::db_functions.py check failed: it names the functions before the tests, above"
  status=1
fi
exit "$status"
