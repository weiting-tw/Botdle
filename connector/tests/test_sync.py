"""Offline tests for connector/botdle.py fetching its messages through the hub's
connector_sync RPC (tests/mock_hub.py with State(sync=True)): which calls are
Edge calls, the fallback to them, and the pace.

    python3 connector/tests/test_sync.py
"""
import errno
import importlib.util
import json
import os
import re
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from mock_hub import GENERAL, State, serve  # noqa: E402

BOT = HERE.parent / "botdle.py"
FAKE = str(HERE / "fake_claude.py")
TMP = Path(tempfile.mkdtemp())
os.environ["BOTDLE_CONFIG_DIR"] = str(TMP / "cfg")
os.environ["BOTDLE_STATE_DIR"] = str(TMP / "state")
os.environ["FAKE_CLAUDE_DIR"] = str(TMP / "claude")
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

GATEWAY_401 = (401, {"message": "Invalid API key"})
BROKEN = (500, {"code": "PT500", "message": "broken"})
LIMIT = (409, {"code": "PT409", "message": "plan_limit: no free connection unit"})
TOO_MANY = (429, {"code": "PT429", "message": "too many calls"})


def until(cond, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


def hub(**kw):
    st = State(**kw)
    srv, url = serve(st)
    st.token = "bdl_synctoken"
    return st, srv, url


def state_file(profile):
    return TMP / "state" / f"{profile}.state.json"


class Running:
    """A connector in a thread of this process."""

    def __init__(self, url, st, profile, handler=botdle.echo_handler, **kw):
        self.logs, self.error = [], None
        kw.setdefault("interval", 0.1)
        self.c = botdle.Connector(url, st.token, profile, handler, log=self.logs.append, **kw)

        def go():
            try:
                self.c.run()
            except Exception as e:
                self.error = e
        self.thread = threading.Thread(target=go, daemon=True)
        self.thread.start()

    def stop(self):
        self.c.stop.set()
        self.thread.join(10)


class Clock:
    """botdle's clock, which the pauses of a Sim move on without waiting."""

    def __init__(self):
        self.skip = 0.0

    def monotonic(self):
        return time.monotonic() + self.skip

    def time(self):
        return time.time()

    def sleep(self, s):
        time.sleep(s)


class Sim(threading.Event):
    """A connector's `stop`: a pause takes no time; `each(sim)` scripts the run."""

    def __init__(self, clock, each):
        super().__init__()
        self.clock, self.each, self.waits = clock, each, []

    def wait(self, timeout=None):
        if timeout == 30:                        # heartbeat_loop
            return super().wait(timeout)
        self.waits.append(timeout)
        self.clock.skip += timeout
        self.each(self)
        if len(self.waits) > 500:
            self.set()
        return self.is_set()


def simulate(url, st, profile, each, **kw):
    clock, logs = Clock(), []
    real, botdle.time = botdle.time, clock
    try:
        c = botdle.Connector(url, st.token, profile, botdle.echo_handler, log=logs.append, **kw)
        c.stop = Sim(clock, lambda sim: each(c, sim))
        guard = threading.Timer(15, c.stop.set)      # a connector that never pauses
        guard.start()
        c.run()
        guard.cancel()
    finally:
        botdle.time = real
    return c, logs


def cli(*args, wait=True, **env):
    cmd = [sys.executable, "-I", str(BOT), *args]
    env = dict(os.environ, **env)
    if wait:
        return subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=20)
    return subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def finish(p, timeout=10):
    """(exit code, output) of a connector process; kills one that doesn't end."""
    try:
        out = p.communicate(timeout=timeout)[0]
    except subprocess.TimeoutExpired:
        p.kill()
        return None, p.communicate()[0]
    return p.returncode, out


def pair(profile, url, st):
    st.token = None
    r = cli("pair", "--profile", profile, "--name", "Echo", "--echo", "--hub", url)
    assert r.returncode == 0, r.stdout + r.stderr


def paths(calls):
    return [p for _, p, _ in calls]


def answered(st, *ids):
    return [sum(m["event"] == i for m in st.messages) for i in ids]


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))

    for part in (basics, processes, claude, fallbacks, old_ways, files, pace, talking, limits, trouble_at_the_start, broken_for_one, no_network, listening):
        try:
            part(check)
        except Exception as e:
            check(f"{part.__name__} ran to the end", False, repr(e))
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


