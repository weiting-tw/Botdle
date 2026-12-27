"""Offline tests for web/install.sh (the one-line installer) against the mock hub.

    python3 connector/tests/test_install.py

launchctl and systemctl are stubs that record their calls, and HOME is a temp
folder, so real services and credentials on this machine are never touched.
"""
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

ROOT = HERE.parent.parent
INSTALL = ROOT / "web" / "install.sh"
results = []


def check(name, ok, info=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(info)[-400:]))


LAUNCHCTL = """#!/bin/sh
echo "launchctl $*" >> "$HOME/calls.log"
case "$*" in
  "print "*stopped) exit 113 ;;
  "kickstart "*) grep -h '^VERSION' "$HOME/.botdle/botdle.py" >> "$HOME/calls.log"; exit "${KICK_RC:-0}" ;;
esac
"""
SYSTEMCTL = """#!/bin/sh
echo "systemctl $*" >> "$HOME/calls.log"
case "$*" in *is-active*stopped*) echo inactive; exit 3 ;; *is-active*) echo active ;; esac
"""
# Absent unless SDRUN=1, so that a real systemd-run is never reached. When
# present it does what systemd does: the command gets only the --setenv variables.
SYSTEMD_RUN = """#!/bin/sh
echo "systemd-run $*" >> "$HOME/calls.log"
[ "${SDRUN:-}" = 1 ] || exit 1
for a; do
  shift
  case "$a" in --user|--collect|--quiet) ;; --setenv=*) set -- "$@" "${a#--setenv=}" ;; *) set -- "$@" "$a" ;; esac
done
exec env -i "$@"
"""
# Records each wait; "$HOME/at-sleep-N" is run at the N-th one.
SLEEP = """#!/bin/sh
echo "sleep $*" >> "$HOME/calls.log"
n=$(grep -c '^sleep' "$HOME/calls.log")
[ ! -f "$HOME/at-sleep-$n" ] || . "$HOME/at-sleep-$n"
[ -z "${NAP:-}" ] || /bin/sleep "$NAP"
"""


def wait_for(cond, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.05)
    return bool(cond())


