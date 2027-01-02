"""20270102090000_message_versions: going back with supabase/rollbacks/, and applying the file again.

  1. going back: the 7 functions are as the file's guard expects them, and nothing else is changed but what the file
     added. Rights stay
  2. the file applies again and everything is as it was. Messages and deliveries are not rewritten, and read as never
     changed
  3. once a message was changed, going back refuses, and nothing is changed
  4. a function that is not as expected stops either of them, by name, and nothing is changed
  5. either takes all its locks at once: while another session writes it waits with none in hand, then goes on, or
     gives up
  6. how long the locks are held (printed, not judged)

20270102130000_edit_message, which came after it, and 20270102110000_plan_limits_once, which changed one of the 7
functions, are gone back from first, and are not what is looked at here: see edit_message_migration.py and
plan_limits_once_migration.py.

Everything happens in transactions that are rolled back. They lock public.messages and public.delivery_events for as
long as they run. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/message_versions_migration.py

What it needs: a scratch database with every migration applied, and no changed message in it.
"""
import os
import re
import shlex
import subprocess
import sys
import time
import uuid
from pathlib import Path

from member_removal_race import Session, check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
SUPABASE = Path(__file__).resolve().parents[1]
NAME = "20270102090000_message_versions"
migration = (SUPABASE / "migrations" / f"{NAME}.sql").read_text()
rollback = (SUPABASE / "rollbacks" / f"{NAME}.sql").read_text()
# The later ones that replaced private.message_at or one of the 7 functions: gone back from first, the last one first.
later = "".join((SUPABASE / "rollbacks" / f"{f}.sql").read_text() for f in ("20270102130000_edit_message", "20270102110000_plan_limits_once"))


def one(pattern, text, what):
    found = re.findall(pattern, text)
    if len(found) != 1:
        sys.exit(f"{what}: found {len(found)} times")
    return found[0]


STAMP = r"\('((?:public|private)\.\w+\([^)]*\))', '([0-9a-f]{32})'\)"
was, now = dict(re.findall(STAMP, migration)), dict(re.findall(STAMP, rollback))
if len(was) != 7 or list(was) != list(now):
    sys.exit("the two guards do not name the same 7 functions")
for text in (migration, rollback):
    if sorted(re.findall(r"(?m)^CREATE OR REPLACE FUNCTION ([\w.]+)\(", text)) != sorted(f.split("(")[0] for f in was):
        sys.exit("one of the files replaces other functions than its guard names")
LOCKS = r"(?ms)^do \$\$\nbegin\n(?:  if to_regprocedure.*?\n  end if;\n)?  for try in .*?^\$\$;\n"  # the rollback first looks for the later one
locking, back_locking = one(LOCKS, migration, "the locks of the migration"), one(LOCKS, rollback, "the locks of the rollback")

# What the file adds that was not there, in the words of pg_temp.things(). Of the new tables, whatever they have.
TABLES = ("private.message_versions", "private.message_locks", "private.edit_settings")
added = {f"{x}function {f}" for f in ("private.message_at(public.messages,smallint)", "private.approvals_lock_messages()") for x in ("", "rights of ")}
added |= {"trigger approvals_lock_messages on public.approvals", "constraint messages_version_check on public.messages",
          "column version of public.messages", "column edited_at of public.messages", "column handed_version of public.delivery_events",
          "column version of private.mcp_webhook_deliveries"}
added |= {f"relation {t}" for t in TABLES}
added |= {f"relation private.{i}" for i in ("message_versions_pkey", "message_versions_body_key_idx", "message_locks_pkey",
                                            "message_locks_approval_idx", "edit_settings_pkey")}
changed = {f"function {f}" for f in was}
of_tables = re.compile(rf"(column|constraint) \w+ (of|on) ({'|'.join(map(re.escape, TABLES))})")

