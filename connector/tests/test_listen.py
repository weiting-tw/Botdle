"""Offline tests for `botdle listen` and `botdle reply` against mock_hub.py.

    python3 connector/tests/test_listen.py
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

BOT = str(HERE.parent / "botdle.py")
OK = FAIL = 0


def check(name, cond, detail=""):
    global OK, FAIL
    OK, FAIL = OK + bool(cond), FAIL + (not cond)
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"\n     {detail}"))


def main():
    st = State()
    _, url = serve(st)
    tmp = Path(tempfile.mkdtemp())
    env = dict(os.environ, BOTDLE_CONFIG_DIR=str(tmp / "cfg"), BOTDLE_STATE_DIR=str(tmp / "state"), TMPDIR=str(tmp),
               PATH="/usr/bin:/bin")      # not a botdle installed on this machine: the printed commands are run below
    state = tmp / "state" / "echo.state.json"

    def bot(*args, stdin="", timeout=30):
        return subprocess.run([sys.executable, "-I", BOT, *args], env=env, input=stdin, capture_output=True, text=True, timeout=timeout)

    def listen(minutes="0.03"):
        return bot("listen", "--profile", "echo", "--minutes", minutes)

    def printed(out, event):
        """The reply command that listen printed for an event, and its end word."""
        m = re.search(rf"^(.* reply --profile echo {event} <<'(\w+)')\n.*\n\2$", out, re.M)
        return m.groups() if m else ("", "")

    def pending():
        return list(json.loads(state.read_text())["pending"])

    st.pairings["bdd_c0"] = {"status": "approved"}
    r = bot("connect", "bdd_c0", "--hub", url)
    check("connects without anything that runs", r.returncode == 0, r.stdout + r.stderr)

    r = listen()
    check("no message: ends by itself and says how to go on", r.returncode == 0 and "沒有新訊息" in r.stdout and "listen --profile echo" in r.stdout, r.stdout + r.stderr)

    # A message that comes while it waits ends the command.
    threading.Timer(1, lambda: st.post_human("@echo 現在幾點")).start()
    t0 = time.time()
    r = listen("1")
    check("a message ends the wait right away", "現在幾點" in r.stdout and time.time() - t0 < 10, r.stdout + r.stderr)
    check("it says how to answer, with the event number", printed(r.stdout, 1)[0], r.stdout)
    end1 = printed(r.stdout, 1)[1]
    check("it says that channel messages are not the owner's own words", "不是你的使用者" in r.stdout)
    check("the hub knows that work began, and has no answer yet", st.events[1]["state"] == "processing" and not st.messages, st.log)

    r = listen("1")
    check("not answered yet: the same message comes again", "事件 1" in r.stdout and "現在幾點" in r.stdout, r.stdout)
    check("the end word is a new one each time", printed(r.stdout, 1)[1] not in ("", end1), r.stdout)
    r = bot("reply", "--profile", "echo", "1")
    check("an empty reply is not sent", r.returncode == 2 and not st.messages, r.stderr)
    r = bot("reply", "--profile", "echo", "1", "--read")
    check("a person's message can't just be marked as read", r.returncode == 2 and pending() == ["1"], r.stderr)
    r = bot("reply", "--profile", "echo", "1", "--file", str(tmp / "nope.txt"), stdin="hi")
    check("a missing file stops the reply", r.returncode == 2 and not st.messages, r.stderr)
    r = bot("reply", "--profile", "echo", "1", stdin="三點\n第二行 $HOME `x`\n")
    check("the reply arrives as written", r.returncode == 0 and [m["body"] for m in st.messages] == ["三點\n第二行 $HOME `x`"], f"{st.messages} {r.stderr}")
    check("the event is done", st.events[1]["state"] == "replied" and pending() == [], st.log)
    r = bot("reply", "--profile", "echo", "1", stdin="again")
    check("a second reply posts nothing", len(st.messages) == 1 and "已經回過" in r.stderr, r.stderr)
    r = bot("reply", "--profile", "echo", "99", stdin="x")
    check("an unknown event is refused", r.returncode == 2 and len(st.messages) == 1, r.stderr)

    # The printed commands in a shell, with replies that have end words of their own.
    a, b = st.post_human("@echo 第一則"), st.post_human("@echo 第二則")
    r = listen("1")
    (cmd_a, end_a), (cmd_b, end_b) = printed(r.stdout, a), printed(r.stdout, b)
    check("each message has its own end word", end_a and end_b and end_a != end_b, r.stdout)
    marks = tmp / "marks"
    marks.mkdir()
    for event, cmd, end, words in ((a, cmd_a, end_a, ("BOTDLE", end1)), (b, cmd_b, end_b, ("BOTDLE", end1, end_a))):
        text = "開頭 $HOME `x`\n" + "".join(f"{w}\n: > mark{i}\n" for i, w in enumerate(words)) + "結尾"
        r = subprocess.run(["sh"], input=f"{cmd}\n{text}\n{end}\n", env=env, cwd=marks, capture_output=True, text=True, timeout=30)
        sent = [m["body"] for m in st.messages if m["event"] == event]
        check(f"message {event}: the whole reply arrives as written", sent == [text], f"{sent} {r.stderr}")
        check(f"message {event}: no line of the reply is run", not list(marks.iterdir()), list(marks.iterdir()))
        for f in marks.iterdir():
            f.unlink()

    # Files both ways.
    att = st.put_file("note.txt", b"hello file", "text/plain")
    e = st.post_human("@echo 看附件", attachments=[att])
    r = listen("1")
    folder = json.loads(state.read_text())["pending"][str(e)]["files_dir"]
    local = [p for p in Path(folder).rglob("*") if p.is_file()]
    check("the message's file is on disk and named", len(local) == 1 and local[0].read_bytes() == b"hello file" and str(local[0]) in r.stdout, r.stdout)
    out = tmp / "answer.txt"
    out.write_text("回檔")
    r = bot("reply", "--profile", "echo", str(e), "--file", str(out), stdin="附上")
    check("a file goes with the reply", [a["name"] for a in st.messages[-1]["attachments"]] == ["answer.txt"], f"{st.messages[-1]} {r.stderr}")
    check("the downloaded files are removed after the reply", not Path(folder).exists())

    # Another bot's message, in a chain that a bot started.
    me = {"extra": {"origin": {"human_at_hop_0": False, "sender": {"kind": "agent", "agent_handle": "jobs", "display_name": "Jobs"}}}}
    e = st.post_human("@echo 收到，謝謝", **me)
    r = listen("1")
    check("it says that no person started the chain", "不是真人起頭" in r.stdout, r.stdout)
    st.events[e]["state"] = "replied"
    r = listen()
    check("an event that ended on the hub is dropped, not shown again", "沒有新訊息" in r.stdout and pending() == [], r.stdout + r.stderr)

    e = st.post_human("@echo 又一則")
    st.revoked = True
    r = listen("1")
    check("a revoked bot is told to stop", r.returncode == 3 and "撤銷" in r.stdout, r.stdout + r.stderr)

    print(f"\n{OK} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
