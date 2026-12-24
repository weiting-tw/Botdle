#!/usr/bin/env bash
# 建立專用環境並跑完全部測試；任何一步失敗就以非零結束。
# 可用 PYTHON=/usr/bin/python3 指定直譯器（預設 python3）。需要 Node 與 npm（實測版本見 README）。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

"${PYTHON:-python3}" -m venv --clear .venv
.venv/bin/python -m pip install --quiet --disable-pip-version-check --require-hashes --only-binary :all: -r requirements.txt
npm ci --ignore-scripts --no-audit --no-fund --loglevel=error

echo "$(.venv/bin/python -V)，cryptography $(.venv/bin/python -c 'import cryptography; print(cryptography.__version__)')，Node $(node -v)"
if [ $# -gt 0 ]; then exec .venv/bin/python test_e2e.py "$@"; fi

# 兩個方向各自獨立，同時跑比較快
logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
.venv/bin/python test_e2e.py IssuerJsOthersPython >"$logs/js" 2>&1 & js=$!
.venv/bin/python test_e2e.py IssuerPythonOthersJs OfficialVectors >"$logs/py" 2>&1 & py=$!
status=0
wait "$js" || status=1
wait "$py" || status=1
cat "$logs/js" "$logs/py"
[ "$status" = 0 ] && echo "全部通過" || echo "有測試失敗"
exit "$status"