def deferred_tests(shell, tmp, env, src, old_src, ok):
    """install.sh run by a bot while it answers: restart once every bot is done."""
    prog, log, state = tmp / ".botdle" / "botdle.py", tmp / "calls.log", tmp / ".local" / "state" / "botdle"
    ulog = tmp / ".botdle" / "logs" / "update.log"
    state.mkdir(parents=True)
    mine, other = state / "zz-test.state.json", state / "zz-other.state.json"
    idle, busy = '{"cursor": 1, "pending": {}}', '{"cursor": 1, "pending": {"7": {}}}'
    agent = tmp / "Library" / "LaunchAgents" / "dev.botdle.zz-test.plist"

    def start(**extra):
        """Like a bot's command: in its own process group, killed when it is done."""
        prog.write_text(old_src)
        log.write_text("")
        ulog.unlink(missing_ok=True)
        p = subprocess.Popen([shell], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             env=dict(env, BOTDLE_EVENT_ID="7", **extra), text=True, start_new_session=True)
        out = p.communicate(INSTALL.read_text(), timeout=60)[0]
        try:
            os.killpg(p.pid, signal.SIGKILL)    # what stopping a launchd job does
        except (ProcessLookupError, PermissionError):
            pass
        return p.returncode, out

    def logged():
        return ulog.read_text() if ulog.exists() else ""

    def restarted():
        return "restart botdle-zz-test.service" in log.read_text()

    def waits():
        return log.read_text().split("launchctl")[0].count("sleep 5\n")

    mine.write_text(busy)
    other.write_text(idle)
    rc, out = start(NAP="0.05")
    ok("run by a bot during a message it updates and says it will restart by itself",
       rc == 0 and prog.read_text() == src and "回完這則訊息後會自動重新啟動" in out and "kickstart" not in log.read_text(), out)
    waited = wait_for(lambda: log.read_text().count("sleep 5\n") >= 3)
    ok("it does not restart while a message is unfinished, and outlives the command's process group",
       waited and "kickstart" not in log.read_text() and not restarted(), log.read_text() + logged())
    mine.write_text(idle)
    wait_for(restarted)
    calls = log.read_text()
    ok("then it restarts the services on the new file and logs it",
       f"kickstart -k gui/{os.getuid()}/dev.botdle.zz-test\nVERSION = " in calls and restarted()
       and "已重新啟動 dev.botdle.zz-test" in logged(), calls + logged())

    mine.write_text(idle)
    (tmp / "at-sleep-1").write_text(f"printf %s '{busy}' > '{other}'\n")
    (tmp / "at-sleep-3").write_text(f"printf %s '{idle}' > '{other}'\n")
    rc, out = start()
    wait_for(restarted)
    ok("every bot has to be done, twice in a row", restarted() and waits() == 4, log.read_text())
    for f in tmp.glob("at-sleep-*"):
        f.unlink()

    other.write_text(busy)
    rc, out = start()
    wait_for(lambda: "沒有重新啟動" in logged())
    calls = log.read_text()
    ok("after 15 minutes of waiting it gives up without restarting and logs it",
       "15 分鐘" in logged() and calls.count("sleep 5\n") == 180 and "kickstart" not in calls and not restarted(),
       calls[-300:] + logged())
    other.write_text(idle)

    rc, out = start(SDRUN="1")
    wait_for(restarted)
    calls = log.read_text()
    ok("with systemd-run the waiting runs outside the service's cgroup",
       rc == 0 and "systemd-run --user --collect" in calls and restarted() and calls.count("systemd-run") == 1,
       calls + logged() + out)
    other.write_text(busy)
    custom = tmp / "elsewhere"
    custom.mkdir(exist_ok=True)
    (custom / "a.state.json").write_text(idle)
    rc, out = start(SDRUN="1", BOTDLE_STATE_DIR=str(custom))
    wait_for(restarted)
    ok("the state folder the bot uses is the one looked at, also under systemd-run", restarted(), log.read_text() + logged())
    other.write_text(idle)

    body = agent.read_text()
    moved = tmp / "moved"
    moved.mkdir()
    services = [agent, *agent.parent.glob("dev.botdle.*"), *(tmp / ".config" / "systemd" / "user").iterdir()]
    for f in set(services):
        f.rename(moved / f.name)
    rc, out = start()
    ok("with no service it says how to restart, and leaves nothing waiting",
       rc == 0 and "沒有 Botdle 的背景服務" in out and "自動重新啟動" not in out and not ulog.exists(), out + log.read_text())
    for f in set(services):
        (moved / f.name).rename(f)
    assert agent.read_text() == body


