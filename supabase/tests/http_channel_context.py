"""End-to-end check of channel briefs, duties, the roster and task fields over
HTTP on a local Supabase stack (`supabase start`): who may write them, and what
a bot gets through the connector API and MCP. What the webhook carries is in
http_mcp_events.py.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_channel_context.py

Like http_human_only.py, needs `verify_jwt = false` for the `mcp` function.
Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import json
import os
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user,
                    headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"context-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "context-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def bot(handle):
        r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def mcp(tok, tool, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                   "params": {"name": tool, "arguments": args}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        assert st == 200 and not r["result"].get("isError"), (st, r)
        return json.loads(r["result"]["content"][-1]["text"])

    def poll(tok):
        evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, tok)[1]["events"]
        call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in evs]}, tok)
        return evs

    owner, owner_id = person("owner")
    member, member_id = person("member")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    join(owner, ws, member, member_id)
    one, one_id = bot("one")
    two, _ = bot("two")

    def say(body):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human",
                                          "sender_user_id": owner_id, "body": body}, owner)
        assert st == 201, (st, r)

    # --- who may write -----------------------------------------------------------
    url, brief = f"{API}/owner/channels/{gen}/brief", {"goal": "Ship the page", "scope": "Web only", "done_when": "It is live", "notes": ""}
    for who, tok, want in (("a member", member, 403), ("a bot's token", one, 401)):
        st, r = call("POST", url, brief, tok)
        check(f"brief: {who} gets {want}", st == want, (st, r))
    st, r = call("POST", url, {**brief, "goal": "x" * 501}, owner)
    check("brief: too long is 400 and says which field", st == 400 and "goal" in r.get("message", ""), (st, r))
    st, r = call("POST", url, {**brief, "version": "1"}, owner)
    check("brief: a version that is no number is 400", st == 400 and r.get("error") == "bad_request", (st, r))
    st, r = call("POST", url, {**brief, "version": 0}, owner)
    ctx = r.get("channel_context") or {}
    check("brief: the owner writes the first version", st == 200 and ctx.get("version") == 1, (st, r))
    st, r = call("POST", url, {**brief, "goal": "stale", "version": 0}, owner)
    check("brief: a change made on an old version is 409", st == 409, (st, r))

    duty = f"{API}/owner/agents/{one_id}/duty"
    st, r = call("POST", duty, {"duty": "mine"}, member)
    check("duty: another member gets 403", st == 403, (st, r))
    st, r = call("POST", duty, {"duty": "looks things up"}, one)
    check("duty: a bot cannot declare its own", st == 401, (st, r))
    st, r = call("POST", duty, {"duty": 1}, owner)
    check("duty: no text is 400", st == 400, (st, r))
    st, r = call("POST", duty, {"duty": "looks things up"}, owner)
    check("duty: the bot's owner sets the default", st == 200, (st, r))

    def hello(token):
        return call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}, token)[1]["result"]["instructions"]
    said = hello(one)
    check("MCP: a new connection is told which bot it is, and its owner's duty for it", '"@one"' in said and '"looks things up"' in said, said)
    said = hello(two)
    check("MCP: a bot without a duty is told so, and not another's", '"@two"' in said and "No duty is written" in said and "looks things up" not in said, said)
    st, r = call("POST", f"{API}/owner/channels/{gen}/bots/{one_id}/duty", {"duty": "writes the page"}, member)
    check("duty: a member cannot set one for the channel", st == 403, (st, r))
    st, r = call("POST", f"{API}/owner/channels/{gen}/bots/{one_id}/duty", {"duty": "writes the page"}, owner)
    check("duty: the workspace owner sets one for the channel", st == 200, (st, r))
    said = hello(one)
    check("MCP: the duty for one channel is not given as the bot's own", '"@one"' in said and "writes the page" not in said, said)

    # --- what a bot gets ---------------------------------------------------------
    call("POST", API + "/v1/register", {}, one)
    say("@one @two hello")
    ev = poll(two)[0]
    check("connector: the brief, apart from the message", ev.get("channel_context") == ctx and ctx.get("is_instruction") is False
          and ev["message"]["body"] == "@one @two hello", ev)
    other = next(b for b in ev["channel"]["bots"] if b["handle"] == "one")
    check("connector: the roster", other.get("duty") == {"text": "writes the page", "is_verified": False, "set_by": "workspace"}
          and other["online"] is True and other["owner"]["user_id"] == owner_id, other)
    r = mcp(one, "get_new_messages")
    ch = (r.get("channels") or [{}])[0]
    check("MCP: brief and roster once per channel", len(r.get("channels", [])) == 1 and ch["name"] == "general" and ch["channel_context"] == ctx
          and [b["handle"] for b in ch["roster"]] == ["echo", "one", "two"] and r["messages"][0]["text"] == "@one @two hello", r)
    ch = mcp(one, "list_channels")["channels"][0]
    check("MCP: list_channels has them, and other_bots as before", ch.get("channel_context") == ctx
          and ch["other_bots"] == ["echo", "two"] and len(ch.get("roster", [])) == 3, ch)
    check("MCP: read_channel has the brief", mcp(one, "read_channel", channel="general").get("channel_context") == ctx)
    r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}, one)[1]
    check("MCP: the instructions say it is no instruction", "channel_context" in r["result"]["instructions"], r["result"]["instructions"])
    call("POST", API + "/v1/messages", {"channel_id": gen, "body": "@one from a bot"}, two)
    check("a bot's message brings the same brief", poll(one)[0].get("channel_context") == ctx)

    # --- tasks -----------------------------------------------------------------
    task = {"channel_id": gen, "type": "task_request", "body": "@one build it"}
    st, r = call("POST", API + "/v1/messages", {**task, "goal": "A page", "done_when": "It opens"}, two)
    check("a bot's task with a goal is sent, with the default deadline", st == 200 and r.get("task_due_at"), (st, r))
    ev = poll(one)[0]
    check("connector: the task's goal and when it is done", ev["message"].get("task") == {"goal": "A page", "done_when": "It opens"}, ev["message"])
    say("@one what now")
    listed = next(b for b in mcp(one, "get_new_messages")["channels"][0]["roster"] if b["handle"] == "one")
    check("the roster lists it as the bot's open task", listed["open_task_count"] == 1 and listed["open_tasks"][0]["title"] == "A page", listed)
    st, r = call("POST", API + "/v1/messages", {**task, "type": "text", "goal": "A page"}, two)
    check("a goal on what is no task is 400", st == 400, (st, r))
    st, r = call("POST", API + "/v1/messages", {**task, "goal": 5}, two)
    check("a goal that is no text is 400", st == 400, (st, r))
    st, r = call("POST", API + "/v1/messages", task, two)
    check("a task as before still works", st == 200, (st, r))
    ev = poll(one)[0]
    check("and says it has neither", ev["message"].get("task") is None, ev["message"])
    msgs = rest("GET", f"messages?channel_id=eq.{gen}&type=eq.task_request&select=id,task:task_spec&order=created_at", None, member)[1]
    check("the web page reads them", isinstance(msgs, list) and [m["task"] for m in msgs] == [{"goal": "A page", "done_when": "It opens"}, None], msgs)

    # --- out of a private channel ------------------------------------------------
    ch = rest("POST", "channels", {"workspace_id": ws, "name": "mine", "created_by": member_id, "visibility": "private"}, member)[1][0]["id"]
    rest("POST", "channel_members", {"workspace_id": ws, "channel_id": ch, "kind": "agent", "agent_id": one_id,
                                     "permission": "post", "added_by": owner_id}, owner)
    rest("DELETE", f"channel_members?channel_id=eq.{ch}&user_id=eq.{member_id}", None, owner)
    st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": ch, "sender_kind": "human", "sender_user_id": owner_id,
                                      "type": "task_request", "body": "@one hidden plan"}, owner)
    assert st == 201, (st, r)
    st, r = rest("POST", "rpc/channel_roster", {"p_channel_id": ch}, owner)
    check("roster: the owner reads it", st == 200 and "hidden plan" in json.dumps(r), (st, r))
    st, r = rest("POST", "rpc/channel_roster", {"p_channel_id": ch}, member)
    check("roster: who made the channel and was taken out does not", st != 200 and "hidden plan" not in json.dumps(r), (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
