"""The same modules in real browsers (macOS, by hand). Run run.sh first, then:

    tests/e2e/.venv/bin/python tests/e2e/browser_proof.py            # every browser that is installed
    tests/e2e/.venv/bin/python tests/e2e/browser_proof.py chrome

Python is alice and the server; the browser is one person, and holds the keys of a second one. The server only listens
on 127.0.0.1. Every browser gets an empty profile in a temporary folder, which is deleted afterwards.
"""
import base64
import contextlib
import http.server
import json
import os
import pathlib
import queue
import re
import subprocess
import sys
import tempfile
import threading
import uuid

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "connector"))

import botdle_e2e as e2e
from kit import Actor, unb64
from test_e2e import find_leaks

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FIREFOX = "/Applications/Firefox.app/Contents/MacOS/firefox"
SERVED = ("web/e2e/", "web/vendor/hpke-1.1.10/", "tests/e2e/")
TYPES = {".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json"}
# The rules of the real page: what they forbid must not be needed here either.
CSP = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]*)">', (ROOT / "web/index.html").read_text("utf-8")).group(1)
TEXT = "Python 寫給瀏覽器 🐻‍❄️"


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.inbox, self.results = {}, queue.Queue()


class Handler(http.server.BaseHTTPRequestHandler):
    def reply(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0].lstrip("/") or "tests/e2e/browser.html"
        file = (ROOT / path).resolve()
        if path == "inbox":
            self.reply(json.dumps(self.server.inbox).encode(), "application/json")
        elif path.startswith(SERVED) and ROOT in file.parents and file.is_file() and file.suffix in TYPES:
            self.reply(file.read_bytes(), TYPES[file.suffix])
        else:
            self.send_error(404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.reply(b"", "text/plain")
        self.server.results.put((self.path[1:], body))

    def log_message(self, *args):
        pass


@contextlib.contextmanager
def running(command, log, env):
    proc = subprocess.Popen(command, stdout=log, stderr=log, env=env)
    try:
        yield
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def chrome(tmp):
    return lambda url: ([CHROME, "--headless=new", "--user-data-dir=" + tmp, "--no-first-run", "--use-mock-keychain",
                         "--no-default-browser-check", "--disable-background-networking", url], None)


def firefox(tmp):
    return lambda url: ([FIREFOX, "--headless", "--no-remote", "--profile", tmp, url], None)


def webkit(tmp):
    binary, store = os.path.join(tmp, "webkit_runner"), str(uuid.uuid4())
    subprocess.run(["swiftc", str(HERE / "webkit_runner.swift"), "-o", binary], check=True)
    # CFFIXED_USER_HOME keeps what WebKit writes in the temporary folder instead of ~/Library.
    env = {**os.environ, "MASTER_KEY": base64.b64encode(os.urandom(16)).decode(), "CFFIXED_USER_HOME": tmp}
    return lambda url: ([binary, url, store], env)


def message_from(envelope):
    header = json.loads(base64.urlsafe_b64decode(envelope["h"] + "=" * (-len(envelope["h"]) % 4)))
    fields = ("channel", "id", "sender", "type", "reply_to", "mentions", "due_at", "reassigns")
    return {"row": {**{k: header[k] for k in fields}, "sender_kind": "person"}, "envelope": envelope}


def prove(name, launcher):
    # Helper processes of a browser may still write after it has ended; that must not hide the real result.
    with tempfile.TemporaryDirectory(prefix="e2e-browser-", **({"ignore_cleanup_errors": True} if sys.version_info >= (3, 10) else {})) as tmp, \
            Server() as server, open(os.path.join(tmp, "browser.log"), "w+", errors="replace") as log:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        command = launcher(tmp)

        def visit(step, *expect):
            args, env = command("http://127.0.0.1:%d/?step=%s" % (server.server_port, step))
            answers = []
            with running(args, log, env):
                for expected in expect or [step]:
                    try:
                        got, body = server.results.get(timeout=90)
                    except queue.Empty:
                        log.seek(0)
                        raise SystemExit("%s: no answer from the page\n%s" % (name, log.read()[-2000:]))
                    if got != expected:
                        raise SystemExit("%s, %s: %s" % (name, step, body))
                    answers.append(body)
            return answers if expect else answers[0]

        try:
            result = visit("vectors")
            if result["wrong"]:
                raise SystemExit("%s, vectors:\n%s" % (name, "\n".join(result["wrong"])))
            print("%s: %d steps of the vectors" % (name, result["steps"]))

            me, other, third, channel = [str(uuid.uuid4()) for _ in range(4)]
            server.inbox = {"me": me, "other": other, "third": third, "channel": channel}
            recovery, made = visit("create", "backup", "reload")
            print(name + ": identity made, stored in IndexedDB, read after a reload; the private keys cannot be exported")

            alice, _ = e2e.create_identity(str(uuid.uuid4()), "person")
            roster = [{**alice.contact, "manage": True}] + [{**c, "manage": False} for c in (made["me"], made["other"])]
            pins = {e2e.ref_of(c): e2e.fingerprint(c) for c in (made["me"], made["other"])}
            room = e2e.Channel.create(alice, channel, roster, pins)
            first = room.pending
            room.accept(e2e.for_member(first, alice.ref))
            message = message_from(room.seal({"type": "text"}, {"text": TEXT}))
            # Given to the page directly; for real, the code and the fingerprints come from outside of Botdle.
            server.inbox.update(code=room.code(), pins={alice.ref: e2e.fingerprint(alice.contact)}, message=message,
                                grant=e2e.for_member(first, me))
            answer = visit("use")
            assert room.open(**message_from(answer["envelope"]))["content"]["text"] == "got: " + TEXT
            print(name + ": restarted, same keys, read Python's message, and Python read the answer")

            second = room.prepare_grant(roster)
            room.accept(e2e.for_member(second, alice.ref))
            server.inbox["next"] = e2e.for_member(second, me)
            signed_out = visit("again")
            assert room.open(**message_from(signed_out["envelope"]))["content"]["text"] == "after the restart"
            print(name + ": channel state survived a restart; a second page with an old copy got StaleError, also after signing out")

            server.inbox.update(recovery, old=signed_out["old"])
            back = visit("signin")
            assert back["contact"] == made["me"] and back["fingerprint"] == e2e.fingerprint(made["me"])
            assert room.open(**message_from(back["envelope"]))["content"]["text"] == "signed in again"
            person = Actor("me", id=me, secret=back["secret"])
            needles = {use: unb64(back["secret"][use]["d"]) for use in ("enc", "sig")}
            needles.update({"key %d" % i: person.channel_key(e2e.for_member(g, me)) for i, g in enumerate((first, second))})
            assert find_leaks(back["kept"], needles) == set(), "what stays after signing out has keys in it"
            print(name + ": signed out: keys and channels are gone, the record that stays has none; signed in with the recovery code, "
                  "and an old roster was refused")
            visit("gone")
            print(name + ": forget() is final, also for that record, and leaves other people alone")
            print(name + ": " + answer["agent"])
        finally:
            server.shutdown()
            log.seek(0)
            if "master key requested" in log.read():
                print(name + ": used a temporary master key, not the keychain")


BROWSERS = {"chrome": (chrome, CHROME), "webkit": (webkit, "/usr/bin/swiftc"), "firefox": (firefox, FIREFOX)}

if __name__ == "__main__":
    for browser in sys.argv[1:] or [b for b, (_, path) in BROWSERS.items() if os.path.exists(path)]:
        prove(browser, BROWSERS[browser][0])
