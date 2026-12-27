"""Offline tests: what people read from the connector, web/install.sh and
connector/macos/hermes-service.sh is Chinese on a Chinese computer, else English.

    python3 connector/tests/test_language.py

HOME is a temp folder and launchctl, systemctl, uname and defaults are stubs, so
nothing of this machine is touched.
"""
import ast
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

ROOT = HERE.parent.parent
BOT, INSTALL, SERVICE = HERE.parent / "botdle.py", ROOT / "web" / "install.sh", HERE.parent / "macos" / "hermes-service.sh"
# Han, kana, bopomofo and full-width signs. Not U+FF20: the connector writes it for @ in any language.
CJK = re.compile("[\u3000-\u312f\u3400-\u9fff\uf900-\ufaff\uff01-\uff1f\uff21-\uffef]")
TMP = Path(tempfile.mkdtemp()).resolve()
results = []


def check(name, ok, info=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(info)[-600:]))


def stub(folder, name, body):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text("#!/bin/sh\n" + body + "\n")
    (folder / name).chmod(0o755)


BASE = {k: v for k, v in os.environ.items()
        if not k.startswith(("BOTDLE_", "LC_", "HERMES_")) and k not in ("LANG", "LANGUAGE", "XPC_SERVICE_NAME")}


def env(folder, **more):
    return dict(BASE, HOME=str(folder), PATH=f"{folder}/stub:{os.environ['PATH']}", PYTHONDONTWRITEBYTECODE="1", **more)


def run(cmd, e, stdin=""):
    r = subprocess.run([str(x) for x in cmd], env=e, input=stdin, capture_output=True, text=True, timeout=60)
    return r.stdout + r.stderr


# ---------------------------------------------------------------------------
# Which language
# ---------------------------------------------------------------------------
def languages(*names):
    return "echo asked >> \"$HOME/asked\"\ncat <<'E'\n(\n" + ",\n".join(f'    "{n}"' for n in names) + "\n)\nE"


APPLE_ZH = languages("ja-JP", "zh-Hant-TW", "en-TW")
CASES = [   # what is set, on which system, what `defaults` does, Chinese?
    ({"LANG": "zh_TW.UTF-8"}, "Linux", "", True), ({"LANG": "zh_HK.UTF-8"}, "Linux", "", True),
    ({"LANG": "zh_CN.UTF-8"}, "Linux", "", True), ({"LANG": "yue_HK.UTF-8"}, "Linux", "", True),
    ({"LANG": "en_US.UTF-8"}, "Linux", APPLE_ZH, False), ({"LANG": "ja_JP.UTF-8"}, "Linux", APPLE_ZH, False),
    ({"LANG": "C.UTF-8"}, "Linux", APPLE_ZH, False), ({}, "Linux", APPLE_ZH, False),
    ({"LC_ALL": "en_US.UTF-8", "LC_MESSAGES": "zh_TW.UTF-8", "LANG": "zh_TW.UTF-8"}, "Linux", "", False),
    ({"LC_ALL": "zh_TW.UTF-8", "LANG": "en_US.UTF-8"}, "Linux", "", True),
    ({"LC_MESSAGES": "zh_TW.UTF-8", "LANG": "en_US.UTF-8"}, "Linux", "", True),
    ({"LC_ALL": "", "LANG": "zh_TW.UTF-8"}, "Linux", "", True),
    # LC_ALL for the encoding only, as in containers. A plain C is someone's choice.
    ({"LC_ALL": "C.UTF-8", "LANG": "zh_TW.UTF-8"}, "Linux", "", True), ({"LC_ALL": "C.UTF-8", "LC_MESSAGES": "zh_TW.UTF-8"}, "Linux", "", True),
    ({"LC_ALL": "C.UTF-8", "LANG": "en_US.UTF-8"}, "Linux", "", False), ({"LC_ALL": "C.UTF-8"}, "Linux", "", False),
    ({"LC_ALL": "C", "LANG": "zh_TW.UTF-8"}, "Linux", "", False),
    ({}, "Darwin", APPLE_ZH, True), ({"LANG": "C.UTF-8"}, "Darwin", APPLE_ZH, True),
    ({"LANG": "en_US.UTF-8"}, "Darwin", APPLE_ZH, False), ({"LANG": "zh_TW.UTF-8"}, "Darwin", languages("en-US"), True),
    ({}, "Darwin", languages("en-TW", "zh-Hant-TW"), False), ({}, "Darwin", languages("ja-JP", "fr-FR"), False),
    ({}, "Darwin", "echo 'does not exist' >&2; exit 1", False), ({}, "Darwin", "exec sleep 30", False),
]


