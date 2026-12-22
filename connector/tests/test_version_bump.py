"""Fails when connector/botdle.py changed against main but VERSION was not raised.

    python3 connector/tests/test_version_bump.py [base]     # base: origin/main
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
FILE = "connector/botdle.py"


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def version(src):
    return tuple(map(int, re.search(r'^VERSION = "botdle-py/(\d+)\.(\d+)\.(\d+)"$', src, re.M).groups()))


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else "origin/main"
    mine = (ROOT / FILE).read_text()
    if mine == git("show", git("merge-base", base, "HEAD").strip() + ":" + FILE):
        print(f"PASS {FILE} is unchanged")
        return 0
    # Against the tip of main, so two PRs can't both take the same number.
    old, new = version(git("show", f"{base}:{FILE}")), version(mine)
    ok = new > old
    print(f"{'PASS' if ok else 'FAIL'} {FILE} changed, VERSION {'.'.join(map(str, old))} -> {'.'.join(map(str, new))}"
          + ("" if ok else ": raise VERSION so the web page can tell that there is an update"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
