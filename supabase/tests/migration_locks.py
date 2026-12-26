"""A migration that sets lock_timeout sets it for its own transaction (`set local`), so the
connection that applied it is left as it was. Reads the files only; no database.

    python3 supabase/tests/migration_locks.py
"""
import re
import sys
from pathlib import Path

files = sorted((Path(__file__).parents[1] / "migrations").glob("*.sql"))
# At the start of a line and with its own semicolon: not the `set` of a function's head.
bad = [f"{f.name}: {line}" for f in files for line in f.read_text().splitlines()
       if re.match(r"(set\s+(session\s+)?|reset\s+)lock_timeout\b.*;", line, re.I)]
used = [f.name for f in files if re.search(r"(?mi)^set local lock_timeout\b", f.read_text())]
print(f"{len(used)} migrations set it, each for itself" if not bad else "FAIL not only for its transaction: " + "; ".join(bad))
sys.exit(1 if bad or not used else 0)