WINDOWS = """import ctypes, sys, types
sys.path.insert(0, sys.argv[1])
import botdle
if sys.argv[2] != "None":
    ctypes.windll = types.SimpleNamespace(kernel32=types.SimpleNamespace(GetUserDefaultUILanguage=lambda: int(sys.argv[2])))
sys.platform = "win32"
print(botdle._chinese())"""


def which_language():
    patched = ("import sys, runpy, urllib.request; sys.platform = {'Darwin': 'darwin', 'Linux': 'linux'}[sys.argv[1]]; bot = sys.argv[2]; "
               "sys.argv = [bot, 'pair', '--finish']; runpy.run_path(bot, run_name='__main__')")
    for i, (said, system, defaults, chinese) in enumerate(CASES):
        home = TMP / f"which{i}"
        stub(home / "stub", "uname", f"echo {system}")
        stub(home / "stub", "defaults", defaults)
        name = f"{' '.join(f'{k}={v}' for k, v in said.items()) or 'no locale'} on {system}"
        for what, cmd in (("botdle.py", [sys.executable, "-c", patched, system, BOT]), ("install.sh (dash)", ["dash", INSTALL, "--wat"]),
                          ("install.sh (bash)", ["bash", "--posix", INSTALL, "--wat"]), ("hermes-service.sh", ["bash", SERVICE, "wat"])):
            (home / "asked").unlink(missing_ok=True)
            began = time.monotonic()
            out = run(cmd, env(home, **said))
            took, asked = time.monotonic() - began, (home / "asked").exists()
            check(f"{what}: {name} -> {'Chinese' if chinese else 'English'} ({i})", out.strip() and bool(CJK.search(out)) == chinese, out)
            if system == "Linux" or defaults.startswith("exec"):
                check(f"{what}: ... without asking `defaults` elsewhere than on a Mac, or waiting for it ({i})", not asked and took < 15, took)
    # Windows sets no locale: the language of its windows (0x0404 zh-TW, 0x0804 zh-CN, 0x0C04 zh-HK, 0x0409 en-US, 0x0411 ja-JP).
    for lang, said, chinese in ((0x0404, {}, True), (0x0804, {}, True), (0x0C04, {}, True), (0x0409, {}, False), (0x0411, {}, False),
                                (0x0404, {"LANG": "en_US.UTF-8"}, False), (0x0409, {"LC_ALL": "zh_TW.UTF-8"}, True), (None, {}, False)):
        out = run([sys.executable, "-c", WINDOWS, BOT.parent, str(lang)], env(TMP / "windows", **said)).strip()
        check(f"botdle.py: {said or 'no locale'} on Windows in {lang and hex(lang)} -> {'Chinese' if chinese else 'English'}", out == str(chinese), out)
    # The plists of hermes-service.sh set LANG for UTF-8 only; older ones say nothing else.
    home = TMP / "xpc"
    stub(home / "stub", "uname", "echo Darwin")
    stub(home / "stub", "defaults", APPLE_ZH)
    for label in ("app.botdle.hermes", "app.botdle.hermes.update"):
        out = run(["bash", SERVICE, "wat"], env(home, LANG="en_US.UTF-8", XPC_SERVICE_NAME=label))
        check(f"a service {label} from before this follows the Mac's languages, not the LANG of its plist", CJK.search(out), out)
        out = run(["bash", SERVICE, "wat"], env(home, LANG="en_US.UTF-8", LC_MESSAGES="en_US.UTF-8", XPC_SERVICE_NAME=label))
        check(f"a service {label} speaks what its owner's plist says", not CJK.search(out), out)


