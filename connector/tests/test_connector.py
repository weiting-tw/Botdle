"""Offline tests for connector/botdle.py against tests/mock_hub.py.

    python3 connector/tests/test_connector.py
"""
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

BOT = str(HERE.parent / "botdle.py")


def run_bot(env, *args, wait=True, timeout=20):
    cmd = [sys.executable, "-I", BOT, *args]
    if wait:
        return subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=timeout)
    return subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def until(cond, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def rebind_tests(check):
    """Binding the same profile again: the hub makes a new connector, whose
    events are numbered from 1 again."""
    import json
    for how in ("connect", "pair"):
        st = State()
        srv, url = serve(st)
        tmp = Path(tempfile.mkdtemp())
        env = dict(os.environ, BOTDLE_CONFIG_DIR=str(tmp / "cfg"), BOTDLE_STATE_DIR=str(tmp / "state"))
        state = tmp / "state" / "echo.state.json"

        def bind():
            if how == "pair":
                return run_bot(env, "pair", "--profile", "echo", "--name", "Echo", "--echo", "--hub", url)
            code = f"bdd_c{len(st.pairings)}"
            st.pairings[code] = {"status": "approved"}
            return run_bot(env, "connect", code, "--hub", url)

        def once():
            return run_bot(env, "run", "--profile", "echo", "--echo", "--once")

        def edit(**kw):
            j = {k: v for k, v in {**json.loads(state.read_text()), **kw}.items() if v is not None}
            state.write_text(json.dumps(j))

        def unfinished(text):
            """An event taken and ACKed by a run that was then killed."""
            i = st.post_human(text)
            st.events[i]["state"] = "processing"
            edit(pending={str(i): {"event_id": i, "channel": {"id": "c", "name": "general"}, "message": {"id": f"m{i}", "body": text}}})
            return i

        def replies(*ids):
            return [sum(m["event"] == i for m in st.messages) for i in ids]

        bind()
        old = [st.post_human(f"@echo {n}") for n in range(3)]
        once()
        j = json.loads(state.read_text())
        check(f"{how}: the first binding answers and moves its cursor", replies(*old) == [1, 1, 1] and j["cursor"] == 3, str(j["cursor"]))
        once()
        check(f"{how}: a restart on the same connection keeps the cursor", json.loads(state.read_text())["cursor"] == 3)

        st.revoked = True
        bind()
        first = st.post_human("@echo first after binding again")
        r = once()
        check(f"{how}: after binding again the first mention is answered", replies(first) == [1], (r.stdout + r.stderr)[-300:])
        check(f"{how}: and the old ones are not answered again", replies(*old) == [1, 1, 1], str(st.messages))

        # One event was still being worked on when the connection was revoked.
        cut = unfinished("@echo cut off")
        st.revoked = True
        bind()
        second = st.post_human("@echo after a cut-off one")
        r = once()
        check(f"{how}: an unfinished event of the old connection doesn't stop the new one",
              r.returncode == 0 and replies(cut, second) == [0, 1], (r.stdout + r.stderr)[-300:])
        j = json.loads(state.read_text())
        check(f"{how}: it is dropped, and finished events stay known", not j["pending"] and set(old) <= set(j["done"]), str(j))

        # Bound again with a version that kept the old cursor: stuck, but online.
        missed = [st.post_human(f"@echo missed {n}") for n in range(2)]
        edit(connector_id=None, cursor=25)
        once()
        check(f"{how}: a bot already stuck on an old cursor gets its missed messages after updating",
              replies(*missed) == [1, 1] and replies(*old, first, second) == [1] * 5, str(st.messages))

        # The update restarted the old version in the middle of a message.
        mid = unfinished("@echo in the middle")
        edit(connector_id=None)
        once()
        check(f"{how}: a message cut off by the update itself is still answered, once", replies(mid) == [1], str(st.messages))
        srv.shutdown()


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra else ""))

    st = State(lease=2)
    srv, url = serve(st)
    tmp = tempfile.mkdtemp()
    env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{tmp}/cfg", BOTDLE_STATE_DIR=f"{tmp}/state")

    r = run_bot(env, "pair", "--profile", "t", "--name", "Echo Bot", "--echo", "--hub", url)
    check("pair stores a credential", r.returncode == 0 and (Path(tmp) / "cfg" / "t.json").exists(), r.stdout[-200:])
    mode = oct((Path(tmp) / "cfg" / "t.json").stat().st_mode & 0o777)
    check("credential file is 600", mode == "0o600", mode)

    # 1. normal loop
    p = run_bot(env, "run", "--profile", "t", "--wait", "1", wait=False)
    e1 = st.post_human("@echo hello")
    check("echo replies", until(lambda: st.events[e1]["state"] == "replied"))
    states = [s for i, s in st.log if i == e1]
    check("state chain dispatched>delivered>accepted>processing>replied",
          states == ["dispatched", "delivered", "accepted", "processing", "replied"], ">".join(states))
    check("reply contains the text", "hello" in st.messages[0]["body"])

    # 2. crash after ACK, before reply -> restart resumes, no duplicate
    p.kill(); p.wait()
    hook = Path(tmp) / "slowbot.py"
    hook.write_text("import time\n"
                    "def handle(ev, ctx):\n"
                    "    time.sleep(3)\n"
                    "    return 'slow: ' + ev.text\n")
    env2 = dict(env, PYTHONPATH=tmp)
    p = subprocess.Popen([sys.executable, BOT, "run", "--profile", "t", "--wait", "1", "--handler", "slowbot:handle"],
                         env=env2, cwd=tmp, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    e2 = st.post_human("@echo second")
    until(lambda: st.events[e2]["state"] == "processing")
    p.kill(); p.wait()
    check("killed mid-processing (no reply yet)", st.events[e2]["state"] == "processing")
    n_before = len(st.messages)
    p = run_bot(env, "run", "--profile", "t", "--wait", "1", "--echo", wait=False)
    check("restart resumes the unfinished event", until(lambda: st.events[e2]["state"] == "replied"))
    check("exactly one reply for that event", sum(1 for m in st.messages if m["event"] == e2) == 1)

    # 3. same reply sent twice (e.g. crash after posting, before journaling) -> deduplicated by the hub
    p.kill(); p.wait()
    import json
    sp = Path(tmp) / "state" / "t.state.json"
    j = json.loads(sp.read_text())
    j["done"] = [i for i in j["done"] if i != e2]  # not there when the kill came before the write
    j["pending"][str(e2)] = {"event_id": e2, "attempt": 1, "channel": {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"},
                             "session_id": None, "message": {"id": f"m{e2}", "body": "@echo second", "hop": 0, "sender": {"kind": "human"}}}
    sp.write_text(json.dumps(j))
    n_before = len(st.messages)
    replies = lambda: sum(1 for method, route, b in st.edge_calls if (method, route) == ("POST", "/v1/messages") and b.get("reply_to_event_id") == e2)
    sent = replies()
    p = run_bot(env, "run", "--profile", "t", "--wait", "1", "--echo", wait=False)
    check("the same reply is sent once more", until(lambda: replies() > sent))
    time.sleep(2)
    check("replay after reply posts nothing new", len(st.messages) == n_before)

    # 4. crash before ACK -> lease expires -> redelivered
    p.kill(); p.wait()
    with st.lock:
        st.seq += 1
        e3 = st.next_id
        st.next_id += 1
        st.events[e3] = {"id": e3, "seq": st.seq, "state": "dispatched", "attempt": 1,
                         "leased_until": time.time() + 1, "body": "@echo leased"}  # taken by a dead connector
    p = run_bot(env, "run", "--profile", "t", "--wait", "1", "--echo", wait=False)
    check("lease expiry -> redelivered and replied", until(lambda: st.events[e3]["state"] == "replied", 8),
          f"attempt={st.events[e3]['attempt']}")

    # 5. revoke -> connector stops with exit code 3
    st.revoked = True
    try:
        rc = p.wait(timeout=8)
    except subprocess.TimeoutExpired:
        p.kill(); rc = None
    check("revoked credential stops the connector (exit 3)", rc == 3, f"rc={rc}")

    srv.shutdown()
    rebind_tests(check)
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
