#!/usr/bin/env bash
# Runs each test file on its own and goes on after a failure, so one run names every file that fails.
#   .github/run-tests.sh python3 connector/tests/test_*.py
#   SHARD=1/3 .github/run-tests.sh node web/tests/*.test.mjs      (every third file, from the first)
set -u
run=$1; shift
shard=${SHARD:-1/1}; mine=${shard%/*}; of=${shard#*/}
i=0; ran=0; failed=()
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
printf '| Test | Result | Seconds |\n| --- | --- | --- |\n' >> "$summary"
for file in "$@"; do
  i=$((i + 1))
  [ $((i % of)) -eq $((mine % of)) ] || continue
  ran=$((ran + 1)); start=$SECONDS
  echo "::group::$file"
  timeout --kill-after=10 300 "$run" "$file" < /dev/null; code=$?
  echo "::endgroup::"
  took=$((SECONDS - start)); result=pass
  if [ "$code" -ne 0 ]; then
    result="FAIL (exit $code)"; [ "$code" -eq 124 ] && result="FAIL (stopped after 300 s)"
    failed+=("$file"); echo "::error file=$file,title=$file::$result"
  fi
  echo "$result  $file  ${took}s"
  echo "| $file | $result | $took |" >> "$summary"
done
echo "$((ran - ${#failed[@]}))/$ran test files passed"
[ "$ran" -gt 0 ] || { echo "::error::no test files were run"; exit 1; }
[ ${#failed[@]} -eq 0 ] || { printf 'FAIL %s\n' "${failed[@]}"; exit 1; }
