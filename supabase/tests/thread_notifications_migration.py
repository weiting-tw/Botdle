"""20261230110000_thread_notifications: going back as its head says, and applying the file again.

  1. going back, steps 2 to 4: the five functions are as the file's guard expects them, the three of the page
     with their rights, push_presence has no thread and the trigger is as it was
  2. gone back, a message in a thread and a reply in the channel can be written, and the reply is queued
  3. the file applies again as it is, and all is as before going back
  4. it stops at the guard when one of the five functions is not as expected, and says which
  5. how long applying it takes (printed, not judged)

The steps and the old functions are read out of the migration files. One transaction, rolled back. It locks
public.messages for as long as it runs. Standard library only.

20270102061500_direct_messages came later and replaces two of the five. So the test goes back from that one first, with its
own file in supabase/rollbacks.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/thread_notifications_migration.py

What it needs: a scratch database with every migration applied.
"""
import os
import re
import shlex
import subprocess
import sys
import uuid
from pathlib import Path

from member_removal_race import check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"
migration = (MIGRATIONS / "20261230110000_thread_notifications.sql").read_text()
later_back = (MIGRATIONS.parent / "rollbacks" / "20270102061500_direct_messages.sql").read_text()


def one(pattern, text, what):
    found = re.findall(pattern, text)
    if len(found) != 1:
        sys.exit(f"{what}: found {len(found)} times")
    return found[0]


# The guard: the five functions and what they were.
stamps = dict(re.findall(r"\('((?:public|private)\.\w+\([^)]*\))', '([0-9a-f]{32})'\)", migration))
if len(stamps) != 5:
    sys.exit("the guard does not name five functions")

# "To go back", steps 2 to 4, and the files the head says the functions come from.
head = migration[:migration.index("\nset local lock_timeout")]
named = one(r"(?ms)^-- Changes no data\. It stops.*?(?=^--   it has to wait)", head, "the functions and their migrations")
back = one(r"(?ms)^-- To go back.*?(?=^-- Nothing is lost)", head, "To go back")


def commands(pattern, what):
    return re.sub(r"(?m)^--[ \t]*", "", one(pattern, back, what))


drops = commands(r"(?ms)^-- 2\. (.*?)(?=^-- 3\. )", "step 2")
rights = commands(r"(?ms)^-- 3\. .*? named above, and\n(.*?)(?=^-- 4\. )", "the rights of step 3")
rest = commands(r"(?ms)^-- 4\. (.*)", "step 4")


def old_file(function):
    name = one(rf"{re.escape(function)}\b[^()]*\((\d{{14}}_\w+)\)", named, f"the migration of {function}")
    return (MIGRATIONS / f"{name}.sql").read_text()


def from_file(function):
    """The whole CREATE of a function, from the migration the head names for it."""
    create, _ = one(rf"(?ims)^(create (?:or replace )?function {re.escape(function)}\(.*?\bas (\$\w*\$).*?\2;\n)",
                    old_file(function), f"the create of {function}")
    return re.sub(r"(?i)^create (or replace )?", "create or replace ", create)  # two of them are still there


go_back = drops + "".join(from_file(s.split("(")[0]) for s in stamps) + rights + rest
# The head names no file for the trigger; it came with push_why_not.
old_trigger = one(r"(?ms)^create trigger messages_push\b.*?;\n", old_file("private.push_why_not"), "the old trigger")
page = [s for s in stamps if s.startswith("public.")]  # those of the page

owner, other, session, ws, ch, root, threaded, reply = (str(uuid.uuid4()) for _ in range(8))


def message(mid, sender, thread="null", answers="null"):
    return (f"insert into public.messages (id, workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind, sender_user_id, body) "
            f"values ('{mid}', '{ws}', '{ch}', {thread}, {answers}, 'human', '{sender}', 'x');")


def apply(sql):
    return f"select pg_temp.apply($file${sql}$file$)"


def tell(key, sql):
    return f"select '@{key}|' || replace(coalesce(({sql})::text, ''), E'\\n', ' ');"


def state(key):
    return "\n".join([tell(f"{key} stamps", "select pg_temp.stamps()"), tell(f"{key} all", "select pg_temp.everything()"),
                      tell(f"{key} column", "select pg_temp.thread_column()"),
                      tell(f"{key} trigger", "select pg_temp.trigger_def()"),
                      tell(f"{key} seen", "select string_agg(oid::regprocedure::text, ' ') from pg_proc where proname = 'push_seen'")])


