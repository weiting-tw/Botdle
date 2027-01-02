"""20270102100000_direct_messages: going back with supabase/rollbacks/, and applying the file again.

  1. going back: everything is as 20270102030000_channel_kind left it. The functions are as the file's guard expects
     them, what the file made is gone, channel names are unique by a constraint again, and search_messages has its rights
  2. the file applies again and everything is as it was: functions and rights, triggers, policies, columns, constraints,
     indexes, grants and what Realtime publishes. Direct messages are off, and no channel, member or message is changed
  3. with one direct message going back refuses, and nothing is changed; turned off or left by all, it refuses too
  4. a function that is not as expected stops either of them, by name, and nothing is changed
  5. either takes all its locks at once: while another session is at work it waits with none in hand, then goes on, or
     gives up
  6. how long the locks are held (printed, not judged)

Everything happens in transactions that are rolled back. They lock public.channels and public.messages for as long as
they run. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/direct_messages_migration.py

What it needs: a scratch database with every migration applied, and no direct message in it.
"""
import re
import subprocess
import sys
import time
import uuid

from channel_kind_migration import APPLY, HELD, LOCKS, PSQL, STAMP, SUPABASE, apply, one, setup, tampered, tell
from member_removal_race import Session, check, results

NAME = "20270102100000_direct_messages"
migration = (SUPABASE / "migrations" / f"{NAME}.sql").read_text()
rollback = (SUPABASE / "rollbacks" / f"{NAME}.sql").read_text()

SEARCH = "public.search_messages(uuid,text[],uuid,integer{})"
was, now = dict(re.findall(STAMP, migration)), dict(re.findall(STAMP, rollback))
if [f.replace(SEARCH.format(""), SEARCH.format(",boolean")) for f in was] != list(now) or len(was) != 6:
    sys.exit("the two guards do not name the same 6 functions")
locking, back_locking = one(LOCKS, migration, "the locks of the migration"), one(LOCKS, rollback, "the locks of the rollback")
refusal = one(r"(?ms)^  if exists \(select 1 from public\.channels .*?^  end if;\n", back_locking, "the refusal")

# What going back changes, in the words of pg_temp.things(): whether it is gone, new or changed.
body = re.sub(r"(?m)--.*$", "", migration)
TABLES = ("private.dm_settings", "private.dms", "public.dm_members")
functions = ["private.dm_on(uuid)", "private.dm_member_gone()", "private.dm_person_left()", "private.dm_person_back()", "private.dm_on_message()",
             "public.dm_open(uuid,uuid[])", "public.my_dms(uuid)", "public.dm_seen(uuid,uuid)", "public.dm_hide(uuid)", SEARCH.format(",boolean")]
if set(re.findall(r"(?mi)^create (?:or replace )?function ([\w.]+)\(", body)) != {f.split("(")[0] for f in [*functions, *was]} or sorted(re.findall(r"(?m)^create table ([\w.]+)", body)) != sorted(TABLES):
    sys.exit("the migration makes other functions or tables than this test knows")
expected = {(how, kind + f) for how, names in (("gone", functions), ("new", [SEARCH.format("")])) for f in names for kind in ("function ", "rights of function ")}
expected |= {("changed", f"function {f}") for f in was if f != SEARCH.format("")}
expected |= {("gone", f"trigger {t} on public.{r}") for t, r in (("messages_dm_told", "messages"), ("workspace_members_dm_left", "workspace_members"),
                                                                  ("workspace_members_dm_back", "workspace_members"))}
expected |= {("gone", "publication supabase_realtime of public.dm_members"), ("changed", "constraint push_deliveries_kind_check on private.push_deliveries"),
             ("new", "constraint channels_workspace_id_name_key on public.channels"), ("changed", "relation public.channels_workspace_id_name_key")}


