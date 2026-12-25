"""supabase/db_functions.py against a local database with every migration applied:

  1. the repository as it is passes `check`
  2. a full text with a wrong character fails, naming the function and both ways out
  3. a missing full text fails, `write` brings it back as it was
  4. edit two full texts, `migration`, apply: `check` passes, privileges stay
  5. that migration on a function whose body or header changed in between: refused
  6. a migration that edits functions by replacing text: `check` names them, `write` records them
  7. migrations and database out of step: told to `supabase db reset`
  8. the other refusals: nothing differs, changed or lost header, no semicolon,
     overload, function gone
  9. a function without a body text (begin atomic) is one that `check` covers

It works on a temporary copy of supabase/. Nothing is committed to the database:
the tool's psql is a wrapper that runs "begin; the migrations being tried; the
tool's SQL; rollback" in one session. Never point it at the hosted project.
Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/db_functions.py
"""
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SUPABASE = Path(__file__).resolve().parents[1]
PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
FLAGS = ["-qtAX", "-v", "ON_ERROR_STOP=1"]
WRAPPER = """import os, subprocess, sys
sql = "begin;\\n\\\\o /dev/null\\n" + open(os.environ["TRY_SQL"]).read() + "\\n\\\\o\\n" + sys.stdin.read() + "\\nrollback;\\n"
sys.exit(subprocess.run({psql!r} + sys.argv[1:], input=sql, text=True).returncode)
"""
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"))


def psql(sql):
    """Runs `sql` and rolls it back."""
    return subprocess.run(PSQL + FLAGS, input=f"begin;\n{sql}\nrollback;\n", capture_output=True, text=True)


def version(n):
    return f"insert into supabase_migrations.schema_migrations (version) values ('{n}');\n"


