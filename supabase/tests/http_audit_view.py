"""The audit log over HTTP on a local Supabase stack (`supabase start`), asked the
way the web page asks: who gets rows, filters, pages, names, and that nothing can
be written. The rules themselves are checked in audit_view.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_audit_view.py

Leaves its throwaway users in the scratch database. Never point it at the
hosted project. Standard library only.
"""
import sys

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results
from http_members import sign_up


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    (owner, owner_id), (admin, admin_id), (member, member_id), (other, _) = [sign_up(n) for n in ("owner", "admin", "member", "other")]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    call("POST", API + "/owner/bootstrap", {}, other)

    def rest(method, path, body=None, token=owner):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    def log(query="", token=owner):
        return rest("GET", f"audit_log?select=id,action,target_id&workspace_id=eq.{ws}&order=id.desc{query}", token=token)

    rest("POST", "workspace_members", [{"workspace_id": ws, "user_id": u} for u in (admin_id, member_id)])
    for role in ("admin", "member", "admin"):
        call("POST", f"{API}/owner/members/{admin_id}/role", {"workspace_id": ws, "role": role}, owner)
    channel = rest("GET", f"channels?select=id&workspace_id=eq.{ws}")[1][0]["id"]
    st, r = call("POST", f"{API}/owner/channels/{channel}/brief", {"goal": "ship"}, admin)
    check("an admin writes a brief", st == 200, (st, r))
    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "bot", "channel_ids": [channel]}, owner)[1]
    bot = exchange(code["connect_code"])[1]["token"]

    st, rows = log()
    check("owner reads it, the newest first", st == 200 and len(rows) >= 6 and rows == sorted(rows, key=lambda a: -a["id"]), (st, rows))
    check("admin reads the same", log(token=admin) == (200, rows), log(token=admin))
    check("member gets no rows", log(token=member) == (200, []), log(token=member))
    check("the owner of another workspace gets no rows", log(token=other) == (200, []), log(token=other))
    st, r = log(token=bot)
    check("a bot's token is refused: 401", st == 401, (st, r))
    st, r = log(token=None)
    check("no sign-in: 401", st == 401, (st, r))

    first, second = log("&limit=3")[1], log(f"&limit=3&id=lt.{rows[2]['id']}")[1]
    check("pages follow on without a gap or a row twice", first + second == rows[:6], (first, second))
    st, r = log("&action=eq.member.role_changed")
    check("by kind", [a["action"] for a in r] == ["member.role_changed"] * 3, (st, r))
    known = [a["action"] for a in rows if a["action"] != "channel.brief_changed"]
    st, r = log(f"&action=not.in.({','.join(sorted(set(known)))})")
    check("the kinds a page doesn't know: all but those it names", [a["action"] for a in r] == ["channel.brief_changed"], (st, r))
    st, r = log(f"&or=(actor_user_id.eq.{admin_id},and(target_type.eq.user,target_id.eq.{admin_id}))")
    check("by person: what they did and what was done to them", sorted(a["action"] for a in r) == ["channel.brief_changed"] + ["member.role_changed"] * 3, (st, r))
    check("by time", log("&at=gte.2000-01-01T00:00:00Z&at=lt.2001-01-01T00:00:00Z") == (200, []))

    st, r = rest("POST", "rpc/audit_people", {"p_workspace_id": ws})
    names = {p["user_id"]: p["name"] for p in r} if st == 200 else {}
    check("owner gets everyone, by name who did something here", set(names) == {owner_id, admin_id, member_id} and names[member_id] is None
          and all((names[u] or "").startswith("members-") and "@" not in names[u] for u in (owner_id, admin_id)), (st, r))
    # Any member may read their colleagues' ids, own a workspace and add those ids to it.
    mine = call("POST", API + "/owner/bootstrap", {}, member)[1]["workspace"]["id"]
    if mine == ws:
        mine = rest("POST", "workspaces", {"name": "mine", "owner_id": member_id}, member)[1][0]["id"]
    ids = [m["user_id"] for m in rest("GET", f"workspace_members?select=user_id&workspace_id=eq.{ws}", token=member)[1]]
    st, r = rest("POST", "workspace_members", {"workspace_id": mine, "user_id": owner_id, "created_at": "1970-01-01T00:00:00Z"}, member)
    check("a member can't add a colleague as if they had long been there: 403", st == 403, (st, r))
    st, r = rest("POST", "workspace_members", [{"workspace_id": mine, "user_id": u} for u in ids if u != member_id], member)
    check("a member adds colleagues to a workspace of their own", st == 201 and len(r) == 2, (st, r))
    st, r = rest("POST", "rpc/audit_people", {"p_workspace_id": mine}, member)
    check("and learns no part of their addresses", st == 200 and {p["user_id"]: p["name"] for p in r if p["user_id"] != member_id} == {owner_id: None, admin_id: None}, (st, r))
    for who, token, want in (("member", member, 403), ("the owner of another workspace", other, 403), ("a bot", bot, 401), ("nobody", None, 401)):
        st, r = rest("POST", "rpc/audit_people", {"p_workspace_id": ws}, token)
        check(f"{who} gets no names: {want}", st == want, (st, r))

    for method, path, body in (("POST", "audit_log", {"workspace_id": ws, "actor_kind": "human", "action": "member.removed"}),
                               ("PATCH", f"audit_log?workspace_id=eq.{ws}", {"action": "x.y"}), ("DELETE", f"audit_log?workspace_id=eq.{ws}", None)):
        st, r = rest(method, path, body)
        check(f"not even the owner can {method} it: 403", st == 403, (st, r))
    check("and nothing changed", log() == (200, rows))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
