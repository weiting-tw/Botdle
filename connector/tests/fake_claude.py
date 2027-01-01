#!/usr/bin/env python3
"""Stand-in for the `claude` CLI (Claude Code) in print mode, with the
contract connector/botdle.py relies on:

    claude -p --output-format json [--resume ID] [...]   (prompt on stdin)

stdout: one JSON object {type, subtype, is_error, result, session_id}.
State lives in $FAKE_CLAUDE_DIR (sessions.json, calls.jsonl). $FAKE_CLAUDE_MODE:
  auth       is_error with "Invalid API key · Please run /login", exit 1
  silent     success with an empty result
  slow       sleep 5 s before answering
  cloud      refuse --restricted for where it runs
  old        refuse the option $FAKE_CLAUDE_UNKNOWN as unknown
  garbage    print something that is not JSON, exit 1
$FAKE_CLAUDE_DENIED names a tool to report as refused (permission_denials).
`--version` answers $FAKE_CLAUDE_VERSION ("slow": not in time), ends with $FAKE_CLAUDE_VERSION_CODE and
is noted in versions.jsonl. calls.jsonl has the names of the telemetry and tracing variables of a turn.
"""
import json
import os
import sys
import uuid
from pathlib import Path

d = Path(os.environ["FAKE_CLAUDE_DIR"])
d.mkdir(parents=True, exist_ok=True)
mode = os.environ.get("FAKE_CLAUDE_MODE", "")
argv = sys.argv[1:]
if argv == ["--version"]:
    with open(d / "versions.jsonl", "a") as f:
        f.write("{}\n")
    version = os.environ.get("FAKE_CLAUDE_VERSION", "2.1.358")
    if version == "slow":
        import time
        time.sleep(30)
    print(f"{version} (Claude Code)")
    sys.exit(int(os.environ.get("FAKE_CLAUDE_VERSION_CODE", "0")))
prompt = sys.stdin.read()
with open(d / "calls.jsonl", "a") as f:
    f.write(json.dumps({"argv": argv, "prompt": prompt, "cwd": os.getcwd(),
                        "channel": os.environ.get("BOTDLE_CHANNEL"),
                        "env": sorted(k for k in os.environ if k.startswith(("OTEL_LOG_", "CLAUDE_CODE_ENABLE_TELEMETRY"))
                                      or "BETA_TRACING" in k)}) + "\n")

assert argv[:3] == ["-p", "--output-format", "json"], argv
resume = argv[argv.index("--resume") + 1] if "--resume" in argv else None


def out(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False))
    sys.exit(code)


if mode == "old" and os.environ["FAKE_CLAUDE_UNKNOWN"] in argv:
    print(f"error: unknown option '{os.environ['FAKE_CLAUDE_UNKNOWN']}'", file=sys.stderr)
    sys.exit(1)
if mode == "cloud":
    print("Error: --restricted cannot be enforced in a cloud, remote-environment or ssh session", file=sys.stderr)
    sys.exit(1)
if mode == "slow":
    import time
    time.sleep(5)
if mode == "garbage":
    print("Something went wrong", file=sys.stderr)
    print("not json")
    sys.exit(1)
if mode == "auth":
    out({"type": "result", "subtype": "success", "is_error": True,
         "result": "Invalid API key · Please run /login", "session_id": str(uuid.uuid4())}, 1)

sp = d / "sessions.json"
sessions = json.loads(sp.read_text()) if sp.exists() else {}
if resume and resume not in sessions:
    print(f"No conversation found with session ID: {resume}", file=sys.stderr)
    sys.exit(1)
sid = resume or str(uuid.uuid4())
turn = sessions.get(sid, 0) + 1
sessions[sid] = turn
sp.write_text(json.dumps(sessions))
denied = os.environ.get("FAKE_CLAUDE_DENIED")
last = prompt.strip().splitlines()[-1] if prompt.strip() else ""
out({"type": "result", "subtype": "success", "is_error": False,
     "result": "" if mode == "silent" else f"claude[{turn}] {last}", "session_id": sid,
     "permission_denials": [{"tool_name": denied, "tool_use_id": "t1", "tool_input": {}}] if denied else []})
