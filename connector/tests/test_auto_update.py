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

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import EDGE, State, make_handler  # noqa: E402

SOURCE = (HERE.parent / "botdle.py").read_text()
NOW = re.search(r'^VERSION = "botdle-py/(.*)"$', SOURCE, re.M).group(1)
NEW, NEWER, OLD = "9.0.0", "9.1.0", "0.0.1"
OS_CAP = {"darwin": "os:macos", "linux": "os:linux"}[sys.platform]
TMP = Path(tempfile.mkdtemp(prefix="botdle-auto-update-"))
FAST = {"FIRST_CHECK": "(0.1, 0.2)", "CHECK_EVERY": "(1, 1.5)", "FOLLOW_AFTER": "(0.5, 1)", "TRIAL_TIME": "8", "TRIAL_MAX": "30"}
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


def key(name):
    f = TMP / name
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", str(f)], check=True)
    return f, " ".join(f.with_suffix(".pub").read_text().split()[:2])


def sign(data, keyfile, namespace="botdle-connector"):
    return subprocess.run(["ssh-keygen", "-Y", "sign", "-n", namespace, "-f", str(keyfile)], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True).stdout + data


class Release:
    """The place the release file is published."""

    def __init__(self):
        self.body, self.hits, self.answers, self.cut, self.missing, self.go_http = b"", 0, [], False, False, False
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                outer.hits += 1
                etag = '"' + hashlib.sha256(outer.body).hexdigest()[:16] + '"'
                code = 404 if outer.missing else 304 if self.headers.get("If-None-Match") == etag else 200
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
        make = make_handler(self)
        st = self

        class H(make):
            def _send(self, code, obj):
                if code == 200 and st.extra_fields:
                    obj = dict(obj, **st.extra_fields)
                super()._send(code, obj)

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
        src = re.sub(r'^RELEASE_KEYS = .*$', f"RELEASE_KEYS = {tuple(self.keys)!r}", src, flags=re.M)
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
        self.shared.write_text(json.dumps({**self.state(), **kw}))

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


GOOD, KEY = key("good")
OTHER, _ = key("other")
BROKEN = ("def main(argv=None):\n", "def main(argv=None):\n    sys.exit(5)\n")
RUN = "    def run(self):\n        if self.register("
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
    m.release.missing = True
    m.start()
    until(lambda: m.release.hits >= 2)
    m.release.missing, m.release.body = False, sign(m.build(NOW), GOOD)
    until(lambda: 200 in m.release.answers)
    time.sleep(0.5)
    sent = [b["capabilities"][-1] for _, path, b in m.hubs["one"].edge_calls if path == "/v1/register"]
    ok("two misses, then a good one: no report", set(sent) == {"auto_update"} and m.release.answers.count(404) == 2, (sent, m.release.answers))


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


@scenario()
def file_changed_during_the_trial(m, ok):
    mine = m.build(NOW) + b"# changed by hand\n"
    m.release.body = sign(m.build(NEW), GOOD)
    m.hubs["one"].on_register = lambda who: m.prog.write_bytes(mine) if who == NEW else None
    m.consts = LATER
    p = m.start()
    ok("the file changed by hand stays", until(lambda: "不換檔" in m.log()) and m.prog.read_bytes() == mine and p.poll() is None)
    ok("and the version is not marked as failed", not m.state()["failed"], m.state())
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
    for _ in range(4):
        m.start().wait(20)
    ok("starts that end because the hub is away don't count", m.version() == NEW and not m.state()["failed"], m.state())


@scenario()
def normal_stops_after_the_update(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p = m.start()
    until(lambda: m.on(p, NEW))
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGTERM, signal.SIGTERM):
        until(lambda: m.log().count("已上線") and m.hubs["one"].seen[-1][1] == "/v1/events")
        time.sleep(0.3)
        p.send_signal(sig)
        p.wait(10)
        p = m.start()
        until(lambda: m.on(p, NEW))
    ok("are not counted as crashes", m.version() == NEW and not m.state()["failed"], m.state())
    m.cmd("forget", "--profile", "one")
    ok("forget removes the start count too", not (m.home / "state" / "one.start.json").exists())


@scenario(consts=dict(FAST, PROVEN_AFTER="1"))
def survives_long_enough(m, ok):
    m.release.body = sign(m.build(NEW), GOOD)
    p, rec = m.start(), m.home / "state" / "one.start.json"
    until(lambda: m.on(p, NEW))
    ok("marks the version as good", until(lambda: rec.exists() and json.loads(rec.read_text()).get("ok") is True))


@scenario()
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


@scenario()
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


@scenario()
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


@scenario(bots=("one", "two"))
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


@scenario(consts=LATER)
def update_message(m, ok):
    hub = m.hubs["one"]
    m.release.body = sign(m.build(NOW), GOOD)
    p = m.start()
    until(lambda: hub.caps())
    r = m.ask("@echo /update")
    ok("up to date", len(r) == 1 and "已是最新版" in r[0] and NOW in r[0], r)
    m.release.body = sign(m.build(NEW), OTHER)
    r = m.ask("/update")
    ok("a bad signature is said, with the owner's command", len(r) == 1 and "簽章" in r[0] and "install.sh | sh" in r[0], r)
    m.release.missing = True
    r = m.ask("/update")
    ok("so is a failed download", len(r) == 1 and "抓不到" in r[0] and "install.sh | sh" in r[0], r)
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
    ok("nothing is fetched and /update names the command to switch it on",
       r.returncode == 0 and m.release.hits == 0 and len(a) == 1 and "~/.local/bin/botdle auto-update on" in a[0], a)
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


@scenario()
def on_windows(m, ok):
    """Without fcntl the module still loads and says that updates are by hand."""
    code = ("import sys; sys.modules['fcntl'] = None; sys.path.insert(0, sys.argv[1]); import botdle; "
            "c = botdle.Connector('http://h', 't', 'one', botdle.echo_handler, capabilities=['echo']); "
            "c.updates = botdle.AutoUpdate(c); sys.platform = 'win32'; print(c._hello()['capabilities']); c.updates.idle()")
    r = subprocess.run([sys.executable, "-c", code, str(m.dir)], env=m.env, capture_output=True, text=True)
    ok("reported as platform", "['echo', 'os:windows', 'update_command', 'update_manual:platform']" in r.stdout, r.stdout + r.stderr)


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
    want = sys.argv[1:]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda s: s[1](), [s for s in SCENARIOS if not want or any(w in s[0] + "$" for w in want)]))
    failed = [n for n, ok in results if not ok]
    print("\n" + "\n".join("FAILED " + n for n in failed) + f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
