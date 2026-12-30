"""End-to-end check of private.connector_settings.min_version on a local Supabase stack
(`supabase start`), with the real old connectors from this repo's history: off, they
work; on, they stop by themselves and a service doesn't start them again; the current
one goes on with the same credential; off again, the old one is back. Those that update
themselves, MCP, @echo and a program of one's own notice nothing.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_connector_min_version.py

Sets the line for the whole scratch database and takes it back at the end: run it alone.
Needs the git history. Leaves its throwaway user in the scratch database. Never point it
at the hosted project. Standard library only.
"""
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from http_attachment_sweep import sql
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results

ROOT = Path(__file__).resolve().parent.parent.parent
OLD = {"0.8.0": "fe319bd3", "0.9.0": "31fa6a2e", "0.11.0": "b2bbc812", "0.14.0": "8f84f6ab"}  # 0.14.0: the last that can't update itself
STAY = {"0.15.0": "17366598"}                                                                # the first that can
LINE = "update private.connector_settings set min_version = "


def until(fn, timeout=40):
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
    email = f"min-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "min-" + os.urandom(6).hex()}, headers={"apikey": KEY})
    owner, me = auth["access_token"], auth["user"]["id"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]

    def rest(method, path, body=None):
        st, r = call(method, f"{BASE}/rest/v1/{path}", body, owner, headers={"apikey": KEY, "Prefer": "return=representation"})
        assert st < 300, (st, r)
        return r

    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id")[0]["id"]

    def code(handle):
        return call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]["connect_code"]

    def say(body):
        rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": me, "body": body})

    def answered(text):
        return any(text in m["body"] for m in rest("GET", f"messages?channel_id=eq.{gen}&sender_kind=eq.agent&select=body:body_text"))

    class Bot:
        """One bot on a computer of its own: its credential and state stay, the program can change."""

        def __init__(self, version, program):
            self.version, self.program, self.p = version, program, None
            self.handle = "v" + version.replace(".", "-")
            home = tmp / self.handle
            self.env = dict(os.environ, BOTDLE_CONFIG_DIR=str(home / "cfg"), BOTDLE_STATE_DIR=str(home / "state"), LANG="zh_TW.UTF-8",
                            PYTHONUNBUFFERED="1", PYTHON_KEYRING_BACKEND="keyring.backends.null.Keyring")
            home.mkdir()
            self.out = home / "log"
            subprocess.run([sys.executable, str(program), "connect", code(self.handle), "--profile", self.handle, "--hub", API, "--echo", "--once"],
                           env=self.env, capture_output=True, text=True, timeout=60, check=True)

        def start(self, program=None):
            """As the installed service runs it; a service starts it again unless it ends with 0."""
            with open(self.out, "w") as f:
                self.p = subprocess.Popen([sys.executable, str(program or self.program), "run", "--profile", self.handle, "--echo", "--service",
                                           "--interval", "2"], env=self.env, stdout=f, stderr=subprocess.STDOUT)

        def ended(self, timeout=60):
            try:
                return self.p.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                return "still running"

        def kill(self):
            if self.p and self.p.poll() is None:
                self.p.kill()
                self.p.wait()

        def log(self):
            return self.out.read_text()[-600:]

    def program(version, commit):
        p = tmp / f"botdle-{version}.py"
        got = subprocess.run(["git", "show", f"{commit}:connector/botdle.py"], cwd=ROOT, capture_output=True, text=True)
        assert got.returncode == 0, f"needs the git history (git fetch --unshallow): {got.stderr}"
        assert f'VERSION = "botdle-py/{version}"' in got.stdout, version
        p.write_text(got.stdout)
        return p

    current = ROOT / "connector" / "botdle.py"
    old = [Bot(v, program(v, c)) for v, c in OLD.items()]
    stay = [Bot(v, program(v, c)) for v, c in STAY.items()] + [Bot("current", current)]
    bots = old + stay

    # A program that registered as an old connector once and goes on over MCP and with a name of its own.
    tok = exchange(code("own"))[1]["token"]
    old_name = {"User-Agent": "botdle-py/0.11.0"}
    routes = {"register": ("POST", "register", {"version": "botdle-py/0.11.0"}), "heartbeat": ("POST", "heartbeat", {"self_status": "idle"}),
              "events": ("GET", "events?cursor=0&wait=0", None), "ack": ("POST", "events/ack", {"event_ids": []}),
              "messages": ("POST", "messages", {"channel_id": gen, "body": "own"}), "sessions": ("POST", "sessions", {"channel_id": gen, "session_id": "s"}),
              "tasks": ("GET", "tasks", None)}

    def ask(route, headers):
        m, path, body = routes[route]
        return call(m, f"{API}/v1/{path}", body, tok, headers=headers)

    def sync(name):
        return call("POST", BASE + "/rest/v1/rpc/connector_sync", {"p_token": tok}, headers={"apikey": KEY, "User-Agent": name})

    try:
        # --- off
        got = {r: ask(r, old_name)[0] for r in routes}
        check("off: an old version may do everything", set(got.values()) == {200} and sync("botdle-py/0.11.0")[0] == 200, got)
        for b in bots:
            b.start()
            say(f"@{b.handle} first-{b.handle}")
        for b in bots:
            check(f"off: {b.version} answers", until(lambda: answered(f"first-{b.handle}")), b.log())

        # --- on
        sql(LINE + "'0.15.0'")
        for b in old:
            end = b.ended()
            check(f"on: {b.version} stops by itself, with 0", end == 0, (end, b.log()))
            check(f"on: {b.version} says why on its computer", "太舊" in b.log() and "botdle.com/install.sh" in b.log(), b.log())
            b.start()
            check(f"on: {b.version}, started again, ends at once", b.ended(20) == 0 and "太舊" in b.log(), b.log())
        got = {r: ask(r, old_name) for r in routes}
        check("on: every route answers an old version with 401 and the reason",
              all(st == 401 and r["error"] == "unauthorized" and r["message"].startswith("connector_too_old: ") for st, r in got.values()), got)
        st, r = sync("botdle-py/0.11.0")
        check("on: connector_sync too", st == 401 and r["code"] == "PT401" and r["message"].startswith("connector_too_old: "), (st, r))
        got = {n: (ask("events", {"User-Agent": n})[0], sync(n)[0]) for n in ("botdle-py/0.15.0", "botdle-py/0.18.1", "claude-duet-test/1", "Python-urllib/3.12")}
        check("on: newer versions and other programs are let in", set(got.values()) == {(200, 200)}, got)
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_channels", "arguments": {}}}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        on_record = sql(f"select version from public.connectors c join public.agents a on a.id = c.agent_id where a.workspace_id = '{ws}' and a.handle = 'own'")
        check("on: over MCP the same bot works, whatever version is on record", st == 200 and "general" in str(r) and on_record == "botdle-py/0.11.0", (st, r, on_record))
        for b in stay:
            say(f"@{b.handle} second-{b.handle}")
        for b in stay:
            check(f"on: {b.version} goes on answering", until(lambda: answered(f"second-{b.handle}")) and b.p.poll() is None, b.log())
        say("@echo still there")
        check("on: the hosted @echo answers", until(lambda: answered("still there")))

        # --- updated: the same computer and credential, another program; no new code
        for b in old:
            say(f"@{b.handle} updated-{b.handle}")
            b.start(current)
        for b in old:
            check(f"on: {b.version}, updated, answers without pairing again", until(lambda: answered(f"updated-{b.handle}")), b.log())
        for b in old:
            b.kill()

        # --- off again
        sql(LINE + "null")
        for b in old:
            say(f"@{b.handle} back-{b.handle}")
            b.start()
        for b in old:
            check(f"off again: {b.version} is back", until(lambda: answered(f"back-{b.handle}")), b.log())
    finally:
        sql(LINE + "null")
        for b in bots:
            b.kill()

    bad = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(bad)}/{len(results)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
