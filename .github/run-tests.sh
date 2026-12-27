#!/usr/bin/env bash
# Runs each test file on its own and goes on after a failure, so one run names every file that fails.
#   .github/run-tests.sh python3 connector/tests/test_*.py
#   JOBS=2 .github/run-tests.sh node web/tests/*.test.mjs         (two files at a time; whichever is free takes the next)
#   SHARD=1/3 .github/run-tests.sh node web/tests/*.test.mjs      (every third file, from the first)
# To show that a test notices a fault: only this file is run, and it must fail, in a check with these words in it.
#   EXPECT_FAIL=web/tests/theme.test.mjs EXPECT_TEXT='words of the check' .github/run-tests.sh node web/tests/*.test.mjs
set -u
run=$1; shift
shard=${SHARD:-1/1}; expect=; jobs=${JOBS:-1}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo "::error::JOBS is not a number of files at a time: $jobs"; exit 1; }
[[ $shard =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && [ "${BASH_REMATCH[1]}" -le "${BASH_REMATCH[2]}" ] ||
  { echo "::error::SHARD is not one part of all, such as 1/3: $shard"; exit 1; }
if [ -n "$expect" ]; then
  [ -n "${EXPECT_TEXT:-}" ] || { echo "::error::EXPECT_FAIL needs EXPECT_TEXT, words of the check that must fail"; exit 1; }
  known=; for file in "$@"; do [ "$file" != "$expect" ] || known=1; done
  [ -n "$known" ] || { echo "::error::$expect is not one of the test files here"; exit 1; }
  set -- "$expect"; shard=1/1
fi
mine=${shard%/*}; of=${shard#*/}
i=0; files=()
for file in "$@"; do
  i=$((i + 1))
  [ $((i % of)) -ne $((mine % of)) ] || files+=("$file")
done
[ ${#files[@]} -gt 0 ] || { echo "::error::no test files were run"; exit 1; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
printf '| Test | Result | Seconds |\n| --- | --- | --- |\n' >> "$summary"
ran=0; failed=()

test_file() { # number of the file: its output is shown as it comes and kept in $tmp, its exit code and seconds follow
  local start=$SECONDS code
  if [[ ${files[$1]} == *browser.mjs ]]; then
    PART=1/2 timeout --kill-after=10 600 "$run" "${files[$1]}" < /dev/null > "$tmp/one.log" 2>&1 & local one=$!
    PART=2/2 timeout --kill-after=10 600 "$run" "${files[$1]}" < /dev/null > "$tmp/two.log" 2>&1; code=$?
    wait "$one" || code=$?
    cat "$tmp/one.log" "$tmp/two.log" | tee "$tmp/$1.log"
  else
  timeout --kill-after=10 600 "$run" "${files[$1]}" < /dev/null 2>&1 | tee "$tmp/$1.log"; code=${PIPESTATUS[0]}
  fi
  echo "$code $((SECONDS - start))" > "$tmp/$1.part" && mv "$tmp/$1.part" "$tmp/$1.done"
}
report() { # number of a file that has ended
  local file=${files[$1]} code took result=pass
  read -r code took < "$tmp/$1.done"
  ran=$((ran + 1))
  if [ -n "$expect" ]; then # 124 and 137: stopped after the time limit, which says nothing about the check
    if [ "$code" -ne 0 ] && [ "$code" -ne 124 ] && [ "$code" -ne 137 ] &&
      grep -Ev '^ *(PASS|ok) ' "$tmp/$1.log" | grep -i fail | grep -qF -- "$EXPECT_TEXT"; then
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
}

if [ "$jobs" -eq 1 ]; then
  for n in "${!files[@]}"; do
    echo "::group::${files[$n]}"; test_file "$n"; echo "::endgroup::"
    report "$n"
  done
else # what a file prints is shown when it has ended, so that no two are mixed
  next=0; going=()
  while [ "$next" -lt ${#files[@]} ] || [ ${#going[@]} -gt 0 ]; do
    while [ "$next" -lt ${#files[@]} ] && [ ${#going[@]} -lt "$jobs" ]; do
      test_file "$next" > /dev/null &
      going+=("$next"); next=$((next + 1))
    done
    wait -n; ended=$? # 127: none is left, not even one that could not write how it ended
    still=()
    for n in "${going[@]}"; do
      if [ -e "$tmp/$n.done" ]; then
        echo "::group::${files[$n]}"; cat "$tmp/$n.log"; echo "::endgroup::"
        report "$n"
      else
        still+=("$n")
      fi
    done
    going=(${still[@]+"${still[@]}"})
    [ "$ended" -ne 127 ] || break
  done
fi
echo "$((ran - ${#failed[@]}))/$ran test files passed"
[ "$ran" -eq ${#files[@]} ] || { echo "::error::$ran of ${#files[@]} test files were run"; exit 1; }
[ ${#failed[@]} -eq 0 ] || { printf 'FAIL %s\n' "${failed[@]}"; exit 1; }
