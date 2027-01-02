"""20270102030000_channel_kind: going back with supabase/rollbacks/, and applying the file again.

20270102100000_direct_messages came after it and replaces some of what this one made: while that is there, going back
refuses. So the test goes back from that one first, and in the end applies both again.

  1. going back: the 24 functions are as the file's guard expects them, and nothing else is changed but what the file
     added. Rights stay. The rule for taking an emoji back is the one of 20261225090000_channel_archive
  2. the file applies again and everything is as it was. Every channel is of the kind 'channel', its row not changed
  3. with one direct message, going back refuses, and nothing is changed
  4. a function that is not as expected stops either of them, by name, and nothing is changed
  5. either takes all its locks at once: while another session writes messages it waits with none in hand, then
     goes on, or gives up
  6. how long the locks are held (printed, not judged)

Everything happens in transactions that are rolled back. They lock public.channels and public.messages for as long as
they run. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/channel_kind_migration.py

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

from member_removal_race import Session, check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
SUPABASE = Path(__file__).resolve().parents[1]
NAME = "20270102030000_channel_kind"
LATER = "20270102100000_direct_messages"
migration = (SUPABASE / "migrations" / f"{NAME}.sql").read_text()
rollback = (SUPABASE / "rollbacks" / f"{NAME}.sql").read_text()
later, later_back = (SUPABASE / "migrations" / f"{LATER}.sql").read_text(), (SUPABASE / "rollbacks" / f"{LATER}.sql").read_text()
archive = (SUPABASE / "migrations" / "20261225090000_channel_archive.sql").read_text()


def one(pattern, text, what):
    found = re.findall(pattern, text)
    if len(found) != 1:
        sys.exit(f"{what}: found {len(found)} times")
    return found[0]


STAMP = r"\('((?:public|private)\.\w+\([^)]*\))', '([0-9a-f]{32})'\)"
was, now = dict(re.findall(STAMP, migration)), dict(re.findall(STAMP, rollback))
if len(was) != 24 or list(was) != list(now):
    sys.exit("the two guards do not name the same 24 functions")
for text in (migration, rollback):
    if sorted(re.findall(r"(?m)^CREATE OR REPLACE FUNCTION ([\w.]+)\(", text)) != sorted(f.split("(")[0] for f in was):
        sys.exit("one of the files replaces other functions than its guard names")
LOCKS = r"(?ms)^do \$\$\nbegin\n  for try in .*?^\$\$;\n"
locking, back_locking = one(LOCKS, migration, "the locks of the migration"), one(LOCKS, rollback, "the locks of the rollback")
reaction_rule = one(r"(?ms)^create policy message_reactions_delete on .*?;\n", archive, "the rule in channel_archive")

# What the file adds that was not there, in the words of pg_temp.things().
body = re.sub(r"(?m)--.*$", "", migration)
added = {f"function {f.replace('p_channel_id uuid', 'uuid')}" for f in re.findall(r"(?m)^create function (private\.\w+\([^)]*\))", body)}
added |= {f"rights of {f}" for f in added}
added |= {f"trigger {t} on public.{r}" for t, r in re.findall(r"(?m)^create trigger (\w+) before [\w ]+ on public\.(\w+)", body)}
added |= {f"policy {p} on public.{r}" for p, r in re.findall(r"(?m)^create policy (\w+) on public\.(\w+) as restrictive", body)}
added |= {"column kind of public.channels", "constraint channels_kind_check on public.channels", "constraint channels_dm_check on public.channels"}
changed = {f"function {f}" for f in was} | {"policy message_reactions_delete on public.message_reactions"}
if len(added) != 5 * 2 + 3 + 3 + 3:
    sys.exit(f"unexpected new objects: {sorted(added)}")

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
SETUP = APPLY + """
create function pg_temp.stamps() returns text language sql as $$
  select string_agg(coalesce((select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof))
                                from pg_proc where oid = to_regprocedure(x.s)), 'missing'), ' ' order by x.n)
    from unnest(array[STAMPED]) with ordinality x(s, n);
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
  select 'publication ' || p.pubname || ' of ' || x.prrelid::regclass, concat_ws('|', x.prattrs, pg_catalog.pg_get_expr(x.prqual, x.prrelid))
    from pg_catalog.pg_publication_rel x join pg_catalog.pg_publication p on p.oid = x.prpubid
  union all
  select 'relation ' || r.oid::regclass, concat_ws('|', r.relkind, r.relrowsecurity, r.relreplident, r.relowner::regrole, r.relacl, case when r.relkind = 'i' then pg_catalog.pg_get_indexdef(r.oid) end) from r;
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


