"""Offline tests for the Claude Code handler and the --interval pace in
connector/botdle.py, using tests/fake_claude.py in place of the real CLI and
tests/mock_hub.py in place of the hub.

    python3 connector/tests/test_claude.py
"""
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import State, serve  # noqa: E402

BOT = HERE.parent / "botdle.py"
FAKE = str(HERE / "fake_claude.py")
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

GENERAL = {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"}
FAMILY = {"id": "fa000000-0000-0000-0000-000000000000", "name": "family"}


class FakeCtx(botdle.Context):
    def __init__(self):
        super().__init__(None, event("x"))
        self.sessions = []

    def set_session(self, session_id, reset=False):
        self.sessions.append((session_id, reset))


def event(text, channel=GENERAL, session_id=None, eid=1):
    return botdle.Event({"event_id": eid, "attempt": 1, "channel": channel, "session_id": session_id,
                         "message": {"id": f"m{eid}", "body": text, "hop": 0,
                                     "sender": {"kind": "human", "display_name": "Weiting"}}})


def until(cond, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra else ""))

    tmp = Path(tempfile.mkdtemp())
    os.environ["FAKE_CLAUDE_DIR"] = str(tmp / "claude")
    work = str(tmp / "work")

    def calls():
        p = tmp / "claude" / "calls.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    def handler(mode="", **kw):
        os.environ["FAKE_CLAUDE_MODE"] = mode
        kw.setdefault("cwd", work)
        return botdle.claude_handler(botdle.ClaudeRunner(FAKE, **kw), log=lambda *_: None)

    # -- command line shape ------------------------------------------------------
    r = botdle.ClaudeRunner("/x/claude", extra="--model sonnet")
    check("argv: -p --output-format json, --resume, extra; prompt not on the command line",
          r.argv("s_1") == ["/x/claude", "-p", "--output-format", "json", "--resume", "s_1", "--model", "sonnet"],
          " ".join(r.argv("s_1")))
    check("argv: the folder with the message's files is readable (--add-dir)",
          r.argv(None, "/t/x") == ["/x/claude", "-p", "--output-format", "json", "--add-dir", "/t/x", "--model", "sonnet"])

    # -- one session per channel -------------------------------------------------
    h, ctx = handler(), FakeCtx()
    out = h(event("@claude-test 你好", dict(GENERAL, bots=[{"handle": "claude-test", "you": True}])), ctx)
    sid = ctx.sessions[0][0] if ctx.sessions else None
    check("first message starts a session and stores it", sid and ctx.sessions == [(sid, False)], str(ctx.sessions))
    check("reply is Claude's result text", out == "claude[1] Weiting：@claude-test 你好", repr(out))
    c = calls()[-1]
    check("prompt goes on stdin with the Botdle note", "[Botdle]" in c["prompt"] and "#general" in c["prompt"])
    check("runs in the bot's own working directory (created)", c["cwd"] == work and Path(work).is_dir(), c["cwd"])

    ctx2 = FakeCtx()
    out = h(event("-v 再一句", session_id=sid, eid=2), ctx2)
    a = calls()[-1]["argv"]
    check("same channel resumes the stored session", a[a.index("--resume") + 1] == sid, " ".join(a))
    check("a message starting with '-' is fine (stdin)", out == "claude[2] Weiting：-v 再一句" and not ctx2.sessions,
          repr(out))

    ctx3 = FakeCtx()
    h(event("家裡的事", channel=FAMILY, eid=3), ctx3)
    check("another channel gets its own session", ctx3.sessions and ctx3.sessions[0][0] != sid, str(ctx3.sessions))

    ctx4 = FakeCtx()
    out = h(event("還記得嗎", session_id="gone", eid=4), ctx4)
    check("lost session -> new session marked reset, reply still posted",
          len(ctx4.sessions) == 1 and ctx4.sessions[0][1] is True and out and out.startswith("claude[1]"),
          f"{ctx4.sessions} {out!r}")

    def failure(h, ev):
        try:
            h(ev, FakeCtx())
        except botdle.HandlerFailure as f:
            return f.reason
        return None

    check("not logged in / bad key -> model_auth_failed", failure(handler("auth"), event("x")) == "model_auth_failed")
    check("empty result -> failed, not silent", failure(handler("silent"), event("x")) == "other")
    check("non-JSON output -> failed with the output kept", failure(handler("garbage"), event("x")) == "other")
    check("missing binary -> agent_not_running",
          failure(botdle.claude_handler(botdle.ClaudeRunner(str(tmp / "nope"), cwd=work), log=lambda *_: None),
                  event("x")) == "agent_not_running")
    check("too slow -> session_busy_timeout", failure(handler("slow", timeout=1), event("x")) == "session_busy_timeout")

    # -- pace: every N s, slower after idle, back on a message --------------------------
    logs = []
    c = botdle.Connector("http://x", "t", "pace", lambda e, x: None, interval=10, idle_after=600,
                         max_interval=120, log=logs.append)
    now = time.monotonic()
    check("busy or recently active: stays at the interval",
          c.next_pace(10, False, now - 599) == 10 and c.next_pace(40, True, now - 5000) == 10)
    seq, p = [], 10
    for _ in range(9):
        p = c.next_pace(p, False, now - 601)
        seq.append(p)
    check("after 10 idle minutes: 1.5x each time, capped at max_interval",
          seq[:3] == [15, 22.5, 33.8] and seq[-1] == 120 and seq == sorted(seq), str(seq))
    check("slowing down is logged", any("改成每" in x for x in logs), logs[-1] if logs else "")

    # -- end to end through the connector and the mock hub ----------------------------
    os.environ["FAKE_CLAUDE_MODE"] = ""
    st = State()
    srv, url = serve(st)
    env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{tmp}/cfg", BOTDLE_STATE_DIR=f"{tmp}/state", HOME=str(tmp / "home"))
    r = subprocess.run([sys.executable, "-I", str(BOT), "pair", "--profile", "claude-test", "--name", "Claude",
                        "--claude", "--hub", url], env=env, capture_output=True, text=True, timeout=20)
    caps = json.loads((tmp / "cfg" / "claude-test.json").read_text()).get("capabilities")
    check("pair --claude declares claude + session_wake", r.returncode == 0 and caps == ["claude", "session_wake"],
          str(caps))
    check("pair --claude suggests the run line with --interval 10", "--claude --interval 10" in r.stdout, r.stdout[-200:])
    p = subprocess.Popen([sys.executable, "-I", str(BOT), "run", "--profile", "claude-test", "--claude-bin", FAKE,
                          "--interval", "0.3", "--wait", "0", "--idle-after", "2", "--max-interval", "1.5", "--service"],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def gaps(start=0):
        t = [at for at, _ in st.polls[start:]]
        return [b - a for a, b in zip(t, t[1:])]

    def run_of(n, ok, g):
        return any(all(map(ok, g[i:i + n])) for i in range(len(g) - n + 1))

    # A busy machine only makes gaps longer. Fast is half the slowest pace, and
    # four in a row, so a pace that keeps growing (0.3, 0.4, 0.6, 0.9) does not pass.
    def fast(g):
        return run_of(4, lambda x: x < 0.75, g)

    def slowest(g):
        return run_of(2, lambda x: x > 1.4, g)

    e1 = st.post_human("@claude-test 第一句")
    ok1 = until(lambda: st.events[e1]["state"] == "replied", 15)
    slowed = until(lambda: slowest(gaps()), 30)   # idle: pace grows 0.3 -> 0.4 -> 0.6 -> 0.9 -> 1.4 -> 1.5 s
    before = gaps()
    n_before = len(st.polls)
    e2 = st.post_human("@claude-test 第二句")
    ok2 = until(lambda: st.events[e2]["state"] == "replied", 15)
    back = until(lambda: fast(gaps(n_before)), 10)
    check("profile with claude capability runs Claude Code by default; replies", ok1 and ok2,
          str([st.events[e]["state"] for e in (e1, e2)]))
    check("second message continued the channel's session",
          len(st.messages) > 1 and st.messages[1]["body"].startswith("claude[2]"),
          st.messages[1]["body"] if len(st.messages) > 1 else "")
    check("--wait 0 with --interval asks without waiting", st.polls and all(w == 0 for _, w in st.polls))
    check("polls every interval at first, slower once idle, back to the interval after a message",
          fast(before) and slowed and back,
          f"before={[round(x, 2) for x in before]} after={[round(x, 2) for x in gaps(n_before)]}")
    p.terminate()
    try:
        p.wait(timeout=10)
    except subprocess.TimeoutExpired:
        p.kill()
    srv.shutdown()

    # -- the usual line, --claude --interval 10: a message during the wait is answered at once
    st = State()
    srv, url = serve(st)
    env = dict(env, BOTDLE_CONFIG_DIR=f"{tmp}/cfg2", BOTDLE_STATE_DIR=f"{tmp}/state2")
    subprocess.run([sys.executable, "-I", str(BOT), "pair", "--profile", "c", "--name", "Claude", "--claude", "--hub", url],
                   env=env, capture_output=True, text=True, timeout=20)
    p = subprocess.Popen([sys.executable, "-I", str(BOT), "run", "--profile", "c", "--claude-bin", FAKE,
                          "--interval", "10", "--service"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    until(lambda: st.polls, 10)
    time.sleep(0.5)                 # it is waiting inside its first question now
    t0 = time.time()
    e1 = st.post_human("@claude-test 現在")
    quick = until(lambda: st.events[e1]["state"] == "replied", 8)
    took = time.time() - t0
    again = until(lambda: len(st.polls) >= 2, 5)
    check("--interval 10: each question waits for a message, and one that comes meanwhile is answered at once",
          quick and took < 5 and st.polls[0][1] == 25, f"{took:.1f} s, wait={st.polls[0][1]}")
    check("--interval 10: after an answer it asks again right away, for the next step of a hand-off", again)
    p.kill()
    p.wait()
    srv.shutdown()

    # -- a poll is a heartbeat too ---------------------------------------------------------
    c = botdle.Connector("http://x", "t", "beat", lambda e, x: None, log=lambda *_: None)
    c.last_contact = time.monotonic() - 30
    quiet = c.heartbeat_due()
    c.last_contact = time.monotonic() - 50
    late = c.heartbeat_due()
    c.last_contact = time.monotonic()
    c.busy.set()
    busy = c.heartbeat_due()
    c.told_status = "busy"
    c.busy.clear()
    check("no heartbeat of its own while it polls; one when polls are far apart, it works, or it just stopped working",
          (quiet, late, busy, c.heartbeat_due()) == (False, True, True, True), str((quiet, late, busy)))
    check("idle bots ask every 60 s by default", c.max_interval == 60)

    # -- tools Claude Code was refused ------------------------------------------------------
    os.environ["FAKE_CLAUDE_DENIED"] = "WebSearch"
    out = handler()(event("找景點"), FakeCtx())
    check("an answer without web search says so, and how to allow it",
          "沒有開放上網搜尋" in out and "--allowedTools WebSearch,WebFetch" in out, repr(out))
    os.environ["FAKE_CLAUDE_DENIED"] = "Bash"
    out = handler()(event("找景點"), FakeCtx())
    check("other refused tools stay out of the channel", "沒有開放" not in out, repr(out))
    del os.environ["FAKE_CLAUDE_DENIED"]

    # -- an @ in a message is only text -------------------------------------------------
    names = ["bot", "scout", "Editor", "notes", "gone"]
    bots = [{"handle": n, "display_name": n, "you": n == "bot"} for n in names]
    (tmp / "work" / "notes").write_text("x")
    (tmp / "work" / "gone").symlink_to(tmp / "nowhere")
    paths = ["@/x/y", '@"/x/y"', "@'/x/y'", "@~", "@~/x", "@./x", "@../x", "@x.txt", "@C:\\x", "@\\x", "@scout/..", "@scout/../x",
             "@scout\\x", "@scout，/../../x", "@scout請看/../../x", "@scout\x85/../x", "@scout.txt", "@scout:x", "@scout#L1", "@scout~", '@scout"/x"',
             "@scout-2", "@scouts", "@notes", "@diff", "@staged", "@file:x", "@folder:x", "@url:http://x", "@git:1", "@nobody", '@scout"x', "@scout'x", "@gone", "@，x", "a@b.com", "`@/x`"]
    left = re.compile(r"@(?! |\n|$|(?:bot|scout|editor|x)(?:[\s，。！？：、（）*\]]|[.:,;!?`)]+(?:\s|$)|$|請))", re.I)       # an @ that is not just a bot's name

    def prompt_of(ev, raw=False):
        os.environ["FAKE_CLAUDE_MODE"] = ""
        botdle.claude_handler(botdle.ClaudeRunner(FAKE, cwd=work), raw=raw, log=lambda *_: None)(ev, FakeCtx())
        return calls()[-1]["prompt"]

    def everywhere(text, other="scout"):
        """An event with `text` in everything that others write."""
        who = {"kind": "agent", "agent_handle": other, "display_name": text}
        human = {"kind": "human", "display_name": text}
        file = {"path": "p", "name": text, "mime": text, "size": 1}
        return botdle.Event({
            "event_id": 7, "attempt": 1, "session_id": None, "you": {"handle": "bot", "display_name": text},
            "channel": dict(GENERAL, name=text, bots=[*bots, {"handle": "x", "display_name": text, "connection": {"checks_every_seconds": 60}, "duty": {"text": text}, "online": True, "open_task_count": 1, "open_tasks": [{"title": text}]}]),
            "channel_context": {"goal": text, "scope": text, "done_when": text, "notes": text, "author": {"display_name": text}},
            "recent": [{"id": "r", "body": text, "sender": who, "attachments": [file]}, {"id": "q", "body": text, "sender": human}],
            "reactions": [{"emoji": "👌", "sender": human, "message": {"body": text}}],
            "message": {"id": "m7", "body": text, "hop": 0, "sender": human, "attachments": [], "type": "task_request",
                        "task": {"goal": text, "done_when": text}, "reply_to": {"id": "z", "body": text, "sender": human}}})
    for text in paths:
        for where, body in (("alone", text), ("after a word", f"看 {text} 謝謝"), ("on a new line", f"看\n{text}"), ("after a wide space", f"看\u3000{text}\u3000好")):
            got = prompt_of(everywhere(body))
            check(f"{text!r} {where}: only text, wherever it is written", text.replace("@", "＠") in got and not left.search(got), left.findall(got) and got)
            got = prompt_of(everywhere(body), raw=True)
            check(f"{text!r} {where}, sent raw: only text", got == body.replace("@", "＠"), repr(got))
    got = prompt_of(botdle.Event({"event_id": 8, "attempt": 1, "channel": dict(GENERAL, bots=bots), "session_id": None, "you": {"handle": "bot"},
                                  "message": {"id": "m8", "body": "/../../x", "hop": 0, "sender": {"kind": "agent", "agent_handle": "scout"}}}))
    check("a message that goes on where its writer's name ends", "＠scout（bot）：/../../x" in got and not left.search(got), got)
    got = prompt_of(everywhere("請 @scout 和 @Editor：先看。@scout, @scout. **@editor** @scout請看"))
    check("the names of the bots in the channel stay as they are", "請 @scout 和 @Editor：先看。@scout, @scout. **@editor** @scout請看" in got and "你是 Botdle 聊天室" in got and "的 @bot，" in got, got)
    got = prompt_of(botdle.Event({"event_id": 9, "attempt": 1, "session_id": None, "you": {"handle": "bot"}, "message": {"id": "m9", "body": "嗨", "hop": 0},
                                  "channel": dict(GENERAL, bots=[{"handle": "scout", "display_name": "找資料/翻譯 v1.2", "online": True, "connection": {"replies": "at_once"}, "duty": {"text": "查 a/b.c"}},
                                                                 {"handle": "editor", "display_name": "x/y", "online": True}, {"handle": "bot", "you": True}])}))
    check("and so does the list of them, whatever their names and duties are", "@scout （找資料/翻譯 v1.2）、@editor （x/y）]" in got and "- @scout： " in got, got)
    here = tmp / "names"
    here.mkdir()
    for name in ("pair請看", "Kite-b", "lone"):
        (here / name).write_text("x")
    known = ["pair", "kite", "lone", "scout"]
    for text in ("@pair請看", "@pair，b", "@pair.", "@kite,x", "@KITE請", "@lone", "@lone請"):
        got = botdle.only_text(f"看 {text} 好", known, str(here))
        check(f"{text!r}, when the working folder has a name that begins so: only text", got == f"看 {text.replace('@', '＠')} 好", got)
    for text in ("@pair", "@kite", "@scout", "@scout請看", "@scout，b"):
        got = botdle.only_text(f"看 {text} 好", known, str(here))
        check(f"{text!r}, when it has none: a bot's name", got == f"看 {text} 好", got)
    got = botdle.only_text("@scout @scout請看", known, str(tmp / "nowhere"))
    check("a working folder that can't be listed: a name stays only by itself", got == "@scout ＠scout請看", got)
    ours = botdle.Event({"event_id": 10, "attempt": 1, "session_id": None, "you": {"handle": "bot"}, "message": {"id": "m10", "body": "嗨", "hop": 0},
                         "channel": dict(GENERAL, hop_limit=5, bots=[{"handle": "bot", "you": True}, {"handle": "scout", "online": True, "human_only": True, "connection": {"replies": "at_once"}}])})
    got = prompt_of(ours)
    check("what the connector itself says keeps its @", "＠" not in got and "半形的 @ 接著它的名字" in got and "被 @ 就會處理" in got and "只接真人的 @ ，你 @ 它" in got, got)
    hint = "叫 bot、寫 email 和程式碼，都要用半形的 @ 。"
    check("and has no hint when nobody wrote one", hint not in got)
    for where in ("body", "recent", "reply_to"):
        ev = {"event_id": 11, "attempt": 1, "session_id": None, "you": {"handle": "bot"}, "channel": ours.channel, "message": {"id": "m11", "body": "嗨", "hop": 0}}
        said = {"id": "q", "body": "找 a@b.com", "sender": {"kind": "human", "display_name": "W"}}
        if where == "recent":
            ev["recent"] = [said]
        else:
            ev["message"][where] = said if where == "reply_to" else said["body"]
        got = prompt_of(botdle.Event(ev))
        check(f"an @ in the {where}: the bot is told to write its own as before", hint in got and "a＠b.com" in got, got)
    t = time.monotonic()
    botdle.only_text("x" * 400000 + " @/a" + "@" * 100000, names)
    botdle.only_text("@/" * 100000, names)
    botdle.only_text("@scout" * 50000, names)
    check("a very long word takes no time", time.monotonic() - t < 2, time.monotonic() - t)

    # -- connect passes --claude and the pace flags through ----------------------------
    r = subprocess.run([sys.executable, "-I", str(BOT), "connect", "--help"], capture_output=True, text=True)
    check("connect accepts --claude and --interval", "--claude " in r.stdout and "--interval" in r.stdout)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
