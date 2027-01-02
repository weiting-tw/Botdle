"""Why the hub said no, as a code (`reason`, supabase/functions/api/reasons.ts), on a local Supabase stack:

- everything that SQL can answer the api with has a code. The sentences are read from the functions in the database, so a
  new one without a code fails here, too;
- over HTTP the code comes next to `error` and `message`, and those, the status and the other fields are what they were.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_reasons.py

Needs Node 24 (it runs reasons.ts). Leaves its throwaway users in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

from http_connect_and_revoke import API, BASE, KEY, call, check, results

ROOT = Path(__file__).resolve().parents[2]
FUNCTIONS = ROOT / "supabase" / "functions"
PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))
# What sqlError() in api/index.ts hands on; any other error is "internal error".
HANDED_ON = {"28000", "42501", "P0002", "22023", "23514", "22003", "55000", "54000"}
# An errcode can be written by its name, too. One that is not here fails the test: add it, with its SQLSTATE.
NAMES = {"invalid_authorization_specification": "28000", "insufficient_privilege": "42501", "no_data_found": "P0002", "invalid_parameter_value": "22023",
         "check_violation": "23514", "numeric_value_out_of_range": "22003", "object_not_in_prerequisite_state": "55000", "program_limit_exceeded": "54000",
         "unique_violation": "23505"}
# Not through the api: connectors ask it themselves, the second is for whoever runs the hub, by hand, and the third is the
# page's own. hub_edit_message only writes to the table of that name.
NOT_BY_API = {"connector_sync", "files_move_check", "message_versions"}
LITERAL = r"'((?:[^']|'')*)'"


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def literals(text):
    return [x.replace("''", "'") for x in re.findall(LITERAL, text)]


def sentences():
    """(SQLSTATE, sentence) of everything that is raised in a function the api calls, in those they call, and in triggers."""
    bodies = {}
    for f in json.loads(sql("select json_agg(json_build_array(p.proname, p.prosrc, p.prorettype = 'trigger'::regtype)) from pg_proc p "
                            "join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')")):
        bodies.setdefault(f[0], []).append(f[1:])
    sources = [p.read_text() for d in ("api", "_shared") for p in (FUNCTIONS / d).glob("*.ts") if not p.name.endswith("_test.ts")]
    words = {w for s in sources for w in re.findall(r"\b[a-z0-9]+_\w+\b", s)}
    todo = [n for n, fs in bodies.items() if n in words or any(t for _, t in fs)
            or any(n.startswith(w) for w in words if w.endswith("_") and w.startswith("hub_"))]
    plan_blocks = re.findall(r"(?:then|else) '(\w+)'", bodies["plan_blocks"][0][0])  # why a plan pauses a bot
    check("the reasons of a plan are found", len(plan_blocks) >= 4, plan_blocks)
    seen = set(NOT_BY_API)
    out = set()
    while todo:
        name = todo.pop()
        if name in seen or name not in bodies:
            continue
        seen.add(name)
        for body, _ in bodies[name]:
            todo += set(re.findall(r"\b[a-z_0-9]+(?=\s*\()", body))
            out |= {(state, text) for state, text in re.findall(r"hub_pair_error\(\d+, '(\w+)', " + LITERAL, body)}
            for args in re.findall(r"raise\s+exception\s+((?:'(?:[^']|'')*'|[^';])*);", body, re.I):
                state = re.search(r"errcode\s*=\s*'?(\w+)", args, re.I)
                state, args = state[1] if state else "P0001", re.split(r"\susing\s+errcode", args, flags=re.I)[0]
                if state == "p_errcode":  # channel_not_archived(): whoever calls it says which
                    state = "55000"
                if not re.fullmatch(r"[0-9A-Z]{5}", state):
                    check(f"the errcode {state} of {name} is known", state.lower() in NAMES)
                    state = NAMES.get(state.lower())
                if state not in HANDED_ON:
                    continue
                form, rest = re.match(LITERAL, args)[1].replace("''", "'"), args[re.match(LITERAL, args).end():]
                if form == "%":  # the sentence comes from elsewhere: words in the arguments, and in a function named there
                    called = re.findall(r"private\.(\w+)\(", rest) + (["connector_too_old"] if rest.strip(" ,\n") == "old" else [])
                    told = [x for x in literals(rest) if " " in x]
                    told = [x.replace("%s", why) for x in told for why in (plan_blocks if "(%s)" in x else [""])]
                    told += [x for f in called for b, _ in bodies[f] for x in literals(b) if re.match(r"\w+: ", x)]
                    check(f"the sentences of {name} are found", told, args)
                    out |= {(state, x) for x in told}
                elif form == "%: %":
                    out |= {(state, f"{k}: {v}") for k, v in re.findall(r"when\s+'(\w+)'\s+then\s+" + LITERAL, rest)}
                    # And every code of private.task_claim_block() with the words for the rest: a new one is not in the list above.
                    out |= {(state, f"{k}: {v}") for k in re.findall(r"return '(\w+)'", " ".join(b for b, _ in bodies["task_claim_block"])) for v in re.findall(r"else\s+" + LITERAL, rest)}
                elif form.startswith("%: this bot can't be given"):
                    out |= {(state, form.replace("%", why, 1)) for why in sql("select unnest(enum_range(null::public.reason_code))").split()}
                elif form.startswith("% must have 1 to"):
                    out |= {(state, form.replace("%", what, 1).replace("%", "80")) for what in ("the name", "the title")}
                else:
                    out.add((state, form.replace("%%", "%").replace("%", "7")))
    return out


def reasons(texts):
    """What reasons.ts makes of each sentence: None without a code."""
    run = ("const { reasonOf } = await import(process.argv[1]); let all = ''; for await (const x of process.stdin) all += x;"
           "console.log(JSON.stringify(JSON.parse(all).map((x) => reasonOf(x) ?? null)))")
    r = subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", run, (FUNCTIONS / "api" / "reasons.ts").as_uri()],
                       input=json.dumps(texts), capture_output=True, text=True, check=True)
    return json.loads(r.stdout)


def sign_up(name):
    email = f"reasons-{name}-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "reasons-" + os.urandom(6).hex()}, headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    texts = sorted({text for _, text in sentences()})
    got = dict(zip(texts, reasons(texts)))
    check("the sentences were found, those of other functions and the two forms with a code in front as well", len(texts) > 240 and all(any(t.startswith(x) for t in texts) for x in (
        "budget_exceeded: ", "connector_too_old: ", "task_deleted: ", "own_task: ", "code not found", "plan_paused: this bot can't be given", "plan_paused: the bot is paused by its plan (rate)", "channel_archived: ", "7 is append-only")), len(texts))
    check("everything SQL can answer has a code", all(got.values()), [t for t, r in got.items() if not r])
    # Otherwise the code has less to say than the words.
    other = [(t, r) for t, r in got.items() for own in [re.match(r"([a-z][a-z0-9_]*): ", t)] if own and r == "bad_value"]
    check("no sentence that has a code of its own is a bad_value", not other, other)

    owner, _ = sign_up("owner")
    other, _ = sign_up("other")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    st, channels = call("GET", f"{BASE}/rest/v1/channels?workspace_id=eq.{ws}&select=id", None, owner, headers={"apikey": KEY})
    ch, nobody = channels[0]["id"], "00000000-0000-4000-8000-000000000000"
    post = lambda path, body=None, token=owner: call("POST", API + path, {} if body is None else body, token)
    # Status, `error` and `message` as they were before there was a `reason`.
    for name, (status, answer), want, fields in [
        ("nobody is signed in", post("/owner/bootstrap", token=None), (401, "unauthorized", "missing bearer token"), {"reason": "sign_in"}),
        ("a token that is none", post("/owner/bootstrap", token="x"), (401, "unauthorized", "sign in again"), {"reason": "sign_in"}),
        ("a connector's token that is none", post("/v1/heartbeat", token="x"), (401, "unauthorized", "invalid or revoked connector token"), {"reason": "connector_revoked"}),
        ("no such address", post("/owner/nothing"), (404, "not_found", "no route POST /owner/nothing"), {"reason": "no_route"}),
        ("a field that is no id", post("/owner/workspaces/rename", {"workspace_id": "x", "name": "x"}), (400, "bad_request", "workspace_id must be an id"), {"reason": "bad_value"}),
        ("a name that is too long", post("/owner/workspaces/rename", {"workspace_id": ws, "name": "x" * 81}), (400, "bad_request", "a name takes 1 to 80 characters"), {"reason": "name_length"}),
        ("somebody else's workspace", post("/owner/workspaces/rename", {"workspace_id": ws, "name": "x"}, other), (403, "forbidden", "workspace owner required"), {"reason": "owner_only"}),
        ("a bot that is not there", post(f"/owner/agents/{nobody}/delete"), (404, "not_found", "bot not found"), {"reason": "bot_gone"}),
        ("an invite link that is none", post("/owner/workspace-invites/look", {"token": "x"}), (404, "not_found", "join_invalid: no such invite link"), {"reason": "join_invalid"}),
        ("a connect code that is none", post("/owner/pair/lookup", {"user_code": "AAAA-AAAA"}), (404, "not_found", "code not found or expired"), {"reason": "pair_gone"}),
        ("a program", post("/owner/attachments", {"channel_id": ch, "name": "a.exe", "mime": "application/x-msdownload", "size": 5}), (400, "bad_request", None), {"reason": "file_blocked"}),
        ("an empty file", post("/owner/attachments", {"channel_id": ch, "name": "a.txt", "mime": "text/plain", "size": 0}), (400, "bad_request", "size (in bytes) is required"), {"reason": "file_empty"}),
        ("the last channel", post(f"/owner/channels/{ch}/archive", {"archived": True}), (409, "conflict", None), {"reason": "default_channel"}),
        ("a number too large for its column", post("/owner/workspace-invites/create", {"workspace_id": ws, "role": "member", "channel_ids": [ch], "max_uses": 10 ** 12}), (400, "bad_request", None), {"reason": "bad_value"}),
        ("notifications of a channel that is no id", post("/owner/push/mute", {"channel_id": "x", "muted": True}), (400, "bad_request", "push_malformed: channel_id must be an id"), {"reason": "push_malformed"}),
        ("a picture that is none", post(f"/owner/agents/{nobody}/icon", {"image": "AAAA"}), (400, "bad_request", "icon_type: the picture must be a WebP or PNG file"), {"reason": "icon_type"}),
    ]:
        status_, error, message = want
        ok = status == status_ and answer["error"] == error and (message is None or answer["message"] == message)
        check(f"{name}: {status_} {error}, and what it says, as ever", ok, (status, answer))
        check(f"{name}: with the reason, and nothing else", {k: v for k, v in answer.items() if k not in ("error", "message")} == fields, answer)
    st, done = post("/owner/workspaces/rename", {"workspace_id": ws, "name": "Garden"})
    check("an answer that is no refusal has no reason", st == 200 and "reason" not in done, (st, done))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
