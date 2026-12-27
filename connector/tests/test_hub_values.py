"""Offline tests: the connector (connector/botdle.py) checks the values the hub
gives it before it uses them. Uses tests/mock_hub.py, tests/fake_hermes.py and
tests/fake_claude.py.

    python3 connector/tests/test_hub_values.py
"""
import contextlib
import importlib.util
import io
import json
import os
import shlex
import shutil
import socket
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, make_handler  # noqa: E402

BOT = HERE.parent / "botdle.py"
TMP = Path(tempfile.mkdtemp()).resolve()
os.environ["BOTDLE_CONFIG_DIR"] = str(TMP / "cfg")
os.environ["BOTDLE_STATE_DIR"] = str(TMP / "state")
os.environ["FAKE_HERMES_DIR"] = str(TMP / "hermes")
os.environ["FAKE_CLAUDE_DIR"] = str(TMP / "claude")
for name in list(os.environ):
    if name.lower().endswith("_proxy") or name.startswith("FAKE_") and name.endswith(("_MODE", "_DENIED")):
        del os.environ[name]
os.environ["NO_PROXY"] = os.environ["no_proxy"] = "*"
sys.modules["keyring"] = None            # credentials stay in the temp folder, never the OS store
(TMP / "t").mkdir()
tempfile.tempdir = str(TMP / "t")
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

RESULTS = []


def check(name, ok, extra=""):
    RESULTS.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok or extra == "" else f"  {str(extra)[:300]}"), flush=True)


def attempt(fn):
    """(result, None), or (None, the exception) so that one failure doesn't end the run."""
    try:
        return fn(), None
    except (Exception, SystemExit) as e:
        return None, e


