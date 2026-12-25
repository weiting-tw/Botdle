"""What a new workspace is called, over HTTP on a local Supabase stack
(`supabase start`): the page's `lang` goes through the owner routes, and a call
without it still works. The rules are checked in workspace_default_name.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_workspace_default_name.py

Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, call, check, join, results

JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "super-secret-jwt-token-with-at-least-32-characters-long")   # every local stack's


def sign_up(name):
    email = f"defname-{name}-{os.urandom(6).hex()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "defname-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def service_key():
    def part(b):
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    head = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps({"role": "service_role", "exp": int(time.time()) + 600}).encode())
    return head + "." + part(hmac.new(JWT_SECRET.encode(), head.encode(), hashlib.sha256).digest())


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def made(token, route, body):
        st, r = call("POST", f"{API}/owner/{route}", body, token)
        return st, r["workspace"]["name"] if st == 200 else r

    for label, body, want in [
        ("zh-Hant", {"lang": "zh-Hant"}, "我的工作區"),
        ("en", {"lang": "en"}, "My workspace"),
        ("no lang", {}, "My workspace"),
        ("unknown lang", {"lang": "fr"}, "My workspace"),
        ("lang that is a number", {"lang": 7}, "My workspace"),
        ("lang that is a list", {"lang": ["zh-Hant"]}, "My workspace"),
        ("lang of another shape", {"lang": "zh-Hant\u0000" * 50}, "My workspace"),
    ]:
        for route in ("bootstrap", "workspaces/own"):
            got = made(sign_up("a")[0], route, body)
            check(f"{route}, {label}: {want}", got == (200, want), got)

    owner, _ = sign_up("owner")
    ws = call("POST", API + "/owner/bootstrap", {"lang": "en"}, owner)[1]["workspace"]["id"]
    for route, lang, name, want in [("workspaces/own", "zh-Hant", "小美", "小美的工作區"),
                                    ("workspaces/own", "en", "Mei", "Mei's workspace")]:
        member, member_id = sign_up("member")
        join(owner, ws, member, member_id)
        st, r = call("POST", API + "/owner/me/name", {"workspace_id": ws, "name": name}, member)
        assert st == 200, (st, r)
        got = made(member, route, {"lang": lang})
        check(f"a member's own, {lang}, from the name they chose", got == (200, want), got)

    # An api function from before this change sends p_user_id alone.
    service = service_key()
    for fn in ("hub_bootstrap", "hub_own_workspace"):
        _, uid = sign_up("old")
        st, r = call("POST", f"{BASE}/rest/v1/rpc/{fn}", {"p_user_id": uid}, service, headers={"apikey": KEY})
        check(f"{fn} with p_user_id alone, through PostgREST", st == 200 and r["workspace"]["name"] == "My workspace", (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
