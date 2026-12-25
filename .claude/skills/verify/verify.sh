#!/usr/bin/env bash
# Walks through Botdle in a real browser against a stack of its own, and removes the stack: see SKILL.md.
#   .claude/skills/verify/verify.sh [folder for the picture]
# The stack, the page, the bot and the walk are web/tests/flows.sh; this gets the machine ready and picks the part.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
shots="${1:-$(mktemp -d)}"
mkdir -p "$shots"
shots="$(cd "$shots" && pwd)"
rm -f "$shots"/chromium-channel.png "$shots"/chromium-channel-failed.png # an older picture must not pass for this run's

.claude/hooks/session-start.sh || true # does nothing outside a cloud machine; what is missing for this is noticed below
[ -d web/tests/node_modules/playwright ] || { echo "Playwright is missing: README.md, Tests, has the line that installs it" >&2; exit 1; }
.claude/skills/verify/docker.sh || { echo "VERIFY FAILED: Docker is not ready"; exit 1; }

status=0
ONLY=channel SHOTS="$shots" web/tests/flows.sh chromium || status=$?
ls "$shots"/chromium-channel*.png 2>/dev/null || echo "no picture: it did not get as far as the browser"
if [ "$status" = 0 ]; then echo "VERIFY PASSED in ${SECONDS}s"; else echo "VERIFY FAILED in ${SECONDS}s"; fi
exit "$status"
