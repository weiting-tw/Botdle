"""20261227080000_e2e_account_deletion taken back and applied again, with the SQL of supabase/README.md ("🔒 channels
and deleting an account"): the functions have to be the old ones exactly, or the migration's own guard stops it.
One transaction, rolled back.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/e2e_account_deletion_migration.py

What it needs: a scratch database with every migration applied, which nobody else uses meanwhile. When a later
migration writes one of these functions anew, taking this one back stops with "... has changed since": then the
block in README.md no longer fits, and it and this test have to go or change together.
"""
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

SUPABASE = Path(__file__).resolve().parents[1]
PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
readme = (SUPABASE / "README.md").read_text()
migration = (SUPABASE / "migrations/20261227080000_e2e_account_deletion.sql").read_text()


def block(name):
    found = re.findall(rf"```sql\n-- e2e_account_deletion: {name}\n(.*?)```", readme, re.S)
    if len(found) != 1:
        sys.exit(f"README.md has {len(found)} blocks '-- e2e_account_deletion: {name}'")
    return found[0]


back, n = re.subn(r"(?m)^(begin|commit);\n", "", block("take it back"))  # to run in this transaction
if n != 2:
    sys.exit("the block to take it back is not one transaction")

# Everything the migration touches: the functions with who may call them, and the triggers.
STATE = """select md5(string_agg(x, '' order by x)) from (
  select pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and (p.proname ~ 'e2e' or p.proname like 'hub_delete_account%')
  union all select pg_get_triggerdef(oid) from pg_trigger where tgrelid = 'public.channels'::regclass and not tgisinternal) s (x)"""
GUARD = migration[:migration.index("$guard$;") + 8]


def tell(name, query):
    return f"select '{name}=' || coalesce(({query})::text, 'null');\n"


script = ("begin;\n" + tell("now", STATE) + back + tell("back", STATE)
          + "\\echo BEFORE\n" + block("before")
          # Someone changed a function after the migration was written: it stops.
          + "savepoint s;\nalter function public.e2e_outdated(uuid) cost 7;\n\\set ON_ERROR_STOP off\n" + GUARD
          + "\n\\echo guard=:LAST_ERROR_MESSAGE\nrollback to s;\n\\set ON_ERROR_STOP on\n"
          + "\\o /dev/null\n" + migration + "\n\\o\n" + tell("again", STATE)
          + "\\echo AFTER\n" + block("after") + "rollback;\n")
r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=script, capture_output=True, text=True)
if r.returncode:
    sys.exit(r.stderr.strip())
said = dict(re.findall(r"(?m)^([a-z]+)=(.*)$", r.stdout))
before, after = (re.search(rf"{part}\n(.*)", r.stdout).group(1) for part in ("BEFORE", "AFTER"))
failed = []


def check(what, got, want):
    print(("PASS " if got == want else "FAIL ") + what + ("" if got == want else f"\n  got  {got!r}\n  want {want!r}"))
    if got != want:
        failed.append(what)


check("before: everything is as the migration expects", before, "t|t|t")
check("a function that changed meanwhile stops it", said["guard"], "public.e2e_outdated(uuid) is not as it was when this migration was written")
check("taken back it is something else", said["back"] != said["now"], True)
check("applied again it is the same", said["again"], said["now"])
# How many accounts are gone and still hold a key depends on the tests that ran before.
check("after: as README.md says", after.rsplit("|", 1)[0], "t|t|f|t")
print(f"{len(failed)} failed" if failed else "all checks passed")
sys.exit(bool(failed))
