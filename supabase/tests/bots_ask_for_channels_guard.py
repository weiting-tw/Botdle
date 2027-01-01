"""bots_ask_for_channels writes three functions anew. It stops when one of them is not the version it was written from.

Takes the check out of the migration and runs it against the versions from the migrations before it: all three as they
were, then each with one change in its body, its search_path or its rights. In transactions that are rolled back.
Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/bots_ask_for_channels_guard.py
"""
import os
import re
import shlex
import subprocess
from pathlib import Path

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"
NAME = "20270101100000_bots_ask_for_channels.sql"
WRITTEN = {"private.approval_json": "public.approvals", "public.hub_decide_approval": "uuid, uuid, text, text",
           "public.hub_set_bot_permission": "uuid, uuid, text, uuid, text, boolean"}


def before(name):
    """The last text of this function in the migrations before this one."""
    found = None
    for file in sorted(MIGRATIONS.glob("*.sql")):
        if file.name < NAME:
            for m in re.finditer(rf"^create (?:or replace )?function {re.escape(name)}\(.*?\bas (\$\w*\$).*?\1[^;]*;", file.read_text(), re.S | re.M | re.I):
                found = m[0]
    return re.sub(r"^create (or replace )?function", "create or replace function", found, flags=re.I)


guard = re.search(r"^do \$guard\$.*?^\$guard\$;", (MIGRATIONS / NAME).read_text(), re.S | re.M)[0]
old = "\n".join(before(name) for name in WRITTEN)
results = []


def check(what, ok, got):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + what + ("" if ok else "  " + got.strip()[:600]))


def run(change=""):
    done = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=f"begin;\n{old}\n{change}\n{guard}\nrollback;\n", text=True, capture_output=True)
    return done.returncode, done.stderr


code, said = run()
check("the versions from before: it goes on", code == 0, said)
for name, args in WRITTEN.items():
    signature = f"{name}({args})"
    edited = before(name)
    at = re.search(r"\bas \$\w*\$", edited, re.I).end()
    for what, change in [("another body", edited[:at] + "\n-- changed\n" + edited[at:]), ("another search_path", f"alter function {signature} set search_path = public;"),
                         ("the rights of its owner or not", f"do $$ begin execute 'alter function {signature} security ' || case when (select prosecdef from pg_proc where oid = '{signature}'::regprocedure) then 'invoker' else 'definer' end; end $$;")]:
        code, said = run(change)
        check(f"{name}, {what}: it stops and says which", code != 0 and f"{name}({args.replace(', ', ',')}) is not as it was" in said, said)
print(f"{sum(results)}/{len(results)} passed")
raise SystemExit(not all(results))
