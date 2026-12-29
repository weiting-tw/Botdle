"""An AI assistant signs in with OAuth, as its person allows it on the consent page, and its bot is made in the workspace
they chose: over HTTP on a local Supabase stack (`supabase start`), with the real Auth and the served api and mcp functions.
What each refusal depends on is in mcp_workspace_choice.sql. The OAuth server is on only in an Auth of its own
(support/auth_with_hook.py).

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... \\
        PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/http_mcp_workspace_choice.py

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
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
from auth_with_hook import SecondAuth  # noqa: E402
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, join, results  # noqa: E402

BACK = "http://127.0.0.1:9/back"
PSQL = shlex.split(os.environ.get("PSQL", "docker exec -i supabase_db_botdle psql -U postgres -d postgres"))


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or "docker" not in PSQL[0]:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    project = next(x for x in PSQL if x.startswith("supabase_db_")).removeprefix("supabase_db_")
    run = f"{int(time.time())}-{os.getpid()}"

    def person(name):
        st, r = call("POST", BASE + "/auth/v1/signup", {"email": f"choice-{name}-{run}@example.test", "password": "choice-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return r["user"]["id"], r["access_token"]

    def rest(method, path, body, token):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})

    ann, ann_token = person("ann")
    old = call("POST", API + "/owner/bootstrap", {}, ann_token)[1]["workspace"]["id"]
    st, r = rest("POST", "workspaces", {"name": "Newer", "owner_id": ann}, ann_token)
    assert st == 201, (st, r)
    new = r[0]["id"]
    st, r = rest("POST", "channels", {"workspace_id": new, "name": "general", "created_by": ann}, ann_token)
    assert st == 201, (st, r)
    bob, bob_token = person("bob")
    theirs = call("POST", API + "/owner/bootstrap", {}, bob_token)[1]["workspace"]["id"]

    with SecondAuth(project, GOTRUE_OAUTH_SERVER_ENABLED="true", GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION="true",
                    GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH="/oauth/consent") as url:
        def register(name):
            st, r = call("POST", f"{url}/oauth/clients/register", {"client_name": name, "redirect_uris": [BACK], "grant_types": ["authorization_code", "refresh_token"],
                                                                   "token_endpoint_auth_method": "none"}, headers={"apikey": KEY})
            assert st in (200, 201), (st, r)
            return r["client_id"]

        class SignIn:
            """One sign-in of an assistant, step by step: the page's part is in between."""
            def __init__(self, client, token):
                self.client, self.token = client, token
                self.verifier = base64.urlsafe_b64encode(os.urandom(40)).rstrip(b"=").decode()
                challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).rstrip(b"=").decode()
                ask = urllib.parse.urlencode({"client_id": client, "redirect_uri": BACK, "response_type": "code", "code_challenge": challenge, "code_challenge_method": "S256", "state": "s"})
                try:
                    urllib.request.build_opener(Stay).open(f"{url}/oauth/authorize?{ask}", timeout=10)
                    raise AssertionError("no redirect")
                except urllib.error.HTTPError as e:
                    where = e.headers["Location"]
                self.id = urllib.parse.parse_qs(urllib.parse.urlparse(where).query)["authorization_id"][0]
                site = "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(where))
                self.headers = {"apikey": KEY, "Origin": site}
                st, self.asked = call("GET", f"{url}/oauth/authorizations/{self.id}", None, token, self.headers)
                assert st == 200, (st, self.asked)

            def allow(self):
                st, r = (200, self.asked) if "redirect_url" in self.asked else call("POST", f"{url}/oauth/authorizations/{self.id}/consent", {"action": "approve"}, self.token, self.headers)
                assert st == 200, (st, r)
                code = urllib.parse.parse_qs(urllib.parse.urlparse(r["redirect_url"]).query)["code"][0]
                return self.ask_token(grant_type="authorization_code", code=code, redirect_uri=BACK, code_verifier=self.verifier)

            def renew(self):
                return self.ask_token(grant_type="refresh_token", refresh_token=self.refresh)

            def ask_token(self, **form):
                form = urllib.parse.urlencode({"client_id": self.client, **form}).encode()
                with urllib.request.urlopen(urllib.request.Request(f"{url}/oauth/token", data=form), timeout=10) as x:
                    r = json.load(x)
                self.refresh = r["refresh_token"]
                return r["access_token"]

        def places(token, client=None, **more):
            return call("POST", API + "/owner/mcp/workspaces", {"client_id": client, **more} if client else more, token)

        def choose(token, client, workspace):
            return call("POST", API + "/owner/mcp/workspace", {"client_id": client, "workspace_id": workspace}, token)

        def first_call(token):
            return call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_channels", "arguments": {}}}, token)

        def bots(workspace, token, handle):
            return [a["id"] for a in rest("GET", f"agents?workspace_id=eq.{workspace}&handle=eq.{handle}&select=id", None, token)[1]]

        # --- the newer workspace is chosen -------------------------------------------------
        client = register("Assistant")
        sign_in = SignIn(client, ann_token)
        check("Auth names the client, which is what the page asks with", sign_in.asked.get("client", {}).get("id") == client, sign_in.asked)
        st, r = places(ann_token, client)
        check("the page is told both workspaces, and nothing is chosen", st == 200 and [w["id"] for w in r["workspaces"]] == [old, new] and r["chosen"] is None and r["connected"] is None and r["problem"] is None, (st, r))
        st, r = choose(ann_token, client, theirs)
        check("someone else's workspace can't be chosen: 403", st == 403, (st, r))
        st, r = choose(ann_token, client, "x")
        check("nor what is no id: 400", st == 400, (st, r))
        st, r = choose(ann_token, client, new)
        check("the newer one is chosen", st == 200 and r == {"workspace_id": new}, (st, r))
        assistant = sign_in.allow()
        st, r = first_call(assistant)
        got = (r.get("result") or {}).get("structuredContent") or {}
        check("the assistant's first call works, in #general", st == 200 and [c["name"] for c in got.get("channels", [])] == ["general"], (st, r))
        check("its bot is in the workspace that was chosen, and not in the oldest", len(bots(new, ann_token, "assistant")) == 1 and not bots(old, ann_token, "assistant"),
              (bots(new, ann_token, "assistant"), bots(old, ann_token, "assistant")))
        for path, more in (("workspaces", {}), ("workspace", {"workspace_id": old})):
            st, r = call("POST", f"{API}/owner/mcp/{path}", {"client_id": client, **more}, assistant)
            check(f"the assistant itself can't use /owner/mcp/{path}: 403", st == 403, (st, r))
        st, r = places(ann_token, client)
        check("the page is told where the bot is", st == 200 and r["connected"] == {"workspace_id": new, "workspace_name": "Newer", "handle": "assistant", "display_name": "Assistant"}, (st, r))

        # --- signed in again while it is connected: there is a choice then too -----------------------
        def where(token):
            st, r = first_call(token)
            got = (r.get("result") or {}).get("structuredContent") or {}
            return got["workspace"]["name"] if st == 200 else (st, r.get("message"))

        def tool(token, name, **args):
            st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}, token)
            return st, (r.get("result") or {}).get("structuredContent") or r

        def posts(workspace):
            return [m["body"] for m in rest("GET", f"messages?workspace_id=eq.{workspace}&sender_kind=eq.agent&select=body", None, ann_token)[1]]

        def state(workspace):
            bot = bots(workspace, ann_token, "assistant")
            return bot and rest("GET", f"connectors?agent_id=eq.{bot[0]}&status=neq.revoked&select=id,status,away_since", None, ann_token)[1]

        MOVED = lambda x: x[0] == 401 and "sign in to Botdle again" in (x[1] or "")
        first_bot, general = bots(new, ann_token, "assistant"), rest("GET", f"channels?workspace_id=eq.{new}&name=eq.general&select=id", None, ann_token)[1][0]["id"]
        stay = SignIn(client, ann_token)
        st, r = choose(ann_token, client, new)
        same = stay.allow()
        check("its own workspace again: both sign-ins are where it was, with the same bot", st == 200 and [where(same), where(assistant)] == ["Newer"] * 2 and bots(new, ann_token, "assistant") == first_bot and not bots(old, ann_token, "assistant"), (st, r))
        name = rest("GET", f"workspaces?id=eq.{old}&select=name", None, ann_token)[1][0]["name"]
        go = SignIn(client, ann_token)
        st, r = choose(ann_token, client, old)
        check("another one can be chosen, and until the assistant has signed in nothing changes", st == 200 and where(assistant) == "Newer" and not bots(old, ann_token, "assistant") and state(new)[0]["away_since"] is None, (st, r))
        moved = go.allow()
        check("nor by the new sign-in alone, before its first call", where(assistant) == "Newer" and not bots(old, ann_token, "assistant"))
        with ThreadPoolExecutor(6) as pool:
            got = list(pool.map(where, [moved] * 6))
        check("its first calls, six at once: in the workspace that was chosen, with one bot", got == [name] * 6 and len(bots(old, ann_token, "assistant")) == 1, got)
        check("the sign-ins from before are told to sign in again", all(MOVED(where(x)) for x in (assistant, same)), (where(assistant), where(same)))
        st, r = tool(assistant, "post_message", channel="general", text="meant for the other workspace")
        check("and can't write: not there, not where they were", st == 401 and not posts(old) and not posts(new), (st, r))
        st, r = tool(moved, "post_message", channel="general", text="hello")
        check("the new one writes where it is", st == 200 and posts(old) == ["hello"] and not posts(new), (st, r))
        check("where it was, the page sees that the bot is away", state(new)[0]["away_since"] and state(new)[0]["status"] == "offline" and state(old)[0]["away_since"] is None, state(new))
        st, r = rest("POST", "messages", {"workspace_id": new, "channel_id": general, "sender_kind": "human", "sender_user_id": ann, "body": "@assistant are you there?"}, ann_token)
        assert st == 201, (st, r)
        st, r = tool(moved, "get_new_messages")
        check("what is said to it there does not come along", st == 200 and r["messages"] == [], (st, r))
        back = SignIn(client, ann_token)
        st, r = choose(ann_token, client, new)
        assert st == 200, (st, r)
        again = back.allow()
        st, r = tool(again, "get_new_messages")
        check("back: the same bot, and the message waited", st == 200 and [m["text"] for m in r["messages"]] == ["@assistant are you there?"] and bots(new, ann_token, "assistant") == first_bot, (st, r))
        check("no earlier sign-in comes back with it", all(MOVED(where(x)) for x in (assistant, same, moved)))

        # --- revoked, and signed in again: Auth asks nothing any more ---------------------------
        conn = state(new)[0]["id"]
        st, r = call("POST", f"{API}/owner/connectors/{conn}/revoke", {}, ann_token)
        assert st == 200, (st, r)
        again = SignIn(client, ann_token)
        check("allowed before: Auth goes on at once and names nobody", list(again.asked) == ["redirect_url"], again.asked)
        st, r = places(ann_token, authorization_id=again.id)
        check("the page still learns whom it is about, and the earlier choice", st == 200 and r["client"] == {"id": client, "name": "Assistant"} and r["chosen"] == new and r["connected"] is None, (st, r))
        st, r = places(bob_token, authorization_id=again.id)
        check("someone else doesn't: 404", st == 404, (st, r))
        st, r = choose(ann_token, client, old)
        assert st == 200, (st, r)
        token = again.allow()
        st, r = first_call(token)
        check("another workspace is chosen now, and the bot is made there", st == 200 and len(bots(old, ann_token, "assistant")) == 1, (st, r))

        # --- and once more, where it is: only the new sign-in counts from then on -----------------------
        ended = lambda x: x[0] == 401 and not MOVED(x)
        st, r = call("POST", f"{API}/owner/connectors/{state(old)[0]['id']}/revoke", {}, ann_token)
        assert st == 200, (st, r)
        check("ended: the sign-in is refused", ended(where(token)), where(token))
        newer = SignIn(client, ann_token)
        newest = newer.allow()
        got = [where(newest), where(token), where(again.renew()), where(newest), where(newer.renew())]
        check("signed in again: that one works, also renewed, and the one from before doesn't, renewed or not",
              [got[0], got[3], got[4]] == [name] * 3 and ended(got[1]) and ended(got[2]) and len(bots(old, ann_token, "assistant")) == 1, got)

        # --- a choice that is gone, and nowhere to go ------------------------------------------------
        join(bob_token, theirs, ann_token, ann, role="admin")
        client = register("Second")
        sign_in = SignIn(client, ann_token)
        st, r = choose(ann_token, client, theirs)
        check("where the person is an admin it can be chosen", st == 200, (st, r))
        token = sign_in.allow()
        st, r = call("POST", f"{API}/owner/members/{ann}/role", {"workspace_id": theirs, "role": "member"}, bob_token)
        assert st == 200, (st, r)
        st, r = first_call(token)
        check("no admin any more: refused with the reason, 403", st == 403 and "workspace_choose" in r.get("message", ""), (st, r))
        check("and no bot is anywhere", not any(bots(w, ann_token, "second") for w in (old, new, theirs)))
        cid, cid_token = person("cid")
        join(bob_token, theirs, cid_token, cid)
        st, r = places(cid_token, client)
        check("only a member elsewhere: the page is told so", st == 200 and r["workspaces"] == [] and r["problem"] == "workspace_needed", (st, r))
        st, r = first_call(SignIn(client, cid_token).allow())
        check("and the assistant too, 403", st == 403 and "workspace_needed" in r.get("message", ""), (st, r))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
