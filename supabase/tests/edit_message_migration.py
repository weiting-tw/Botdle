"""20270102130000_edit_message: going back with supabase/rollbacks/, and applying the file again.

  1. the order: this one, 20270102110000_plan_limits_once, 20270102090000_message_versions. Out of it, the last one
     refuses, and nothing is changed. Applied again in the order of their numbers, everything is as it was
  2. going back: the 2 functions that were there are as the file's guard expects them, and what the file added is gone,
     comments too. Nothing else is changed, no right either
  3. a message that was changed stays so, what it said before stays, and a bot gets the text it was given. Once the file is
     applied again, the message can be changed on
  4. a function that is not as expected stops either of them, by name, and nothing is changed
  5. either takes no lock that keeps a message, a delivery or an answer waiting, and waits for nobody who writes one

Everything happens in transactions that are rolled back. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/edit_message_migration.py

What it needs: a scratch database with every migration applied, and no changed message in it.
"""
import re
import subprocess
import sys
import uuid

from member_removal_race import Session, check, results
from message_versions_migration import (APPLY, HELD, OF_LATER, PSQL, SETUP, STAMP, SUPABASE, apply, migration as versions,
                                        rollback as versions_back, stamps_of, tampered, tell)

NAME = "20270102130000_edit_message"
migration = (SUPABASE / "migrations" / f"{NAME}.sql").read_text()
rollback = (SUPABASE / "rollbacks" / f"{NAME}.sql").read_text()

LIMITS = "20270102110000_plan_limits_once"  # it changed one of the functions of message_versions
limits, limits_back = ((SUPABASE / d / f"{LIMITS}.sql").read_text() for d in ("migrations", "rollbacks"))

was, now = dict(re.findall(STAMP, migration)), dict(re.findall(STAMP, rollback))
new = ("public.hub_edit_message(uuid,uuid,text,integer)", "public.message_edits(uuid[])", "public.message_versions(uuid)",
       "private.edit_block(public.messages,uuid)")
if len(was) != 2 or set(now) != {*was, *new}:
    sys.exit("the guards do not name the 2 functions that were there, and going back those and the 4 new ones")
for text in (migration, rollback):
    if sorted(re.findall(r"(?m)^CREATE OR REPLACE FUNCTION ([\w.]+)\(", text)) != sorted(f.split("(")[0] for f in was):
        sys.exit("one of the files replaces other functions than the migration's guard names")
added = {f"{x}function {f}" for f in new for x in ("", "rights of ")}
added |= {"comment on column handed_version of table public.delivery_events", "comment on column version of table private.mcp_webhook_deliveries"}
changed = {f"function {f}".replace("timestamptz", "timestamp with time zone") for f in was}


def people(owner, ws, ch, token):
    """Somebody with a channel and a bot in it."""
    return f"""insert into auth.users (id, email, aud, role) values ('{owner}', 'edit-back-{owner}@example.test', 'authenticated', 'authenticated');
insert into public.workspaces (id, name, owner_id) values ('{ws}', 'Edit back', '{owner}');
insert into public.channels (id, workspace_id, name, created_by) values ('{ch}', '{ws}', 'side', '{owner}');
with a as (insert into public.agents (workspace_id, handle, display_name, created_by) values ('{ws}', 'one', 'One', '{owner}') returning id),
     b as (insert into public.channel_members (workspace_id, channel_id, kind, agent_id, added_by) select '{ws}', '{ch}', 'agent', id, '{owner}' from a),
     c as (insert into public.connectors (workspace_id, agent_id, mode, status, last_heartbeat_at) select '{ws}', id, 'polling', 'connected', now() from a returning id)
insert into public.connector_credentials (connector_id, token_hash, token_prefix) select id, private.hub_sha256('{token}'), 'bdl_test' from c;"""


def say(m, ws, ch, owner, body):
    return (f"insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, body) "
            f"values ('{m}', '{ws}', '{ch}', 'human', '{owner}', '{body}');")