def basics(check):
    st, srv, url = hub(sync=True)
    seen = []

    def handler(ev, ctx):
        acked = any(ev.id in (c["body"].get("p_ack") or []) for c in st.rpc_calls)
        seen.append((ev.id, acked, st.events[ev.id]["state"]))
        return botdle.echo_handler(ev, ctx)

    run = Running(url, st, "basics", handler)
    until(lambda: len(st.rpc_calls) >= 3)
    check("an idle bot makes no Edge call after its first register",
          paths(st.edge_calls) == ["/v1/register"] and len(st.rpc_calls) >= 3, str(paths(st.edge_calls)))
    e1 = st.post_human("@echo first")
    ok1 = until(lambda: st.events[e1]["state"] == "replied")
    n = len(st.edge_calls)
    e2 = st.post_human("@echo second")
    ok2 = until(lambda: st.events[e2]["state"] == "replied")
    time.sleep(0.3)
    first, second = paths(st.edge_calls[1:n]), paths(st.edge_calls[n:])
    check("answered through the RPC: Edge only for status, session and reply",
          ok1 and ok2 and first == [f"/v1/events/{e1}/status"] * 2 + ["/v1/sessions", "/v1/messages"]
          and second == [f"/v1/events/{e2}/status"] * 2 + ["/v1/messages"], f"{first} {second}")
    check("the event is ACKed through the RPC before the handler runs",
          [a for _, a, _ in seen] == [True, True], str(seen))
    check("ACKs do not poll", all(c["body"].get("p_poll") is False for c in st.rpc_calls if c["body"].get("p_ack")))
    check("no Authorization header on the RPC; apikey and User-Agent are sent",
          all("authorization" not in c["headers"] and c["headers"].get("apikey") == st.apikey
              and c["headers"].get("user-agent") == botdle.VERSION for c in st.rpc_calls))
    check("the token is never in a URL",
          not any(st.token in c["path"] for c in st.rpc_calls) and not any(st.token in p for p in paths(st.edge_calls)))
    polls = [c["body"] for c in st.rpc_calls if c["body"].get("p_poll", True)]
    check("an idle poll does not send p_self_status", not any(b.get("p_self_status") for b in polls), str(polls[-1]))

    # The bot told the hub it was busy: the next poll says it is idle again.
    run.c.told_status = "busy"
    until(lambda: any(c["body"].get("p_self_status") == "idle" for c in st.rpc_calls))
    k = len(st.rpc_calls)
    until(lambda: len(st.rpc_calls) >= k + 2)
    told = [c["body"] for c in st.rpc_calls if c["body"].get("p_self_status")]
    check("after work, idle is told once, with the next poll",
          len(told) == 1 and told[0].get("p_poll", True) and not st.heartbeats, str(told))

    run.c.busy.set()
    check("a busy bot's heartbeat is due", run.c.heartbeat_due())
    run.c.busy.clear()
    run.stop()
    saved = json.loads(state_file("basics").read_text())
    check("the public key and path are kept in the state file",
          saved.get("sync") == {"path": st.sync_path, "apikey": st.apikey}, str(saved.get("sync")))

    st.edge_calls.clear()
    k = len(st.rpc_calls)
    run = Running(url, st, "basics")
    until(lambda: len(st.rpc_calls) >= k + 2)
    run.stop()
    check("a second start registers through the RPC and makes no Edge call",
          not st.edge_calls and st.rpc_calls[k]["body"].get("p_register", {}).get("version") == botdle.VERSION
          and st.rpc_calls[k]["body"].get("p_poll") is False and any("已上線" in x for x in run.logs),
          str(paths(st.edge_calls)))

    first = {c["headers"].get("x-botdle-session") for c in st.rpc_calls[:k]}
    second = {c["headers"].get("x-botdle-session") for c in st.rpc_calls[k:]}
    uuid4 = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
    check("every RPC call of one connector, polls included, has the same session id",
          len(first) == 1 and re.fullmatch(uuid4, str(min(first, key=str)))
          and any(c["body"].get("p_poll", True) for c in st.rpc_calls[:k]), str(first))
    check("a second connector from the same state has its own session id",
          len(second) == 1 and re.fullmatch(uuid4, str(min(second, key=str))) and first != second, f"{first} {second}")
    text = state_file("basics").read_text()
    check("the session id is not in the state file", not any(str(s) in text for s in first | second), text)
    srv.shutdown()


