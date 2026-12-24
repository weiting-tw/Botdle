"""The full text of the functions that migrations have edited by replacing text,
in db-functions/<schema>.<name>.sql, kept identical to the local database.

    python3 supabase/db_functions.py check      # the files and the database agree
    python3 supabase/db_functions.py write      # record what the database has
    python3 supabase/db_functions.py migration  # print SQL that applies edited files

`write` and `check` cover every function that has a file, and every public or
private sql/plpgsql function whose body is in no migration. The local database
needs every migration applied (`supabase db reset`); PSQL says how to reach it.
"""
import difflib
import json
import os
import shlex
import subprocess
import sys
from collections import Counter
from pathlib import Path

SUPABASE = Path(__file__).resolve().parent
FILES = SUPABASE / "db-functions"
PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
WRITE = "python3 supabase/db_functions.py write"
MIGRATION = "python3 supabase/db_functions.py migration >> supabase/migrations/<new file>.sql"
# The empty search_path makes pg_get_functiondef and regprocedure spell out every schema.
QUERY = """set search_path = '';
select json_build_object(
  'applied', (select json_agg(version) from supabase_migrations.schema_migrations),
  'functions', (select json_agg(json_build_object('name', n.nspname || '.' || p.proname, 'signature', p.oid::regprocedure::text,
                  'definition', pg_get_functiondef(p.oid), 'body', p.prosrc, 'md5', md5(p.prosrc)))
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
                where n.nspname in ('public', 'private') and p.prokind = 'f' and l.lanname in ('sql', 'plpgsql')
                  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')));
"""
GUARD = """-- From supabase/db-functions/{name}.sql
do $guard$
begin
  if (select md5(prosrc) from pg_proc where oid = '{signature}'::regprocedure) is distinct from '{md5}' then
    raise exception '{name} was changed after this migration was written: generate it again';
  end if;
end
$guard$;
"""


def load(command):
    """The functions concerned, by name (None: has a file, not in the database), and the files' texts."""
    r = subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1"], input=QUERY, capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr.strip() or f"psql failed with exit code {r.returncode}")
    db = json.loads(r.stdout)

    migrations = sorted((SUPABASE / "migrations").glob("*.sql"))
    versions = [p.name.split("_")[0] for p in migrations]
    applied = set(db["applied"] or [])
    pending = set(versions) - applied
    if command == "migration":
        pending -= set(versions[-1:])  # the one being written
    extra = applied - set(versions)
    if pending or extra:
        sys.exit(f"The database and supabase/migrations differ. Not applied: {sorted(pending)}. Applied without a file: "
                 f"{sorted(extra)}. Rebuild the local database with `supabase db reset`.")

    texts = {p.stem: p.read_bytes().decode() for p in sorted(FILES.glob("*.sql"))}
    source = [p.read_bytes().decode() for p in migrations]
    functions = db["functions"] or []
    wanted = set(texts) | {f["name"] for f in functions if not any(f["body"] in s for s in source)}
    count = Counter(f["name"] for f in functions)
    overloaded = sorted(n for n in wanted if count[n] > 1)
    if overloaded:
        sys.exit(f"Overloaded: {', '.join(overloaded)}. A change of parameters must drop the old one and grant again.")
    found = {f["name"]: f for f in functions}
    gone = sorted(n for n in wanted if n not in found)
    if gone:
        sys.exit(f"Not in the database: {', '.join(gone)}. If that is intended, delete the file in supabase/db-functions.")
    for f in found.values():
        f["text"] = f["definition"].rstrip("\n") + ";\n"
    return {n: found[n] for n in sorted(wanted)}, texts


def write(functions, texts):
    FILES.mkdir(exist_ok=True)
    changed = 0
    for name, f in functions.items():
        if texts.get(name) != f["text"]:
            (FILES / f"{name}.sql").write_bytes(f["text"].encode())
            print(("Updated " if name in texts else "Added ") + name)
            changed += 1
    print(f"{changed} of {len(functions)} files written")


def check(functions, texts):
    bad = 0
    for name, f in functions.items():
        if name not in texts:
            print(f"{name}: no file in supabase/db-functions. Run: {WRITE}")
        elif texts[name] != f["text"]:
            print(f"{name}: the file and the database differ")
            sys.stdout.writelines(line if line.endswith("\n") else line + "\n\\ No newline at end\n" for line in
                                  difflib.unified_diff(texts[name].splitlines(True), f["text"].splitlines(True),
                                                       f"db-functions/{name}.sql", "database"))
            print(f"If the file is right (you edited it and have no migration yet): {MIGRATION}\n"
                  f"If the database is right (a migration changed the function): {WRITE}")
        else:
            continue
        bad += 1
    if bad:
        sys.exit(1)
    print(f"{len(functions)} functions checked: files and database agree")


def migration(functions, texts):
    differ = [n for n in functions if n in texts and texts[n] != functions[n]["text"]]
    if not differ:
        sys.exit("No full text differs from the database. The database may already have applied this migration.")
    for name in differ:
        if not texts[name].startswith(f"CREATE OR REPLACE FUNCTION {name}("):
            sys.exit(f"db-functions/{name}.sql must start with 'CREATE OR REPLACE FUNCTION {name}('")
    for name in differ:
        f = functions[name]
        print(GUARD.format(name=name, signature=f["signature"].replace("'", "''"), md5=f["md5"]) + texts[name])
    print("Migration for: " + ", ".join(differ), file=sys.stderr)


if __name__ == "__main__":
    commands = {"write": write, "check": check, "migration": migration}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        sys.exit("usage: db_functions.py write|check|migration")
    commands[sys.argv[1]](*load(sys.argv[1]))