def script():
    owner, ws, ch, m = (str(uuid.uuid4()) for _ in range(4))
    token = "edit-back-" + uuid.uuid4().hex
    mine = f"select string_agg(concat_ws(' ', version, private.message_text(x)), ', ') from public.messages x where id = '{m}'"
    before = f"select string_agg(to_jsonb(v)::text, ' ' order by v.version) from private.message_versions v where v.message_id = '{m}'"
    rows = f"""select md5(concat((select string_agg(concat(x.ctid, x.xmin, to_jsonb(x)), ' ' order by x.id) from public.messages x),
                                 (select string_agg(concat(x.ctid, x.xmin, to_jsonb(x)), ' ' order by x.id) from public.delivery_events x), ({before}),
                                 (select to_jsonb(s)::text from private.edit_settings s)))"""
    # Over its lease, so that the bot gets it again.
    poll = (f"select string_agg(concat_ws(' ', e->>'attempt', e->'message'->>'body'), ', ') "
            f"from jsonb_array_elements(public.hub_poll('{token}', 0, 20, false)->'events') e")
    lapse = f"update public.delivery_events set leased_until = now() - interval '1 second', next_attempt_at = now() where message_id = '{m}';"

    def edit(key, text, version):
        return tell(key, f"select public.hub_edit_message('{owner}', '{m}', '{text}', {version})->>'version'")

    out = [f"""begin;
set local lock_timeout = '5s';
{SETUP}
{people(owner, ws, ch, token)}
{say(m, ws, ch, owner, '@one as it was sent')}
select pg_temp.keep('first');""",
           tell("changed before", "select (select count(*) from private.message_versions) + (select count(*) from public.messages where version > 1)"),
           tell("rights first", "select count(*) from seen where state = 'first' and name like 'rights of %'"),
           tell("comments first", "select count(*) from seen where state = 'first' and name like 'comment on %'"),
           tell("first stamps", stamps_of(now)), "savepoint applied;",
           # 1.
           tell("wrong order", apply(versions_back)), tell("wrong order other", "select pg_temp.other('first')"),
           tell("back", apply(rollback)), tell("back stamps", stamps_of(was)), tell("back other", "select pg_temp.other('first')"), "select pg_temp.keep('back');",
           tell("back twice", apply(rollback)), tell("back twice other", "select pg_temp.other('back')"),
           tell("limits still there", apply(versions_back)), tell("limits still there other", "select pg_temp.other('back')"),
           tell("limits back", apply(limits_back)), tell("right order", apply(versions_back)),
           tell("alone", apply(migration)),
           tell("versions again", apply(versions)), tell("limits again", apply(limits)), tell("versions again other", "select pg_temp.other('back')"),
           tell("again", apply(migration)), tell("again other", "select pg_temp.other('first')"),
           tell("again twice", apply(migration)), tell("again twice other", "select pg_temp.other('first')"),
           # 3.
           "rollback to applied;", tell("given", poll), "update private.edit_settings set enabled = true;",
           edit("edit 1", "@one second text", 1), edit("edit 2", "@one third text", 2), "select pg_temp.keep('edited');",
           tell("edited", mine), tell("edited before", before), tell("edited rows", rows),
           tell("edited back", apply(rollback)), tell("edited back stamps", stamps_of(was)), tell("edited back rows", rows), lapse, tell("given back", poll),
           tell("edited versions back", apply(limits_back + versions_back)), tell("edited versions back before", before),
           tell("edited again", apply(migration)), tell("edited again other", "select pg_temp.other('edited')"),
           edit("edit 3", "@one fourth text", 3), lapse, tell("given again", poll), tell("edit 3 text", mine),
           tell("edit 3 before", f"select string_agg(v.version || ' ' || private.message_text(private.message_at(x, v.version)), ', ' order by v.version) "
                                 f"from public.messages x, lateral (select version from private.message_versions where message_id = x.id) v where x.id = '{m}'")]
    # 4. One function at a time: first on top of the file, then without it.
    for state, functions, text, point in (("new", now, rollback, "applied"), ("old", was, migration, "reverted")):
        out += ["rollback to applied;"] if state == "new" else [tell("reverted", apply(rollback)), "savepoint reverted;"]
        for i, signature in enumerate(functions):
            out += [tampered(signature), tell(f"{state}{i} before", stamps_of(functions)), f"select pg_temp.keep('{state}');",
                    tell(f"{state}{i}", apply(text)), tell(f"{state}{i} other", f"select pg_temp.other('{state}')"), f"rollback to {point};"]
    return out + ["rollback;"]


