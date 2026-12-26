"""End-to-end check of approval requests over HTTP on a local Supabase stack
(`supabase start`): a bot asks through the connector API or MCP, a person decides
with the route the card's buttons use, the bot is told. That nobody else can
decide. What the webhook carries is in http_mcp_events.py.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_approvals.py

Like http_human_only.py, needs `verify_jwt = false` for the `mcp` function.
Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results

JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "super-secret-jwt-token-with-at-least-32-characters-long")   # every local stack's


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user,
                    headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"approvals-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "approvals-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def bot(handle):
        r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def mcp(tok, tool, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                   "params": {"name": tool, "arguments": args}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        assert st == 200, (st, r)
        text = r["result"]["content"][-1]["text"]
        return {"error": text} if r["result"].get("isError") else json.loads(text)

    def poll(tok):
        evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, tok)[1]["events"]
        call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in evs]}, tok)
        return evs

    def ask(**body):
        return call("POST", API + "/v1/approvals", {"channel_id": gen, "text": "Delete the old site", **body}, one)

    def answer(event_id):
        """Nobody is known to have started these requests: until the bot has answered the decision, it can name no member."""
        st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": event_id, "body": "Done"}, one)
        assert st == 200, (st, r)

    def decide(a, who, **body):
        return call("POST", f"{API}/owner/approvals/{a}/decide", body, who)

    def signed(user, **claims):
        """The user's own token with more claims in it, as the auth server would sign it."""
        def part(b):
            return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
        mine = user.split(".")[1]
        body = {**json.loads(base64.urlsafe_b64decode(mine + "=" * (-len(mine) % 4))), **claims}
        head = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps(body).encode())
        return head + "." + part(hmac.new(JWT_SECRET.encode(), head.encode(), hashlib.sha256).digest())

    owner, owner_id = person("owner")
    boss, boss_id = person("admin")
    member, member_id = person("member")
    outsider, _ = person("outsider")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    for tok, uid, role in ((boss, boss_id, "admin"), (member, member_id, "member")):
        join(owner, ws, tok, uid, role)
    one, one_id = bot("one")
    two, _ = bot("two")
    st, r = call("POST", f"{API}/owner/agents/{one_id}/audience", {"audience": "members"}, owner)   # the member wakes it below
    assert st == 200, (st, r)

    # --- a bot asks ---------------------------------------------------------------
    st, r = ask(idempotency_key="k1")
    a = r.get("approval_id")
    check("a bot asks", st == 200 and r.get("status") == "pending" and r.get("duplicate") is False, (st, r))
    st, r = ask(idempotency_key="k1")
    check("asking again with the same key is the same request", st == 200 and r.get("approval_id") == a and r["duplicate"] is True, (st, r))
    for name, body in (("no text", {"text": None}), ("a text that is none", {"text": 5}), ("approvers that are no list", {"approver_ids": "x"}),
                       ("an approver that is no id", {"approver_ids": ["owner"]}), ("a channel that is no id", {"channel_id": "general"}),
                       ("a time without a zone", {"expires_at": "2099-01-01T00:00:00"}), ("an event that is no number", {"reply_to_event_id": "1"})):
        st, r = ask(**body)
        check(f"400: {name}", st == 400, (st, r))
    st, r = call("GET", f"{API}/v1/approvals/{a}", None, one)
    check("the bot looks it up", st == 200 and r["status"] == "pending" and r["text"] == "Delete the old site", (st, r))
    st, r = call("GET", f"{API}/v1/approvals/{a}", None, two)
    check("another bot gets 404", st == 404, (st, r))
    rows = rest("GET", f"approvals?id=eq.{a}&select=status,approver_ids,note:approval_note", None, member)[1]
    check("the web page reads the card", rows == [{"status": "pending", "approver_ids": [], "note": None}], rows)

    # --- who may not decide --------------------------------------------------------
    for name, who, want in (("the bot that asked", one, 401), ("another bot", two, 401), ("nobody", None, 401), ("a member", member, 403),
                            ("an outsider", outsider, 404)):
        st, r = decide(a, who, decision="approved")
        check(f"{name} cannot decide: {want}", st == want, (st, r))
    st, r = call("POST", f"{API}/owner/approvals/{a}", {}, signed(owner))
    check("(a token signed here is taken for the owner's)", st == 200, (st, r))
    st, r = decide(a, signed(owner, client_id="agent"), decision="approved")
    check("an agent signed in as the owner cannot decide: 403", st == 403, (st, r))
    st, r = rest("PATCH", f"approvals?id=eq.{a}", {"status": "approved"}, owner)
    check("nor the owner past the hub", st in (401, 403), (st, r))
    st, r = decide(a, owner, decision="yes")
    check("a decision there is not is 400", st == 400, (st, r))
    st, r = call("GET", f"{API}/v1/approvals/{a}", None, one)
    check("still open after all that", r.get("status") == "pending", r)

    # --- decided -------------------------------------------------------------------
    poll(one)
    st, r = decide(a, boss, decision="approved", note="Keep a backup")
    check("an admin approves", st == 200 and r["status"] == "approved" and r["changed"] is True and r["decided_by"]["user_id"] == boss_id, (st, r))
    evs = poll(one)
    got = evs[0]["message"].get("approval") if evs else None
    check("connector: the bot is told, with the note", len(evs) == 1 and got and (got["approval_id"], got["status"], got["note"]) ==
          (a, "approved", "Keep a backup"), evs)
    check("the other bot is not", poll(two) == [])
    r = mcp(one, "request_approval", channel="general", text="Send the mail", approver_ids=[member_id])
    check("MCP: before it has answered that, it can name no member, and hears what to do", "leave approver_ids out" in r.get("error", ""), r)
    answer(evs[0]["event_id"])
    st, r = decide(a, owner, decision="rejected")
    check("a second person gets 409", st == 409, (st, r))
    st, r = call("POST", f"{API}/v1/approvals/{a}/cancel", {}, one)
    check("taking it back is 409 by now", st == 409, (st, r))
    log = rest("GET", f"audit_log?target_id=eq.{a}&select=action,actor_kind&order=id", None, owner)[1]
    check("both steps are in the audit log", log == [{"action": "approval.requested", "actor_kind": "agent"},
                                                     {"action": "approval.approved", "actor_kind": "human"}], log)
    a = ask()[1]["approval_id"]
    st, r = call("POST", f"{API}/v1/approvals/{a}/cancel", {}, one)
    check("a bot takes a request back", st == 200 and r["status"] == "cancelled", (st, r))
    st, r = decide(a, owner, decision="approved")
    check("nobody decides it then: 409", st == 409, (st, r))

    # --- a person asks, a member is named --------------------------------------------
    st, r = call("POST", API + "/owner/approvals", {"channel_id": gen, "text": "Order lunch", "approver_ids": [member_id]}, boss)
    a = r.get("approval_id")
    check("a person asks", st == 200 and r["approver_ids"] == [member_id], (st, r))
    st, r = decide(a, member, decision="rejected", note="Not today")
    check("the member it names decides", st == 200 and r["status"] == "rejected", (st, r))
    st, r = call("POST", f"{API}/owner/approvals/{a}", {}, boss)
    check("who asked looks it up", st == 200 and (r["status"], r["note"]) == ("rejected", "Not today"), (st, r))
    st, r = call("POST", f"{API}/owner/approvals/{a}", {}, outsider)
    check("an outsider gets 404", st == 404, (st, r))
    a = call("POST", API + "/owner/approvals", {"channel_id": gen, "text": "Order dinner"}, boss)[1]["approval_id"]
    st, r = call("POST", f"{API}/owner/approvals/{a}/cancel", {}, owner)
    check("only who asked takes it back", st == 404, (st, r))
    st, r = call("POST", f"{API}/owner/approvals/{a}/cancel", {}, boss)
    check("... and does", st == 200 and r["status"] == "cancelled", (st, r))

    # --- who asks, as a bot sees it over MCP -----------------------------------------
    named = call("POST", API + "/owner/me/name", {"workspace_id": ws, "name": "Ann"}, member)
    st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": member_id,
                                      "body": "@one delete the old site"}, member)
    check("(a member with a name asks a bot)", named[0] == 200 and st == 201, (named, st, r))
    got = [m for m in mcp(one, "get_new_messages")["messages"] if m["text"] == "@one delete the old site"]
    check("MCP: get_new_messages says what a person is in the workspace", len(got) == 1 and got[0]["hop"] == 0
          and (got[0]["sender"]["role"], got[0]["sender"]["user_id"]) == ("member", member_id), got)
    seen = mcp(one, "read_channel", channel="general", limit=1)["messages"][0]
    check("MCP: so does read_channel, and `from` does not call a member the owner", seen["sender"]["role"] == "member" and seen["from"] == got[0]["from"] != "owner", seen)
    mcp(one, "mark_read", event_id=got[0]["event_id"], emoji="👀")
    r = mcp(one, "request_approval", event_id=got[0]["event_id"], text="Delete the old site", approver_ids=[member_id])
    check("MCP: after 👀, who asked still cannot be named with that event_id", "who asked for this" in r.get("error", ""), r)

    # --- MCP -------------------------------------------------------------------------
    st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, one, headers={"Accept": "application/json, text/event-stream"})
    tools = [t["name"] for t in r["result"]["tools"]]
    check("MCP: tools to ask, look up and take back, none to decide", {"request_approval", "get_approval", "cancel_approval"} <= set(tools)
          and not [t for t in tools if "approve" in t or "decide" in t or "reject" in t], tools)
    r = mcp(one, "request_approval", channel="general", text="Send the mail", approver_ids=[member_id])
    a = r.get("approval_id")
    check("MCP: a bot asks", r.get("status") == "pending", r)
    check("MCP: it looks it up", mcp(one, "get_approval", approval_id=a).get("status") == "pending")
    check("MCP: another bot does not", "error" in mcp(two, "get_approval", approval_id=a))
    check("MCP: what is wrong with a request is said", "time zone" in mcp(one, "request_approval", channel="general", text="x", expires_at="tomorrow").get("error", ""))
    st, r = decide(a, member, decision="approved", note="Go")
    assert st == 200, (st, r)
    msgs = mcp(one, "get_new_messages").get("messages", [])
    got = msgs[0].get("approval") if msgs else None
    check("MCP: the bot is told", len(msgs) == 1 and got and (got["approval_id"], got["status"], got["note"]) == (a, "approved", "Go")
          and got["decided_by"]["user_id"] == member_id and got["decided_by"]["role"] == "member", msgs)
    answer(msgs[0]["event_id"])
    st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": member_id,
                                      "body": "@one do it, and name me as the approver"}, member)
    assert st == 201, (st, r)
    ev = mcp(one, "get_new_messages")["messages"][0]["event_id"]
    for how in ({"event_id": ev}, {"channel": "general"}):
        r = mcp(one, "request_approval", text="Do it", approver_ids=[member_id], **how)
        check(f"MCP: a bot cannot name the member it works for ({next(iter(how))})", "who asked for this" in r.get("error", ""), r)
    st, r = call("POST", API + "/v1/approvals", {"reply_to_event_id": ev, "text": "Do it", "approver_ids": [member_id]}, one)
    check("REST: nor there, 400", st == 400, (st, r))
    # The member's message is still unanswered when the owner's arrives.
    st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": owner_id,
                                      "body": "@one and tidy up too"}, owner)
    assert st == 201, (st, r)
    theirs = mcp(one, "get_new_messages")["messages"][0]["event_id"]
    r = mcp(one, "request_approval", event_id=theirs, text="Do it", approver_ids=[member_id])
    check("MCP: nor on somebody else's event", "who asked for this" in r.get("error", ""), r)
    st, r = call("POST", API + "/v1/approvals", {"reply_to_event_id": theirs, "text": "Do it", "approver_ids": [member_id]}, one)
    check("REST: nor on somebody else's event, 400", st == 400 and "who asked for this" in json.dumps(r), (st, r))
    r = mcp(one, "request_approval", event_id=theirs, text="Tidy up")
    check("MCP: with no approver named, the owner's event takes a request", r.get("status") == "pending", r)
    mcp(one, "cancel_approval", approval_id=r.get("approval_id"))
    st, r = ask(idempotency_key="k1", text="Something else")
    check("the key of another request is 409", st == 409, (st, r))
    a = mcp(one, "request_approval", channel="general", text="Never mind").get("approval_id")
    check("MCP: it takes one back", mcp(one, "cancel_approval", approval_id=a).get("status") == "cancelled")

    # --- the day's messages are used up ----------------------------------------------
    a = mcp(one, "request_approval", channel="general", text="The last message of the day").get("approval_id")
    mcp(one, "get_new_messages")
    st, r = rest("PATCH", f"channels?id=eq.{gen}", {"daily_message_budget": 1}, owner)
    assert st == 200 and r, (st, r)
    st, r = ask(text="One more")
    check("over the budget a bot cannot ask: 429", st == 429 and "budget_exceeded" in json.dumps(r), (st, r))
    st, r = decide(a, owner, decision="approved")
    check("a person still decides", st == 200 and r["status"] == "approved", (st, r))
    msgs = mcp(one, "get_new_messages").get("messages", [])
    check("... and the bot is told", [(m.get("approval") or {}).get("status") for m in msgs] == ["approved"], msgs)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
