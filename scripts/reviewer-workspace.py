"""Fill the workspace of the account that directory reviewers sign in with. The steps around it: docs/reviewer-account.md.

    export SUPABASE_URL=https://<project>.supabase.co
    export SUPABASE_ANON_KEY=<publishable key>
    export REVIEWER_EMAIL=<the test account's address>
    read -rs REVIEWER_PASSWORD && export REVIEWER_PASSWORD
    python3 scripts/reviewer-workspace.py

It signs in as that account and can do only what the account can. It works on one workspace: the
one the account owns, named "Botdle review". It stops, and changes nothing, when the account is in
any other workspace. Run it again at any time: what is there stays, what is missing is added, and
every bot that has signed in since is added to #launch. While the project asks for a human check at
sign-in (CAPTCHA protection), it cannot sign in and says what to do. Standard library only.
"""
import http.client
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

NAME = "Botdle review"
NEW = ("My workspace", "我的工作區")  # what Botdle calls a new workspace
BRIEF = {
    "goal": "Launch Paper Lantern, a made-up reading app",
    "scope": "The announcement and the launch day. Not the app itself",
    "done_when": "The announcement is out and the first questions are answered",
    "notes": "Everything here is sample data",
}
FILE = ("brief.md", "text/markdown", """# Paper Lantern: launch brief

Sample data. Paper Lantern is not a real product.

- Launch date: Friday, January 29, 2027
- Audience: people who read on their phone before sleep
- Message: a reading light that turns itself down
- Channels: the blog post first, then the newsletter
- Not in this launch: the tablet version
""")
# (key, channel, text, with the file). The key is what makes a second run find the message: never change one.
MESSAGES = [
    ("hello", "general", "Welcome! This workspace holds sample data for trying Botdle.", False),
    ("echo", "general", "@echo hello", False),
    ("start", "launch", "Let's plan the launch of Paper Lantern here.", False),
    ("brief", "launch", "The brief is attached. It has the launch date, the audience and the message.", True),
    ("post", "launch", "The blog post goes out first, at 9:00. The newsletter follows an hour later.", False),
    ("title", "launch", "Two titles for the post: “A light that reads along” or “Good night, screen”.", False),
    ("choice", "launch", "The first title is clearer. Let's take “A light that reads along”.", False),
    ("pictures", "launch", "We still need three screenshots: the shelf, the reading page and the dimmed light.", False),
    ("two", "launch", "The shelf and the reading page are done. The dimmed light is missing.", False),
    ("faq", "launch", "Questions we expect: does it work offline, and is there a tablet version?", False),
    ("answers", "launch", "Offline: yes. Tablet: not in this launch.", False),
    ("last", "launch", "Nobody publishes the announcement before it is approved in this channel.", False),
]
# A script has no page to show the check on, so it can bring no token of it.
HUMAN_CHECK = ("the project asks for a human check at sign-in, which a script cannot pass. In the Supabase Dashboard, under "
               "Authentication → Attack Protection, switch off “Enable Captcha protection”, run this again, then switch it back on")


class Stop(Exception):
    pass


def settings():
    got = {name: os.environ.get(name, "").strip() for name in ("SUPABASE_URL", "SUPABASE_ANON_KEY", "REVIEWER_EMAIL")}
    got["REVIEWER_PASSWORD"] = os.environ.get("REVIEWER_PASSWORD", "")
    missing = [name for name, value in got.items() if not value]
    if missing:
        raise Stop("set " + ", ".join(missing))
    try:
        base = urllib.parse.urlsplit(got["SUPABASE_URL"])
        got["SUPABASE_ANON_KEY"].encode("ascii")
    except ValueError:
        raise Stop("SUPABASE_URL or SUPABASE_ANON_KEY is not one") from None
    if base.scheme != "https" and not (base.scheme == "http" and base.hostname in ("127.0.0.1", "localhost")):
        raise Stop("SUPABASE_URL must start with https://")
    return got["SUPABASE_URL"].rstrip("/"), got["SUPABASE_ANON_KEY"], got["REVIEWER_EMAIL"], got["REVIEWER_PASSWORD"]


class Hub:
    def __init__(self, base, key):
        self.base, self.headers = base, {"apikey": key}

    def send(self, method, url, data=None, headers=None):
        req = urllib.request.Request(url, method=method, data=data, headers=headers or {})
        what = f"{method} {urllib.parse.urlsplit(url).path}"
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            try:
                got = json.loads(e.read())
                why = got.get("message") or got.get("msg") or got.get("error") or ""
                if got.get("error_code") == "captcha_failed":
                    why = HUMAN_CHECK
            except (ValueError, AttributeError):
                why = ""
            raise Stop(why if why == HUMAN_CHECK else f"{what}: {e.code} {why}") from None
        except (ValueError, http.client.HTTPException):
            raise Stop(f"SUPABASE_URL is no address of a Supabase project: {self.base}") from None
        except OSError as e:
            raise Stop(f"no answer from {self.base}: {getattr(e, 'reason', e)}") from None

    def call(self, method, path, body=None):
        raw = self.send(method, self.base + path, None if body is None else json.dumps(body).encode(),
                        {**self.headers, "Content-Type": "application/json", "Prefer": "return=representation"})
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            raise Stop(f"{self.base} does not answer like a Supabase project") from None

    def sign_in(self, email, password):
        got = self.call("POST", "/auth/v1/token?grant_type=password", {"email": email, "password": password})
        if not isinstance(got, dict) or "access_token" not in got:
            raise Stop(f"{self.base} does not answer like a Supabase project")
        self.headers["Authorization"] = "Bearer " + got["access_token"]
        return got["user"]["id"]

    def rows(self, table, **query):
        return self.call("GET", f"/rest/v1/{table}?" + urllib.parse.urlencode(query))

    def add(self, table, **row):
        return self.call("POST", f"/rest/v1/{table}", row)[0]

    def owner(self, path, body):
        return self.call("POST", "/functions/v1/api/owner/" + path, body)