APPLY = """
create function pg_temp.apply(p text) returns text language plpgsql as $$
begin
  execute p;
  return 'applied';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
"""
SETUP = rf"""
{APPLY}
-- What the guards compare.
create function pg_temp.stamp(p text) returns text language sql as $$
  select coalesce((select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
                     from pg_proc where oid = to_regprocedure(p)), 'missing');
$$;
-- Everything in the two schemas that a migration can change, by name.
create function pg_temp.things() returns table (name text, what text) language sql set search_path = '' as $$
  with f as (select * from pg_catalog.pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and prokind = 'f'),
       r as (select * from pg_catalog.pg_class where relnamespace in ('public'::regnamespace, 'private'::regnamespace))
  select 'function ' || replace(oid::regprocedure::text, ', ', ','), pg_catalog.pg_get_functiondef(oid) || proowner::regrole from f
  union all
  select 'rights of function ' || replace(oid::regprocedure::text, ', ', ','), (select string_agg(a::text, ' ' order by a::text) from unnest(proacl) a) from f
  union all
  select 'trigger ' || t.tgname || ' on ' || t.tgrelid::regclass, pg_catalog.pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text
    from pg_catalog.pg_trigger t join r on r.oid = t.tgrelid where not t.tgisinternal
  union all
  select 'policy ' || p.polname || ' on ' || p.polrelid::regclass,
         concat_ws('|', p.polcmd, p.polpermissive, p.polroles::regrole[], pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid))
    from pg_catalog.pg_policy p
  union all
  select 'column ' || a.attname || ' of ' || a.attrelid::regclass,
         concat_ws('|', pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attacl, pg_catalog.pg_get_expr(d.adbin, d.adrelid))
    from pg_catalog.pg_attribute a join r on r.oid = a.attrelid and r.relkind <> 'i'
    left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where a.attnum > 0 and not a.attisdropped
  union all
  select 'constraint ' || c.conname || ' on ' || c.conrelid::regclass, pg_catalog.pg_get_constraintdef(c.oid) || c.convalidated
    from pg_catalog.pg_constraint c join r on r.oid = c.conrelid
  union all
  select 'relation ' || r.oid::regclass, concat_ws('|', r.relkind, r.relrowsecurity, r.relreplident, r.relacl, case when r.relkind = 'i' then pg_catalog.pg_get_indexdef(r.oid) end) from r
  union all
  select 'comment on ' || pg_catalog.pg_describe_object(d.classoid, d.objoid, d.objsubid), d.description from pg_catalog.pg_description d
   where d.classoid = 'pg_catalog.pg_proc'::regclass and d.objoid in (select oid from f) or d.classoid = 'pg_catalog.pg_class'::regclass and d.objoid in (select oid from r);
$$;
create temp table seen (state text, name text, what text);
create function pg_temp.keep(p_state text) returns void language sql as $$
  delete from seen where state = p_state;
  insert into seen select p_state, t.* from pg_temp.things() t;
$$;
-- What is other than in that state.
create function pg_temp.other(p_state text) returns text language sql as $$
  select string_agg(case when t.name is null then 'gone ' when s.name is null then 'new ' else 'changed ' end || coalesce(s.name, t.name), ';' order by coalesce(s.name, t.name))
    from (select * from seen where state = p_state) s full join pg_temp.things() t on t.name = s.name
   where s.name is null or t.name is null or s.what is distinct from t.what;
$$;
create function pg_temp.took(p_before text, p_locked text) returns text language plpgsql as $$
declare t timestamptz;
begin
  execute p_before;
  t := clock_timestamp();
  execute p_locked;
  return round(extract(epoch from clock_timestamp() - t) * 1000, 1) || ' ms';
exception when others then
  return sqlerrm;
end;
$$;
"""
# Tables of the product this session has locked, each with its strongest lock, without plain reads.
HELD = """select coalesce(string_agg(relname || ' ' || mode, ', ' order by relname), '') from (
  select distinct on (c.relname) c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
   where l.pid = {pid} and l.locktype = 'relation' and l.granted and c.relkind = 'r' and l.mode <> 'AccessShareLock'
     and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
   order by c.relname, array_position(array['AccessExclusiveLock', 'ExclusiveLock', 'ShareRowExclusiveLock', 'ShareLock'], l.mode)) x"""
# What going back from the later one has by then, for its comments: in nobody's way.
OF_LATER = {f"{t} ShareUpdateExclusiveLock" for t in ("delivery_events", "mcp_webhook_deliveries")}


def tampered(signature):
    """The same function with a comment in it."""
    return (f"do $t$ begin execute regexp_replace(pg_get_functiondef('{signature}'::regprocedure), "
            f"E'AS \\\\$function\\\\$', E'AS $function$ -- not as it was\\n'); end $t$;")


