"""20261230100000_threads: going back as its head says, and applying the file again.

  1. going back: the three functions are as the file's guard expects them, with their rights, nothing new is
     left, and messages written in threads stay
  2. the file applies again as it is, on top of such a message, which it leaves as it was
  3. it stops, and says at which message, when one hangs from a message in a thread
  4. it stops at the guard when one of the three functions is not as expected
  5. how long it takes from the lock on messages to the end (printed, not judged)

The steps and the old functions are read out of the migration files. One transaction, rolled back. It locks
public.messages for as long as it runs. Later migrations that changed one of the three functions, and what was built
on those, are taken back first, in the same transaction. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/threads_migration.py

What it needs: a scratch database with every migration applied.
"""
import os
import re
import shlex
import subprocess
import sys
import time
import uuid
from pathlib import Path

from member_removal_race import check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"
migration = (MIGRATIONS / "20261230100000_threads.sql").read_text()


def one(pattern, text, what):
    found = re.findall(pattern, text)
    if len(found) != 1:
        sys.exit(f"{what}: found {len(found)} times")
    return found[0]


# The guard: the three functions and what they were.
stamps = dict(re.findall(r"\('((?:public|private)\.\w+\([^)]*\))', '([0-9a-f]{32})'\)", migration))
if len(stamps) != 3:
    sys.exit("the guard does not name three functions")

# "To go back", steps 2 and 3, and the files it says the functions come from.
head = migration[:migration.index("\nset local lock_timeout")]
back = one(r"(?ms)^-- To go back.*?(?=^-- How far people had read)", head, "To go back")
drops = re.sub(r"(?m)^--\s*(2\. )?", "", one(r"(?ms)^-- 2\. .*?(?=^-- 3\. )", back, "step 2"))
rights = re.sub(r"(?m)^--\s*", "", one(r"(?ms)^-- 3\. .*? named above, and\n(.*)", back, "the rights of step 3"))


def from_file(function, where):
    """The whole CREATE of a function, from the migration the head names for it."""
    name = one(rf"{re.escape(where)}[^()]*\((\d{{14}}_\w+)\)", head, f"the migration of {where}")
    return one(rf"(?ms)^CREATE OR REPLACE FUNCTION {re.escape(function)}\(.*?^\$function\$;\n",
               (MIGRATIONS / f"{name}.sql").read_text(), f"{function} in {name}")


old = [from_file("public.hub_poll", "public.hub_bot_read"), from_file("public.hub_bot_read", "public.hub_bot_read"),
       from_file("private.messages_dispatch", "private.messages_dispatch")]
go_back = drops + "".join(old) + rights

# What the file makes that was not there.
replaced = {s.split("(")[0] for s in stamps}
functions = [f for f in re.findall(r"(?im)^create (?:or replace )?function ([\w.]+)\(", migration) if f not in replaced]
triggers = re.findall(r"(?m)^create trigger (\w+)", migration)
relations = re.findall(r"(?m)^create table ([\w.]+)", migration) + [f"private.{i}" for i in re.findall(r"(?m)^create index (\w+)", migration)]
if (len(functions), len(triggers), len(relations)) != (3, 2, 2):
    sys.exit(f"unexpected new objects: {functions} {triggers} {relations}")


def array(items):
    return "array[%s]::text[]" % ", ".join(f"'{i}'" for i in items)


# Later ones that replaced one of the three functions, and those that have to go before one of them can: gone back from
# first, the last one first.
later = [(MIGRATIONS.parent / "rollbacks" / f"{f}.sql").read_text() for f in
         ("20270102130000_edit_message", "20270102110000_plan_limits_once", "20270102090000_message_versions")]

owner, ws, ch, root, reply, mid, deep = (str(uuid.uuid4()) for _ in range(7))
locked_from = migration.index("create trigger messages_a_thread_root")


def message(mid_, in_thread=None):
    return (f"insert into public.messages (id, workspace_id, channel_id, thread_root_id, sender_kind, sender_user_id, body) "
            f"values ('{mid_}', '{ws}', '{ch}', {f"'{in_thread}'" if in_thread else 'null'}, 'human', '{owner}', 'x');")


def tampered(signature):
    """The same function with a comment in it."""
    return (f"do $t$ begin execute regexp_replace(pg_get_functiondef('{signature}'::regprocedure), "
            f"'\\mbegin\\M', 'begin -- not as it was'); end $t$;")


def tell(key, sql):
    return f"select '@{key}|' || replace(coalesce(({sql})::text, ''), E'\\n', ' ');"


def state(key):
    return "\n".join([tell(f"{key} stamps", "select pg_temp.stamps()"), tell(f"{key} new", "select pg_temp.new_objects()"),
                      tell(f"{key} all", "select pg_temp.everything()")])