def of_new_tables(how, name):
    """Gone with one of the three tables: the table, and what is in it or on it."""
    return how == "gone" and not name.startswith("publication ") and (name.endswith(tuple(f" {t}" for t in TABLES)) or re.match(r"relation (private\.(dms|dm_settings)|public\.dm_members)_\w+$", name))


CONSTRAINTS = """select string_agg(conname || ' ' || pg_get_constraintdef(oid), '; ' order by conname) from pg_constraint
  where (conname, conrelid) in (('channels_workspace_id_name_key', 'public.channels'::regclass), ('push_deliveries_kind_check', 'private.push_deliveries'::regclass))"""
SETTINGS = "select string_agg(concat_ws(' ', s.enabled, coalesce(s.workspaces::text, 'all'), s.max_people), '; ') from private.dm_settings s"


def script():
    owner, other, ws = (str(uuid.uuid4()) for _ in range(3))
    dm = f"""insert into public.channels (workspace_id, name, visibility, kind) values ('{ws}', 'dm-1', 'private', 'dm');
insert into private.dms (channel_id, workspace_id, people_key, people_count, opened_by) select id, workspace_id, repeat('0', 64), 2, '{owner}' from public.channels where workspace_id = '{ws}' and kind = 'dm';
insert into public.dm_members (channel_id, workspace_id, user_id) select d.channel_id, d.workspace_id, x from private.dms d, unnest('{{{owner},{other}}}'::uuid[]) x where d.workspace_id = '{ws}';"""
    rows = f"""select jsonb_build_object('channels', (select jsonb_agg(to_jsonb(c) order by c.id) from public.channels c where c.workspace_id = '{ws}'),
 'members', (select jsonb_agg(to_jsonb(m) order by m.id) from public.channel_members m where m.workspace_id = '{ws}'),
 'people', (select jsonb_agg(to_jsonb(m) order by m.user_id) from public.workspace_members m where m.workspace_id = '{ws}'),
 'messages', (select jsonb_agg(to_jsonb(m) order by m.id) from public.messages m where m.workspace_id = '{ws}'),
 'told', (select jsonb_agg(to_jsonb(p) order by p.id) from private.push_deliveries p where p.user_id = '{owner}' and p.kind <> 'dm'))"""
    out = [f"""begin;
set local lock_timeout = '5s';
{setup([*was, *list(now)[-1:]])}
insert into auth.users (id, email, aud, role) select u, 'dm-back-' || u || '@example.test', 'authenticated', 'authenticated' from unnest('{{{owner},{other}}}'::uuid[]) u;
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Going back', '{owner}');
insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{other}', 'member');
insert into public.channels (workspace_id, name, created_by, archived_at, visibility, created_at, updated_at) values
  ('{ws}', 'open', '{owner}', null, 'private', '2026-01-01', '2026-02-02'), ('{ws}', 'old', null, '2026-03-03', 'private', '2026-01-01', '2026-02-02');
insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) select '{ws}', id, 'human', '{other}', 'post' from public.channels where workspace_id = '{ws}' and name = 'open';
insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) select '{ws}', id, 'human', '{other}', 'hello ' || n
  from public.channels, generate_series(1, 2) n where workspace_id = '{ws}' and name = 'open';
with s as (insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), '{owner}', now(), now()) returning id),
     p as (insert into private.push_subscriptions (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang)
           select '{owner}', s.id, 'https://push.test.invalid/{owner}', 'x', 'x', 'x', 'x', 'en' from s returning id)
insert into private.push_deliveries (subscription_id, user_id, message_id, kind, channel_id)
select p.id, '{owner}', m.id, case m.n when 1 then 'reply' else 'dm' end, m.channel_id from p, (select *, row_number() over (order by id) n from public.messages where workspace_id = '{ws}') m;
select pg_temp.keep('first');""",
           tell("settings first", SETTINGS), tell("constraints first", CONSTRAINTS), tell("rows first", rows), tell("rights first", "select count(*) from seen where name like 'rights of %'"),
           # 1.
           tell("back", apply(rollback)), tell("back stamps", "select pg_temp.stamps()"), tell("back other", "select pg_temp.other('first')"),
           tell("constraints back", CONSTRAINTS), tell("rows back", rows), tell("dm left", "select count(*) from private.push_deliveries where kind = 'dm'"),
           tell("search rights", f"select (select string_agg(a::text, ' ' order by a::text) from unnest(proacl) a) from pg_proc where oid = to_regprocedure('{SEARCH.format('')}')"),
           "select pg_temp.keep('back');",
           tell("back twice", apply(rollback)), tell("back twice other", "select pg_temp.other('back')"), "savepoint reverted;",
           # 2.
           tell("again", apply(migration)), tell("again stamps", "select pg_temp.stamps()"), tell("again other", "select pg_temp.other('first')"),
           tell("settings again", SETTINGS), tell("constraints again", CONSTRAINTS), tell("rows again", rows),
           tell("again none", "select (select count(*) from private.dms) + (select count(*) from public.dm_members)"), "select pg_temp.keep('again');",
           tell("again twice", apply(migration)), tell("again twice other", "select pg_temp.other('again')"), "savepoint applied;"]
    # 3.
    for i, left in enumerate(("", f"update public.dm_members set left_at = now() where workspace_id = '{ws}';", f"delete from private.dms where workspace_id = '{ws}';")):
        out += [dm, left, tell(f"dm{i}", apply(rollback)), tell(f"dm{i} other", "select pg_temp.other('again')"),
                tell(f"dm{i} rows", "select string_agg(name || ' ' || (to_jsonb(c) ->> 'kind'), ', ') from public.channels c where name = 'dm-1'"),
                "rollback to applied;"]
    # 4. One function at a time: first on top of the file, then without it.
    for state, names, text, point in (("new", now, rollback, "applied"), ("old", was, migration, "reverted")):
        out.append(f"rollback to {point};")
        for i, signature in enumerate(names):
            out += [tampered(signature), f"select pg_temp.keep('{state}');", tell(f"{state}{i}", apply(text)),
                    tell(f"{state}{i} other", f"select pg_temp.other('{state}')"), f"rollback to {point};"]
    # 6.
    at, back_at = migration.index(locking), rollback.index(back_locking)
    return out + [tell("count", "select count(*) || ' channels and ' || (select count(*) from public.messages) || ' messages' from public.channels"),
                  tell("took", f"select pg_temp.took($a${migration[:at]}$a$, $b${migration[at:]}$b$)"),
                  tell("took back", f"select pg_temp.took($a${rollback[:back_at]}$a$, $b${rollback[back_at:]}$b$)"), "rollback;"]


