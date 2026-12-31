"""The task tools of the MCP server on a local Supabase stack: a bot lists, claims, reports and hands in, and the
message that gave it the task ends with that. The rules themselves are checked in tasks.sql, the routes in
http_tasks.py; this is about what a bot over MCP can do and what it is told.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> SUPABASE_JWT_SECRET=<...> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_mcp_tasks.py

Like http_human_only.py, needs `verify_jwt = false` for the `mcp` function. Leaves its throwaway users in the
scratch database. Never point it at the hosted project. Standard library only.
"""
import base64
import json
import os
import sys
import threading
import time
import uuid

from http_account_deletion import signed, sql
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results


def at_once(*calls):
    """Runs them at the same moment and gives what each returned."""
    gate, out = threading.Barrier(len(calls)), [None] * len(calls)

    def go(i):
        gate.wait()
        out[i] = calls[i]()
    threads = [threading.Thread(target=go, args=(i,)) for i in range(len(calls))]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    return out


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
    out = dict(zip(tok, at_once(*[lambda n=n: tool(tok[n], "claim_task", task_id=task) for n in tok])))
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
    check("a second time posts nothing, and says that the reply is there", r.get("state") == "review" and r.get("posted") is False and r.get("already_replied") is True
          and replies(given["message_id"]) == "task_result:the footer is right", r)
    r = tool(one, "reply", event_id=m["event_id"], text="again")
    check("nor does a reply to the same message", r.get("duplicate") is True, r)
    late()
    check("it does not time out later", delivery(given["message_id"], one_id) == "replied", delivery(given["message_id"], one_id))

    # Sent back: a new message, which ends the same way.
    st, back = post(f"/owner/tasks/{given['task_id']}/decide", {"decision": "return", "note": "on the phone too"})
    r = tool(one, "finish_task", task_id=given["task_id"], text="the footer is right")
    check("a repeat of the first call does not hand it in over the note", "get_new_messages" in r.get("error", "") and state(given["task_id"]) == ("doing", None)
          and replies(back["message_id"]) == "" and delivery(back["message_id"], one_id) == "dispatched", (r, state(given["task_id"])))
    m = tool(one, "get_new_messages")["messages"]
    check("... the bot reads it", len(m) == 1 and "on the phone too" in m[0]["text"], m)
    check("sent back: a new message for the same task", st == 200 and [x["task"]["task_id"] for x in m] == [given["task_id"]], (st, m))
    r = tool(one, "finish_task", task_id=given["task_id"], text="on the phone too now")
    check("handed in once more, as the reply to that one", r.get("posted") is True and delivery(back["message_id"], one_id) == "replied"
          and state(given["task_id"]) == ("review", "result"), r)

    # A message it has not fetched can say more than the title. One that timed out while it worked, or was lost, holds nothing up.
    st, unread = post(f"/owner/tasks/{add('from the list')['task_id']}/give", {"agent_id": two_id, "note": "in blue, please"})
    r = tool(two, "finish_task", task_id=unread["task_id"], text="done from the list")
    check("not handed in before its message was read", "get_new_messages" in r.get("error", "") and state(unread["task_id"]) == ("doing", None), r)
    m = tool(two, "get_new_messages")["messages"]
    check("... which has the note", len(m) == 1 and "in blue, please" in m[0]["text"], m)
    r = tool(two, "finish_task", task_id=unread["task_id"], text="done, in blue")
    check("then it is", r.get("posted") is True and delivery(unread["message_id"], two_id) == "replied", r)
    lost = add("never arrived", agent_id=two_id)
    tool(two, "claim_task", task_id=lost["task_id"])
    sql(f"update public.delivery_events set attempt = 6, leased_until = now() - interval '1 minute' where message_id = '{lost['message_id']}'; select public.hub_sweep()")
    r = tool(two, "finish_task", task_id=lost["task_id"], text="found it in the list")
    check("one whose message was given up can be handed in", delivery(lost["message_id"], two_id) == "failed" and r.get("state") == "review"
          and state(lost["task_id"]) == ("review", "result"), r)
    slow = add("a long one", agent_id=two_id)
    tool(two, "get_new_messages")
    tool(two, "claim_task", task_id=slow["task_id"])
    late()
    check("(it timed out)", delivery(slow["message_id"], two_id) == "timeout", delivery(slow["message_id"], two_id))
    r = tool(two, "finish_task", task_id=slow["task_id"], text="took a while")
    check("a time-out ends with the result", r.get("posted") is True and delivery(slow["message_id"], two_id) == "replied", r)

    # Handed in, but the post failed: the bot is told, and the next call brings it, once.
    broken = add("post fails", agent_id=one_id)
    tool(one, "get_new_messages")
    sql("create function public.mcp_tasks_test_fail() returns trigger language plpgsql as $f$ begin raise exception 'words of the database'; end $f$; "
        f"create trigger mcp_tasks_test_fail before insert on public.messages for each row when (new.reply_to_id = '{broken['message_id']}') "
        "execute function public.mcp_tasks_test_fail()")
    try:
        r = tool(one, "finish_task", task_id=broken["task_id"], text="here")
    finally:
        sql("drop function public.mcp_tasks_test_fail() cascade")
    check("the post failed: handed in all the same, and the bot is told", r.get("state") == "review" and r.get("posted") is False
          and "finish_task again" in r.get("not_posted", "") and "words of the database" not in str(r), r)
    r = tool(one, "finish_task", task_id=broken["task_id"], text="here")
    r2 = tool(one, "finish_task", task_id=broken["task_id"], text="here")
    handed = [e for e in rest("POST", "rpc/task_history", {"p_task_id": broken["task_id"]}, owner)[1] if e["kind"] == "handed_in"]
    check("the next call posts it, once, and records nothing twice", r.get("posted") is True and r2.get("already_replied") is True
          and replies(broken["message_id"]) == "task_result:here" and len(handed) == 1, (r, r2, handed))

    # Handed in without its message (as when the call broke off between the two), then ended by a person.
    over = add("ended before the reply", agent_id=one_id)
    call("POST", f"{API}/v1/tasks/{over['task_id']}/report", {"state": "review", "text": "ready"}, one)
    post(f"/owner/tasks/{over['task_id']}/decide", {"decision": "done"})
    r = tool(one, "finish_task", task_id=over["task_id"], text="ready")
    check("a done task is not handed in again", "task_state" in r.get("error", "") and state(over["task_id"])[0] == "done", r)
    m = tool(one, "get_new_messages")["messages"]
    check("... and its message does not come, so nobody does the work twice", m == [] and delivery(over["message_id"], one_id) != "dispatched", m)

    # Ended while the bot was at it: its answer still arrives, as a reply.
    late_one = add("ended while at it", agent_id=one_id)
    ev = tool(one, "get_new_messages")["messages"][0]["event_id"]
    post(f"/owner/tasks/{late_one['task_id']}/decide", {"decision": "done"})
    r = tool(one, "finish_task", task_id=late_one["task_id"], text="ready")
    check("ended by a person meanwhile: the bot reads that, and that reply still answers", "task_state" in r.get("error", "") and "reply" in r["error"], r)
    r = tool(one, "reply", event_id=ev, text="ready")
    check("... and it does", r.get("posted") is True and delivery(late_one["message_id"], one_id) == "replied" and state(late_one["task_id"])[0] == "done", r)

    # Its time ran out: nobody has it, and what the bot brings late still counts, until another bot has it.
    def run_out(t):
        sql(f"update public.tasks set claimed_until = now() - interval '1 minute' where id = '{t['task_id']}'; select public.hub_task_sweep()")
        assert state(t["task_id"]) == ("open", None), state(t["task_id"])

    for name, after in (("a late reply", lambda: None), ("a late reply, with another bot at it", lambda: tool(two, "claim_task", task_id=t["task_id"]))):
        t = add(name, agent_id=one_id)
        ev = tool(one, "get_new_messages")["messages"][0]["event_id"]
        tool(one, "report_task", task_id=t["task_id"], state="progress", text="at it")
        run_out(t)
        after()
        r = tool(one, "finish_task", task_id=t["task_id"], text="ready")
        check(f"{name}: finish_task says that the bot does not have it, and what still works", "task_not_yours" in r.get("error", "") and "a reply to its message" in r["error"], r)
        r = tool(one, "reply", event_id=ev, text="ready")
        want = ("review", "reply") if name == "a late reply" else ("doing", None)
        check(f"{name}: posted, and the task is {want[0]}", r.get("posted") is True and state(t["task_id"]) == want, (r, state(t["task_id"])))
    tool(two, "finish_task", task_id=t["task_id"], text="mine")
    t = add("claimed again", agent_id=one_id)
    tool(one, "get_new_messages")
    run_out(t)
    tool(one, "claim_task", task_id=t["task_id"])
    r = tool(one, "finish_task", task_id=t["task_id"], text="ready")
    check("claimed again after its time: handed in, as the reply to its message", r.get("posted") is True and state(t["task_id"]) == ("review", "result"), r)

    # May only read here: no claim and no report, with words or without.
    handed_in, free = t["task_id"], add("for one that may write")["task_id"]
    may = f"update public.channel_members set permission = '%s' where channel_id = '{gen}' and agent_id = '{one_id}'"
    was = sql(f"select permission from public.channel_members where channel_id = '{gen}' and agent_id = '{one_id}'")
    sql(may % "read")
    check("a bot that may only read sees why it can't claim", tasks(one)[free].get("claim_blocked") == "not_in_channel", tasks(one)[free])
    r = [tool(one, "claim_task", task_id=free), tool(one, "finish_task", task_id=handed_in, text="more"), tool(one, "report_task", task_id=handed_in, state="progress")]
    check("... and is refused, and told why", all("not_in_channel" in x.get("error", "") and "only read" in x["error"] for x in r) and state(free)[0] == "open", r)
    sql(may % was)
    check("may write again: claims it", tool(one, "claim_task", task_id=free).get("state") == "doing")

    # At the same moment as a person changes it. Whoever is first: one reply at most, and what comes new is not answered unread.
    wrong = []
    for i in range(8):
        for what in ("again", "return", "done", "give"):
            t = add(f"race {what} {i}", agent_id=one_id)
            tool(one, "get_new_messages")
            tid, first_message = t["task_id"], t["message_id"]
            if what == "return":
                tool(one, "finish_task", task_id=tid, text="first")
            person_does = {"again": lambda: (200, tool(one, "finish_task", task_id=tid, text="ready")),
                           "return": lambda: post(f"/owner/tasks/{tid}/decide", {"decision": "return", "note": "not yet"}),
                           "done": lambda: post(f"/owner/tasks/{tid}/decide", {"decision": "done"}),
                           "give": lambda: post(f"/owner/tasks/{tid}/give", {"agent_id": two_id})}[what]
            mine, (st, theirs) = at_once(lambda: tool(one, "finish_task", task_id=tid, text="ready"), person_does)
            now, handed_in = state(tid)
            ok = (st == 200 and "internal error" not in str((mine, theirs)) and replies(first_message).count("task_result:") <= 1
                  and now in {"again": ("review",), "return": ("doing", "review"), "done": ("done",), "give": ("doing",)}[what])
            if what in ("return", "give"):  # the new message waits for its bot
                ok = ok and delivery(theirs["message_id"], one_id if what == "return" else two_id) == "dispatched"
            if not ok:
                wrong.append((what, now, handed_in, mine, st, theirs, replies(first_message)))
            for t_ in (one, two):
                tool(t_, "get_new_messages", limit=20)
    check("handing in at the same moment as handing in, sending back, ending and giving away", not wrong, wrong[:3])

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

    # A paused channel: nothing moves, and nothing is lost.
    rest_ = add("before the break", agent_id=one_id)
    tool(one, "get_new_messages")
    rest("PATCH", f"channels?id=eq.{gen}", {"paused_at": "2026-01-01T00:00:00Z"}, owner)
    r = [tool(one, "finish_task", task_id=rest_["task_id"], text="ready"), tool(one, "report_task", task_id=rest_["task_id"], state="progress", text="x")]
    check("paused: neither handed in nor reported, and the bot reads why", all("channel_paused" in x.get("error", "") for x in r)
          and state(rest_["task_id"]) == ("doing", None) and replies(rest_["message_id"]) == "", r)
    rest("PATCH", f"channels?id=eq.{gen}", {"paused_at": None}, owner)
    r = tool(one, "finish_task", task_id=rest_["task_id"], text="ready")
    check("resumed: handed in", r.get("posted") is True and state(rest_["task_id"]) == ("review", "result"), r)

    # An agent that signed in with OAuth: the same tools, and nothing of a person's.
    client, login = str(uuid.uuid4()), str(uuid.uuid4())
    sql("insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method) "
        f"values ('{client}', 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none')")
    sql(f"insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values ('{login}', '{owner_id}', now(), now(), '{client}')")
    part = owner.split(".")[1]
    helper = signed({**json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))), "session_id": login, "client_id": client})
    theirs = add("for the helper")["task_id"]
    r = [tool(helper, "claim_task", task_id=theirs), tasks(helper).get(theirs, {}), tool(helper, "finish_task", task_id=theirs, text="ready")]
    check("signed in with OAuth: claims, lists and hands in", [x.get("state") for x in r] == ["doing", "doing", "review"], r)
    st, r = post(f"/owner/tasks/{theirs}/decide", {"decision": "done"}, helper)
    check("... and can't end it as its owner", st in (401, 403) and state(theirs)[0] == "review", (st, r))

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
    gone, gone_id = bot("gone", [gen])
    left = add("left behind")["task_id"]
    tool(gone, "claim_task", task_id=left)
    conn = sql(f"select id from public.connectors where agent_id = '{gone_id}'")
    st, r = post(f"/owner/connectors/{conn}/revoke", {"reason": "test"})
    codes = [call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}, gone)[0]
             for name, args in (("list_tasks", {}), ("claim_task", {"task_id": left}), ("report_task", {"task_id": left, "state": "progress"}),
                                ("finish_task", {"task_id": left, "text": "x"}))]
    check("a revoked bot is refused by every task tool, and its task is free again", st == 200 and codes == [401] * 4 and state(left)[0] == "open", (st, codes, state(left)))

    # A person deleted the task the bot is at.
    off = add("deleted while at it", agent_id=one_id)
    tool(one, "get_new_messages")
    tool(one, "claim_task", task_id=off["task_id"])
    st, r = post(f"/owner/tasks/{off['task_id']}/delete", {})
    before = sql(f"select count(*) from public.messages where channel_id = '{gen}'")
    r2 = [tool(one, "report_task", task_id=off["task_id"], state="progress", text="more"), tool(one, "finish_task", task_id=off["task_id"], text="ready")]
    check("deleted: report_task and finish_task say so, and nothing is posted", st == 200 and all("task_deleted" in x.get("error", "") for x in r2)
          and sql(f"select count(*) from public.messages where channel_id = '{gen}'") == before, (st, r, r2))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
