"""Offline tests for connector/botdle.py against tests/mock_hub.py.

    python3 connector/tests/test_connector.py
"""
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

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
    j["done"].remove(e2)
    j["pending"][str(e2)] = {"event_id": e2, "attempt": 1, "channel": {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"},
                             "session_id": None, "message": {"id": f"m{e2}", "body": "@echo second", "hop": 0, "sender": {"kind": "human"}}}
    sp.write_text(json.dumps(j))
    n_before = len(st.messages)
    p = run_bot(env, "run", "--profile", "t", "--wait", "1", "--echo", wait=False)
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
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
