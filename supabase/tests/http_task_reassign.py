"""End-to-end check of task deadlines and reassignment over HTTP on a local
Supabase stack (`supabase start`): a person or a bot sends a task with a
deadline, the scheduled job marks it overdue, the sender gives it to another
bot, that bot receives it, and the former bot's late result does not count.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_task_reassign.py

Takes up to a minute: it waits for the real job. Leaves its throwaway users in
the scratch database. Never point it at the hosted project. Standard library only.
"""
import os
import sys
import time
from datetime import datetime, timedelta, timezone

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user,
                    headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"task-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "task-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def bot(handle):
        r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def events(tok):
        return call("GET", API + "/v1/events?cursor=0&wait=0", None, tok)[1]["events"]

    def soon(seconds):
        return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()

    def assignment(msg, agent):
        rows = rest("GET", f"task_assignments?message_id=eq.{msg}&agent_id=eq.{agent}", None, owner)[1]
        return rows[0] if isinstance(rows, list) and rows else {}

    def reassign(user, assignment_id, body):
        return call("POST", f"{API}/owner/tasks/{assignment_id}/reassign", body, user)

    owner, _ = person("owner")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    member, member_id = person("member")
    other, other_id = person("other")
    outsider, _ = person("outsider")
    call("POST", API + "/owner/bootstrap", {}, outsider)
    for tok, uid in ((member, member_id), (other, other_id)):
        join(owner, ws, tok, uid)
    one, one_id = bot("one")
    two, two_id = bot("two")
    for agent_id in (one_id, two_id):   # members give them tasks
        st, r = call("POST", f"{API}/owner/agents/{agent_id}/audience", {"audience": "members"}, owner)
        assert st == 200, (st, r)

    # A member's task that nobody answers, and one answered in time.
    def task(body, due=None):
        row = {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": member_id,
               "type": "task_request", "body": body}
        if due:
            row["task_due_at"] = due
        return rest("POST", "messages", row, member)

    st, r = task("@one summarise", soon(3))
    check("a person sends a task with a deadline", st == 201 and r[0]["task_due_at"], (st, r))
    late_task = r[0]["id"]
    ev_one = events(one)[0]["event_id"]
    answered = task("@one quick", soon(3))[1][0]["id"]
    ev_quick = next(e["event_id"] for e in events(one) if e["message"]["id"] == answered)
    call("POST", API + "/v1/messages", {"reply_to_event_id": ev_quick, "body": "done"}, one)
    st, r = task("@one too late", soon(-60))
    check("a deadline in the past is refused", st == 400, (st, r))

    st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "@two from a bot", "type": "task_request",
                                                "due_at": soon(7200)}, one)
    check("a bot sends a task with a deadline", st == 200 and r.get("task_due_at")
          and assignment(r["message_id"], two_id).get("due_at") == r["task_due_at"], (st, r))
    for why, extra in (("is not a time", {"due_at": "tomorrow", "type": "task_request"}),
                       ("has no time zone", {"due_at": "2099-01-01T00:00:00", "type": "task_request"}),
                       ("is on plain text", {"due_at": soon(7200)})):
        st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "x", **extra}, one)
        check(f"a due_at that {why} gets 400", st == 400, (st, r))

    deadline = time.time() + 75
    while assignment(late_task, one_id).get("state") == "open" and time.time() < deadline:
        time.sleep(2)
    a = assignment(late_task, one_id)
    check("the scheduled job marks the overdue task", a.get("state") == "timeout", a)
    check("the task answered in time stays done", assignment(answered, one_id).get("state") == "done")
    log = rest("GET", f"message_state_log?message_id=eq.{late_task}&reason_code=eq.task_overdue&select=state,detail", None, owner)[1]
    check("the status chain says so", isinstance(log, list) and len(log) == 1 and log[0]["detail"]["agent_id"] == one_id, log)

    for who, user in (("another member", other), ("another workspace's owner", outsider)):
        st, r = reassign(user, a.get("id", 0), {"agent_id": two_id})
        check(f"{who} cannot reassign it (403)", st == 403, (st, r))
    st, r = reassign(one, a.get("id", 0), {"agent_id": two_id})
    check("a bot's token cannot reassign (401)", st == 401, (st, r))
    st, r = reassign(member, a.get("id", 0), {"agent_id": "two"})
    check("a bad agent_id gets 400", st == 400, (st, r))
    st, r = reassign(member, 10 ** 15, {"agent_id": two_id})
    check("an unknown task gets 404", st == 404, (st, r))
    check("nothing reached the other bot yet", not any(e["message"]["id"] == late_task for e in events(two)))
    st, r = reassign(member, a.get("id", 0), {"agent_id": two_id, "due_at": soon(600)})
    check("the sender reassigns it", st == 200 and r["agent_id"] == two_id, (st, r))
    st, r = reassign(owner, a.get("id", 0), {"agent_id": two_id})
    check("a second time gets 409", st == 409, (st, r))

    got = [e for e in events(two) if e["message"]["id"] == late_task]
    check("the new bot receives the task", len(got) == 1 and got[0]["message"]["body"].endswith("@one summarise")
          and "＠one" in got[0]["message"]["body"] and got[0]["message"]["type"] == "task_request", got)
    st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": ev_one, "body": "my late result"}, one)
    late = r.get("message_id")
    old, new = assignment(late_task, one_id), assignment(late_task, two_id)
    check("the former bot's late result is kept but not used", st == 200 and late and old.get("state") == "reassigned"
          and old.get("result_message_id") == late and new.get("state") == "open", (st, old, new))
    if got:
        st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": got[0]["event_id"], "body": "the result"}, two)
    new = assignment(late_task, two_id)
    check("the new bot's result counts", new.get("state") == "done" and new.get("result_message_id") == r.get("message_id"), new)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
