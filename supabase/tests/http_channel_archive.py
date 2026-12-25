"""End-to-end check of archiving, restoring and deleting a channel over HTTP on a
local Supabase stack (`supabase start`): the two owner routes, what the table
refuses, what the connector API and MCP answer, and that the connector as it is in
this repository does not run its model again when the channel is archived or
deleted while it works.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_channel_archive.py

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
        email = f"archive-{name}-{int(time.time())}-{os.getpid()}@example.test"
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "archive-" + os.urandom(6).hex()},
                       headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    owner, owner_id = person("owner")
    member, member_id = person("member")
    outsider, _ = person("outsider")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]

    def channel(name):
        st, r = rest("POST", "channels", {"workspace_id": ws, "name": name, "created_by": owner_id}, owner)
        assert st == 201, (st, r)
        return r[0]["id"]

    side = channel("side")
    join(owner, ws, member, member_id)

    def code(handle, *channels):
        return call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen, *channels]}, owner)[1]["connect_code"]

    def mcp(tok, tool, **args):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        assert st == 200, (st, r)
        return bool(r["result"].get("isError")), r["result"]["content"][-1]["text"]

    def archive(user, ch, on=True):
        return call("POST", f"{API}/owner/channels/{ch}/archive", {"archived": on}, user)

    def delete(user, ch, name):
        return call("POST", f"{API}/owner/channels/{ch}/delete", {"name": name}, user)

    def say(ch, body, user=owner, user_id=owner_id):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": ch, "sender_kind": "human", "sender_user_id": user_id, "body": body}, user)

    def why(message):
        return [x["reason_code"] for x in rest("GET", f"message_state_log?message_id=eq.{message}&state=eq.failed&select=reason_code", None, owner)[1]]

    bot = call("POST", API + "/v1/pair/token", {"device_code": code("api-bot", side)})[1]["token"]

    # The table and the routes.
    st, r = rest("DELETE", f"channels?id=eq.{side}", None, owner)
    check("the owner cannot delete the row", st == 403, (st, r))
    st, r = rest("PATCH", f"channels?id=eq.{side}", {"archived_at": "2026-01-01T00:00:00Z"}, owner)
    check("nor set archived_at", st == 403, (st, r))
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_archive_channel", {"p_user_id": owner_id, "p_channel_id": side, "p_archived": True}, owner,
                 headers={"apikey": KEY})
    check("nor call the hub's function", st in (401, 403, 404), (st, r))
    st, r = archive(member, side)
    check("a member: 403", st == 403 and r["error"] == "forbidden", (st, r))
    st, r = archive(outsider, side)
    check("an outsider: 404, as for no channel", st == 404 and r == archive(outsider, str(uuid.uuid4()))[1], (st, r))
    for tok, what in ((bot, "a bot's token"), (None, "nobody")):
        st, r = archive(tok, side)
        check(f"{what}: 401", st == 401, (st, r))
    for bad in ("yes", None, 1):
        st, r = archive(owner, side, bad)
        check(f"archived: {bad!r} is 400", st == 400, (st, r))
    st, r = archive(owner, gen)
    check("the default channel: 409 with the reason", st == 409 and r["message"].startswith("default_channel:"), (st, r))

    # Archived.
    st, r = say(side, "@api-bot first")
    first = r[0]["id"]
    ev = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"][0]["event_id"]
    call("POST", API + "/v1/events/ack", {"event_ids": [ev]}, bot)
    waits = say(side, "@api-bot second")[1][0]["id"]
    st, r = archive(owner, side)
    check("the owner archives", st == 200 and r["changed"] is True and r["archived_at"], (st, r))
    st, r = archive(owner, side)
    check("again: 200, unchanged", st == 200 and r["changed"] is False, (st, r))
    check("what waited says why it ended", why(waits) == ["channel_archived"], why(waits))
    st, r = say(side, "hello?")
    check("the owner cannot post", st == 403, (st, r))
    st, r = rest("GET", f"messages?channel_id=eq.{side}&select=id", None, member)
    check("a member still reads", st == 200 and {first, waits} <= {x["id"] for x in r}, (st, r))
    st, r = call("POST", API + "/owner/attachments", {"channel_id": side, "name": "a.txt", "mime": "text/plain", "size": 3}, owner)
    check("no upload for people: 403", st == 403, (st, r))

    evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"]
    check("the bot gets nothing", evs == [], evs)
    st, r = call("POST", API + "/v1/register", {"version": "test/1"}, bot)
    check("it registers without the channel", st == 200 and [c["id"] for c in r["channels"]] == [gen], (st, r))
    st, r = call("POST", API + "/v1/messages", {"channel_id": side, "body": "news"}, bot)
    check("posting: 409 with the reason", st == 409 and r["message"].startswith("channel_archived:"), (st, r))
    st, r = call("POST", API + "/v1/attachments", {"channel_id": side, "name": "a.txt", "mime": "text/plain", "size": 3}, bot)
    check("an upload: 409 with the reason", st == 409 and r["message"].startswith("channel_archived:"), (st, r))
    st, r = call("POST", API + "/v1/attachments", {"reply_to_event_id": ev, "name": "a.txt", "mime": "text/plain", "size": 3}, bot)
    check("an upload for a reply: 403 with the reason", st == 403 and r["message"].startswith("channel_archived:"), (st, r))
    st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": ev, "body": "answer"}, bot)
    check("a reply: 200, refused, no message", st == 200 and r["refused"] == "channel_archived" and r["message_id"] is None, (st, r))
    check("the chain says why", why(first) == ["channel_archived"], why(first))
    err, text = mcp(bot, "reply", event_id=ev, text="answer")
    check("MCP reply is an error with the reason, not 'posted'", err and "not posted" in text and "channel_archived" in text, text)
    err, text = mcp(bot, "list_channels")
    check("MCP list_channels leaves it out", not err and [c["name"] for c in json.loads(text)["channels"]] == ["general"], text)
    for tool, args in (("post_message", {"text": "news"}), ("read_channel", {})):
        err, text = mcp(bot, tool, channel="side", **args)
        check(f"MCP {tool} says that it may be archived", err and "archived" in text, text)

    # Restored.
    st, r = archive(owner, side, False)
    check("the owner restores", st == 200 and r["changed"] is True and r["archived_at"] is None, (st, r))
    st, r = say(side, "@api-bot welcome back")
    evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"]
    check("a new mention comes, nothing from before", st == 201 and [e["message"]["id"] for e in evs] == [r[0]["id"]], evs)
    st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": evs[0]["event_id"], "body": "thanks"}, bot)
    check("the bot answers", st == 200 and r["message_id"], (st, r))

    # Deleted.
    st, r = delete(owner, side, "Side")
    check("another name: 400 with the reason", st == 400 and r["message"].startswith("name_mismatch:"), (st, r))
    st, r = delete(owner, side, 5)
    check("a name that is no text: 400", st == 400, (st, r))
    st, r = delete(owner, gen, "general")
    check("the default channel: 409", st == 409 and r["message"].startswith("default_channel:"), (st, r))
    st, r = delete(member, side, "side")
    check("a member: 403", st == 403, (st, r))
    st, r = rest("POST", "channels", {"workspace_id": ws, "name": "own", "created_by": member_id}, member)
    assert st == 201, (st, r)
    own = r[0]["id"]
    st, r = archive(member, own)
    check("who made a channel archives it", st == 200 and r["changed"] is True, (st, r))
    st, r = delete(member, own, "own")
    check("but does not delete it: 403 with the reason", st == 403 and r["message"] == "workspace owner or admin required", (st, r))
    n = len(rest("GET", f"messages?channel_id=eq.{side}&select=id", None, owner)[1])
    st, r = delete(owner, side, "side")
    check("the owner deletes it", st == 200 and r["deleted"] is True and r["messages"] == n and r["files"] == 0, (st, r, n))
    left = [rest("GET", f"{x}=eq.{side}&select=id", None, owner)[1] for x in ("channels?id", "messages?channel_id")]
    check("nothing is left of it", left == [[], []], left)
    actions = [x["action"] for x in rest("GET", f"audit_log?target_id=eq.{side}&actor_user_id=eq.{owner_id}&select=action&order=id", None, owner)[1]]
    check("the audit log keeps all of it", actions == ["channel.archived", "channel.restored", "channel.deleted"], actions)

    # The connector: someone archives, or deletes, the channel while its model
    # works. It has a file for its answer, which it uploads first.
    tmp = Path(tempfile.mkdtemp())
    env = dict(os.environ, BOTDLE_CONFIG_DIR=str(tmp / "cfg"), BOTDLE_STATE_DIR=str(tmp / "state"), PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")

    def connector(*args):
        return subprocess.run([sys.executable, "-I", BOT, *args], env=env, capture_output=True, text=True, timeout=120)

    for route, body in (("archive", {"archived": True}), ("delete", {"name": "work-delete"})):
        ch = channel("work-" + route)
        (tmp / "model.py").write_text(f"""