script = [rf"""begin;
set local lock_timeout = '5s';
{"".join(later)}
create function pg_temp.stamps() returns text language sql as $$
  select string_agg(coalesce((select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
                                from pg_proc where oid = to_regprocedure(x.s)), 'missing'), ' ' order by x.n)
    from unnest({array(stamps)}) with ordinality x(s, n);
$$;
create function pg_temp.rights(p text) returns text language sql as $$
  select string_agg(coalesce(r.rolname, 'public'), ' ' order by r.rolname)
    from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
    left join pg_roles r on r.oid = a.grantee where f.oid = to_regprocedure(p);
$$;
create function pg_temp.new_objects() returns text language sql as $$
  select concat_ws(' ',
    (select string_agg(p.oid::regprocedure::text, ' ' order by p.oid::regprocedure::text) from pg_proc p
      where p.pronamespace::regnamespace::text || '.' || p.proname = any ({array(functions)})),
    to_regprocedure('public.hub_bot_read(text,uuid,integer,uuid)')::text,
    (select string_agg(tgname, ' ' order by tgname) from pg_trigger
      where tgrelid = 'public.messages'::regclass and tgname = any ({array(triggers)})),
    (select string_agg(r, ' ') from unnest({array(relations)}) r where to_regclass(r) is not null));
$$;
-- Every function, trigger and relation of the two schemas, with rights.
create function pg_temp.everything() returns text language sql as $$
  select md5(string_agg(x, E'\n' order by x)) from (
    select pg_get_functiondef(oid) || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(proacl) a), '') as x
      from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and prokind = 'f'
    union all
    select pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
    union all
    select oid::regclass::text || relkind::text || relrowsecurity || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(relacl) a), '')
      from pg_class where relnamespace in ('public'::regnamespace, 'private'::regnamespace)
  ) y;
$$;
create function pg_temp.apply(p text) returns text language plpgsql as $$
begin
  execute p;
  return 'applied';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
create function pg_temp.took(p_before text, p_locked text) returns text language plpgsql as $$
declare t timestamptz;
begin
  execute p_before;
  t := clock_timestamp();
  execute p_locked;
  return round(extract(epoch from clock_timestamp() - t) * 1000, 1) || ' ms';
end;
$$;
insert into auth.users (id, email, aud, role) values ('{owner}', 'threads-back-{owner}@example.test', 'authenticated', 'authenticated');
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Threads back', '{owner}');
insert into public.channels (id, workspace_id, name, created_by) values ('{ch}', '{ws}', 'general', '{owner}');
{message(root)}
{message(reply, root)}
""",
          state("first"),
          tell("thread before", f"select jsonb_agg(to_jsonb(m) order by m.id) from public.messages m where m.workspace_id = '{ws}'"),
          go_back,
          state("back"),
          *(tell(f"back rights {s}", f"select pg_temp.rights('{s}')") for s in stamps),
          tell("back thread", f"select jsonb_agg(to_jsonb(m) order by m.id) from public.messages m where m.workspace_id = '{ws}'"),
          "savepoint reverted;",
          # 2. As it is in the file.
          migration,
          state("again"),
          tell("again thread", f"select jsonb_agg(to_jsonb(m) order by m.id) from public.messages m where m.workspace_id = '{ws}'"),
          "rollback to reverted;",
          # 3. A thread in a thread.
          message(mid, root), message(deep, mid),
          tell("nested", f"select pg_temp.apply($file${migration}$file$)"),
          state("nested"),
          "rollback to reverted;"]

# 4. One function at a time.
for i, signature in enumerate(stamps):
    script += [tampered(signature), state(f"tamper{i} before"),
               tell(f"tamper{i}", f"select pg_temp.apply($file${migration}$file$)"),
               state(f"tamper{i} after"), "rollback to reverted;"]

# 5. How long the locks are held.
script += [tell("messages", "select count(*) from public.messages"),
           tell("took", f"select pg_temp.took($a${migration[:locked_from]}$a$, $b${migration[locked_from:]}$b$)"),
           "rollback;"]

started = time.monotonic()
r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join(script), capture_output=True, text=True)
ran = time.monotonic() - started
if r.returncode:
    sys.exit(r.stderr.strip())
said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))

expected = " ".join(stamps.values())
check("going back: the three functions are what the guard expects", said["back stamps"] == expected, (said["back stamps"], expected))
for s in stamps:
    want = "postgres" if s.startswith("private.") else "postgres service_role"
    got = said[f"back rights {s}"]
    check(f"... {s} for {want.replace(' ', ' and ')} only", got == want, got)
check("... no new function, trigger or table is left", said["back new"] == "", said["back new"])
check("... and it was there before", all(n.removeprefix("public.") in said["first new"] for n in functions + triggers + relations), said["first new"])
check("... the messages written in a thread stay as they were",
      said["back thread"] == said["thread before"] and reply in said["back thread"], said["back thread"])

check("the file applies again", said["again new"] == said["first new"] and said["again stamps"] == said["first stamps"],
      (said["again new"], said["again stamps"]))
check("... and everything is as before going back", said["again all"] == said["first all"])
check("... the message in a thread is not changed", said["again thread"] == said["thread before"], said["again thread"])

got = said["nested"]
check("a message in a thread hanging from one in a thread stops it, by name",
      got.startswith("P0001 1 messages ") and got.endswith(f"the first is {deep}"), got)
check("... and nothing is changed",
      said["nested stamps"] == expected and said["nested new"] == "" and said["nested all"] == said["back all"], said["nested stamps"])

for i, s in enumerate(stamps):
    was, now = said[f"tamper{i} before stamps"].split(), expected.split()
    check(f"{s} changed: only it differs", [a != b for a, b in zip(was, now)] == [j == i for j in range(3)], was)
    got = said[f"tamper{i}"]
    check("... the file stops at the guard", got == f"P0001 {s} is not as it was when this migration was written", got)
    check("... and nothing is changed", all(said[f"tamper{i} after {k}"] == said[f"tamper{i} before {k}"] for k in ("stamps", "new", "all")),
          said[f"tamper{i} after stamps"])

print(f"\nfrom the lock on messages to the end: {said['took']}, with {said['messages']} messages in the database")
print(f"the whole transaction, with psql: {ran:.2f} s")
print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
