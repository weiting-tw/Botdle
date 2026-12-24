#!/usr/bin/env bash
# All tests of the end-to-end encryption modules, from the root of the repo:
#
#   tests/e2e/run.sh                                  everything
#   PYTHON=/usr/bin/python3 tests/e2e/run.sh          with another Python (3.9 or newer)
#   tests/e2e/run.sh Rules IssuerJs.test_removed_bot  only these
#
# Needs Node 22 or newer. Python packages go into tests/e2e/.venv; nothing comes from npm.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

requirements=../../connector/requirements-e2e.txt
base="${PYTHON:-python3}"
stamp="$("$base" -c 'import sys; print(sys.version, sys.executable)') $(cksum <"$requirements")"
if [ "$(cat .venv/stamp 2>/dev/null || true)" != "$stamp" ]; then
  "$base" -m venv --clear .venv
  .venv/bin/python -m pip install --quiet --disable-pip-version-check --require-hashes --only-binary :all: -r "$requirements"
  echo "$stamp" >.venv/stamp
fi
python=.venv/bin/python
echo "$("$python" -V), cryptography $("$python" -c 'import cryptography; print(cryptography.__version__)'), Node $(node -v)"

if [ $# -gt 0 ]; then exec "$python" test_e2e.py "$@"; fi

# The parts don't need each other, so they run at the same time.
logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
mkdir "$logs/codes"
parts=(Rules Messages IssuerJs IssuerPython Vectors)
pids=()
for part in "${parts[@]}"; do
  E2E_CODES="$logs/codes" "$python" test_e2e.py "$part" >"$logs/$part" 2>&1 &
  pids+=($!)
done
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
for part in "${parts[@]}"; do echo "== $part"; cat "$logs/$part"; done
"$python" test_e2e.py --codes "$logs/codes" || status=1
if [ "$status" = 0 ]; then echo "all passed"; else echo "there were failures"; fi
exit "$status"