import json, os, urllib.request
open({str(tmp / route)!r}, "a").write("x")
open(os.path.join(os.environ["BOTDLE_OUTBOX"], "result.txt"), "w").write("result")
req = urllib.request.Request({f'{API}/owner/channels/{ch}/{route}'!r}, method="POST", data=json.dumps({body!r}).encode(),
    headers={{"Content-Type": "application/json", "Authorization": "Bearer " + {owner!r}}})
urllib.request.urlopen(req).read()
print("my answer")
""")
        c = connector("connect", code("cli-" + route, ch), "--profile", route, "--hub", API)
        assert c.returncode == 0, c.stdout + c.stderr
        m = say(ch, f"@cli-{route} work")[1][0]["id"]
        runs = [connector("run", "--profile", route, "--once", "--wait", "0", "--command", f"{sys.executable} {tmp / 'model.py'}") for _ in range(2)]
        out = "\n".join(x.stdout + x.stderr for x in runs)
        check(f"{route}: the model runs once, also after a restart", (tmp / route).read_text() == "x", out)
        if route == "archive":
            check("archive: the connector does not stop", [x.returncode for x in runs] == [0, 0], out)
            check("archive: its message says why there is no answer", why(m) == ["channel_archived"], why(m))
        else:
            # It stops once, on "event not found"; started again it skips the event.
            check("delete: started again, the connector goes on", runs[1].returncode == 0, out)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
