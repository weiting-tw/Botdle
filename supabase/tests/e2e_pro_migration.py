"""20261227070000_e2e_pro on a database that has people already, with the SQL of supabase/README.md
("🔒 channels and plans"): take it back, add accounts and a 🔒 channel under the old rules, look before,
apply the file, look after, take it back again. One transaction, rolled back; the functions have to be the old
ones exactly, or the migration's own guard stops it.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/e2e_pro_migration.py

What it needs: a scratch database with every migration applied, which nobody else uses meanwhile, as it locks
private.plans until it is done. Accounts, keys and channels that other tests left there do no harm: taking the
migration back puts people with keys on the list, and here that counts as done the day before, as it would be
in earnest. It says so and stops when the migration is not there. When a later migration writes one of these
functions anew, taking this one back stops with "... has changed since": then the block in README.md no longer
fits, and it and this test have to go or change together. 20261227075000_task_limit does, for
hub_plan_status, and is taken back before this one: here, that function is put back first.
"""
import os
import re
import shlex
import subprocess
import sys
import uuid
from pathlib import Path

SUPABASE = Path(__file__).resolve().parents[1]
PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
readme = (SUPABASE / "README.md").read_text()
migration = (SUPABASE / "migrations/20261227070000_e2e_pro.sql").read_text()


def block(name, of="e2e_pro"):
    found = re.findall(rf"```sql\n-- {of}: {name}\n(.*?)```", readme, re.S)
    if len(found) != 1:
        sys.exit(f"README.md has {len(found)} blocks '-- {of}: {name}'")
    return found[0]


def inside(text):
    """Without its own begin and commit, to run in this transaction."""
    text, n = re.subn(r"(?m)^(begin|commit);\n", "", text)
    if n != 2:
        sys.exit("the block to take it back is not one transaction")
    return text


back = inside(block("take it back"))
# A later migration that writes one of the same functions ("Bots in both kinds of channel"): it is taken back first.
newer = (SUPABASE / "migrations/20261231010000_e2e_bots_in_both.sql").read_text()
newer_back = inside(block("take it back", "e2e_bots_in_both"))
plan_status = re.search(r"CREATE OR REPLACE FUNCTION public\.hub_plan_status\(.*?\n\$function\$;\n", migration, re.S)[0]
listed, plain, deleted, anonymous, guest, later, early = (str(uuid.uuid4()) for _ in range(7))
owner_b = str(uuid.uuid4())


def tell(name, query):
    return f"select '{name}=' || coalesce(({query})::text, 'null');\n"


def key(letter):
    return "BA" + letter * 85


def names(where="true"):
    """Which of ours are on the list."""
    ours = {"listed": listed, "plain": plain, "deleted": deleted, "anonymous": anonymous, "guest": guest, "later": later, "early": early, "bot owner": owner_b}
    values = ", ".join(f"('{n}', '{i}'::uuid)" for n, i in ours.items())
    return f"select string_agg(v.n, ',' order by v.n) from (values {values}) v (n, i) join private.e2e_people p on p.user_id = v.i where {where}"


FUNCTIONS = """select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '' order by p.oid::regprocedure::text))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname in ('public', 'private') and (p.proname ~ 'e2e' or p.proname = 'hub_plan_status')"""
user = "insert into auth.users (id, email, aud, role, created_at, deleted_at, is_anonymous) values ('{0}', '{0}@example.test', 'authenticated', 'authenticated', {1}, {2}, {3});\n"
apply = "\\o /dev/null\n" + migration + "\n\\o\n"
def psql(text):
    return subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=text, capture_output=True, text=True)


r = psql("select to_regprocedure('public.e2e_access()') is not null;")
if r.returncode:
    sys.exit(f"can't ask the database (PSQL says how to reach it): {r.stderr.strip()}")
if r.stdout.strip() != "t":
    sys.exit("20261227070000_e2e_pro is not applied to this database: this test starts from one that has every migration")

