"""End-to-end check of tasks over HTTP on a local Supabase stack (`supabase start`): a person makes a message
a task, bots claim it, only one gets it, it says how it stands, and only a person ends it. The rules themselves
are checked in tasks.sql; this is about the routes, who may call them, and what they answer.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_tasks.py

Leaves its throwaway users in the scratch database. Never point it at the hosted project. Standard library only.
"""
import os
import json
import sys
import threading
import time
import uuid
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
        email = f"tasks-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "tasks-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def bot(handle, channels):
        r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": channels}, owner)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def say(body, user=None, user_id=None):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human",
                                         "sender_user_id": user_id or owner_id, "body": body}, user or owner)[1][0]["id"]

    def post(path, body, user=None):
        return call("POST", API + path, body, user or owner)

    def add(body="look into it", **more):
        st, r = post("/owner/tasks", {"message_id": say(body), "title": body, **more})
        assert st == 200, (st, r)
        return r

    def report(tok, task, body):
        return call("POST", f"{API}/v1/tasks/{task}/report", body, tok)

    def claim(tok, task):
        return call("POST", f"{API}/v1/tasks/{task}/claim", {}, tok)

    def listed(tok, query=""):
        st, r = call("GET", API + "/v1/tasks" + query, None, tok)
        rows = r.get("tasks", []) if isinstance(r, dict) else r
        return st, {t["task_id"]: t for t in rows} if st == 200 else r

    def says(answer, status, code):
        return answer[0] == status and str((answer[1] or {}).get("message", "")).startswith(code + ":")

    owner, owner_id = person("owner")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    side = rest("POST", "channels", {"workspace_id": ws, "name": "side", "created_by": owner_id}, owner)[1][0]["id"]
    member, member_id = person("member")
    outsider, _ = person("outsider")
    post("/owner/bootstrap", {}, outsider)
    join(owner, ws, member, member_id)
    one, one_id = bot("one", [gen])
    two, two_id = bot("two", [gen])
    far, _ = bot("far", [side])

    # 1. A message becomes a task, once, in a goal.
    st, goal = post("/owner/goals", {"channel_id": gen, "name": "Launch"})
    check("a new goal", st == 200 and goal.get("goal_id") and goal.get("name") == "Launch", (st, goal))
    st, r = post("/owner/goals", {"channel_id": gen, "goal_id": goal["goal_id"], "name": "Launch day"})
    check("another name for it", st == 200 and r.get("goal_id") == goal["goal_id"] and r.get("name") == "Launch day", (st, r))
    msg = say("write the page")
    st, t = post("/owner/tasks", {"message_id": msg, "title": "Write the page", "goal_id": goal["goal_id"]})
    check("a message becomes a task", st == 200 and t.get("state") == "open" and t.get("source_message_id") == msg
          and t.get("title") == "Write the page" and t.get("goal_id") == goal["goal_id"], (st, t))
    task = t["task_id"]
    st, r = post("/owner/tasks", {"message_id": msg, "title": "Another title"})
    check("a second time gives the same one", st == 200 and r.get("task_id") == task and r.get("title") == "Write the page"
          and r.get("duplicate") is True, (st, r))
    st, r = post(f"/owner/tasks/{task}/edit", {"title": "Write the new page"})
    check("another title leaves its goal", st == 200 and r.get("title") == "Write the new page" and r.get("goal_id") == goal["goal_id"], (st, r))
    st, r = post(f"/owner/tasks/{task}/edit", {"goal_id": None})
    check("goal_id null takes it out of its goal, and leaves the title", st == 200 and r.get("goal_id") is None
          and r.get("title") == "Write the new page", (st, r))

    # 2. Bots see it, and one gets it.
    st, r = listed(one)
    check("a bot sees a task nobody has", st == 200 and r.get(task, {}).get("state") == "open", (st, r))
    st, r = listed(one, f"?channel_id={gen}")
    check("... by channel too", st == 200 and task in r, (st, r))
    st, r = listed(far)
    check("a bot outside the channel does not", st == 200 and task not in r, (st, r))
    st, r = claim(far, task)
    check("... and cannot claim it", st in (403, 404, 409), (st, r))
    gate, out = threading.Barrier(2), {}

    def go(name, tok):
        gate.wait()
        out[name] = claim(tok, task)
    threads = [threading.Thread(target=go, args=a) for a in (("one", one), ("two", two))]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    won = [n for n in out if out[n][0] == 200]
    check("two bots at once: one gets it", len(won) == 1, out)
    first = won[0] if won else "one"
    late = "two" if first == "one" else "one"
    tok = {"one": one, "two": two}
    check("the later one is told who has it", says(out[late], 409, "task_taken") and out[late][1].get("error") == "conflict"
          and out[late][1].get("handle") == first, out[late])
    check("it is the bot's, with a deadline", out[first][1].get("state") == "doing" and out[first][1].get("agent_handle") == first
          and out[first][1].get("claimed_until"), out[first])
    st, r = listed(tok[late])
    check("the other bot no longer sees it", st == 200 and task not in r, (st, r))
    st, r = listed(tok[first])
    check("the one that has it does", st == 200 and task in r, (st, r))

    # 3. How it stands.
    a = report(tok[late], task, {"state": "progress", "text": "me too"})
    check("a bot that does not have it cannot report (task_not_yours)", a[0] in (403, 409) and says(a, a[0], "task_not_yours"), a)
    st, r = report(tok[first], task, {"state": "progress", "text": "half way"})
    check("progress: still doing", st == 200 and r.get("state") == "doing", (st, r))
    st, r = report(tok[first], task, {"state": "blocked", "waiting_on": owner_id})
    check("blocked without a reason gets 400", st == 400, (st, r))
    st, r = report(tok[first], task, {"state": "blocked", "text": "needs the logo", "waiting_on": owner_id})
    check("blocked: why, and whom it waits for", st == 200 and r.get("state") == "blocked" and r.get("reason") == "needs the logo"
          and r.get("waiting_user_id") == owner_id, (st, r))
    st, r = report(tok[first], task, {"state": "done", "text": "finished"})
    check("a bot cannot say done", st == 400, (st, r))
    st, r = report(tok[first], task, {"state": "review", "text": "it is there"})
    check("handed in: a person looks at it", st == 200 and r.get("state") == "review" and r.get("handed_in") == "result", (st, r))

    extra = add("words cost")["task_id"]
    claim(tok[late], extra)
    rest("PATCH", f"channels?id=eq.{gen}", {"daily_message_budget": 1}, owner)
    call("POST", API + "/v1/messages", {"channel_id": gen, "body": "the one of today", "idempotency_key": str(uuid.uuid4())}, tok[late])
    a = report(tok[late], extra, {"state": "progress", "text": "more words"})
    check("a report's text when the day's messages are used up: 429, as a message", says(a, 429, "budget_exceeded"), a)
    st, r = report(tok[late], extra, {"state": "progress"})
    check("... without text it goes on", st == 200 and r.get("state") == "doing", (st, r))
    rest("PATCH", f"channels?id=eq.{gen}", {"daily_message_budget": None}, owner)
    st, r = post("/owner/tasks/%s/edit" % extra, {"goal_id": goal["goal_id"]})
    check("a person sees the name of its goal", st == 200 and r.get("goal_name") == "Launch day", (st, r))
    st, r = listed(tok[late])
    check("... the bot does not", st == 200 and extra in r and "Launch day" not in json.dumps(r), (st, r))

    # 4. Only a person ends it.
    st, r = post(f"/owner/tasks/{task}/decide", {"decision": "done"}, tok[first])
    check("a bot's token cannot decide (401)", st == 401, (st, r))
    st, r = post(f"/owner/tasks/{task}/decide", {"decision": "done"}, outsider)
    check("nor someone from outside", st in (403, 404), (st, r))
    st, r = post(f"/owner/tasks/{task}/decide", {"decision": "return", "note": "the title is wrong"})
    check("sent back: doing again", st == 200 and r.get("state") == "doing" and r.get("agent_handle") == first, (st, r))
    st, r = post(f"/owner/tasks/{task}/decide", {"decision": "done"})
    check("done", st == 200 and r.get("state") == "done", (st, r))
    a = claim(tok[late], task)
    check("a done task cannot be claimed (task_state)", says(a, 409, "task_state"), a)

    # 5. Given to a bot, and from it to another.
    due = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    t = add("given at once", agent_id=one_id, due_at=due)
    check("made for a bot: doing", t.get("state") == "doing" and t.get("agent_id") == one_id and t.get("claimed_until")
          and abs(datetime.fromisoformat(t["claimed_until"]) - datetime.fromisoformat(due)) < timedelta(seconds=1), t)
    events = call("GET", API + "/v1/events?cursor=0&wait=0", None, one)[1]["events"]
    check("the bot gets a task_request for it", any(e["message"]["id"] == t.get("message_id") and e["message"]["type"] == "task_request"
                                                    for e in events), events)
    st, r = post(f"/owner/tasks/{t['task_id']}/give", {"agent_id": two_id, "note": "please take over"})
    check("given to another bot", st == 200 and r.get("agent_id") == two_id and r.get("state") == "doing", (st, r))

    # 6. A person reads all of it.
    st, r = rest("POST", "rpc/task_list", {"p_workspace_id": ws}, member)
    check("a member sees the channel's tasks", st == 200 and {task, t["task_id"]} <= {x["task_id"] for x in r}, (st, r))
    st, r = rest("POST", "rpc/task_list", {"p_workspace_id": ws}, outsider)
    check("someone from outside none", st in (200, 403) and not (st == 200 and r), (st, r))
    st, r = rest("POST", "rpc/task_history", {"p_task_id": task}, member)
    check("and what happened to each", st == 200 and {"doing", "blocked", "review", "done"} <= {x["to_state"] for x in r}, (st, r))
    st, r = rest("POST", "rpc/waiting_on_me", {"p_workspace_id": ws}, owner)
    check("waiting_on_me answers", st == 200 and r == [], (st, r))

    # A person deletes one, while a bot is at it.
    before = add("to be deleted")
    gone, source = before["task_id"], before["source_message_id"]
    claim(one, gone)
    st, r = post(f"/owner/tasks/{gone}/delete", {}, member)
    check("a member can't delete someone else's task (403)", says((st, r), 403, "task_not_yours"), (st, r))
    st, r = post(f"/owner/tasks/{gone}/delete", {}, outsider)
    check("someone from outside is told there is none (404)", st == 404, (st, r))
    st, r = post(f"/owner/tasks/{gone}/delete", {}, one)
    check("a bot's token cannot delete (401)", st == 401, (st, r))
    st, r = post(f"/owner/tasks/{gone}/delete", {})
    check("deleted", st == 200 and r == {"task_id": gone, "deleted": True}, (st, r))
    st, r = listed(one)
    check("it is off the bot's list", st == 200 and gone not in r, (st, r))
    st, r = rest("POST", "rpc/task_list", {"p_workspace_id": ws}, owner)
    check("... and off the person's", st == 200 and gone not in {x["task_id"] for x in r}, (st, r))
    a = claim(one, gone)
    check("the bot's claim is told that it was deleted", says(a, 404, "task_deleted"), a)
    a = report(one, gone, {"state": "progress", "text": "still at it"})
    check("... and its report", says(a, 404, "task_deleted"), a)
    a = claim(far, gone)
    check("a bot outside the channel only that there is none", a[0] == 404 and "task_deleted" not in json.dumps(a[1]), a)
    st, r = post(f"/owner/tasks/{gone}/delete", {})
    check("a second time: 404", st == 404, (st, r))
    st, r = post("/owner/tasks", {"message_id": source, "title": "to be deleted"})
    check("the message can be added again", st == 200 and r.get("task_id") != gone and r.get("state") == "open" and r.get("duplicate") is False, (st, r))

    # 7. What is refused.
    no = str(uuid.uuid4())
    for name, path, body, user, want in (
        ("a message id that is none", "/owner/tasks", {"message_id": "x", "title": "t"}, owner, 400),
        ("a title that is no text", "/owner/tasks", {"message_id": msg, "title": 5}, owner, 400),
        ("a due_at without a time zone", "/owner/tasks", {"message_id": msg, "title": "t", "due_at": "2099-01-01T00:00:00"}, owner, 400),
        ("a goal id that is none", f"/owner/tasks/{task}/edit", {"goal_id": "x"}, owner, 400),
        ("give without a bot", f"/owner/tasks/{task}/give", {}, owner, 400),
        ("a decision there is not", f"/owner/tasks/{task}/decide", {"decision": "maybe"}, owner, 400),
        ("a goal without a channel", "/owner/goals", {"name": "g"}, owner, 400),
        ("a task id that is none", "/owner/tasks/5/decide", {"decision": "done"}, owner, 400),
        ("a task there is not", f"/owner/tasks/{no}/decide", {"decision": "done"}, owner, 404),
        ("a bot making a task the way a person does", "/owner/tasks", {"message_id": msg, "title": "t"}, one, 401),
    ):
        st, r = post(path, body, user)
        check(f"{name}: {want}", st == want, (st, r))
    st, r = claim(one, "x")
    check("a bot's task id that is none: 400", st == 400, (st, r))
    st, r = listed(one, "?channel_id=x")
    check("a channel id that is none: 400", st == 400, (st, r))
    st, r = report(one, task, {"state": "progress", "waiting_on": 5})
    check("waiting_on that is no text: 400", st == 400, (st, r))
    st, r = claim("bdl_wrong", task)
    check("a wrong token: 401", st == 401, (st, r))
    st, r = claim(owner, task)
    check("a person's sign-in on a bot's route: 401", st == 401, (st, r))
    st, r = post(f"/owner/tasks/{task}/reassign", {"agent_id": two_id})
    check("reassign still takes the number of an assignment only", st == 404, (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
