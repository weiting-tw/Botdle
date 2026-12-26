"""No programs or installers in messages, over HTTP on a local Supabase stack: what the api, the database's REST
interface and MCP answer a bot and a person, for an upload slot and for a message that names an uploaded file by another
name; that nothing of a refused file is stored or posted; that other files go through; and what the real connector does
with a refused file next to a good one. The rule itself, name by name: no_executables.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_no_executables.py

Leaves a throwaway user in the scratch database. Never point it at the hosted project. Standard library only.
"""
import base64
import json
import os
import shlex
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results

PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))
ROOT = Path(__file__).resolve().parents[2]
TEXT = b"hello\n"
MSDOWNLOAD = "application/x-msdownload"


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def fetch(method, url, body=None, headers=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=body, method=method, headers=headers or {}), timeout=60) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def ours(url):  # a signed address uses the name the function has for the hub; go through ours
    return BASE + "/storage/v1/" + url.split("/storage/v1/", 1)[1]


def until(ready, seconds=40):
    end = time.time() + seconds
    while time.time() < end:
        v = ready()
        if v:
            return v
        time.sleep(0.3)
    return None


def told(message, shown):
    """The words say which rule it is, for which file, and what to do."""
    return isinstance(message, str) and f"file_blocked: programs and installers ({shown}) are not allowed" in message \
        and "Don't send this file again" in message and "post a link" in message


