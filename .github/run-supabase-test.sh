#!/usr/bin/env bash
# One file of supabase/tests/ by its type, against the stack run-supabase-tests.sh started (PSQL, SUPABASE_*).
set -u
file=$1
case "$file" in
  *.sh) exec bash "$file" ;;
  *.py) exec python3 "$file" ;;
  *.sql) ;;
  *) echo "no way to run this type of file: $file"; exit 1 ;;
esac

log=$(mktemp)
trap 'rm -f "$log"' EXIT
$PSQL -v ON_ERROR_STOP=1 <"$file" 2>&1 | tee "$log"
code=${PIPESTATUS[0]}
# Some files keep nothing by always ending in an exception; its message is the verdict.
[ "$code" -eq 3 ] && grep -Eq 'ERROR: +(RLS|SECURITY|ATTACHMENT) TESTS PASSED: [0-9]+ checks' "$log" && exit 0
[ "$code" -eq 0 ] || exit "$code"
# A file that did nothing also exits 0, so it has to say that it passed.
grep -Eq 'NOTICE: .*checks passed|PASSED: [0-9]+ checks' "$log" || { echo "$file: exit 0, but no line saying that its checks passed"; exit 1; }
