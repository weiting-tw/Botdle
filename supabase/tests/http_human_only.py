"""End-to-end check of human-only bots over HTTP on a local Supabase stack
(`supabase start`): a person's @mention reaches the bot, a bot's does not,
whether it is sent or fetched through the connector API or MCP, and only the
workspace owner can change the setting.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_human_only.py

The `mcp` function must run without the gateway's JWT check, as on the hosted
project: add `[functions.mcp]` with `verify_jwt = false` to the stack's
config.toml. Leaves its throwaway users in the scratch database. Never point it
at the hosted project. Standard library only.
"""
import json
import os
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user,
                    headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"human-only-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "human-only-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        user = auth["access_token"]
        ws = call("POST", API + "/owner/bootstrap", {}, user)[1]["workspace"]["id"]
        gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, user)[1][0]["id"]
        return user, auth["user"]["id"], ws, gen

    def bot(user, ws, gen, handle):
        r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, user)[1]
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def mcp(tok, tool, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                   "params": {"name": tool, "arguments": args}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        assert st == 200 and not r["result"].get("isError"), (st, r)
        return json.loads(r["result"]["content"][-1]["text"])

    def api_events(tok):
        evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, tok)[1]["events"]
        call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in evs]}, tok)
        return [e["message"]["body"] for e in evs]

    def mcp_events(tok):
        return [m["text"] for m in mcp(tok, "get_new_messages")["messages"]]

    owner, owner_id, ws, gen = person("owner")
    admin, admin_id, ws2, gen2 = person("admin")
    st, r = rest("POST", "workspace_members", {"workspace_id": ws, "user_id": admin_id, "role": "admin"}, owner)
    assert st == 201, (st, r)
    boss, boss_id = bot(owner, ws, gen, "boss")
    helper, _ = bot(owner, ws, gen, "helper")
    plain, _ = bot(owner, ws, gen, "plain")
    boss2, _ = bot(admin, ws2, gen2, "boss")
    helper2, _ = bot(admin, ws2, gen2, "helper")

    def say(body):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human",
                                          "sender_user_id": owner_id, "body": body}, owner)
        assert st == 201, (st, r)

    # Who may change it.
    url = f"{API}/owner/agents/{boss_id}/human-only"
    st, r = call("POST", url, {"human_only": True}, admin)
    check("an admin who is not the owner gets 403", st == 403, (st, r))
    st, r = call("POST", url, {"human_only": True}, boss)
    check("a bot's own token gets 401", st == 401, (st, r))
    st, r = rest("PATCH", f"agents?id=eq.{boss_id}", {"human_only": True}, admin)
    check("an admin cannot set it through the table", st == 403, (st, r))
    st, r = call("POST", url, {"human_only": "yes"}, owner)
    check("a value that is not a boolean gets 400", st == 400, (st, r))
    st, r = call("POST", url, {"human_only": True}, owner)
    check("the owner turns it on", st == 200 and r["human_only"] is True, (st, r))
    st, r = call("POST", url, {"human_only": False}, admin)
    check("an admin cannot turn it off either", st == 403, (st, r))

    # A bot's @mention, sent each way a bot can send.
    def bot_sends(tag):
        call("POST", API + "/v1/messages", {"channel_id": gen, "body": f"@boss @plain {tag} api post"}, helper)
        mcp(helper, "post_message", channel="general", text=f"@boss @plain {tag} mcp post")
        say(f"@helper {tag} for api")
        ev = call("GET", API + "/v1/events?cursor=0&wait=0", None, helper)[1]["events"][0]["event_id"]
        st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": ev, "body": f"@boss @plain {tag} api reply"}, helper)
        assert st == 200, (st, r)
        say(f"@helper {tag} for mcp")
        ev = mcp(helper, "get_new_messages")["messages"][0]["event_id"]
        mcp(helper, "reply", event_id=ev, text=f"@boss @plain {tag} mcp reply")
        return [f"@boss @plain {tag} {how}" for how in ("api post", "mcp post", "api reply", "mcp reply")]

    for how, fetch in (("the connector API", api_events), ("MCP", mcp_events)):
        sent = bot_sends(how)
        got = fetch(boss)
        check(f"fetching with {how}: nothing a bot sent reaches a human-only bot", got == [], got)
        got = fetch(plain)
        check(f"fetching with {how}: an ordinary bot gets all four", got == sent, got)
        say(f"@boss from a person, {how}")
        got = fetch(boss)
        check(f"fetching with {how}: a person's @mention reaches it", got == [f"@boss from a person, {how}"], got)

    log = rest("GET", f"message_state_log?channel_id=eq.{gen}&reason_code=eq.human_only&select=id,detail", None, owner)[1]
    check("the owner sees why in the status chain", isinstance(log, list) and len(log) == 8
          and all(x["detail"]["agent_id"] == boss_id for x in log), log)
    texts = [m["text"] for m in mcp(boss, "read_channel", channel="general", limit=50)["messages"]]
    check("a human-only bot still reads bot messages in the channel", "@boss @plain MCP mcp post" in texts, texts)

    call("POST", API + "/v1/messages", {"channel_id": gen2, "body": "@boss other workspace"}, helper2)
    got = api_events(boss2)
    check("the same handle in another workspace is not affected", got == ["@boss other workspace"], got)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
