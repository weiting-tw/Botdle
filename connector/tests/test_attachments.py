"""Offline tests for files in the connector (connector/botdle.py
against tests/mock_hub.py).

    python3 connector/tests/test_attachments.py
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
from mock_hub import GENERAL, State, serve  # noqa: E402

BOT = HERE.parent / "botdle.py"
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 60
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x01" * 200


def until(cond, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


# The --command bot: reports what it got in $BOTDLE_ATTACHMENTS and writes
# files to $BOTDLE_OUTBOX (some the hub takes, some it doesn't).
COMMAND = r'''
import json, os, pathlib, sys
items = json.loads(os.environ["BOTDLE_ATTACHMENTS"])
for it in items:
    p = pathlib.Path(it["path"])
    print(json.dumps({"name": it["name"], "mime": it["mime"], "size": it["size"], "recent": it["recent"],
                      "from": it["from"], "path": str(p), "bytes": p.stat().st_size}, ensure_ascii=False))
out = pathlib.Path(os.environ["BOTDLE_OUTBOX"])
print(f"count:{len(items)}")
if "with-files" in sys.stdin.read():
    (out / "review.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x07" * 30)
    (out / "report.pdf").write_bytes(b"%PDF-1.4")
    (out / "notes.md").write_text("# hi")
    (out / "data.xyz").write_bytes(b"\x00\x01")
    (out / "setup.exe").write_bytes(b"MZ")
    (out / "empty.txt").write_bytes(b"")
    with open(out / "huge.zip", "wb") as f:
        f.truncate((25 << 20) + 1)
'''

HANDLER = r'''
import os, tempfile
def handle(ev, ctx):
    got = ctx.download_attachments()
    p = os.path.join(ctx.tempdir(), "shot.webp")
    open(p, "wb").write(b"RIFF0000WEBP" + b"\x02" * 20)
    ctx.attach(p)
    return None
'''


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra else ""))

    # --- parsing, no hub
    raw = {"event_id": 7, "attempt": 1, "channel": dict(GENERAL, bots=[], hop_limit=10), "session_id": None,
           "recent": [{"body": "首頁截圖", "sender": {"kind": "agent", "agent_handle": "shot"},
                       "attachments": [{"path": "w/c/u-a.png", "name": "首頁.png", "mime": "image/png", "size": 5, "url": "http://x/a"}]}],
           "message": {"id": "m1", "body": "", "hop": 0, "sender": {"kind": "human", "display_name": "owner"},
                       "attachments": [{"path": "w/c/u-b.mp4", "name": "../../錄影.mp4", "mime": "video/mp4", "size": 9, "url": "http://x/b"}]}}
    ev = botdle.Event(raw)
    check("event.attachments parsed", len(ev.attachments) == 1 and ev.attachments[0].mime == "video/mp4"
          and ev.attachments[0].size == 9 and ev.attachments[0].url == "http://x/b", ev.attachments)
    check("event.recent_attachments carry the sender", len(ev.recent_attachments) == 1
          and ev.recent_attachments[0].recent and ev.recent_attachments[0].sender.get("agent_handle") == "shot")
    check("a name with folders becomes a plain file name", ev.attachments[0].safe_name == "錄影.mp4", ev.attachments[0].safe_name)
    ctx_text = botdle.channel_context(ev, first_turn=False)
    check("channel context names the files on missed messages", "[附件：首頁.png（image/png）]" in ctx_text, ctx_text)
    check("Hermes prompt names the message's files", "[附件：../../錄影.mp4（video/mp4）]" in botdle.hermes_prompt(ev, False))
    check("an event without attachments still parses", botdle.Event(dict(raw, recent=[], message=dict(raw["message"], attachments=None))).attachments == [])

    # --- the connector against the mock hub
    # Short lease: a long-poll still open when a connector is killed may lease
    # the next event to the dead connection; it comes back after the lease.
    st = State(lease=2)
    srv, url = serve(st)
    tmp = tempfile.mkdtemp()
    env = dict(os.environ, BOTDLE_CONFIG_DIR=f"{tmp}/cfg", BOTDLE_STATE_DIR=f"{tmp}/state", TMPDIR=f"{tmp}/t")
    os.makedirs(f"{tmp}/t")
    r = subprocess.run([sys.executable, "-I", str(BOT), "pair", "--profile", "t", "--name", "Cmd", "--hub", url],
                       env=env, capture_output=True, text=True, timeout=20)
    check("pair", r.returncode == 0, r.stdout[-200:])
    Path(tmp, "cmd.py").write_text(COMMAND)
    p = subprocess.Popen([sys.executable, "-I", str(BOT), "run", "--profile", "t", "--wait", "1",
                          "--command", f"{sys.executable} {tmp}/cmd.py"],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    shot = st.put_file("首頁.png", PNG, "image/png")
    clip = st.put_file("demo.mp4", MP4, "video/mp4")
    evil = st.put_file("../../evil.png", PNG, "image/png")
    old = st.put_file("old.png", PNG, "image/png")
    doc = st.put_file("合約.pdf", b"%PDF-1.7" + b"x" * 90, "application/pdf")
    recent = [{"body": "上一則", "sender": {"kind": "agent", "agent_handle": "shot"}, "attachments": [st.signed(old)]}]
    e1 = st.post_human("@cmd with-files 看這些", attachments=[shot, clip, evil, doc], extra={"recent": recent})
    check("command bot replies", until(lambda: st.events[e1]["state"] == "replied"))
    reply = next((m for m in st.messages if m["event"] == e1), {"body": "", "attachments": []})
    lines = [json.loads(x) for x in reply["body"].splitlines() if x.startswith("{")]
    check("BOTDLE_ATTACHMENTS lists the message's files, then the missed message's",
          [x["name"] for x in lines] == ["首頁.png", "demo.mp4", "../../evil.png", "合約.pdf", "old.png"], [x["name"] for x in lines])
    check("each file is on disk with its full size", all(x["bytes"] == x["size"] for x in lines), lines)
    check("recent and from are set", [x["recent"] for x in lines] == [False, False, False, False, True]
          and lines[0]["from"] == "owner" and lines[4]["from"] == "@shot（bot）", lines)
    tmpdir = Path(tmp, "t").resolve()
    check("files land in a private temp folder, names without folders",
          all(Path(x["path"]).resolve().is_relative_to(tmpdir) for x in lines)
          and Path(lines[2]["path"]).name == "03-evil.png", [x["path"] for x in lines])
    check("the temp folder is removed after the event", lines and until(lambda: not Path(lines[0]["path"]).parent.exists()))
    check("downloads carry no hub credential", st.file_gets and all(a is None for _, a in st.file_gets), st.file_gets)
    att = reply.get("attachments") or []
    check("files in $BOTDLE_OUTBOX go with the reply, uploaded as the type the hub picked",
          [(a["name"], a["mime"], st.files[a["path"]][1]) for a in att]
          == [("data.xyz",) + ("application/octet-stream",) * 2, ("notes.md",) + ("text/plain",) * 2,
              ("report.pdf",) + ("application/pdf",) * 2, ("review.png",) + ("image/png",) * 2]
          and st.files[att[3]["path"]][0].startswith(b"\x89PNG"), att)
    check("files the hub won't take are named in the reply with the reason",
          "沒有附上：empty.txt（空的檔案）、huge.zip（超過 25 MB）、setup.exe（不能傳程式或安裝檔）" in reply["body"], reply["body"][-160:])

    # an expired link (event resumed after a restart) is signed again once
    late = st.put_file("late.png", PNG, "image/png")
    st.expired.add(late["path"])
    e2 = st.post_human("@cmd 過期的連結", attachments=[late])
    check("expired link: replied", until(lambda: st.events[e2]["state"] == "replied"))
    body2 = next((m["body"] for m in st.messages if m["event"] == e2), "")
    check("expired link: signed again and downloaded", st.resigned == 1 and '"late.png"' in body2, (st.resigned, body2))

    # a download bigger than its stated size is dropped
    big = st.put_file("big.png", PNG, "image/png")
    st.padded.add(big["path"])
    e3 = st.post_human("@cmd 太大", attachments=[big])
    check("oversized download: still replied", until(lambda: st.events[e3]["state"] == "replied"))
    body3 = next((m["body"] for m in st.messages if m["event"] == e3), "")
    check("oversized download: left out", "count:0" in body3 and '"big.png"' not in body3, body3)
    p.kill()
    p.wait()

    # --- a Python handler that replies with only a file
    Path(tmp, "filebot.py").write_text(HANDLER)
    p = subprocess.Popen([sys.executable, str(BOT), "run", "--profile", "t", "--wait", "1", "--handler", "filebot:handle"],
                         env=dict(env, PYTHONPATH=tmp), cwd=tmp, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    e4 = st.post_human("@cmd 給我一張圖", attachments=[st.put_file("in.gif", PNG, "image/gif")])
    check("handler: replied", until(lambda: st.events[e4]["state"] == "replied"))
    m4 = next((m for m in st.messages if m["event"] == e4), {})
    check("handler: ctx.attach sends a file with no text", m4.get("body") == ""
          and [a["mime"] for a in m4.get("attachments") or []] == ["image/webp"], m4)
    p.kill()
    p.wait()

    srv.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
