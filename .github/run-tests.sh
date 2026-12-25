#!/usr/bin/env bash
# Runs each test file on its own and goes on after a failure, so one run names every file that fails.
#   .github/run-tests.sh python3 connector/tests/test_*.py
#   SHARD=1/3 .github/run-tests.sh node web/tests/*.test.mjs      (every third file, from the first)
# To show that a test notices a fault: only this file is run, and it must fail, in a check with these words in it.
#   EXPECT_FAIL=web/tests/theme.test.mjs EXPECT_TEXT='words of the check' .github/run-tests.sh node web/tests/*.test.mjs
set -u
run=$1; shift
shard=${SHARD:-1/1}; expect=${EXPECT_FAIL:-}
if [ -n "$expect" ]; then
  [ -n "${EXPECT_TEXT:-}" ] || { echo "::error::EXPECT_FAIL needs EXPECT_TEXT, words of the check that must fail"; exit 1; }
  known=; for file in "$@"; do [ "$file" != "$expect" ] || known=1; done
  [ -n "$known" ] || { echo "::error::$expect is not one of the test files here"; exit 1; }
  set -- "$expect"; shard=1/1
  log=$(mktemp); trap 'rm -f "$log"' EXIT
fi
mine=${shard%/*}; of=${shard#*/}
i=0; ran=0; failed=()
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
printf '| Test | Result | Seconds |\n| --- | --- | --- |\n' >> "$summary"
for file in "$@"; do
  i=$((i + 1))
  [ $((i % of)) -eq $((mine % of)) ] || continue
  ran=$((ran + 1)); start=$SECONDS
  echo "::group::$file"
  timeout --kill-after=10 600 "$run" "$file" < /dev/null 2>&1 | tee "${log:-/dev/null}"; code=${PIPESTATUS[0]}
  echo "::endgroup::"
  took=$((SECONDS - start)); result=pass
  if [ -n "$expect" ]; then # 124 and 137: stopped after the time limit, which says nothing about the check
    if [ "$code" -ne 0 ] && [ "$code" -ne 124 ] && [ "$code" -ne 137 ] &&
      grep -Ev '^ *(PASS|ok) ' "$log" | grep -i fail | grep -qF -- "$EXPECT_TEXT"; then
      result="pass (failed, as it had to)"
    else
      result="FAIL (exit $code, and no failed check with: $EXPECT_TEXT)"
      failed+=("$file"); echo "::error title=$file::$result"
    fi
  elif [ "$code" -ne 0 ]; then
    result="FAIL (exit $code)"; [ "$code" -eq 124 ] && result="FAIL (stopped after 600 s)"
    failed+=("$file"); echo "::error file=$file,title=$file::$result"
  fi
  echo "$result  $file  ${took}s"
  echo "| $file | $result | $took |" >> "$summary"
done
echo "$((ran - ${#failed[@]}))/$ran test files passed"
[ "$ran" -gt 0 ] || { echo "::error::no test files were run"; exit 1; }
[ ${#failed[@]} -eq 0 ] || { printf 'FAIL %s\n' "${failed[@]}"; exit 1; }