# ---------------------------------------------------------------------------
# Everything said, in both languages
# ---------------------------------------------------------------------------
# Runs next to a copy of botdle.py: what it posts and logs in cases that need no process of their own.
INSIDE = r"""
import json, sys, types
sys.path.insert(0, sys.argv[1])
import botdle as b
said, logs = {}, []
class Hub:
    base = "http://hub.invalid"
    def __init__(self): self.sent, self.fail = [], None
    def check(self, url): raise ValueError(b.HubError(302, "x", "y").message)
    def call(self, method, path, body=None, **kw):
        if self.fail and path in self.fail: raise self.fail[path]
        self.sent.append((path, body or {}))
        return {"message_id": "m1", "duplicate": True, "upload_url": "http://elsewhere.invalid/x"}
def event(text="hi", kind="human", **m):
    bots = [{"handle": "me", "you": True}, {"handle": "ann", "online": True}]
    return {"event_id": 7, "you": {"handle": "me"}, "reactions": None, "channel_context": None, "session_id": "s-1",
            "channel": {"id": "c", "name": "general", "bots": bots},
            "message": {"id": "m", "body": text, "sender": {"kind": kind, "agent_handle": "ann", "display_name": "Ann"}, **m}}
class Runner:
    def __init__(self, *a, **k): self.result = b.HermesResult(*a, **k)
    def run(self, *a): return self.result
def bot(handler, fail=None):
    c = b.Connector("http://hub.invalid", "t", "one", handler, log=logs.append)
    c.hub = Hub(); c.hub.fail = fail
    return c
def play(name, handler, raw=None, fail=None):
    c = bot(handler, fail)
    c.process(raw or event())
    said[name] = [body.get("body") or str(body.get("detail") or "") for path, body in c.hub.sent if path == "/v1/messages" or body.get("state") == "failed"]
agent = lambda *a, **k: b.session_handler(Runner(*a, **k), "Hermes", log=logs.append)
limit = b.HubError(400, "bad_request", "file is 9 bytes, over the 25 MB limit for x")
programs = b.HubError(400, "bad_request", "programs and installers (.exe) are not allowed")
files = b.HubError(403, "forbidden", "bot_permission: this bot may not send files here")
tasks = b.HubError(403, "forbidden", "bot_permission: this bot may not give tasks here")
play("echo", b.echo_handler)
play("no web search", agent(0, "It is so.", "s-1", "", ("WebSearch",)))
play("only a task", agent(0, "```task:ann\ngo\n```", "s-1", ""))
play("no text", agent(0, "", None, ""))
play("unknown session", agent(1, "", None, "session not found"))
play("long", lambda e, c: "x" * 40000)
play("bad session id", agent(0, "ok", None, ""), dict(event(), session_id="not valid!"))
def attach(e, c):
    open(c.outbox() / "empty.txt", "w").close(); open(c.outbox() / "a.txt", "w").write("a"); c.attach_outbox(); c.attach("/nowhere/x.txt")
play("files", attach)
for name, e in (("size", limit), ("programs", programs), ("files off", files)):
    play("files " + name, attach, fail={"/v1/attachments": e})
def task(e, c): c.task("ann", "go", goal="g", done_when="d"); return "ok"
c = bot(task); c.send_tasks(7, [("ann", "go")])
class Once(Hub):
    def call(self, method, path, body=None, **kw):
        if (body or {}).get("type") == "task_request": raise tasks
        return super().call(method, path, body, **kw)
c = bot(task); c.hub = Once(); c.process(event()); said["task refused"] = [x["body"] for p, x in c.hub.sent if p == "/v1/messages"]
class Old(Hub):
    def call(self, method, path, body=None, **kw):
        if (body or {}).get("state") == "read": raise b.HubError(400, "bad_request", "bad state")
        return super().call(method, path, body, **kw)
c = bot(agent(0, b.SKIP, "s-1", "")); c.hub = Old(); c.process(event(kind="agent")); said["read"] = [x["body"] for p, x in c.hub.sent if p == "/v1/messages"]
c = bot(lambda e, x: 1 / 0); c.process(event())
c.take(dict(event()))
c.interval = 5; said["pace"] = c.pace_line(); c.sync = {}; c.sync = {"path": "x"}; said["pace rpc"] = c.pace_line()
c.idle_after = 0; c.journal.talked_at = 0; c.next_pace(5, False, -1000)
c.store({"events": [{"event_id": "x"}]})
for url in ("http://[", "http://elsewhere.invalid"):
    try: b.Hub("http://hub.invalid").check(url)
    except ValueError as e: said["address " + url] = str(e)
for name in ("find_hermes", "find_claude"): setattr(b, name, lambda x=None: None)
a = types.SimpleNamespace(hermes_bin=None, claude_bin=None)
for f in (b.make_hermes_runner, b.make_claude_runner):
    try: f(a)
    except SystemExit as e: said[f.__name__] = str(e)
for r in (b.HermesRunner, b.ClaudeRunner):
    try: r("/nowhere/x").run("hi")
    except b.HandlerFailure as e: said[r.__name__] = e.message
# "/update" and the update itself
u = b.AutoUpdate(bot(b.echo_handler)); u.ssh_keygen = "x"
manual = u.manual
for why in b.MANUAL:
    u.manual = lambda st, why=why: why
    said["/update " + why] = u.answer()
u.manual = lambda st: ""
for code, version in (("none", ""), ("signature", ""), ("download", ""), ("timeout", ""), ("ok", b.MINE), ("ok", "9.9.9")):
    u.fetch = lambda st, now=False, code=code, version=version: (code, version, b"new")
    said[f"/update {code} {version}"] = u.look()
    said["update " + code + version] = None
for failed in ("start", "crash"):
    b._write_private(b.SHARED, dict(b._shared(), failed={"9.9.9": failed}))
    said["/update again " + failed] = [u.look(), u.look()]
    b._write_private(b.SHARED, dict(b._shared(), asked=0))
def unwritable(st, now=False): raise PermissionError(13, "no")
u.fetch = unwritable; said["/update write"] = u.look()
del u.fetch
def gone(etag): raise OSError("gone")
b._download_release = gone; u.fetch(b._shared())
b._download_release = lambda etag: (b"x", ""); b._signed_program = lambda *a: None; u.fetch(b._shared())
b.PREVIOUS.write_bytes(b.PROGRAM.read_bytes()); u.go_back(b._shared(), "9.9.9", "start"); u.restart = lambda: None
u.guard = {"version": b.MINE, "starts": []}; u.crashed(KeyError("x"))
u.trial = lambda *a: False; u.install(b._shared(), "9.9.9", b"new")
u.trial = lambda *a: True; u.install(b._shared(), "9.9.9", b"new")
for name in ("unknown session", "bad session id"): del said[name]     # only their log lines are ours
said = {k: v for k, v in said.items() if v}
print(json.dumps({"said": said, "logs": [str(x) for x in logs]}))
"""