def stamps_of(functions):
    return f"""select string_agg(pg_temp.stamp(s), ' ' order by n) from unnest(array[{", ".join(f"'{f}'" for f in functions)}]) with ordinality x(s, n)"""


def tell(key, sql):
    return f"select '@{key}|' || replace(coalesce(({sql})::text, ''), E'\\n', ' ');"


def apply(text):
    return f"select pg_temp.apply($file${text}$file$)"


def script():
    owner, ws, ch, m = (str(uuid.uuid4()) for _ in range(4))
    # All there is in the three tables, without what the file adds, with where each row is and who wrote it last.
    rows = """select md5(string_agg(x, ' ' order by x)) || ' ' || count(*) from (
        select concat(m.ctid, m.xmin, to_jsonb(m) - 'version' - 'edited_at') from public.messages m
        union all select concat(d.ctid, d.xmin, to_jsonb(d) - 'handed_version') from public.delivery_events d
        union all select concat(w.ctid, w.xmin, to_jsonb(w) - 'version') from private.mcp_webhook_deliveries w) y (x)"""
    files = "select concat_ws(' ', pg_relation_filenode('public.messages'), pg_relation_filenode('public.delivery_events'), pg_relation_filenode('private.mcp_webhook_deliveries'))"
    out = [f"""begin;
{later}
set local lock_timeout = '5s';
{SETUP}
insert into auth.users (id, email, aud, role) values ('{owner}', 'versions-back-{owner}@example.test', 'authenticated', 'authenticated');
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Versions back', '{owner}');
insert into public.channels (id, workspace_id, name, created_by) values ('{ch}', '{ws}', 'side', '{owner}');
with a as (insert into public.agents (workspace_id, handle, display_name, created_by) values ('{ws}', 'one', 'One', '{owner}') returning id),
     c as (insert into public.connectors (workspace_id, agent_id, mode) select '{ws}', id, 'polling' from a returning id, agent_id),
     m as (insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body) values ('{m}', '{ws}', '{ch}', 'human', '{owner}', 'As it was sent') returning id),
     s as (insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
           select '{ws}', id, 'test', '{{}}', 'https://hook.test.invalid/', gen_random_uuid(), now(), now() from c returning id),
     e as (insert into public.delivery_events (workspace_id, channel_id, message_id, connector_id, agent_id, event_seq, attempt, handed_at)
           select '{ws}', '{ch}', m.id, c.id, c.agent_id, 1, 1, now() from c, m returning id)
insert into private.mcp_webhook_deliveries (subscription_id, event_id) select s.id, e.id from s, e;
select pg_temp.keep('first');""",
           tell("mine", f"select count(*) from public.delivery_events d join private.mcp_webhook_deliveries w on w.event_id = d.id where d.message_id = '{m}'"),
           tell("changed before", "select (select count(*) from private.message_versions) + (select count(*) from public.messages where version > 1)"),
           tell("rows first", rows), tell("files first", files),
           tell("rights first", "select count(*) from seen where state = 'first' and name like 'rights of %'"),
           # 1.
           tell("back", apply(rollback)), tell("back stamps", stamps_of(was)), tell("back other", "select pg_temp.other('first')"),
           tell("rows back", rows), tell("files back", files), "select pg_temp.keep('back');",
           tell("back twice", apply(rollback)), tell("back twice other", "select pg_temp.other('back')"), "savepoint reverted;",
           # 2.
           tell("again", apply(migration)), tell("again stamps", stamps_of(was)), tell("again other", "select pg_temp.other('first')"),
           "select pg_temp.keep('again');", tell("rows again", rows), tell("files again", files),
           tell("defaults", """select (select string_agg(distinct concat_ws(' ', to_jsonb(m) ->> 'version', to_jsonb(m) ->> 'edited_at'), ',') from public.messages m)
                               || ' ' || (select count(to_jsonb(d) ->> 'handed_version') from public.delivery_events d)
                               || ' ' || (select count(to_jsonb(w) ->> 'version') from private.mcp_webhook_deliveries w)"""),
           # Later than the start of this transaction, as what others sent while the file waited for its locks.
           tell("settings", "select concat_ws(' ', count(*), bool_or(enabled), min(time_limit), min(since) > now() and max(since) < clock_timestamp()) from private.edit_settings"),
           tell("again twice", apply(migration)), tell("again twice other", "select pg_temp.other('again')"), "savepoint applied;"]
    # 3.
    for key, sql in (("kept text", f"insert into private.message_versions (message_id, version, body, written_at) values ('{m}', 1, 'As it was sent', now());"),
                     ("newer version", f"update public.messages set version = 2, edited_at = now() where id = '{m}';")):
        out += [sql, tell(f"{key} rows", rows), tell(key, apply(rollback)), tell(f"{key} other", "select pg_temp.other('again')"),
                tell(f"{key} rows after", rows), "rollback to applied;"]
    # 4. One function at a time: first on top of the file, then without it.
    for state, text, point in (("new", rollback, "applied"), ("old", migration, "reverted")):
        out.append(f"rollback to {point};")
        for i, signature in enumerate(was):
            out += [tampered(signature), tell(f"{state}{i} before", stamps_of(was)), f"select pg_temp.keep('{state}');",
                    tell(f"{state}{i}", apply(text)), tell(f"{state}{i} other", f"select pg_temp.other('{state}')"), f"rollback to {point};"]
    # 6.
    at, back_at = migration.index(locking), rollback.index(back_locking)
    return out + [tell("count", "select (select count(*) from public.messages) || ' messages and ' || (select count(*) from public.delivery_events) || ' deliveries'"),
                  tell("took", f"select pg_temp.took($a${migration[:at]}$a$, $b${migration[at:]}$b$)"),
                  tell("took back", f"select pg_temp.took($a${rollback[:back_at]}$a$, $b${rollback[back_at:]}$b$)"), "rollback;"]


