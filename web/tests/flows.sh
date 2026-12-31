#!/usr/bin/env bash
# The flow tests of the web page (flows.mjs), those of its move to another address (move.mjs), and then once in each engine
# those of files that are kept encrypted in R2 (files-r2.mjs; not with BREAK or ONLY), in real browsers, against a
# Supabase stack of their own:
#
#   web/tests/flows.sh                chromium and webkit
#   web/tests/flows.sh webkit         one of them
#   REPEAT=5 web/tests/flows.sh       each engine 5 times in a row
#   KEEP=1 web/tests/flows.sh         leave the stack up, to run flows.mjs by hand
#
# Needs Docker, Node, python3, curl and Playwright with its browsers (README.md, Tests).
# The stack is the project botdle-flows on ports 254xx, below those Linux gives to outgoing connections, built from a copy of supabase/ and removed at the end.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

project=botdle-flows
cli=(npx --yes supabase@3.8.0)
[ $# -gt 0 ] || set -- chromium webkit
for engine in "$@"; do
  case "$engine" in chromium | webkit) ;; *) echo "usage: web/tests/flows.sh [chromium] [webkit]" >&2; exit 2 ;; esac
done

running="$(docker ps -aq --filter "label=com.supabase.cli.project=$project")"
if [ -n "$running" ]; then
  echo "There are containers of $project already: another run, or one left by KEEP=1. When nobody uses it:" >&2
  echo "  ${cli[*]} stop --no-backup --project-id $project" >&2
  exit 1
fi