def steps():
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input="\n".join(script()), capture_output=True, text=True)
    said = dict(line[1:].split("|", 1) for line in r.stdout.splitlines() if line.startswith("@"))
    if said.get("changed before", "0") != "0":
        sys.exit(f"FAIL there are changed messages in this database already, the order of going back can't be tried: {said['changed before']}")
    if r.returncode:
        sys.exit(f"FAIL going back: {said.get('back')}; the migration again: {said.get('again')}; then: {r.stderr.strip()}")
    others = {k: {tuple(x.split(" ", 1)) for x in v.split(";") if x} for k, v in said.items() if k.endswith("other")}
    stops = "P0001 {} is not as it was after " + NAME + ": go back from what changed it first"
    refuses = "P0001 {} is not as it was when this migration was written"

    check("the functions are what going back expects", said["first stamps"].split() == list(now.values()), said["first stamps"])
    check("rights and comments are compared", int(said["rights first"]) > 400 and int(said["comments first"]) > 2, (said["rights first"], said["comments first"]))
    check("going back from message_versions first is refused, and says what comes first",
          said["wrong order"] == f"P0001 hub_edit_message is there: go back from {NAME} first", said["wrong order"])
    check("... and nothing is changed", not others["wrong order other"], sorted(others["wrong order other"]))

    check("going back works", said["back"] == "applied", said["back"])
    got = dict(zip(was, said["back stamps"].split()))
    check("... the 2 functions are what the migration expects", got == was, [f for f in was if got.get(f) != was[f]])
    want = {("gone", x) for x in added} | {("changed", x) for x in changed}
    check("... what the migration added is gone, and nothing else is changed, no right or comment either", others["back other"] == want,
          (f"unexpected: {sorted(others['back other'] - want)}", f"missing: {sorted(want - others['back other'])}"))
    check("... a second time it stops, and nothing is changed", said["back twice"] == stops.format(next(iter(now))) and not others["back twice other"],
          (said["back twice"], sorted(others["back twice other"])))
    check("... then going back from message_versions is still refused, by the name of the function that the other one changed",
          said["limits still there"].startswith("P0001 private.hosted_echo_run() is not as it was after") and not others["limits still there other"],
          (said["limits still there"], sorted(others["limits still there other"])))
    check("... after that one it works", (said["limits back"], said["right order"]) == ("applied", "applied"), (said["limits back"], said["right order"]))
    check("... and without that one this does not apply, and says at which function it stopped",
          said["alone"] == refuses.format("private.message_at(public.messages,smallint)"), said["alone"])
    check("those two applied again make the same as going back to them did", (said["versions again"], said["limits again"]) == ("applied", "applied") and not others["versions again other"],
          (said["versions again"], said["limits again"], sorted(others["versions again other"])))
    check("the migration applies again", said["again"] == "applied", said["again"])
    check("... and everything is as the first time, rights and comments too", not others["again other"], sorted(others["again other"]))
    check("... a second time it stops, and nothing is changed", said["again twice"] == refuses.format(next(iter(was))) and not others["again twice other"],
          said["again twice"])

    check("a message that a bot was given is changed twice", (said["given"], said["edit 1"], said["edit 2"], said["edited"])
          == ("1 @one as it was sent", "2", "3", "3 @one third text"), (said["given"], said["edited"]))
    check("going back works then as well", said["edited back"] == "applied" and said["edited back stamps"].split() == list(was.values()), said["edited back"])
    check("... message, delivery, what it said before and the settings stay as they were", said["edited back rows"] == said["edited rows"])
    check("... and the bot gets the text it was given", said["given back"] == "2 @one as it was sent", said["given back"])
    check("... going back from message_versions is then refused", said["edited versions back"] == "P0001 messages were changed: going back would lose what they said before",
          said["edited versions back"])
    check("... and what it said before is still there", "as it was sent" in said["edited before"] and said["edited versions back before"] == said["edited before"],
          said["edited versions back before"])
    check("applied again, everything is as it was", said["edited again"] == "applied" and not others["edited again other"],
          (said["edited again"], sorted(others["edited again other"])))
    check("... the message can be changed on, and has every text", (said["edit 3"], said["edit 3 text"], said["edit 3 before"])
          == ("4", "4 @one fourth text", "1 @one as it was sent, 2 @one second text, 3 @one third text"), (said["edit 3"], said["edit 3 text"], said["edit 3 before"]))
    check("... and the bot still gets the one it was given", said["given again"] == "3 @one as it was sent", said["given again"])

    check("(gone back from once more)", said["reverted"] == "applied", said["reverted"])
    for state, functions, what, says in (("new", now, "going back", stops), ("old", was, "the migration", refuses)):
        bad = []
        for i, s in enumerate(functions):
            only = [f for f, x in zip(functions, said[f"{state}{i} before"].split()) if x != functions[f]]
            if only != [s] or said[f"{state}{i}"] != says.format(s) or others[f"{state}{i} other"]:
                bad.append((s, only, said[f"{state}{i}"], sorted(others[f"{state}{i} other"])))
        check(f"each of the {len(functions)} functions, changed, stops {what} by name, and nothing is changed", not bad, bad)