def steps():
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join(script()), capture_output=True, text=True)
    said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))
    if said.get("changed before", "0") != "0":
        sys.exit(f"FAIL there are changed messages in this database already, going back can't be tried: {said['changed before']}")
    if r.returncode:
        sys.exit(f"FAIL going back: {said.get('back')}; the migration again: {said.get('again')}; then: {r.stderr.strip()}")
    others = {k: {tuple(x.split(" ", 1)) for x in v.split(";") if x} for k, v in said.items() if k.endswith("other")}

    check("there is a message, its delivery and its webhook to look at", said["mine"] == "1", said["mine"])
    check("going back works", said["back"] == "applied", said["back"])
    got = dict(zip(was, said["back stamps"].split()))
    check("... the 7 functions are what the migration expects", got == was, [f for f in was if got.get(f) != was[f]])
    want = {("gone", x) for x in added} | {("changed", x) for x in changed}
    other = {x for x in others["back other"] if not (x[0] == "gone" and of_tables.fullmatch(x[1]))}
    check("... what the migration added is gone, and nothing else is changed, no right either", other == want,
          (f"unexpected: {sorted(other - want)}", f"missing: {sorted(want - other)}"))
    check("... rights were compared", int(said["rights first"]) > 400, said["rights first"])
    check("... messages and deliveries stay as they were, in their place", (said["rows back"], said["files back"]) == (said["rows first"], said["files first"]),
          (said["rows first"], said["rows back"]))
    check("... a second time it stops, and nothing is changed", said["back twice"] != "applied" and not others["back twice other"], said["back twice"])

    check("the migration applies again", said["again"] == "applied", said["again"])
    check("... the 7 functions are what going back expects", said["again stamps"].split() == list(now.values()), said["again stamps"])
    check("... and everything is as the first time", not others["again other"], sorted(others["again other"]))
    check("... every message is version 1, never changed, and no delivery or webhook has a version", said["defaults"] == "1 0 0", said["defaults"])
    check("... and no row was written, no table rewritten", (said["rows again"], said["files again"]) == (said["rows first"], said["files first"]),
          (said["rows first"], said["rows again"], said["files first"], said["files again"]))
    check("... changing is off, and would be for 24 hours and for what is sent after the locks", said["settings"] == "1 f 24:00:00 t", said["settings"])
    check("... a second time it stops, and nothing is changed",
          said["again twice"] == f"P0001 {next(iter(was))} is not as it was when this migration was written" and not others["again twice other"], said["again twice"])

    for key, what in (("kept text", "with a text from before a change"), ("newer version", "with a message of version 2")):
        check(f"{what}, going back refuses", said[key] == "P0001 messages were changed: going back would lose what they said before", said[key])
        check("... and nothing is changed", not others[f"{key} other"] and said[f"{key} rows"] == said[f"{key} rows after"], sorted(others[f"{key} other"]))

    for state, stamps, what, says in (("new", now, "going back", f"is not as it was after {NAME}: go back from what changed it first"),
                                      ("old", was, "the migration", "is not as it was when this migration was written")):
        bad = []
        for i, s in enumerate(was):
            only = [f for f, x in zip(was, said[f"{state}{i} before"].split()) if x != stamps[f]]
            if only != [s] or said[f"{state}{i}"] != f"P0001 {s} {says}" or others[f"{state}{i} other"]:
                bad.append((s, only, said[f"{state}{i}"], sorted(others[f"{state}{i} other"])))
        check(f"each of the 7 functions, changed, stops {what} by name, and nothing is changed", not bad, bad)
    print(f"\nfrom the first lock to the end: {said['took']}, going back {said['took back']}, with {said['count']} in the database\n")