def steps():
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join(script()), capture_output=True, text=True)
    said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))
    if r.returncode:
        sys.exit(f"FAIL going back: {said.get('back')}; the migration again: {said.get('again')}; then: {r.stderr.strip()}")
    for what, text, locks_ in (("the migration", migration, locking), ("going back", rollback, back_locking)):
        check(f"{what} looks at the functions once it has its locks, before it changes anything",
              text.index(locks_) < text.index("do $guard$") < min(text.index(x) for x in ("\nalter table", "\ndrop ", "\ncreate ") if x in text))
    others = {k: {tuple(x.split(" ", 1)) for x in v.split(";") if x} for k, v in said.items() if k.endswith("other")}

    check("direct messages are off, in every workspace, for two people", said["settings first"] == "f all 2", said["settings first"])
    check("going back works", said["back"] == "applied", said["back"])
    got = said["back stamps"].split()
    check("... the 6 functions are what the migration expects, and the other search_messages is gone", got == [*was.values(), "missing"], got)
    changed = {x for x in others["back other"] if not of_new_tables(*x)}
    check("... nothing else is changed, no right, trigger or policy either", changed == expected,
          (f"unexpected: {sorted(changed - expected)}", f"missing: {sorted(expected - changed)}"))
    gone = {name for how, name in others["back other"] if of_new_tables(how, name)}
    check("... the three tables are gone, with what was on them", {f"relation {t}" for t in TABLES} <= gone and len(gone) > 50, sorted(gone))
    check("... channel names are unique by a constraint again, and the kinds of notification are the three from before", said["constraints back"] == (
        "channels_workspace_id_name_key UNIQUE (workspace_id, name); "
        "push_deliveries_kind_check CHECK ((kind = ANY (ARRAY['reply'::text, 'mention'::text, 'approval'::text])))"), said["constraints back"])
    check("... search_messages is for people who are signed in", said["search rights"] == "authenticated=X/postgres postgres=X/postgres", said["search rights"])
    check("... rights were compared", int(said["rights first"]) > 400, said["rights first"])
    check("... channels, members, messages and the other notifications stay as they were", said["rows back"] == said["rows first"] and '"hello' in said["rows first"]
          and '"reply"' in said["rows first"], (said["rows first"], said["rows back"]))
    check("... a notification of the kind 'dm' goes", said["dm left"] == "0", said["dm left"])
    check("... a second time it stops, and nothing is changed", said["back twice"] != "applied" and not others["back twice other"], said["back twice"])

    check("the migration applies again", said["again"] == "applied", said["again"])
    check("... the functions are what going back expects", said["again stamps"].split() == [*list(now.values())[:-1], "missing", list(now.values())[-1]], said["again stamps"])
    check("... and everything is as the first time", not others["again other"] and said["constraints again"] == said["constraints first"], sorted(others["again other"]))
    check("... off, and nobody is in a direct message", (said["settings again"], said["again none"]) == ("f all 2", "0"), (said["settings again"], said["again none"]))
    check("... channels, members, messages and notifications are not changed, updated_at neither", said["rows again"] == said["rows first"], said["rows again"])
    check("... a second time it stops, and nothing is changed",
          said["again twice"] == f"P0001 {next(iter(was))} is not as it was when this migration was written"
          and not others["again twice other"], said["again twice"])

    for i, what in enumerate(("with a direct message", "... one that everybody left", "... one with nobody in the list")):
        check(f"{what}, going back refuses", said[f"dm{i}"] == "P0001 there are direct messages: turn them off instead (private.dm_settings)", said[f"dm{i}"])
        check("... and nothing is changed", not others[f"dm{i} other"] and said[f"dm{i} rows"] == "dm-1 dm", (sorted(others[f"dm{i} other"]), said[f"dm{i} rows"]))

    for state, names, what, says in (("new", now, "going back", f"is not as it was after {NAME}: go back from what changed it first"),
                                     ("old", was, "the migration", "is not as it was when this migration was written")):
        bad = [(s, said[f"{state}{i}"], sorted(others[f"{state}{i} other"])) for i, s in enumerate(names) if said[f"{state}{i}"] != f"P0001 {s} {says}" or others[f"{state}{i} other"]]
        check(f"each of the 6 functions, changed, stops {what} by name, and nothing is changed", not bad, bad)
    print(f"\nfrom the first lock to the end: {said['took']}, going back {said['took back']}, with {said['count']} in the database\n")