def setup(signatures):
    return SETUP.replace("STAMPED", ", ".join(f"'{s}'" for s in signatures))


# Tables of the product this session has locked, each with its strongest lock, without plain reads.
HELD = """select coalesce(string_agg(relname || ' ' || mode, ', ' order by relname), '') from (
  select distinct on (c.relname) c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
   where l.pid = {pid} and l.locktype = 'relation' and l.granted and c.relkind = 'r' and l.mode <> 'AccessShareLock'
     and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace, 'auth'::regnamespace)
   order by c.relname, array_position(array['AccessExclusiveLock', 'ExclusiveLock', 'ShareRowExclusiveLock', 'ShareLock'], l.mode)) x"""


def tampered(signature):
    """The same function with a comment in it."""
    return (f"do $t$ begin execute regexp_replace(pg_get_functiondef('{signature}'::regprocedure), "
            f"E'AS \\\\$function\\\\$', E'AS $function$ -- not as it was\\n'); end $t$;")


def tell(key, sql):
    return f"select '@{key}|' || replace(coalesce(({sql})::text, ''), E'\\n', ' ');"


def apply(text):
    return f"select pg_temp.apply($file${text}$file$)"


def script():
    owner, ws = str(uuid.uuid4()), str(uuid.uuid4())
    rows = f"select jsonb_agg(to_jsonb(c) - 'kind' order by c.id) from public.channels c where c.workspace_id = '{ws}'"
    out = [f"""begin;
set local lock_timeout = '5s';
{setup(was)}
insert into auth.users (id, email, aud, role) values ('{owner}', 'kind-back-{owner}@example.test', 'authenticated', 'authenticated');
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Kind back', '{owner}');
insert into public.channels (workspace_id, name, topic, created_by, archived_at, paused_at, daily_message_budget, e2e, visibility, created_at, updated_at)
select '{ws}', x.*, '2026-01-01', '2026-02-02' from (values
  ('general', 'Default channel', '{owner}'::uuid, null::timestamptz, null::timestamptz, 7, false, 'private'::public.channel_visibility),
  ('old', null, '{owner}', '2026-03-03', null, null, false, 'private'),
  ('still', 'paused', null, null, '2026-03-04', null, false, 'private'),
  ('locked', null, '{owner}', null, null, null, true, 'private')) x;
select pg_temp.keep('start');""",
           tell("too early", apply(rollback)), tell("too early other", "select pg_temp.other('start')"),
           tell("later back", apply(later_back)), "select pg_temp.keep('first');",
           tell("rows first", rows), tell("rights first", "select count(*) from seen where state = 'first' and name like 'rights of %'"),
           # 1.
           tell("back", apply(rollback)), tell("back stamps", "select pg_temp.stamps()"), tell("back other", "select pg_temp.other('first')"),
           tell("rows back", rows), "select pg_temp.keep('back');",
           "savepoint a; drop policy message_reactions_delete on public.message_reactions;", reaction_rule,
           tell("reaction rule", "select pg_temp.other('back')"), "rollback to a;",
           tell("back twice", apply(rollback)), tell("back twice other", "select pg_temp.other('back')"), "savepoint reverted;",
           # 2.
           tell("again", apply(migration)), tell("again stamps", "select pg_temp.stamps()"), tell("again other", "select pg_temp.other('first')"),
           "select pg_temp.keep('again');", tell("rows again", rows), tell("kinds", "select string_agg(distinct coalesce(to_jsonb(c) ->> 'kind', 'none'), ' ') from public.channels c"),
           tell("again twice", apply(migration)), tell("again twice other", "select pg_temp.other('again')"), "savepoint applied;",
           # 3.
           f"insert into public.channels (workspace_id, name, visibility, kind) values ('{ws}', 'dm-1', 'private', 'dm');",
           tell("with a dm", apply(rollback)), tell("with a dm other", "select pg_temp.other('again')"),
           tell("with a dm rows", f"select string_agg(name || ' ' || (to_jsonb(c) ->> 'kind'), ', ' order by name) from public.channels c where workspace_id = '{ws}'"),
           "rollback to applied;",
           tell("later again", apply(later)), tell("later again other", "select pg_temp.other('start')"), "rollback to applied;"]
    # 4. One function at a time: first on top of the file, then without it.
    for state, text, point in (("new", rollback, "applied"), ("old", migration, "reverted")):
        out.append(f"rollback to {point};")
        for i, signature in enumerate(was):
            out += [tampered(signature), tell(f"{state}{i} before", "select pg_temp.stamps()"), f"select pg_temp.keep('{state}');",
                    tell(f"{state}{i}", apply(text)), tell(f"{state}{i} other", f"select pg_temp.other('{state}')"), f"rollback to {point};"]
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
    others = {k: {tuple(x.split(" ", 1)) for x in v.split(";") if x} for k, v in said.items() if k.endswith("other") or k == "reaction rule"}

    check(f"while {LATER} is there, going back refuses", said["too early"] == f"P0001 go back from {LATER} first", said["too early"])
    check("... and nothing is changed", not others["too early other"], sorted(others["too early other"]))
    check("... going back from that one works", said["later back"] == "applied", said["later back"])

    check("going back works", said["back"] == "applied", said["back"])
    got = dict(zip(was, said["back stamps"].split()))
    check("... the 24 functions are what the migration expects", got == was, [f for f in was if got.get(f) != was[f]])
    want = {("gone", x) for x in added} | {("changed", x) for x in changed}
    check("... what the migration added is gone, and nothing else is changed, no right either", others["back other"] == want,
          (f"unexpected: {sorted(others['back other'] - want)}", f"missing: {sorted(want - others['back other'])}"))
    check("... rights were compared", int(said["rights first"]) > 400, said["rights first"])
    check("... the rule for taking an emoji back is the one of 20261225090000", not others["reaction rule"], others["reaction rule"])
    check("... the channels stay as they were", said["rows back"] == said["rows first"] and '"locked"' in said["rows first"], said["rows back"])
    check("... a second time it stops, and nothing is changed", said["back twice"] != "applied" and not others["back twice other"], said["back twice"])

    check("the migration applies again", said["again"] == "applied", said["again"])
    check("... the 24 functions are what going back expects", said["again stamps"].split() == list(now.values()), said["again stamps"])
    check("... and everything is as the first time", not others["again other"], sorted(others["again other"]))
    check("... every channel there was is of the kind 'channel'", said["kinds"] == "channel", said["kinds"])
    check("... and its row is not changed, updated_at neither", said["rows again"] == said["rows first"], said["rows again"])
    check("... a second time it stops, and nothing is changed",
          said["again twice"] == f"P0001 {next(iter(was))} is not as it was when this migration was written" and not others["again twice other"], said["again twice"])

    check(f"with {LATER} on top again, everything is as it was in the beginning", said["later again"] == "applied" and not others["later again other"],
          (said["later again"], sorted(others["later again other"])))

    check("with a direct message, going back refuses", said["with a dm"].startswith("P0001 there are direct messages: "), said["with a dm"])
    check("... and nothing is changed", not others["with a dm other"] and "dm-1 dm" in said["with a dm rows"],
          (sorted(others["with a dm other"]), said["with a dm rows"]))

    for state, stamps, what, says in (("new", now, "going back", f"is not as it was after {NAME}: go back from what changed it first"),
                                      ("old", was, "the migration", "is not as it was when this migration was written")):
        bad = []
        for i, s in enumerate(was):
            only = [f for f, x in zip(was, said[f"{state}{i} before"].split()) if x != stamps[f]]
            if only != [s] or said[f"{state}{i}"] != f"P0001 {s} {says}" or others[f"{state}{i} other"]:
                bad.append((s, only, said[f"{state}{i}"], sorted(others[f"{state}{i} other"])))
        check(f"each of the 24 functions, changed, stops {what} by name, and nothing is changed", not bad, bad)
    print(f"\nfrom the first lock to the end: {said['took']}, going back {said['took back']}, with {said['count']} in the database\n")


