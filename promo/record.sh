#!/usr/bin/env bash
# Records the footage of the demo video into promo/raw/, against a Supabase stack of its own that is removed at the end:
#
#   promo/record.sh                   all four takes, about 10 minutes
#   promo/record.sh zh portrait       one of them
#
# Needs what web/tests/flows.sh needs (Docker, Node, python3, Playwright with Chromium), and the fonts Noto Sans CJK
# (Debian and Ubuntu: fonts-noto-cjk). The stack is that of flows.sh, which also checks here that sign-in and a bot's reply work.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

log="$(mktemp)"
# flows.sh prints how to remove what it started. It prints nothing of that when the stack was somebody else's.
cleanup() {
  local status=$? stop
  trap '' INT TERM
  stop="$(sed -n 's/^  \(npx --yes supabase@.* stop --no-backup .*\)$/\1/p' "$log" | tail -n 1)"
  if grep -q '^KEEP=1: the stack stays up' "$log" && [ -n "$stop" ]; then
    echo "removing the stack"
    bash -c "$stop" >/dev/null 2>&1 || { echo "could not remove it: $stop" >&2; status=1; }
  fi
  rm -f "$log"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "starting the stack (a minute or two)"
KEEP=1 ONLY=channel web/tests/flows.sh chromium >"$log" 2>&1 || { tail -n 40 "$log" >&2; exit 1; }
for name in SUPABASE_URL SUPABASE_ANON_KEY MAILPIT_URL; do
  value="$(sed -n "s/^  export $name='\(.*\)'\$/\1/p" "$log")"
  [ -n "$value" ] || { echo "web/tests/flows.sh did not print $name" >&2; exit 1; }
  export "$name=$value"
done
node promo/record.mjs "$@"