def beside():
    """The migration without its guard, making everything under another name: it runs in a database that has it, to see
    what it locks. Going back first, in the same transaction, would leave that one's locks as well."""
    text = migration.replace(one(r"(?ms)^do \$guard\$.*?^\$guard\$;\n", migration, "the guard"), "")
    for pattern, by in ((r"\b(private|public)\.(dms|my_dms|dm_\w+)\b", r"\1.\2_x"), (r"(?m)^(create (?:unique )?index \w+|create trigger \w+)", r"\1_x"),
                        (r"drop constraint channels_workspace_id_name_key", "drop constraint if exists channels_workspace_id_name_key"),
                        (r"drop function public\.search_messages\(", "drop function if exists public.search_messages(")):
        text, n = re.subn(pattern, by, text)
        if not n:
            sys.exit(f"not in the migration: {pattern}")
    return text


def locks():
    writer, one_, looks = Session(), Session(), Session()
    one_.run(APPLY)
    one_.run("set client_min_messages = error")
    one_.run("set lock_timeout = '5s'")  # a lock that is waited for, and not tried, fails here
    looks.run("set lock_timeout = '2s'")

    # A lock is given back with the savepoint it was taken after: only what is in the file counts.
    def held(text):
        one_.run("begin")
        said = one_.run(apply(text))
        got = one_.run(HELD.format(pid=one_.pid))
        one_.run("rollback")
        return said, [x for x in got.split(", ") if not x.split(" ")[0].endswith("_x")]

    weaker = ["messages ShareRowExclusiveLock", "push_deliveries AccessExclusiveLock", "users ShareRowExclusiveLock",
              "workspace_members ShareRowExclusiveLock", "workspaces ShareRowExclusiveLock"]
    got = held(locking)
    check("the migration locks these tables and no other, two against reading and four against writing only",
          got == ("applied", ["channels AccessExclusiveLock", *weaker]), got)
    print("     ", ", ".join(got[1]))
    whole = held(beside())
    check("... all it needs, and no stronger lock later", whole == got, whole)
    back_alone = back_locking.replace(refusal, "")
    first, whole = held(back_alone), held(rollback)
    left = [x for x in first[1] if not x.startswith(("dms ", "dm_members ", "dm_settings "))]  # those are gone in the end
    check("going back takes at once all it needs, and no stronger lock later", whole == ("applied", left) and len(left) == 6 and len(first[1]) == 9, (first, whole))
    print("     ", ", ".join(first[1]))

    # The first, and one that comes with the second statement: what the first one got has to go again.
    for what, text in (("the migration", locking), ("going back", back_alone)):
        for table in ("public.channels", "public.messages", "auth.users"):
            writer.run("begin")
            writer.run(f"lock table {table} in row exclusive mode")
            one_.run("begin")
            one_.send(apply(text))
            time.sleep(0.3)
            free = looks.run("select count(*) >= 0 from public.channels")
            waits = looks.run(f"select state || ' ' || (select count(*) from pg_locks where pid = {one_.pid} and not granted) from pg_stat_activity where pid = {one_.pid}")
            in_hand = [looks.run(HELD.format(pid=one_.pid)) for _ in range(20)]
            check(f"{what}, while another session writes to {table}: still tries, and is in nobody's way", waits == "active 0" and free == "t", (waits, free))
            check("... with no lock in hand between two tries", in_hand.count("") >= 15, in_hand)
            writer.run("rollback")
            said = one_.answer()
            got = one_.run(HELD.format(pid=one_.pid))
            check("... and goes on when that one is done", said == "applied" and "channels AccessExclusiveLock" in got and "users " in got, (said, got))
            one_.run("rollback")

        tries = text.replace("1..100", "1..3").replace("try = 100", "try = 3")
        check(f"{what} tries 100 times, 0.1 s apart", tries.count("1..3") == tries.count("try = 3") == 1 and text.count("pg_sleep(0.1)") == 1)
        writer.run("begin")
        writer.run("lock table auth.users in row exclusive mode")
        one_.run("begin")
        said = one_.run(apply(tries))
        got = one_.run(HELD.format(pid=one_.pid))
        writer.run("rollback")
        one_.run("rollback")
        check("... then gives up, with no lock left", said.startswith("55P03 ") and got == "", (said, got))
    left = looks.run(f"select (select count(*) from private.dms) || ' ' || (select count(*) from auth.users where email like 'dm-back-%') || ' ' || ({SETTINGS})")
    check("nothing of this is left in the database, and direct messages are off", left == "0 0 f all 2", left)


if __name__ == "__main__":
    steps()
    locks()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
