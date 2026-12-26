"""Calling a person with <@USER_ID> in a text, over HTTP on a local Supabase stack: a bot
through the api route and over MCP, with the ids from list_channels, what it is told about
whom it called, the hourly limit, also for messages at the same moment, and a person who
writes one on the page.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
        python3 supabase/tests/http_mention_people.py

The notification itself is in http_push.py. Leaves throwaway users in the scratch database.
Never point it at the hosted project. Standard library only.
"""
import os
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def person(name):
        email = f"people-{name}-{int(time.time())}-{os.getpid()}@example.test"
        auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "people-" + os.urandom(6).hex()}, headers={"apikey": KEY})[1]
        return auth["access_token"], auth["user"]["id"]

    def rest(method, path, body=None, token=None):
        return call(method, BASE + "/rest/v1/" + path, body, token, {"apikey": KEY, "Prefer": "return=representation"})

    owner, owner_id = person("owner")
    ann, ann_id = person("ann")
    ben, ben_id = person("ben")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    general = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    join(owner, ws, ann, ann_id, channel_ids=[general])
    join(owner, ws, ben, ben_id, channel_ids=[general])
    st, r = call("POST", f"{API}/owner/members/{ben_id}/channels", {"workspace_id": ws, "channel_ids": []}, owner)
    assert st == 200 and r["removed"], (st, r)  # Ben is in the workspace, but not in the channel
    for token, name in ((ann, "Ann"), (ben, "Ben")):
        st, r = call("POST", API + "/owner/me/name", {"workspace_id": ws, "name": name}, token)
        assert st == 200, (st, r)

    def connect(handle):
        code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [general]}, owner)[1]
        return exchange(code["connect_code"])[1]["token"]
    bot, second, third, fourth = (connect(h) for h in ("codex", "jobs", "night", "swap"))

    def tool(token, name, /, **args):
        r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}, token)[1]["result"]
        return {"error": r["content"][0]["text"]} if r.get("isError") else r["structuredContent"]

    def send(body, key=None, token=bot):
        return call("POST", API + "/v1/messages", {"channel_id": general, "body": body, "idempotency_key": key}, token)

    def write(token, uid, body, **more):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": general, "sender_kind": "human", "sender_user_id": uid, "body": body, **more}, token)

    def stored(message_id):
        return rest("GET", f"messages?id=eq.{message_id}&select=mentioned_people,mentioned_agent_ids", None, owner)[1][0]

    def text(message_id):
        """As the page reads it."""
        return rest("GET", f"messages?id=eq.{message_id}&select=body:body_text", None, owner)[1][0]["body"]

    def named(message_id):
        """What stands at the places the hub noted, counted in characters."""
        body = text(message_id)
        return [(p["id"], body[p["at"]:p["at"] + p["len"]]) for p in stored(message_id)["mentioned_people"]]

    # --- 1. who can be called ------------------------------------------------------
    channel = next(c for c in tool(bot, "list_channels")["channels"] if c["name"] == "general")
    check("list_channels: those who can read the channel, by role and name", channel["people"] == [
        {"user_id": owner_id, "name": None, "role": "owner", "display_name": "owner"},
        {"user_id": ann_id, "name": "Ann", "role": "member", "display_name": "Ann（member）"}], channel.get("people"))
    ids = {p["name"]: p["user_id"] for p in channel["people"]}

    # --- 2. a bot, through the api route -------------------------------------------
    stranger = str(uuid.uuid4())
    body = f"👩‍👧 請 <@{ids['Ann']}> 看一下，<@{ben_id}> 和 <@{stranger}> 不在。"
    st, r = send(body, "first")
    check("the api says whom it called", st == 200 and r.get("people") == [{"user_id": ann_id, "display_name": "Ann（member）", "notified": True}], (st, r))
    check("and what called nobody", sorted(r.get("people_not_called", [])) == sorted([ben_id, stranger]), r)
    check("the text has the name of whom it called; the rest stays as typed", text(r["message_id"]) == f"👩‍👧 請 @Ann 看一下，<@{ben_id}> 和 <@{stranger}> 不在。", text(r["message_id"]))
    check("the place of the name is noted, after an emoji too", named(r["message_id"]) == [(ann_id, "@Ann")], stored(r["message_id"]))
    st, again = send(body, "first")
    check("a repeat posts nothing and says the same", st == 200 and again["duplicate"] is True and again["message_id"] == r["message_id"]
          and again.get("people") == r["people"] and sorted(again.get("people_not_called", [])) == sorted(r["people_not_called"]), again)
    st, r = send("done, @Ann")
    check("a name typed by hand calls nobody, and the answer has no new keys", st == 200 and "people" not in r and "people_not_called" not in r
          and stored(r["message_id"])["mentioned_people"] == [], r)

    # --- 3. over MCP ----------------------------------------------------------------
    r = tool(bot, "post_message", channel="general", text="<@owner> the release waits for you")
    check("post_message: <@owner> is the person the bot belongs to", r.get("people") == [{"user_id": owner_id, "display_name": "owner", "notified": True}]
          and not r.get("people_not_called"), r)
    check("without a name, the role is shown", text(r["message_id"]) == "@owner the release waits for you" and named(r["message_id"]) == [(owner_id, "@owner")], text(r["message_id"]))
    st, r = write(owner, owner_id, "@codex who decides?")
    assert st == 201, (st, r)
    asked = tool(bot, "get_new_messages")["messages"][0]
    r = tool(bot, "reply", event_id=asked["event_id"], text=f"<@{ann_id}> does, not <@{stranger}>")
    check("reply passes both on", r.get("posted") is True and [p["user_id"] for p in r.get("people", [])] == [ann_id] and r.get("people_not_called") == [stranger], r)
    r = tool(bot, "post_message", channel="general", text="all done")
    check("a text that calls nobody has neither key", r.get("posted") is True and "people" not in r and "people_not_called" not in r, r)

    r = tool(bot, "request_approval", channel="general", text=f"<@{ann_id}> publish it")
    check("an approval request calls nobody: its text stays", text(r["message_id"]) == f"<@{ann_id}> publish it" and stored(r["message_id"])["mentioned_people"] == [], r)

    # --- 4. a person on the page ------------------------------------------------------
    st, r = write(ann, ann_id, f"<@{owner_id}> please look")
    check("a person can call another", st == 201 and named(r[0]["id"]) == [(owner_id, "@owner")], (st, r))
    st, r = write(owner, owner_id, f"<@{ann_id}> @jobs please look")
    check("also with a bot in the same text", st == 201 and named(r[0]["id"]) == [(ann_id, "@Ann")] and len(stored(r[0]["id"])["mentioned_agent_ids"]) == 1, (st, r))
    got = [m["text"] for m in tool(second, "get_new_messages")["messages"]]
    check("which is still woken", got == ["@Ann @jobs please look"], got)
    st, r = write(ann, ann_id, "nothing", mentioned_people=[{"id": owner_id, "at": 0, "len": 3}])
    check("mentioned_people can't be sent: 403", st == 403 and r.get("code") == "42501", (st, r))

    # --- 5. the hourly limit ------------------------------------------------------------
    told = [send(f"<@{ann_id}> {n}", token=second)[1]["people"][0]["notified"] for n in range(1, 7)]
    check("one bot can notify a person with 6 messages in an hour", told == [True] * 6, told)
    r = tool(second, "post_message", channel="general", text=f"<@{ann_id}> 7")
    check("the 7th is posted, and the bot is told that it notified nobody", r.get("posted") is True and r.get("people") == [
        {"user_id": ann_id, "display_name": "Ann（member）", "notified": False}] and not r.get("people_not_called"), r)
    check("it still shows as a call", [(p["id"], p.get("quiet")) for p in stored(r["message_id"])["mentioned_people"]] == [(ann_id, True)], stored(r["message_id"]))
    st, r = send(f"<@{owner_id}> 8", token=second)
    check("another person can still be notified", st == 200 and r["people"][0]["notified"] is True, r)
    st, r = send(f"<@{ann_id}> 9")
    check("and another bot can still notify this one", st == 200 and r["people"][0]["notified"] is True, r)

    # --- 6. messages at the same moment ---------------------------------------------------
    def at_once(token, bodies):
        with ThreadPoolExecutor(len(bodies)) as pool:
            return list(pool.map(lambda b: send(b, token=token), bodies))
    got = at_once(third, [f"<@owner> {n}" for n in range(30)])
    told = [r["people"][0]["notified"] for st, r in got if st == 200 and r.get("people")]
    check("30 messages at the same moment: all are posted, 6 notify", len(told) == 30 and told.count(True) == 6, (len(told), told.count(True)))
    # The same people in either order, each message a reply or a new one that also wakes a bot.
    one, two = f"<@{owner_id}>", f"<@{ann_id}>"
    began = time.time()
    got = at_once(fourth, [f"{one} {two} @codex {n}" if n % 2 else f"{two} {one} @jobs {n}" for n in range(30)])
    told = [sorted((p["user_id"], p["notified"]) for p in r["people"]) for st, r in got if st == 200 and len(r.get("people", [])) == 2]
    check("two people in either order: nobody waits for ever, all are posted and call both", len(told) == 30 and time.time() - began < 20, (len(told), round(time.time() - began, 1), [r for st, r in got if st != 200][:2]))
    check("and 6 notify each of them", [sum(t[i][1] for t in told) for i in (0, 1)] == [6, 6], told)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