def locks():
    writer, one_, looks = Session(), Session(), Session()
    one_.run(APPLY)
    one_.run("set lock_timeout = '5s'")  # a lock that is waited for, and not tried, fails here
    looks.run("set lock_timeout = '2s'")

    # A lock is given back with the savepoint it was taken after: only what is in the file counts.
    def held(text):
        one_.run("begin")
        said = one_.run(apply(text))
        got = one_.run(HELD.format(pid=one_.pid))
        one_.run("rollback")
        return said, got

    said, got = held(locking)
    check("the migration locks these tables and no other, messages against writing only", (said, got) == (
        "applied", "channel_members AccessExclusiveLock, channels AccessExclusiveLock, message_reactions AccessExclusiveLock, messages ShareRowExclusiveLock"), (said, got))
    print("     ", got)
    # Its locks alone, with the later migration in place: without that refusal and without the guard, which lock nothing.
    # To go back from the later one before, in the same transaction, would leave that one's locks as well.
    refusal = one(r"(?ms)^  if to_regclass\('private\.dms'\).*?^  end if;\n", back_locking, "the refusal")
    guard = one(r"(?ms)^do \$guard\$.*?^\$guard\$;\n", rollback, "the guard of the rollback")
    back_alone = back_locking.replace(refusal, "")
    first, whole = held(back_alone), held(rollback.replace(refusal, "").replace(guard, ""))
    check("going back takes at once all it needs, and no stronger lock later", whole[0] == "applied" and first == whole,
          f"at once: {first[1]}; in the end: {whole[1]}")

    for what, text in (("the migration", locking), ("going back", back_alone)):
        writer.run("begin")
        writer.run("lock table public.messages in row exclusive mode")
        one_.run("begin")
        one_.send(apply(text))
        time.sleep(0.5)
        free = looks.run("select count(*) >= 0 from public.channels")
        waits = looks.run(f"select state || ' ' || (select count(*) from pg_locks where pid = {one_.pid} and not granted) from pg_stat_activity where pid = {one_.pid}")
        in_hand = [looks.run(HELD.format(pid=one_.pid)) for _ in range(20)]
        check(f"{what}, while another session writes messages: still tries, and is in nobody's way", waits == "active 0" and free == "t", (waits, free))
        check("... with no lock in hand between two tries", in_hand.count("") >= 15, in_hand)
        writer.run("rollback")
        said = one_.answer()
        got = one_.run(HELD.format(pid=one_.pid))
        check("... and goes on when that one is done", said == "applied" and "channels AccessExclusiveLock" in got, (said, got))
        one_.run("rollback")

    for what, text in (("the migration", locking), ("going back", back_alone)):
        tries = text.replace("1..100", "1..3").replace("try = 100", "try = 3")
        check(f"{what} tries 100 times, 0.1 s apart", tries.count("1..3") == tries.count("try = 3") == 1 and text.count("pg_sleep(0.1)") == 1)
        writer.run("begin")
        writer.run("lock table public.messages in row exclusive mode")
        one_.run("begin")
        said = one_.run(apply(tries))
        got = one_.run(HELD.format(pid=one_.pid))
        writer.run("rollback")
        one_.run("rollback")
        check("... then gives up, with no lock left", said.startswith("55P03 ") and got == "", (said, got))
    left = looks.run("select count(*) from public.channels where kind <> 'channel' or name = 'dm-1'")
    check("nothing of this is left in the database", left == "0", left)


if __name__ == "__main__":
    steps()
    locks()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
