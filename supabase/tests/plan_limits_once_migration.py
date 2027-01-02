"""20270102110000_plan_limits_once: going back with supabase/rollbacks/, and applying the file again.

  1. going back: the 8 functions are as the file's guard expects them, private.plan_limits_here is gone, and no other
     function and no right is changed
  2. the file applies again and everything is as it was
  3. a second time, or with one of the functions not as expected, either of them stops by name, and nothing is changed

One transaction, rolled back. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/plan_limits_once_migration.py

What it needs: a scratch database with every migration applied.
"""
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

from member_removal_race import check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
SUPABASE = Path(__file__).resolve().parents[1]
NAME = "20270102110000_plan_limits_once"
migration = (SUPABASE / "migrations" / f"{NAME}.sql").read_text()
rollback = (SUPABASE / "rollbacks" / f"{NAME}.sql").read_text()
STAMP = r"\('((?:public|private)\.\w+\([^)]*\))', '([0-9a-f]{32})'\)"
was, now = dict(re.findall(STAMP, migration)), dict(re.findall(STAMP, rollback))
if len(was) != 8 or list(was) != list(now):
    sys.exit("the two guards do not name the same 8 functions")
HERE = "private.plan_limits_here()"

SETUP = """
create function pg_temp.apply(p text) returns text language plpgsql as $$
begin
  execute p;
  return 'applied';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.things() returns table (name text, stamp text, what text) language sql set search_path = '' as $$
  select pg_catalog.replace(oid::regprocedure::text, ', ', ','),
         md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)),
         pg_catalog.pg_get_functiondef(oid) || proowner::regrole || coalesce((select string_agg(a::text, ' ' order by a::text) from unnest(proacl) a), '')
    from pg_catalog.pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and prokind = 'f';
$$;
create temp table seen (state text, name text, stamp text, what text);
-- What is other than in that state, with its stamp now.
create function pg_temp.other(p_state text) returns text language sql as $$
  select coalesce(string_agg(coalesce(s.name, t.name) || ' ' || coalesce(t.stamp, 'gone'), ';'), '')
    from (select * from seen where state = p_state) s full join pg_temp.things() t on t.name = s.name
   where s.what is distinct from t.what;
$$;
"""


def keep(state):
    return f"insert into seen select '{state}', t.* from pg_temp.things() t;"


def steps(key, text, state):
    """Applies `text`, and says what it answered and what is other than in `state`."""
    return [f"select '@{key}|' || replace(pg_temp.apply($file${text}$file$), E'\\n', ' ');", f"select '@{key} other|' || pg_temp.other('{state}');"]


def tampered(signature):
    """The same function with a comment in it."""
    return (f"do $t$ begin execute regexp_replace(pg_get_functiondef('{signature}'::regprocedure), "
            f"E'AS \\\\$function\\\\$', E'AS $function$ -- not as it was\\n'); end $t$;")


out = ["begin;", SETUP, keep("first"), *steps("back", rollback, "first"), keep("back"), *steps("back twice", rollback, "back"), "savepoint reverted;",
       *steps("again", migration, "first"), *steps("again twice", migration, "first"), "savepoint applied;"]
for key, text, point in (("new", rollback, "applied"), ("old", migration, "reverted")):
    out.append(f"rollback to {point};")
    for i, signature in enumerate(was):
        out += [tampered(signature), keep(f"{key}{i}"), *steps(f"{key}{i}", text, f"{key}{i}"), f"rollback to {point};"]
r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join([*out, "rollback;"]), capture_output=True, text=True)
said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))
if r.returncode:
    sys.exit(f"FAIL {r.stderr.strip()}; it said: {said}")

check("going back works", said["back"] == "applied", said["back"])
# As the names come out of the database: without the names of arguments, as in the guards.
other = dict(x.rsplit(" ", 1) for x in said["back other"].split(";") if x)
check("... the 8 functions are what the migration expects, the new one is gone, and nothing else is changed", other == {**was, HERE: "gone"}, other)
check("the migration applies again", said["again"] == "applied", said["again"])
check("... and everything is as the first time", said["again other"] == "", said["again other"])
back_says, says = f"is not as it was after {NAME}: go back from what changed it first", "is not as it was when this migration was written"
first = next(iter(was))
for key, what, text in (("back twice", "going back", back_says), ("again twice", "the migration", says)):
    check(f"{what}, a second time, stops, and nothing is changed", (said[key], said[f"{key} other"]) == (f"P0001 {first} {text}", ""), (said[key], said[f"{key} other"]))
for key, what, text in (("new", "going back", back_says), ("old", "the migration", says)):
    bad = [(s, said[f"{key}{i}"]) for i, s in enumerate(was) if (said[f"{key}{i}"], said[f"{key}{i} other"]) != (f"P0001 {s} {text}", "")]
    check(f"each of the 8 functions, changed, stops {what} by name, and nothing is changed", not bad, bad)

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