def everything(tag, locale):
    """Runs the programs in one language. Yields (name, text)."""
    home = TMP / tag
    bin_ = home / "stub"
    stub(bin_, "uname", 'echo "${OS_NAME:-Linux}"')
    stub(bin_, "defaults", "exit 1")
    stub(bin_, "sleep", ":")
    stub(bin_, "launchctl", 'case "$*" in "print "*stopped) exit 113 ;; "kickstart "*) exit "${KICK_RC:-0}" ;; esac')
    stub(bin_, "systemctl", 'case "$*" in *is-active*stopped*) echo inactive; exit 3 ;; *is-active*) echo active ;; '
                            '*restart*) exit "${KICK_RC:-0}" ;; esac')
    stub(bin_, "systemd-run", 'for a; do shift; case "$a" in --user|--collect|--quiet) ;; --setenv=*) set -- "$@" "${a#--setenv=}" ;; '
                              '*) set -- "$@" "$a" ;; esac; done\nexec env -i "$@"')
    stub(bin_, "fakepy", 'echo "py LC_MESSAGES=$LC_MESSAGES"')
    for name in ("hermes", "claude"):
        shutil.copy(HERE / f"fake_{name}.py", bin_ / name)
        (bin_ / name).chmod(0o755)
    st = State()
    srv, url = serve(st)
    e = env(home, LANG=locale, BOTDLE_HUB=url, FAKE_HERMES_DIR=str(home / "fh"), FAKE_CLAUDE_DIR=str(home / "fc"),
            BOTDLE_CONNECTOR_URL=BOT.as_uri(), PYTHON_KEYRING_BACKEND="keyring.backends.fail.Keyring", BOTDLE_INSTALL_WAIT="0")

    prog = home / "copy" / "botdle.py"
    prog.parent.mkdir()
    shutil.copy(BOT, prog)

    def bot(*args, stdin="", **more):
        return run([sys.executable, prog, *args], dict(e, **more), stdin)

    def code(status="approved"):
        name = f"bdd_x{len(st.pairings)}"
        st.pairings[name] = {"status": status}
        return name

    yield "run without a profile", bot("run", "--profile", "nope")
    yield "status without a profile", bot("status", "--profile", "nope")
    yield "connect with something else", bot("connect", "hello")
    yield "connect with an unknown code", bot("connect", "bdd_unknown")
    for status in ("expired", "cancelled", "consumed", "pending", "strange"):
        yield f"connect with a code that is {status}", bot("connect", code(status))
    yield "connect", bot("connect", code())
    yield "status", bot("status", "--profile", "echo")
    yield "pair without a name", bot("pair")
    yield "pair --finish with nothing to finish", bot("pair", "--finish")
    st.auto_approve = False
    yield "pair --no-wait", bot("pair", "--name", "Echo", "--no-wait")
    yield "pair --finish too early", bot("pair", "--finish")
    st.pair_calls += ["cut"] * 3
    yield "pair without a hub", bot("pair", "--finish")
    st.approve_all()
    yield "pair --finish", bot("pair", "--finish")
    for status in ("expired", "cancelled", "consumed", "strange"):
        bot("pair", "--name", "Echo", "--no-wait")
        next(p for p in st.pairings.values() if p["status"] == "pending")["status"] = status
        yield f"pair with a code that is {status}", bot("pair", "--finish")
    st.auto_approve = True
    yield "pair", bot("pair", "--name", "Echo")

    before = st.post_human("@echo hello", attachments=[dict(st.put_file("a.txt", b"a", "text/plain"), size=0)])
    yield "run --once", bot("run", "--profile", "echo", "--echo", "--once")
    yield "the echo bot's reply", "\n".join(m["body"] for m in st.messages if m["event"] == before)
    st.post_human("@echo hello")
    yield "run --hermes", bot("run", "--profile", "echo", "--hermes", "--once")
    st.post_human("@echo hello")
    yield "run --claude", bot("run", "--profile", "echo", "--claude", "--once", FAKE_CLAUDE_DENIED="WebSearch")
    st.post_human("@echo hello")
    yield "a command that fails", bot("run", "--profile", "echo", "--command", "false", "--once")
    yield "run with no way to run", bot("run", "--profile", "echo", "--once")
    (prog.parent / ".auto-update.json").write_text('{"latest": "99.0.0"}')
    yield "listen, no message", bot("listen", "--profile", "echo", "--minutes", "0")
    event = st.post_human("@echo hello", extra={"message": {
        "id": "m0", "body": "hello", "hop": 1, "attachments": [], "sender": {"kind": "agent", "agent_handle": "ann"}}})
    out = bot("listen", "--profile", "echo", "--minutes", "1")
    # What stands between these two lines is for a model.
    yield "listen", re.sub(r"(?s)(\n===== [^\n]*\n).*?(\n----- )", r"\1\2", "\n" + out)
    yield "reply with nothing", bot("reply", "--profile", "echo", str(event))
    yield "reply with a missing file", bot("reply", "--profile", "echo", str(event), "--file", "/nowhere", stdin="x")
    yield "reply", bot("reply", "--profile", "echo", str(event), stdin="x")
    yield "reply a second time", bot("reply", "--profile", "echo", str(event), stdin="x")
    yield "reply to something else", bot("reply", "--profile", "echo", "999", stdin="x")
    event = st.post_human("@echo hello")
    bot("listen", "--profile", "echo", "--minutes", "1")
    yield "reply --read to a person", bot("reply", "--profile", "echo", str(event), "--read")
    st.revoked = True
    yield "reply, revoked", bot("reply", "--profile", "echo", str(event), stdin="x")
    yield "listen, revoked", bot("listen", "--profile", "echo", "--minutes", "0")
    yield "run, revoked", bot("run", "--profile", "echo", "--echo", "--once")
    st.revoked = False
    yield "hermes-test", bot("hermes-test")
    yield "claude-test", bot("claude-test")
    yield "hermes-test, no answer", bot("hermes-test", FAKE_HERMES_MODE="silent")
    for action in ("status", "off", "status", "on", "retry"):
        yield f"auto-update {action}", bot("auto-update", action)
    (prog.parent / ".auto-update.json").write_text(
        json.dumps({"latest": "99.0.0", "next_check": time.time() + 60, "problem": {"version": "99.0.0", "code": "start"}}))
    yield "auto-update status with a problem", bot("auto-update")
    clone = home / "clone" / "connector"
    clone.mkdir(parents=True)
    (clone.parent / ".git").mkdir()
    shutil.copy(BOT, clone)
    for args in (("update",), ("auto-update",), ("auto-update", "on")):
        yield f"{' '.join(args)} in a git clone", run([sys.executable, clone / "botdle.py", *args], e)
    swapped = home / "swapped" / "botdle.py"
    swapped.parent.mkdir()
    text = BOT.read_text()
    for name, old, new in (("nothing published", "RELEASE_URL = ", f'RELEASE_URL = "{url}/none"  # '),
                           ("no ssh-keygen", "def _find_ssh_keygen() -> Optional[str]:", "def _find_ssh_keygen():\n    return None\n\n\ndef _other():"),
                           ("no installer", "RELEASE_KEYS = (", "RELEASE_KEYS = ()\n_KEYS = (")):
        assert old in text
        swapped.write_text(text.replace(old, new, 1).replace('startswith("https://")', 'startswith("http://")')
                           .replace("ssh_keygen = _find_ssh_keygen()       #", "ssh_keygen = 'x' #" if name == "nothing published" else
                                    "ssh_keygen = _find_ssh_keygen()       #"))
        yield f"update, {name}", run([sys.executable, swapped, "update"], dict(e, BOTDLE_INSTALL_URL=(home / "none").as_uri()))
        yield f"auto-update, {name}", run([sys.executable, swapped, "auto-update"], e)
    inside = home / "inside"
    inside.mkdir()
    shutil.copy(BOT, inside / "botdle.py")
    r = subprocess.run([sys.executable, "-c", INSIDE, str(inside)], env=dict(e, BOTDLE_STATE_DIR=str(inside / "state")),
                       capture_output=True, text=True, timeout=60)
    found = json.loads(r.stdout.splitlines()[-1]) if r.returncode == 0 else {"said": {"it ran to the end": ""}, "logs": []}
    if r.returncode:
        print(r.stderr[-1500:])
    for name, said in found["said"].items():
        yield f"[posted or raised] {name}", said if isinstance(said, str) else "\n".join(said)
    for i, line in enumerate(found["logs"]):
        yield f"[log line {i}] {line[:40]!r}", line
    yield "forget", bot("forget", "--profile", "echo")

    # -- install.sh
    def install(*args, **more):
        return run(["dash", INSTALL, *args], dict(e, **more))

    home2 = home / "two"
    fresh = dict(HOME=str(home2), BOTDLE_CONFIG_DIR=str(home2 / "cfg"))
    home2.mkdir()
    yield "install.sh without a code", install(**fresh)
    yield "install.sh, an option without its value", install("--command")
    yield "install.sh, no such download", install(BOTDLE_CONNECTOR_URL=(home / "none").as_uri(), **fresh)
    (home / "bad.py").write_text("<html>")
    yield "install.sh, a broken download", install(BOTDLE_CONNECTOR_URL=(home / "bad.py").as_uri(), **fresh)
    yield "install.sh with a code", install(code(), "--echo", **fresh)
    yield "install.sh --autostart with no way to run", install(code(), "--autostart", **fresh)
    for system in ("Linux", "Darwin", "Plan9"):
        yield f"install.sh --autostart on {system}", install(code(), "--echo", "--autostart", OS_NAME=system, **fresh)
    # As cron starts them, with no locale; one that is set still decides.
    bare = {k: v for k, v in dict(e, **fresh).items() if k not in ("LC_ALL", "LC_MESSAGES", "LANG")}
    st.revoked = True
    for what, cmd in (("the botdle command", [home2 / ".local/bin/botdle", "pair", "--finish"]), ("the run script", ["sh", home2 / ".botdle" / "run-echo.sh"])):
        said = run(cmd, bare)
        check(f"[{tag}] {what} without a locale keeps the language", said.strip() and bool(CJK.search(said)) == locale.startswith("zh"), said)
        said = run(cmd, dict(bare, LANG="C.UTF-8"))
        check(f"[{tag}] {what} with C.UTF-8, which is no language, keeps it too", said.strip() and bool(CJK.search(said)) == locale.startswith("zh"), said)
        said = run(cmd, dict(bare, LC_ALL="C.UTF-8"))
        check(f"[{tag}] {what} with LC_ALL=C.UTF-8 keeps it too", said.strip() and bool(CJK.search(said)) == locale.startswith("zh"), said)
        other = "en_US.UTF-8" if locale.startswith("zh") else "zh_TW.UTF-8"
        said = run(cmd, dict(bare, LANG=other))
        check(f"[{tag}] {what}: a locale that is set decides", said.strip() and bool(CJK.search(said)) == other.startswith("zh"), said)
    st.revoked = False
    unit = (home2 / ".config/systemd/user/botdle-echo.service").read_text()
    plist = plistlib.loads((home2 / "Library/LaunchAgents/dev.botdle.echo.plist").read_bytes())
    check(f"[{tag}] the systemd unit of --autostart keeps the language", f"\nEnvironment=LC_MESSAGES={locale}\n" in unit, unit)
    check(f"[{tag}] the launchd plist of --autostart keeps the language, and PATH",
          plist["EnvironmentVariables"].get("LC_MESSAGES") == locale and "PATH" in plist["EnvironmentVariables"], plist)
    for f in ("Library/LaunchAgents/dev.botdle.stopped.plist", "Library/LaunchAgents/app.botdle.hermes.update.plist",
              ".config/systemd/user/botdle-stopped.service"):
        (home2 / f).write_text("x")
    yield "updating", install(**fresh)
    yield "updating, no service restarts", install(KICK_RC="1", **fresh)
    log = home2 / ".botdle/logs/update.log"
    yield "updating during a message", install(BOTDLE_EVENT_ID="7", **fresh)
    end = time.monotonic() + 30
    while time.monotonic() < end and not (log.exists() and "hermes" in log.read_text()):
        time.sleep(0.05)
    yield "the log of that update", log.read_text() if log.exists() else ""
    shutil.rmtree(home2 / "Library")
    shutil.rmtree(home2 / ".config")
    yield "updating without a service", install(**fresh)

    # -- hermes-service.sh, in a folder that is no git clone
    script = home / "tree" / "connector" / "macos" / "hermes-service.sh"
    script.parent.mkdir(parents=True)
    shutil.copy(SERVICE, script)
    shutil.copy(BOT, script.parent.parent)
    mac = dict(e, OS_NAME="Darwin", BOTDLE_INSTALL_REEXEC="1", GIT_CEILING_DIRECTORIES=str(TMP))

    def service(*args, **more):
        return run(["bash", script, *args], dict(mac, **more))

    yield "hermes-service.sh on Linux", service("install", OS_NAME="Linux")
    yield "hermes-service.sh, no answer from Hermes", service("install", FAKE_HERMES_MODE="silent")
    yield "hermes-service.sh install", service("install")
    yield "hermes-service.sh install again", service("install")
    env_ = plistlib.loads((home / "Library/LaunchAgents/app.botdle.hermes.plist").read_bytes())["EnvironmentVariables"]
    keeps = "zh_TW.UTF-8" if tag == "zh" else "en_US.UTF-8"
    check(f"[{tag}] the Hermes service keeps the owner's language, and LANG for UTF-8",
          env_["LANG"] == "en_US.UTF-8" and env_.get("LC_MESSAGES") == keeps, env_)
    plain = {k: v for k, v in mac.items() if k != "LANG"}
    out = run(["bash", script, "_run"], {**plain, **env_, "XPC_SERVICE_NAME": "app.botdle.hermes", "BOTDLE_PY": str(bin_ / "fakepy"), "PATH": mac["PATH"]})
    yield "the Hermes service starting", out
    check(f"[{tag}] ... and so does the connector it starts", f"py LC_MESSAGES={keeps}" in out, out)
    for command in ("status", "update", "restart", "uninstall", "status"):
        yield f"hermes-service.sh {command}", service(command)
    (home / "Library/Logs/botdle-hermes.log").unlink(missing_ok=True)
    yield "hermes-service.sh status without a log", service("status")
    srv.shutdown()


