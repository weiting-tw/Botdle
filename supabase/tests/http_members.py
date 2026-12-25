"""The member routes over HTTP on a local Supabase stack (`supabase start`):
status codes and answers of /owner/members/{id}/role and /remove. The full role
table is checked in workspace_roles.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_members.py

Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import os
import sys
import time
import uuid

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results


def sign_up(name):
    email = f"members-{name}-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "members-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    owner, owner_id = sign_up("owner")
    admin, admin_id = sign_up("admin")
    member, member_id = sign_up("member")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]

    def rest(method, path, body=None, token=owner):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    def role(token, who, new, workspace=ws):
        return call("POST", f"{API}/owner/members/{who}/role", {"workspace_id": workspace, "role": new}, token)

    def remove(token, who):
        return call("POST", f"{API}/owner/members/{who}/remove", {"workspace_id": ws}, token)

    st, r = rest("POST", "workspace_members", [{"workspace_id": ws, "user_id": u} for u in (admin_id, member_id)])
    check("the owner can't add people directly: 403", st == 403, (st, r))
    for tok, uid in ((admin, admin_id), (member, member_id)):
        join(owner, ws, tok, uid)
    st, r = rest("GET", f"workspace_members?select=role&workspace_id=eq.{ws}&user_id=in.({admin_id},{member_id})")
    check("two people join, as members", st == 200 and [m["role"] for m in r] == ["member"] * 2, (st, r))
    st, r = role(owner, admin_id, "admin")
    check("owner makes one an admin", (st, r) == (200, {"user_id": admin_id, "role": "admin", "previous_role": "member"}), (st, r))

    for name, got, want in [
        ("member changes a role: 403", role(member, member_id, "admin"), 403),
        ("admin demotes the owner: 403", role(admin, owner_id, "member"), 403),
        ("admin removes the owner: 403", remove(admin, owner_id), 403),
        ("last owner steps down: 409", role(owner, owner_id, "member"), 409),
        ("last owner leaves: 409", remove(owner, owner_id), 409),
        ("role owner: 400", role(owner, member_id, "owner"), 400),
        ("someone who is not in the workspace: 404", role(owner, str(uuid.uuid4()), "admin"), 404),
        ("no sign-in: 401", role(None, member_id, "admin"), 401),
        ("no workspace_id: 403", role(owner, member_id, "admin", None), 403),
        ("a member row changed through PostgREST: 403",
         rest("PATCH", f"workspace_members?user_id=eq.{member_id}", {"role": "admin"}), 403),
        ("a member row deleted through PostgREST: 403", rest("DELETE", f"workspace_members?user_id=eq.{member_id}"), 403),
    ]:
        check(name, got[0] == want, got)

    st, r = remove(admin, member_id)
    check("admin removes the member", st == 200 and r["previous_role"] == "member", (st, r))
    st, r = rest("GET", "workspaces?select=id", token=member)
    check("the removed member sees no workspace", (st, r) == (200, []), (st, r))
    st, r = rest("GET", "audit_log?select=action&action=like.member.*&order=id", token=admin)
    check("the audit log has both joining and both changes",
          [a["action"] for a in r] == ["member.joined", "member.joined", "member.role_changed", "member.removed"], (st, r))
    bots = {}
    for name, token in (("admin", admin), ("owner", owner)):
        code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": name + "-bot", "channel_ids": []}, token)[1]
        bots[name] = exchange(code["connect_code"])[1]["token"]
    st, r = remove(admin, admin_id)
    check("admin leaves, and the answer counts their bot", st == 200 and r["revoked_connectors"] == 1, (st, r))
    st, r = call("POST", API + "/v1/heartbeat", {}, bots["admin"])
    check("the bot they paired is refused: 401", st == 401, (st, r))
    st, r = call("POST", API + "/v1/heartbeat", {}, bots["owner"])
    check("the owner's bot still works", st == 200, (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
