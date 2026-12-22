"""Offline tests for web/install.sh (the one-line installer) against the mock hub.

    python3 connector/tests/test_install.py
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

ROOT = HERE.parent.parent
INSTALL = ROOT / "web" / "install.sh"
results = []


def check(name, ok, info=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(info)[-400:]))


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
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