# From here on the stack is ours to remove.
tmp="$(mktemp -d)"
stop=("${cli[@]}" --workdir "$tmp" stop --no-backup --project-id "$project")
cleanup() {
  local status=$?
  trap '' INT TERM
  if [ "${KEEP:-}" = 1 ]; then
    echo "KEEP=1: the stack stays up. To stop it and remove its files:"
    echo "  ${stop[*]} && rm -rf $tmp"
  else
    "${stop[@]}" >"$tmp/stop.log" 2>&1 || { cat "$tmp/stop.log"; echo "could not stop: ${cli[*]} stop --no-backup --project-id $project"; status=1; }
    rm -rf "$tmp"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$tmp/supabase"
cp -R supabase/config.toml supabase/migrations supabase/functions "$tmp/supabase/"
inspector=25483
while (: </dev/tcp/127.0.0.1/$inspector) 2>/dev/null; do inspector=$((inspector + 1)); done
config="$tmp/supabase/config.toml"
# A passkey belongs to a name, not to an IP address, and to one origin: that part has the page at this one too.
PASSKEY_ORIGIN="http://localhost:25440"
sed -e "s/^project_id *=.*/project_id = \"$project\"/" -e "s#^rp_origins *=.*#rp_origins = [\"$PASSKEY_ORIGIN\"]#" supabase/config.toml >"$config"
cat >>"$config" <<TOML

[api]
port = 25421
[db]
port = 25422
shadow_port = 25420
[local_smtp]
port = 25424
[studio]
enabled = false
[analytics]
enabled = false
[edge_runtime]
inspector_port = $inspector
[auth]
# Where move.mjs has the new address. flows.mjs names its own in every request.
site_url = "http://127.0.0.1:25430/"
# The page is served on a port that is picked at run time.
additional_redirect_urls = ["http://127.0.0.1:*/Botdle/**", "$PASSKEY_ORIGIN", "$PASSKEY_ORIGIN/Botdle/**"]
[auth.oauth_server]
enabled = true
authorization_url_path = "/oauth/consent/"
allow_dynamic_registration = true
# As in the hosted project: the first mail to an address is the confirmation. The other tests sign up without one.
[auth.email]
enable_confirmations = true
# A run signs in many times from one address.
[auth.rate_limit]
email_sent = 1000
sign_in_sign_ups = 1000
token_verifications = 1000
token_refresh = 1000
TOML

echo "starting the stack"
SECONDS=0
if ! "${cli[@]}" --workdir "$tmp" start -x studio,postgres-meta,imgproxy,logflare,vector,supavisor >"$tmp/start.log" 2>&1; then
  tail -n 60 "$tmp/start.log"
  echo "the stack did not start"
  exit 1
fi

"${cli[@]}" --workdir "$tmp" status -o env >"$tmp/status.env" 2>>"$tmp/start.log" || { tail -n 60 "$tmp/start.log"; exit 1; }
value() { sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" "$tmp/status.env"; }
SUPABASE_URL="$(value API_URL)"
SUPABASE_ANON_KEY="$(value PUBLISHABLE_KEY)"
[ -n "$SUPABASE_ANON_KEY" ] || SUPABASE_ANON_KEY="$(value ANON_KEY)"
MAILPIT_URL="$(value MAILPIT_URL)"
if [ -z "$SUPABASE_URL" ] || [ -z "$SUPABASE_ANON_KEY" ] || [ -z "$MAILPIT_URL" ]; then
  echo "supabase status gave no API_URL, key or MAILPIT_URL" >&2
  exit 1
fi
PSQL="docker exec -i supabase_db_$project psql -U postgres -d postgres"
export SUPABASE_URL SUPABASE_ANON_KEY MAILPIT_URL PSQL PASSKEY_ORIGIN

# Auth reads the mail template from Kong as it starts, and the CLI starts it before Kong listens: then it sends Supabase's
# own mail until it looks again. Started now, it finds the template.
docker restart "supabase_auth_$project" >/dev/null

limit=$((SECONDS + 180))
until curl -fsS --fail-early -m 5 -o /dev/null -H "apikey: $SUPABASE_ANON_KEY" "$SUPABASE_URL/auth/v1/health" -o /dev/null "$SUPABASE_URL/functions/v1/api/v1/health" 2>/dev/null; do
  if [ "$SECONDS" -ge "$limit" ]; then
    tail -n 60 "$tmp/start.log"
    echo "the api function or Auth did not answer"
    exit 1
  fi
  sleep 2
done
echo "the stack started in ${SECONDS}s"
if [ "${KEEP:-}" = 1 ]; then
  echo "To run the test by hand:"
  for name in SUPABASE_URL SUPABASE_ANON_KEY MAILPIT_URL PSQL PASSKEY_ORIGIN; do echo "  export $name='${!name}'"; done
  echo "  node web/tests/flows.mjs chromium"
  echo "  node web/tests/move.mjs chromium"
  echo "  node web/tests/files-r2.mjs chromium"
fi

# What the gateway says of its errors since then, when a run failed. Not what stands after a "?": that can have a token in it.
gateway() {
  docker logs --since "$1" "supabase_kong_$project" 2>&1 | grep -E '\[(error|crit|alert|emerg)\]|" 5[0-9][0-9] ' | sed -E 's/\?[^" ]*//g' | tail -n 40 | sed 's/^/  gateway: /' || true
}

status=0
for engine in "$@"; do
  for ((run = 1; run <= ${REPEAT:-1}; run++)); do
    echo "== $engine, run $run of ${REPEAT:-1}"
    if [ "${ONLY:-}" != move ]; then
      SECONDS=0
      result=passed
      since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      node web/tests/flows.mjs "$engine" || { result=failed; status=1; gateway "$since"; }
      echo "== $engine, run $run: $result in ${SECONDS}s"
    fi
    # What a person does with passkeys, once more where Auth wants to know that they are one (docs/human-check.md).
    if [ "$engine" = chromium ] && [ "$run" = 1 ] && [ -z "${BREAK:-}" ]; then
      for part in passkeys locked; do
        case "${ONLY:-}" in ""|"$part") ;; *) continue ;; esac
        SECONDS=0
        result=passed
        ONLY=$part python3 supabase/tests/support/with_captcha.py $project node web/tests/flows.mjs "$engine" || { result=failed; status=1; }
        echo "== $engine, $part, with CAPTCHA protection on: $result in ${SECONDS}s"
      done
    fi
    [ -z "${BREAK:-}" ] || continue # a fault in a page of flows.mjs
    case "${ONLY:-}" in ""|move) ;; *) continue ;; esac
    SECONDS=0
    result=passed
    node web/tests/move.mjs "$engine" || { result=failed; status=1; }
    echo "== $engine, run $run, the move: $result in ${SECONDS}s"
  done
  [ -z "${BREAK:-}${ONLY:-}" ] || continue
  echo "== $engine, files in R2"
  PROJECT=$project node web/tests/files-r2.mjs "$engine" || status=1
done
exit "$status"