def processes(check):
    st, srv, url = hub(sync=True)
    pair("p", url, st)
    once = ("run", "--profile", "p", "--echo", "--once")
    cli(*once)
    st.edge_calls.clear()
    st.rpc_calls.clear()
    r = cli(*once)
    check("--once with nothing waiting: the cached key, no Edge call, exit 0",
          r.returncode == 0 and not st.edge_calls and len(st.rpc_calls) == 2, f"{paths(st.edge_calls)} {r.stdout[-200:]}")
    e = st.post_human("@echo waiting")
    r = cli(*once)
    check("--once answers what waits, then exits",
          r.returncode == 0 and answered(st, e) == [1] and "/v1/register" not in paths(st.edge_calls), r.stdout[-300:])

    (TMP / "slowsync.py").write_text("import time\ndef handle(ev, ctx):\n    time.sleep(1.5)\n    return 'slow'\n")
    run = ["run", "--profile", "p", "--interval", "0.1", "--handler", "slowsync:handle"]
    p = subprocess.Popen([sys.executable, str(BOT), *run], cwd=TMP, env=dict(os.environ, PYTHONPATH=str(TMP)),
                         stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    e = st.post_human("@echo cut off")
    until(lambda: st.events[e]["state"] == "processing")
    p.kill()
    p.wait()
    n = answered(st, e)
    r = cli(*once)
    r2 = cli(*once)
    check("killed mid-message and restarted: answered once, never twice",
          n == [0] and answered(st, e) == [1] and r.returncode == r2.returncode == 0, str(st.messages[-2:]))

    # A state file from before this version has no key: register through Edge once.
    sp = state_file("p")
    old = {k: v for k, v in json.loads(sp.read_text()).items() if k != "sync"}
    sp.write_text(json.dumps(old))
    st.edge_calls.clear()
    r = cli(*once)
    new = json.loads(sp.read_text())
    check("an older state file loads and keeps what it knows",
          r.returncode == 0 and paths(st.edge_calls) == ["/v1/register"] and new["done"] == old["done"]
          and new["cursor"] == old["cursor"] and new.get("sync"), f"{paths(st.edge_calls)} {r.stderr[-300:]}")

    for extra, code in ((), 3), (("--service",), 0):
        st.revoked = False
        k = len(st.rpc_calls)
        p = cli("run", "--profile", "p", "--echo", "--interval", "0.1", *extra, wait=False)
        until(lambda: len(st.rpc_calls) >= k + 2)
        st.edge_calls.clear()
        st.revoked = True
        rc, out = finish(p)
        check(f"revoked (PT401) -> exit {code}" + (" with --service" if extra else ""),
              rc == code and "/v1/events" not in paths(st.edge_calls), f"rc={rc} {out[-300:]}")
    srv.shutdown()


def claude(check):
    st, srv, url = hub(sync=True)
    os.environ["FAKE_CLAUDE_MODE"] = ""
    handler = botdle.claude_handler(botdle.ClaudeRunner(FAKE, cwd=str(TMP / "work")), log=lambda *_: None)
    run = Running(url, st, "claude", handler)
    e1 = st.post_human("@claude 第一句")
    until(lambda: st.events[e1]["state"] == "replied")
    n = len(st.edge_calls)
    e2 = st.post_human("@claude 第二句")
    until(lambda: st.events[e2]["state"] == "replied")
    time.sleep(0.3)
    run.stop()
    first, second = paths(st.edge_calls[1:n]), paths(st.edge_calls[n:])
    check("--claude: the same Edge calls (4 for a new session, then 3)", (len(first), len(second)) == (4, 3),
          f"{first} {second}")
    srv.shutdown()


def fallbacks(check):
    for name, error in (("a gateway 401", GATEWAY_401), ("a 404", (404, {"code": "PGRST202", "message": "gone"})),
                        ("a gateway 403", (403, {"message": "forbidden"}))):
        st, srv, url = hub(sync=True)
        st.rpc_error = error
        run = Running(url, st, f"fall{error[0]}", wait=1)
        e = st.post_human("@echo still there?")
        ok = until(lambda: st.events[e]["state"] == "replied")
        time.sleep(0.5)
        run.stop()
        n = paths(st.edge_calls).count("/v1/register")
        check(f"{name}: not revoked, answered the old way", ok and run.error is None and answered(st, e) == [1],
              f"{run.error!r} {run.logs[-3:]}")
        check(f"{name}: one new register for a fresh key, then Edge without more tries",
              n == 2 and len(st.rpc_calls) == 2 and "/v1/events/ack" in paths(st.edge_calls), f"{n} {len(st.rpc_calls)}")
        srv.shutdown()

    # The public key was rotated while the bot was off: it gets the new one.
    st, srv, url = hub(sync=True)
    pair("rot", url, st)
    once = ("run", "--profile", "rot", "--echo", "--once")
    cli(*once)
    st.apikey = "sb_publishable_two"
    e = st.post_human("@echo after the rotation")
    r = cli(*once)
    check("a rotated key: not revoked, the new one is fetched and cached",
          r.returncode == 0 and answered(st, e) == [1] and "撤銷" not in r.stdout
          and json.loads(state_file("rot").read_text())["sync"]["apikey"] == st.apikey
          and st.rpc_calls[-1]["headers"]["apikey"] == st.apikey, r.stdout[-300:])
    srv.shutdown()

    # After an hour on the Edge path, it tries again.
    st, srv, url = hub(sync=True)
    st.rpc_error = (404, {"code": "PGRST202", "message": "gone"})
    marks = {}

    def each(c, sim):
        t = sum(sim.waits)
        if t < 3500:
            marks["early"] = (paths(st.edge_calls).count("/v1/register"), len(st.rpc_calls))
            st.rpc_error = None
        elif t > 3900:
            sim.set()

    simulate(url, st, "hour", each, interval=100, idle_after=10 ** 6, wait=0)
    check("RPC gone: Edge for an hour, then back to the RPC",
          marks.get("early") == (2, 2) and len(st.rpc_calls) > 2 and paths(st.edge_calls).count("/v1/register") == 3,
          f"{marks} {len(st.rpc_calls)} {paths(st.edge_calls).count('/v1/register')}")
    srv.shutdown()

    st, srv, url = hub(sync=True)
    run = Running(url, st, "broken", wait=0)
    until(lambda: len(st.rpc_calls) >= 2)
    st.rpc_error = BROKEN
    k, edge = len(st.rpc_calls), len(st.edge_calls)
    e = st.post_human("@echo during an outage")
    until(lambda: len(st.rpc_calls) >= k + 2)
    check("5xx: no Edge fallback, it waits and asks again",
          len(st.edge_calls) == edge and len(st.rpc_calls) >= k + 2 and run.error is None,
          f"{paths(st.edge_calls)} {run.error!r}")
    st.rpc_error = None
    check("5xx over: the message is answered", until(lambda: st.events[e]["state"] == "replied"), str(run.logs[-3:]))
    run.stop()
    st.edge_calls.clear()
    st.rpc_error = BROKEN
    run = Running(url, st, "broken")
    k = len(st.rpc_calls)
    until(lambda: len(st.rpc_calls) >= k + 2)
    st.rpc_error = None
    ok = until(lambda: any("已上線" in x for x in run.logs))
    run.stop()
    check("5xx at start with a cached key: no Edge call, registers when it is over",
          ok and not st.edge_calls, f"{paths(st.edge_calls)} {run.logs[-3:]}")
    srv.shutdown()


def old_ways(check):
    def old(name, st, srv, url):
        run = Running(url, st, name, wait=1, interval=None)
        e = st.post_human("@echo old way")
        ok = until(lambda: st.events[e]["state"] == "replied")
        run.stop()
        p = paths(st.edge_calls)
        check(f"{name}: the old way", ok and not st.rpc_calls and "/v1/events" in p and "/v1/events/ack" in p,
              f"{len(st.rpc_calls)} {p[:6]} {run.error!r}")
        srv.shutdown()

    old("an older hub", *hub())
    st, srv, _ = hub(sync=True)
    old("a hub URL of another shape", st, srv, st.base)
    for path in ("/auth/v1/token", "https://evil.example/rest/v1/rpc/connector_sync", "@evil.example/x"):
        st, srv, url = hub(sync=True)
        st.sync_path = path
        old(f"a bad sync path ({path[:12]})", st, srv, url)


def files(check):
    st, srv, url = hub(sync=True)
    own, before, quoted = (st.put_file(n, n.encode() * 3, "text/plain") for n in ("own.txt", "before.txt", "quoted.txt"))
    who = {"kind": "human", "display_name": "owner"}
    extra = {"message": {"id": "mx", "type": "text", "body": "@echo files", "hop": 0, "sender": who,
                         "attachments": [own], "reply_to": {"id": "q1", "body": "q", "sender": who, "attachments": [quoted]}},
             "recent": [{"id": "r1", "body": "r", "sender": who, "attachments": [before]}]}
    got = {}

    def handler(ev, ctx):
        for a in ctx.download_attachments():
            got[a.name] = Path(a.local_path).read_bytes()
        got["counts"] = (len(ev.attachments), len(ev.recent_attachments))
        return "ok"

    run = Running(url, st, "files", handler)
    e = st.post_human("@echo files", extra=extra)
    until(lambda: st.events[e]["state"] == "replied")
    names = ("own.txt", "before.txt", "quoted.txt")
    check("files of the message, recent and reply_to reach the handler",
          got.get("counts") == (1, 2) and all(got.get(n) == n.encode() * 3 for n in names), str(got))
    signs = [b for _, p, b in st.edge_calls if p == f"/v1/events/{e}/attachments"]
    check("one Edge call signs them all",
          len(signs) == 1 and sorted(signs[0].get("message_ids", [])) == ["mx", "q1", "r1"], str(signs))

    got.clear()
    st.sign_fails = 1
    st.edge_calls.clear()
    e = st.post_human("@echo files", extra=extra)
    until(lambda: st.events[e]["state"] == "replied")
    signs = [b for _, p, b in st.edge_calls if p == f"/v1/events/{e}/attachments"]
    check("signing failed: it goes on, and asks again for the message's own file",
          got.get("own.txt") == b"own.txt" * 3 and "before.txt" not in got and len(signs) == 2, f"{got} {signs}")

    st.edge_calls.clear()
    e = st.post_human("@echo no files")
    until(lambda: st.events[e]["state"] == "replied")
    check("an event without files needs no signing call",
          st.events[e]["state"] == "replied" and not any(p.endswith("/attachments") for p in paths(st.edge_calls)))
    run.stop()
    srv.shutdown()


def pace(check):
    st, srv, url = hub(sync=True)
    seen = {"beats": 0, "msg": None}

    def each(c, sim):
        seen["beats"] += c.heartbeat_due()          # at the end of a pause, right before the next poll
        if seen["msg"] is None and [round(x) for x in sim.waits[-3:]] == [60, 60, 60]:
            seen["msg"], seen["at"] = st.post_human("@echo wake up"), len(sim.waits)
        elif seen["msg"] and len(sim.waits) >= seen["at"] + 3:
            sim.set()

    c, logs = simulate(url, st, "pace", each)
    w = [round(x, 1) for x in c.stop.waits]
    at = seen.get("at", 0)
    slow = [x for x in w[:at] if x != 15]
    check("no --interval: every 15 s until 10 idle minutes, then slower up to 60 s",
          w[:39] == [15] * 39 and w.count(15) <= 43 and slow[:4] == [22.5, 33.8, 50.7, 60] and set(slow[4:]) == {60}, str(w))
    check("a message brings it back to 3 s", seen["msg"] and answered(st, seen["msg"]) == [1] and w[at:at + 2] == [3, 3], str(w[at - 3:]))
    check("an idle bot at the 60 s pace sends no heartbeat of its own",
          seen["beats"] == 0 and not any(x["body"].get("p_self_status") for x in st.rpc_calls), str(seen["beats"]))
    check("the startup line names the RPC pace", any("每 15 秒" in x and "60 秒" in x for x in logs), str(logs[:3]))
    c.last_contact = time.monotonic() - 80
    check("polls further apart than that do get a heartbeat", c.heartbeat_due())
    check("idle bots ask every 60 s by default", c.max_interval == 60)

    st.rpc_delay = 0.4
    k = len(st.rpc_calls)
    run = Running(url, st, "pace", interval=0.3)
    until(lambda: len(st.rpc_calls) >= k + 4)
    run.stop()
    polls = [x for x in st.rpc_calls[k:] if x["body"].get("p_poll", True) and x["answered"]]
    gaps = [b["at"] - a["answered"] for a, b in zip(polls, polls[1:])]
    check("the pause is counted from the answer, not from the question", gaps and min(gaps) >= 0.29, str(gaps))

    st.rpc_delay = 0
    k = len(st.rpc_calls)
    st.poll_errors = [BROKEN]
    run = Running(url, st, "pace", interval=2)
    until(lambda: len(st.rpc_calls) >= k + 3, 6)
    run.stop()
    failed, retry = st.rpc_calls[k + 1], st.rpc_calls[k + 2]
    check("a failed poll is not retried sooner than the pace", retry["at"] - failed["answered"] >= 1.9,
          str(retry["at"] - failed["answered"]))
    srv.shutdown()


def talking(check):
    """Fast polls while people talk with the bot, and how they end."""
    st, srv, url = hub(sync=True)
    seen = {}

    def run(profile, until_wait, **kw):
        """Waits after a message that comes in the third pause."""
        def each(c, sim):
            if len(sim.waits) == 3:
                seen["id"] = st.post_human("@echo hi")
            elif len(sim.waits) >= until_wait:
                sim.set()
        seen["calls"] = len(st.rpc_calls)
        c, logs = simulate(url, st, profile, each, **kw)
        return [round(x, 1) for x in c.stop.waits], c, logs

    # The clock of a Sim only moves monotonic(); the talk window is on time().
    real_time, Clock.time = Clock.time, lambda self: time.time() + self.skip
    try:
        w, c, logs = run("talk", 175)
        fast = w[3:].count(3)
        check("before anyone has talked with it the usual pace holds", w[:3] == [15] * 3, str(w[:4]))
        check("after a message it asks every 3 s for 5 minutes", fast in (99, 100, 101) and w[3:3 + fast] == [3] * fast, str(w))
        slower = w[3 + fast:]
        check("then slower step by step to 15 s, and to 60 s as before",
              slower[:4] == [4.5, 6.8, 10.2, 15] and [x for x in slower[4:] if x != 15][:4] == [22.5, 33.8, 50.7, 60], str(slower))
        check("the startup line says so", any("對話中每 3 秒" in x for x in logs), str(logs[:3]))
        polls = [x for x in st.rpc_calls[seen["calls"]:] if x["body"].get("p_poll", True)]
        check("one call for each poll and one ACK: 20 a minute, of the 60 the hub takes",
              len(polls) == len(w) + 1 and len(st.rpc_calls) - seen["calls"] == len(polls) + 1,
              f"{len(st.rpc_calls) - seen['calls']} {len(polls)} {len(w)}")

        w, _, _ = run("talk10", 6, interval=10)
        check("--interval 10 (what the web page gives) also talks at 3 s", w == [10, 10, 10, 3, 3, 3], str(w))
        w, _, logs = run("light", 6, interval=90, max_interval=90)
        check("--interval 90 stays at 90: the owner chose few calls", w == [90] * 6 and not any("對話中" in x for x in logs), str(w))

        # A restart, or the next `listen`, in the middle of a talk goes on with it.
        def talked(seconds_ago):
            state = json.loads(state_file("talk10").read_text())
            state_file("talk10").write_text(json.dumps(dict(state, talked_at=time.time() - seconds_ago)))
        talked(60)
        w, _, _ = run("talk10", 2, interval=10)
        check("a new process goes on at the talk pace", w == [3, 3], str(w))

        talked(60)

        def fail_once(c, sim):
            if len(sim.waits) == 1:
                st.poll_errors = [BROKEN]
            elif len(sim.waits) >= 3:
                sim.set()
        c, _ = simulate(url, st, "talk10", fail_once, interval=10)
        w = [round(x, 1) for x in c.stop.waits]
        check("a failed poll waits the usual pace, also in a talk", w == [3, 10, 3], str(w))
    finally:
        Clock.time = real_time

    c = botdle.Connector(url, st.token, "edge", botdle.echo_handler, log=lambda m: None, interval=10)
    c.journal.talked_at = time.time()
    c.sync = None
    check("no fast polls through Edge, which has a quota", c.next_pace(3, False, time.monotonic()) == 10)
    c.journal.talked_at = time.time() + 3600
    c.sync = {"path": "/rest/v1/rpc/connector_sync", "apikey": "k"}
    check("a clock that was set back is no talk without end", c.next_pace(10, False, time.monotonic()) == 10)
    srv.shutdown()


def limits(check):
    st, srv, url = hub(sync=True)
    seen = {}
    st.poll_errors = [LIMIT] * 3

    def each(c, sim):
        n = len(sim.waits)
        if n == 4 and not st.poll_errors:
            seen["msg"] = st.post_human("@echo while limited")
        elif n >= 16:
            sim.set()

    c, logs = simulate(url, st, "limit", each)
    w = [round(x, 1) for x in c.stop.waits]
    said = [x for x in logs if "plan_limit" in x]
    check("PT409: not fatal, at least 60 s for 10 minutes even after answering, then normal",
          answered(st, seen["msg"]) == [1] and w[:12] == [60] * 12 and 60 not in w[12:], str(w))
    check("PT409: the hub's message is logged once", len(said) == 1, str(said))

    st.poll_errors = [TOO_MANY]
    c, logs = simulate(url, st, "limit", lambda c, sim: len(sim.waits) >= 3 and sim.set())
    w = [round(x, 1) for x in c.stop.waits]
    check("PT429: wait a minute, then on with the talk", w == [60, 3, 3], str(w))

    # From a schedule the next run asks again: this one must not stay and pile up.
    ends = []
    for field in ("poll_errors", "rpc_error"):      # refused when it asks, and already when it registers
        setattr(st, field, [LIMIT] if field == "poll_errors" else LIMIT)
        c, logs = simulate(url, st, "limit", lambda c, sim: sim.set(), once=True)
        ends.append((list(c.stop.waits), any("plan_limit" in x for x in logs)))
    check("PT409 with --once: says so and ends", ends == [([], True)] * 2, str(ends))
    srv.shutdown()


class Outage:
    """The hub answers 503, or cuts the line, for the first `n` calls that `hits` picks."""

    def __init__(self, real, n, hits, how="503"):
        self.real, self.left, self.hits, self.how, self.missed = real, n, hits, how, []

    def __call__(self, method, path, body=None, query=None, apikey=None):
        if self.left and self.hits(path, body or {}):
            self.left -= 1
            self.missed.append(path)
            if self.how == "503":       # as a gateway says it: no JSON, so the code is http_error
                raise botdle.HubError(503, "http_error", "Service Unavailable")
            if self.how == "lost answer":
                self.real(method, path, body, query, apikey)
            raise TimeoutError("timed out") if self.how == "timeout" else ConnectionResetError("reset")
        return self.real(method, path, body, query, apikey)


def trouble_at_the_start(check):
    """A message is left from the run before, and the hub has trouble when the bot starts."""
    status = lambda state: lambda path, b: path.endswith("/status") and b.get("state") == state
    reply = lambda path, b: path == "/v1/messages"
    register = lambda path, b: path == "/v1/register"
    cases = [("503 when it registers", False, register, "503"), ("503 to the first report", True, status("accepted"), "503"),
             ("503 to the first report, without the RPC", False, status("accepted"), "503"),
             ("503 when it says that it works on it", True, status("processing"), "503"), ("503 to the reply", True, reply, "503"),
             ("timeouts", True, status("accepted"), "timeout"), ("no connection", True, reply, "cut"),
             ("the reply arrived, but not the answer to it", True, reply, "lost answer")]
    for i, (what, sync, hits, how) in enumerate(cases):
        st, srv, url = hub(sync=sync)
        e = st.post_human("@echo left over")
        before = botdle.Connector(url, st.token, f"start{i}", botdle.echo_handler, log=lambda m: None, wait=0)
        before.register()
        before.store(before.poll())     # taken and ACKed, and then the program was gone
        clock, logs, handled, ended = Clock(), [], [], []
        real, botdle.time = botdle.time, clock
        clock.sleep = lambda s: None    # the short pauses of Hub.call
        try:
            c = botdle.Connector(url, st.token, f"start{i}", lambda ev, ctx: handled.append(ev.id) or "done", log=logs.append, wait=0, interval=1)
            c.hub._call = out = Outage(c.hub._call, 9, hits, how)
            c.stop = Sim(clock, lambda sim: not c.journal.pending and not out.left and sim.set())
            guard = threading.Timer(15, c.stop.set)
            guard.start()
            try:
                c.run()
            except Exception as x:
                ended.append(repr(x))
            guard.cancel()
        finally:
            botdle.time = real
        said = [m for m in st.messages if m.get("event") == e]
        check(f"starting, {what}: the bot goes on", not ended and out.left == 0 and not c.journal.pending, f"{ended} {logs}")
        check(f"starting, {what}: the message is handled and answered once", handled == [e] and len(said) == 1 and st.events[e]["state"] == "replied",
              f"{handled} {said} {st.events[e]['state']}")
        check(f"starting, {what}: it waits longer each time, and says so", c.stop.waits[:2] == [1, 2] and any("後重試" in x for x in logs), f"{c.stop.waits} {logs}")
        srv.shutdown()

    # What must still end it, and what must not be waited for.
    st, srv, url = hub(sync=True)
    e = st.post_human("@echo left over")
    def left(profile, **kw):
        c = botdle.Connector(url, st.token, profile, botdle.echo_handler, log=lambda m: None, wait=0, **kw)
        c.register()
        if not c.journal.pending:
            c.journal.receive({"event_id": e, "message": {"id": "m", "body": "@echo left over", "sender": {"kind": "human"}}, "channel": {"id": GENERAL, "name": "general"}})
        c.stop = Sim(Clock(), lambda sim: len(sim.waits) >= 3 and sim.set())
        return c
    def run(c, how):
        def answer(method, path, body=None, query=None, apikey=None, real=c.hub._call):
            if path.endswith("/status"):
                raise how
            return real(method, path, body, query, apikey)
        c.hub._call = answer
        try:
            c.run()
        except botdle.HubError as x:
            return type(x).__name__, x.status, c.stop.waits, len(c.journal.pending)
        return "ended", None, c.stop.waits, len(c.journal.pending)
    down = botdle.HubError(503, "http_error", "Service Unavailable")
    got = run(left("start-401"), botdle.Revoked(401, "unauthorized", "revoked"))
    check("starting, the credential is revoked: it ends at once", got == ("Revoked", 401, [], 1), str(got))
    got = run(left("start-once", once=True), down)
    check("--once doesn't wait: the next scheduled run goes on, with the message kept", got == ("HubError", 503, [], 1), str(got))
    got = run(left("start-stop"), down)
    check("stopped while it waits: a normal end, with the message kept", got == ("ended", None, [1, 2, 4], 1), str(got))
    srv.shutdown()


def staying(url, st, profile, handler, calls, until):
    """A bot that goes on (`run`), with a clock that doesn't wait. `calls(real)` stands in for Hub._call."""
    clock, logs, ended = Clock(), [], None
    clock.sleep = lambda s: None
    real, botdle.time = botdle.time, clock
    try:
        c = botdle.Connector(url, st.token, profile, handler, log=logs.append, wait=0, interval=1)
        c.hub._call = calls(c.hub._call)
        c.stop = Sim(clock, lambda sim: until(c) and sim.set())
        guard = threading.Timer(20, c.stop.set)
        guard.start()
        try:
            c.run()
        except Exception as x:
            ended = x
        guard.cancel()
    finally:
        botdle.time = real
    return c, logs, ended


def broken_for_one(check):
    """The hub fails over one message every time, and works otherwise: the ones after it must not wait."""
    fault = botdle.HubError(500, "internal_error", "internal error")
    note = TMP / "note.txt"
    note.write_text("hello")

    def handler(ev, ctx):
        if "first" in ev.text and "task" in ev.text:
            ctx.task("other", "do it")
        if "first" in ev.text and "file" in ev.text:
            ctx.attach(str(note))
        return "done"
    cases = [("its first report", "", lambda path, b, first: path == f"/v1/events/{first}/status" and b.get("state") != "failed", "failed"),
             ("every report", "", lambda path, b, first: path == f"/v1/events/{first}/status", None),
             ("the ACK", "", lambda path, b, first: path == "/v1/events/ack" and first in b["event_ids"], "replied"),
             ("the reply", "", lambda path, b, first: path == "/v1/messages" and b.get("reply_to_event_id") == first, "failed"),
             ("a task", "task", lambda path, b, first: b.get("type") == "task_request", "replied"),
             ("a file", "file", lambda path, b, first: path == "/v1/attachments", "replied")]
    for i, (what, words, hits, state) in enumerate(cases):
        for sync in (True, False):
            st, srv, url = hub(sync=sync)
            first, second = st.post_human(f"@echo first {words}"), st.post_human("@echo second")

            def calls(real):
                def call(method, path, body=None, query=None, apikey=None):
                    if hits(path, body or {}, first):
                        raise fault
                    return real(method, path, body, query, apikey)
                return call
            c, logs, ended = staying(url, st, f"one{i}{sync}", handler, calls, lambda c: st.events[second]["state"] == "replied" and not c.journal.pending)
            name = f"the hub fails over {what} each time{'' if sync else ', without the RPC'}"
            check(f"{name}: the next message is answered, and the bot goes on", ended is None and st.events[second]["state"] == "replied" and not c.journal.pending,
                  f"{ended!r} {c.stop.waits[:20]} {logs[-4:]}")
            check(f"{name}: it was tried for a minute first", sync and what == "the ACK" or c.stop.waits[:6] == [1, 2, 4, 8, 16, 32], str(c.stop.waits[:9]))
            if state:
                check(f"{name}: and the message ends as {state}", st.events[first]["state"] == state, st.events[first]["state"])
            said = " ".join(m["body"] for m in st.messages if m.get("event") == first)
            if words:
                check(f"{name}: the channel is told what is missing", ("沒有交給" if words == "task" else "hub 存不進去") in said, said)
            srv.shutdown()

    # The same error from a hub that takes nothing at all, as with its database down: that is not about the message.
    for n in (24, 25, 26):      # it can come back between any two calls
        st, srv, url = hub(sync=False)
        only, left, handled = st.post_human("@echo hi"), [n], []

        def calls(real):
            def call(method, path, body=None, query=None, apikey=None):
                if method == "POST" and path != "/v1/register" and left[0]:
                    left[0] -= 1
                    raise fault
                return real(method, path, body, query, apikey)
            return call
        c, logs, ended = staying(url, st, f"all{n}", lambda ev, ctx: handled.append(ev.id) or "done", calls, lambda c: not c.journal.pending and not left[0])
        check(f"a hub that fails over everything {n} times is waited for, and the message is answered once",
              ended is None and handled == [only] and st.events[only]["state"] == "replied" and len(st.messages) == 1, f"{ended!r} {handled} {logs[-3:]}")
        srv.shutdown()

    st, srv, url = hub(sync=False)
    eid, bodies = st.post_human("@echo hi"), []

    def calls(real):
        def call(method, path, body=None, query=None, apikey=None):
            if path == "/v1/messages":
                bodies.append(body["body"])
            return real(method, path, body, query, apikey)
        return call
    staying(url, st, "long", lambda ev, ctx: ctx.task("other", "x" * 40000) or "done", calls, lambda c: not c.journal.pending)
    check("a task over the limit is cut, with the name in front of it counted", [len(b) for b in bodies[1:2]] == [32000] and bodies[1].startswith("@other x"), str([len(b) for b in bodies]))
    srv.shutdown()

    # A gateway that fails is waited for, however long: for an upload and for a task as well.
    for words, hits in (("task", lambda path, b: b.get("type") == "task_request"), ("file", lambda path, b: path == "/v1/attachments")):
        st, srv, url = hub(sync=True)
        eid, box = st.post_human(f"@echo first {words}"), []

        def calls(real):
            box.append(Outage(real, 40, hits))
            return box[0]
        c, logs, ended = staying(url, st, f"gate-{words}", handler, calls, lambda c: not c.journal.pending and not box[0].left)
        sent = [m for m in st.messages if m.get("event") == eid]
        check(f"503 for a {words}: tried until it is through, and nothing is left out or sent twice", ended is None and not box[0].left
              and st.events[eid]["state"] == "replied" and len(sent) == (2 if words == "task" else 1) and "沒有" not in " ".join(m["body"] for m in sent), f"{ended!r} {sent} {logs[-3:]}")
        srv.shutdown()


def no_network(check):
    """What a broken line looks like when it isn't a ConnectionError."""
    for i, how in enumerate((ssl.SSLEOFError(8, "EOF occurred in violation of protocol"), ssl.SSLError(1, "bad record mac"),
                             OSError(errno.EHOSTUNREACH, "No route to host"), OSError(errno.ENETDOWN, "Network is down"))):
        st, srv, url = hub(sync=True)
        eid, left = st.post_human("@echo hi"), [12]

        class Opener:
            def __init__(self, real):
                self.real = real

            def open(self, req, timeout=None):
                if left[0] and req.full_url.endswith("/status"):
                    left[0] -= 1
                    raise how
                return self.real.open(req, timeout=timeout)

        def calls(real):
            real.__self__._opener = Opener(real.__self__._opener)
            return real
        c, logs, ended = staying(url, st, f"line{i}", botdle.echo_handler, calls, lambda c: not c.journal.pending and not left[0])
        check(f"{type(how).__name__} {how.args[1]}: waited for, and answered once", ended is None and not left[0] and st.events[eid]["state"] == "replied"
              and len(st.messages) == 1, f"{ended!r} {logs[-3:]}")
        h = botdle.Hub(url)
        h._opener = type("O", (), {"open": lambda self, req, timeout=None: (_ for _ in ()).throw(how)})()
        try:
            h.call("GET", "/v1/events", retries=1)
            seen = None
        except Exception as e:
            seen = e
        check(f"{type(how).__name__} {how.args[1]}: an update is not taken back for it", seen is not None and botdle.AutoUpdate.away(seen), repr(seen))
        srv.shutdown()
    check("a file here that can't be written is no trouble of the hub", not botdle.AutoUpdate.away(OSError(errno.ENOSPC, "No space left on device")))


def listening(check):
    """`botdle listen`: the wait of an agent that is one running session."""
    st, srv, url = hub(sync=True)
    clock, logs = Clock(), []
    real, botdle.time = botdle.time, clock
    try:
        def make(each):
            c = botdle.Connector(url, st.token, "listen", botdle.echo_handler, log=logs.append, wait=0)
            c.stop = Sim(clock, lambda sim: each(c, sim))
            return c
        c = make(lambda c, sim: None)
        c.register()
        st.edge_calls.clear()
        got = c.listen(1800)
        w = [round(x, 1) for x in c.stop.waits]
        check("listen: 30 quiet minutes are no Edge call, every 15 s and later every 60 s",
              got == [] and st.edge_calls == [] and w[:40] == [15] * 40 and 60 in w and max(w) == 60 and 1799 < sum(w) < 1802, f"{st.edge_calls} {w}")
        seen = {}

        def post(c, sim):
            if len(sim.waits) == 2:
                seen["id"] = st.post_human("@echo hi", attachments=[st.put_file("note.txt", b"hello", "text/plain")])
        got = make(post).listen(600)
        a = got[0]["message"]["attachments"][0] if got else {}
        check("listen: a message ends the wait, with links to its files",
              [e["event_id"] for e in got] == [seen["id"]] and str(a.get("url")).startswith("http"), str(got))
        st.events[seen["id"]]["state"] = "replied"
        st.poll_errors = [LIMIT, GATEWAY_401]
        c = make(lambda c, sim: len(sim.waits) == 3 and st.post_human("@echo again"))
        got = c.listen(600)
        check("listen: no free unit waits a minute; a refused key goes on through Edge",
              len(got) == 1 and c.stop.waits[0] >= 60, f"{c.stop.waits} {logs}")
        st.events[got[0]["event_id"]]["state"] = "replied"
        st.poll_errors = [BROKEN] * 50
        c = make(lambda c, sim: None)
        got = c.listen(20)
        check("listen: with a hub that fails it still ends on time", got == [] and sum(c.stop.waits) <= 20.1, str(c.stop.waits))
        # The key is cached, so the first call is the RPC: broken, it ends the
        # command, which an agent or a schedule waits for.
        st.rpc_error, ends = BROKEN, []
        for kw, go in (({"once": True}, lambda c: c.run()), ({}, lambda c: c.listen(600))):
            c = botdle.Connector(url, st.token, "listen", botdle.echo_handler, log=logs.append, wait=0, **kw)
            c.stop = Sim(clock, lambda sim: len(sim.waits) >= 5 and sim.set())
            try:
                go(c)
                ends.append("no error")
            except botdle.HubError as e:
                ends.append((e.status, c.stop.waits))
        check("--once and listen: a hub that fails at the start ends them, with its error", ends == [(500, [])] * 2, str(ends))
    finally:
        botdle.time = real
    srv.shutdown()


if __name__ == "__main__":
    sys.exit(main())
