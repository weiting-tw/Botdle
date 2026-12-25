"""Offline tests for connector/macos/hermes-service.sh: auto-update, the
switch from an old branch to main, the launchd plists, and the service start.

Runs on Linux or macOS with stubs for `uname` (says Darwin) and `launchctl`
(records its calls), a fake `hermes`, a mock hub, and a local bare git repo
standing in for GitHub.

    python3 connector/tests/test_macos_service.py
"""
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

GIT_ENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}


def sh(cmd, cwd=None, env=None, check=True):
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=60)
    if check and r.returncode != 0:
        raise RuntimeError(f"{cmd} -> {r.returncode}\n{r.stdout}\n{r.stderr}")
    return r


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra else ""))

    tmp = Path(tempfile.mkdtemp())
    home, stub = tmp / "home", tmp / "bin"
    home.mkdir(); stub.mkdir()
    (stub / "uname").write_text("#!/bin/sh\necho Darwin\n")
    (stub / "launchctl").write_text('#!/bin/sh\necho "$*" >> "$HOME/launchctl.log"\n')
    (stub / "fakepy").write_text('#!/bin/sh\necho "FAKEPY $*" >> "$HOME/fakepy.log"\n')
    shutil.copy(HERE / "fake_hermes.py", stub / "hermes")
    for f in stub.iterdir():
        f.chmod(0o755)

    st = State()
    srv, hub = serve(st)
    env = dict(os.environ, **GIT_ENV, HOME=str(home), PATH=f"{stub}:{os.environ['PATH']}",
               FAKE_HERMES_DIR=str(tmp / "fh"), BOTDLE_HUB=hub, BOTDLE_INSTALL_WAIT="0")
    env.pop("HERMES_ARGS", None); env.pop("HERMES_PROFILE", None)

    # "GitHub": a bare repo holding this checkout's connector, README on main
    # and an old feat/hermes-handler branch.
    seed, origin = tmp / "seed", tmp / "origin.git"
    seed.mkdir()
    shutil.copytree(ROOT / "connector", seed / "connector", ignore=shutil.ignore_patterns("__pycache__"))
    (seed / "README.md").write_text("v1\n")
    sh(["git", "init", "-q", "-b", "main"], seed, env)
    sh(["git", "add", "-A"], seed, env); sh(["git", "commit", "-qm", "v1"], seed, env)
    sh(["git", "branch", "feat/hermes-handler"], seed, env)
    sh(["git", "clone", "-q", "--bare", str(seed), str(origin)], env=env)

    def push_new(text):
        (seed / "README.md").write_text(text)
        sh(["git", "commit", "-qam", text.strip()], seed, env)
        sh(["git", "push", "-q", str(origin), "main"], seed, env)
        return sh(["git", "rev-parse", "HEAD"], seed, env).stdout.strip()

    clone = home / "Botdle"
    sh(["git", "clone", "-q", "-b", "feat/hermes-handler", str(origin), str(clone)], env=env)
    script = clone / "connector" / "macos" / "hermes-service.sh"

    def svc(*args, extra=None):
        return sh(["bash", str(script), *args], env=dict(env, **(extra or {})), check=False)

    def head():
        return sh(["git", "rev-parse", "HEAD"], clone, env).stdout.strip()

    def branch():
        return sh(["git", "symbolic-ref", "--short", "HEAD"], clone, env).stdout.strip()

    def calls():
        p = home / "launchctl.log"
        return p.read_text().splitlines() if p.exists() else []

    # -- install from an old clone ------------------------------------------------
    tip = push_new("v2\n")
    r = svc("install")
    check("install exits 0", r.returncode == 0, (r.stdout + r.stderr)[-400:])
    check("install moved the clone from feat/hermes-handler to main at origin's tip",
          branch() == "main" and head() == tip, f"{branch()} {head()[:7]}")
    check("main tracks origin/main",
          sh(["git", "rev-parse", "--abbrev-ref", "main@{upstream}"], clone, env, check=False).stdout.strip()
          == "origin/main")
    agents = home / "Library" / "LaunchAgents"
    main_pl = plistlib.loads((agents / "app.botdle.hermes.plist").read_bytes())
    upd_pl = plistlib.loads((agents / "app.botdle.hermes.update.plist").read_bytes())
    check("service plist runs the script's _run under /bin/bash",
          main_pl["ProgramArguments"] == ["/bin/bash", str(script), "_run"] and main_pl["RunAtLoad"] is True
          and main_pl["KeepAlive"] == {"SuccessfulExit": False}, str(main_pl["ProgramArguments"]))
    check("service plist carries python, hermes and profile",
          main_pl["EnvironmentVariables"]["BOTDLE_HERMES_BIN"] == str(stub / "hermes")
          and main_pl["EnvironmentVariables"]["BOTDLE_PROFILE"] == "hermes"
          and main_pl["EnvironmentVariables"]["BOTDLE_BRANCH"] == "main")
    check("update plist runs `update` daily at 04:30, not at load",
          upd_pl["ProgramArguments"] == ["/bin/bash", str(script), "update"]
          and upd_pl["StartCalendarInterval"] == {"Hour": 4, "Minute": 30} and upd_pl["RunAtLoad"] is False)
    c = calls()
    check("both agents bootstrapped and the service kicked",
          any(x.startswith("bootstrap") and x.endswith("app.botdle.hermes.update.plist") for x in c)
          and any(x.startswith("bootstrap") and x.endswith("app.botdle.hermes.plist") for x in c)
          and any(x.startswith("kickstart -k") and x.endswith("/app.botdle.hermes") for x in c), "; ".join(c))
    check("first install asked Hermes and paired",
          "1/3 先直接問 Hermes" in r.stdout and (home / ".config" / "botdle" / "hermes.json").exists())

    def chats():
        return [x for x in (tmp / "fh" / "calls.jsonl").read_text().splitlines() if "--version" not in x]

    n_hermes = len(chats())
    r = svc("install")
    check("second install skips the Hermes question and pairing",
          r.returncode == 0 and "略過 Hermes 測試" in r.stdout and "略過配對" in r.stdout
          and len(chats()) == n_hermes, r.stdout[-300:])

    # -- daily update --------------------------------------------------------------
    (home / "launchctl.log").unlink()
    tip = push_new("v3\n")
    r = svc("update")
    check("update fast-forwards to origin/main", r.returncode == 0 and head() == tip, r.stdout.strip())
    check("update restarts the service when the code changed",
          any(x.startswith("kickstart -k") and x.endswith("/app.botdle.hermes") for x in calls()), str(calls()))

    (home / "launchctl.log").unlink()
    r = svc("update")
    check("update with nothing new: no restart", r.returncode == 0 and "已是最新" in r.stdout and calls() == [],
          r.stdout.strip())

    # local edit to a tracked file: kept, update skipped
    push_new("v4\n")
    before = head()
    (clone / "README.md").write_text("my local note\n")
    r = svc("update")
    check("local edits: update skipped, edit kept, no restart",
          r.returncode == 0 and head() == before and (clone / "README.md").read_text() == "my local note\n"
          and "還沒 commit" in r.stdout and calls() == [], r.stdout.strip())
    sh(["git", "checkout", "-q", "--", "README.md"], clone, env)

    # untracked files don't block the update
    (clone / "notes.txt").write_text("scratch\n")
    tip = head()
    r = svc("update")
    check("untracked files don't block the update", head() != tip and (clone / "notes.txt").exists(),
          r.stdout.strip())

    # local commit + origin moved on: diverged, nothing rewritten
    (clone / "local.txt").write_text("mine\n")
    sh(["git", "add", "local.txt"], clone, env); sh(["git", "commit", "-qm", "local"], clone, env)
    mine = head()
    push_new("v5\n")
    (home / "launchctl.log").unlink(missing_ok=True)
    r = svc("update")
    check("diverged main: update skipped, local commit kept", r.returncode == 0 and head() == mine
          and "沒辦法直接快轉" in r.stdout and calls() == [], r.stdout.strip())
    sh(["git", "reset", "-q", "--hard", "origin/main"], clone, env)
    sh(["git", "fetch", "-q", "origin"], clone, env); sh(["git", "reset", "-q", "--hard", "origin/main"], clone, env)

    # origin unreachable: keep running
    sh(["git", "remote", "set-url", "origin", str(tmp / "gone.git")], clone, env)
    before = head()
    r = svc("update")
    check("origin unreachable: update skipped, exit 0", r.returncode == 0 and head() == before
          and "抓不到 origin/main" in r.stdout, r.stdout.strip())
    sh(["git", "remote", "set-url", "origin", str(origin)], clone, env)

    # another branch checked out: left alone
    sh(["git", "checkout", "-q", "-b", "experiment"], clone, env)
    push_new("v6\n")
    before = head()
    r = svc("update")
    check("other branch checked out: update skipped", head() == before and "不是 main" in r.stdout, r.stdout.strip())
    sh(["git", "checkout", "-q", "main"], clone, env)

    # -- service start ---------------------------------------------------------------
    tip = push_new("v7\n")
    (home / "fakepy.log").unlink(missing_ok=True)
    r = svc("_run", extra={"BOTDLE_PY": str(stub / "fakepy"), "BOTDLE_HERMES_BIN": "/x/hermes",
                           "BOTDLE_PROFILE": "hermes", "HERMES_ARGS": "--yolo", "HERMES_PROFILE": "work"})
    started = (home / "fakepy.log").read_text().strip() if (home / "fakepy.log").exists() else ""
    check("service start pulls first, then runs the connector", r.returncode == 0 and head() == tip
          and started.startswith("FAKEPY "), r.stdout.strip())
    check("connector args: --hermes, --hermes-bin, --service, profile and args passed with =",
          started == f"FAKEPY {clone}/connector/botdle.py run --profile hermes --hermes --hermes-bin /x/hermes "
                     "--service --hermes-profile=work --hermes-args=--yolo", started)

    sh(["git", "remote", "set-url", "origin", str(tmp / "gone.git")], clone, env)
    (home / "fakepy.log").unlink(missing_ok=True)
    r = svc("_run", extra={"BOTDLE_PY": str(stub / "fakepy"), "BOTDLE_HERMES_BIN": "/x/hermes"})
    check("service start without network still runs the connector", (home / "fakepy.log").exists(),
          r.stdout.strip())
    sh(["git", "remote", "set-url", "origin", str(origin)], clone, env)

    # -- install keeps a dirty old clone where it is -----------------------------------
    clone2 = home / "Botdle2"
    sh(["git", "clone", "-q", "-b", "feat/hermes-handler", str(origin), str(clone2)], env=env)
    (clone2 / "connector" / "botdle.py").write_text((clone2 / "connector" / "botdle.py").read_text() + "\n# local\n")
    r = sh(["bash", str(clone2 / "connector/macos/hermes-service.sh"), "install"], env=env, check=False)
    b2 = sh(["git", "symbolic-ref", "--short", "HEAD"], clone2, env).stdout.strip()
    check("install with local edits on the old branch: stays there and says so",
          b2 == "feat/hermes-handler" and "還沒 commit" in r.stdout, r.stdout[:300])

    # -- uninstall -------------------------------------------------------------------
    r = svc("uninstall")
    check("uninstall removes both agents", r.returncode == 0 and not (agents / "app.botdle.hermes.plist").exists()
          and not (agents / "app.botdle.hermes.update.plist").exists())

    # macOS /bin/bash 3.2 can read a byte of a following full-width character as
    # part of the variable name ("$hermes（" -> unbound variable under set -u),
    # so every variable right before non-ASCII text must be written ${name}.
    import re
    bad = []
    for script in sorted([*HERE.parent.rglob("*.sh"), *(ROOT / "web").rglob("*.sh")]):
        for n, line in enumerate(script.read_text(encoding="utf-8").splitlines(), 1):
            if re.search(r"\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7f]", line):
                bad.append(f"{script.name}:{n}")
    check("no $var directly before non-ASCII text in shell scripts", not bad, ", ".join(bad))

    srv.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
