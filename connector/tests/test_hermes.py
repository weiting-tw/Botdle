"""Offline tests for the Hermes handler in connector/botdle.py, using
tests/fake_hermes.py in place of the real CLI and tests/mock_hub.py in place
of the hub.

    python3 connector/tests/test_hermes.py
"""
import importlib.util
import json
import os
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
FAKE = str(HERE / "fake_hermes.py")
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


def event(text, channel=GENERAL, session_id=None, sender=None, eid=1):
    return botdle.Event({"event_id": eid, "attempt": 1, "channel": channel, "session_id": session_id,
                         "message": {"id": f"m{eid}", "body": text, "hop": 0,
                                     "sender": sender or {"kind": "human", "display_name": "Weiting"}}})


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
    os.environ["FAKE_HERMES_DIR"] = str(tmp / "hermes")

    def calls():
        p = tmp / "hermes" / "calls.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    def handler(mode="", **kw):
        os.environ["FAKE_HERMES_MODE"] = mode
        return botdle.hermes_handler(botdle.HermesRunner(FAKE, **kw), log=lambda *_: None)

    # -- an @ in a message is only text --------------------------------------------
    bots = [{"handle": n, "you": n == "bot"} for n in ("bot", "scout", "diff", "file")]
    for raw in (False, True):
        for text in ("@file:/x/y", "@folder:/x", "@url:http://127.0.0.1/x", "@git:1", "@diff", "@staged", '@file:"/x/y"', "（@file:/x/y）", "@/x/y", "@scout/../x"):
            os.environ["FAKE_HERMES_MODE"] = ""
            botdle.hermes_handler(botdle.HermesRunner(FAKE), raw=raw, log=lambda *_: None)(event(f"@scout 看 {text} 好", dict(GENERAL, bots=bots)), FakeCtx())
            got = calls()[-1]["argv"][-1]
            check(f"{text}{', sent raw' if raw else ''}: only text for Hermes, and a bot's name stays", f"@scout 看 {text.replace('@', '＠')} 好" in got, got[-200:])

    odd = ["diff", "staged", "diff-bot", "Staged-1", "file", "folder", "git", "URL"]
    for name in odd:
        for text in (f"@{name}", f"@{name}:", f'@{name}:"', f"@{name}請"):
            got = botdle.only_text(f"{text} x", odd + ["scout", "differ", "filer"])
            check(f"{text!r}, a bot's name that Hermes has a use for: only text", "@" not in got, got)
    got = botdle.only_text("@scout @differ @filer", odd + ["scout", "differ", "filer"])
    check("names that only begin like those stay", got == "@scout @differ @filer", got)

    # -- command line shape ------------------------------------------------------
    r = botdle.HermesRunner("/x/hermes", profile="work", extra="-m some/model")
    argv = r.argv("hi", "s_1")
    check("argv: -p, chat -Q, --source botdle, --resume, extra, --query=",
          argv == ["/x/hermes", "-p", "work", "chat", "-Q", "--source", "botdle", "--resume", "s_1",
                   "-m", "some/model", "--query=hi"], " ".join(argv))

    # -- one session per channel -------------------------------------------------
    h, ctx = handler(), FakeCtx()
    out = h(event("@hermes 幫我看今天行程", dict(GENERAL, bots=[{"handle": "hermes", "you": True}])), ctx)
    sid = ctx.sessions[0][0] if ctx.sessions else None
    check("first message starts a session and stores it", sid and ctx.sessions == [(sid, False)], str(ctx.sessions))
    check("reply comes back from Hermes", out == "hermes[1] Weiting：@hermes 幫我看今天行程", repr(out))
    first_q = calls()[-1]["argv"][-1]
    check("first turn tells Hermes it is in Botdle #general", "[Botdle]" in first_q and "#general" in first_q)
    check("no --resume on the first turn", "--resume" not in calls()[-1]["argv"])

    ctx2 = FakeCtx()
    out = h(event("那明天呢", session_id=sid, eid=2), ctx2)
    a = calls()[-1]["argv"]
    check("same channel resumes the stored session", a[a.index("--resume") + 1] == sid, " ".join(a))
    check("resumed turn has no header and keeps context", out == "hermes[2] Weiting：那明天呢" and ctx2.sessions == [],
          repr(out))

    ctx3 = FakeCtx()
    h(event("家裡的事", channel=FAMILY, eid=3), ctx3)
    check("another channel gets its own session", ctx3.sessions and ctx3.sessions[0][0] != sid, str(ctx3.sessions))
    check("BOTDLE_CHANNEL is passed to Hermes", calls()[-1]["channel"] == "family")

    bot_sender = {"kind": "agent", "display_name": "Jobs", "agent_handle": "jobs"}
    h(event("簽到好了嗎", session_id=sid, sender=bot_sender, eid=4), FakeCtx())
    check("a bot sender is named by its handle", calls()[-1]["argv"][-1].endswith("]\n\n@jobs（bot）：簽到好了嗎"))

    # -- session lost, compressed ----------------------------------------------------
    ctx4 = FakeCtx()
    out = h(event("還記得嗎", session_id="s_gone", eid=5), ctx4)
    check("lost session -> new session marked reset",
          len(ctx4.sessions) == 1 and ctx4.sessions[0][1] is True and ctx4.sessions[0][0] != "s_gone",
          str(ctx4.sessions))
    check("lost session -> reply still posted", out and out.startswith("hermes[1]"), repr(out))

    hc, ctx5 = handler("compress"), FakeCtx()
    hc(event("繼續", session_id=sid, eid=6), ctx5)
    check("compressed into a new id -> mapping updated, not a reset",
          len(ctx5.sessions) == 1 and ctx5.sessions[0][0] != sid and ctx5.sessions[0][1] is False, str(ctx5.sessions))

    # -- failures are classified -------------------------------------------------------
    def failure(h, ev):
        try:
            h(ev, FakeCtx())
        except botdle.HandlerFailure as f:
            return f.reason
        return None

    check("API key error -> model_auth_failed", failure(handler("auth"), event("x")) == "model_auth_failed")
    check("no reply text -> failed, not silent", failure(handler("silent"), event("x")) == "other")
    check("missing binary -> agent_not_running",
          failure(botdle.hermes_handler(botdle.HermesRunner(str(tmp / "nope")), log=lambda *_: None),
                  event("x")) == "agent_not_running")
    check("too slow -> session_busy_timeout", failure(handler("slow", timeout=1), event("x")) == "session_busy_timeout")

    hn, ctxn = handler("nosource"), FakeCtx()
    out = hn(event("舊版", eid=7), ctxn)
    check("older Hermes without --source: retried without it", out and "--source" not in calls()[-1]["argv"], repr(out))

    hg, ctxg, before = handler("gateway"), FakeCtx(), len(calls())
    out = hg(event("新版", eid=9), ctxg)
    argvs = [c["argv"] for c in calls()[before:]]
    check("a Hermes that refuses the source: asked once more without it", out and ["--source" in a for a in argvs] == [True, False], (out, argvs))
    check("and its longer conversation ids are kept", len(ctxg.sessions) == 1 and "local-" in str(ctxg.sessions[0]), ctxg.sessions)
    hg(event("再一則", eid=10), FakeCtx())
    check("from then on it is left out", "--source" not in calls()[-1]["argv"] and len(calls()) == before + 3)

    # What Hermes 1.0.8 prints, wrapped at the terminal's width, and the same notice in others of its languages.
    raw = "Hermes 無法建立模型連線：Gateway does not support source \n'botdle'。你的訊息未送出。執行 `hermes doctor` 檢查設定，或用 /model \n選擇其他提供方。\n"
    for n, says in enumerate((
            raw, raw.replace("\n", ""), raw.replace("does not support", "does\nnot support"),
            "Hermes couldn't start the model connection: Gateway does not support\nsource 'botdle'. Your message was not sent. Run `hermes\ndoctor` to check the setup, or /model to pick a different provider.",
            "O Hermes não conseguiu iniciar a conexão com o modelo: Gateway does not support source 'botdle'. Sua mensagem não foi enviada. Execute `hermes doctor` para verificar a configuração ou /model para escolher outro fornecedor.")):
        os.environ.update(FAKE_HERMES_SAYS=says, FAKE_HERMES_WARNS="Warning: an old setting\n" * (n == 1))
        h, before = handler("says"), len(calls())
        why = failure(h, event("新版", eid=20 + n))
        argvs = [c["argv"] for c in calls()[before:]]
        check(f"refused inside its own notice ({n}): asked once more without the source", why is None and ["--source" in a for a in argvs] == [True, False], (why, argvs))

    for n, says in enumerate((
            "The reason was in the log:\nGateway does not support source 'botdle'\nI could not finish.",
            "Gateway does not support source 'botdle' 是舊的設定造成的，我沒有做完。",
            "紀錄裡寫 Hermes：Gateway does not support source 'botdle'。我沒有做完。",
            "我查到的原因：\n" + raw, raw + "上面是紀錄裡的錯誤，我沒有做完。",
            raw.replace("'botdle'", "'other'"))):
        os.environ["FAKE_HERMES_SAYS"] = says
        h, before = handler("quotes"), len(calls())
        why = failure(h, event("怎麼了", eid=30 + n))
        check(f"a failed turn whose answer has the refusal in it ({n}) isn't run again", why and len(calls()) == before + 1, (why, len(calls()) - before))

    hr = botdle.hermes_handler(botdle.HermesRunner(FAKE), raw=True, log=lambda *_: None)
    os.environ["FAKE_HERMES_MODE"] = ""
    hr(event("-v 看起來像參數", eid=8), FakeCtx())
    check("raw mode: a message starting with '-' is still the query",
          calls()[-1]["argv"][-1] == "--query=-v 看起來像參數")

    # -- end to end through the connector and the mock hub ----------------------------
    os.environ["FAKE_HERMES_MODE"] = ""
    st = State()
    srv, url = serve(st)
    env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{tmp}/cfg", BOTDLE_STATE_DIR=f"{tmp}/state")
    r = subprocess.run([sys.executable, "-I", str(BOT), "pair", "--profile", "hermes", "--name", "Hermes",
                        "--hermes", "--hub", url], env=env, capture_output=True, text=True, timeout=20)
    caps = json.loads((tmp / "cfg" / "hermes.json").read_text()).get("capabilities")
    check("pair --hermes declares hermes + session_wake", r.returncode == 0 and caps == ["hermes", "session_wake"],
          str(caps))
    p = subprocess.Popen([sys.executable, "-I", str(BOT), "run", "--profile", "hermes", "--hermes-bin", FAKE,
                          "--wait", "1", "--service"], env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True)
    e1 = st.post_human("@hermes 第一句")
    ok1 = until(lambda: st.events[e1]["state"] == "replied", 15)
    e2 = st.post_human("@hermes 第二句")
    ok2 = until(lambda: st.events[e2]["state"] == "replied", 15)
    e3 = st.post_human("@hermes 另一個頻道", channel=FAMILY)
    ok3 = until(lambda: st.events[e3]["state"] == "replied", 15)
    check("profile with hermes capability runs Hermes by default; three replies", ok1 and ok2 and ok3,
          str([st.events[e]["state"] for e in (e1, e2, e3)]))
    check("hub holds one session per channel",
          len(st.sessions) == 2 and st.sessions[GENERAL["id"]] != st.sessions[FAMILY["id"]], str(st.sessions))
    check("second message in #general continued the first session",
          st.messages[1]["body"].startswith("hermes[2]"), st.messages[1]["body"] if len(st.messages) > 1 else "")
    doc = st.put_file("報告.pdf", b"%PDF-1.7 abc", "application/pdf")
    e4 = st.post_human("@hermes BOTDLE-OUT 看這份", attachments=[doc])
    ok4 = until(lambda: st.events[e4]["state"] == "replied", 15)
    m4 = next((m for m in st.messages if m["event"] == e4), {"body": "", "attachments": []})
    check("a PDF on the message is downloaded and its path is in the prompt", ok4 and "報告.pdf 12 True" in m4["body"], m4)
    check("a file Hermes writes to the outbox goes with the reply",
          [(a["name"], a["mime"]) for a in m4["attachments"]] == [("answer.pdf", "application/pdf")], m4)
    states = [s for i, s in st.log if i == e1]
    check("state chain ends in replied", states[-1:] == ["replied"], ">".join(states))

    st.revoked = True
    try:
        rc = p.wait(timeout=10)
    except subprocess.TimeoutExpired:
        p.kill(); rc = None
    check("--service: revoked credential exits 0 so launchd does not restart it", rc == 0, f"rc={rc}")
    srv.shutdown()

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