class HubState(State):
    """mock_hub's State, with values a test can set."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.token = "bdl_test"
        self.urls = {}          # storage path -> the download link the hub gives for it
        self.upload_urls = {}   # file name -> the upload link the hub gives for it
        self.hops = {}          # /hop/<key> -> where it redirects to
        self.handle = "echo"    # the agent handle in the pair/token answer

    def signed(self, att, fresh=False):
        if att["path"] in self.urls:
            return dict(att, url=self.urls[att["path"]])
        return super().signed(att, fresh)


def start_hub(**kw):
    st = HubState(**kw)

    class H(make_handler(st)):
        def _redirect(self, code, to):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.send_response(code)
            self.send_header("Location", to)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _redirected(self):
            """/hop/<key> and /jump/<code>/... answer with a redirect."""
            path = urlparse(self.path).path
            if path.startswith("/hop/"):
                self._redirect(302, st.hops[path[len("/hop/"):]])
            elif path.startswith("/jump/"):
                code, rest = path[len("/jump/"):].split("/", 1)
                self._redirect(int(code), st.hops["jump"] + "/" + rest)
            else:
                return False
            return True

        def do_GET(self):
            if not self._redirected():
                super().do_GET()

        def do_PUT(self):
            if not self._redirected():
                super().do_PUT()

        def do_POST(self):
            if self._redirected():
                return
            parts = urlparse(self.path).path.split("/")
            if len(parts) == 5 and parts[2] == "events" and parts[4] == "status" and not parts[3].isdigit():
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                return self._send(404, {"error": "not_found", "message": "event not found"})
            super().do_POST()

        def _send(self, code, obj):
            if self.command == "POST" and code == 200:
                path = urlparse(self.path).path
                if path == "/v1/attachments" and obj["attachment"]["name"] in st.upload_urls:
                    obj = dict(obj, upload_url=st.upload_urls[obj["attachment"]["name"]])
                if path == "/v1/pair/token" and obj.get("status") == "ok":
                    obj = dict(obj, agent=dict(obj["agent"], handle=st.handle))
            super()._send(code, obj)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    st.base = f"http://127.0.0.1:{srv.server_address[1]}"
    st.port = srv.server_address[1]
    return st


class Other:
    """A server that is not the hub: it notes every request that reaches it."""

    def __init__(self):
        hits = self.hits = []

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _any(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                hits.append((self.command, self.path, self.headers.get("Authorization")))
                data = b"{}"
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PUT = _any

        srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.port = srv.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"

        # For other protocols: notes the connection and closes it at once.
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        self.raw_port = sock.getsockname()[1]

        def accept():
            while True:
                conn, _ = sock.accept()
                hits.append(("CONNECT", "", None))
                conn.close()
        threading.Thread(target=accept, daemon=True).start()


class Bot:
    """A connector in this process, fed one hub event at a time."""

    def __init__(self, st, profile, handler):
        self.st, self.logs = st, []
        self.c = botdle.Connector(st.base, st.token, profile, handler, log=self.logs.append)

    def deliver(self, text, **kw):
        """Post a message, take it and process it. Returns (event id, the reply or None, the error)."""
        eid = self.st.post_human(text, **kw)

        def run():
            for raw in self.c.store(self.c.poll(0)):
                self.c.process(raw)
        _, err = attempt(run)
        return eid, next((m for m in self.st.messages if m["event"] == eid), None), err


# ---------------------------------------------------------------------------
# 1. session_id
# ---------------------------------------------------------------------------
BAD_SESSIONS = ["-x", "--x=y", "a b", "a/b", "abc\n", "séance", "a" * 130, 5, {}]
GOOD_SESSIONS = ["20261224_135228_a1b2c3", str(uuid.uuid4()), "s_ab12cd34", "cron_ab12_20261224_135228",
                 "room_" + uuid.uuid4().hex, "a" * 128]


def short(value):
    return repr(value)[:24]


def cli_calls(folder):
    p = TMP / folder / "calls.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


def resumed(argv):
    return argv[argv.index("--resume") + 1] if "--resume" in argv else None


def session_cli(label, folder, make_handler_fn, runner, seed):
    st = start_hub()
    (TMP / folder).mkdir(exist_ok=True)
    (TMP / folder / "sessions.json").write_text(json.dumps({s: seed() for s in GOOD_SESSIONS}))
    logs = []
    bot = Bot(st, f"sess-{folder}", make_handler_fn(runner, log=logs.append))

    wrong = {k: [] for k in ("args", "prompt", "reply", "log", "stored", "next")}
    for n, bad in enumerate(BAD_SESSIONS):
        channel = {"id": f"ch-bad-{n}", "name": "general"}
        st.sessions[channel["id"]] = bad
        seen, n_logs, n_bot_logs = len(cli_calls(folder)), len(logs), len(bot.logs)
        _, reply, _ = bot.deliver("hello", channel=channel)
        calls = cli_calls(folder)[seen:]
        lines = logs[n_logs:] + bot.logs[n_bot_logs:]
        if not calls or any("--resume" in c["argv"] or str(bad) in c["argv"] for c in calls):
            wrong["args"].append(short(bad))
        prompts = [c.get("prompt") or c["argv"][-1] for c in calls]
        if not prompts or "[Botdle] 你是 Botdle 聊天室" not in prompts[0]:
            wrong["prompt"].append(short(bad))
        if not reply or f"{folder}[1]" not in reply["body"]:
            wrong["reply"].append(short(bad))
        if not any("session" in x.lower() for x in lines):
            wrong["log"].append(short(bad))
        new = st.sessions.get(channel["id"])
        stored = [s for s in st.session_log if s[0] == channel["id"]]
        if not stored or stored[-1][1] == bad or stored[-1][2] is not True:
            wrong["stored"].append(short(bad))
        seen = len(cli_calls(folder))
        bot.deliver("again", channel=channel)
        calls = cli_calls(folder)[seen:]
        if not (isinstance(new, str) and new != bad and len(calls) == 1 and resumed(calls[0]["argv"]) == new):
            wrong["next"].append(short(bad))

    for key, name in (("args", "a session id in the wrong shape is not given to the CLI"),
                      ("prompt", "a session id in the wrong shape: the prompt is the first-turn one"),
                      ("reply", "a session id in the wrong shape: the message still gets a normal reply"),
                      ("log", "a session id in the wrong shape is noted in the log"),
                      ("stored", "a session id in the wrong shape: the new session is stored with reset=true"),
                      ("next", "a session id in the wrong shape: the next message resumes the new session")):
        check(f"{label}: {name}", not wrong[key], wrong[key])

    missed = []
    for n, good in enumerate(GOOD_SESSIONS):
        channel = {"id": f"ch-good-{n}", "name": "general"}
        st.sessions[channel["id"]] = good
        seen = len(cli_calls(folder))
        _, reply, _ = bot.deliver("hello", channel=channel)
        calls = cli_calls(folder)[seen:]
        if not (reply and len(calls) == 1 and resumed(calls[0]["argv"]) == good):
            missed.append(short(good))
    check(f"{label}: session ids in the usual shapes are resumed", not missed, missed)


def test_hermes_session():
    runner = botdle.HermesRunner(str(HERE / "fake_hermes.py"), cwd=str(TMP))
    session_cli("Hermes", "hermes", botdle.hermes_handler, runner, list)


def test_claude_session():
    runner = botdle.ClaudeRunner(str(HERE / "fake_claude.py"), cwd=str(TMP / "work"))
    session_cli("Claude Code", "claude", botdle.claude_handler, runner, lambda: 1)


def test_custom_runner_session():
    got = []

    class Runner:
        def run(self, prompt, resume, env, folder, names):
            got.append(resume)
            return botdle.HermesResult(0, "ok", "s_new", "")

    st = start_hub()
    bot = Bot(st, "sess-custom", botdle.session_handler(Runner(), "Custom", log=lambda *_: None))
    wrong, missed = [], []
    for values, problems, expected in ((BAD_SESSIONS, wrong, lambda v: None), (GOOD_SESSIONS, missed, lambda v: v)):
        for value in values:
            channel = {"id": f"ch-{len(st.session_log)}-{len(got)}", "name": "general"}
            st.sessions[channel["id"]] = value
            seen = len(got)
            bot.deliver("hello", channel=channel)
            if got[seen:] != [expected(value)]:
                problems.append(short(value))
    check("another runner: resume is None for a session id in the wrong shape", not wrong, wrong)
    check("another runner: a session id in the usual shape is passed as resume", not missed, missed)


def test_command_session():
    script = TMP / "show_session.py"
    script.write_text("import json, os\nprint(json.dumps({'session': os.environ['BOTDLE_SESSION_ID']}))\n")
    st = start_hub()
    command = f"{shlex.quote(sys.executable)} -I {shlex.quote(str(script))}"
    bot = Bot(st, "sess-command", botdle.command_handler(command, 20))
    wrong, missed = [], []
    for n, (value, expected) in enumerate([(v, "") for v in BAD_SESSIONS] + [(v, v) for v in GOOD_SESSIONS]):
        channel = {"id": f"ch-{n}", "name": "general"}
        st.sessions[channel["id"]] = value
        _, reply, _ = bot.deliver("hello", channel=channel)
        seen, _ = attempt(lambda: json.loads(reply["body"])["session"])
        if seen != expected:
            (wrong if expected == "" else missed).append(short(value))
    check("--command: $BOTDLE_SESSION_ID is empty for a session id in the wrong shape", not wrong, wrong)
    check("--command: a session id in the usual shape is in $BOTDLE_SESSION_ID", not missed, missed)


# ---------------------------------------------------------------------------
# 2. download links
# ---------------------------------------------------------------------------
DATA = b"x" * 1000


def test_download_links():
    st, other = start_hub(), Other()
    secret = TMP / "local.txt"
    secret.write_text("a local file")
    got = {}

    def handler(ev, ctx):
        for a in ctx.download_attachments():
            got[a.name] = Path(a.local_path).read_bytes()
        return "seen"

    bot = Bot(st, "download", handler)

    def att(name, url=None):
        a = st.put_file(name, DATA, "text/plain")
        if url is not None:
            st.urls[a["path"]] = url(a) if callable(url) else url
        return a

    def hop(key, to):
        st.hops[key] = to
        return f"{st.base}/hop/{key}"

    cases = [
        ("a file: link", secret.as_uri()),
        ("a link to another port", f"{other.base}/x"),
        ("a link to another host name", lambda a: f"http://localhost:{st.port}/files/{a['path']}"),
        ("an ftp: link", f"ftp://127.0.0.1:{other.raw_port}/x"),
        ("a data: link", "data:text/plain,hello"),
        ("a link with userinfo before another address", f"http://127.0.0.1:{st.port}@127.0.0.1:{other.port}/x"),
        ("a link with userinfo before the hub's address", lambda a: f"http://user@127.0.0.1:{st.port}/files/{a['path']}"),
        ("a link that is a number", 5),
        ("a link that is an object", {"href": f"{other.base}/x"}),
        ("a redirect from the hub to another server", hop("away", f"{other.base}/x")),
        ("a redirect from the hub to a file: link", hop("file", secret.as_uri())),
    ]
    unlogged, blocked = [], []
    for n, (label, url) in enumerate(cases):
        bad, good = f"skip{n}.txt", f"keep{n}.txt"
        hits, lines = len(other.hits), len(bot.logs)
        _, reply, err = bot.deliver("files", attachments=[att(bad, url), att(good)])
        check(f"download: {label} is not fetched and nothing reaches another server",
              bad not in got and len(other.hits) == hits, (bad in got, other.hits[hits:]))
        if not any(bad in x for x in bot.logs[lines:]):
            unlogged.append(label)
        if got.get(good) != DATA or not reply or reply["body"] != "seen":
            blocked.append((label, repr(err)))
    check("download: each skipped attachment has a log line with its name", not unlogged, unlogged)
    check("download: the other attachments arrive and the message is answered", not blocked, blocked)

    target = att("target.txt")
    for label, to in (("a relative path", f"/files/{target['path']}"), ("a full link", f"{st.base}/files/{target['path']}")):
        name = f"moved-{label.split()[1]}.txt"
        bot.deliver("files", attachments=[att(name, hop(name, to))])
        check(f"download: a redirect within the hub given as {label} is followed", got.get(name) == DATA)


def test_download_links_https_hub():
    """No network: connections are only noted."""
    tried = []

    def no_connection(address, *a, **kw):
        tried.append((address[0], address[1]))
        raise OSError("no network in this test")

    def fetch(url):
        c = botdle.Connector("https://hub.example/functions/v1/api", "t", "https-hub", botdle.echo_handler,
                             log=lambda *_: None)

        def no_call(*a, **kw):
            raise botdle.HubError(500, "off", "no hub in this test")
        c.hub.call = no_call
        ev = botdle.Event({"event_id": 1, "channel": {"id": "c", "name": "general"},
                           "message": {"id": "m1", "body": "", "attachments": [
                               {"path": "a/b.txt", "name": "b.txt", "size": 10, "url": url}]}})
        ctx = botdle.Context(c, ev)
        del tried[:]
        _, err = attempt(ctx.download_attachments)
        ctx.cleanup()
        return list(tried), err

    real = socket.create_connection
    socket.create_connection = no_connection
    try:
        for url in ("https://hub.example/storage/x", "https://hub.example:443/x"):
            seen, err = fetch(url)
            check(f"https hub: {url} is fetched", ("hub.example", 443) in seen, (seen, err))
        seen, err = fetch("http://hub.example/x")
        check("https hub: http://hub.example/x is not fetched", ("hub.example", 80) not in seen and not err, (seen, err))
        seen, err = fetch("https://hub.example.other.test/x")
        check("https hub: https://hub.example.other.test/x is not fetched",
              not any(h != "hub.example" for h, _ in seen) and not err, (seen, err))
    finally:
        socket.create_connection = real


# ---------------------------------------------------------------------------
# 3. upload links
# ---------------------------------------------------------------------------
def test_upload_links():
    st, other = start_hub(), Other()
    target = TMP / "upload-target.txt"
    target.write_text("unchanged")
    out = TMP / "out"
    out.mkdir()

    def handler(ev, ctx):
        (out / ev.text).write_text("file content")
        ctx.attach(str(out / ev.text))
        return "the text"

    bot = Bot(st, "upload", handler)
    st.hops["up307"] = f"{other.base}/x"
    st.hops["up302"] = f"{other.base}/x"
    cases = [
        ("an upload link to another port", f"{other.base}/x"),
        ("an upload link to another host name", f"http://localhost:{st.port}/upload/x"),
        ("a file: upload link", target.as_uri()),
        ("an upload link that is a number", 5),
        ("a redirect from the hub to another server", f"{st.base}/hop/up302"),
        ("a 307 redirect from the hub to another server", f"{st.base}/jump/307/x"),
    ]
    st.hops["jump"] = other.base
    for n, (label, url) in enumerate(cases):
        name = f"up{n}.txt"
        st.upload_urls[name] = url
        hits, stored = len(other.hits), len(st.files)
        _, reply, err = bot.deliver(name)
        check(f"upload: {label}: the file is not sent",
              len(other.hits) == hits and len(st.files) == stored, other.hits[hits:])
        body = reply["body"] if reply else ""
        check(f"upload: {label}: the text goes out and names the file and why it is not attached",
              reply is not None and body.startswith("the text") and f"沒有附上：" in body and f"{name}（" in body
              and not reply["attachments"], (body, repr(err)))

    _, reply, err = bot.deliver("plain.txt")
    check("upload: a link on the hub works as before",
          reply is not None and reply["body"] == "the text" and [a["name"] for a in reply["attachments"]] == ["plain.txt"]
          and st.files[reply["attachments"][0]["path"]][0] == b"file content", (reply, repr(err)))


# ---------------------------------------------------------------------------
# 4. redirected API calls
# ---------------------------------------------------------------------------
def test_api_redirects():
    st, other = start_hub(), Other()
    st.hops["jump"] = other.base
    calls = [
        ("a GET answered with 302", "302", "", "GET", "/v1/events", None, {}),
        ("a POST answered with 302", "302", "", "POST", "/v1/heartbeat", {"self_status": "idle"}, {}),
        ("a GET answered with 307", "307", "", "GET", "/v1/events", None, {}),
        ("a database RPC call answered with 302", "302", botdle.EDGE_PATH, "POST", "/rest/v1/rpc/connector_sync", {},
         {"apikey": "sb_publishable_test"}),
    ]
    for label, code, suffix, method, path, body, kw in calls:
        hub = botdle.Hub(f"{st.base}/jump/{code}{suffix}", st.token)
        hits = len(other.hits)
        _, err = attempt(lambda: hub.call(method, path, body, **kw))
        check(f"hub API: {label} to another server: nothing reaches that server", len(other.hits) == hits,
              other.hits[hits:])
        check(f"hub API: {label} to another server fails with HubError", isinstance(err, botdle.HubError), repr(err))


# ---------------------------------------------------------------------------
# 5. files_dir
# ---------------------------------------------------------------------------
def cli(*args, stdin=""):
    """botdle.main in this process: (exit code or the exception, stdout, stderr)."""
    out, err, real = io.StringIO(), io.StringIO(), sys.stdin
    sys.stdin = io.StringIO(stdin)
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code, e = attempt(lambda: botdle.main(list(args)))
    finally:
        sys.stdin = real
    return e if e else code, out.getvalue(), err.getvalue()


def profile_for(st, profile):
    botdle.CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    (botdle.CONFIG_DIR / f"{profile}.json").write_text(json.dumps({"hub": st.base, "token": st.token}))


def keep_folder(name):
    folder = TMP / name
    folder.mkdir(exist_ok=True)
    (folder / "keep.txt").write_text("keep")
    return folder


def test_files_dir():
    st = start_hub()
    profile_for(st, "dirs")
    for label, attachments in (("a message without files", []),
                               ("a message with a file", [st.put_file("in.txt", b"in", "text/plain")])):
        folder = keep_folder(f"mine-{len(attachments)}")
        eid = st.post_human("hello", attachments=attachments, extra={"files_dir": str(folder)})
        code, out, err = cli("listen", "--profile", "dirs", "--minutes", "0.02")
        check(f"listen, {label}: a folder named in the hub's event is left alone",
              code == 0 and f"事件 {eid}" in out and (folder / "keep.txt").exists(), (code, err))
        keep_folder(folder.name)
        code, out, err = cli("reply", "--profile", "dirs", str(eid), stdin="done")
        check(f"reply, {label}: a folder named in the hub's event is left alone",
              code == 0 and st.events[eid]["state"] == "replied" and (folder / "keep.txt").exists(), (code, err))


# ---------------------------------------------------------------------------
# 6. event_id
# ---------------------------------------------------------------------------
class NoPause:
    """botdle's clock with retries that don't wait."""

    def __getattr__(self, name):
        return getattr(time, name)

    def sleep(self, s):
        pass


BAD_IDS = ["7;7", "9 9"]


def batch(st, bad):
    first = st.post_human("first good")
    st.post_human("odd one", extra={"event_id": bad})
    last = st.post_human("last good")
    return first, last


def acked(st):
    return [i for _, path, body in st.edge_calls if path == "/v1/events/ack" for i in body["event_ids"]]


def mentions_event(lines, bad):
    return any(bad in x or "event_id" in x or "事件" in x for x in lines)


def test_event_id_run():
    for bad in BAD_IDS:
        st = start_hub()
        profile = f"ids-run-{BAD_IDS.index(bad)}"
        bot = Bot(st, profile, botdle.echo_handler)
        first, last = batch(st, bad)
        fresh, err = attempt(lambda: bot.c.store(bot.c.poll(0)))
        ids = [r["event_id"] for r in fresh or []]
        journal = bot.c.journal
        check(f"run, event_id {bad!r}: it is not handed on for processing", ids == [first, last], (ids, repr(err)))
        check(f"run, event_id {bad!r}: it is not in the journal",
              bad not in journal.pending and bad not in journal.done and bool(journal.pending))
        check(f"run, event_id {bad!r}: it is not ACKed", bad not in acked(st) and first in acked(st), acked(st))
        check(f"run, event_id {bad!r}: the log has a line about it", mentions_event(bot.logs, bad), bot.logs)
        for raw in fresh or []:
            if raw["event_id"] != bad:
                attempt(lambda: bot.c.process(raw))
        check(f"run, event_id {bad!r}: the other events of the batch are answered",
              all(st.events[i]["state"] == "replied" for i in (first, last)), st.log)


def test_event_id_listen():
    real, botdle.time = botdle.time, NoPause()
    try:
        for bad in BAD_IDS:
            st = start_hub()
            profile = f"ids-listen-{BAD_IDS.index(bad)}"
            profile_for(st, profile)
            first, last = batch(st, bad)
            code, out, err = cli("listen", "--profile", profile, "--minutes", "0.02")
            state = botdle.STATE_DIR / f"{profile}.state.json"
            pending = json.loads(state.read_text())["pending"] if state.exists() else {}
            check(f"listen, event_id {bad!r}: it is not printed", "first good" in out and "odd one" not in out,
                  (code, out))
            check(f"listen, event_id {bad!r}: it is not in the journal", bad not in pending and str(first) in pending,
                  list(pending))
            check(f"listen, event_id {bad!r}: it is not ACKed", bad not in acked(st) and first in acked(st), acked(st))
            check(f"listen, event_id {bad!r}: the log has a line about it", mentions_event(err.splitlines(), bad), err)
            check(f"listen, event_id {bad!r}: the other events of the batch are printed",
                  code == 0 and "first good" in out and "last good" in out, (code, out))
    finally:
        botdle.time = real


# ---------------------------------------------------------------------------
# 7. connect and the agent handle
# ---------------------------------------------------------------------------
def test_connect_handle():
    st = start_hub()
    real = botdle.CONFIG_DIR, botdle.STATE_DIR

    def connect(case, handle, *extra):
        """Connect into empty folders under `case`; returns (code, output, every file written)."""
        root = TMP / "connect" / case
        root.mkdir(parents=True)
        botdle.CONFIG_DIR, botdle.STATE_DIR = root / "a" / "cfg", root / "a" / "state"
        st.pairings["bdd_c0"] = {"status": "approved"}
        st.handle = handle
        args = [x.replace("{root}", str(root)) for x in extra]
        code, out, err = cli("connect", "bdd_c0", "--hub", st.base, *args)
        files = sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())
        return code, out + err, files

    try:
        bad = ["../x", "", "a/b", "-x", "A b", "x\n", "x" * 41, 5, {"a": 1}]
        for n, handle in enumerate(bad):
            code, out, files = connect(f"bad{n}", handle)
            check(f"connect, handle {short(handle)}: ends with 2 and asks for --profile",
                  code == 2 and "--profile" in out, (code, out))
            check(f"connect, handle {short(handle)}: no file is written", not files, files)
        code, out, files = connect("profile-file", "../x", "--profile-file", "{root}/name")
        check("connect --profile-file with a handle in the wrong shape: ends with 2 and writes nothing",
              code == 2 and not files, (code, files))
        for n, handle in enumerate(["echo", "my-bot_2", "a" * 40, "7"]):
            code, out, files = connect(f"good{n}", handle)
            check(f"connect, handle {short(handle)}: used as the profile name",
                  code == 0 and files == [f"a/cfg/{handle}.json"], (code, files))
        code, out, files = connect("chosen", "../x", "--profile", "mine")
        check("connect --profile: the given name is used whatever the handle is",
              code == 0 and files == ["a/cfg/mine.json"], (code, files))
    finally:
        botdle.CONFIG_DIR, botdle.STATE_DIR = real


# ---------------------------------------------------------------------------
# 8. the sync offer in the register answer
# ---------------------------------------------------------------------------
def test_sync_offer():
    rpc, key = "/rest/v1/rpc/", "sb_publishable_one"
    bad = [
        ("a path with a space", rpc + "connector sync", key),
        ("a path with ..", rpc + "../connector_sync", key),
        ("a path with a second segment", rpc + "a/b", key),
        ("a path with no function name", rpc, key),
        ("a path ending in a newline", rpc + "connector_sync\n", key),
        ("a path with a non-ASCII letter", rpc + "sync_é", key),
        ("a path that is not a string", [rpc + "connector_sync"], key),
        ("an apikey with a newline", rpc + "connector_sync", "sb_\nkey"),
        ("an apikey with a space", rpc + "connector_sync", "sb key"),
        ("an apikey with a non-ASCII letter", rpc + "connector_sync", "sb_é"),
        ("an empty apikey", rpc + "connector_sync", ""),
        ("an apikey that is not a string", rpc + "connector_sync", 5),
    ]

    def register(n, path, apikey):
        st = start_hub(sync=True)
        st.sync_path, st.apikey = path, apikey
        logs = []
        c = botdle.Connector(st.base + botdle.EDGE_PATH, st.token, f"sync-{n}", botdle.echo_handler, log=logs.append)
        info, err = attempt(c.register)
        state = botdle.STATE_DIR / f"sync-{n}.state.json"
        stored = json.loads(state.read_text()).get("sync") if state.exists() else None
        return st, c, info, err, stored

    def message(st, c):
        eid = st.post_human("hello")

        def run():
            for raw in c.store(c.poll(0)):
                c.process(raw)
        _, err = attempt(run)
        return st.events[eid]["state"], err

    real, botdle.time = botdle.time, NoPause()
    try:
        for n, (label, path, apikey) in enumerate(bad):
            st, c, info, err, stored = register(n, path, apikey)
            check(f"sync offer, {label}: it is not used and not stored", c.sync is None and stored is None,
                  (c.sync, stored))
            state, err2 = message(st, c)
            check(f"sync offer, {label}: register succeeds and a message is handled through Edge",
                  bool(info) and not err and state == "replied" and not st.rpc_calls,
                  (repr(err), repr(err2), state, len(st.rpc_calls)))
        for n, name in enumerate(["connector_sync", "Sync_2"]):
            st, c, info, err, stored = register(f"good{n}", rpc + name, key)
            expected = {"path": rpc + name, "apikey": key}
            check(f"sync offer, the function name {name}: it is used and stored",
                  bool(info) and c.sync == expected and stored == expected, (c.sync, stored, repr(err)))
    finally:
        botdle.time = real


def main():
    try:
        for test in (test_hermes_session, test_claude_session, test_custom_runner_session, test_command_session,
                     test_download_links, test_download_links_https_hub, test_upload_links, test_api_redirects,
                     test_files_dir, test_event_id_run, test_event_id_listen, test_connect_handle,
                     test_sync_offer):
            _, err = attempt(test)
            if err:
                check(f"{test.__name__} runs to the end", False, repr(err))
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    failed = [n for n, ok in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
