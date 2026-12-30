"""Offline tests for bot-to-bot discussion support and resumable pairing.

    python3 connector/tests/test_discussion.py
"""
import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

BOT = HERE.parent / "botdle.py"
FAKE = str(HERE / "fake_hermes.py")
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

GENERAL = {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"}
BOTS = [{"handle": "echo", "display_name": "Echo", "you": False, "online": True},
        {"handle": "hermes", "display_name": "Hermes", "you": True, "online": True},
        {"handle": "jobs", "display_name": "Jobs", "you": False, "online": False}]


def ev(text, hop=0, sender=None, recent=None, bots=BOTS, hop_limit=5, session_id=None, reply_to=None):
    ch = dict(GENERAL, bots=bots, hop_limit=hop_limit)
    return botdle.Event({"event_id": 1, "attempt": 1, "channel": ch, "session_id": session_id,
                         "you": {"handle": "hermes", "display_name": "Hermes"},
                         "recent": recent or [],
                         "message": {"id": "m1", "body": text, "hop": hop, "reply_to": reply_to,
                                     "sender": sender or {"kind": "human", "display_name": "owner"}}})


def run_bot(env, *args):
    return subprocess.run([sys.executable, "-I", str(BOT), *args], env=env, capture_output=True,
                          text=True, timeout=20)


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra else ""))

    # --- channel context for a model
    e = ev("@hermes 跟 jobs 討論午餐")
    ctx = botdle.channel_context(e, first_turn=True)
    check("lists the other bots, not itself", "@echo" in ctx and "@jobs（離線）" in ctx and "@hermes" not in ctx, ctx)
    check("explains how to bring in another bot", "半形的 @ 接著它的名字" in ctx and "5 輪" in ctx, ctx)

    e = ev("@hermes 你覺得呢", hop=1, sender={"kind": "agent", "agent_handle": "jobs", "display_name": "Jobs"},
           recent=[{"body": "@jobs 先查一下 @echo", "sender": {"kind": "human", "display_name": "owner"}},
                   {"body": "我查好了", "sender": {"kind": "agent", "agent_handle": "jobs"}}])
    ctx = botdle.channel_context(e, first_turn=False)
    check("recent messages are shown with @ neutralised", "＠jobs 先查一下 ＠echo" in ctx and "@jobs 先查" not in ctx, ctx)
    check("recent bot messages are labelled as bots", "@jobs（bot）：我查好了" in ctx, ctx)
    check("a bot's message reminds about mentioning", "半形的 @ 接著它的名字" in ctx, ctx)

    e = ev("@hermes 最後一輪", hop=4, sender={"kind": "agent", "agent_handle": "jobs"})
    check("at the hop limit the reply cannot wake bots", not e.can_wake_bots)
    check("at the hop limit the model is told to wrap up", "直接收尾" in botdle.channel_context(e, False))
    check("below the hop limit the reply can wake bots", ev("x", hop=3).can_wake_bots)

    e = ev("@hermes 嗨", bots=[BOTS[1]])
    check("alone in the channel: no context lines", botdle.channel_context(e, True) == "")

    old = botdle.Event({"event_id": 1, "attempt": 1, "channel": GENERAL, "session_id": None,
                        "message": {"id": "m1", "body": "hi", "hop": 0, "sender": {"kind": "human"}}})
    check("older hub without context still works", old.reply_to is None and old.bots == [] and old.recent == [] and old.hop_limit == 5
          and botdle.channel_context(old, True) == "")

    # --- a person replied to a message (hub 2026-12-23+)
    plan = {"id": "m0", "body": "週五上線\n先問 @jobs", "truncated": True, "sender": {"kind": "agent", "agent_handle": "hermes"},
            "attachments": [{"path": "w/c/plan.png", "name": "plan.png", "mime": "image/png", "size": 9}]}
    ctx = botdle.channel_context(ev("@hermes 為什麼？", bots=[BOTS[1]], reply_to=plan), first_turn=False)
    check("a reply shows the message it answers, with @ neutralised",
          "這則訊息是回覆" in ctx and "@hermes（bot）：週五上線 先問 ＠jobs…" in ctx, ctx)
    check("and names that message's files", "plan.png" in ctx, ctx)
    e = ev("@hermes 為什麼？", reply_to=plan)
    check("the files of the message it answers can be downloaded", [a.name for a in e.recent_attachments] == ["plan.png"]
          and e.recent_attachments[0].sender.get("agent_handle") == "hermes")
    e = ev("@hermes 為什麼？", reply_to=plan, recent=[dict(plan)])
    check("but not twice when it is among the missed messages too", len(e.recent_attachments) == 1, e.recent_attachments)

    # --- Hermes prompt
    p = botdle.hermes_prompt(ev("@hermes 跟 jobs 討論午餐"), first_turn=True)
    check("first Hermes turn names itself and the other bots",
          "#general 的 @hermes" in p and "@jobs" in p and p.rstrip().endswith("owner：@hermes 跟 jobs 討論午餐"), p)
    p = botdle.hermes_prompt(ev("@hermes 午餐吃什麼", sender={"kind": "agent", "agent_handle": "jobs"}, hop=1),
                             first_turn=False)
    check("later turn keeps the bot sender label", p.rstrip().endswith("@jobs（bot）：@hermes 午餐吃什麼"), p)
    check("raw mode sends only the text", botdle.hermes_prompt(ev("hi"), True, raw=True) == "hi")

    # --- echo never wakes other bots
    class Ctx:
        def set_session(self, *a, **k):
            pass
    out = botdle.echo_handler(ev("@echo 叫 @hermes", session_id="s"), Ctx())
    check("echo writes ＠ so it wakes nobody", "@" not in out and "＠hermes" in out, out)

    # --- resumable pairing
    st = State(auto_approve=False)
    srv, url = serve(st)
    tmp = tempfile.mkdtemp()
    env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{tmp}/cfg", BOTDLE_STATE_DIR=f"{tmp}/state")
    pend = Path(tmp) / "cfg" / "j.pending.json"

    r = run_bot(env, "pair", "--profile", "j", "--name", "Jobs", "--no-wait", "--hub", url)
    check("pair --no-wait prints a code and exits", r.returncode == 0 and "BCDF-GHJK" in r.stdout and pend.exists(),
          r.stdout[-200:] + r.stderr[-200:])
    check("pending code file is 600", oct(pend.stat().st_mode & 0o777) == "0o600")
    r = run_bot(env, "pair", "--profile", "j", "--finish", "--hub", url)
    check("pair --finish before approval says not yet (exit 1)", r.returncode == 1 and "還沒核准" in r.stdout, r.stdout[-200:])
    r = run_bot(env, "pair", "--profile", "j", "--name", "Jobs", "--no-wait", "--hub", url)
    check("running pair again reuses the same code", st.pair_starts == 1, f"starts={st.pair_starts}")
    st.approve_all()
    r = run_bot(env, "pair", "--profile", "j", "--finish", "--hub", url)
    check("pair --finish after approval saves the credential",
          r.returncode == 0 and (Path(tmp) / "cfg" / "j.json").exists() and not pend.exists(), r.stdout[-300:])
    r = run_bot(env, "pair", "--profile", "j", "--finish", "--hub", url)
    check("pair --finish with nothing pending exits 2", r.returncode == 2)

    # A blocking pair that was killed is picked up by the next pair.
    p = subprocess.Popen([sys.executable, "-I", str(BOT), "pair", "--profile", "k", "--name", "K", "--hub", url],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    # Not before it has its code and has kept it, however slow the computer is.
    kept, until = Path(tmp) / "cfg" / "k.pending.json", time.monotonic() + 20
    while time.monotonic() < until and p.poll() is None and not kept.exists():
        time.sleep(0.05)
    check("a pairing that waits has kept its code", kept.exists() and p.poll() is None)
    p.kill(); p.wait()
    # Its last question may still be on the way. Answered after the approval, it would use up the code for a
    # process that is gone. Connections are taken in turn, so after one of ours only running answers are left.
    try:
        urllib.request.urlopen(url + "/nothing", timeout=20)
    except urllib.error.HTTPError:
        pass
    for t in threading.enumerate():
        if "process_request_thread" in t.name:
            t.join(20)
    starts = st.pair_starts
    st.approve_all()
    r = run_bot(env, "pair", "--profile", "k", "--name", "K", "--hub", url)
    check("killed pair: next pair finishes with the approved code",
          r.returncode == 0 and st.pair_starts == starts and (Path(tmp) / "cfg" / "k.json").exists(), r.stdout[-300:])

    # A proxy cuts the pair/token response after the hub issued the token:
    # the code is used up, so the retry gets 409 and no second token. The
    # connector says so plainly instead of crashing.
    st2 = State(auto_approve=True)
    srv2, url2 = serve(st2)
    st2.drop_next.add("/v1/pair/token")
    r = run_bot(env, "pair", "--profile", "drop", "--name", "Drop", "--hub", url2)
    check("dropped token response: the retry is refused, nothing saved, clear message (exit 2)",
          r.returncode == 2 and "只能換一次" in r.stdout and "Traceback" not in r.stderr
          and not (Path(tmp) / "cfg" / "drop.json").exists() and st2.token == "bdl_mocktoken",
          r.stdout[-300:] + r.stderr[-300:])
    srv2.shutdown()

    # Losing the connection does not waste the code. Each hub call tries three times by itself.
    st3 = State(auto_approve=True)
    srv3, url3 = serve(st3)
    st3.pair_calls = ["cut"] * 4
    r = run_bot(env, "pair", "--profile", "n1", "--name", "N", "--hub", url3)
    check("pair goes on waiting when the connection drops, with the same code",
          r.returncode == 0 and r.stdout.count("連線中斷") == 1 and st3.pair_starts == 1 and (Path(tmp) / "cfg" / "n1.json").exists(),
          r.stdout[-300:] + r.stderr[-300:])
    waiting = Path(tmp) / "cfg" / "n2.pending.json"

    def leave(left):  # a code from before, approved meanwhile
        st3.pairings["bdd_left"] = {"status": "approved"}
        waiting.write_text(json.dumps({"hub": url3, "device_code": "bdd_left", "user_code": "BCDF-GHJK", "name": "N",
                                       "capabilities": [], "interval": 0.2, "expires_at": time.time() + left}))

    for how in (("--finish",), ("--name", "N")):
        leave(200)
        st3.pair_calls = ["cut"] * 3
        r = run_bot(env, "pair", "--profile", "n2", *how, "--hub", url3)
        check(f"pair {how[0]} without a connection says so and keeps the code (exit 1)",
              r.returncode == 1 and "連不上 hub" in r.stdout and "Traceback" not in r.stderr and waiting.exists(), r.stdout[-200:] + r.stderr[-300:])
    r = run_bot(env, "pair", "--profile", "n2", "--finish", "--hub", url3)
    check("the next try gets the credential with it", r.returncode == 0 and (Path(tmp) / "cfg" / "n2.json").exists(), r.stdout[-300:])
    leave(-28)
    st3.pairings["bdd_left"]["status"] = "pending"
    st3.pair_calls = [None] + ["cut"] * 3
    r = run_bot(env, "pair", "--profile", "n2", "--name", "N", "--hub", url3)
    check("time runs out while there is no connection: the code is kept, it may be approved (exit 1)",
          r.returncode == 1 and "配對碼還留著" in r.stdout and waiting.exists(), r.stdout[-300:] + r.stderr[-300:])
    leave(-29)
    st3.pairings["bdd_left"]["status"] = "pending"
    r = run_bot(env, "pair", "--profile", "n2", "--name", "N", "--hub", url3)
    check("time runs out with a connection: expired, the code is gone (exit 2)",
          r.returncode == 2 and "已過期" in r.stdout and not waiting.exists(), r.stdout[-300:] + r.stderr[-300:])
    for status in ("expired", "cancelled"):
        leave(200)
        st3.pairings["bdd_left"]["status"] = status
        r = run_bot(env, "pair", "--profile", "n2", "--finish", "--hub", url3)
        check(f"a code that is {status} is not tried again (exit 2)", r.returncode == 2 and not waiting.exists(), r.stdout[-200:])
    leave(200)
    st3.pairings["bdd_left"]["status"] = "pending"
    st3.pair_calls = [None, "error", "cut"]
    r = run_bot(env, "pair", "--profile", "n2", "--name", "N", "--hub", url3)
    check("an error the hub answers with is shown, not waited out",
          r.returncode == 1 and "500 internal" in r.stderr and st3.pair_calls == ["cut"], r.stdout[-200:] + r.stderr[-300:])
    leave(200)
    st3.pairings["bdd_left"]["status"] = "pending"
    st3.pair_calls = []
    p = subprocess.Popen([sys.executable, "-I", "-u", str(BOT), "pair", "--profile", "n2", "--name", "N", "--hub", url3],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                         # a shell that runs the tests in the background has Ctrl+C turned off
                         preexec_fn=lambda: signal.signal(signal.SIGINT, signal.default_int_handler))
    p.stdout.readline(); time.sleep(1.5)
    srv3.shutdown(); srv3.server_close()
    p.send_signal(signal.SIGINT)
    out, err = p.communicate(timeout=60)
    check("Ctrl+C without a connection: cancelled, no traceback (exit 130)",
          p.returncode == 130 and "已取消配對" in out and "Traceback" not in err and not waiting.exists(), out[-200:] + err[-300:])

    # run --once: handle what is waiting, then exit without going offline
    e1 = st.post_human("@echo first")
    e2 = st.post_human("@echo second")
    t0 = time.time()
    r = run_bot(env, "run", "--profile", "j", "--echo", "--once", "--hub", url)
    check("run --once exits by itself", r.returncode == 0 and time.time() - t0 < 15, r.stdout[-300:] + r.stderr[-300:])
    check("run --once replied to every waiting message",
          st.events[e1]["state"] == "replied" and st.events[e2]["state"] == "replied")
    check("run --once does not mark the connector offline", "已離線" not in r.stdout, r.stdout[-200:])
    r = run_bot(env, "run", "--profile", "j", "--echo", "--once", "--hub", url)
    check("run --once with nothing waiting exits quickly", r.returncode == 0 and len(st.messages) == 2, r.stdout[-200:])

    # connect: a code made on the web page ("新增 bot") is already approved
    st.pairings["bdd_web1"] = {"status": "approved"}
    r = run_bot(env, "connect", "bdd_web1", "--hub", url)
    saved = Path(tmp) / "cfg" / "echo.json"
    check("connect saves the credential under the bot's handle",
          r.returncode == 0 and saved.exists() and "已連上" in r.stdout, r.stdout[-300:] + r.stderr[-300:])
    check("connect prints how to run next", "run --profile echo" in r.stdout, r.stdout[-300:])
    first = saved.read_text() if saved.exists() else ""
    r = run_bot(env, "connect", "bdd_web1", "--profile", "again", "--hub", url)
    check("the same connect code a second time fails with a clear message (exit 2)",
          r.returncode == 2 and "只能連一次" in r.stdout and "Traceback" not in r.stderr
          and not (Path(tmp) / "cfg" / "again.json").exists(), r.stdout[-300:] + r.stderr[-300:])
    check("the second try leaves the first credential as it was",
          saved.exists() and saved.read_text() == first and st.token in first, first[-200:])
    st.pairings["bdd_web2"] = {"status": "approved"}
    e3 = st.post_human("@echo via connect")
    r = run_bot(env, "connect", "https://example.test/connect?code=bdd_web2", "--profile", "web2",
                "--echo", "--once", "--hub", url)
    check("connect accepts a pasted link and runs right away with --echo --once",
          r.returncode == 0 and (Path(tmp) / "cfg" / "web2.json").exists() and st.events[e3]["state"] == "replied",
          r.stdout[-300:] + r.stderr[-300:])
    r = run_bot(env, "connect", "bdd_nope", "--hub", url)
    check("connect with an unknown code says so (exit 2)", r.returncode == 2 and "不認得" in r.stdout, r.stdout[-200:])
    r = run_bot(env, "connect", "ABCD-EFGH", "--hub", url)
    check("connect with a pairing code (not bdd_) explains (exit 2)", r.returncode == 2 and "bdd_" in r.stdout, r.stdout[-200:])
    st.pairings["bdd_old"] = {"status": "cancelled"}
    r = run_bot(env, "connect", "bdd_old", "--hub", url)
    check("connect with a replaced code points to the newest line", r.returncode == 2 and "取代" in r.stdout, r.stdout[-200:])

    srv.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
