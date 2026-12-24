"""End-to-end checks over HTTP against a local Supabase stack (`supabase start`,
which serves the `api` function): guessing pairing codes locks a signed-in
user out. /owner/pair/lookup, /approve and /cancel share one budget of 10 wrong
codes in 10 minutes, after which all three answer 429, right code or not.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable or anon key> \\
        python3 supabase/tests/http_pair_lockout.py

Signs up throwaway users (local stacks confirm e-mail automatically) and
leaves them in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("SUPABASE_URL", "http://127.0.0.1:54321").rstrip("/")
KEY = os.environ.get("SUPABASE_ANON_KEY", "")
API = BASE + "/functions/v1/api"
# The code alphabet has no A, so this is never a real code.
WRONG = "AAAA-AAAA"
NOT_FOUND = {"error": "not_found", "message": "code not found or expired"}
LOCKED = {"error": "rate_limited", "message": "too many wrong codes, wait a few minutes"}
SPENT = {"error": "rate_limited", "message": "too many attempts on this code; start pairing again"}
results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"))


def send(method, url, body=None, token=None, headers=None):
    """(status, raw body bytes)."""
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method)
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def parse(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw.decode(errors="replace")


def call(method, url, body=None, token=None, headers=None):
    st, raw = send(method, url, body, token, headers)
    return st, parse(raw)


def start():
    """A connector asks to pair: (device_code, user_code)."""
    st, r = call("POST", API + "/v1/pair/start", {"name": "http-lockout"})
    if st != 200:
        sys.exit(f"pair/start failed ({st}): {r}")
    return r["device_code"], r["user_code"]


def token_of(device_code):
    return call("POST", API + "/v1/pair/token", {"device_code": device_code})


class User:
    """A new signed-up and bootstrapped person, owner of their own workspace."""

    def __init__(self):
        email = f"http-lockout-{os.urandom(8).hex()}@example.test"
        st, auth = call("POST", BASE + "/auth/v1/signup",
                        {"email": email, "password": "http-check-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        if st != 200 or not auth.get("access_token"):
            sys.exit(f"sign-up failed ({st}): {auth}")
        self.token, self.id = auth["access_token"], auth["user"]["id"]
        st, boot = call("POST", API + "/owner/bootstrap", {}, self.token)
        if st != 200:
            sys.exit(f"bootstrap failed ({st}): {boot}")
        self.ws = boot["workspace"]["id"]
        st, chans = self.rest(f"channels?workspace_id=eq.{self.ws}&name=eq.general&select=id")
        if st != 200 or not chans:
            sys.exit(f"no #general ({st}): {chans}")
        self.channel = chans[0]["id"]

    def rest(self, query):
        return call("GET", f"{BASE}/rest/v1/{query}", None, self.token, headers={"apikey": KEY})

    def pair(self, action, code, handle="http-paired"):
        """POST /owner/pair/<action>: (status, raw body bytes)."""
        body = {"user_code": code}
        if action == "approve":
            body.update(workspace_id=self.ws, handle=handle, channel_ids=[self.channel])
        return send("POST", f"{API}/owner/pair/{action}", body, self.token)

    def miss(self, action="lookup"):
        st, raw = self.pair(action, WRONG)
        return st, parse(raw)

    def lock_out(self):
        for _ in range(10):
            self.miss()

    def check_misses_kept(self, label):
        st, rows = self.rest(f"audit_log?action=eq.pairing.code_miss&actor_user_id=eq.{self.id}&select=id")
        n = len(rows) if st == 200 else None
        check(f"{label}: audit_log keeps exactly 10 misses", n == 10, (st, n if st == 200 else rows))


def wrong_code_shape():
    u = User()
    for action in ("lookup", "approve"):
        st, r = u.miss(action)
        check(f"wrong code: {action} is 404 as before", st == 404 and r == NOT_FOUND, (st, r))
    st, r = u.miss("cancel")
    check("wrong code: cancel is 200 cancelled=false", st == 200 and r == {"cancelled": False}, (st, r))


def lockout():
    u = User()
    device, code = start()
    first = [u.miss() for _ in range(10)]
    check("10 wrong lookups are all 404", all(x == (404, NOT_FOUND) for x in first), [s for s, _ in first])
    st, wrong_raw = u.pair("lookup", WRONG)
    check("11th wrong lookup is 429", st == 429 and parse(wrong_raw) == LOCKED, (st, wrong_raw))
    st, raw = u.pair("lookup", code)
    check("locked out: a right code is 429 with the same bytes", st == 429 and raw == wrong_raw, (st, raw))
    for action in ("approve", "cancel"):
        for label, c in (("wrong", WRONG), ("right", code)):
            st, raw = u.pair(action, c)
            check(f"locked out: {action} of a {label} code is 429", st == 429 and parse(raw) == LOCKED, (st, raw))
    st, raw = User().pair("lookup", code)
    check("the code is still live for another user", st == 200, (st, raw))
    st, r = token_of(device)
    check("the connector still waits for approval", st == 200 and r == {"status": "authorization_pending"}, (st, r))
    u.check_misses_kept("after the lockout")


def shared_budget():
    u = User()
    actions = ["lookup", "approve", "cancel"] * 3 + ["approve"]
    got = [u.miss(a)[0] for a in actions]
    want = [200 if a == "cancel" else 404 for a in actions]
    check("10 misses over lookup, approve and cancel are answered as misses", got == want, got)
    for action in ("lookup", "approve", "cancel"):
        st, r = u.miss(action)
        check(f"shared budget spent: {action} is 429", st == 429 and r == LOCKED, (st, r))
    u.check_misses_kept("mixed routes")


def parallel():
    u = User()
    n = 30
    gate = threading.Barrier(n)
    out = []

    def go(action):
        gate.wait()
        out.append(u.miss(action))
    threads = [threading.Thread(target=go, args=(a,)) for a in ["lookup", "approve", "cancel"] * (n // 3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    got = sorted(s for s, _ in out)
    check(f"{n} parallel wrong codes over the three routes: all but 10 are 429",
          len(got) == n and got.count(429) == n - 10 and set(got) <= {200, 404, 429}, got)
    u.check_misses_kept("parallel")


def new_workspace():
    u = User()
    u.lock_out()
    st, raw = send("DELETE", f"{BASE}/rest/v1/workspaces?id=eq.{u.ws}", None, u.token, {"apikey": KEY})
    st2, rows = u.rest(f"workspaces?id=eq.{u.ws}&select=id")
    check("the owner deletes the workspace", st == 204 and rows == [], (st, raw, st2, rows))
    st, r = u.miss()
    check("still locked out without a workspace", st == 429 and r == LOCKED, (st, r))
    st, boot = call("POST", API + "/owner/bootstrap", {}, u.token)
    check("a new workspace is made", st == 200 and boot["workspace"]["id"] != u.ws, (st, boot))
    st, r = u.miss()
    check("still locked out in the new workspace", st == 429 and r == LOCKED, (st, r))


def connect_while_locked_out():
    u = User()
    u.lock_out()
    st, r = u.miss()
    check("connect scenario: the user is locked out", st == 429, (st, r))
    st, r = call("POST", API + "/owner/connect",
                 {"workspace_id": u.ws, "handle": "http-locked", "channel_ids": [u.channel]}, u.token)
    check("a locked-out user can make a connect code", st == 200 and r.get("connect_code"), (st, r))
    if st == 200:
        st, r = token_of(r.get("connect_code"))
        check("and it exchanges for a token", st == 200 and r.get("status") == "ok" and r.get("token"), (st, r))


def device_flow():
    u = User()
    device, code = start()
    st, raw = u.pair("lookup", code)
    check("device flow: lookup is 200", st == 200, (st, raw))
    st, raw = u.pair("approve", code)
    check("device flow: approve is 200", st == 200, (st, raw))
    st, r = token_of(device)
    check("device flow: the connector gets a token",
          st == 200 and r.get("status") == "ok" and r.get("token"), (st, r))
    device, code = start()
    st, raw = u.pair("cancel", code)
    check("cancel of a right code is 200 cancelled=true",
          st == 200 and parse(raw) == {"cancelled": True}, (st, raw))
    st, r = token_of(device)
    check("the cancelled connector is told so", st == 200 and r == {"status": "cancelled"}, (st, r))


def attempts_per_code():
    u = User()
    device, code = start()
    got = [u.pair("lookup", code)[0] for _ in range(5)]
    check("a right code can be looked up 5 times", got == [200] * 5, got)
    st, raw = u.pair("lookup", code)
    check("the 6th lookup is 429 too many attempts", st == 429 and parse(raw) == SPENT, (st, raw))
    st, r = token_of(device)
    check("and the code is cancelled", st == 200 and r == {"status": "cancelled"}, (st, r))


def main():
    if not KEY:
        print("Set SUPABASE_ANON_KEY (see `supabase status`).")
        return 2
    if urllib.parse.urlsplit(BASE).hostname not in ("127.0.0.1", "localhost"):
        print(f"Refusing to run against {BASE}: local stacks only.")
        return 2

    for scenario in (wrong_code_shape, lockout, shared_budget, parallel, new_workspace,
                     connect_while_locked_out, device_flow, attempts_per_code):
        scenario()

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
