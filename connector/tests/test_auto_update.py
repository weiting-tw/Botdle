"""Offline tests for the connector's automatic update against the mock hub.

    python3 connector/tests/test_auto_update.py [part of a scenario's name ...]

Each scenario has a HOME of its own, a copy of botdle.py with the release URL,
the keys and the waiting times replaced, a local release server and real
ssh-keygen signatures and processes. Nothing on this machine is touched.
"""
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import sk_sign  # noqa: E402
from mock_hub import EDGE, State, make_handler  # noqa: E402

SOURCE = (HERE.parent / "botdle.py").read_text()
NOW = re.search(r'^VERSION = "botdle-py/(.*)"$', SOURCE, re.M).group(1)
NEW, NEWER, OLD = "9.0.0", "9.1.0", "0.0.1"
OS_CAP = {"darwin": "os:macos", "linux": "os:linux"}[sys.platform]
TMP = Path(tempfile.mkdtemp(prefix="botdle-auto-update-"))
FAST = {"FIRST_CHECK": "(0.1, 0.2)", "CHECK_EVERY": "(1, 1.5)", "FOLLOW_AFTER": "(0.5, 1)", "TRIAL_TIME": "20", "TRIAL_MAX": "30"}
LATER = dict(FAST, FIRST_CHECK="(900, 900)")       # no check of its own during the test
results = []


def check(name, ok, info=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "\n     " + str(info)[-1500:]), flush=True)


def until(cond, timeout=25):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def swap(src, old, new):
    assert src.count(old) == 1, f"{src.count(old)} x {old!r}"
    return src.replace(old, new)


def key(name, *kind):
    f = TMP / name
    subprocess.run(["ssh-keygen", "-q", "-t", *(kind or ("ed25519",)), "-N", "", "-C", "test", "-f", str(f)], check=True)
    return f, " ".join(f.with_suffix(".pub").read_text().split()[:2])


def sign(data, keyfile, namespace="botdle-connector"):
    return subprocess.run(["ssh-keygen", "-Y", "sign", "-n", namespace, "-f", str(keyfile)], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True).stdout + data


