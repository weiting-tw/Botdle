"""Renaming a workspace over HTTP on a local Supabase stack (`supabase start`):
status codes and answers of /owner/workspaces/rename, and that several renames
at once leave a log without gaps. The rules are checked in workspace_rename.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_workspace_rename.py

Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

from http_connect_and_revoke import API, BASE, KEY, call, check, join, results


def sign_up(name):
    email = f"rename-{name}-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "rename-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    owner, owner_id = sign_up("owner")
    admin, admin_id = sign_up("admin")
    member, member_id = sign_up("member")
    outsider, _ = sign_up("outsider")
    workspace = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]
    ws, first = workspace["id"], workspace["name"]
    for tok, uid in ((admin, admin_id), (member, member_id)):
        join(owner, ws, tok, uid)
    st, r = call("POST", f"{API}/owner/members/{admin_id}/role", {"workspace_id": ws, "role": "admin"}, owner)
    assert st == 200, (st, r)

    def rest(method, path, body=None, token=owner):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    def rename(token, name, workspace_id=ws):
        return call("POST", API + "/owner/workspaces/rename", {"workspace_id": workspace_id, "name": name}, token)

    def stored(token):
        return rest("GET", f"workspaces?id=eq.{ws}&select=name", token=token)

    for name, got, want in [
        ("admin renames: 403", rename(admin, "x"), 403),
        ("member renames: 403", rename(member, "x"), 403),
        ("someone from outside renames: 403", rename(outsider, "x"), 403),
        ("no sign-in: 401", rename(None, "x"), 401),
        ("no workspace_id: 403", rename(owner, "x", None), 403),
        ("workspace_id that is no id: 400", rename(owner, "x", "x"), 400),
        ("blank name: 400", rename(owner, " \u3000 "), 400),
        ("no name: 400", rename(owner, None), 400),
        ("a name that is no text: 400", rename(owner, {"a": 1}), 400),
        ("81 characters: 400", rename(owner, "x" * 81), 400),
        ("the owner past the hub, through PostgREST: 403", rest("PATCH", f"workspaces?id=eq.{ws}", {"name": "x"}), 403),
    ]:
        check(name, got[0] == want, got)
    st, r = stored(owner)
    check("the name is as before", (st, r) == (200, [{"name": first}]), (st, r))

    st, r = rename(owner, "  Tea house\u3000")
    check("the owner renames, the answer has the stored name", (st, r) == (200, {"workspace_id": ws, "name": "Tea house"}), (st, r))
    st, r = stored(member)
    check("a member reads the new name", (st, r) == (200, [{"name": "Tea house"}]), (st, r))

    names = [f"Name {i}" for i in range(8)]
    with ThreadPoolExecutor(len(names)) as pool:
        got = list(pool.map(lambda n: rename(owner, n), names))
    check("eight renames at once all work", [g[0] for g in got] == [200] * 8, got)
    st, r = rest("GET", "audit_log?select=actor_user_id,target_id,detail&action=eq.workspace.renamed&order=id", token=admin)
    steps = [(a["detail"]["from"], a["detail"]["to"]) for a in r] if st == 200 else []
    check("the log has all nine, by the owner, about the workspace",
          len(steps) == 9 and all((a["actor_user_id"], a["target_id"]) == (owner_id, ws) for a in r), (st, r))
    last = stored(owner)[1][0]["name"]
    check("each goes on from the one before, up to the name it has now",
          bool(steps) and [f for f, _ in steps] + [last] == [first] + [t for _, t in steps], (steps, last))
    st, r = rest("GET", "audit_log?select=id&action=eq.workspace.renamed", token=member)
    check("a member reads none of it", (st, r) == (200, []), (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
