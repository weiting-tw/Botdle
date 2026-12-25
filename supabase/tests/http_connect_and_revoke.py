"""End-to-end checks over HTTP against a local Supabase stack (`supabase start`,
which serves the `api` and `mcp` functions): a connect code is exchanged once,
concurrent exchanges give one token, and after the owner revokes the bot its
token is refused by the connector API and by the MCP endpoint.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
        python3 supabase/tests/http_connect_and_revoke.py

Signs up a throwaway user (local stacks confirm e-mail automatically) and
leaves it in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

BASE = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54321").rstrip("/")
KEY = os.environ.get("SUPABASE_ANON_KEY", "")
API = BASE + "/functions/v1/api"
MCP = BASE + "/functions/v1/mcp"
results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"))


def call(method, url, body=None, token=None, headers=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method)
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw) if raw else None
        except ValueError:
            return e.code, raw.decode(errors="replace")


def exchange(code):
    return call("POST", API + "/v1/pair/token", {"device_code": code})


def join(owner_token, workspace_id, person_token, person_id, role="member", channel_ids=None):
    """The only way into a workspace: the owner makes an invite link and the person accepts it.
    channel_ids None: every channel the workspace has now."""
    if channel_ids is None:
        st, r = call("GET", f"{BASE}/rest/v1/channels?workspace_id=eq.{workspace_id}&select=id", None, owner_token, headers={"apikey": KEY})
        assert st == 200, (st, r)
        channel_ids = [c["id"] for c in r]
    st, link = call("POST", API + "/owner/workspace-invites/create",
                    {"workspace_id": workspace_id, "role": role, "channel_ids": channel_ids}, owner_token)
    assert st == 200, (st, link)
    st, r = call("POST", API + "/owner/workspace-invites/accept", {"token": link["token"]}, person_token)
    assert st == 200 and r["status"] == "ok", (person_id, st, r)


def main():
    if not KEY:
        print("Set SUPABASE_ANON_KEY (see `supabase status`).")
        return 2
    if not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print(f"Refusing to run against {BASE}: local stacks only.")
        return 2

    email = f"http-check-{int(time.time())}-{os.getpid()}@example.test"
    st, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "http-check-" + os.urandom(6).hex()},
                    headers={"apikey": KEY})
    owner = (auth or {}).get("access_token")
    if st != 200 or not owner:
        print(f"sign-up failed ({st}): {auth}")
        return 2
    st, boot = call("POST", API + "/owner/bootstrap", {}, owner)
    ws = boot["workspace"]["id"]
    st, chans = call("GET", f"{BASE}/rest/v1/channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner,
                     headers={"apikey": KEY})
    gen = chans[0]["id"]

    def new_code(handle):
        st, r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)
        assert st == 200, r
        return r["connect_code"]

    # 1. Exchanged once; the second try is 409 with a message, and the first
    #    token keeps working.
    once = new_code("http-once")
    st1, r1 = exchange(once)
    check("first exchange gives a token", st1 == 200 and r1.get("status") == "ok" and r1.get("token"), r1)
    st2, r2 = exchange(once)
    check("second exchange is 409 with a clear message",
          st2 == 409 and r2.get("error") == "conflict" and "already used" in r2.get("message", ""), (st2, r2))
    tok = r1.get("token")
    st, reg = call("POST", API + "/v1/register", {}, tok)
    check("the first token still works after the second try", st == 200, (st, reg))
    conn = (reg or {}).get("connector", {}).get("id")

    # 2. Many exchanges of one code at once: exactly one token.
    code = new_code("http-race")
    n = 8
    gate = threading.Barrier(n)
    out = []

    def go():
        gate.wait()
        out.append(exchange(code))
    threads = [threading.Thread(target=go) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    codes = sorted(s for s, _ in out)
    check(f"{n} concurrent exchanges: one 200, the rest 409", codes == [200] + [409] * (n - 1), codes)

    # 3. The owner revokes the bot: the connector API and MCP refuse its token.
    mcp_calls = [
        ("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": {"name": "http-check", "version": "1"}}),
        ("tools/list", {}),
        ("tools/call", {"name": "list_channels", "arguments": {}}),
        ("tools/call", {"name": "get_new_messages", "arguments": {}}),
    ]

    def mcp(i, rpc_method, params):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": i + 1, "method": rpc_method, "params": params}, tok,
                     headers={"Accept": "application/json, text/event-stream"})
        return st, r, rpc_method + (" " + params["name"] if rpc_method == "tools/call" else "")
    for i, (rpc_method, params) in enumerate(mcp_calls):
        st, r, label = mcp(i, rpc_method, params)
        check(f"live token: MCP {label} is 200", st == 200 and "error" not in (r or {})
              and not (r or {}).get("result", {}).get("isError"), (st, str(r)[:120]))
    st, rv = call("POST", f"{API}/owner/connectors/{conn}/revoke", {"reason": "http check"}, owner)
    check("owner revokes the connector", st == 200, (st, rv))
    for method, path, body in [
        ("POST", "/v1/register", {}),
        ("POST", "/v1/heartbeat", {}),
        ("GET", "/v1/events?cursor=0&wait=0", None),
        ("POST", "/v1/events/ack", {"event_ids": [1]}),
        ("POST", "/v1/events/1/status", {"state": "accepted"}),
        ("POST", "/v1/messages", {"channel_id": gen, "body": "hi"}),
        ("POST", "/v1/sessions", {"channel_id": gen, "session_id": "s1"}),
        ("POST", "/v1/disconnect", {}),
    ]:
        st, r = call(method, API + path, body, tok)
        check(f"revoked token: connector {method} {path.split('?')[0]} is 401", st == 401, (st, r))
    for i, (rpc_method, params) in enumerate(mcp_calls):
        st, r, label = mcp(i, rpc_method, params)
        check(f"revoked token: MCP {label} is 401", st == 401, (st, str(r)[:120]))
    st2, r2 = exchange(once)
    check("a used code stays used after the revoke", st2 == 409, (st2, r2))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