script = (
    "begin;\n" + plan_status + tell("both", FUNCTIONS) + newer_back + tell("functions now", FUNCTIONS)
    + "\\o /dev/null\n" + newer + "\n\\o\n" + tell("both again", FUNCTIONS) + newer_back
    # Keys, but not on the list: what is there when other tests ran before, so it is always there.
    + user.format(early, "now() - interval '9 days'", "null", "false")
    + f"insert into public.e2e_identities (user_id, enc, sig) values ('{early}', '{key('s')}', '{key('t')}');\n"
    + back + tell("functions old", FUNCTIONS)
    # Taken back the day before. All of this is one transaction, so now() is also when the migration is applied.
    + "update private.e2e_people set added_at = now() - interval '1 day' where added_at >= now();\n"
    + user.format(listed, "now() - interval '9 days'", "null", "false") + user.format(plain, "now() - interval '9 days'", "null", "false")
    + user.format(deleted, "now() - interval '9 days'", "now() - interval '1 day'", "false")
    + user.format(anonymous, "now() - interval '9 days'", "null", "true").replace(f"'{anonymous}@example.test'", "null")
    + f"insert into private.e2e_people (user_id, added_at) values ('{listed}', '2026-01-02 03:04:05+00');\n"
    + "\\echo BEFORE\n" + block("before") + "\\echo END\n"
    # Someone changed a function after the migration was written: it stops.
    + "savepoint s;\ncreate or replace function public.e2e_enabled() returns boolean language sql stable security definer set search_path = '' as 'select true';\n"
    + "\\set ON_ERROR_STOP off\n" + migration[:migration.index("$guard$;") + 8] + "\n\\echo guard=:LAST_ERROR_MESSAGE\nrollback to s;\n\\set ON_ERROR_STOP on\n"
    + apply
    + "select now() as at \\gset\n\\echo AFTER\n" + block("after").replace("'<at>'", ":'at'") + "\\echo END\n"
    + tell("functions again", FUNCTIONS) + tell("on the list", names())
    + tell("since", f"select added_at at time zone 'UTC' from private.e2e_people where user_id = '{listed}'")
    + user.format(later, "now()", "null", "false") + user.format(guest, "now()", "null", "false") + user.format(owner_b, "now()", "null", "false")
    + tell("open", f"select string_agg(private.e2e_may_open(i)::text, ',' order by n) from unnest(array['{listed}', '{plain}', '{later}']::uuid[]) with ordinality t (i, n)")
    # New people with keys, one of them only through a bot, and then taken back.
    + f"insert into public.e2e_identities (user_id, enc, sig) values ('{guest}', '{key('x')}', '{key('y')}');\n"
    + f"select public.hub_bootstrap('{owner_b}')->'workspace'->>'id' as ws \\gset\n"
    + f"select public.hub_pair_token(public.hub_connect_create('{owner_b}', :'ws', 'keys', null, '{{}}', '[]')->>'connect_code')->>'token' as token \\gset\n"
    + "\\o /dev/null\nselect public.hub_register(:'token', 'botdle-py/test', '[\"e2e\"]', true, false);\n"
    + f"insert into private.account_plans (user_id, plan_id) values ('{owner_b}', 'pro');\n"
    + f"select public.hub_e2e_key(:'token', gen_random_uuid(), '{key('v')}', '{key('w')}');\n\\o\n"
    + back + tell("functions back", FUNCTIONS) + tell("on the list after", names())
    + tell("columns left", "select count(*) from information_schema.columns where table_schema = 'private' and column_name in ('e2e_channels', 'e2e_guests')")
    + "rollback;\n")
r = psql(script)
if r.returncode:
    sys.exit(r.stderr.strip() + ("\nsomebody else is using this database: this test needs it alone" if "lock timeout" in r.stderr else ""))
out = r.stdout
said = dict(line.split("=", 1) for line in out.splitlines() if re.match(r"[a-z ]+=", line))
before, after = (re.search(rf"{part}\n(.*?)\nEND", out, re.S).group(1).splitlines() for part in ("BEFORE", "AFTER"))
failed = []


def check(what, got, want):
    print(("PASS " if got == want else "FAIL ") + what + ("" if got == want else f"\n  got  {got!r}\n  want {want!r}"))
    if got != want:
        failed.append(what)


check("before: everything is as the migration expects", before[0], "t|t|t")
at, *who = before[1].split("|")
check("after: nobody who was on the list is gone", after[0].split("|"), who)
check("after: nobody is left out, Pro has them, no guests, only people ask", after[1], "0|{pro}|f|t|f")
check("everyone with an account is on it, not a deleted or anonymous one", said["on the list"], "early,listed,plain")
check("who was on it keeps the day", said["since"], "2026-01-02 03:04:05")
check("they may open one, who signs up later may not", said["open"], "true,true,false")
check("a function that changed meanwhile stops it", said["guard"], "public.e2e_enabled() is not as it was when this migration was written")
check("the later one, taken back and applied again, is the same", said["both again"], said["both"])
check("and it changes something", said["both"] != said["functions now"], True)
check("taken back and applied again it is the same", said["functions again"], said["functions now"])
check("taken back, the functions and who may call them are the old ones", (said["functions back"], said["functions old"] != said["functions now"]), (said["functions old"], True))
check("taken back, everyone stays on the list, with who has keys or a bot with keys", said["on the list after"], "bot owner,early,guest,listed,plain")
check("taken back, no column is left", said["columns left"], "0")
print(f"{len(failed)} failed" if failed else "all checks passed")
sys.exit(bool(failed))