# No words of ours in these, whatever the language.
WORDLESS = {"status"}


def both_languages():
    names = {}
    for tag, locale in (("en", "en_US.UTF-8"), ("zh", "zh_TW.UTF-8")):
        try:
            for name, text in everything(tag, locale):
                names.setdefault(tag, []).append(name)
                lines = [x for x in text.splitlines() if CJK.search(x)]
                if tag == "en":
                    check(f"[en] {name}: no Chinese", text.strip() and not lines, "\n".join(lines) or "nothing was said")
                elif name not in WORDLESS and not name.startswith("[log"):
                    check(f"[zh] {name}: Chinese", lines, text)
                elif name.startswith("[log"):
                    check(f"[zh] {name}: Chinese", lines or re.match(r"^\W*$", text), text)
        except Exception as e:
            check(f"[{tag}] ran to the end", False, repr(e))
    check("the same cases in both languages", len(names.get("en", [])) == len(names.get("zh", [])), [len(v) for v in names.values()])


# ---------------------------------------------------------------------------
# No text without its partner
# ---------------------------------------------------------------------------
# Written for a model, or read by code from what a model or a person wrote.
FOR_MODELS = {"attachment_note", "sender_label", "bot_label", "brief_note", "roster_line", "channel_context", "reply_guide",
              "task_fields", "agent_prompt", "asks", "origin_note"}
