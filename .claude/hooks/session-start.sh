#!/usr/bin/env bash
# What the tests need and a Claude cloud machine does not have. Does nothing anywhere else.
# Each step looks first whether it is needed, so running it again costs next to nothing.
[ "${CLAUDE_CODE_REMOTE:-}" = true ] || exit 0
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
failed=0
step() { # what it is for, then the command; its output only when it fails
  local what=$1; shift
  if "$@" >"$log" 2>&1; then echo "ready: $what"; else failed=1; echo "FAILED: $what ($*)" >&2; tail -n 15 "$log" >&2; fi
}

# test_approvals.py and test_channel_context.py run connectors of old commits; test_version_bump.py compares with main.
if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  step "the whole git history (connector tests)" git fetch --quiet --unshallow origin main
fi
if ! git rev-parse --quiet --verify origin/main >/dev/null; then
  step "origin/main (connector tests)" git fetch --quiet origin main:refs/remotes/origin/main
fi

# test_auto_update.py and test_release.py sign with it.
if ! command -v ssh-keygen >/dev/null; then
  apt() { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-client; }
  step "ssh-keygen (connector tests)" apt
fi

if ! command -v deno >/dev/null; then
  step "deno (tests of the edge functions)" npm install --global --no-audit --no-fund deno@2
fi

# Both in one go: npm takes away what an earlier --no-save put there. The browser is already on the machine and fits
# only the Playwright it came with, so that version, not the one of the workflows.
playwright="$(cd / && node -p 'require("playwright/package.json").version' 2>/dev/null)" || playwright=1.66.1
want="jsdom@25 ajv@8 playwright@$playwright"
if [ "$(cat web/tests/node_modules/.session-start 2>/dev/null)" != "$want" ]; then
  # shellcheck disable=SC2086 # two words
  packages() { (cd web/tests && npm install --no-save --no-package-lock --no-audit --no-fund $want && echo "$want" >node_modules/.session-start); }
  step "$want (tests of the web page)" packages
fi
exit "$failed"