class Between(BaseHTTPRequestHandler):
    """Stands between the connector and the hub and notes what it asks. Upload links lead through here too."""
    protocol_version = "HTTP/1.1"
    asked = []

    def pass_on(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.asked.append((self.command, self.path.split("?")[0], body))
        st, h, out = fetch(self.command, BASE + self.path, body or None,
                           {k: v for k, v in self.headers.items() if k.lower() not in ("host", "content-length", "connection", "accept-encoding")})
        if self.path.endswith("/v1/attachments") and st == 200:
            slot = json.loads(out)
            slot["upload_url"] = f"http://{self.headers['Host']}/storage/v1/" + slot["upload_url"].split("/storage/v1/", 1)[1]
            out = json.dumps(slot).encode()
        self.send_response(st)
        self.send_header("Content-Type", h.get("Content-Type", "application/json"))
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_PUT = pass_on

    def log_message(self, *_):
        pass


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email = f"programs-{int(time.time())}-{os.getpid()}@example.test"
    auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "programs-" + os.urandom(6).hex()}, headers={"apikey": KEY})[1]
    owner, owner_id = auth["access_token"], auth["user"]["id"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]

    def rest(method, path, body=None):
        return call(method, f"{BASE}/rest/v1/{path}", body, owner, {"apikey": KEY, "Prefer": "return=representation"})

    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id")[1][0]["id"]
    lab = rest("POST", "channels", {"workspace_id": ws, "name": "lab", "created_by": owner_id})[1][0]["id"]

    def code(handle, channel):
        st, r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [channel]}, owner)
        assert st == 200, r
        return r["connect_code"]

    def say(text, files=(), channel=gen):
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": channel, "sender_kind": "human", "sender_user_id": owner_id,
                                         "body": text, "attachments": list(files)})

    bot = exchange(code("sender", gen))[1]["token"]

    def mcp(tool, **args):
        r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, bot)[1]["result"]
        text = r["content"][-1]["text"]
        return bool(r.get("isError")), text if r.get("isError") else json.loads(text)

    def put(slot, data=TEXT):
        return fetch("PUT", ours(slot["upload_url"]), data, slot["headers"])[0]

    here = lambda: sql(f"select (select count(*) from public.messages where workspace_id = '{ws}') || ' messages, ' || "
                       f"(select count(*) from storage.objects where bucket_id = 'attachments' and name like '{ws}/%') || ' files'")

    # An event for the bot to reply to.
    st, r = say("@sender send me the tool")
    event = until(lambda: mcp("get_new_messages")[1]["messages"])[0]["event_id"]

    # ---- a normal file, all the way through each ----
    slots = {
        "api, bot": lambda name, mime="": call("POST", API + "/v1/attachments", {"channel_id": gen, "name": name, "mime": mime, "size": len(TEXT)}, bot),
        "api, person": lambda name, mime="": call("POST", API + "/owner/attachments", {"channel_id": gen, "name": name, "mime": mime, "size": len(TEXT)}, owner),
    }
    messages = {
        "api, bot": lambda f: call("POST", API + "/v1/messages", {"channel_id": gen, "body": "x", "attachments": [f]}, bot),
        "api, bot's task": lambda f: call("POST", API + "/v1/messages", {"channel_id": gen, "body": "@sender x", "type": "task_request", "goal": "x", "attachments": [f]}, bot),
        "REST, person": lambda f: say("x", [f]),
    }
    files = {}
    for way in slots:
        st, s = slots[way]("install.sh", "application/x-sh")
        check(f"{way}: a script gets a slot, and is uploaded", st == 200 and put(s) == 200, (st, s))
        files[way] = s["attachment"]
    ok = files["api, bot"]
    for way, name in (("api, bot", "api, bot"), ("REST, person", "api, person")):
        st, r = messages[way](files[name])
        got = (r[0] if isinstance(r, list) else r).get("attachments")
        check(f"{way}: and is on a message", st in (200, 201) and [a["name"] for a in got] == ["install.sh"], (st, r))
    made = {}
    err, made["data_base64"] = mcp("attach_file", channel="general", name="notes.txt", data_base64=base64.b64encode(TEXT).decode())
    err2, made["size"] = mcp("attach_file", channel="general", name="src.zip", size=len(TEXT))
    check("MCP: files are taken in both ways", not err and not err2 and put(made["size"]) == 200, made)
    given = [m["attachment"] for m in made.values()]
    err, r = mcp("post_message", channel="general", text="x", attachments=given)
    check("MCP: and are on a message", not err and [a["name"] for a in r["attachments"]] == ["notes.txt", "src.zip"], r)

    # ---- a program: no slot, no message, nothing kept ----
    before = here()
    for what, name, mime, shown in (("by name", "Setup.EXE", "", ".exe"), ("by the last extension", "報告.pdf.exe", "application/pdf", ".exe"),
                                    ("by type", "notes.txt", MSDOWNLOAD, MSDOWNLOAD)):
        for way, slot in slots.items():
            st, r = slot(name, mime)
            check(f"{way}: no slot {what}, and it says what to do", st == 400 and r.get("error") == "bad_request" and told(r["message"], shown) and "upload_url" not in r, (st, r))
        for how, args in (("data_base64", {"data_base64": base64.b64encode(b"MZ").decode()}), ("size", {"size": 2})):
            err, r = mcp("attach_file", channel="general", name=name, **({"mime": mime} if mime else {}), **args)
            check(f"MCP: attach_file with {how} refuses it {what}, and says what to do", err and told(r, shown), r)
    for what, change, shown in (("named as a program", {"name": "setup.exe"}, ".exe"), ("with a dot at the end", {"name": "setup.BAT."}, ".bat"),
                                ("sent as the type of one", {"mime": MSDOWNLOAD}, MSDOWNLOAD)):
        for way, send in messages.items():
            st, r = send({**ok, **change})
            check(f"{way}: no message with an uploaded file {what}", st == 400 and r.get("error", r.get("code")) in ("bad_request", "22023") and told(r["message"], shown), (st, r))
        renamed = {**given[0], **change}
        for tool, args in (("post_message", {"channel": "general"}), ("reply", {"event_id": event})):
            err, r = mcp(tool, text="x", attachments=[given[1], renamed], **args)
            check(f"MCP: {tool} refuses an uploaded file {what}", err and told(r, shown), r)
    check("nothing of that was posted or stored", here() == before, (before, here()))
    err, r = mcp("reply", event_id=event, text="x", attachments=[given[0]])
    check("MCP: the same reply goes through without it", not err and r["posted"] and len(r["attachments"]) == 1, r)

    # ---- the connector as it is, with a program next to a good file ----
    between = ThreadingHTTPServer(("127.0.0.1", 0), Between)
    between.daemon_threads = True
    threading.Thread(target=between.serve_forever, daemon=True).start()
    named = lambda name: [b for _, p, b in Between.asked if p.endswith("/v1/attachments") and json.loads(b).get("name") == name]
    polls = lambda: sum(p.endswith(("/v1/events", "/rpc/connector_sync")) for _, p, _ in Between.asked)
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "reply.py").write_text(
            "import os, pathlib, sys\n"
            "sys.stdin.read()\n"
            "out = pathlib.Path(os.environ['BOTDLE_OUTBOX'])\n"
            "(out / 'a.bat').write_text('echo hi')\n"
            "(out / 'ok.txt').write_text('fine')\n"
            "print('here they are')\n")
        env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{d}/cfg", BOTDLE_STATE_DIR=f"{d}/state", LC_ALL="C.UTF-8", PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")
        with open(f"{d}/log", "w") as log:
            p = subprocess.Popen([sys.executable, "-u", str(ROOT / "connector/botdle.py"), "connect", code("carrier", lab), "--hub", f"http://127.0.0.1:{between.server_port}/functions/v1/api",
                                  "--command", f"{sys.executable} {d}/reply.py", "--interval", "1"], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            until(lambda: p.poll() is not None or polls())
            say("@carrier the files please", channel=lab)
            replies = lambda: rest("GET", f"messages?channel_id=eq.{lab}&sender_kind=eq.agent&select=body:body_text,attachments")[1]
            until(replies)
            seen = polls()
            later = until(lambda: polls() >= seen + 2)
            got = replies()
        finally:
            p.kill()
            p.wait()
            between.shutdown()
        said = (Path(d) / "log").read_text()[-800:]
    m = (got or [{}])[0]
    check("connector: the reply is posted once, with the good file", len(got) == 1 and [a["name"] for a in m["attachments"]] == ["ok.txt"], (got, said))
    check("connector: it says which file is not there, and why", m.get("body") == "here they are\n\n(not attached: a.bat (programs and installers can't be sent))", (m, said))
    check("connector: it asks for the program once, also after it has looked for messages again", later and (len(named("a.bat")), len(named("ok.txt"))) == (1, 1), (later, polls(), said))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
