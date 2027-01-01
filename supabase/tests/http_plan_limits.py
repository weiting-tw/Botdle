"""End-to-end check of the plan limits and invite codes over HTTP on a local
Supabase stack (`supabase start`): what must hold across transactions, so what
the SQL tests (one transaction, rolled back) can't show. A bot that sends too
much stays paused, tries at a code are counted although they were refused, and
bots that come online at the same moment don't share the last unit.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_plan_limits.py

Switches the limits on for the whole scratch database and off again at the end:
run it alone. Never point it at the hosted project. Standard library only.
"""
import os
import sys
import threading
import time

from http_attachment_sweep import sql
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results


def rest(method, path, body, user):
    return call(method, f"{BASE}/rest/v1/{path}", body, user, headers={"apikey": KEY, "Prefer": "return=representation"})


def person(name):
    email = f"plan-{name}-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "plan-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def owner_call(path, body, user):
    return call("POST", f"{API}/owner/{path}", body, user)


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    owner, owner_id = person("owner")
    ws = owner_call("bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]

    def bot(handle):
        r = owner_call("connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def post(tok, body="x", **more):
        return call("POST", API + "/v1/messages", {"channel_id": gen, "body": body, **more}, tok)

    def say(user, uid, body="hi"):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": uid, "body": body}, user)

    def agent(aid):
        return rest("GET", f"agents?id=eq.{aid}", None, owner)[1][0]

    a, a_id = bot("a")
    b, b_id = bot("b")

    # --- off
    check("off: 5 posts, 5 messages, no plan", all(post(a)[0] == 200 for _ in range(5)) and all(say(owner, owner_id)[0] == 201 for _ in range(5))
          and owner_call("plan", {}, owner)[1] == {"enforced": False} and agent(a_id)["plan_pause"] is None)

    # --- one bot over its rate
    sql("update private.plan_settings set enforce = true, bot_messages_per_hour = 7, human_messages_per_minute = 8")
    sent = [post(a)[0] for _ in range(8)]  # the 5 from before don't count
    st, r = post(a)
    check("over its rate a bot is stopped and stays stopped", sent == [200] * 8 and st == 429 and "plan_limit" in r["message"]
          and agent(a_id)["plan_pause"] == "rate", (sent, st, r, agent(a_id)["plan_pause"]))
    check("the other bot goes on", post(b)[0] == 200 and agent(b_id)["plan_pause"] is None)
    notes = rest("GET", f"messages?channel_id=eq.{gen}&sender_kind=eq.system&select=meta", None, owner)[1]
    check("its owner is told once", [n["meta"]["agent_id"] for n in notes if n["meta"].get("event") == "bot_rate_paused"] == [a_id], notes)
    st, r = call("POST", f"{API}/owner/agents/{a_id}/resume", {}, person("stranger")[0])
    check("a stranger can't resume it (403)", st == 403, (st, r))
    st, r = call("POST", f"{API}/owner/agents/{a_id}/resume", {}, owner)
    check("its owner resumes it", st == 200 and r["resumed"] and post(a)[0] == 200, (st, r))
    st, r = owner_call("plan", {}, owner)
    pro = next((p for p in r.get("plans", []) if p["id"] == "pro"), {})
    check("and what Pro costs", (pro.get("price_month"), pro.get("intro_price_month"), pro.get("price_year", 0)) == (5, 3, None), r)
    check("the plan shows what was used", st == 200 and r["bot_messages"] == {**r["bot_messages"], "used": 10, "limit": 3000}, r)

    # --- people: 5 before, 3 more, then the limit
    got = [say(owner, owner_id)[0] for _ in range(3)]
    st, r = say(owner, owner_id)
    check("a person is slowed down, not counted", got == [201] * 3 and st >= 400 and "human_rate" in r["message"], (got, st, r))
    sql("update private.plan_settings set human_messages_per_minute = 30, bot_messages_per_hour = 60")

    # --- the last units, all at once
    made = [bot(f"late{i}") for i in range(6)]
    late, token_of = [t for t, _ in made], {i: t for t, i in made}
    sql("update private.plan_settings set polling_units = 1")
    out = []
    ts = [threading.Thread(target=lambda t=t: out.append(call("POST", API + "/v1/register", {}, t))) for t in late]
    [t.start() for t in ts]
    [t.join() for t in ts]
    no = [r for st, r in out if st == 409 and "plan_limit" in r["message"]]
    check("six bots at once: three come online, three are told why", sorted(st for st, _ in out) == [200] * 3 + [409] * 3 and len(no) == 3, out)
    in_mcp = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_new_messages", "arguments": {}}}
    st, r = call("POST", MCP, in_mcp, b)
    check("MCP says why too", st == 200 and r["result"].get("isError") and "plan_limit" in r["result"]["content"][0]["text"], (st, r))
    sql("update private.plan_settings set polling_units = 0.5")

    # --- which bots to keep
    sql("update private.plans set connection_units = 1 where id = 'free'")
    on = [x["agent_id"] for x in owner_call("plan", {}, owner)[1]["choice"]["bots"]]
    check("the three that came online are on the list, those that never did are not", len(on) == 3 and set(on) <= set(token_of), on)
    st, r = owner_call("plan/choose", {"agent_ids": on[:2]}, owner)
    check("the owner keeps two bots, the third stops", st == 200 and r["choice"]["made"] and [agent(i)["plan_pause"] for i in on] == [None, None, "choice"], (st, r))
    st, r = post(token_of[on[2]])
    check("a bot that was not chosen is told why (429)", st == 429 and "other bots are kept" in r["message"], (st, r))
    bad = [owner_call("plan/choose", x, owner)[0] for x in ({}, {"agent_ids": "all"}, {"agent_ids": []}, {"agent_ids": ["x"]})]
    check("a choice has to be a list of the person's bots, or null", bad == [400] * 4, bad)
    st, r = owner_call("plan/choose", {"agent_ids": None}, owner)
    check("and can be taken back", st == 200 and not r["choice"]["made"] and agent(on[2])["plan_pause"] != "choice", (st, r))
    sql("update private.plans set connection_units = 3 where id = 'free'")
    # --- the trial
    st, r = owner_call("plan", {}, owner)
    check("a trial is offered on Free", st == 200 and r["trial"] == {"plan": "pro", "days": 14}, (st, r))
    st, r = owner_call("plan/trial", {}, owner)
    check("it starts, and the answer has its end", st == 200 and r["plan"] == "pro" and r["source"] == "trial" and r["expires_at"] and r["trial"] is None, (st, r))
    st, r = owner_call("plan/trial", {}, owner)
    check("only once (409)", st == 409 and "plan_trial" in r["message"], (st, r))
    sql(f"delete from private.account_plans where user_id = '{owner_id}'")
    sql(f"delete from private.invite_redemptions where user_id = '{owner_id}'")
    st, r = owner_call("plan/leave", {"leave": True}, owner)
    check("on Free there is no plan to leave (409)", st == 409, (st, r))

    # --- the task list
    sql("update private.plans set connection_units = 100 where id = 'free'")

    def message(body, **more):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": owner_id,
                                         "body": body, **more}, owner)[1][0]

    def quota(user):
        return rest("POST", "rpc/task_quota", {"p_workspace_id": ws}, user)[1]
    tasks = [owner_call("tasks", {"message_id": message(f"work {i}")["id"]}, owner) for i in range(3)]
    st, r = tasks[2]
    check("two tasks, and why not a third (409): how many, on which plan", [st for st, _ in tasks] == [200, 200, 409]
          and r["message"].startswith("task_limit: ") and (r.get("limit"), r.get("plan")) == (2, "Free"), tasks)
    check("the page can show how many", quota(owner) == {"used": 2, "limit": 2, "plan": "Free"} and quota(person("nobody")[0]) is None, quota(owner))
    guest, guest_id = person("guest")
    sql(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{guest_id}', 'admin')")
    st, r = owner_call("tasks", {"message_id": message("work 4")["id"]}, guest)
    check("others than the owner only see whether it is full", st == 409 and r["message"] == "task_limit: the task list is full"
          and not {"limit", "plan"} & set(r) and quota(guest) == {"full": True}, (st, r, quota(guest)))
    r = owner_call("plan", {}, owner)[1]
    check("so can the plan", r["tasks"] == {"used": 2, "limit": 2} and {p["id"]: p["tasks"] for p in r["plans"]} == {"free": 2, "pro": None}, r)
    m = message("@b do it", type="task_request")
    check("a person's task_request is sent, and says that it is not on the list", m.get("task_listed") is False
          and rest("GET", f"messages?id=eq.{m['id']}&select=task_listed", None, owner)[1] == [{"task_listed": False}], m)
    st, r = post(b, "@a do it", type="task_request", goal="done")
    check("so is a bot's", st == 200 and r.get("task_listed") is False and "task_due_at" in r, (st, r))
    st, r = call("POST", MCP, in_mcp, b)
    got = [x for x in r["result"]["structuredContent"]["messages"] if x["text"].endswith("do it")] if not r["result"].get("isError") else r
    check("over MCP the bot that gets it is told in words", len(got) == 1 and got[0]["task_listed"] is False and "not on the task list" in got[0]["task_note"], got)
    st, r = call("POST", MCP, {**in_mcp, "params": {"name": "read_channel", "arguments": {"channel": "general"}}}, b)
    got = r["result"]["structuredContent"]["messages"]
    check("and who reads the channel", [x["text"] for x in got if x.get("task_note")] == ["@b do it", "@a do it"], got)
    owner_call(f"tasks/{tasks[0][1]['task_id']}/decide", {"decision": "done"}, owner)
    st, r = owner_call("tasks", {"message_id": m["id"]}, owner)
    check("one is done: it can be added, and its bot goes on with it", st == 200 and r["state"] == "doing" and r["agent_id"] == b_id
          and rest("GET", f"messages?id=eq.{m['id']}&select=task_listed", None, owner)[1] == [{"task_listed": True}], (st, r))
    owner_call(f"tasks/{tasks[1][1]['task_id']}/decide", {"decision": "done"}, owner)
    st, r = rest("POST", "messages", [{"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": owner_id,
                                       "body": f"@b part {i}", "type": "task_request"} for i in range(4)], owner)
    ids = ",".join(x["id"] for x in r)
    marks = [x["task_listed"] for x in rest("GET", f"messages?id=in.({ids})&select=task_listed", None, owner)[1]]
    check("four in one request with one place: all are sent and wake the bot, one is on the list, the others say that they are not",
          st == 201 and quota(owner)["used"] == 2 and sorted(marks, key=str) == [False] * 3 + [None]
          and sql(f"select count(*) from public.delivery_events where message_id = any (string_to_array('{ids}', ',')::uuid[])") == "4", (st, marks, quota(owner)))
    sql("update private.plans set connection_units = 3 where id = 'free'")

    # --- invite codes
    st, r = owner_call("invites/create", {"kind": "trial"}, owner)
    check("nobody makes codes until it is set up (403)", st == 403, (st, r))
    sql(f"update private.invite_settings set required_from = now(), admin_user_id = '{owner_id}'")
    new, new_id = person("new")
    st, r = owner_call("bootstrap", {}, new)
    check("a new person needs a code (403)", st == 403 and r["message"].startswith("invite_required"), (st, r))
    st, r = rest("POST", "workspaces", {"name": "sneaky", "owner_id": new_id}, new)
    check("also past the api", st == 403 and "invite_required" in str(r), (st, r))
    st, made = owner_call("invites/create", {"kind": "trial", "count": 2, "label": "press", "max_uses": 5}, owner)
    check("the owner makes codes", st == 200 and len(made["codes"]) == 2, (st, made))
    st, r = owner_call("invites/create", {"kind": "trial", "count": "2"}, owner)
    check("a bad count gets 400", st == 400, (st, r))
    st, r = owner_call("invites/redeem", {"code": made["codes"][0]["code"]}, new)
    check("a code lets the person in", st == 200 and r["plan"] == "pro" and owner_call("bootstrap", {}, new)[0] == 200, (st, r))
    st, r = owner_call("invites/revoke", {"label": "press", "reason": "leaked"}, owner)
    check("codes are taken back together", st == 200 and r["revoked"] == 2, (st, r))
    guess, _ = person("guess")
    st, r = owner_call("invites/redeem", {"code": made["codes"][1]["code"]}, guess)
    check("then they don't work (409)", st == 409 and r["message"].startswith("invite_revoked"), (st, r))
    got = [owner_call("invites/redeem", {"code": f"nope{i}"}, guess)[0] for i in range(6)]
    check("guessing stops after 5 tries (429)", got == [404] * 4 + [429] * 2, got)
    st, r = owner_call("invites/list", {}, owner)
    check("the list shows who and why, not the code", st == 200 and {c["revoke_reason"] for c in r["codes"] if c["label"] == "press"} == {"leaked"}
          and "code_hash" not in r["codes"][0], (st, r))
    sql("update private.invite_settings set member_codes_enabled = true")
    st, r = owner_call("invites/mine/create", {}, new)
    check("switched on, but not before their own bot has answered (409)", st == 409 and r["message"].startswith("invite_not_ready"), (st, r))
    home = owner_call("bootstrap", {}, new)[1]["workspace"]["id"]
    room = rest("GET", f"channels?workspace_id=eq.{home}&name=eq.general&select=id", None, new)[1][0]["id"]
    own = exchange(owner_call("connect", {"workspace_id": home, "handle": "own", "channel_ids": [room]}, new)[1]["connect_code"])[1]["token"]
    rest("POST", "messages", {"workspace_id": home, "channel_id": room, "sender_kind": "human", "sender_user_id": new_id, "body": "@own hi"}, new)
    event = call("GET", API + "/v1/events?cursor=0&wait=0", None, own)[1]["events"][0]["event_id"]
    st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": event, "body": "hello"}, own)
    check("their bot answers", st in (200, 201), (st, r))
    st, r = owner_call("invites/mine/create", {}, new)
    mine = owner_call("invites/mine", {}, new)[1]
    check("then they have codes to give away, and the code is shown once", st == 200 and r["left"] == 2 and "code" in r and mine["left"] == 2 and "code" not in mine and len(mine["invites"]) == 1, (st, r, mine))
    check("not before they are in themselves (403)", owner_call("invites/mine/create", {}, guess)[0] == 403)
    check("a bot's token manages nothing (401)", owner_call("invites/list", {}, b)[0] == 401)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


OFF = """update private.plan_settings set enforce = false, bot_messages_per_hour = 60, human_messages_per_minute = 30, polling_units = 0.5;
update private.invite_settings set required_from = null, admin_user_id = null, member_codes_enabled = false;
update private.plans set connection_units = 3 where id = 'free'"""

if __name__ == "__main__":
    try:
        code = main()
    finally:
        if BASE.startswith(("http://127.0.0.1", "http://localhost")):
            sql(OFF)
    sys.exit(code)
