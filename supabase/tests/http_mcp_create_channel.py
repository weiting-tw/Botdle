"""A bot asks for a channel over MCP and a person decides, over HTTP on a local Supabase stack (`supabase start`): the
assistant signs in with OAuth as a real one does, asks with create_channel, and the owner, an admin, a member and somebody
from elsewhere try to decide with the route that the card's buttons use. That the assistant's own sign-in makes no
channel and changes no rule. The OAuth server is on only in an Auth of its own (support/auth_with_hook.py).

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... \\
        PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/http_mcp_create_channel.py

Leaves throwaway users in the scratch database. Never point it at the hosted project. Needs Docker.
"""
import base64
import hashlib
import json
import os
import shlex
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
from auth_with_hook import SecondAuth  # noqa: E402
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results  # noqa: E402

BACK = "http://127.0.0.1:9/back"
PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def sign_in(url, person):
    """An assistant registers, the person allows it, and it gets its own token."""
    st, r = call("POST", f"{url}/oauth/clients/register", {"client_name": "Assistant", "redirect_uris": [BACK], "grant_types": ["authorization_code", "refresh_token"],
                                                           "token_endpoint_auth_method": "none"}, headers={"apikey": KEY})
    assert st in (200, 201), (st, r)
    client = r["client_id"]
    verifier = base64.urlsafe_b64encode(os.urandom(40)).rstrip(b"=").decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    ask = urllib.parse.urlencode({"client_id": client, "redirect_uri": BACK, "response_type": "code", "code_challenge": challenge, "code_challenge_method": "S256", "state": "s"})
    try:
        urllib.request.build_opener(Stay).open(f"{url}/oauth/authorize?{ask}", timeout=10)
        raise AssertionError("no redirect")
    except urllib.error.HTTPError as e:
        where = urllib.parse.urlparse(e.headers["Location"])
    request = urllib.parse.parse_qs(where.query)["authorization_id"][0]
    headers = {"apikey": KEY, "Origin": f"{where.scheme}://{where.netloc}"}
    st, r = call("GET", f"{url}/oauth/authorizations/{request}", None, person, headers)
    assert st == 200, (st, r)
    st, r = call("POST", f"{url}/oauth/authorizations/{request}/consent", {"action": "approve"}, person, headers)
    assert st == 200, (st, r)
    code = urllib.parse.parse_qs(urllib.parse.urlparse(r["redirect_url"]).query)["code"][0]
    form = {"client_id": client, "grant_type": "authorization_code", "code": code, "redirect_uri": BACK, "code_verifier": verifier}
    with urllib.request.urlopen(urllib.request.Request(f"{url}/oauth/token", data=urllib.parse.urlencode(form).encode()), timeout=10) as x:
        return json.load(x)["access_token"]


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or "docker" not in PSQL[0]:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    project = next(x for x in PSQL if x.startswith("supabase_db_")).removeprefix("supabase_db_")
    run = f"{int(time.time())}-{os.getpid()}"

    def person(name):
        st, r = call("POST", BASE + "/auth/v1/signup", {"email": f"channel-{name}-{run}@example.test", "password": "channel-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return r["access_token"], r["user"]["id"]

    def rest(method, path, body, token):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    def rpc(token, method, params):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, token, headers={"Accept": "application/json, text/event-stream"})
        assert st == 200, (st, r)
        return r["result"]

    def mcp(tool, **args):
        r = rpc(assistant, "tools/call", {"name": tool, "arguments": args})
        return {"error": r["content"][-1]["text"]} if r.get("isError") else r["structuredContent"]

    def channels(name):
        return rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.{name}&select=id,created_by,topic", None, owner)[1]

    def members(channel, who):
        return rest("GET", f"channel_members?channel_id=eq.{channel}&{who}&select=permission", None, owner)[1]

    def decide(approval, by, decision="approved", **more):
        return call("POST", f"{API}/owner/approvals/{approval}/decide", {"decision": decision, **more}, by)

    def rule(layer, mode, by):
        return call("POST", f"{API}/owner/agents/{bot}/permissions", {"layer": layer, "action": "create_channels", "mode": mode}, by)

    owner, owner_id = person("owner")
    admin, admin_id = person("admin")
    member, member_id = person("member")
    outsider, _ = person("outsider")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    call("POST", API + "/owner/bootstrap", {}, outsider)   # an owner too, of another workspace
    for token, uid, role in ((admin, admin_id, "admin"), (member, member_id, "member")):
        join(owner, ws, token, uid, role)
    general = channels("general")[0]["id"]
    r = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "two", "channel_ids": [general]}, owner)[1]
    assert exchange(r["connect_code"])[0] == 200, r

    with SecondAuth(project, GOTRUE_OAUTH_SERVER_ENABLED="true", GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION="true",
                    GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH="/oauth/consent") as url:
        assistant = sign_in(url, owner)

        # --- it is told beforehand ----------------------------------------------------------------
        said = rpc(assistant, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}})["instructions"]
        check("the instructions name the way to a channel", "create_channel before a new channel, which no other tool" in said[:2048], said)
        r = mcp("list_channels")
        check("list_channels: it may ask", r["you"].get("create_channels") == "ask" and [c["name"] for c in r["channels"]] == ["general"], r)
        bot = rest("GET", f"agents?workspace_id=eq.{ws}&handle=eq.{r['you']['handle']}&select=id", None, owner)[1][0]["id"]

        # --- it asks: nothing is there yet -------------------------------------------------------------
        wish = {"name": "Launch Plan", "purpose": "Plan the launch", "bots": ["@two"]}
        r = mcp("create_channel", **wish)
        a, got = r.get("approval_id"), r.get("create_channel")
        check("asking: pending, with what will be made; the only channel takes the card", r.get("status") == "pending" and r.get("duplicate") is False and r.get("channel_id") == general
              and got == {"name": "launch-plan", "purpose": "Plan the launch", "bots": sorted(["assistant", "two"]), "channel_id": None}, r)
        check("and what is next: wait, by no other way", "does not exist yet" in r.get("next", "") and "in any other way" in r["next"], r)
        check("no channel is there", channels("launch-plan") == [])
        again = mcp("create_channel", **wish)
        check("the same again is the same request", again.get("approval_id") == a and again.get("duplicate") is True, again)
        r = mcp("create_channel", **{**wish, "purpose": "Something else"})
        check("another purpose for the same name is refused, with what to do", "channel_asked" in r.get("error", "") and "cancel_approval" in r["error"], r)
        r = mcp("get_approval", approval_id=a)
        check("get_approval: still pending", r.get("status") == "pending" and r["create_channel"]["channel_id"] is None, r)

        # --- its own sign-in, as its person's, opens nothing -----------------------------------------------
        st, r = rest("POST", "channels", {"workspace_id": ws, "name": "past-everybody", "created_by": owner_id}, assistant)
        check("the assistant's sign-in inserts no channel", st in (401, 403) and channels("past-everybody") == [], (st, r))
        st, r = rule("bot_owner", "allow", assistant)
        check("nor changes how far it may go: 403", st == 403, (st, r))
        st, r = decide(a, assistant)
        check("nor approves its own request: 403", st == 403, (st, r))
        for who, token, want in (("a member", member, 403), ("the owner of another workspace", outsider, 404)):
            st, r = decide(a, token)
            check(f"{who} can't approve it: {want}", st == want, (st, r))
        check("after all that it is still pending, and no channel is there", mcp("get_approval", approval_id=a).get("status") == "pending" and channels("launch-plan") == [])

        # --- approved ------------------------------------------------------------------------------------
        st, r = decide(a, admin, note="Go")
        made = channels("launch-plan")
        check("an admin approves, and the channel is there", st == 200 and r["status"] == "approved" and len(made) == 1 and r["create_channel"]["channel_id"] == made[0]["id"], (st, r, made))
        launch = made[0]["id"]
        check("it is the channel of who approved, not of the bot or its owner", made[0]["created_by"] == admin_id and members(launch, f"user_id=eq.{admin_id}") == [{"permission": "admin"}], made)
        check("the bot can post there, and is no manager", members(launch, f"agent_id=eq.{bot}") == [{"permission": "post"}], members(launch, f"agent_id=eq.{bot}"))
        msgs = mcp("get_new_messages")["messages"]
        got = msgs[0].get("approval") if msgs else {}
        check("get_new_messages: the decision, with the channel", len(msgs) == 1 and (got.get("approval_id"), got.get("status"), got.get("note")) == (a, "approved", "Go")
              and got["create_channel"]["channel_id"] == launch and got["decided_by"]["user_id"] == admin_id, msgs)
        r = mcp("list_channels")
        here = next((c for c in r["channels"] if c["name"] == "launch-plan"), {})
        check("list_channels: it is in it, with the other bot and the purpose", here.get("other_bots") == ["two"] and (here.get("channel_context") or {}).get("goal") == "Plan the launch", r)
        r = mcp("post_message", channel="launch-plan", text="Hello")
        check("and it posts there", r.get("posted") is True, r)
        log = rest("GET", f"audit_log?workspace_id=eq.{ws}&action=eq.channel.created&target_id=eq.{launch}&select=actor_kind,actor_user_id,detail", None, owner)
        entry = log[1][0] if log[0] == 200 and log[1] else {}
        check("the audit log says who approved, and which bot asked", (entry.get("actor_kind"), entry.get("actor_user_id")) == ("human", admin_id) and bot in json.dumps(entry), log)

        # --- several channels, a taken name, a bot it can't know ---------------------------------------------
        r = mcp("create_channel", name="ideas")
        check("in several channels it has to say where the card shows", "#general" in r.get("error", "") and "#launch-plan" in r["error"] and "`channel`" in r["error"] and "`event_id`" in r["error"], r)
        r = mcp("create_channel", name="launch-plan", channel="general")
        check("a name that is taken: refused, and that it is in it", "channel_exists" in r.get("error", "") and "post_message works there" in r["error"], r)
        r = mcp("create_channel", name="ideas", channel="general", bots=["nobody"])
        check("a bot that is not there: refused, and where to look", "@nobody" in r.get("error", "") and "other_bots" in r["error"], r)
        r = mcp("create_channel", name="中文", channel="general")
        check("a name that no channel can have: refused, and what one takes", "a-z, 0-9" in r.get("error", ""), r)

        # --- rejected, taken back ----------------------------------------------------------------------------
        a = mcp("create_channel", name="ideas", event_id=msgs[0]["event_id"])
        check("asked on a message: the card is in its channel", a.get("status") == "pending" and a.get("channel_id") == general, a)
        st, r = decide(a["approval_id"], owner, "rejected", note="Use general")
        check("rejected: no channel", st == 200 and r["status"] == "rejected" and channels("ideas") == [], (st, r))
        st, r = decide(a["approval_id"], owner)
        check("and not approved afterwards: 409", st == 409 and channels("ideas") == [], (st, r))
        got = [m["approval"] for m in mcp("get_new_messages")["messages"] if m.get("approval")]
        check("the bot is told, with the reason", [(x["status"], x["note"], x["create_channel"]["channel_id"]) for x in got] == [("rejected", "Use general", None)], got)
        asked = [mcp("create_channel", name=f"wish-{n}", channel="general") for n in range(3)]
        assert all(x.get("status") == "pending" for x in asked), asked
        r = mcp("create_channel", name="wish-3", channel="general")
        check("three wait: the next is refused, with what to do", "channel_requests" in r.get("error", "") and "cancel_approval" in r["error"], r)
        r = mcp("cancel_approval", approval_id=asked[0]["approval_id"])
        st, _ = decide(asked[0]["approval_id"], owner)
        check("cancel_approval takes one back, and nobody approves it then", r.get("status") == "cancelled" and st == 409 and channels("wish-0") == [], (r, st))

        # --- how far it may go ---------------------------------------------------------------------------------
        st, r = rule("workspace", "off", admin)
        check("an admin turns it off", st == 200 and r.get("mode") == "off" and r["changed"] is True, (st, r))
        r = mcp("create_channel", name="late", channel="general")
        check("off: refused, with who did it and that there is no way around", "bot_permission" in r.get("error", "") and "owner or admin" in r["error"] and "in another way" in r["error"], r)
        check("list_channels says it beforehand", mcp("list_channels")["you"].get("create_channels") == "off")
        st, r = decide(asked[1]["approval_id"], owner)
        check("what it asked before is not made either: 409", st == 409 and channels("wish-1") == [], (st, r))
        for who, token, layer in (("a member", member, "workspace"), ("a member", member, "bot_owner"), ("an admin", admin, "bot_owner"),
                                  ("the owner of another workspace", outsider, "workspace")):
            st, r = rule(layer, "allow", token)
            check(f"{who} can't change the layer {layer}: 403", st == 403, (st, r))
        st, r = rule("workspace", "yes", owner)
        check("a mode there is not: 400", st == 400, (st, r))
        assert rule("workspace", "allow", admin)[0] == 200
        r = mcp("create_channel", name="half", channel="general")
        check("allowed by one side only: it still asks", r.get("status") == "pending" and channels("half") == [], r)
        assert rule("bot_owner", "allow", owner)[0] == 200
        r = mcp("create_channel", name="quick", purpose="Short things", channel="general")
        made = channels("quick")
        check("allowed by both: made at once", r.get("status") == "created" and "approval_id" not in r and len(made) == 1 and r["create_channel"]["channel_id"] == made[0]["id"] and "exists" in r["next"], r)
        check("it is the channel of the bot's owner", made and made[0]["created_by"] == owner_id and members(made[0]["id"], f"user_id=eq.{owner_id}") == [{"permission": "admin"}], made)
        r = mcp("post_message", channel="quick", text="Hello")
        check("and the bot posts there", r.get("posted") is True, r)
        r = mcp("create_channel", name="quick", purpose="Short things", channel="general")
        check("the same again makes no second one", "channel_exists" in r.get("error", "") and len(channels("quick")) == 1, r)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