def main():
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "psql.py").write_text(WRAPPER.format(psql=PSQL))
        repo = tmp / "supabase"
        files, migrations = repo / "db-functions", repo / "migrations"

        def fresh():
            shutil.rmtree(repo, ignore_errors=True)
            for name in ("migrations", "db-functions"):
                shutil.copytree(SUPABASE / name, repo / name)
            shutil.copy(SUPABASE / "db_functions.py", repo)

        def tool(command, applied=""):
            (tmp / "try.sql").write_text(applied)
            env = {**os.environ, "PSQL": shlex.join([sys.executable, str(tmp / "psql.py")]), "TRY_SQL": str(tmp / "try.sql")}
            r = subprocess.run([sys.executable, str(repo / "db_functions.py"), command], env=env, capture_output=True, text=True)
            r.all = r.stdout + r.stderr
            return r

        def texts():
            return {p.name: p.read_bytes() for p in files.glob("*.sql")}

        def edit(name, old, new):
            path = files / f"{name}.sql"
            text = path.read_text()
            assert old in text, (name, old)
            path.write_text(text.replace(old, new, 1))

        poll, dispatch, scratch = "public.hub_poll", "private.messages_dispatch", "public.db_functions_scratch"
        fresh()
        r = tool("check")
        check("1. the repository passes check", r.returncode == 0, r.all)

        edit(poll, "greatest(0, ", "greatest(1, ")
        r = tool("check")
        check("2. a changed full text fails", r.returncode == 1 and poll in r.all and "-  " in r.all, r.all)
        check("... and gives both commands", "db_functions.py migration >>" in r.all and "db_functions.py write" in r.all, r.all)

        fresh()
        before = texts()
        # Once a migration has printed a function whole, that one needs no file.
        source = "".join(p.read_text() for p in migrations.glob("*.sql"))
        lone = next(p.stem for p in sorted(files.glob("*.sql")) if p.read_text().split("$function$")[1] not in source)
        (files / f"{lone}.sql").unlink()
        r = tool("check")
        check("3. a missing full text fails", r.returncode == 1 and lone in r.all and "db_functions.py write" in r.all, r.all)
        r = tool("write")
        check("... write brings it back", r.returncode == 0 and texts() == before and lone in r.all, r.all)

        fresh()
        edit(poll, "greatest(0, ", "greatest(1, ")
        edit(dispatch, "  select * into ch", "  -- edited\n  select * into ch")
        r = tool("migration")
        sql = r.stdout
        check("4. migration prints both whole functions", r.returncode == 0
              and all((files / f"{n}.sql").read_text() in sql and n in r.stderr for n in (poll, dispatch))
              and "pg_get_functiondef" not in sql and "replace(" not in sql.replace("CREATE OR REPLACE", ""), r.all)
        lines = r.stderr.splitlines()
        check("... and shows on stderr what changes", "+  -- edited" in lines
              and all(any(x.startswith(sign) and word in x for x in lines)
                      for sign, word in (("-", "greatest(0, "), ("+", "greatest(1, "))), r.stderr)
        (migrations / "29990101000000_edit.sql").write_text(sql)
        applied = sql + version("29990101000000")
        r = tool("check", applied)
        check("... applied, check passes", r.returncode == 0, r.all)
        rights = """select json_agg(json_build_object('acl', proacl::text, 'owner', proowner, 'definer', prosecdef, 'config', proconfig,
              'can', (select json_agg(has_function_privilege(who, p.oid, 'execute') order by n)
                      from unnest(array['anon', 'authenticated', 'service_role']) with ordinality as r (who, n)),
              'body', md5(prosrc)) order by proname)
            from pg_proc p where p.oid in ('public.hub_poll'::regproc, 'private.messages_dispatch'::regproc);"""
        old, new = psql(rights), psql(sql + rights)
        assert old.returncode == 0 == new.returncode, old.stderr + new.stderr
        old, new = (json.loads(x.stdout[x.stdout.index('[{"acl"'):]) for x in (old, new))  # hub_poll, messages_dispatch
        check("... both functions changed", all(a.pop("body") != b.pop("body") for a, b in zip(old, new)))
        check("... owners, grants and settings did not", old == new, (old, new))
        check("... only service_role may execute hub_poll", new[0]["can"] == [False, False, True], new[0]["can"])
        check("... messages_dispatch is still security definer", new[1]["definer"] is True, new[1])

        signature = "public.hub_poll(text, bigint, integer, boolean)"
        for what, other in (
                ("body", "do $$ begin execute replace(pg_get_functiondef('public.hub_poll'::regproc), "
                         "'greatest(0, ', 'greatest(2, '); end $$;\n"),
                ("volatility", f"alter function {signature} stable;\n"),
                ("settings", f"alter function {signature} set statement_timeout = '5s';\n"),
                ("parallel safety and cost", f"alter function {signature} parallel safe cost 5;\n")):
            r = psql(other + sql)
            check(f"5. {what} changed by somebody else in between: refused", r.returncode != 0
                  and f"{poll} is not as it was" in r.stderr and "supabase/README.md" in r.stderr, r.stderr)

        fresh()
        replacing = """create function public.db_functions_scratch() returns text language sql as $$ select 'before' $$;
            do $$
            declare e record; def text;
            begin
              for e in select * from (values ('public.db_functions_scratch'::regproc, '''before''', '''after'''),
                  ('public.hub_poll'::regproc, 'greatest(0, ', 'greatest(2, ')) as t (fn, was, now_) loop
                def := pg_get_functiondef(e.fn);
                assert position(e.was in def) > 0, e.fn;
                execute replace(def, e.was, e.now_);
              end loop;
            end $$;\n"""
        (migrations / "29990101000000_replace.sql").write_text(replacing)
        applied = replacing + version("29990101000000")
        before = texts()
        r = tool("check", applied)
        check("6. text replaced by a migration: check names both", r.returncode == 1
              and poll in r.all and scratch in r.all, r.all)
        r = tool("write", applied)
        after = texts()
        changed = sorted(n for n in before.keys() | after.keys() if before.get(n) != after.get(n))
        check("... write records exactly these two", r.returncode == 0
              and changed == [f"{scratch}.sql", f"{poll}.sql"], (changed, r.all))
        r = tool("check", applied)
        check("... then check passes", r.returncode == 0, r.all)

        def refused(command, word, applied=""):
            r = tool(command, applied)
            return r.returncode != 0 and word in r.all, r.all

        fresh()
        (migrations / "29990101000000_new.sql").write_text("select 1;\n")
        for command in ("check", "write"):
            check(f"7. {command} with a migration not applied", *refused(command, "supabase db reset"))
        check("... migration allows the last one to be unapplied", *refused("migration", "No full text differs"))
        (migrations / "29990101000001_newer.sql").write_text("select 1;\n")
        check("... but not an earlier one", *refused("migration", "29990101000000"))
        fresh()
        for command in ("check", "write", "migration"):
            check(f"... {command} with a version that has no file", *refused(command, "29990101000000", version("29990101000000")))

        check("8. nothing differs: no migration", *refused("migration", "already have applied"))
        for what, name, old, new, word in (
                ("of something else", poll, "public.hub_poll(", "public.hub_other(", "first line"),
                ("with changed parameters", poll, "p_touch boolean)", "p_touch boolean DEFAULT true)", "first line"),
                ("without SECURITY DEFINER", dispatch, " SECURITY DEFINER\n", "", "lost SECURITY DEFINER"),
                ("without SET search_path", poll, " SET search_path TO ''\n", "", "lost SET search_path"),
                ("without the last semicolon", poll, "$function$;\n", "$function$\n", "must end with")):
            fresh()
            edit(name, old, new)
            # The same words in the body do not stand in for the header's.
            edit(name, "declare\n", "declare\n  -- SECURITY DEFINER SET search_path TO ''\n")
            r = tool("migration")
            check(f"... a full text {what}", r.returncode != 0 and word in r.all and not r.stdout, r.all)
        fresh()
        overload = "create function public.hub_poll() returns int language sql as 'select 1';\n"
        for command in ("check", "write", "migration"):
            check(f"... {command} with an overload", *refused(command, "drop the old one", overload))
        gone = "drop function public.hub_poll(text, bigint, integer, boolean);\n"
        for command in ("check", "write", "migration"):
            check(f"... {command} with a function that is gone", *refused(command, "delete", gone))
        check("... write deleted nothing", (files / f"{poll}.sql").exists())

        fresh()
        atomic = "create function public.db_functions_atomic() returns int language sql begin atomic select 1; end;\n"
        r = tool("check", atomic)
        check("9. a function without a body text is covered",
              r.returncode == 1 and "public.db_functions_atomic: no file" in r.all, r.all)

    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