def locks():
    writer, one_, looks = Session(), Session(), Session()
    one_.run(APPLY)
    looks.run("set lock_timeout = '2s'")

    # A lock is given back with the savepoint it was taken after: only what is in the file counts.
    def begin():
        one_.run("begin")
        said = one_.run(apply(later))
        if said != "applied":
            sys.exit(f"FAIL going back from the later one: {said}")
        one_.run("set local lock_timeout = '5s'")  # a lock that is waited for, and not tried, fails here

    def has(session):
        got = session.run(HELD.format(pid=one_.pid))
        return ", ".join(x for x in got.split(", ") if x not in OF_LATER)

    def held(text):
        begin()
        said = one_.run(apply(text))
        got = has(one_)
        one_.run("rollback")
        # Those it drops are not in the list any more in the end.
        return said, [x for x in got.split(", ") if f"private.{x.split(' ')[0]}" not in TABLES]

    said, got = held(locking)
    check("the migration locks these tables and no other, approvals and keys against writing only", (said, got) == ("applied", [
        "approvals ShareRowExclusiveLock", "delivery_events AccessExclusiveLock", "mcp_webhook_deliveries AccessExclusiveLock",
        "message_keys ShareRowExclusiveLock", "messages AccessExclusiveLock"]), (said, got))
    print("     ", ", ".join(got))
    first, whole = held(back_locking), held(rollback)
    check("going back takes at once all it needs, and no stronger lock later", whole[0] == "applied" and first == whole,
          f"at once: {first}; in the end: {whole}")

    # approvals is locked after messages: a try that fails there had some in hand.
    for what, text in (("the migration", locking), ("going back", rollback)):
        for table in ("messages", "approvals"):
            writer.run("begin")
            writer.run(f"lock table public.{table} in row exclusive mode")
            begin()
            one_.send(apply(text))
            time.sleep(0.5)
            free = looks.run("select (select count(*) from public.messages) + (select count(*) from public.delivery_events) >= 0")
            waits = looks.run(f"select state || ' ' || (select count(*) from pg_locks where pid = {one_.pid} and not granted) from pg_stat_activity where pid = {one_.pid}")
            in_hand = [has(looks) for _ in range(20)]
            check(f"{what}, while another session writes {table}: still tries, and is in nobody's way", waits == "active 0" and free == "t", (waits, free))
            check("... with no lock in hand between two tries", in_hand.count("") >= 15, in_hand)
            writer.run("rollback")
            said = one_.answer()
            got = has(one_)
            check("... and goes on when that one is done", said == "applied" and "messages AccessExclusiveLock" in got, (said, got))
            one_.run("rollback")

        tries = text.replace("1..100", "1..3").replace("try = 100", "try = 3")
        check(f"{what} tries 100 times, 0.1 s apart", tries.count("1..3") == tries.count("try = 3") == 1 and text.count("pg_sleep(0.1)") == 1)
        writer.run("begin")
        writer.run("lock table public.messages in row exclusive mode")
        begin()
        said = one_.run(apply(tries))
        got = has(one_)
        writer.run("rollback")
        one_.run("rollback")
        check("... then gives up, with no lock left", said.startswith("55P03 ") and got == "", (said, got))
    left = looks.run("select count(*) from public.workspaces where name = 'Versions back'")
    check("nothing of this is left in the database", left == "0", left)


if __name__ == "__main__":  # edit_message_migration.py uses what is above
    steps()
    locks()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