def update_tests(shell):
    """Updating a machine that has a connected bot, with `shell` as sh."""
    tmp = Path(tempfile.mkdtemp())
    stub, dot, cfg = tmp / "stub", tmp / ".botdle", tmp / ".config" / "botdle"
    agents, units = tmp / "Library" / "LaunchAgents", tmp / ".config" / "systemd" / "user"
    for d in (stub, dot, cfg, agents, units):
        d.mkdir(parents=True)
    for name, body in (("launchctl", LAUNCHCTL), ("systemctl", SYSTEMCTL), ("systemd-run", SYSTEMD_RUN),
                       ("sleep", SLEEP)):
        (stub / name).write_text(body)
        (stub / name).chmod(0o755)
    # `botdle update` starts "sh": make that the shell under test too.
    (stub / "sh").symlink_to(shutil.which(shell))
    src = (ROOT / "connector" / "botdle.py").read_text()
    new = re.search(r'^VERSION = "botdle-py/(.*)"$', src, re.M).group(1)
    # An old connector has no release key: its `botdle update` runs install.sh.
    old_src, n = re.subn(r"^RELEASE_KEYS = \(.*?\)$", "RELEASE_KEYS = ()",
                         src.replace(f"botdle-py/{new}", "botdle-py/0.0.1"), flags=re.M | re.S)
    assert n == 1
    prog, log = dot / "botdle.py", tmp / "calls.log"
    keep = {cfg / "zz-test.json": '{"token": "bdl_secret"}', dot / "run-zz-test.sh": "#!/bin/sh\n# my flags\n",
            agents / "dev.botdle.zz-test.plist": "p1", agents / "dev.botdle.zz-stopped.plist": "p2",
            units / "botdle-zz-test.service": "u1", units / "botdle-zz-stopped.service": "u2"}
    for f, body in keep.items():
        f.write_text(body)
        f.chmod(0o600)
    env = {k: v for k, v in os.environ.items() if not k.startswith("BOTDLE_")}
    env.update(HOME=str(tmp), PATH=f"{stub}:{os.environ['PATH']}", BOTDLE_INSTALL_URL=INSTALL.as_uri(),
               BOTDLE_CONNECTOR_URL=(ROOT / "connector" / "botdle.py").as_uri())

    def ok(name, cond, info=""):
        check(f"[{shell}] {name}", cond, info)

    def kept():
        return all(f.exists() and f.read_text() == b and f.stat().st_mode & 0o777 == 0o600 for f, b in keep.items())

    def update(*cmd, **extra):
        prog.write_text(old_src)
        log.write_text("")
        r = subprocess.run(cmd or [shell], input=None if cmd else INSTALL.read_text(), env=dict(env, **extra),
                           capture_output=True, text=True, timeout=60)
        return r, r.stdout + r.stderr, log.read_text()

    gui = f"gui/{os.getuid()}"
    for how, cmd in (("install.sh without a code", ()), ("botdle update", (sys.executable, str(prog), "update"))):
        r, out, calls = update(*cmd)
        ok(f"{how} replaces the program and says the binding stays",
           r.returncode == 0 and prog.read_text() == src and "已更新，綁定不變" in out and f"0.0.1 → {new}" in out
           and "沒有連線碼" not in out, out)
        ok(f"{how} keeps the credential, run script and service files", kept())
        ok(f"{how} restarts the services, on the new file",
           f'launchctl kickstart -k {gui}/dev.botdle.zz-test\nVERSION = "botdle-py/{new}"' in calls
           and "systemctl --user restart botdle-zz-test.service" in calls, calls)
        ok(f"{how} leaves stopped services stopped and says so",
           not re.search(r"(kickstart|restart) .*stopped", calls) and "zz-stopped 沒有載入" in out
           and "zz-stopped.service 是停止的" in out, calls + out)

    r, out, calls = update(KICK_RC="1")
    ok("a failed restart is reported with the command to run, and the others still restart",
       r.returncode != 0 and "已更新" in out and f"請手動執行：launchctl kickstart -k {gui}/dev.botdle.zz-test" in out
       and "restart botdle-zz-test.service" in calls, out)
    deferred_tests(shell, tmp, env, src, old_src, ok)

    bad = tmp / "bad.py"
    for what, body in (("cut short", src[:src.index("def main(")]), ("not Python", "<html>login</html>"), ("missing", None)):
        bad.write_text(body) if body is not None else bad.unlink()
        for cmd in ((), (sys.executable, str(prog), "update")):
            r, out, calls = update(*cmd, BOTDLE_CONNECTOR_URL=bad.as_uri())
            ok(f"a download that is {what} keeps the old program ({'botdle update' if cmd else 'install.sh'})",
               r.returncode != 0 and prog.read_text() == old_src and calls == "" and kept()
               and not (dot / "botdle.py.new").exists() and "原本的程式沒有動" in out, calls + out)
    r, out, calls = update(sys.executable, str(prog), "update", BOTDLE_INSTALL_URL=bad.as_uri())
    ok("botdle update without the installer keeps the old program",
       r.returncode != 0 and prog.read_text() == old_src and "原本的程式沒有動" in out and "Traceback" not in out, out)

    (agents / "app.botdle.hermes.update.plist").write_text("h")
    r, out, calls = update()
    ok("the Mac's Hermes service is asked to run its own updater",
       f"launchctl kickstart {gui}/app.botdle.hermes.update\n" in calls and "app.botdle.hermes\n" not in calls, calls)

    shutil.rmtree(agents)
    shutil.rmtree(units)
    r, out, calls = update()
    ok("with no service it says how to restart",
       r.returncode == 0 and "沒有 Botdle 的背景服務" in out and "run-zz-test.sh" in out and calls == "", out)

    clone = tmp / "clone"
    (clone / ".git").mkdir(parents=True)
    (clone / "connector").mkdir()
    (clone / "connector" / "botdle.py").write_text(old_src)
    r, out, calls = update(sys.executable, str(clone / "connector" / "botdle.py"), "update")
    ok("a git clone is left to git",
       r.returncode != 0 and "git pull" in out and (clone / "connector" / "botdle.py").read_text() == old_src, out)


