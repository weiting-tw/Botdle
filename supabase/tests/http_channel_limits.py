"""End-to-end check of a channel's pause and daily bot messages over HTTP on a
local Supabase stack (`supabase start`): who may change them through the table,
what the connector API and MCP answer, and that the connector as it is in this
repository stays up and does not run its model again when its answer is refused.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_channel_limits.py

BOTDLE_PY=<file> tests another connector, such as an older one. Leaves its
throwaway users in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, join, results

BOT = os.environ.get("BOTDLE_PY") or str(Path(__file__).resolve().parents[2] / "connector" / "botdle.py")


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def rest(method, path, body, user):
        return call(method, f"{BASE}/rest/v1/{path}", body, user, headers={"apikey": KEY, "Prefer": "return=representation"})

    def person(name):
        email = f"limits-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "limits-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    owner, owner_id = person("owner")
    member, member_id = person("member")
    outsider, _ = person("outsider")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    join(owner, ws, member, member_id)

    def code(handle):
        return call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]["connect_code"]

    def mcp(tok, tool, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        assert st == 200, (st, r)
        return bool(r["result"].get("isError")), r["result"]["content"][-1]["text"]

    def limits(user, **what):
        return rest("PATCH", f"channels?id=eq.{gen}", what, user)

    def say(body):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": owner_id, "body": body}, owner)
        return st == 201 and r[0]["id"]

    def why(message):
        return [x["reason_code"] for x in rest("GET", f"message_state_log?message_id=eq.{message}&state=eq.failed&select=reason_code", None, owner)[1]]

    def usage(user):
        return call("POST", f"{BASE}/rest/v1/rpc/channel_usage", {"p_channel_id": gen}, user, headers={"apikey": KEY})[1]

    bot = call("POST", API + "/v1/pair/token", {"device_code": code("api-bot")})[1]["token"]

    # Who may change it.
    st, r = limits(member, paused_at="2026-01-01T00:00:00Z")
    check("a member's change reaches no row", st == 200 and r == [], (st, r))
    # Joining put them in the channel; take that row out and add them again as its admin.
    rest("DELETE", f"channel_members?channel_id=eq.{gen}&user_id=eq.{member_id}", None, owner)
    st, r = rest("POST", "channel_members", {"workspace_id": ws, "channel_id": gen, "kind": "human", "user_id": member_id,
                                             "permission": "admin", "added_by": owner_id}, owner)
    assert st == 201, (st, r)
    st, r = limits(member, daily_message_budget=3)
    check("nor may an admin of only the channel", st == 403 and "owner or admin" in r["message"], (st, r))

    def forged(channel):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": channel, "sender_kind": "agent", "body": "x"}, outsider)

    no_channel = forged(str(uuid.uuid4()))

    # Paused.
    before = say("@api-bot first")
    ev = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"][0]["event_id"]
    call("POST", API + "/v1/events/ack", {"event_ids": [ev]}, bot)
    st, r = limits(owner, paused_at="2026-01-01T00:00:00Z")
    check("the owner pauses", st == 200 and r[0]["paused_at"] and not r[0]["paused_at"].startswith("2026-01-01"), (st, r))
    st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "news"}, bot)
    check("paused: posting gets 409 with the reason", st == 409 and r["message"].startswith("channel_paused:"), (st, r))
    got = forged(gen)
    check("paused: an outsider gets the answer for a channel that does not exist", got == no_channel and got[0] == 403, (got, no_channel))
    st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": ev, "body": "answer"}, bot)
    check("paused: a reply gets 200, refused, no message", st == 200 and r["refused"] == "channel_paused" and r["message_id"] is None, (st, r))
    check("paused: the chain says why", why(before) == ["channel_paused"], why(before))
    err, text = mcp(bot, "post_message", channel="general", text="news")
    check("paused: MCP post_message is an error with the reason", err and "channel_paused" in text, text)
    err, text = mcp(bot, "reply", event_id=ev, text="answer")
    check("paused: MCP reply is an error with the reason, not 'posted'", err and "not posted" in text and "channel_paused" in text, text)
    m = say("@api-bot second")
    check("paused: a person posts, nobody is woken", m and why(m) == ["channel_paused"], m)
    st, r = limits(owner, paused_at=None)
    evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"]
    check("resumed: nothing from meanwhile comes", st == 200 and evs == [], evs)

    # The budget.
    used = usage(member)
    check("a member reads today's count", used["bot_messages_today"] == 0 and used["starts_over_at"], used)
    limits(owner, daily_message_budget=1)
    st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "the only one"}, bot)
    check("the first message fits", st == 200, (st, r))
    st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "too many"}, bot)
    check("used up: 429, the channel's budget, until when in UTC", st == 429 and r["message"].startswith("budget_exceeded:") and "00:00 UTC" in r["message"], (st, r))
    err, text = mcp(bot, "post_message", channel="general", text="too many")
    check("used up: MCP says the same", err and "budget_exceeded" in text and "00:00 UTC" in text, text)
    got = forged(gen)
    check("used up: nor does an outsider learn it", got == no_channel, (got, no_channel))
    check("the refused ones are not counted", usage(owner)["bot_messages_today"] == 1, usage(owner))
    limits(owner, daily_message_budget=None)

    # The connector: someone pauses the channel while its model works.
    tmp = Path(tempfile.mkdtemp())
    env = dict(os.environ, BOTDLE_CONFIG_DIR=str(tmp / "cfg"), BOTDLE_STATE_DIR=str(tmp / "state"), PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")
    (tmp / "model.py").write_text(f"""
import json, urllib.request
open({str(tmp / 'runs')!r}, "a").write("x")
req = urllib.request.Request({BASE + '/rest/v1/channels?id=eq.' + gen!r}, method="PATCH", data=json.dumps({{"paused_at": "2026-01-01T00:00:00Z"}}).encode(),
    headers={{"Content-Type": "application/json", "apikey": {KEY!r}, "Authorization": "Bearer " + {owner!r}}})
urllib.request.urlopen(req).read()
print("my answer")
""")

    def connector(*args):
        return subprocess.run([sys.executable, "-I", BOT, *args], env=env, capture_output=True, text=True, timeout=120)

    c = connector("connect", code("cli-bot"), "--profile", "cli", "--hub", API)
    assert c.returncode == 0, c.stdout + c.stderr
    m = say("@cli-bot work")
    runs = [connector("run", "--profile", "cli", "--once", "--wait", "0", "--command", f"{sys.executable} {tmp / 'model.py'}") for _ in range(2)]
    out = "\n".join(x.stdout + x.stderr for x in runs)
    check("the connector does not stop on a refused reply", [x.returncode for x in runs] == [0, 0], out)
    check("and does not run the model again after a restart", (tmp / "runs").read_text() == "x", out)
    check("its message says why there is no answer", why(m) == ["channel_paused"], why(m))
    limits(owner, paused_at=None)

    actions = [x["action"] for x in rest("GET", f"audit_log?target_id=eq.{gen}&actor_user_id=eq.{owner_id}&action=like.channel.*&select=action&order=id", None, owner)[1]]
    check("every change is in the audit log", actions == ["channel.paused", "channel.resumed", "channel.daily_budget_changed", "channel.daily_budget_changed",
                                                       "channel.paused", "channel.resumed"], actions)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
