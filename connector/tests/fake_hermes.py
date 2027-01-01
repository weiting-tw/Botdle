#!/usr/bin/env python3
"""Stand-in for the `hermes` CLI with the same quiet one-shot contract that
connector/botdle.py relies on:

    hermes [-p PROFILE] chat -Q [--source TAG] [--resume ID] [...] --query=TEXT

stdout: the reply. stderr: a `session_id: <id>` line. Exit 0 / 1.

State lives in $FAKE_HERMES_DIR (sessions.json, calls.jsonl). $FAKE_HERMES_MODE:
  nosource   reject --source like an older Hermes (argparse exit 2)
  gateway    refuse a source it doesn't know, like the one whose turns run in a gateway (exit 1)
  says       the same, with $FAKE_HERMES_SAYS on stdout and $FAKE_HERMES_WARNS on stderr
  quotes     fail with $FAKE_HERMES_SAYS as the answer
  auth       fail with an API-key error
  compress   on resume, continue under a new session id (like compression)
  silent     complete the turn with no text
  slow       sleep 5 s before answering
  nodelete   `sessions delete ID` fails
  killdelete `sessions delete ID` kills the program that asked for it, and deletes nothing
A prompt with BOTDLE-OUT writes a PDF to the outbox and lists the files it got.
"""
import json
import os
import sys
import uuid
from pathlib import Path

d = Path(os.environ["FAKE_HERMES_DIR"])
d.mkdir(parents=True, exist_ok=True)
mode = os.environ.get("FAKE_HERMES_MODE", "")
argv = sys.argv[1:]
with open(d / "calls.jsonl", "a") as f:
    f.write(json.dumps({"argv": argv, "channel": os.environ.get("BOTDLE_CHANNEL")}) + "\n")

if argv[:1] == ["--version"]:
    print("Hermes Agent v0.0-fake")
    sys.exit(0)
profile = None
if argv[:1] == ["-p"]:
    profile, argv = argv[1], argv[2:]
if argv[:2] == ["sessions", "delete"]:      # asks first, as the real one
    if mode == "killdelete":
        os.kill(os.getppid(), 9)
    if mode in ("nodelete", "killdelete") or sys.stdin.readline().strip() != "y":
        sys.exit(1)
    sp = d / "sessions.json"
    known = json.loads(sp.read_text()) if sp.exists() else {}
    if argv[2] not in known:
        print(f"No session '{argv[2]}'.")
        sys.exit(1)
    del known[argv[2]]
    (d / "sessions.json").write_text(json.dumps(known))
    sys.exit(0)
assert argv[:2] == ["chat", "-Q"], argv
argv = argv[2:]
source = resume = query = None
i = 0
while i < len(argv):
    a = argv[i]
    if a == "--source":
        if mode == "nosource":
            print("usage: hermes chat [-h] ...\nhermes chat: error: unrecognized arguments: --source " + argv[i + 1],
                  file=sys.stderr)
            sys.exit(2)
        if mode == "gateway":
            print(f"Warning: an old setting\nGateway does not support source {argv[i + 1]!r}", file=sys.stderr)
            sys.exit(1)
        if mode == "says":
            print(os.environ.get("FAKE_HERMES_WARNS", ""), end="", file=sys.stderr)
            print(os.environ["FAKE_HERMES_SAYS"])
            sys.exit(1)
        source = argv[i + 1]; i += 2
    elif a == "--resume":
        resume = argv[i + 1]; i += 2
    elif a.startswith("--query="):
        query = a[len("--query="):]; i += 1
    else:
        i += 1
assert query is not None

if mode == "quotes":
    print(os.environ["FAKE_HERMES_SAYS"])
    sys.exit(1)
if mode == "slow":
    import time
    time.sleep(5)
if mode == "auth":
    print("Error: Invalid API key for provider openrouter (401)", file=sys.stderr)
    sys.exit(1)

sp = d / "sessions.json"
sessions = json.loads(sp.read_text()) if sp.exists() else {}
if resume:
    if resume not in sessions:
        print(f"Session not found: {resume}", file=sys.stderr)
        sys.exit(1)
    sid = resume
    if mode == "compress":
        new = "s_" + uuid.uuid4().hex[:8]
        sessions[new] = sessions.pop(resume)
        sid = new
else:
    sid = "local-" + uuid.uuid4().hex * 2 if mode == "gateway" else "s_" + uuid.uuid4().hex[:8]
    sessions[sid] = []
sessions[sid].append(query)
sp.write_text(json.dumps(sessions))

if "BOTDLE-OUT" in query:
    Path(os.environ["BOTDLE_OUTBOX"], "answer.pdf").write_bytes(b"%PDF-1.4 fake")
    for it in json.loads(os.environ["BOTDLE_ATTACHMENTS"]):
        print(it["name"], Path(it["path"]).stat().st_size, it["path"] in query)
if mode != "silent":
    last = query.strip().splitlines()[-1]
    print(f"hermes[{len(sessions[sid])}] {last}")
print(f"\nsession_id: {sid}", file=sys.stderr)
sys.exit(0)