MARKERS = {"SKIP", "REACTIONS", "_SYMBOL"}
PARSED = {" 「」。.\n"}      # stripped from a model's answer


def missing_partners(source):
    bad = []

    def walk(node):
        if isinstance(node, (ast.FunctionDef, ast.ClassDef, ast.Module)):
            if getattr(node, "name", "") in FOR_MODELS:
                return
            first = node.body[0] if node.body else None
            doc = first if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) else None
            for child in ast.iter_child_nodes(node):
                if child is not doc:
                    walk(child)
            return
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") in MARKERS:
            return
        if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "tr" and len(node.args) == 2:
            walk(node.args[0])      # the English must be free of Chinese; the second argument is the Chinese
            return
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and CJK.search(node.value) and node.value not in PARSED:
            bad.append(f"{node.lineno}: {node.value[:50]!r}")
        for child in ast.iter_child_nodes(node):
            walk(child)
    walk(ast.parse(source))
    return bad


def lines_without_partner(source):
    """In the scripts a Chinese text is the second argument of a call and has a line of its own."""
    bad, before = [], ""
    for n, line in enumerate(source.splitlines(), 1):
        if CJK.search(line) and not line.lstrip().startswith("#"):
            if not (re.match(r'\s*"', line) and re.search(r'\b(say|die|bad|log|pick) ".*" \\$', before) and not CJK.search(before)):
                bad.append(f"{n}: {line.strip()[:60]}")
        before = line
    return bad


def static():
    source = BOT.read_text()
    bad = missing_partners(source)
    check("botdle.py: every Chinese text has its English partner", not bad, f"{len(bad)} without: " + "; ".join(bad[:8]))
    check("... and the check sees one that has none", missing_partners('def f():\n    print("壞")\n') and missing_partners('tr("壞", "壞")')
          and not missing_partners('tr("bad", f"壞{x}")'))
    for script in (INSTALL, SERVICE):
        bad = lines_without_partner(script.read_text())
        check(f"{script.name}: every Chinese text has its English partner", not bad, f"{len(bad)} without: " + "; ".join(bad[:8]))
    check("... and the check sees one that has none", lines_without_partner('say "壞"') and lines_without_partner('say "壞" \\\n    "壞"')
          and not lines_without_partner('say "bad" \\\n    "壞"'))


def main():
    static()
    which_language()
    both_languages()
    shutil.rmtree(TMP, ignore_errors=True)
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