class Release:
    """The place the release file is published."""

    def __init__(self):
        self.body, self.hits, self.answers, self.cut, self.missing, self.go_http = b"", 0, [], False, False, False
        self.on_get = None          # called before each answer
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                outer.hits += 1
                if outer.on_get:
                    outer.on_get()
                etag = '"' + hashlib.sha256(outer.body).hexdigest()[:16] + '"'
                missing = outer.missing[min(outer.hits, len(outer.missing)) - 1] if isinstance(outer.missing, list) else outer.missing    # a list: in turn, the last one for good
                code = missing if missing else 304 if self.headers.get("If-None-Match") == etag else 200
                outer.answers.append(code)
                self.send_response(code)
                self.send_header("ETag", etag)
                self.send_header("Content-Length", str(len(outer.body) if code == 200 else 0))
                self.end_headers()
                if code == 200:
                    self.wfile.write(outer.body[:len(outer.body) // 2] if outer.cut else outer.body)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}/botdle.py.signed"


class HubState(State):
    def __init__(self, sync=False):
        super().__init__(sync=sync)
        self.token = "bdl_mocktoken"
        self.down, self.down_for, self.extra_fields, self.seen = False, "", {}, []
        self.on_register = None     # called with the version that registers
        self.refused = {}           # event id -> (status, body) for every reply to it
        self.no_failed = {}         # and for every report that it failed
        make = make_handler(self)
        st = self

        class H(make):
            def _send(self, code, obj):
                if code == 200 and st.extra_fields:
                    obj = dict(obj, **st.extra_fields)
                super()._send(code, obj)

            def _body(self):
                self.sent = super()._body()
                return self.sent

            def _auth(self):
                answer = st.refused.get(self.sent.get("reply_to_event_id")) if self.command == "POST" else None
                if self.command == "POST" and len(self.sent.get("body") or "") > 32000:
                    answer = (500, {"error": "internal_error", "message": "internal error"})     # as the hub does
                if self.command == "POST" and self.sent.get("state") == "failed":
                    answer = st.no_failed.get(int(self.path.split("/")[3]))
                if answer:
                    self._send(*answer)
                return not answer and super()._auth()

            def _down(self):
                who = (self.headers.get("User-Agent") or "").split("/")[-1]
                st.seen.append((who, self.path.split("?")[0]))
                if who == st.down_for:
                    st.down = True
                if st.down:
                    self.rfile.read(int(self.headers.get("Content-Length") or 0))
                    self._send(503, {"error": "down", "message": "down"})
                elif self.path == "/v1/register" and st.on_register:
                    st.on_register(who)
                return st.down

            def do_GET(self):
                self._down() or super().do_GET()

            def do_POST(self):
                self._down() or super().do_POST()
        srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{srv.server_address[1]}"

    def caps(self):
        return next((b["capabilities"] for m, p, b in reversed(self.edge_calls) if p == "/v1/register"), None)

    def replies(self, eid):
        return [m["body"] for m in self.messages if m["event"] == eid]


class Machine:
    """A computer with a managed install and one bot per name."""

    def __init__(self, name, keys, bots=("one",), folder=".botdle", consts=FAST, ssh="/usr/bin/ssh-keygen", sync=False):
        self.home = TMP / name
        self.dir = self.home / folder
        self.dir.mkdir(parents=True)
        self.release, self.keys, self.consts, self.ssh = Release(), keys, consts, ssh
        self.prog, self.shared = self.dir / "botdle.py", self.dir / ".auto-update.json"
        self.procs = []
        self.hubs = {b: HubState(sync) for b in bots}
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("BOTDLE_") and k != "XPC_SERVICE_NAME"}
        self.env.update(HOME=str(self.home), BOTDLE_CONFIG_DIR=str(self.home / "cfg"),
                        BOTDLE_STATE_DIR=str(self.home / "state"), PYTHONUNBUFFERED="1")
        (self.home / "cfg").mkdir()
        for b, hub in self.hubs.items():
            (self.home / "cfg" / f"{b}.json").write_text(json.dumps(
                {"hub": hub.base + (EDGE if sync else ""), "token": hub.token, "connector_id": "conn-1", "capabilities": ["echo"]}))
        self.prog.write_bytes(self.build(NOW))
        self.prog.chmod(0o755)

    def build(self, version, *edits):
        src = swap(SOURCE, f'VERSION = "botdle-py/{NOW}"', f'VERSION = "botdle-py/{version}"')
        src = re.sub(r'^RELEASE_URL = .*$', f'RELEASE_URL = "{self.release.url}"', src, flags=re.M)
        src, n = re.subn(r"^RELEASE_KEYS = \(.*?\)$", lambda _: f"RELEASE_KEYS = {tuple(self.keys)!r}", src, flags=re.M | re.S)
        assert n == 1
        src = swap(src, 'SSH_KEYGEN = "/usr/bin/ssh-keygen"', f'SSH_KEYGEN = "{self.ssh}"')
        src = swap(src, 'startswith("https://")', 'startswith("http://")')
        for k, v in self.consts.items():
            src, n = re.subn(rf"^{k} = .*$", f"{k} = {v}", src, flags=re.M)
            assert n == 1, k
        src = swap(src, "def cmd_run(a):\n", "def cmd_run(a):\n    print('PID', os.getpid(), VERSION, 'trial' if getattr(a, 'trial', None) else 'bot')\n")
        for old, new in edits:
            src = swap(src, old, new)
        return src.encode()

    def cmd(self, *args, **kw):
        return subprocess.run([sys.executable, str(self.prog), *args], env=self.env, capture_output=True, text=True, timeout=40, **kw)

    def start(self, bot="one", *how, cmd="run"):
        how = how or ("--echo",)
        with open(self.home / f"{bot}.log", "a") as out:
            p = subprocess.Popen([sys.executable, str(self.prog), cmd, "--profile", bot, *how, "--wait", "0", "--interval", "0.2"],
                                 env=self.env, cwd=self.home, stdin=subprocess.DEVNULL, stdout=out, stderr=out)
        self.procs.append(p)
        return p

    def log(self, bot="one"):
        f = self.home / f"{bot}.log"
        return f.read_text() if f.exists() else ""

    def version(self):
        return re.search(r'^VERSION = "botdle-py/(.*)"$', self.prog.read_text(), re.M).group(1)

    def state(self):
        return json.loads(self.shared.read_text()) if self.shared.exists() else {}

    def set_state(self, **kw):
        """Under the bots' own lock and in one step, so that neither side loses what the other wrote."""
        with open(self.dir / ".auto-update.lock", "a") as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            new = self.shared.with_suffix(".test")
            new.write_text(json.dumps({**self.state(), **kw}))
            os.replace(new, self.shared)

    def on(self, p, version, bot="one"):
        """Whether process p itself now runs that version."""
        return p.poll() is None and f"PID {p.pid} botdle-py/{version} bot" in self.log(bot)

    def ask(self, text, bot="one", timeout=25, **extra):
        hub = self.hubs[bot]
        e = hub.post_human(text, extra=extra)
        until(lambda: hub.replies(e) or hub.events[e]["state"] == "failed", timeout)
        time.sleep(0.3)
        return hub.replies(e)

    def trials(self, version, bot="one"):
        return len(re.findall(rf"PID \d+ botdle-py/{re.escape(version)} trial", self.log(bot)))

    def pending(self, bot="one"):
        return json.loads((self.home / "state" / f"{bot}.state.json").read_text())["pending"]

    def script(self, seconds):
        """Arguments of a bot whose answers take that long."""
        f = self.home / "slow.py"
        f.write_text(f"import sys, time\ntime.sleep({seconds})\nprint('slow ' + sys.stdin.read())\n")
        return "--command", f"{sys.executable} {f}"

    def close(self):
        for p in self.procs:
            if p.poll() is None:
                p.terminate()
        for p in self.procs:
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()
        self.release.srv.shutdown()


SCENARIOS = []


def scenario(**setup):
    def add(fn):
        def run():
            name = fn.__name__
            m = None
            try:
                opts = dict(setup)
                m = Machine(name, opts.pop("keys", [KEY]), **opts)
                before = len(results)
                fn(m, lambda what, ok, info="": check(f"{name}: {what}", ok, info or "\n".join(m.log(b) for b in m.hubs)))
                assert len(results) > before
                bad = [b for b in m.hubs if "自動更新發生錯誤" in m.log(b)]
                check(f"{name}: the updater itself raised nothing", not bad, "\n".join(m.log(b) for b in bad))
            except Exception as e:
                check(f"{name}: ran to the end", False, repr(e) + "\n" + ("\n".join(m.log(b) for b in m.hubs) if m else ""))
            finally:
                if m:
                    m.close()
        SCENARIOS.append((fn.__name__, run))
        return fn
    return add


FORBIDDEN = (403, {"error": "forbidden", "message": "agent is not allowed to post in this channel"})
NOT_NOW = (409, {"error": "conflict", "message": "message key x is missing or is not the right one"})
GONE = (404, {"error": "not_found", "message": "event not found"})
GOOD, KEY = key("good")
OTHER, _ = key("other")
SK = TMP / "sk.pem"
SK_KEY = sk_sign.new_key(SK)
P384, P384_KEY = key("p384", "ecdsa", "-b", "384")
P384_OTHER, _ = key("p384-other", "ecdsa", "-b", "384")
BROKEN = ("def main(argv=None):\n", "def main(argv=None):\n    sys.exit(5)\n")
RUN = "    def _run(self):\n        if self.register("
RAISES = (RUN, RUN.replace("        if", "        if not self.trial:\n            raise KeyError('boom')\n        if", 1))
DIES = (RUN, RUN.replace("        if", "        if not self.trial:\n            os._exit(9)\n        if", 1))


@scenario()
def normal_update(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    old, hub = m.prog.read_bytes(), m.hubs["one"]
    p = m.start()
    ok("the same process goes on as the new version", until(lambda: m.on(p, NEW)))
    ok("which answers messages, once each", len(m.ask("@echo hello")) == 1)
    ok("the installed bytes are the signed ones, the previous file is kept, permissions stay",
       m.prog.read_bytes() == m.build(NEW) and (m.dir / "botdle.py.old").read_bytes() == old
       and m.prog.stat().st_mode & 0o777 == 0o755)
    ok("the shared state names what was installed",
       m.state()["installed"] == {"version": NEW, "sha256": hashlib.sha256(m.build(NEW)).hexdigest()}, m.state())
    ok("the hub never saw a disconnect", ("POST", "/v1/disconnect") not in [c[:2] for c in hub.edge_calls])
    ok("capabilities say that updates are automatic", hub.caps() == ["echo", OS_CAP, "update_command", "auto_update"], hub.caps())
    ok("later checks get a 304", until(lambda: 304 in m.release.answers[-2:]), m.release.answers)
    ok("nothing temporary is left", not [f for f in m.dir.iterdir() if f.name.startswith(".botdle-")], list(m.dir.iterdir()))
    ok("one trial was enough", m.trials(NEW) == 1)
    m.release.body = sign(m.build(NEWER), GOOD)
    ok("and the next release follows", until(lambda: m.on(p, NEWER)))


@scenario(sync=True)
def through_the_rpc(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NEW, BROKEN), GOOD)
    p = m.start()

    def told():
        return [c["body"]["p_register"]["capabilities"][-1] for c in hub.rpc_calls if c["body"].get("p_register")]
    ok("a failed trial is reported and the bot goes on", until(lambda: f"update_failed:{NEW}:start" in told())
       and len(m.ask("@echo hi")) == 1 and p.poll() is None, told())
    m.release.body = sign(m.build(NEWER), GOOD)
    ok("a good one is installed in the same process", until(lambda: m.on(p, NEWER)) and until(lambda: told()[-1] == "auto_update"), told())
    ok("and answers", len(m.ask("@echo hello")) == 1)
    ok("with one registration through Edge in all", [c[1] for c in hub.edge_calls].count("/v1/register") == 1)


def refused(m, ok, body, problem="signature"):
    """A release that must not be installed, and what the hub is told."""
    before = m.prog.read_bytes()
    m.release.body = body
    p = m.start()
    until(lambda: m.release.hits >= 3)
    time.sleep(0.5)
    want = f"update_failed::{problem}" if problem else "auto_update"
    ok("the file stays and nothing is tried",
       m.prog.read_bytes() == before and "trial" not in m.log() and p.poll() is None and m.release.hits >= 3)
    ok(f"reported as {want}", m.hubs["one"].caps()[-1] == want, m.hubs["one"].caps())
    return p


@scenario()
def signed_by_another_key(m, ok):
    p = refused(m, ok, sign(m.build(NEW), OTHER))
    m.release.body = sign(m.build(NOW), GOOD)
    ok("the report ends with the problem", until(lambda: m.hubs["one"].caps()[-1] == "auto_update"))
    ok("in the same process", p.poll() is None)


@scenario()
def wrong_namespace(m, ok):
    refused(m, ok, sign(m.build(NEW), GOOD, "file"))


@scenario()
def changed_content(m, ok):
    refused(m, ok, sign(m.build(NEW), GOOD) + b"# more\n")


@scenario()
def changed_version(m, ok):
    refused(m, ok, sign(m.build(NOW), GOOD).replace(f"botdle-py/{NOW}".encode(), f"botdle-py/{NEW}".encode()))


@scenario()
def no_signature(m, ok):
    refused(m, ok, m.build(NEW))


@scenario()
def two_version_lines(m, ok):
    refused(m, ok, sign(m.build(NEW) + b'VERSION = "botdle-py/9.5.0"\n', GOOD))


@scenario()
def older_release(m, ok):
    refused(m, ok, sign(m.build(OLD), GOOD), None)


@scenario()
def same_release(m, ok):
    refused(m, ok, sign(m.build(NOW) + b"# rebuilt\n", GOOD), None)
    ok("only the first check downloads the file", m.release.answers[0] == 200 and set(m.release.answers[1:]) == {304}, m.release.answers)


@scenario()
def cut_download(m, ok):
    m.release.cut = True
    p = refused(m, ok, sign(m.build(NEW), GOOD), "download")
    m.release.cut = False
    ok("a later complete download is installed", until(lambda: m.on(p, NEW)))


@scenario()
def two_failed_downloads_are_not_reported(m, ok):
    m.release.missing = 503
    m.start()
    until(lambda: m.release.hits >= 2)
    m.release.missing, m.release.body = False, sign(m.build(NOW), GOOD)
    until(lambda: 200 in m.release.answers)
    time.sleep(0.5)
    sent = [b["capabilities"][-1] for _, path, b in m.hubs["one"].edge_calls if path == "/v1/register"]
    ok("two misses, then a good one: no report", set(sent) == {"auto_update"} and m.release.answers.count(503) == 2, (sent, m.release.answers))


@scenario()
def nothing_published_yet(m, ok):
    """With a key in the connector and no release file: as if there is no new version."""
    hub, before = m.hubs["one"], m.prog.read_bytes()
    m.release.missing = 404
    p = m.start()
    ok("it is asked for at the usual pace", until(lambda: m.release.hits >= 5) and set(m.release.answers) == {404}, m.release.answers)
    ok("one line in the log for all of them, and no message", m.log().count("自動更新") == 1 and "還沒有發佈過" in m.log() and not hub.messages, hub.messages)
    sent = [b["capabilities"][-1] for _, path, b in hub.edge_calls if path == "/v1/register"]
    ok("the hub is told of no problem, once", sent == ["auto_update"] and not m.state()["problem"] and not m.state()["download_fails"], (sent, m.state()))
    r = m.ask("/update")
    ok("/update says so, with no command", len(r) == 1 and "還沒有發佈" in r[0] and NOW in r[0] and "`" not in r[0], r)
    r = m.cmd("update")
    ok("`botdle update` too, and changes nothing", r.returncode == 0 and "還沒有發佈" in r.stdout and "curl" not in r.stdout + r.stderr
       and m.prog.read_bytes() == before and not m.state()["by_hand"], r.stdout + r.stderr)
    ok("the bot goes on", p.poll() is None and len(m.ask("@echo still here")) == 1)
    m.release.missing, m.release.body = False, sign(m.build(NEW), GOOD)
    ok("the first release is installed", until(lambda: m.on(p, NEW)))
    m.release.missing = 404
    ok("a release that is gone again is a failed download", until(lambda: hub.caps()[-1] == "update_failed::download"), hub.caps())


@scenario()
def bad_signature_and_then_no_release_file(m, ok):
    refused(m, ok, sign(m.build(NEW), OTHER))
    m.release.missing = 404
    ok("the file is gone at the next checks", until(lambda: m.release.answers.count(404) >= 3))
    time.sleep(0.5)
    ok("the warning stays", m.hubs["one"].caps()[-1] == "update_failed::signature" and m.state()["problem"].get("code") == "signature", m.state())
    m.release.missing, m.release.body = False, sign(m.build(NOW), GOOD)
    ok("until a good release is there", until(lambda: m.hubs["one"].caps()[-1] == "auto_update"), m.state())


@scenario()
def failed_downloads_with_404_in_between(m, ok):
    m.release.missing = [403, 404, 403, 404, 403, 404]
    m.start()
    ok("they still add up to a report", until(lambda: m.hubs["one"].caps() and m.hubs["one"].caps()[-1] == "update_failed::download", 20), (m.release.answers, m.state()))
    ok("after the third one", m.release.answers.count(403) == 3, m.release.answers)


@scenario(consts=dict(FAST, CHECK_EVERY="(900, 900)"))
def nothing_published_is_not_asked_for_again_at_once(m, ok):
    m.release.missing = 404
    m.start()
    until(lambda: m.release.hits)
    time.sleep(3)
    ok("one request until the next check", m.release.hits == 1, m.release.hits)


@scenario()
def new_version_does_not_start(m, ok):
    before, hub = m.prog.read_bytes(), m.hubs["one"]
    m.release.body = sign(m.build(NEW, BROKEN), GOOD)
    p = m.start()
    ok("the version is marked as failed", until(lambda: m.state().get("failed") == {NEW: "start"}), m.state())
    ok("the file was not replaced", m.prog.read_bytes() == before and not (m.dir / "botdle.py.old").exists())
    ok("the hub is told", until(lambda: hub.caps()[-1] == f"update_failed:{NEW}:start"), hub.caps())
    hits = m.release.hits
    until(lambda: m.release.hits >= hits + 2)
    log = m.home / "one.log"
    ok("it is not tried again", log.read_text().count("開始試跑") == 1)
    ok("the bot goes on", p.poll() is None and len(m.ask("@echo still here")) == 1)
    m.release.body = sign(m.build(NEWER), GOOD)
    ok("a later version is installed", until(lambda: m.on(p, NEWER)))
    ok("and the report ends", until(lambda: hub.caps()[-1] == "auto_update"), hub.caps())


@scenario()
def exit_0_without_proof(m, ok):
    before = m.prog.read_bytes()
    m.release.body = sign(m.build(NEW, (BROKEN[0], BROKEN[1].replace("5", "0"))), GOOD)
    m.start()
    ok("is a failed trial", until(lambda: m.state().get("failed") == {NEW: "start"}) and m.prog.read_bytes() == before, m.state())


@scenario(consts=dict(FAST, CHECK_EVERY="(900, 900)"))
def file_changed_during_the_trial(m, ok):
    mine = m.build(NOW) + b"# changed by hand\n"
    m.release.body = sign(m.build(NEW), GOOD)
    m.hubs["one"].on_register = lambda who: m.prog.write_bytes(mine) if who == NEW else None
    m.consts = LATER
    p = m.start()
    ok("the file changed by hand stays", until(lambda: "不換檔" in m.log()) and m.prog.read_bytes() == mine and p.poll() is None)
    ok("and the version is not marked as failed", not m.state()["failed"], m.state())
    time.sleep(1.5)
    ok("and the bot doesn't start again", m.log().count(f"PID {p.pid} ") == 1 and len(m.ask("@echo hi")) == 1)
    m.hubs["one"].on_register = None


@scenario()
def dies_after_the_update(m, ok):
    before = m.prog.read_bytes()
    m.release.body = sign(m.build(NEW, DIES), GOOD)
    p = m.start()
    p.wait(30)
    starts = 1
    while p.poll() is not None and starts < 6:
        ok(f"start {starts} of the new version died and the file is still the new one", m.version() == NEW and p.returncode == 9)
        p = m.start()
        starts += 1
        until(lambda: p.poll() is not None or m.on(p, NOW), 10)
    ok("the third start goes back to the previous version, in the same process", starts == 3 and until(lambda: m.on(p, NOW)), starts)
    ok("the previous file is back", m.prog.read_bytes() == before and m.state()["failed"] == {NEW: "crash"}, m.state())
    ok("the hub is told", until(lambda: m.hubs["one"].caps()[-1] == f"update_failed:{NEW}:crash"), m.hubs["one"].caps())
    hits = m.release.hits
    until(lambda: m.release.hits >= hits + 2)
    ok("it is not tried again, and the bot answers", m.trials(NEW) == 1 and len(m.ask("@echo back")) == 1)


@scenario()
def raises_after_the_update(m, ok):
    m.release.body = sign(m.build(NEW, RAISES), GOOD)
    p = m.start()
    ok("goes back at once, in the same process", until(lambda: m.state().get("failed") == {NEW: "crash"}) and until(
        lambda: m.log().count(f"PID {p.pid} botdle-py/{NOW} bot") == 2) and m.version() == NOW)


@scenario()
def network_error_after_the_update(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p, hub = m.start(), m.hubs["one"]
    until(lambda: m.on(p, NEW))
    p.kill()
    p.wait()
    hub.down = True
    for i in range(4):
        p = m.start()
        ok(f"start {i + 1} while the hub is away: it waits", until(lambda: "後重試" in m.log().partition(f"PID {p.pid} ")[2]) and p.poll() is None, p.poll())
        p.send_signal(signal.SIGTERM)
        ok(f"start {i + 1}: it can still be stopped", p.wait(10) == 0, p.returncode)
    ok("starts that were stopped while the hub was away don't count", m.version() == NEW and not m.state()["failed"], m.state())
    p = m.start()
    until(lambda: "後重試" in m.log().partition(f"PID {p.pid} ")[2])
    hub.down = False
    ok("when the hub is back the same process goes on", until(lambda: m.on(p, NEW)) and len(m.ask("@echo back", timeout=20)) == 1 and p.poll() is None, p.poll())


@scenario()
def normal_stops_after_the_update(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()

    def online():       # this start of the bot, not an earlier one
        return "已上線" in m.log().partition(f"PID {p.pid} botdle-py/{NEW} bot")[2]
    until(online)
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGTERM, signal.SIGTERM):
        time.sleep(0.3)
        p.send_signal(sig)
        p.wait(10)
        p = m.start()
        until(online)
    ok("are not counted as crashes", m.version() == NEW and not m.state()["failed"], m.state())
    m.cmd("forget", "--profile", "one")
    ok("forget removes the start count too", not (m.home / "state" / "one.start.json").exists())


@scenario(consts=dict(FAST, PROVEN_AFTER="1"))
def survives_long_enough(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p, rec = m.start(), m.home / "state" / "one.start.json"
    until(lambda: m.on(p, NEW))
    ok("marks the version as good", until(lambda: rec.exists() and json.loads(rec.read_text()).get("ok") is True))


@scenario(consts=dict(FAST, TRIAL_TIME="8"))
def hub_away_during_the_trial(m, ok):
    hub, before = m.hubs["one"], m.prog.read_bytes()
    m.release.body = sign(m.build(NEW), GOOD)
    hub.down_for = NEW
    p = m.start()
    ok("a trial during an outage is not a failure of the version",
       until(lambda: hub.down) and until(lambda: "不算" in m.log()) and not m.state()["failed"] and m.prog.read_bytes() == before, m.state())
    time.sleep(1)
    ok("the bot waits for the hub", p.poll() is None)
    hub.down_for, hub.down = "", False
    ok("and updates when it is back", until(lambda: m.on(p, NEW), 60))


@scenario(consts=dict(FAST, TRIAL_TIME="8"))
def message_during_the_trial(m, ok):
    hub, events = m.hubs["one"], []
    slow = m.home / "slow.py"
    slow.write_text("import sys, time\ntime.sleep(11)\nprint('slow ' + sys.stdin.read())\n")

    def on_register(who):
        if who == NEW and not events:
            events.append(hub.post_human("@echo during"))
    hub.on_register = on_register
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start("one", "--command", f"{sys.executable} {slow}")
    ok("a trial that answers a message may take longer", until(lambda: m.on(p, NEW), 45) and m.trials(NEW) == 1)
    time.sleep(1)
    ok("the message has exactly one reply", len(hub.replies(events[0])) == 1, hub.messages)
    ok("and was worked on once", [s for i, s in hub.log if i == events[0]].count("processing") == 1, hub.log)


@scenario()
def update_message_during_the_trial(m, ok):
    hub, events = m.hubs["one"], []

    def on_register(who):
        if who == NEW and not events:
            events.append(hub.post_human("/update"))
    hub.on_register = on_register
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    ok("the update goes on", until(lambda: m.on(p, NEW)) and m.trials(NEW) == 1)
    r = hub.replies(events[0])
    ok("the trial says that one is running", len(r) == 1 and "正在更新" in r[0], r)


@scenario()
def failed_trial_hands_the_message_back(m, ok):
    """The trial took an event and died: the bot answers it, once."""
    hub, events = m.hubs["one"], []

    def on_register(who):
        if who == NEW and not events:
            events.append(hub.post_human("@echo during"))
    hub.on_register = on_register
    dies = ("    def process(self, raw: dict):\n", "    def process(self, raw: dict):\n        os._exit(3)\n")
    m.release.body = sign(m.build(NEW, dies), GOOD)
    p = m.start()
    ok("the message is answered by the running version", until(lambda: events and hub.replies(events[0])))
    until(lambda: m.state().get("failed"))
    ok("exactly once, and it is finished", len(hub.replies(events[0])) == 1 and m.state()["failed"] == {NEW: "start"} and until(
        lambda: not json.loads((m.home / "state" / "one.state.json").read_text())["pending"]) and p.poll() is None)
    ok("later messages arrive as before", len(m.ask("@echo later")) == 1)


@scenario()
def stop_during_the_trial(m, ok):
    hang = (RUN, RUN.replace("        if", "        time.sleep(60)\n        if", 1))
    m.release.body = sign(m.build(NEW, hang), GOOD)
    for sig in (signal.SIGTERM, signal.SIGINT):
        n = m.trials(NEW)
        p = m.start()
        until(lambda: m.trials(NEW) > n)
        time.sleep(0.5)
        child = int(re.findall(rf"PID (\d+) botdle-py/{NEW} trial", m.log())[-1])
        p.send_signal(sig)
        p.wait(12)

        def gone():
            try:
                os.kill(child, 0)
            except ProcessLookupError:
                return True
        ok(f"{sig.name} ends the bot and the trial", p.returncode == 0 and until(gone, 5), p.returncode)
    ok("and is not a failure of the version", not m.state()["failed"] and m.version() == NOW, m.state())


@scenario(consts=dict(FAST, TRIAL_TIME="8"))
def trial_that_hangs(m, ok):
    hang = (RUN, RUN.replace("        if", "        time.sleep(60)\n        if", 1))
    m.release.body = sign(m.build(NEW, hang), GOOD)
    p = m.start()
    ok("is ended and counts as failed", until(lambda: m.state().get("failed") == {NEW: "start"}, 30) and p.poll() is None, m.state())


@scenario()
def busy_bot(m, ok):
    hub, slow = m.hubs["one"], m.home / "slow.py"
    slow.write_text("import sys, time\ntime.sleep(4)\nprint('slow ' + sys.stdin.read())\n")
    m.release.body = sign(m.build(NOW), GOOD)
    p = m.start("one", "--command", f"{sys.executable} {slow}")
    until(lambda: m.release.hits)
    e = hub.post_human("@echo work")
    until(lambda: hub.events[e]["state"] == "processing")
    m.release.body = sign(m.build(NEW), GOOD)
    hits = m.release.hits
    m.set_state(next_check=time.time())
    time.sleep(3)
    ok("nothing is checked or tried while it answers",
       not hub.replies(e) and m.release.hits == hits and m.trials(NEW) == 0 and m.version() == NOW)
    ok("afterwards it updates", until(lambda: m.on(p, NEW)))
    ok("exactly one reply", len(hub.replies(e)) == 1, hub.messages)


@scenario(bots=("one", "two"), consts=dict(FAST, CHECK_EVERY="(60, 60)"))
def two_bots(m, ok):
    note = ("    prof = load_profile(a.profile)\n    caps_saved",
            "    prof = load_profile(a.profile)\n    if a.trial:\n        t = open(Path.home() / 'trials', 'a')\n"
            "        t.write(f'{time.time()} start\\n'); t.flush(); time.sleep(1); t.write(f'{time.time()} end\\n'); t.flush()\n    caps_saved")
    m.release.body = sign(m.build(NEW, note), GOOD)
    a, b = m.start("one"), m.start("two")
    ok("both go on as the new version in their own process", until(lambda: m.on(a, NEW, "one") and m.on(b, NEW, "two"), 40))
    order = [x.split()[1] for x in (m.home / "trials").read_text().splitlines()]
    ok("one after the other", order == ["start", "end"] * 2, order)
    ok("the file was replaced once", (m.log("one") + m.log("two")).count("上一版在") == 1)
    ok("and downloaded once", m.release.answers.count(200) == 1, m.release.answers)
    ok("both answer", len(m.ask("@echo a", "one")) == len(m.ask("@echo b", "two")) == 1)


@scenario()
def lock_held_by_another(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    with open(m.dir / ".auto-update.lock", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        p = m.start()
        until(lambda: m.hubs["one"].caps())
        r = m.ask("/update")
        time.sleep(1.5)
        ok("nothing is fetched or written meanwhile", m.release.hits == 0 and not m.shared.exists() and m.trials(NEW) == 0)
        ok("/update says that an update is running", len(r) == 1 and "正在更新" in r[0], r)
    ok("then it is this bot's turn", until(lambda: m.on(p, NEW)))


@scenario(bots=("one", "two"), consts=dict(FAST, CHECK_EVERY="(900, 900)"))      # the second one follows, it does not check
def second_bot_cannot_run_it(m, ok):
    picky = ("    prof = load_profile(a.profile)\n    caps_saved",
             "    prof = load_profile(a.profile)\n    if a.profile == 'two':\n        raise SystemExit(4)\n    caps_saved")
    before = m.prog.read_bytes()
    m.release.body = sign(m.build(NEW, picky), GOOD)
    a = m.start("one")
    until(lambda: m.on(a, NEW, "one"))
    m.prog.write_bytes(before)          # the second bot was started before the update
    b = m.start("two")
    until(lambda: "已上線" in m.log("two"))
    m.prog.write_bytes(m.build(NEW, picky))
    ok("the shared file goes back", until(lambda: m.state().get("failed") == {NEW: "start"}) and m.prog.read_bytes() == before, m.state())
    ok("and the first bot with it", until(lambda: m.log("one").count(f"PID {a.pid} botdle-py/{NOW} bot") == 2) and b.poll() is None)
    ok("both answer", len(m.ask("@echo a", "one")) == len(m.ask("@echo b", "two")) == 1)


@scenario(consts=LATER)
def file_replaced_by_hand(m, ok):
    p = m.start()
    until(lambda: "已上線" in m.log())
    m.prog.write_bytes(m.build(NEW))
    m.set_state(installed={"version": NEW, "sha256": "0" * 64})
    time.sleep(6)
    ok("is not followed", m.trials(NEW) == 0 and not m.on(p, NEW) and p.poll() is None)
    m.set_state(installed={"version": NEW, "sha256": hashlib.sha256(m.prog.read_bytes()).hexdigest()})
    ok("one that an update installed is", until(lambda: m.on(p, NEW)))


@scenario(consts=LATER)
def problem_of_a_version_it_has(m, ok):
    hub = m.hubs["one"]
    m.set_state(problem={"version": NEW, "code": "crash"})
    m.start()
    ok("a newer version's problem is reported", until(lambda: hub.caps() and hub.caps()[-1] == f"update_failed:{NEW}:crash"), hub.caps())
    m.set_state(problem={"version": NOW, "code": "crash"})
    ok("one of the running version is not", until(lambda: hub.caps()[-1] == "auto_update"), hub.caps())


@scenario(ssh="/nonexistent/ssh-keygen")
def no_ssh_keygen(m, ok):
    (m.home / "empty").mkdir()
    m.env["PATH"] = str(m.home / "empty")
    m.start()
    until(lambda: m.hubs["one"].caps())
    r = m.ask("/update")
    ok("reported, and nothing is fetched", m.hubs["one"].caps()[-2:] == ["update_command", "update_manual:tool"] and m.release.hits == 0, m.hubs["one"].caps())
    ok("/update names the command for the owner", len(r) == 1 and "install.sh | sh" in r[0], r)


@scenario(ssh="/nonexistent/ssh-keygen")
def old_ssh_keygen(m, ok):
    b = m.home / "bin"
    b.mkdir()
    (b / "ssh-keygen").write_text("#!/bin/sh\necho 'ssh-keygen: unknown option -- Y' >&2\necho 'usage: ssh-keygen [-q]' >&2\nexit 1\n")
    (b / "ssh-keygen").chmod(0o755)
    m.env["PATH"] = str(b)
    m.release.body = sign(m.build(NEW), GOOD)
    m.start()
    until(lambda: m.hubs["one"].caps())
    time.sleep(2)
    ok("is no tool, not a bad signature", m.hubs["one"].caps()[-1] == "update_manual:tool" and m.release.hits == 0, m.hubs["one"].caps())


@scenario(consts=LATER)
def hub_names_an_update(m, ok):
    evil, hub, before = Release(), m.hubs["one"], m.prog.read_bytes()
    evil.body = sign(m.build(NEW), GOOD)
    m.release.body = sign(m.build(NEW), GOOD)
    hub.extra_fields = {"update": {"url": evil.url, "version": NEW, "content": m.build(NEW).decode(), "force": True},
                        "update_url": evil.url, "latest_version": NEW, "version": NEW, "next_check": 1, "min_version": NEW}
    m.start()
    until(lambda: m.hubs["one"].seen.count((NOW, "/v1/events")) > 10)
    ok("nothing in its answers is used", evil.hits == m.release.hits == 0 and m.prog.read_bytes() == before
       and "trial" not in m.log() and hub.caps()[-1] == "auto_update", (evil.hits, m.release.hits))
    evil.srv.shutdown()


@scenario(consts=dict(LATER, SAME_ANSWER="0"))
def update_message(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NOW), GOOD)
    p = m.start()
    until(lambda: hub.caps())
    r = m.ask("@echo /update")
    ok("up to date", len(r) == 1 and "已是最新版" in r[0] and NOW in r[0], r)
    m.release.body = sign(m.build(NEW), OTHER)
    r = m.ask("/update")
    ok("a bad signature is said, with no command: the version stays, ask who publishes it", len(r) == 1 and "簽章不對" in r[0]
       and "先不要手動更新" in r[0] and NOW in r[0] and "確認" in r[0] and "`" not in r[0] and "install" not in r[0], r)
    m.release.missing = 503
    r = m.ask("/update")
    ok("so is a failed download, with no command: it tries again by itself", len(r) == 1 and "抓不到" in r[0] and NOW in r[0]
       and "自動再試" in r[0] and "GitHub" in r[0] and "`" not in r[0] and "install" not in r[0], r)
    m.release.missing, m.release.body = False, sign(m.build(NEW), GOOD)
    hits = m.release.hits
    text = "@echo /update"

    def message(**kw):
        return {"id": "m-x", "type": "text", "body": text, "hop": 0, "attachments": [], "sender": {"kind": "human"}, **kw}
    for what, msg in (("from a bot", message(sender={"kind": "agent", "agent_handle": "x"})), ("as a task", message(type="task_request")),
                      ("with more text", message(body="@echo /update now")), ("to another bot", message(body="@other /update"))):
        r = m.ask(text, message=msg)
        ok(f"{what} it goes to the agent", len(r) == 1 and "/update" in r[0] and "簽章" not in r[0] and m.release.hits == hits, r)
    r = m.ask("@Echo  /update\n")
    ok("a person's gets one answer that names the version", len(r) == 1 and NEW in r[0] and "簽章沒問題" in r[0] and "綁定不變" in r[0], r)
    ok("and the bot updates in the same process", until(lambda: m.on(p, NEW)))
    ok("no answer has a path of this machine in it", not any(str(m.home) in x["body"] for x in hub.messages))
    time.sleep(1)
    ok("the message is not answered twice", len(hub.replies(max(hub.events))) == 1 and m.trials(NEW) == 1)


@scenario(consts=LATER)
def update_message_again_after_a_failure(m, ok):
    m.release.body = sign(m.build(NEW, BROKEN), GOOD)
    m.start()
    until(lambda: m.hubs["one"].caps())
    m.set_state(failed={NEW: "crash"}, problem={"version": NEW, "code": "crash"}, next_check=time.time() + 5)
    r = m.ask("/update")
    ok("a person can have a failed version tried once more", len(r) == 1 and "簽章沒問題" in r[0] and until(
        lambda: m.log().count("開始試跑") == 1), r)
    until(lambda: m.state()["failed"] == {NEW: "start"})
    r = m.ask("/update")
    time.sleep(1.5)
    ok("but not again within 10 minutes", len(r) == 1 and "botdle auto-update retry" in r[0] and m.log().count("開始試跑") == 1, r)
    m.release.body = sign(m.build(NEW), GOOD)
    out = m.cmd("auto-update", "retry")
    ok("the owner's retry starts it at once", out.returncode == 0 and until(lambda: m.version() == NEW), out.stdout + out.stderr)


@scenario()
def switched_off(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    r = m.cmd("auto-update", "off")
    p, hub = m.start(), m.hubs["one"]
    until(lambda: hub.caps())
    a = m.ask("/update")
    time.sleep(1.5)
    ok("nothing is fetched and /update names the commands to update once and to switch it on", r.returncode == 0 and m.release.hits == 0
       and len(a) == 1 and "`~/.local/bin/botdle update`" in a[0] and "`~/.local/bin/botdle auto-update on`" in a[0], a)
    ok("reported", hub.caps()[-1] == "update_manual:off", hub.caps())
    r = m.cmd("auto-update")
    ok("status says so", r.returncode == 0 and NOW in r.stdout and "關" in r.stdout, r.stdout + r.stderr)
    m.cmd("auto-update", "on")
    ok("switched on, the running bot updates", until(lambda: m.on(p, NEW)))
    p.terminate()
    p.wait(10)
    m.set_state(problem={"version": NEWER, "code": "crash"}, failed={NEWER: "crash"})
    r = m.cmd("auto-update", "status")
    ok("status names the problem", NEWER in r.stdout and "問題" in r.stdout and "開" in r.stdout, r.stdout + r.stderr)
    r = m.cmd("listen", "--profile", "one", "--minutes", "0")
    ok("listen says nothing without a newer version", "新版" not in r.stderr, r.stderr)
    hits = m.release.hits
    m.set_state(latest=NEWER, next_check=time.time() + 5)
    r = m.cmd("listen", "--profile", "one", "--minutes", "0")
    ok("and one line with one", r.stderr.count("新版") == 1 and NEWER in r.stderr and m.release.hits == hits, r.stderr)


@scenario(keys=[])
def no_release_keys(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    m.start()
    until(lambda: m.hubs["one"].caps())
    r = m.ask("@echo /update")
    time.sleep(1.5)
    ok("only the system is reported", m.hubs["one"].caps() == ["echo", OS_CAP], m.hubs["one"].caps())
    ok("nothing is fetched or written", m.release.hits == 0 and {f.name for f in m.dir.iterdir()} == {"botdle.py"}, list(m.dir.iterdir()))
    ok("/update goes to the agent", len(r) == 1 and "/update" in r[0], r)


def by_hand(m, ok, code):
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    until(lambda: m.hubs["one"].caps())
    time.sleep(1.5)
    ok(f"reported as {code}, nothing is fetched", m.hubs["one"].caps()[-2:] == ["update_command", f"update_manual:{code}"]
       and m.release.hits == 0 and m.version() == NOW and p.poll() is None, m.hubs["one"].caps())


@scenario(folder="clone/connector")
def git_clone(m, ok):
    (m.home / "clone" / ".git").mkdir()
    (m.dir / "run-one.sh").write_text("")
    by_hand(m, ok, "clone")
    r = m.cmd("auto-update", "off")
    ok("the clone gets no files", r.returncode == 2 and not m.shared.exists(), r.stdout)


@scenario(folder="somewhere")
def elsewhere(m, ok):
    by_hand(m, ok, "elsewhere")
    r = m.ask("/update")
    ok("/update names the command that updates this file, without its path", len(r) == 1 and "`python3 botdle.py update`" in r[0]
       and "資料夾" in r[0] and "connect" in r[0] and "改用 run" in r[0] and "install.sh" not in r[0] and str(m.home) not in r[0], r)
    (m.dir / "run-one.sh").write_text("")
    ok("with a run script it is a managed install", until(lambda: m.version() == NEW))


@scenario()
def hermes_service(m, ok):
    m.env["XPC_SERVICE_NAME"] = "app.botdle.hermes"
    m.release.body = sign(m.build(NEW), GOOD)
    m.start()
    until(lambda: m.hubs["one"].caps())
    r = m.ask("/update")
    time.sleep(1)
    ok("is left to its own updater", m.hubs["one"].caps() == ["echo", OS_CAP, "auto_update:git"] and m.release.hits == 0
       and "/update" in r[0], m.hubs["one"].caps())


@scenario()
def started_by_connect(m, ok):
    hub = m.hubs["one"]
    hub.pairings["bdd_x"] = {"status": "approved"}
    m.release.body = sign(m.build(NEW), GOOD)
    with open(m.home / "one.log", "a") as out:
        m.procs.append(subprocess.Popen([sys.executable, str(m.prog), "connect", "bdd_x", "--profile", "one", "--hub", hub.base, "--echo",
                                         "--wait", "0", "--interval", "0.2"], env=m.env, stdout=out, stderr=out))
    until(lambda: hub.caps())
    time.sleep(1.5)
    ok("no update", hub.caps()[-1] == "update_manual:connect" and m.release.hits == 0, hub.caps())
    r = m.ask("/update")
    ok("/update says to start it with run", len(r) == 1 and "botdle.py run --profile" in r[0] and "install.sh" not in r[0], r)


@scenario()
def run_once(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)

    def once():
        return m.cmd("run", "--profile", "one", "--echo", "--once")
    first = once()
    ok("the first run only plans a check", m.release.hits == 0 and m.state()["next_check"] > 0, first.stdout)
    time.sleep(0.3)
    e = m.hubs["one"].post_human("@echo hi")
    r = once()
    ok("a later one answers, updates the file and ends as the old version",
       r.returncode == 0 and m.version() == NEW and len(m.hubs["one"].replies(e)) == 1 and f"botdle-py/{NEW} bot" not in r.stdout, r.stdout + r.stderr)
    runs = [once() for _ in range(4)]
    ok("the next ones are the new version and stay it", all(x.returncode == 0 and f"botdle-py/{NEW} bot" in x.stdout for x in runs)
       and m.version() == NEW and not m.state()["failed"], runs[-1].stdout + runs[-1].stderr)


@scenario()
def broken_shared_state(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    m.shared.write_text('{"off": "x", "failed": [], "problem": 3, "installed": "", "next_check": "soon", "etag": 5')
    p = m.start()
    ok("counts as empty", until(lambda: m.on(p, NEW)))
    p.terminate()
    p.wait()
    m.release.body = sign(m.build(NEWER), GOOD)
    m.shared.write_text('{"off": "x", "failed": [1], "problem": 3, "installed": "", "next_check": 1e99, "etag": 5, "download_fails": null}')
    p = m.start()
    ok("so do values of the wrong kind", until(lambda: m.on(p, NEWER)))


@scenario()
def folder_is_read_only(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    m.dir.chmod(0o555)
    try:
        p = m.start()
        ok("reported as write", until(lambda: (m.hubs["one"].caps() or [""])[-1].endswith(":write")), m.hubs["one"].caps())
        ok("and the bot goes on", len(m.ask("@echo hi")) == 1 and p.poll() is None and m.version() == NOW)
    finally:
        m.dir.chmod(0o755)


@scenario(keys=[])
def refused_messages(m, ok):
    """The hub refuses the replies to one message: only that message is dropped."""
    hub = m.hubs["one"]
    p = m.start()
    for what, answer in (("403", FORBIDDEN), ("404", GONE), ("400", (400, {"error": "bad_request", "message": "bad message type"}))):
        e = hub.post_human("@echo refused")
        hub.refused[e] = answer
        ok(f"{what}: later messages are answered in the same process", len(m.ask("@echo later", timeout=20)) == 1 and p.poll() is None)
        ok(f"{what}: it is logged and finished", f"事件 {e}" in m.log() and not hub.replies(e) and until(lambda: not m.pending(), 5))
        told = [b for _, path, b in hub.edge_calls if path == f"/v1/events/{e}/status" and b["state"] == "failed"]
        ok(f"{what}: the hub is told that it failed, and why", hub.events[e]["state"] == "failed" and len(told) == 1
           and told[0]["reason"] == ("permission_denied" if what == "403" else "other") and answer[1]["message"] in told[0]["detail"]["message"], told)
    for what, answer in (("refused", GONE), ("a server error", (500, {"error": "internal_error", "message": "internal error"}))):
        e = hub.post_human("@echo refused")
        hub.refused[e], hub.no_failed[e] = FORBIDDEN, answer
        ok(f"a report that is {what} is only logged", len(m.ask("@echo later", timeout=20)) == 1 and p.poll() is None
           and "回報" in m.log().split(f"放棄事件 {e}")[-1] and until(lambda: not m.pending(), 5))
    e = hub.post_human("@echo refused for now")
    for what, answer in (("a 403 that is not the hub's", (403, {"nothing": "of the hub's"})), ("a 409", NOT_NOW)):
        hub.refused[e] = answer
        until(lambda: p.poll() is not None, 10)
        ok(f"{what} still ends the bot and the message is kept", p.poll() not in (None, 0) and str(e) in m.pending(), p.poll())
        p = m.start()
    p.wait(10)
    hub.refused[e] = FORBIDDEN
    p = m.start()
    ok("one left by an earlier start is dropped too", len(m.ask("@echo later", timeout=20)) == 1 and p.poll() is None)
    e = hub.post_human("@echo refused")
    hub.no_failed[e] = (401, {"error": "unauthorized", "message": "revoked"})
    hub.refused[e] = FORBIDDEN
    until(lambda: p.poll() is not None, 10)
    ok("a credential found revoked by the report ends the bot, and the message is finished", p.poll() == 3 and not m.pending(), p.poll())
    p = m.start()
    until(lambda: len(m.ask("@echo later")) == 1)
    hub.revoked = True
    until(lambda: p.poll() is not None, 10)
    ok("a revoked credential still ends the bot", p.poll() == 3, p.poll())


@scenario()
def refused_message_and_the_update(m, ok):
    hub, events = m.hubs["one"], []

    def on_register(who):
        if who == NEW and not events:
            events.append(hub.post_human("@echo during the trial"))
            hub.refused[events[0]] = FORBIDDEN
    hub.on_register = on_register
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    ok("one during the trial is not a failure of the version", until(lambda: m.on(p, NEW)) and m.trials(NEW) == 1, m.state())
    e = hub.post_human("@echo after the update")
    hub.refused[e] = FORBIDDEN
    ok("nor is one after it", len(m.ask("@echo later")) == 1 and m.on(p, NEW) and not m.state()["failed"], m.state())


def trouble_at_the_hub(m, ok, answer):
    """While the trial answers a message: it is no failure, and the message is answered later."""
    hub, events = m.hubs["one"], []

    def on_register(who):
        if who == NEW and not events:
            events.append(hub.post_human("@echo during"))
            hub.refused[events[0]] = answer
        elif who == NOW:
            hub.refused.clear()
    hub.on_register = on_register
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    ok("the trial doesn't count", until(lambda: "試跑不算" in m.log()) and not m.state()["failed"], m.state())
    ok("the message is answered once", until(lambda: hub.replies(events[0])) and len(hub.replies(events[0])) == 1)
    ok("and a later trial installs the version", until(lambda: m.on(p, NEW)) and m.trials(NEW) == 2 and not m.state()["failed"], m.state())


@scenario()
def server_error_during_the_trial(m, ok):
    trouble_at_the_hub(m, ok, (500, {"error": "internal_error", "message": "internal error"}))


@scenario()
def proxy_404_during_the_trial(m, ok):
    trouble_at_the_hub(m, ok, (404, {}))


@scenario()
def conflict_during_the_trial(m, ok):
    trouble_at_the_hub(m, ok, NOT_NOW)


@scenario()
def proxy_403_after_the_update(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    until(lambda: m.on(p, NEW))
    e = hub.post_human("@echo after the update")
    hub.refused[e] = (403, {})
    for _ in range(3):
        until(lambda: p.poll() is not None, 10)
        p = m.start()
    p.wait(10)
    ok("is not counted against the version", m.version() == NEW and not m.state()["failed"], m.state())
    hub.refused.clear()
    p = m.start()
    ok("which answers the message when it can", until(lambda: hub.replies(e)) and m.on(p, NEW))


@scenario(keys=[])
def very_long_reply(m, ok):
    f = m.home / "long.py"
    f.write_text("print('長' * 33000)\n")
    p = m.start("one", "--command", f"{sys.executable} {f}")
    r = m.ask("@echo x", timeout=20)
    ok("is cut to what the hub takes, and says so", len(r) == 1 and len(r[0]) == 32000 and r[0].endswith("長（太長，後面省略）")
       and p.poll() is None, [(len(x), x[-20:]) for x in r])


@scenario()
def messages_keep_coming_during_the_trial(m, ok):
    hub, end = m.hubs["one"], threading.Event()

    def keep_asking():
        while not end.wait(0.15):
            hub.post_human("@echo again")

    def on_register(who):
        if who == NEW and not end.is_set() and not asking.is_alive():
            hub.post_human("@echo first")
            asking.start()
    hub.on_register = on_register
    asking = threading.Thread(target=keep_asking, daemon=True)
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start("one", *m.script(0.4))
    ok("the version is installed", until(lambda: m.on(p, NEW), 40) and m.trials(NEW) == 1 and not m.state()["failed"], m.state())
    end.set()


@scenario()
def trial_that_is_told_to_stop(m, ok):
    stops = ("    def process(self, raw: dict):\n", "    def process(self, raw: dict):\n        self.stop.set()\n")
    hub, events = m.hubs["one"], []
    hub.on_register = lambda who: events.append(hub.post_human("@echo x")) if who == NEW and not events else None
    m.release.body = sign(m.build(NEW, stops), GOOD)
    m.start()
    ok("proves nothing", until(lambda: m.state().get("failed") == {NEW: "start"}) and m.version() == NOW, m.state())


LONG = dict(FAST, CHECK_EVERY="(900, 900)", TRIAL_TIME="8", TRIAL_MAX="12")


def long_answer(m, ok):
    hub, events = m.hubs["one"], []
    hub.on_register = lambda who: events.append(hub.post_human("@echo x")) if who == NEW and not events else None
    p = m.start("one", *m.script(20))
    ok("the trial ends at the limit, and that is no failure of the version", until(lambda: "試跑超過" in m.log())
       and until(lambda: events and hub.replies(events[0]), 70) and not m.state().get("failed") and not m.state().get("problem")
       and p.poll() is None, m.state())
    time.sleep(3)
    ok("the message has one reply, and the next trial waits", len(hub.replies(events[0])) == 1 and m.trials(NEW) == 1
       and not m.on(p, NEW) and not m.pending())
    return p


@scenario(consts=LONG)
def trial_with_a_long_answer(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p = long_answer(m, ok)
    ok("the file stays", m.version() == NOW)
    m.set_state(next_check=time.time())
    time.sleep(2)
    ok("for the usual time between checks", m.trials(NEW) == 1)
    m.ask("/update", timeout=5)
    ok("a person can have it at once", until(lambda: m.on(p, NEW)))


@scenario(consts=dict(LONG, FIRST_CHECK="(900, 900)"))
def following_with_a_long_answer(m, ok):
    program = m.build(NEW)
    m.set_state(next_check=time.time() + 800, installed={"version": NEW, "sha256": hashlib.sha256(program).hexdigest()})
    threading.Thread(target=lambda: until(lambda: "已上線" in m.log()) and m.prog.write_bytes(program), daemon=True).start()
    long_answer(m, ok)


@scenario()
def message_that_ends_after_the_trial_time(m, ok):
    """A trial that has just finished a long message gets the time to end."""
    end = "            self.send_tasks(ev.id, ctx.tasks)\n            self.journal.finish(ev.id)\n"
    late = (end, end + "            time.sleep(2)\n")
    hub, events = m.hubs["one"], []
    hub.on_register = lambda who: events.append(hub.post_human("@echo x")) if who == NEW and not events else None
    m.consts = dict(FAST, TRIAL_TIME="8")
    m.prog.write_bytes(m.build(NOW))
    m.release.body = sign(m.build(NEW, late), GOOD)
    p = m.start("one", *m.script(9))
    ok("is installed", until(lambda: m.on(p, NEW)) and m.trials(NEW) == 1 and not m.state()["failed"], m.state())


@scenario()
def release_put_there_by_hand(m, ok):
    m.release.body = sign(m.build(NOW), GOOD)
    p = m.start()
    until(lambda: m.release.hits)
    m.prog.write_bytes(m.build(NEW))
    m.release.body = sign(m.build(NEW), GOOD)
    ok("the running bot goes on as it", until(lambda: m.on(p, NEW)) and m.trials(NEW) == 1)


@scenario()
def newer_file_put_there_by_hand(m, ok):
    m.release.body = sign(m.build(NOW), GOOD)
    p = m.start()
    until(lambda: m.release.hits)
    m.prog.write_bytes(m.build(NEWER))
    m.release.body = sign(m.build(NEW), GOOD)
    hits = m.release.hits
    until(lambda: m.release.hits >= hits + 3)
    ok("is not replaced by an older release", m.version() == NEWER and m.trials(NEW) == 0 and p.poll() is None)
    r = m.ask("/update")
    ok("not by /update either, which names the command", len(r) == 1 and NEWER in r[0] and "`~/.local/bin/botdle update`" in r[0]
       and "install.sh" not in r[0] and m.version() == NEWER and m.trials(NEW) == 0, r)


@scenario(bots=("one", "two"))
def broken_file_put_there_by_hand(m, ok):
    mine = m.build(NEW, BROKEN)
    m.release.body = sign(mine, GOOD)
    m.consts = LATER
    for bot, old in (("one", None), ("two", m.build(OLD))):
        m.prog.write_bytes(m.build(NOW))
        m.set_state(failed={}, problem={}, installed={})
        if old:
            (m.dir / "botdle.py.old").write_bytes(old)
        p = m.start(bot)
        until(lambda: "已上線" in m.log(bot))
        m.prog.write_bytes(mine)
        m.ask("/update", bot)
        what = "with an old backup" if old else "without a backup"
        ok(f"{what}: it stays, and is reported as start", until(lambda: m.state().get("failed") == {NEW: "start"})
           and m.prog.read_bytes() == mine and p.poll() is None
           and until(lambda: m.hubs[bot].caps()[-1] == f"update_failed:{NEW}:start"), (m.state(), m.hubs[bot].caps()))


@scenario()
def failure_behind_another_problem(m, ok):
    hub = m.hubs["one"]
    bad = sign(m.build(NEW, BROKEN), GOOD)
    m.release.body = bad
    m.start()
    start = f"update_failed:{NEW}:start"
    ok("the failed version is reported", until(lambda: (hub.caps() or [""])[-1] == start), hub.caps())
    m.release.body = sign(m.build(NEW), OTHER)
    ok("then a bad signature", until(lambda: hub.caps()[-1] == "update_failed::signature"), hub.caps())
    m.release.body = bad
    ok("and after it the failed version again", until(lambda: hub.caps()[-1] != "update_failed::signature") and hub.caps()[-1] == start, hub.caps())
    m.release.missing = 503
    ok("then a failed download", until(lambda: hub.caps()[-1] == "update_failed::download"), hub.caps())
    m.release.missing = False
    ok("and the failed version again", until(lambda: hub.caps()[-1] != "update_failed::download") and hub.caps()[-1] == start, hub.caps())


@scenario()
def private_lock_file(m, ok):
    lock = m.dir / ".auto-update.lock"
    m.release.body = sign(m.build(NOW), GOOD)
    os_mask = "import os, sys; os.umask(0); sys.argv.pop(0); os.execv(sys.executable, [sys.executable, *sys.argv])"

    def off():
        return subprocess.run([sys.executable, "-c", os_mask, str(m.prog), "auto-update", "off"], env=m.env, capture_output=True, timeout=20)
    off()
    ok("only this user can open a new one", lock.stat().st_mode & 0o777 == 0o600, oct(lock.stat().st_mode))
    lock.chmod(0o644)
    off()
    ok("nor one that was there", lock.stat().st_mode & 0o777 == 0o600, oct(lock.stat().st_mode))


@scenario(consts=LATER)
def update_message_many_times(m, ok):
    m.release.missing = 503
    m.start()
    until(lambda: m.hubs["one"].caps())
    r = [m.ask("/update") for _ in range(4)]
    ok("one download answers them all", m.release.hits == 1 and len(r[0]) == 1 and "抓不到" in r[0][0] and r == [r[0]] * 4, r)
    ok("and is no lasting problem", m.hubs["one"].caps()[-1] == "auto_update" and m.state()["download_fails"] == 0, m.state())


@scenario(consts=LATER)
def outdated_problem_in_the_status(m, ok):
    m.set_state(problem={"version": NOW, "code": "crash"})
    r = m.cmd("auto-update")
    ok("a problem of the version it has is not shown", r.returncode == 0 and "問題" not in r.stdout, r.stdout)
    m.set_state(problem={"version": "", "code": "signature"})
    ok("one of the release file is", "問題" in m.cmd("auto-update").stdout)
    r = m.cmd("auto-update", "retry")
    ok("retry says what an unwritable file needs", "重新啟動 bot" in r.stdout and "/update" in r.stdout, r.stdout)


@scenario()
def no_heartbeat_during_the_trial(m, ok):
    hub = m.hubs["one"]
    m.prog.write_bytes(m.build(NOW, ("while not self.stop.wait(30):", "while not self.stop.wait(0.05):"),
                               ("            if not self.heartbeat_due():\n", "            if False:\n")))
    slow = (RUN, RUN.replace("        if", "        time.sleep(3 if self.trial else 0)\n        if", 1))
    m.release.body = sign(m.build(NEW, slow), GOOD)
    seen = []

    def beats():
        return hub.seen.count((NOW, "/v1/heartbeat"))
    hub.on_register = lambda who: seen.append(beats()) if who == NEW else None
    m.start()
    until(lambda: m.trials(NEW))
    time.sleep(0.5)
    n = beats()
    ok("of the running bot", until(lambda: seen) and n > 0 and seen[0] == n, (n, seen))


@scenario(consts=dict(FAST, CHECK_EVERY="(900, 900)"))
def unwritable_folder_is_left_alone(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    m.dir.chmod(0o555)
    try:
        p = m.start()
        until(lambda: "檔案寫不進去" in m.log())
        n = len(m.hubs["one"].seen)
        until(lambda: len(m.hubs["one"].seen) > n + 8)
        ok("until the next check", m.log().count("檔案寫不進去") == 1 and p.poll() is None)
        m.dir.chmod(0o755)
        m.ask("/update")
        ok("a person can have it at once", until(lambda: m.on(p, NEW)))
    finally:
        m.dir.chmod(0o755)


@scenario(consts=LATER)
def failed_version_that_works_now(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    m.set_state(failed={NEW: "crash"}, problem={"version": NEW, "code": "crash"})
    p = m.start()
    until(lambda: m.hubs["one"].caps())
    m.ask("/update")
    ok("is no longer marked as failed", until(lambda: m.on(p, NEW)) and not m.state()["failed"] and not m.state()["problem"], m.state())


# A bot follows an update of its own accord only after 15 minutes here.
HAND = dict(LATER, FOLLOW_AFTER="(900, 900)")


def update(m, **env):
    """`botdle update`. install.sh would make it fail."""
    m.env.update(BOTDLE_INSTALL_URL="http://127.0.0.1:9/install.sh", **env)
    return m.cmd("update")


def said(r, code, *words):
    out = r.stdout + r.stderr
    return r.returncode == code and all(w in out for w in words) and "Traceback" not in out


@scenario(bots=("one", "two"), consts=HAND)
def update_command(m, ok):
    m.cmd("auto-update", "off")
    old = m.prog.read_bytes()
    a, b = m.start("one"), m.start("two")
    until(lambda: "已上線" in m.log("one") and "已上線" in m.log("two"))
    m.release.body = sign(m.build(NEW), GOOD)
    m.set_state(failed={NEW: "crash"}, problem={"version": NEW, "code": "crash"})
    r = update(m)
    ok("installs the signed release, also with automatic updates off", said(r, 0, NOW, NEW, "connect", "run")
       and m.prog.read_bytes() == m.build(NEW) and m.prog.stat().st_mode & 0o777 == 0o755, r.stdout + r.stderr)
    st = m.state()
    ok("keeps the previous file, notes what it installed and forgets that it failed", (m.dir / "botdle.py.old").read_bytes() == old
       and st["installed"] == {"version": NEW, "sha256": hashlib.sha256(m.build(NEW)).hexdigest()} and not st["failed"] and not st["problem"], st)
    ok("running bots go on as it, each in its own process", until(lambda: m.on(a, NEW, "one") and m.on(b, NEW, "two")))
    ok("after one trial each, and they answer", m.trials(NEW, "one") == m.trials(NEW, "two") == 1
       and len(m.ask("@echo a", "one")) == len(m.ask("@echo b", "two")) == 1)
    r = update(m)
    time.sleep(1.5)
    ok("run again it says so and nothing is tried", said(r, 0, "已是最新", NEW) and m.trials(NEW, "one") == 1 and m.on(a, NEW, "one"), r.stdout + r.stderr)
    ok("nothing temporary is left", not [f for f in m.dir.iterdir() if f.name.startswith(".botdle-")], list(m.dir.iterdir()))


@scenario(consts=dict(LATER, FOLLOW_AFTER="(0.1, 0.2)"))
def update_command_for_a_file_that_is_there(m, ok):
    m.cmd("auto-update", "off")
    p = m.start()
    until(lambda: "已上線" in m.log())
    m.prog.write_bytes(m.build(NEW))
    m.set_state(installed={"version": NEW, "sha256": hashlib.sha256(m.prog.read_bytes()).hexdigest()})
    time.sleep(2)
    ok("switched off, a bot follows nothing by itself", m.trials(NEW) == 0 and p.poll() is None)
    m.release.body = sign(m.build(NEW), GOOD)
    r = update(m)
    ok("until the owner runs the command", said(r, 0, "已是最新", NEW) and until(lambda: m.on(p, NEW)) and m.trials(NEW) == 1, r.stdout + r.stderr)


@scenario(folder="somewhere", consts=HAND)
def update_command_elsewhere(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    until(lambda: m.hubs["one"].caps())
    r = update(m)
    ok("the bot goes on as the new version", said(r, 0, NEW) and until(lambda: m.on(p, NEW)) and len(m.ask("@echo hi")) == 1, r.stdout + r.stderr)
    m.release.body = sign(m.build(NEWER), GOOD)
    m.set_state(next_check=time.time())
    time.sleep(1.5)
    ok("and looks for nothing by itself", m.release.hits == 1 and m.version() == NEW and m.on(p, NEW), m.release.hits)


@scenario(bots=("one", "two"), consts=HAND)
def update_command_with_a_version_one_bot_cannot_run(m, ok):
    picky = ("    prof = load_profile(a.profile)\n    caps_saved",
             "    prof = load_profile(a.profile)\n    if a.profile == 'two' and not (Path.home() / 'fixed').exists():\n        raise SystemExit(4)\n    caps_saved")
    m.cmd("auto-update", "off")
    before = m.prog.read_bytes()
    a = m.start("one")
    until(lambda: "已上線" in m.log("one"))
    m.release.body = sign(m.build(NEW, picky), GOOD)
    b = m.start("two", *m.script(4))
    until(lambda: "已上線" in m.log("two"))
    e = m.hubs["two"].post_human("@echo busy")
    until(lambda: m.hubs["two"].events[e]["state"] == "processing")
    for n in (1, 2):
        r = update(m)
        ok(f"run {n}: the first bot takes it", said(r, 0, NEW) and until(lambda: m.log("one").count(f"PID {a.pid} botdle-py/{NEW} bot") == n), r.stdout + r.stderr)
        ok(f"run {n}: the second one can't, so the file goes back", until(lambda: m.state().get("failed") == {NEW: "start"})
           and m.prog.read_bytes() == before and b.poll() is None, m.state())
        ok(f"run {n}: and the first bot with it", until(lambda: m.log("one").count(f"PID {a.pid} botdle-py/{NOW} bot") == n + 1))
        time.sleep(1.5)
        ok(f"run {n}: nothing goes round", m.trials(NEW, "one") == m.trials(NEW, "two") == n and m.version() == NOW)
        # Busy again, so that the first bot has it before the second tries.
        e2 = m.hubs["two"].post_human("@echo busy")
        until(lambda: m.hubs["two"].events[e2]["state"] == "processing")
    (m.home / "fixed").write_text("")
    update(m)
    ok("run 3, with the cause gone: both go on as it", until(lambda: m.on(b, NEW, "two"))
       and m.log("one").count(f"PID {a.pid} botdle-py/{NEW} bot") == 3)
    time.sleep(1.5)
    ok("run 3: and stay, going back with another bot was no crash", m.version() == NEW and not m.state()["failed"]
       and m.log("one").count(f"PID {a.pid} botdle-py/{NOW} bot") == 3, m.state())
    ok("messages have one reply each", until(lambda: len(m.hubs["two"].replies(e)) == len(m.hubs["two"].replies(e2)) == 1))


@scenario(ssh="/nonexistent/ssh-keygen", consts=HAND)
def update_command_and_a_bot_without_ssh_keygen(m, ok):
    path = m.env["PATH"]
    (m.home / "empty").mkdir()
    m.env["PATH"] = str(m.home / "empty")
    p, hub = m.start(), m.hubs["one"]
    until(lambda: hub.caps())
    m.release.body = sign(m.build(NEW), GOOD)
    r = update(m, PATH=path)
    ok("the bot goes on as what the command checked", hub.caps()[-1] == "update_manual:tool" and said(r, 0, NEW)
       and until(lambda: m.on(p, NEW)), (hub.caps(), r.stdout + r.stderr))


@scenario(consts=HAND)
def update_command_from_the_hermes_service(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    r = update(m, XPC_SERVICE_NAME="app.botdle.hermes")
    ok("checks the signature like any other", said(r, 0, NEW) and m.version() == NEW, r.stdout + r.stderr)


@scenario(consts=HAND)
def update_command_with_a_version_that_dies(m, ok):
    m.cmd("auto-update", "off")
    p = m.start()
    until(lambda: "已上線" in m.log())
    m.release.body = sign(m.build(NEW, DIES), GOOD)
    update(m)
    p.wait(20)
    m.start().wait(20)
    p = m.start()
    ok("the third start goes back to the previous version", until(lambda: m.on(p, NOW)) and m.version() == NOW
       and m.state()["failed"] == {NEW: "crash"}, m.state())
    time.sleep(1.5)
    ok("and it is not tried again", m.trials(NEW) == 1 and m.on(p, NOW))


@scenario(consts=HAND)
def update_command_run_by_the_bot(m, ok):
    """An agent runs it while it answers: the answer comes first."""
    f = m.home / "agent.py"
    f.write_text("import os, subprocess, sys, time\n"
                 f"r = subprocess.run([sys.executable, {str(m.prog)!r}, 'update'], capture_output=True, text=True)\n"
                 "time.sleep(2)\nprint(bool(os.environ['BOTDLE_EVENT_ID']), r.returncode, r.stdout)\n")
    m.release.body = sign(m.build(NEW), GOOD)
    p, hub = m.start("one", "--command", f"{sys.executable} {f}"), m.hubs["one"]
    until(lambda: hub.caps())
    e = hub.post_human("@echo please update")
    ok("the file is new and nothing is tried yet", until(lambda: m.version() == NEW) and m.trials(NEW) == 0 and not hub.replies(e))
    ok("then the bot goes on as it", until(lambda: m.on(p, NEW)))
    r = hub.replies(e)
    ok("with one reply to the message", len(r) == 1 and r[0].startswith("True 0") and NEW in r[0] and m.trials(NEW) == 1, r)


@scenario(consts=HAND)
def update_command_and_a_long_trial(m, ok):
    m.consts = dict(HAND, CHECK_EVERY="(900, 900)", TRIAL_TIME="2", TRIAL_MAX="4")
    m.prog.write_bytes(m.build(NOW))
    hub, events = m.hubs["one"], []
    hub.on_register = lambda who: events.append(hub.post_human("@echo x")) if who == NEW and not events else None
    p = m.start("one", *m.script(6))
    until(lambda: hub.caps())
    m.release.body = sign(m.build(NEW), GOOD)
    update(m)
    ok("a trial that proves nothing is not repeated at once", until(lambda: "試跑不算" in m.log()) and until(lambda: events and hub.replies(events[0]))
       and not time.sleep(1.5) and m.trials(NEW) == 1 and not m.state()["failed"], m.state())
    r = update(m)
    ok("only when the owner asks again", said(r, 0, "已是最新") and until(lambda: m.on(p, NEW)) and m.trials(NEW) == 2, r.stdout + r.stderr)


@scenario(consts=HAND)
def update_command_and_single_runs(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    first = m.hubs["one"].post_human("@echo x")
    p = m.start("one", *m.script(3), "--once")
    until(lambda: m.hubs["one"].events[first]["state"] == "processing")
    r = update(m)
    ok("installs the version", said(r, 0, NEW, "--once", "listen"), r.stdout + r.stderr)
    p.wait(20)
    ok("a run that is at work ends as usual and tries nothing", p.returncode == 0 and m.trials(NEW) == 0 and len(m.hubs["one"].replies(first)) == 1)
    e = m.hubs["one"].post_human("@echo hi")
    r = m.cmd("run", "--profile", "one", "--echo", "--once")
    ok("the next --once is the new version", r.returncode == 0 and f"botdle-py/{NEW} bot" in r.stdout and len(m.hubs["one"].replies(e)) == 1, r.stdout)
    r = m.cmd("listen", "--profile", "one", "--minutes", "0")
    ok("and so is the next listen", r.returncode == 0 and (NEW, "/v1/register") in m.hubs["one"].seen[-4:], m.hubs["one"].seen[-6:])


@scenario(folder="somewhere", consts=HAND)
def update_command_and_connect(m, ok):
    hub = m.hubs["one"]
    hub.pairings["bdd_x"] = {"status": "approved"}
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start("one", "bdd_x", "--hub", hub.base, "--echo", cmd="connect")
    until(lambda: hub.caps())
    for what in ("elsewhere", "managed"):
        r = update(m)
        time.sleep(2)
        ok(f"{what}: a bot started by connect goes on as it is", said(r, 0, NEW, "connect") and m.version() == NEW and m.trials(NEW) == 0
           and p.poll() is None and len(m.ask("@echo hi")) == 1)
        (m.dir / "run-one.sh").write_text("")


@scenario(consts=HAND)
def update_command_and_a_program_that_imports_this_one(m, ok):
    """It can't be started again as botdle.py."""
    f = m.home / "mine.py"
    f.write_text(f"import sys\nsys.path.insert(0, {str(m.dir)!r})\nimport botdle\nsys.exit(botdle.main())\n")
    with open(m.home / "one.log", "a") as out:
        p = subprocess.Popen([sys.executable, "-B", str(f), "run", "--profile", "one", "--echo", "--wait", "0", "--interval", "0.2"],
                             env=m.env, stdout=out, stderr=out)
    m.procs.append(p)
    until(lambda: m.hubs["one"].caps())
    m.release.body = sign(m.build(NEW), GOOD)
    update(m)
    time.sleep(2)
    ok("goes on as it is", m.version() == NEW and m.trials(NEW) == 0 and p.poll() is None and len(m.ask("@echo hi")) == 1)


@scenario(bots=("one", "two"), consts=dict(LATER, FOLLOW_AFTER="(0.5, 1)", CHECK_EVERY="(900, 900)"))
def automatic_update_after_the_command(m, ok):
    a, b = m.start("one"), m.start("two")
    until(lambda: "已上線" in m.log("one") and "已上線" in m.log("two"))
    m.release.body = sign(m.build(NEW), GOOD)
    update(m)
    until(lambda: m.on(a, NEW, "one") and m.on(b, NEW, "two"))
    m.release.body = sign(m.build(NEWER), GOOD)
    m.set_state(next_check=time.time())
    ok("one bot installs it and the other follows", until(lambda: m.on(a, NEWER, "one") and m.on(b, NEWER, "two")) and m.release.hits == 2, m.state())


@scenario(consts=HAND)
def update_command_that_installs_nothing(m, ok):
    before = m.prog.read_bytes()
    good = sign(m.build(NEW), GOOD)
    slow = m.home / "slow-ssh-keygen"
    slow.write_text("#!/bin/sh\ncase \"$*\" in *allowed*) exec sleep 20;; esac\nexec /usr/bin/ssh-keygen \"$@\"\n")
    slow.chmod(0o755)

    def refuses(what, body, *words, install=False):
        m.release.body = body
        here = m.prog.read_bytes()
        r = update(m)
        ok(what, said(r, 1, *words) and ("install.sh | " in r.stdout + r.stderr) == install and m.prog.read_bytes() == here
           and not (m.dir / "botdle.py.old").exists() and not m.state().get("installed"), (r.returncode, r.stdout + r.stderr))
    refuses("a bad signature: ask who publishes it, no command", sign(m.build(NEW), OTHER), "簽章不對", "確認")
    refuses("a program that doesn't run", sign(m.build(NEW, BROKEN), GOOD), "不能執行")
    m.release.missing = 503
    refuses("a release file that can't be read: look at the connection", good, "抓不到", "連")
    m.release.missing = False
    with open(m.dir / ".auto-update.lock", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        refuses("another update is running", good, "正在更新")
    m.dir.chmod(0o555)
    refuses("a folder it can't write to", good, "寫不進去")
    m.dir.chmod(0o755)
    r = update(m)
    m.release.body = sign(m.build(OLD), GOOD)
    m.prog.write_bytes(before)
    r = update(m)
    ok("an older release is not installed, and the file here is not called the newest", said(r, 0, NOW, OLD, "沒有換檔", "沒有經過驗章")
       and "已是最新" not in r.stdout and m.prog.read_bytes() == before, r.stdout + r.stderr)
    (m.dir / "botdle.py.old").unlink()
    m.set_state(installed={})
    m.ssh = str(slow)
    m.prog.write_bytes(m.build(NOW, SHORT_CHECK))
    refuses("a signature check that takes too long", good, "驗章逾時")
    (m.home / "empty").mkdir()
    m.ssh, m.env["PATH"] = "/nonexistent/ssh-keygen", str(m.home / "empty")
    m.prog.write_bytes(m.build(NOW))
    refuses("no ssh-keygen: the reason and the line with install.sh", good, "ssh-keygen", install=True)


SHORT_CHECK = ('f"{d}/sig"], input=program, capture_output=True, timeout=60)', 'f"{d}/sig"], input=program, capture_output=True, timeout=1)')


@scenario(folder="clone/connector")
def update_command_in_a_clone(m, ok):
    (m.home / "clone" / ".git").mkdir()
    r = update(m)
    ok("names git, and leaves the clone alone", said(r, 2, "git pull --ff-only") and m.release.hits == 0 and not m.shared.exists(), r.stdout + r.stderr)


@scenario(consts=dict(FAST, CHECK_EVERY="(0.5, 0.6)", SAME_ANSWER="0"))
def signature_check_that_takes_too_long(m, ok):
    slow = m.home / "slow-ssh-keygen"
    slow.write_text("#!/bin/sh\ncase \"$*\" in *allowed*) [ -e \"$HOME/fast\" ] || exec sleep 20;; esac\nexec /usr/bin/ssh-keygen \"$@\"\n")
    slow.chmod(0o755)
    m.ssh = str(slow)
    m.prog.write_bytes(m.build(NOW, SHORT_CHECK))
    m.release.body = sign(m.build(NEW, SHORT_CHECK), GOOD)
    p, hub = m.start(), m.hubs["one"]
    ok("in the background it is logged, and tried again", until(lambda: m.release.hits >= 3) and "驗章逾時" in m.log() and p.poll() is None)
    sent = {b["capabilities"][-1] for _, path, b in hub.edge_calls if path == "/v1/register"}
    ok("and not reported as a bad signature", sent == {"auto_update"} and not m.state()["problem"], (sent, m.state()))
    e = hub.post_human("/update")
    ok("/update is answered with the reason", until(lambda: hub.replies(e)) and hub.events[e]["state"] == "replied"
       and all(w in hub.replies(e)[0] for w in ("驗章逾時", NOW, "照常使用", "自動再試")) and "`" not in hub.replies(e)[0], hub.replies(e))
    hits = m.release.hits
    m.set_state(problem={"version": "", "code": "signature"})
    until(lambda: m.release.hits >= hits + 3)
    ok("a bad signature found before stays reported", m.state()["problem"] == {"version": "", "code": "signature"}, m.state())
    (m.home / "fast").write_text("")
    ok("when it is quick again the version is installed", until(lambda: m.on(p, NEW)))


@scenario(keys=[SK_KEY])
def security_key(m, ok):
    data = m.build(NEW)
    p = refused(m, ok, sk_sign.sign(SK, data) + data + b"# more\n")
    m.release.body = sk_sign.sign(SK, data) + data
    ok("a signature by the security key is accepted", until(lambda: m.on(p, NEW)) and m.prog.read_bytes() == data)


@scenario(keys=[SK_KEY, P384_KEY])
def backup_key(m, ok):
    data = m.build(NEW)
    p = refused(m, ok, sign(data, P384) + b"# more\n")
    hits, m.release.body = m.release.hits, sign(data, P384_OTHER)
    ok("another key of the same type is refused", until(lambda: m.release.hits >= hits + 3) and m.version() == NOW
       and m.hubs["one"].caps()[-1] == "update_failed::signature", m.hubs["one"].caps())
    m.release.body = sign(data, P384)
    ok("a signature by the P-384 key is accepted", until(lambda: m.on(p, NEW)) and m.prog.read_bytes() == data)


def either_key(m, ok, keys):
    """RELEASE_KEYS as while a key is being replaced: both sign."""
    m.keys = keys
    m.prog.write_bytes(m.build(NOW))
    data = m.build(NEW)
    m.release.body = sk_sign.sign(SK, data) + data
    p = m.start()
    ok("signed by the security key", until(lambda: m.on(p, NEW)))
    m.release.body = sign(m.build(NEWER), GOOD)
    ok("signed by the other key", until(lambda: m.on(p, NEWER)))


@scenario()
def security_key_first(m, ok):
    either_key(m, ok, [SK_KEY, KEY])


@scenario()
def security_key_second(m, ok):
    either_key(m, ok, [KEY, SK_KEY])


# -- botdle listen: it updates the file and goes on waiting; the next one is the new version --
class Listen:
    """One `botdle listen`, with what the agent reads (out) apart from the log (err)."""

    def __init__(self, m, minutes="1", check=True):
        if check:                               # one is due at the first poll that brings nothing
            m.set_state(next_check=time.time())
        self.m, self.n = m, len(m.procs)
        with open(self.file("out"), "w") as out, open(self.file("err"), "w") as err:
            self.p = subprocess.Popen([sys.executable, str(m.prog), "listen", "--profile", "one", "--minutes", minutes],
                                      env=m.env, cwd=m.home, stdin=subprocess.DEVNULL, stdout=out, stderr=err)
        m.procs.append(self.p)

    def file(self, what):
        return self.m.home / f"listen-{self.n}.{what}"

    out = property(lambda self: self.file("out").read_text())
    err = property(lambda self: self.file("err").read_text())
    info = property(lambda self: f"exit {self.p.poll()}\n{self.out}\n{self.err}\n{self.m.state()}")

    def got(self, *texts):
        """It ended by handing over exactly these messages, each once."""
        until(lambda: self.p.poll() is not None)
        return self.p.returncode == 0 and self.out.count("===== Botdle 訊息") == len(texts) and all(self.out.count(t) == 1 for t in texts)


def listen_registered(m, version):
    return m.hubs["one"].seen.count((version, "/v1/register"))


def listen_put(m, version, *edits):
    """As an update leaves it: `version` installed, the one before it kept."""
    data = m.build(version, *edits)
    (m.dir / "botdle.py.old").write_bytes(m.prog.read_bytes())
    m.prog.write_bytes(data)
    m.set_state(installed={"version": version, "sha256": hashlib.sha256(data).hexdigest()}, next_check=time.time() + 1)


def listen_answers(m, ok, e):
    r = m.cmd("reply", "--profile", "one", str(e), input="the answer")
    ok("and `botdle reply` answers it, once", r.returncode == 0 and m.hubs["one"].replies(e) == ["the answer"] and not m.pending(), r.stdout + r.stderr)


HANDOVER = "        c.updates.handed = True\n"


@scenario()
def listen_update(m, ok):
    hub, new = m.hubs["one"], m.build(NEW)
    m.release.body = sign(new, GOOD)
    a = Listen(m)
    ok("the new version is put in place while it waits", until(lambda: m.version() == NEW) and m.prog.read_bytes() == new and a.p.poll() is None, a.info)
    ok("it goes on as the old version, and the hub knows", until(lambda: hub.seen[-1][0] == NOW and listen_registered(m, NOW) == 2)
       and hub.caps() == ["echo", OS_CAP, "auto_update"], (hub.seen, hub.caps()))
    hits = m.release.hits
    ok("later checks try nothing again", until(lambda: m.release.hits >= hits + 2) and listen_registered(m, NEW) == 1 and a.p.poll() is None, a.info)
    ok("the trial only registered", {path for who, path in hub.seen if who == NEW} == {"/v1/register"}, hub.seen)
    e = hub.post_human("@echo hello")
    ok("a message comes to the same listen", a.got("@echo hello"), a.info)
    ok("which prints nothing about the update, only logs it", "自動更新" not in a.out and "已上線" not in a.out and f"下次執行就是 {NEW}" in a.err, a.info)
    caps = hub.caps()
    listen_answers(m, ok, e)
    ok("reply leaves what the hub knows as it is", hub.caps() == caps, hub.caps())
    b = Listen(m, "0", check=False)
    ok("the next listen is the new version", b.got() and listen_registered(m, NEW) == 2 and not m.state()["failed"], b.info)


@scenario(sync=True, consts=dict(FAST, RPC_INTERVAL="0.3"))
def listen_update_through_the_rpc(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NEW), GOOD)

    def calls(version, what):
        return [c for c in hub.rpc_calls if c["headers"]["user-agent"].endswith(version) and what(c["body"])]
    a = Listen(m)
    ok("the new version is put in place", until(lambda: m.version() == NEW), a.info)
    ok("its trial took no message", calls(NEW, lambda b: b.get("p_register")) and not calls(NEW, lambda b: b.get("p_poll", True)), hub.rpc_calls)
    ok("the listen that goes on registers again", until(lambda: calls(NOW, lambda b: b.get("p_register"))), hub.rpc_calls)
    e = hub.post_human("@echo hello")
    ok("and gets the message", a.got("@echo hello"), a.info)
    listen_answers(m, ok, e)


@scenario()
def listen_message_during_the_update(m, ok):
    """One comes while the release is fetched and one while it is tried."""
    hub, events = m.hubs["one"], []
    m.release.on_get = lambda: events or events.append(hub.post_human("@echo download"))
    hub.on_register = lambda who: who == NEW and len(events) == 1 and events.append(hub.post_human("@echo trial"))
    m.release.body = sign(m.build(NEW), GOOD)
    a = Listen(m)
    ok("both are handed over once, by the listen that was waiting", a.got("@echo download", "@echo trial") and m.version() == NEW, a.info)
    ok("the hub handed them out once, not to the trial", [hub.events[e]["attempt"] for e in events] == [1, 1]
       and (NEW, "/v1/events") not in hub.seen, hub.events)
    for e in events:
        r = m.cmd("reply", "--profile", "one", str(e), input=f"answer {e}")
        ok(f"message {e} is answered", r.returncode == 0 and hub.replies(e) == [f"answer {e}"], r.stderr)


def listen_goes_on(m, ok, a, cap):
    """Nothing was installed, the hub knows why, and messages still come."""
    hub = m.hubs["one"]
    ok(f"reported as {cap}, without update_command", until(lambda: hub.caps() == ["echo", OS_CAP, cap]), (hub.caps(), a.info))
    ok("the file is as it was", m.version() == NOW and a.p.poll() is None, a.info)
    hub.post_human("@echo hello")
    ok("the message is received", a.got("@echo hello"), a.info)


@scenario()
def listen_wrong_signature(m, ok):
    m.release.body = sign(m.build(NEW), OTHER)
    listen_goes_on(m, ok, Listen(m), "update_failed::signature")
    ok("and nothing was tried", not listen_registered(m, NEW))


@scenario()
def listen_download_fails(m, ok):
    m.release.missing = 503
    listen_goes_on(m, ok, Listen(m), "update_failed::download")


@scenario()
def listen_failed_trial(m, ok):
    m.release.body = sign(m.build(NEW, BROKEN), GOOD)
    listen_goes_on(m, ok, Listen(m), f"update_failed:{NEW}:start")


def listen_by_hand(m, ok, code):
    m.release.body = sign(m.build(NEW), GOOD)
    listen_goes_on(m, ok, Listen(m), f"update_manual:{code}")
    ok("nothing is fetched", m.release.hits == 0, m.release.answers)


@scenario()
def listen_switched_off(m, ok):
    m.cmd("auto-update", "off")
    listen_by_hand(m, ok, "off")


@scenario(ssh="/nonexistent/ssh-keygen")
def listen_without_ssh_keygen(m, ok):
    m.env["PATH"] = "/nonexistent"
    listen_by_hand(m, ok, "tool")


@scenario(folder="clone/connector")
def listen_in_a_clone(m, ok):
    (m.home / "clone" / ".git").mkdir()
    listen_by_hand(m, ok, "clone")


@scenario(folder="somewhere")
def listen_elsewhere(m, ok):
    listen_by_hand(m, ok, "elsewhere")


@scenario()
def listen_hub_away_during_the_trial(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NEW), GOOD)
    hub.down_for = NEW
    a = Listen(m)
    ok("says nothing about the version", until(lambda: "不算" in a.err) and not m.state()["failed"] and m.version() == NOW and a.p.poll() is None, a.info)
    hub.down_for, hub.down = "", False
    ok("which is installed when the hub is back", until(lambda: m.version() == NEW), a.info)
    hub.post_human("@echo hello")
    ok("and the message is received", a.got("@echo hello"), a.info)


@scenario()
def listen_revoked_during_the_trial(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NEW), GOOD)
    hub.on_register = lambda who: who == NEW and setattr(hub, "revoked", True)
    a = Listen(m)
    until(lambda: a.p.poll() is not None)
    ok("ends as before, and says nothing about the version", a.p.returncode == 3 and a.out.count("撤銷") == 1 and not m.state()["failed"], a.info)


@scenario()
def listen_joins_a_secret_channel_meanwhile(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    a = Listen(m, check=False)
    until(lambda: m.hubs["one"].caps())
    (m.home / "state").mkdir(exist_ok=True)         # the bot has registered, but may not have saved anything yet
    (m.home / "state" / "one.e2e.json").write_text(json.dumps({"rooms": {"other": {}}}))        # as `botdle join` does
    m.set_state(next_check=time.time())
    ok("the version is not blamed", until(lambda: m.version() == NEW) and not m.state()["failed"], a.info)
    b = Listen(m, "0", check=False)
    ok("and the next listen goes on, for its ordinary channels", b.got(), b.info)


@scenario()
def listen_cancelled(m, ok):
    listen_put(m, NEW)
    for i, (sig, code) in enumerate([(signal.SIGTERM, 143), (signal.SIGINT, 130), (signal.SIGHUP, 129), (signal.SIGTERM, 143)], 1):
        a = Listen(m, check=False)
        until(lambda: listen_registered(m, NEW) == i)
        a.p.send_signal(sig)
        a.p.wait(10)
        ok(f"{sig.name} ({i}) ends it at once, with nothing printed", a.p.returncode == code and not a.out and "Traceback" not in a.err, a.info)
    b = Listen(m, "0", check=False)
    ok("and none of them counts against the version", b.got() and m.version() == NEW and not m.state().get("failed"), b.info)


@scenario()
def listen_cancelled_during_the_trial(m, ok):
    hang = ("def _try_listen(a, c: Connector) -> int:\n",
            "def _try_listen(a, c: Connector) -> int:\n    print('TRIAL', os.getpid(), flush=True)\n    time.sleep(60)\n")
    m.release.body = sign(m.build(NEW, hang), GOOD)
    for sig in (signal.SIGTERM, signal.SIGINT):
        a = Listen(m)
        until(lambda: "TRIAL" in a.err)
        child = int(re.search(r"TRIAL (\d+)", a.err).group(1))
        a.p.send_signal(sig)
        a.p.wait(10)
        ok(f"{sig.name} ends the trial too", not Path(f"/proc/{child}").exists() if sys.platform == "linux" else True, a.info)
        ok(f"{sig.name}: what the trial prints is not in what the agent reads", not a.out, a.info)
    ok("and says nothing about the version", not m.state()["failed"] and m.version() == NOW, m.state())


@scenario(consts=dict(FAST, PROVEN_AFTER="0.5"))
def listen_new_version_crashes(m, ok):
    """It works until the first message, which comes long after the start."""
    hub = m.hubs["one"]
    listen_put(m, NEW, (HANDOVER, "        raise KeyError('boom')\n" + HANDOVER))
    a = Listen(m, check=False)
    until(lambda: listen_registered(m, NEW))
    time.sleep(1)
    e = hub.post_human("@echo hello")
    ok("the previous version is back and prints the message in the same call", a.got("@echo hello") and m.version() == NOW
       and m.state()["failed"] == {NEW: "crash"} and hub.caps()[-1] == f"update_failed:{NEW}:crash", (hub.caps(), a.info))
    listen_answers(m, ok, e)


@scenario()
def listen_new_version_crashes_after_printing(m, ok):
    hub = m.hubs["one"]
    listen_put(m, NEW, ("        if may_skip(ev):\n            print(tr(\"If no", "        raise KeyError('boom')\n        if may_skip(ev):\n            print(tr(\"If no"))
    e = hub.post_human("@echo hello")
    a = Listen(m, check=False)
    a.p.wait(20)
    ok("the message is not printed a second time by the previous version", a.p.returncode == 1 and a.out.count("@echo hello") == 1
       and m.version() == NOW and m.state()["failed"] == {NEW: "crash"}, a.info)
    b = Listen(m, check=False)
    ok("which the next listen is: not answered yet, so it comes again", b.got("@echo hello"), b.info)
    listen_answers(m, ok, e)


@scenario()
def on_windows(m, ok):
    """Without fcntl the module still loads and says that updates are by hand."""
    code = ("import sys; sys.modules['fcntl'] = None; sys.path.insert(0, sys.argv[1]); import botdle; "
            "c = botdle.Connector('http://h', 't', 'one', botdle.echo_handler, capabilities=['echo']); "
            "c.updates = botdle.AutoUpdate(c); sys.platform = 'win32'; print(c._hello()['capabilities']); c.updates.idle(); "
            "print(c.updates.answer()); print('code', botdle.main(['update']))")
    r = subprocess.run([sys.executable, "-c", code, str(m.dir)], env=m.env, capture_output=True, text=True)
    ok("reported as platform", "['echo', 'os:windows', 'update_command', 'update_manual:platform']" in r.stdout, r.stdout + r.stderr)
    ok("`botdle update` too", "code 2" in r.stdout and r.stdout.count("重新下載 botdle.py") == 2 and m.release.hits == 0, r.stdout + r.stderr)
    ok("/update says to download the file again", "重新下載 botdle.py" in r.stdout and "curl" not in r.stdout and "| sh" not in r.stdout, r.stdout + r.stderr)


def main():
    signal.signal(signal.SIGINT, signal.default_int_handler)     # a shell's background job ignores it, and so would the bots
    # As published: no plain http, and the scheme check holds for redirects.
    code = ("import sys; sys.path.insert(0, sys.argv[1]); import botdle, urllib.request as u, urllib.error\n"
            "for f in (lambda: botdle._https_only('http://example.invalid/x'),\n"
            "          lambda: botdle._HttpsRedirects().redirect_request(u.Request('https://h/x'), None, 302, 'm', {}, 'http://h/y')):\n"
            "    try: f(); print('followed')\n    except urllib.error.URLError: print('refused')\n")
    r = subprocess.run([sys.executable, "-B", "-c", code, str(HERE.parent)], capture_output=True, text=True)
    check("the release is fetched by https only, redirects included", r.stdout.split() == ["refused"] * 2, r.stdout + r.stderr)
    check("the release URL is https", 'RELEASE_URL = "https://raw.githubusercontent.com/weiting-tw/Botdle/connector-release/botdle.py.signed"' in SOURCE)
    r = subprocess.run([sys.executable, "-B", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import botdle; print(*botdle.RELEASE_KEYS, sep='\\n')",
                        str(HERE.parent)], capture_output=True, text=True)
    (TMP / "published").write_text(r.stdout)
    prints = subprocess.run(["ssh-keygen", "-l", "-f", str(TMP / "published")], capture_output=True, text=True).stdout
    check("the release keys are the two that were checked, with nothing after them",
          re.findall(r"SHA256:\S+", prints) == ["SHA256:SLMgiUvPJ0clmJkjVaa36PIjF1BsfHsmJVLZFY0JDyU", "SHA256:0sqWvkCFVTjThkV1QzVScoKwL4chO/+LdAqo8qPjwzE"]
          and all(len(k.split(" ")) == 2 for k in r.stdout.splitlines()), prints + r.stderr)
    want = sys.argv[1:]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda s: s[1](), [s for s in SCENARIOS if not want or any(w in s[0] + "$" for w in want)]))
    failed = [n for n, ok in results if not ok]
    print("\n" + "\n".join("FAILED " + n for n in failed) + f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