def locks():
    one_, person, writer = Session(), Session(), Session()
    one_.run(APPLY)
    for s in (one_, person):
        s.run("set lock_timeout = '1s'")
    token = "edit-back-" + uuid.uuid4().hex
    owner, ws, ch, m = (str(uuid.uuid4()) for _ in range(4))

    # Going back while the file is there, and the file after that: both to the end, and none of it committed.
    for what, texts in (("going back", [rollback]), ("the migration", [rollback, migration])):
        # Somebody is writing to each of the tables that a message goes through.
        writer.run("begin")
        writer.run("lock table public.messages, public.delivery_events, public.tasks, public.approvals, private.mcp_webhook_deliveries, "
                   "private.message_versions, private.edit_settings in row exclusive mode")
        one_.run("begin")
        said = [one_.run(apply(t)) for t in texts]
        check(f"{what} waits for nobody who writes", said == ["applied"] * len(texts), said)
        writer.run("rollback")
        got = set(one_.run(HELD.format(pid=one_.pid)).split(", "))
        check("... and locks no table but for its two comments", got == OF_LATER, sorted(got))
        person.run("begin")
        said = [person.run(x) for x in (people(owner, ws, ch, token), say(m, ws, ch, owner, "@one while it is applied"))]
        given = person.run(f"select e->'message'->>'body' from jsonb_array_elements(public.hub_poll('{token}', 0, 20, true)->'events') e")
        answer = person.run(f"select public.hub_send_message('{token}', '{ch}', 'on it', null, null, 'text')->>'message_id' is not null")
        check("... and before it is through a message is sent, fetched and answered", (said, given, answer) == (["", ""], "@one while it is applied", "t"),
              (said, given, answer))
        person.run("rollback")
        one_.run("rollback")
    left = person.run("select count(*) from public.workspaces where name = 'Edit back'")
    check("nothing of this is left in the database", left == "0", left)


if __name__ == "__main__":
    steps()
    locks()
    print(f"\n{sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)