def autostart_tests(shell):
    """--autostart over a service that is still running."""
    tmp = Path(tempfile.mkdtemp())
    stub, log = tmp / "stub", tmp / "calls.log"
    stub.mkdir()
    st = State()
    srv, url = serve(st)
    for name, body in {
            "uname": 'echo "$OS_NAME"', "sleep": 'echo "sleep $*" >> "$HOME/calls.log"',
            # Like launchd while the old process is still ending.
            "launchctl": 'echo "launchctl $*" >> "$HOME/calls.log"\n[ "$1" = bootstrap ] || exit 0\n'
                         '[ "$(grep -c "launchctl bootstrap" "$HOME/calls.log")" -gt "$BUSY" ] && exit 0\n'
                         'echo "Bootstrap failed: 5: Input/output error" >&2; exit 5',
            "systemctl": 'echo "systemctl $*" >> "$HOME/calls.log"', "systemd-run": "exit 1"}.items():
        (stub / name).write_text("#!/bin/sh\n" + body + "\n")
        (stub / name).chmod(0o755)
    env = {k: v for k, v in os.environ.items() if not k.startswith("BOTDLE_")}
    env.update(HOME=str(tmp), PATH=f"{stub}:{os.environ['PATH']}", BOTDLE_HUB=url,
               BOTDLE_CONNECTOR_URL=(ROOT / "connector" / "botdle.py").as_uri())

    def auto(os_name, busy):
        code = f"bdd_a{len(st.pairings)}"
        st.pairings[code] = {"status": "approved"}
        log.write_text("")
        r = subprocess.run([shell, str(INSTALL), code, "--echo", "--autostart"], env=dict(env, OS_NAME=os_name, BUSY=str(busy)),
                           capture_output=True, text=True, timeout=60)
        return r, r.stdout + r.stderr, log.read_text()

    r, out, calls = auto("Darwin", 0)
    check(f"[{shell}] --autostart loads the service without waiting when nothing is in the way",
          r.returncode == 0 and "已設定開機自動啟動" in out and calls.count("bootstrap") == 1 and "sleep" not in calls, calls + out)
    r, out, calls = auto("Darwin", 3)
    check(f"[{shell}] --autostart waits for the old service to end, then loads the new one",
          r.returncode == 0 and "已設定開機自動啟動" in out and calls.count("bootstrap") == 4 and "Bootstrap failed" not in out, calls + out)
    r, out, calls = auto("Darwin", 999)
    check(f"[{shell}] --autostart gives up in the end and says why",
          r.returncode != 0 and "launchctl 沒辦法載入" in out and "Input/output error" in out and calls.count("sleep") < 60, out)
    r, out, calls = auto("Linux", 0)
    check(f"[{shell}] --autostart on Linux restarts a service that is already running",
          r.returncode == 0 and "enable botdle-echo.service" in calls and "restart botdle-echo.service" in calls, calls + out)
    srv.shutdown()


