"""Changing a message over HTTP on a local Supabase stack (`supabase start`): POST /owner/messages/:id/edit, every way it
can say no, message_edits and message_versions as the page asks them, and which text a bot gets that fetches a message
before or after it was changed.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> SUPABASE_JWT_SECRET=<JWT secret> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_edit_message.py

Changing messages is off (private.edit_settings): this switches it on for the whole database while it runs, and puts the
row back as it was, so run it alone. Its workspace goes at the end, as message_versions_migration.py needs a database
without changed messages; its throwaway users stay. Never point it at the hosted project. Needs Docker, for the log of the
functions. Standard library only.
"""
import base64
import hashlib
import hmac
import json
import os
import shlex
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results

PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))
JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "super-secret-jwt-token-with-at-least-32-characters-long")
MARK = "only-in-a-message-" + os.urandom(6).hex()  # in every text here, and in nothing else
NOBODY = "00000000-0000-4000-8000-000000000000"
made = []  # the workspace with the changed messages


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def when(text):
    return datetime.fromisoformat(text)


def main():
    project = next((x for x in PSQL if x.startswith("supabase_db_")), "").removeprefix("supabase_db_")
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or not project:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    began = datetime.now(timezone.utc).isoformat()

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user, headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        st, r = call("POST", BASE + "/auth/v1/signup", {"email": f"edit-{name}-{int(time.time())}-{os.getpid()}@example.test",
                                                        "password": "edit-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return r["access_token"], r["user"]["id"]

    def through_client(token):
        """The same person through an AI assistant they allowed."""
        def part(b):
            return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
        mine = token.split(".")[1]
        claims = {**json.loads(base64.urlsafe_b64decode(mine + "=" * (-len(mine) % 4))), "client_id": str(uuid.uuid4())}
        head = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps(claims).encode())
        return head + "." + part(hmac.new(JWT_SECRET.encode(), head.encode(), hashlib.sha256).digest())

    owner, owner_id = person("owner")
    member, member_id = person("member")
    beside, beside_id = person("beside")
    outsider, _ = person("outsider")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    made.append(ws)
    call("POST", API + "/owner/bootstrap", {}, outsider)

    def channel(name):
        st, r = rest("POST", "channels", {"workspace_id": ws, "name": name, "visibility": "private", "created_by": owner_id}, owner)
        assert st == 201, (st, r)
        return r[0]["id"]

    ch, other, old, locked = (channel(n) for n in ("plans", "other", "old", "locked"))
    join(owner, ws, member, member_id, channel_ids=[ch])
    join(owner, ws, beside, beside_id, channel_ids=[other])

    def bot(handle):
        st, r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [ch]}, owner)
        assert st == 200, (st, r)
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    (early, early_id), (late, late_id) = bot("early"), bot("late")

    def say(text, where=ch, token=owner, uid=owner_id, **more):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": where, "sender_kind": "human", "sender_user_id": uid,
                                          "body": f"{text} {MARK}", "idempotency_key": os.urandom(8).hex(), **more}, token)
        assert st == 201, (st, r)
        return r[0]["id"]

    def stored(message):
        """All there is of it: nothing that was refused may leave anything."""
        return sql(f"select to_jsonb(m) || jsonb_build_object('before', (select count(*) from private.message_versions v where v.message_id = m.id)) "
                   f"from public.messages m where m.id = '{message}'")

    def change(message, body, token=owner):
        return call("POST", f"{API}/owner/messages/{message}/edit", body, token)

    def edit(message, text, version, token=owner):
        return change(message, {"text": f"{text} {MARK}", "version": version}, token)

    def refused(name, message, body, status, error, reason, begins, token=owner):
        before = stored(message) if message != "x" else None
        st, r = change(message, body, token)
        got = (st, r.get("error"), r.get("reason"), r.get("message", "").startswith(begins))
        check(f"{name}: {status} {reason}", got == (status, error, reason, True), (st, r))
        check("... and nothing is changed", before == (stored(message) if message != "x" else None))

    def no(name, message, status, error, reason, token=owner, version=1, begins=None):
        refused(name, message, {"text": f"changed {MARK}", "version": version}, status, error, reason, begins or f"{reason}: ", token)

    def poll(token, cursor=0):
        st, r = call("GET", f"{API}/v1/events?cursor={cursor}&wait=0", None, token)
        assert st == 200, (st, r)
        return r

    def texts(r):
        return {e["message"]["id"]: e["message"]["body"] for e in r["events"]}

    def edits(token, *messages):
        st, r = rest("POST", "rpc/message_edits", {"p_message_ids": messages}, token)
        return st, {x.pop("message_id"): x for x in r} if st == 200 else r

    def versions(token, message):
        return rest("POST", "rpc/message_versions", {"p_message_id": message}, token)

    # Off
    m = say("@early @late as it was sent")
    sent_at = rest("GET", f"messages?id=eq.{m}&select=created_at", None, owner)[1][0]["created_at"]
    check("a hub where nobody switched it on", sql("select enabled from private.edit_settings") == "f")
    no("changing messages is off", m, 409, "conflict", "edit_off")
    check("the page is told so", edits(owner, m) == (200, {m: {"version": 1, "edited_at": None, "blocked": "edit_off", "until": None, "bots": []}}), edits(owner, m))

    sql("update private.edit_settings set enabled = true")

    # What bots get
    first = poll(early)
    check("a bot fetches the message before it is changed", texts(first) == {m: f"@early @late as it was sent {MARK}"}, first)
    st, r = edit(m, f"@late <@{member_id}> changed", 1)
    member_name = sql(f"select '@' || replace(coalesce(display_name, role::text), '@', '＠') from public.workspace_members where workspace_id = '{ws}' and user_id = '{member_id}'")
    now_says = f"@late {member_name} changed {MARK}"
    check("who wrote it changes it: the answer is the version and the time, and no more",
          st == 200 and set(r) == {"version", "edited_at"} and r["version"] == 2 and when(r["edited_at"]) > when(sent_at), (st, r))
    changed = r
    row = rest("GET", f"messages?id=eq.{m}&select=version,edited_at,created_at", None, member)[1]
    check("the others read the same version and time", [(x["version"], when(x["edited_at"]), x["created_at"]) for x in row]
          == [(2, when(changed["edited_at"]), sent_at)], row)
    check("the same call again is answered the same, and makes no other version",
          edit(m, f"@late <@{member_id}> changed", 1) == (200, changed) and versions(owner, m)[1][-1]["version"] == 2, versions(owner, m))
    sql(f"update public.delivery_events set leased_until = now(), next_attempt_at = now() where message_id = '{m}' and agent_id = '{early_id}'")
    again = poll(early, first["next_cursor"])
    check("the bot that had it is handed the text it had, when it gets it again",
          texts(again) == texts(first) and again["events"][0]["attempt"] == 2 and again["events"][0]["event_id"] == first["events"][0]["event_id"], again)
    after = poll(late)
    check("a bot that fetches it only now gets the new text", texts(after) == {m: now_says}, after)
    # early is named again and late is new in this one: neither is a reason to wake a bot.
    plain = say("for nobody")
    st, r = edit(plain, "@early @late for you now", 1)
    check("a bot that is named only in the changed text is not woken", (st, r.get("version")) == (200, 2)
          and poll(early, again["next_cursor"])["events"] + poll(late, after["next_cursor"])["events"] == []
          and sql(f"select count(*) from public.delivery_events where message_id = '{plain}'") == "0", (st, r))

    # What the page asks the database
    st, r = edits(owner, m, plain, NOBODY)
    mine = r.get(m, {}) if st == 200 else {}
    check("the page reads which text each bot was given, and until when the message can be changed", st == 200 and set(r) == {m, plain}
          and mine["version"] == 2 and when(mine["edited_at"]) == when(changed["edited_at"]) and mine["blocked"] is None
          and when(mine["until"]) == when(sent_at) + timedelta(hours=24)
          and {x["agent_id"]: x["version"] for x in mine["bots"]} == {early_id: 1, late_id: 2} and r[plain]["bots"] == [], (st, r))
    st, r = edits(member, m)
    check("another member reads the same, and that it is not theirs", st == 200 and r[m]["blocked"] == "edit_not_yours" and r[m]["until"] is None
          and r[m]["bots"] == mine.get("bots"), (st, r))
    for name, token in (("who wrote it", owner), ("another member", member)):
        st, r = versions(token, m)
        check(f"{name} reads every text it had", st == 200 and [(x["version"], x["body"], when(x["written_at"])) for x in r]
              == [(1, f"@early @late as it was sent {MARK}", when(sent_at)), (2, now_says, when(changed["edited_at"]))], (st, r))
    for name, token in (("a member who is not in the channel", beside), ("someone of another workspace", outsider)):
        check(f"{name} reads nothing about it", edits(token, m, plain) == (200, {}), edits(token, m, plain))
        st, r = versions(token, m)
        check("... and no text of it", st >= 400 and r.get("code") == "P0002" and r.get("message") == "message not found" and MARK not in json.dumps(r), (st, r))
        check("... as of one that is not there", (st, r) == versions(token, NOBODY), versions(token, NOBODY))
    assistant = through_client(owner)
    for name, token in (("nobody", None), ("a bot", early), ("an AI assistant", assistant)):
        for what, (st, r) in (("message_edits", edits(token, m)), ("message_versions", versions(token, m))):
            check(f"{name} gets no answer from {what}", st in (401, 403) and MARK not in json.dumps(r), (st, r))

    # Past the api
    was = stored(m)
    for fields in ({"body": f"past the hub {MARK}"}, {"version": 5}, {"edited_at": None}, {"mentioned_people": []}):
        st, r = rest("PATCH", f"messages?id=eq.{m}", fields, owner)
        check(f"who wrote it can't write {next(iter(fields))} into the table", st == 403 and r.get("code") == "42501", (st, r))
    st, r = rest("POST", "rpc/hub_edit_message", {"p_user_id": owner_id, "p_message_id": m, "p_text": f"past the api {MARK}", "p_version": 2}, owner)
    check("... nor call the function without the api", st == 403 and r.get("code") == "42501", (st, r))
    check("... and nothing is changed", stored(m) == was)

    # What is asked for
    for name, body, begins in (
        ("no text", {"version": 2}, "text must be text"), ("a text that is null", {"text": None, "version": 2}, "text must be text"),
        ("a text that is a number", {"text": 5, "version": 2}, "text must be text"), ("a text that is a list", {"text": ["x"], "version": 2}, "text must be text"),
        ("no version", {"text": "x"}, "version must be"), ("a version that is null", {"text": "x", "version": None}, "version must be"),
        ("a version that is a text", {"text": "x", "version": "2"}, "version must be"), ("half a version", {"text": "x", "version": 2.5}, "version must be"),
    ):
        refused(name, m, body, 400, "bad_request", "bad_value", begins)
    refused("an id that is none", "x", {"text": "x", "version": 2}, 400, "bad_request", "bad_value", "message id must be an id")
    check("a body that is no object: 400", change(m, ["x"])[0] == 400)
    check("looking at the address changes nothing: 404", call("GET", f"{API}/owner/messages/{m}/edit", None, owner)[0] == 404)
    for name, version in (("a version that no message can have", 32768), ("a version larger than any number of Postgres", 1e30), ("version 0", 0)):
        refused(name, m, {"text": f"x {MARK}", "version": version}, 400, "bad_request", "bad_value", "version must be a whole number from 1")
    # Postgres would say no as well, with the text in its log.
    for name, broken in (("a zero character", "\0"), ("half of a pair", "\ud800")):
        refused(f"a text with {name}", m, {"text": f"x {MARK} {broken}", "version": 2}, 400, "bad_request", "bad_value", "text must be text")
    refused("nothing but spaces", m, {"text": " \n\t", "version": 2}, 400, "bad_request", "edit_empty", "edit_empty: ")
    refused("32,001 characters", m, {"text": MARK + "字" * (32001 - len(MARK)), "version": 2}, 400, "bad_request", "edit_long", "edit_long: ")

    # Who
    no("nobody is signed in", m, 401, "unauthorized", "sign_in", None, 2, "missing bearer token")
    no("a bot's token", m, 401, "unauthorized", "sign_in", early, 2, "sign in again")
    no("an AI assistant signed in as who wrote it", m, 403, "forbidden", "person_only", assistant, 2, "OAuth clients cannot ")
    no("another member", m, 403, "forbidden", "edit_not_yours", member, 2)
    theirs = say("a member's", token=member, uid=member_id)
    no("the owner of the workspace, a member's message", theirs, 403, "forbidden", "edit_not_yours")
    st, r = call("POST", API + "/v1/messages", {"channel_id": ch, "body": f"a bot's {MARK}"}, early)
    assert st == 200, (st, r)
    no("the owner of the bot, its message", r["message_id"], 403, "forbidden", "edit_not_yours")
    no("a member who is not in the channel", m, 404, "not_found", "message_gone", beside, 2, "message not found")
    no("someone of another workspace", m, 404, "not_found", "message_gone", outsider, 2, "message not found")
    no("a message that is not there", NOBODY, 404, "not_found", "message_gone", begins="message not found")

    # Which
    no("changed meanwhile", m, 409, "conflict", "edit_conflict", version=1)
    no("a version that was never there", m, 409, "conflict", "edit_conflict", version=3)
    task = say("to do")
    st, r = call("POST", API + "/owner/tasks", {"message_id": task, "title": "to do"}, owner)
    assert st == 200, (st, r)
    no("a message that is a task", task, 409, "conflict", "edit_task")
    no("one that was sent as a task", say("@early do it", type="task_request"), 409, "conflict", "edit_kind")
    asked = say("@late delete it")
    event = next(e for e in poll(late, after["next_cursor"])["events"] if e["message"]["id"] == asked)
    st, r = call("POST", API + "/v1/approvals", {"channel_id": ch, "text": "Delete it", "reply_to_event_id": event["event_id"]}, late)
    assert st == 200, (st, r)
    no("a message that a request for approval rests on", asked, 409, "conflict", "edit_approval")
    st, r = edits(owner, task, asked)
    check("the page reads the same reasons", st == 200 and [r[x]["blocked"] for x in (task, asked)] == ["edit_task", "edit_approval"], (st, r))
    yesterday = say("yesterday")
    sql(f"update public.messages set created_at = now() - interval '24 hours' where id = '{yesterday}'; "
        "update private.edit_settings set since = since - interval '2 days'")
    no("a day later", yesterday, 409, "conflict", "edit_late")
    sql(f"update public.messages set created_at = now() - interval '23 hours 59 minutes' where id = '{yesterday}'")
    st, r = edit(yesterday, "just in time", 1)
    check("a minute before that it can still be changed", (st, r.get("version")) == (200, 2), (st, r))

    # Where
    sealed = say("in a channel that is locked later", locked)
    sql(f"begin; set local session_replication_role = replica; update public.channels set e2e = true where id = '{locked}'; commit")
    no("a 🔒 channel", sealed, 409, "conflict", "edit_e2e")
    archived = say("in a channel that is archived later", old)
    st, r = call("POST", f"{API}/owner/channels/{old}/archive", {"archived": True}, owner)
    assert st == 200, (st, r)
    no("an archived channel", archived, 409, "conflict", "channel_archived")
    sql(f"update public.channel_members set permission = 'read' where channel_id = '{ch}' and user_id = '{member_id}'")
    no("who may only read in the channel by now", theirs, 403, "forbidden", "cannot_post", member, begins="permission_denied: ")
    sql(f"update public.channel_members set permission = 'post' where channel_id = '{ch}' and user_id = '{member_id}'")

    # How often: the member has changed nothing yet
    another = say("another of the member's", token=member, uid=member_id)
    got = [edit(theirs, f"change {n}", n, member) for n in range(1, 21)]
    check("20 changes, one after the other", [(s, r.get("version")) for s, r in got] == [(200, n) for n in range(2, 22)], got)
    no("the 21st of the same message", theirs, 409, "conflict", "edit_often", member, 21)
    no("the 21st within a minute, of another one", another, 429, "rate_limited", "edit_rate", member)
    st, r = versions(member, theirs)
    check("every text of it is there", st == 200 and [x["body"] for x in r] == [f"a member's {MARK}"] + [f"change {n} {MARK}" for n in range(1, 21)], (st, r))
    check("another person goes on meanwhile", edit(plain, "once more", 2)[0] == 200)

    # Off again, at once
    sql("update private.edit_settings set enabled = false")
    no("switched off again", plain, 409, "conflict", "edit_off", version=3)
    st, r = versions(member, m)
    check("what it said before can still be read", st == 200 and len(r) == 2, (st, r))

    # The log of the functions
    r = subprocess.run([PSQL[0], "logs", "--since", began, f"supabase_edge_runtime_{project}"], capture_output=True, text=True, check=True)
    log = r.stdout + r.stderr
    check("the log of the functions was read", len(log) > 0)
    check("... and has no text of a message", MARK not in log, [x[:300] for x in log.splitlines() if MARK in x][:3])

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


def switched_back():
    """main(), then the one row of settings as it was and no changed message, whatever happens."""
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        return main()  # says what is missing
    enabled, limit, since = sql("select enabled, time_limit, since from private.edit_settings").split("|")
    try:
        return main()
    finally:
        sql(f"update private.edit_settings set enabled = '{enabled}', time_limit = '{limit}', since = '{since}'")
        for ws in made:
            sql(f"delete from public.workspaces where id = '{ws}'")


if __name__ == "__main__":
    sys.exit(switched_back())
