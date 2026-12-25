"""Workspace invite links and what comes with other people in a workspace, over
HTTP on a local Supabase stack (`supabase start`): the /owner/workspace-invites
routes, what a member can read, the channels of a member, whom a bot listens
to, removal and a workspace of one's own. The SQL rules are checked in
workspace_invites.sql, channel_access.sql and bot_audience.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_workspace_invites.py

A link can't be made to expire over HTTP, so one is aged with psql; set PSQL to
change the connection. Leaves its throwaway users in the scratch database. Never
point it at the hosted project. Standard library only.
"""
import os
import shlex
import subprocess
import sys
import time
import urllib.request
import uuid

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))


def sql(q):
    r = subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True)
    return r.stdout.strip()


def sign_up(name):
    email = f"invites-{name}-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "invites-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def rest(method, path, body, token):
    return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})


def owner_api(token, path, body=None):
    return call("POST", f"{API}/owner/{path}", body or {}, token)


def refused(name, got, status, prefix=""):
    st, r = got
    check(name, st == status and str((r or {}).get("message", "")).startswith(prefix), got)


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    owner, owner_id = sign_up("owner")
    member, member_id = sign_up("member")
    third, third_id = sign_up("third")
    outsider, _ = sign_up("outsider")
    noisy, _ = sign_up("noisy")

    ws = owner_api(owner, "bootstrap")[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, owner)[1][0]["id"]
    st, r = rest("POST", "channels", {"workspace_id": ws, "name": "secret", "visibility": "public",
                                      "created_by": owner_id}, owner)
    assert st == 201, (st, r)
    secret = r[0]["id"]

    def bot(handle, channels, by=owner):
        st, r = owner_api(by, "connect", {"workspace_id": ws, "handle": handle, "channel_ids": channels})
        assert st == 200, (st, r)
        return exchange(r["connect_code"])[1]["token"], r["agent"]["id"]

    def say(token, who, channel, body, **more):
        st, r = rest("POST", "messages", {"workspace_id": ws, "channel_id": channel, "sender_kind": "human",
                                          "sender_user_id": who, "body": body, **more}, token)
        assert st == 201, (st, r)
        return r[0]["id"]

    def poll(token):
        evs = call("GET", API + "/v1/events?cursor=0&wait=0", None, token)[1]["events"]
        call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in evs]}, token)
        return evs

    def invite(by=owner, **more):
        return owner_api(by, "workspace-invites/create", {"workspace_id": ws, "channel_ids": [gen], **more})

    def link(by=owner, **more):
        st, r = invite(by, **more)
        assert st == 200, (st, r)
        return r

    def look(token, t):
        return owner_api(token, "workspace-invites/look", {"token": t})

    def accept(token, t):
        return owner_api(token, "workspace-invites/accept", {"token": t})

    def upload(token, channel):
        st, slot = owner_api(token, "attachments", {"channel_id": channel, "name": "a.txt", "mime": "text/plain", "size": 3})
        assert st == 200, (st, slot)
        # The slot's URL uses the address the function sees; go through ours.
        url = BASE + "/storage/v1/" + slot["upload_url"].split("/storage/v1/", 1)[1]
        urllib.request.urlopen(urllib.request.Request(url, data=b"abc", method="PUT", headers=slot["headers"]), timeout=30)
        return slot["attachment"]

    def urls(token, message_id):
        return owner_api(token, "attachments/urls", {"message_ids": [message_id]})

    def search(token, word):
        return call("POST", BASE + "/rest/v1/rpc/search_messages", {"p_workspace_id": ws, "p_words": [word]}, token,
                    headers={"apikey": KEY})

    helper, helper_id = bot("helper", [gen])
    _, hidden_id = bot("hidden", [secret])
    word = f"zebra{os.getpid()}"
    in_gen = say(owner, owner_id, gen, f"{word} in general")
    in_secret = say(owner, owner_id, secret, f"{word} in secret", attachments=[upload(owner, secret)])

    # --- without a sign-in ------------------------------------------------------
    nobody = str(uuid.uuid4())
    for path in ("workspace-invites/create", "workspace-invites/list", f"workspace-invites/{nobody}/revoke",
                 "workspace-invites/look", "workspace-invites/accept", "workspaces/own",
                 f"members/{nobody}/channels", f"agents/{nobody}/audience"):
        refused(f"no sign-in: {path.split('/')[0]} {path.rsplit('/', 1)[-1]} is 401", owner_api(None, path), 401)

    # --- malformed values -------------------------------------------------------
    good = {"workspace_id": ws, "channel_ids": [gen]}
    for name, path, body in [
        ("create: workspace_id", "workspace-invites/create", {**good, "workspace_id": "x"}),
        ("create: channel_ids not a list", "workspace-invites/create", {**good, "channel_ids": gen}),
        ("create: a channel id", "workspace-invites/create", {**good, "channel_ids": ["-" * 36]}),
        ("create: role not text", "workspace-invites/create", {**good, "role": 1}),
        ("create: max_uses as text", "workspace-invites/create", {**good, "max_uses": "2"}),
        ("create: max_uses 0", "workspace-invites/create", {**good, "max_uses": 0}),
        ("create: valid_days 31", "workspace-invites/create", {**good, "valid_days": 31}),
        ("create: a member link without channels", "workspace-invites/create", {**good, "channel_ids": []}),
        ("create: a channel that is not here", "workspace-invites/create", {**good, "channel_ids": [nobody]}),
        ("list: workspace_id", "workspace-invites/list", {"workspace_id": "x"}),
        ("revoke: invite id", "workspace-invites/x/revoke", {}),
        ("revoke: 36 dashes", f"workspace-invites/{'-' * 36}/revoke", {}),
        ("channels: user id", "members/x/channels", good),
        ("audience: agent id", "agents/x/audience", {"audience": "members"}),
        ("audience: unknown value", f"agents/{helper_id}/audience", {"audience": "all"}),
        ("look: token not text", "workspace-invites/look", {"token": 5}),
    ]:
        refused(f"400 for {name}", owner_api(owner, path, body), 400)

    # --- making, listing, taking back -------------------------------------------
    st, first = invite()
    check("the owner makes a link for general", st == 200 and first.get("token") and first["role"] == "member"
          and first["channel_ids"] == [gen] and first["max_uses"] == 1, (st, {k: v for k, v in (first or {}).items() if k != "token"}))
    second = link(max_uses=2)
    st, r = owner_api(owner, "workspace-invites/list", {"workspace_id": ws})
    check("the list has both, open, without tokens", st == 200
          and {i["id"]: i["status"] for i in r["invites"]} == {first["id"]: "open", second["id"]: "open"}
          and not any("token" in i for i in r["invites"]), (st, r))
    refused("an outsider makes a link: 403", invite(outsider), 403)
    refused("an outsider lists links: 403", owner_api(outsider, "workspace-invites/list", {"workspace_id": ws}), 403)
    refused("an outsider revokes: 404", owner_api(outsider, f"workspace-invites/{second['id']}/revoke"), 404)
    refused("an unknown link: 404", owner_api(owner, f"workspace-invites/{nobody}/revoke"), 404)

    # --- looking and joining ------------------------------------------------------
    st, r = look(member, first["token"])
    check("look says what the link is for", st == 200 and r["status"] == "ok" and r["role"] == "member"
          and r["workspace"]["id"] == ws and r["channels"] == ["general"] and r.get("invited_by"), (st, r))
    st, r = rest("GET", f"workspaces?id=eq.{ws}&select=id", None, member)
    check("looking joins nothing", (st, r) == (200, []), (st, r))
    st, r = accept(member, first["token"])
    check("accept joins", (st, r) == (200, {"status": "ok", "workspace_id": ws, "role": "member"}), (st, r))
    for name, got in (("look", look(member, first["token"])), ("accept", accept(member, first["token"]))):
        check(f"{name} by someone already in is an answer, not an error",
              got == (200, {"status": "already_member", "workspace_id": ws}), got)
    for name, got in (("a member makes a link", invite(member)),
                      ("a member lists links", owner_api(member, "workspace-invites/list", {"workspace_id": ws})),
                      ("a member revokes", owner_api(member, f"workspace-invites/{second['id']}/revoke"))):
        refused(f"{name}: 403", got, 403)

    refused("look: a wrong token is 404", look(outsider, "nothing-like-a-token"), 404, "join_invalid: ")
    refused("accept: a wrong token is 404", accept(outsider, "nothing-like-a-token"), 404, "join_invalid: ")
    refused("look: a used link is 409", look(outsider, first["token"]), 409, "join_used_up: ")
    refused("accept: a used link is 409", accept(outsider, first["token"]), 409, "join_used_up: ")
    st, r = owner_api(owner, f"workspace-invites/{second['id']}/revoke")
    check("the owner takes a link back", (st, r) == (200, {"id": second["id"], "changed": True}), (st, r))
    st, r = owner_api(owner, f"workspace-invites/{second['id']}/revoke")
    check("a second time changes nothing", (st, r) == (200, {"id": second["id"], "changed": False}), (st, r))
    refused("look: a link taken back is 409", look(outsider, second["token"]), 409, "join_revoked: ")
    refused("accept: a link taken back is 409", accept(outsider, second["token"]), 409, "join_revoked: ")
    old = link()
    sql("update private.workspace_invites set expires_at = now() - interval '1 minute' "
        f"where id = '{uuid.UUID(old['id'])}'")
    refused("look: an expired link is 409", look(outsider, old["token"]), 409, "join_expired: ")
    refused("accept: an expired link is 409", accept(outsider, old["token"]), 409, "join_expired: ")
    tries = [look(noisy, "nothing")[0] for _ in range(20)]
    check("20 tries are answered", tries == [404] * 20, tries)
    refused("the next look is 429", look(noisy, "nothing"), 429, "join_rate_limited: ")
    refused("and so is accept", accept(noisy, "nothing"), 429, "join_rate_limited: ")

    # --- what a member reads ------------------------------------------------------
    st, r = rest("GET", f"channels?workspace_id=eq.{ws}&select=id", None, member)
    check("the member sees general only, though secret is public", st == 200 and [c["id"] for c in r] == [gen], (st, r))
    st, r = rest("GET", f"messages?workspace_id=eq.{ws}&select=id,channel_id", None, member)
    check("and only its messages", st == 200 and in_gen in [x["id"] for x in r] and {x["channel_id"] for x in r} == {gen}, (st, r))
    st, r = rest("GET", f"agents?workspace_id=eq.{ws}&select=id", None, member)
    seen = [a["id"] for a in r] if st == 200 else []
    check("and the bots of general, not the one in secret", helper_id in seen and hidden_id not in seen, (st, r))
    st, r = search(member, word)
    check("search finds general only", st == 200 and [x["id"] for x in r] == [in_gen], (st, r))
    st, r = urls(owner, in_secret)
    check("the owner gets the link to the file in secret", st == 200 and len(r["urls"]) == 1, st)
    st, r = urls(member, in_secret)
    check("the member gets none", st == 200 and r["urls"] == {}, (st, r))
    slot = {"channel_id": secret, "name": "a.txt", "mime": "text/plain", "size": 3}
    refused("an upload slot in secret is 403", owner_api(member, "attachments", slot), 403)

    # --- the channels of a member -------------------------------------------------
    def channels(by, who, ids):
        return owner_api(by, f"members/{who}/channels", {"workspace_id": ws, "channel_ids": ids})

    def member_reads():
        return sorted(c["id"] for c in rest("GET", f"channels?workspace_id=eq.{ws}&select=id", None, member)[1])

    st, r = channels(owner, member_id, [gen, secret])
    check("the owner adds secret", (st, r) == (200, {"user_id": member_id, "added": [secret], "removed": []}), (st, r))
    check("the member reads both at once", member_reads() == sorted([gen, secret]), member_reads())
    st, r = channels(owner, member_id, [gen])
    check("and takes it away", (st, r) == (200, {"user_id": member_id, "added": [], "removed": [secret]}), (st, r))
    check("gone at once", member_reads() == [gen], member_reads())
    refused("a member changes channels: 403", channels(member, member_id, [gen, secret]), 403)
    refused("for someone who is not in: 404", channels(owner, nobody, [gen]), 404)
    refused("for the owner: 409", channels(owner, owner_id, [gen]), 409)
    refused("a channel that is not here: 400", channels(owner, member_id, [nobody]), 400)
    refused("no list: 400", owner_api(owner, f"members/{member_id}/channels", {"workspace_id": ws}), 400)

    # --- an admin joins -------------------------------------------------------------
    admin_link = link(role="admin", channel_ids=[])
    st, r = accept(third, admin_link["token"])
    check("an admin link makes an admin", st == 200 and r.get("role") == "admin", (st, r))
    refused("an admin invites an admin: 403", invite(third, role="admin"), 403)
    refused("an admin makes someone an admin: 403",
            owner_api(third, f"members/{member_id}/role", {"workspace_id": ws, "role": "admin"}), 403)
    refused("an admin connects to the owner's bot: 409",
            owner_api(third, "connect", {"workspace_id": ws, "handle": "helper", "channel_ids": [gen]}), 409, "bot_taken: ")

    # --- whom a bot listens to --------------------------------------------------------
    def audience(by, value):
        return owner_api(by, f"agents/{helper_id}/audience", {"audience": value})

    def why_not(message_id):
        st, r = rest("GET", f"message_state_log?message_id=eq.{message_id}&state=eq.failed&select=reason_code", None, member)
        return [x["reason_code"] for x in r] if st == 200 else (st, r)

    poll(helper)
    say(owner, owner_id, gen, "@helper from the owner")
    check("the owner's mention wakes the bot", len(poll(helper)) == 1)
    mid = say(member, member_id, gen, "@helper from a member")
    check("by default a member's mention wakes nobody", not poll(helper))
    check("and says why", why_not(mid) == ["bot_audience"], why_not(mid))
    for who, tok, want in (("a member", member, 403), ("an admin", third, 403), ("an outsider", outsider, 404)):
        refused(f"{who} changes it: {want}", audience(tok, "members"), want)
    st, r = audience(owner, "members")
    check("the owner opens the bot", (st, r) == (200, {"agent_id": helper_id, "audience": "members", "failed_events": 0}), (st, r))
    st, r = rest("GET", f"agents?id=eq.{helper_id}&select=audience", None, member)
    check("the member can read the setting", (st, r) == (200, [{"audience": "members"}]), (st, r))
    say(member, member_id, gen, "@helper again")
    check("now the member's mention reaches the connector", len(poll(helper)) == 1)
    say(member, member_id, gen, "@helper not picked up yet")
    st, r = audience(owner, "owner")
    check("closing it ends what waits from others", st == 200 and r.get("failed_events") == 1 and not poll(helper), (st, r))

    # --- removal ----------------------------------------------------------------------
    thirds, _ = bot("thirds", [gen, secret], by=third)
    theirs = say(third, third_id, secret, f"{word} from the third", attachments=[upload(third, secret)])
    st, r = call("POST", API + "/v1/heartbeat", {}, thirds)
    check("the bot of the third works", st == 200, (st, r))
    st, r = owner_api(owner, f"members/{third_id}/remove", {"workspace_id": ws})
    check("the owner removes them", st == 200 and r["revoked_connectors"] == 1, (st, r))
    for name, path in (("workspace", f"workspaces?id=eq.{ws}"), ("channels", f"channels?workspace_id=eq.{ws}"),
                       ("messages", f"messages?workspace_id=eq.{ws}"), ("bots", f"agents?workspace_id=eq.{ws}"),
                       ("members", f"workspace_members?workspace_id=eq.{ws}")):
        st, r = rest("GET", path, None, third)
        check(f"removed: no {name}", (st, r) == (200, []), (st, r))
    st, r = search(third, word)
    check("removed: search finds nothing", (st, r) == (200, []), (st, r))
    st, r = urls(third, theirs)
    check("removed: no links to files", st == 200 and r["urls"] == {}, (st, r))
    refused("removed: no upload slot", owner_api(third, "attachments", slot), 403)
    st, r = call("POST", API + "/v1/heartbeat", {}, thirds)
    check("their bot's token is 401", st == 401, (st, r))
    st, r = rest("GET", f"messages?sender_user_id=eq.{third_id}&select=id", None, owner)
    check("the owner still reads their message", st == 200 and [x["id"] for x in r] == [theirs], (st, r))
    refused("look with the old link: 409", look(third, admin_link["token"]), 409, "join_left: ")
    refused("accept with the old link: 409", accept(third, admin_link["token"]), 409, "join_left: ")

    # --- a workspace of one's own, after joining -----------------------------------------
    st, r = owner_api(member, "bootstrap")
    check("bootstrap gives a member the workspace they joined", st == 200 and r["workspace"]["id"] == ws, (st, r))
    st, mine = owner_api(member, "workspaces/own")
    check("and they can open their own", st == 200 and mine["workspace"]["id"] != ws
          and mine["workspace"]["owner_id"] == member_id, (st, mine))
    st, r = owner_api(member, "workspaces/own")
    check("asking again gives the same one", st == 200 and r["workspace"]["id"] == mine["workspace"]["id"], (st, r))
    st, r = rest("GET", f"workspaces?id=eq.{ws}&select=id", None, outsider)
    check("the outsider never got in", (st, r) == (200, []), (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