def main():
    st = State(auto_approve=True)
    srv, url = serve(st)
    tmp = Path(tempfile.mkdtemp())
    env = dict(os.environ, HOME=str(tmp), BOTDLE_HUB=url, BOTDLE_CONFIG_DIR=str(tmp / "cfg"),
               BOTDLE_STATE_DIR=str(tmp / "state"), BOTDLE_CONNECTOR_URL=(ROOT / "connector" / "botdle.py").as_uri(),
               PATH=f"{tmp}/.local/bin:" + os.environ["PATH"])

    def inst(*args):
        return subprocess.run(["dash", str(INSTALL), *args], env=env, capture_output=True, text=True, timeout=60)

    r = inst()
    check("without a code it only installs the program",
          r.returncode == 0 and (tmp / ".botdle" / "botdle.py").exists() and (tmp / ".local" / "bin" / "botdle").exists(),
          r.stdout + r.stderr)
    fresh = "沒有連線碼：只安裝了程式。到網頁的「新增 bot」產生一行指令再執行。"
    check("on a machine with no bot it says to get a code", fresh in r.stdout and "已更新" not in r.stdout, r.stdout)
    (tmp / "cfg").mkdir()
    (tmp / "cfg" / "x.pending.json").write_text("{}")
    r = inst()
    check("an unfinished pairing does not count as a connected bot", fresh in r.stdout, r.stdout)
    st.pairings["bdd_i1"] = {"status": "approved"}
    r = inst("bdd_i1", "--command", "echo it's \"ok\"")
    run = tmp / ".botdle" / "run-echo.sh"
    check("with a code it connects and saves the credential",
          r.returncode == 0 and (tmp / "cfg" / "echo.json").exists() and "已連上" in r.stdout, r.stdout + r.stderr)
    check("it writes a run script for the bot", run.exists(), r.stdout)
    body = run.read_text() if run.exists() else ""
    check("the run script keeps a command with quotes intact",
          subprocess.run(["dash", "-n", str(run)]).returncode == 0 and "--command 'echo it'\\''s \"ok\"'" in body, body)
    check("it says how to start and how to autostart", "啟動" in r.stdout and "--autostart" in r.stdout, r.stdout)
    e = st.post_human("@echo installed")
    r2 = subprocess.run(["botdle", "run", "--profile", "echo", "--echo", "--once"], env=env,
                        capture_output=True, text=True, timeout=30)
    check("the installed botdle command runs the bot", r2.returncode == 0 and st.events[e]["state"] == "replied",
          r2.stdout + r2.stderr)
    st.pairings["bdd_i0"] = {"status": "approved"}
    r = inst("bdd_i0")
    check("without a way to run, the line to start it says to name one", "指定怎麼跑 bot：botdle run --profile echo --claude" in r.stdout
          and "run-echo.sh" not in r.stdout, r.stdout)
    st.pairings["bdd_i4"] = {"status": "approved"}
    inst("bdd_i4", "--echo")
    e = st.post_human("@echo from the script")
    on = subprocess.Popen(["sh", "-c", "exec sh ~/.botdle/run-echo.sh"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    check("the line the web page shows for a bot that stopped starts it as it was installed", wait_for(lambda: st.events[e]["state"] == "replied"), st.events[e])
    on.terminate()
    on.wait(30)
    st.pairings["bdd_used"] = {"status": "consumed"}  # the hub answers 409
    r = inst("bdd_used")
    check("a used code stops with a clear message", r.returncode != 0 and "用過" in r.stdout, r.stdout + r.stderr)
    st.pairings["bdd_i2"] = {"status": "approved"}
    r = inst("bdd_i2", "--autostart")
    check("--autostart without a way to run asks for one", r.returncode != 0 and "--autostart 需要" in r.stderr, r.stderr)
    st.pairings["bdd_i3"] = {"status": "approved"}
    r = inst("bdd_i3", "--claude", "--interval", "10", "--claude-args", "--model sonnet")
    body = run.read_text() if run.exists() else ""
    check("--claude with --interval and --claude-args go into the run script",
          r.returncode == 0 and "--service --claude --interval '10' --claude-args '--model sonnet'" in body, body)
    h = subprocess.run(["botdle", "run", "--help"], env=env, capture_output=True, text=True)
    check("the installed run command knows --claude and the pace flags",
          all(x in h.stdout for x in ("--claude", "--interval", "--idle-after", "--max-interval")), h.stdout[-300:])
    r = inst("bdd_x", "--wat")
    check("unknown flags are refused", r.returncode != 0 and "看不懂" in r.stderr, r.stderr)
    srv.shutdown()
    text = INSTALL.read_text()
    check("no $NAME touches a non-ASCII character (macOS sh reads it as part of the name)",
          not re.search(r"\$\w+(?=[^\x00-\x7f])", text, re.A), re.findall(r"\$\w+[^\x00-\x7f]", text, re.A))
    for shell in ("dash", "/bin/sh"):
        update_tests(shell)
        autostart_tests(shell)
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
