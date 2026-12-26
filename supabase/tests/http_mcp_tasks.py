"""The task tools of the MCP server on a local Supabase stack: a bot lists, claims, reports and hands in, and the
message that gave it the task ends with that. The rules themselves are checked in tasks.sql, the routes in
http_tasks.py; this is about what a bot over MCP can do and what it is told.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_mcp_tasks.py

Like http_human_only.py, needs `verify_jwt = false` for the `mcp` function. Leaves its throwaway users in the
scratch database. Never point it at the hosted project. Standard library only.
"""
import os
import shlex
import subprocess
import sys
import threading
import time

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user, headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"mcp-tasks-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "mcp-tasks-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def post(path, body, user=None):
        return call("POST", API + path, body, user or owner)

    def channel(name):
        return rest("POST", "channels", {"workspace_id": ws, "name": name, "created_by": owner_id}, owner)[1][0]["id"]

    def bot(handle, channels):
        r = post("/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": channels})[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def tool(token, name, /, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}, token)
        assert st == 200, (st, r)
        r = r["result"]
        return {"error": r["content"][0]["text"]} if r.get("isError") else r["structuredContent"]

    def say(body, where=None, user=None, user_id=None):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": where or gen, "sender_kind": "human",
                                          "sender_user_id": user_id or owner_id, "body": body}, user or owner)
        assert st == 201, (st, r)
        return r[0]["id"]

    def add(body, where=None, user=None, user_id=None, **more):
        st, r = post("/owner/tasks", {"message_id": say(body, where, user, user_id), "title": body, **more}, user)
        assert st == 200, (st, r)
        return r

    def tasks(token, **args):
        return {t["task_id"]: t for t in tool(token, "list_tasks", **args)["tasks"]}

    def state(task):  # as the web page gets it
        t = next(t for t in rest("POST", "rpc/task_list", {"p_workspace_id": ws}, owner)[1] if t["task_id"] == task)
        return t["state"], t["handed_in"]

    def delivery(message, agent):
        return sql(f"select state from public.delivery_events where message_id = '{message}' and agent_id = '{agent}'")

    def replies(message):
        return sql(f"select type || ':' || body from public.messages where reply_to_id = '{message}' and sender_kind = 'agent' order by created_at")

    def late():  # everything open has waited longer than the channel allows; then the sweep of every minute
        sql("alter table public.delivery_events disable trigger user; update public.delivery_events set updated_at = now() - interval '1 day' "
            f"where workspace_id = '{ws}'; alter table public.delivery_events enable trigger user; select public.hub_sweep()")

    owner, owner_id = person("owner")
    ws = post("/owner/bootstrap", {})[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    side = channel("side")
    member, member_id = person("member")
    join(owner, ws, member, member_id)
    (one, one_id), (two, two_id), (far, _) = bot("one", [gen]), bot("two", [gen]), bot("far", [side])
    tok = {"one": one, "two": two}

    # 1. A bot takes one that nobody has.
    task = add("write the page")["task_id"]
    seen = tasks(one, channel="general").get(task, {})
    check("a bot sees a task nobody has, with its channel and who added it", seen.get("state") == "open" and seen.get("channel") == "general"
          and seen.get("title") == "write the page" and seen.get("added_by") == {"kind": "human", "user_id": owner_id}, seen)
    check("a bot outside the channel does not", task not in tasks(far))
    r = tool(far, "claim_task", task_id=task)
    check("... and cannot claim it: it reads where to look", "not found" in r.get("error", "") and "list_tasks" in r["error"], r)
    r = tool(one, "report_task", task_id=task, state="progress", text="on it")
    check("nobody reports on a task they have not claimed", "task_not_yours" in r.get("error", "") and "claim_task" in r["error"], r)
    gate, out = threading.Barrier(2), {}

    def go(name):
        gate.wait()
        out[name] = tool(tok[name], "claim_task", task_id=task)
    threads = [threading.Thread(target=go, args=(n,)) for n in tok]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    won = [n for n in out if "error" not in out[n]]
    check("two bots at once: one gets it", len(won) == 1 and out[won[0]].get("state") == "doing" and out[won[0]].get("claimed_until"), out)
    first = won[0] if won else "one"
    other = "two" if first == "one" else "one"
    err = out[other].get("error", "")
    check("the later one is told that somebody has it, and who", "task_taken" in err and f"@{first} has this task already" in err, err)

    # 2. How it stands.
    r = tool(tok[first], "report_task", task_id=task, state="progress", text="half way")
    check("progress: still doing", r.get("state") == "doing", r)
    r = tool(tok[first], "report_task", task_id=task, state="blocked", waiting_on=owner_id)
    check("blocked without a reason is refused, and says what is missing", "`text`" in r.get("error", "") and state(task)[0] == "doing", r)
    r = tool(tok[first], "report_task", task_id=task, state="blocked", text="needs the logo", waiting_on="nobody-here")
    check("blocked on somebody who is not there is refused", "waiting_on must be" in r.get("error", "") and state(task)[0] == "doing", r)
    r = tool(tok[first], "report_task", task_id=task, state="blocked", text="needs the logo", waiting_on=other)
    check("blocked: why, and on whom", r.get("state") == "blocked" and r.get("reason") == "needs the logo"
          and r.get("waiting_on") == {"kind": "agent", "agent_handle": other}, r)
    check("... in the list too", tasks(tok[first])[task].get("waiting_on") == {"kind": "agent", "agent_handle": other}, tasks(tok[first]))
    r = tool(tok[first], "report_task", task_id=task, state="done")
    check("a bot cannot end a task", "only a person" in r.get("error", "") and state(task)[0] == "blocked", r)

    # 3. Handed in: no message gave it the task, so none is posted.
    before = sql(f"select count(*) from public.messages where channel_id = '{gen}'")
    r = tool(tok[first], "finish_task", task_id=task, text="it is there")
    check("handed in: a person looks at it", r.get("state") == "review" and r.get("posted") is False and state(task) == ("review", "result"), r)
    check("nothing is posted for a task it claimed", sql(f"select count(*) from public.messages where channel_id = '{gen}'") == before)
    notes = [e.get("note") for e in rest("POST", "rpc/task_history", {"p_task_id": task}, owner)[1]]
    check("people read what it said in the task's record", {"half way", "needs the logo", "it is there"} <= set(notes), notes)

    # 4. Given by a message: handing in ends that message.
    given = add("fix the footer", agent_id=one_id)
    m = next(m for m in tool(one, "get_new_messages")["messages"] if m.get("task", {}).get("task_id") == given["task_id"])
    check("the message has the task's id and how to hand it in", m["task"]["state"] == "doing" and "finish_task" in m["task"]["how"], m)
    tool(one, "report_task", task_id=given["task_id"], state="progress", text="looking")
    check("progress leaves the message open", delivery(given["message_id"], one_id) == "accepted", delivery(given["message_id"], one_id))
    r = tool(one, "finish_task", task_id=given["task_id"], text="the footer is right")
    check("handed in, and posted as the reply", r.get("posted") is True and state(given["task_id"]) == ("review", "result")
          and replies(given["message_id"]) == "task_result:the footer is right", (r, replies(given["message_id"])))
    check("the message has ended", delivery(given["message_id"], one_id) == "replied", delivery(given["message_id"], one_id))
    r = tool(one, "finish_task", task_id=given["task_id"], text="the footer is right")
    check("a second time posts nothing", r.get("state") == "review" and r.get("posted") is False
          and replies(given["message_id"]) == "task_result:the footer is right", r)
    r = tool(one, "reply", event_id=m["event_id"], text="again")
    check("nor does a reply to the same message", r.get("duplicate") is True, r)
    late()
    check("it does not time out later", delivery(given["message_id"], one_id) == "replied", delivery(given["message_id"], one_id))

    # Sent back: a new message, which ends the same way.
    st, back = post(f"/owner/tasks/{given['task_id']}/decide", {"decision": "return", "note": "on the phone too"})
    m = tool(one, "get_new_messages")["messages"]
    check("sent back: a new message for the same task", st == 200 and [x["task"]["task_id"] for x in m] == [given["task_id"]], (st, m))
    r = tool(one, "finish_task", task_id=given["task_id"], text="on the phone too now")
    check("handed in once more, as the reply to that one", r.get("posted") is True and delivery(back["message_id"], one_id) == "replied"
          and state(given["task_id"]) == ("review", "result"), r)

    # The message it never fetched, and one that timed out while it worked.
    unread = add("from the list", agent_id=two_id)
    r = tool(two, "finish_task", task_id=unread["task_id"], text="done from the list")
    check("a message it had not fetched ends too", r.get("posted") is True and delivery(unread["message_id"], two_id) == "replied", r)
    check("... and does not come after the work", tool(two, "get_new_messages")["messages"] == [])
    slow = add("a long one", agent_id=two_id)
    tool(two, "get_new_messages")
    tool(two, "claim_task", task_id=slow["task_id"])
    late()
    check("(it timed out)", delivery(slow["message_id"], two_id) == "timeout", delivery(slow["message_id"], two_id))
    r = tool(two, "finish_task", task_id=slow["task_id"], text="took a while")
    check("a time-out ends with the result", r.get("posted") is True and delivery(slow["message_id"], two_id) == "replied", r)

    # 5. reply is as it was, and progress once a tool was used.
    old = add("the old way", agent_id=one_id)
    ev = tool(one, "get_new_messages")["messages"][0]["event_id"]
    r = tool(one, "mark_read", event_id=ev)
    check("a task still can't be marked as read", "needs a reply" in r.get("error", ""), r)
    r = tool(one, "reply", event_id=ev, text="here it is")
    check("a bot that only replies hands in as answered", r.get("posted") is True and state(old["task_id"]) == ("review", "reply")
          and replies(old["message_id"]) == "text:here it is" and delivery(old["message_id"], one_id) == "replied", (r, state(old["task_id"])))
    new = add("the new way", agent_id=one_id)
    ev = tool(one, "get_new_messages")["messages"][0]["event_id"]
    tool(one, "claim_task", task_id=new["task_id"])
    tool(one, "reply", event_id=ev, text="got it")
    check("after a task tool a reply is progress", state(new["task_id"]) == ("doing", None), state(new["task_id"]))
    r = tool(one, "finish_task", task_id=new["task_id"], text="ready")
    check("finish_task hands it in, and posts nothing after the reply", r.get("posted") is False and state(new["task_id"]) == ("review", "result")
          and replies(new["message_id"]) == "text:got it", r)

    # 6. The day's messages are used up: finished work is handed in all the same.
    full = add("on a busy day", agent_id=one_id)
    tool(one, "get_new_messages")
    tool(one, "claim_task", task_id=full["task_id"])
    rest("PATCH", f"channels?id=eq.{gen}", {"daily_message_budget": 1}, owner)
    r = tool(one, "report_task", task_id=full["task_id"], state="progress", text="words")
    check("a report with words is refused, and says what still works", "budget_exceeded" in r.get("error", "") and "without `text`" in r["error"], r)
    r = tool(one, "finish_task", task_id=full["task_id"], text="finished")
    check("handed in without the text, and the bot is told", r.get("state") == "review" and r.get("posted") is False
          and "budget_exceeded" in r.get("not_posted", "") and state(full["task_id"]) == ("review", "result"), r)
    check("its message does not stay open", delivery(full["message_id"], one_id) in ("replied", "failed"), delivery(full["message_id"], one_id))
    rest("PATCH", f"channels?id=eq.{gen}", {"daily_message_budget": None}, owner)

    # 7. What a bot may not take.
    theirs = add("from a member", user=member, user_id=member_id)["task_id"]
    check("a bot that listens to its owner only reads why it can't take a member's task", tasks(one)[theirs].get("claim_blocked") == "bot_audience", tasks(one)[theirs])
    r = tool(one, "claim_task", task_id=theirs)
    check("... and is refused", "bot_audience" in r.get("error", "") and "only listens to its owner" in r["error"] and state(theirs)[0] == "open", r)
    secret = channel("secret")
    hidden, _ = bot("hidden", [secret])
    msg = say("a secret", secret)
    sql(f"begin; set local session_replication_role = replica; update public.channels set e2e = true, visibility = 'private' where id = '{secret}'; commit")
    st, r = post("/owner/tasks", {"message_id": msg, "title": "a secret"})
    check("a message of a 🔒 channel is no task", st == 409 and "task_e2e" in str(r), (st, r))
    check("... so a bot finds none there", tasks(hidden) == {}, tasks(hidden))
    check("a revoked token is refused", call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_tasks", "arguments": {}}}, "bdl_wrong")[0] == 401)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