script = ["begin;", later_back, rf"""
set local lock_timeout = '5s';
create function pg_temp.stamps() returns text language sql as $$
  select string_agg(coalesce((select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
                                from pg_proc where oid = to_regprocedure(x.s)), 'missing'), ' ' order by x.n)
    from unnest(array[{", ".join(f"'{s}'" for s in stamps)}]) with ordinality x(s, n);
$$;
create function pg_temp.rights(p text) returns text language sql as $$
  select string_agg(coalesce(r.rolname, 'public'), ' ' order by r.rolname)
    from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
    left join pg_roles r on r.oid = a.grantee where f.oid = to_regprocedure(p);
$$;
create function pg_temp.thread_column() returns text language sql as $$
  select format_type(atttypid, atttypmod) || ' ' || attnotnull || ' ' || atthasdef from pg_attribute
   where attrelid = 'private.push_presence'::regclass and attname = 'thread_root_id' and not attisdropped;
$$;
create function pg_temp.trigger_def() returns text language sql as $$
  select pg_get_triggerdef(oid) from pg_trigger where tgrelid = 'public.messages'::regclass and tgname = 'messages_push';
$$;
-- Every function, trigger, relation and column of the two schemas, with rights.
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
    union all
    select c.oid::regclass::text || '.' || a.attname || format_type(a.atttypid, a.atttypmod) || a.attnotnull || a.atthasdef
      from pg_attribute a join pg_class c on c.oid = a.attrelid
      where a.attnum > 0 and not a.attisdropped and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
  ) y;
$$;
-- 'applied' and how long it took, or why not.
create function pg_temp.apply(p text) returns text language plpgsql as $$
declare t timestamptz := clock_timestamp();
begin
  execute p;
  return 'applied in ' || round(extract(epoch from clock_timestamp() - t) * 1000, 1) || ' ms';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
-- Somebody to be told: notifications on, and the owner has a device.
update private.push_setup set enabled = true, open_to_all = true, public_key = 'B' || repeat('P', 86);
insert into auth.users (id, email, aud, role)
select u, 'notify-back-' || u || '@example.test', 'authenticated', 'authenticated' from unnest(array['{owner}', '{other}']::uuid[]) u;
insert into auth.sessions (id, user_id, created_at, updated_at) values ('{session}', '{owner}', now(), now());
insert into private.push_subscriptions (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang)
values ('{owner}', '{session}', 'https://fcm.googleapis.com/fcm/send/{session}', 'x', 'x', 'B' || repeat('P', 86), 'x', 'en');
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Notify back', '{owner}');
insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{other}', 'member');
insert into public.channels (id, workspace_id, name, created_by) values ('{ch}', '{ws}', 'general', '{owner}');
{message(root, owner)}
""",
          state("first"),
          "savepoint applied;",
          # What the trigger was, as its migration makes it.
          "drop trigger messages_push on public.messages;",
          old_trigger,
          tell("old trigger", "select pg_temp.trigger_def()"),
          "rollback to applied;",
          # 1.
          go_back,
          state("back"),
          *(tell(f"back rights {s}", f"select pg_temp.rights('{s}')") for s in page),
          "savepoint reverted;",
          # 2.
          tell("threaded", apply(message(threaded, other, thread=f"'{root}'"))),
          tell("reply", apply(message(reply, other, answers=f"'{root}'"))),
          tell("written", f"select count(*) from public.messages where id in ('{threaded}', '{reply}')"),
          tell("queued", f"select string_agg(d.kind || ' ' || coalesce(private.push_why_not(d), 'due'), ', ') "
                         f"from private.push_deliveries d where d.message_id = '{reply}'"),
          "rollback to reverted;",
          # 3.
          tell("again", apply(migration)),
          state("again"),
          "rollback to reverted;"]

# 4. One function at a time.
for i, signature in enumerate(stamps):
    script += [f"do $t$ begin execute regexp_replace(pg_get_functiondef('{signature}'::regprocedure), "
               f"'\\$function\\$', E'$function$ -- not as it was\\n'); end $t$;",
               state(f"tamper{i} before"), tell(f"tamper{i}", apply(migration)), state(f"tamper{i} after"),
               "rollback to reverted;"]

script.append("rollback;")

r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join(script), capture_output=True, text=True)
if r.returncode:
    sys.exit(r.stderr.strip())
said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))

expected = " ".join(stamps.values())
check("going back: the five functions are what the guard expects", said["back stamps"] == expected, (said["back stamps"], expected))
for s in page:
    got = said[f"back rights {s}"]
    check(f"... {s} for authenticated and its owner only", got == "authenticated postgres", got)
check("... push_presence has no thread_root_id", said["back column"] == "" and said["first column"] != "",
      (said["first column"], said["back column"]))
check("... the trigger is as it was", said["back trigger"] == said["old trigger"] != said["first trigger"], said["back trigger"])
check("... only push_seen(uuid) is left", said["back seen"] == "push_seen(uuid)", said["back seen"])

# The trigger only warns when it fails.
warned = [line for line in r.stderr.splitlines() if "no notification queued" in line]
check("gone back, a message in a thread and a reply in the channel are written",
      all(said[k].startswith("applied") for k in ("threaded", "reply")) and said["written"] == "2", (said["threaded"], said["reply"]))
check("... and the reply is queued for whom it answers", said["queued"] == "reply due" and not warned, (said["queued"], warned))

check("the file applies again", said["again"].startswith("applied"), said["again"])
check("... and everything is as before going back",
      all(said[f"again {k}"] == said[f"first {k}"] for k in ("stamps", "all", "column", "trigger", "seen")),
      (said["again stamps"], said["again column"], said["again trigger"], said["again seen"]))

for i, s in enumerate(stamps):
    was = said[f"tamper{i} before stamps"].split()
    check(f"{s} changed: only it differs", [a != b for a, b in zip(was, expected.split())] == [j == i for j in range(5)], was)
    got = said[f"tamper{i}"]
    check("... the file stops at the guard", got == f"P0001 {s} is not as it was when this migration was written", got)
    check("... and nothing is changed",
          all(said[f"tamper{i} after {k}"] == said[f"tamper{i} before {k}"] for k in ("stamps", "all", "column", "trigger", "seen")),
          said[f"tamper{i} after stamps"])

print(f"\napplying the file again: {said['again']}")
print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
