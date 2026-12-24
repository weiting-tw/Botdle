"""End-to-end check of rpc/connector_sync on a local Supabase stack (`supabase
start`): what the gateway and PostgREST make of the public key, a bot's token and
refusals; the real connector on it, sleeping and killed; and that /v1/events and
the connector from before it work as they did.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_connector_sync.py [older botdle.py ...]

Leaves its throwaway user in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results

ROOT = Path(__file__).resolve().parent.parent.parent
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100


def until(fn, timeout=25):
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.3)
    return False


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    tmp = Path(tempfile.mkdtemp())
    email = f"sync-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "sync-" + os.urandom(6).hex()}, headers={"apikey": KEY})
    owner, me = auth["access_token"], auth["user"]["id"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]

    def rest(method, path, body=None):
        st, r = call(method, f"{BASE}/rest/v1/{path}", body, owner, headers={"apikey": KEY, "Prefer": "return=representation"})
        assert st < 300, (st, r)
        return r

    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id")[0]["id"]

    def bot(handle):
        return call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]["connect_code"]

    def say(body, files=()):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": me,
                                         "body": body, "attachments": list(files)})[0]["id"]

    def answers(text):
        rows = rest("GET", f"messages?channel_id=eq.{gen}&sender_kind=eq.agent&select=body:body_text")
        return sum(text in m["body"] for m in rows)

    tok = exchange(bot("raw"))[1]["token"]
    st, reg = call("POST", API + "/v1/register", {"version": "test/1"}, tok)
    sync = reg.get("sync") or {}
    check("register says where to ask, with a public key", st == 200 and sync.get("path") == "/rest/v1/rpc/connector_sync" and sync.get("apikey"), reg)
    rpc = BASE + "/rest/v1/rpc/connector_sync"
    key = {"apikey": sync.get("apikey") or KEY}

    def ask(token=tok, headers=key, method="POST", **more):
        return call(method, rpc, {"p_token": token, **more}, headers=headers)

    st, r = ask()
    check("the key and the bot's token are enough", st == 200 and r["events"] == [], (st, r))
    st, r = ask(headers={"apikey": "sb_publishable_not_this_one"})
    # The local gateway lets any key through; the hosted one refuses it with an answer of its own.
    check("a wrong key never looks like a revoked bot", (r or {}).get("code") != "PT401", (st, r))
    st, r = ask(token="bdl_wrong")
    check("a wrong token: 401 PT401", st == 401 and r["code"] == "PT401", (st, r))
    st, r = call("GET", f"{rpc}?p_token={tok}", headers=key)
    check("not with GET, where the token would be in the address", st >= 400, (st, r))
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_poll", {"p_token": tok, "p_cursor": 0, "p_limit": 20, "p_touch": True}, headers=key)
    check("the hub's own functions stay closed", st in (401, 403), (st, r))

    # Files: listed by the database, linked by the api function.
    slot = call("POST", API + "/v1/attachments", {"channel_id": gen, "name": "a.png", "mime": "image/png", "size": len(PNG)}, tok)[1]
    urllib.request.urlopen(urllib.request.Request(BASE + "/storage/v1/" + slot["upload_url"].split("/storage/v1/", 1)[1], data=PNG,
                                                  method="PUT", headers=slot["headers"]), timeout=30)
    before = say("a picture", [slot["attachment"]])
    say("@raw look")
    st, r = ask()
    ev = r["events"][0]
    check("an event comes, with the files of the message before it", [m["id"] for m in ev["recent"]] == [before] and list(r["files"]) == [before], r)
    st, f = call("POST", f"{API}/v1/events/{ev['event_id']}/attachments", {"message_ids": [before]}, tok)
    url = ((f.get("files") or {}).get(before) or [{}])[0].get("url") or "/storage/v1/"
    got = urllib.request.urlopen(BASE + "/storage/v1/" + url.split("/storage/v1/", 1)[1], timeout=30).read() if "sign" in url else b""
    check("the api function gives a link that works", got == PNG and f["attachments"] == [], (st, f))
    st, r = ask(p_ack=[ev["event_id"]], p_poll=False)
    check("ACK", r == {"acked": [{"event_id": ev["event_id"], "result": "delivered"}]}, (st, r))

    # The way from before.
    say("@raw the old way")
    st, r = call("GET", API + "/v1/events?cursor=0&wait=5", None, tok)
    ok = [e["message"]["body"] for e in r["events"]] == ["@raw the old way"] and r["events"][0]["message"]["attachments"] == []
    st, a = call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in r["events"]]}, tok)
    st, h = call("POST", API + "/v1/heartbeat", {"self_status": "idle"}, tok)
    check("/v1/events, ack and heartbeat work as before", ok and a["results"][0]["result"] == "delivered" and h["ok"], (r, a, h))

    codes = [ask(p_poll=False)[0] for _ in range(130)]  # more than a minute allows, also across two of them
    check("too many calls: 429", set(codes) == {200, 429}, {c: codes.count(c) for c in set(codes)})

    # Connectors: this one, and an older one on the same hub.
    programs = [("this connector", ROOT / "connector" / "botdle.py", ["--interval", "1"])]
    programs += [(f"older connector {i}", Path(p).resolve(), []) for i, p in enumerate(sys.argv[1:], 1)]
    for n, (name, program, pace) in enumerate(programs):
        handle, home = f"real{n}", tmp / str(n)
        env = dict(os.environ, BOTDLE_CONFIG_DIR=str(home / "cfg"), BOTDLE_STATE_DIR=str(home / "state"),
                   PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")
        run = [sys.executable, str(program), "run", "--profile", handle, "--echo", *pace]
        subprocess.run([sys.executable, str(program), "connect", bot(handle), "--profile", handle, "--hub", API, "--echo", "--once"],
                       env=env, capture_output=True, text=True, timeout=60)
        out = open(tmp / f"{n}.log", "w+")
        log = lambda: Path(out.name).read_text()[-600:]
        p = subprocess.Popen(run, env=env, stdout=out, stderr=subprocess.STDOUT)
        say(f"@{handle} first-{n}")
        check(f"{name} answers", until(lambda: answers(f"first-{n}")), log())
        p.send_signal(signal.SIGKILL)
        p.wait()
        say(f"@{handle} second-{n}")
        p = subprocess.Popen(run + ["--service"], env=env, stdout=out, stderr=subprocess.STDOUT)
        check(f"{name}, killed and started again, answers what came meanwhile", until(lambda: answers(f"second-{n}")), log())
        if n == 0:
            state = json.loads((home / "state" / f"{handle}.state.json").read_text())
            check(f"{name} went over the database", state.get("sync") == sync, state)
        time.sleep(2)
        check(f"{name} answers each once", answers(f"first-{n}") == answers(f"second-{n}") == 1, log())
        conn = rest("GET", f"connectors?select=id,version,status,agents!inner(handle)&agents.handle=eq.{handle}")[0]
        check(f"{name} is online", conn["status"] == "connected", conn)
        st, r = call("POST", f"{API}/owner/connectors/{conn['id']}/revoke", {}, owner)
        try:
            code = p.wait(timeout=40)
        except subprocess.TimeoutExpired:
            code = p.kill()
        check(f"{name} stops once it is revoked", st == 200 and code == 0, (st, code, log()))

    bad = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(bad)}/{len(results)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