def workspace(hub, me):
    """The one workspace this may touch, or Stop."""
    mine = hub.rows("workspace_members", select="role,workspace:workspaces(id,name)", user_id="eq." + me)
    if not mine:
        try:
            made = hub.owner("bootstrap", {"lang": "en"})["workspace"]
        except Stop as e:
            if "invite_required" in str(e):
                raise Stop("this account has no invite yet: sign in on the web page once and enter an invite code") from None
            raise
        mine = [{"role": "owner", "workspace": made}]
    if len(mine) != 1 or mine[0]["role"] != "owner":
        raise Stop("this account is in another workspace: use an account that is only for reviewers")
    ws = mine[0]["workspace"]
    if ws["name"] == NAME:
        return ws["id"]
    # A new one, from the first sign-in on the page. Anything already done in it means that it is somebody's own.
    used = (ws["name"] not in NEW or len(hub.rows("workspace_members", select="user_id", workspace_id="eq." + ws["id"])) != 1
            or [c["name"] for c in hub.rows("channels", select="name", workspace_id="eq." + ws["id"])] != ["general"]
            or [a for a in hub.rows("agents", select="handle", workspace_id="eq." + ws["id"]) if a["handle"] != "echo"]
            or hub.rows("messages", select="id", workspace_id="eq." + ws["id"], sender_kind="eq.human", limit=1))
    if used:
        raise Stop(f"the workspace of this account is in use and not named “{NAME}”: nothing was changed")
    hub.owner("workspaces/rename", {"workspace_id": ws["id"], "name": NAME})
    print(f"named the workspace “{NAME}”")
    return ws["id"]


def channels(hub, me, ws):
    have = {c["name"]: c for c in hub.rows("channels", select="id,name,paused_at,archived_at", workspace_id="eq." + ws)}
    for name in ("general", "launch"):
        if name not in have:
            have[name] = hub.add("channels", workspace_id=ws, name=name, created_by=me)
            print(f"made #{name}")
        if have[name].get("paused_at") or have[name].get("archived_at"):
            raise Stop(f"#{name} is paused or archived: open it again on the web page first")
    return {name: have[name]["id"] for name in ("general", "launch")}


def bots(hub, me, ws, ids):
    """The built-in @echo in #general, and every other connected bot in #launch."""
    agents = hub.rows("agents", select="id,handle,connectors(status,revoked_at)", workspace_id="eq." + ws)
    there = {(m["channel_id"], m["agent_id"]) for m in hub.rows("channel_members", select="channel_id,agent_id", workspace_id="eq." + ws, kind="eq.agent")}
    echo = next((a for a in agents if a["handle"] == "echo"), None)
    if not echo or (ids["general"], echo["id"]) not in there:
        hub.owner("hosted-echo", {"workspace_id": ws, "channel_ids": [ids["general"]]})
        print("added @echo to #general")
    for a in agents:
        if a is echo or (ids["launch"], a["id"]) in there or not any(not c["revoked_at"] for c in a["connectors"]):
            continue
        hub.add("channel_members", workspace_id=ws, channel_id=ids["launch"], kind="agent", agent_id=a["id"], permission="post", added_by=me)
        print(f"added @{a['handle']} to #launch")


def upload(hub, channel):
    name, mime, text = FILE
    data = text.encode()
    slot = hub.owner("attachments", {"channel_id": channel, "name": name, "mime": mime, "size": len(data)})
    url = slot["upload_url"]
    if slot.get("token"):  # Supabase Storage: at the project's own address, which a local stack does not know
        url = hub.base + "/storage/v1/" + url.split("/storage/v1/", 1)[1]
    hub.send("PUT", url, data, slot["headers"])
    return slot["attachment"]


def messages(hub, me, ws, ids):
    said = {m["idempotency_key"] for m in hub.rows("messages", select="idempotency_key", workspace_id="eq." + ws,
                                                  sender_user_id="eq." + me, idempotency_key="like.reviewer-sample-*")}
    new = [m for m in MESSAGES if "reviewer-sample-" + m[0] not in said]
    for key, channel, body, with_file in new:
        hub.add("messages", workspace_id=ws, channel_id=ids[channel], sender_kind="human", sender_user_id=me,
                idempotency_key="reviewer-sample-" + key, body=body, attachments=[upload(hub, ids[channel])] if with_file else [])
    print(f"messages: {len(new)} added, {len(MESSAGES) - len(new)} there already")


def main():
    base, key, email, password = settings()
    hub = Hub(base, key)
    me = hub.sign_in(email, password)
    try:
        ws = workspace(hub, me)
        ids = channels(hub, me, ws)
        if not hub.rows("channel_briefs", select="channel_id", channel_id="eq." + ids["launch"]):
            hub.owner(f"channels/{ids['launch']}/brief", BRIEF)
        bots(hub, me, ws, ids)
        messages(hub, me, ws, ids)
    finally:
        hub.call("POST", "/auth/v1/logout?scope=local")
    print("done")


if __name__ == "__main__":
    try:
        main()
    except Stop as e:
        sys.exit(f"stopped: {e}")
