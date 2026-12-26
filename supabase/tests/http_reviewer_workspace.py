"""End-to-end check of scripts/reviewer-workspace.py over HTTP on a local Supabase stack (`supabase start`):
twice gives the same data, a bot that signed in since goes into #launch, and it changes nothing for an account
that is in another workspace or uses its own. Also what signing in with a password does without an account or an
invite.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_reviewer_workspace.py

Leaves its throwaway users in the scratch database. Never point it at the hosted project. Standard library only.
"""
import os
import shlex
import subprocess
import sys
import time

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../scripts/reviewer-workspace.py")
RUN = f"{int(time.time())}-{os.getpid()}"
PASSWORD = "reviewer-" + os.urandom(6).hex()


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def rest(path, user):
    return call("GET", f"{BASE}/rest/v1/{path}", None, user, headers={"apikey": KEY})[1]


def address(name):
    return f"reviewer-{name}-{RUN}@example.test"


def person(name):
    auth = call("POST", BASE + "/auth/v1/signup", {"email": address(name), "password": PASSWORD}, headers={"apikey": KEY})[1]
    return auth["access_token"], auth["user"]["id"]


def script(name, **env):
    return subprocess.run([sys.executable, SCRIPT], capture_output=True, text=True, env={
        **os.environ, "SUPABASE_URL": BASE, "SUPABASE_ANON_KEY": KEY, "REVIEWER_EMAIL": address(name), "REVIEWER_PASSWORD": PASSWORD, **env})


def everything(tok, ws):
    return {t: sorted(map(str, rest(f"{t}?{'id' if t == 'workspaces' else 'workspace_id'}=eq.{ws}&select={cols}", tok))) for t, cols in {
        "workspaces": "id,name", "channels": "id,name", "channel_briefs": "channel_id,goal,scope,done_when,notes,version", "agents": "id,handle", "channel_members": "channel_id,agent_id,user_id",
        "messages": "id,channel_id,sender_kind,idempotency_key,body:body_text,attachments"}.items()}


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    tok, me = person("one")
    r = script("one")
    check("the first run fills a new account", r.returncode == 0 and "messages: 12 added" in r.stdout, r.stdout + r.stderr)
    check("the password is not printed", PASSWORD not in r.stdout + r.stderr)
    mine = rest(f"workspace_members?user_id=eq.{me}&select=role,workspace:workspaces(id,name)", tok)
    check("one workspace, its own, with the fixed name", len(mine) == 1 and mine[0]["role"] == "owner" and mine[0]["workspace"]["name"] == "Botdle review", mine)
    ws = mine[0]["workspace"]["id"]
    ids = {c["name"]: c["id"] for c in rest(f"channels?workspace_id=eq.{ws}&select=id,name", tok)}
    check("#general and #launch", sorted(ids) == ["general", "launch"], ids)
    launch = rest(f"messages?channel_id=eq.{ids['launch']}&type=eq.text&select=id,body:body_text,attachments&order=created_at", tok)
    files = [(m["id"], a) for m in launch for a in m["attachments"]]
    check("ten messages in #launch, one with brief.md", len(launch) == 10 and [a["name"] for _, a in files] == ["brief.md"], launch)
    urls = call("POST", API + "/owner/attachments/urls", {"message_ids": [files[0][0]]}, tok)[1]["urls"]
    got = subprocess.run(["curl", "-fsS", BASE + "/storage/v1/" + urls[files[0][1]["path"]].split("/storage/v1/", 1)[1]], capture_output=True, text=True).stdout
    check("brief.md can be read and has the launch date", "January 29, 2027" in got, got)
    echo = lambda: rest(f"messages?channel_id=eq.{ids['general']}&sender_kind=eq.agent&select=body:body_text", tok)
    limit = time.monotonic() + 30
    while not echo() and time.monotonic() < limit:
        time.sleep(0.5)
    check("@echo answers in #general", len(echo()) == 1, echo())

    before = everything(tok, ws)
    r = script("one")
    check("the second run adds nothing", r.returncode == 0 and "messages: 0 added, 12 there already" in r.stdout and "added @" not in r.stdout, r.stdout + r.stderr)
    after = everything(tok, ws)
    check("and leaves the same data", before == after, [t for t in before if before[t] != after[t]])

    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "agent", "channel_ids": [ids["general"]]}, tok)[1]
    exchange(code["connect_code"])
    r = script("one")
    there = rest(f"channel_members?channel_id=eq.{ids['launch']}&kind=eq.agent&select=agent_id", tok)
    check("a bot that signed in since is added to #launch", r.returncode == 0 and there == [{"agent_id": code["agent"]["id"]}], (r.stdout + r.stderr, there))

    call("POST", f"{API}/owner/channels/{ids['launch']}/brief", {"goal": "mine"}, tok)
    r = script("one")
    goal = rest(f"channel_briefs?channel_id=eq.{ids['launch']}&select=goal", tok)
    check("what #launch is for stays as somebody wrote it", r.returncode == 0 and goal == [{"goal": "mine"}], (r.stdout + r.stderr, goal))

    # Accounts it must leave alone.
    other, _ = person("other")
    theirs = call("POST", API + "/owner/bootstrap", {}, other)[1]["workspace"]["id"]
    guest, guest_id = person("guest")
    join(other, theirs, guest, guest_id)
    before = everything(other, theirs)
    r = script("guest")
    check("a member of somebody's workspace: stops", r.returncode == 1 and "another workspace" in r.stderr, r.stdout + r.stderr)
    join(other, theirs, tok, me)
    r = script("one")
    check("its own workspace, but also in another: stops", r.returncode == 1 and "another workspace" in r.stderr, r.stdout + r.stderr)
    used, used_id = person("used")
    own = call("POST", API + "/owner/bootstrap", {}, used)[1]["workspace"]["id"]
    call("POST", f"{BASE}/rest/v1/channels", {"workspace_id": own, "name": "plans", "created_by": used_id}, used, headers={"apikey": KEY})
    was = everything(used, own)
    r = script("used")
    check("its own workspace, already in use: stops, nothing changed", r.returncode == 1 and "in use" in r.stderr and was == everything(used, own), r.stdout + r.stderr)
    paired, _ = person("paired")
    own = call("POST", API + "/owner/bootstrap", {}, paired)[1]["workspace"]
    [general] = rest(f"channels?workspace_id=eq.{own['id']}&name=eq.general&select=id", paired)
    exchange(call("POST", API + "/owner/connect", {"workspace_id": own["id"], "handle": "agent", "channel_ids": [general["id"]]}, paired)[1]["connect_code"])
    was = everything(paired, own["id"])
    r = script("paired")
    check("and so is one with nothing but a bot", r.returncode == 1 and "in use" in r.stderr and was == everything(paired, own["id"]), r.stdout + r.stderr)
    now = everything(other, theirs)
    check("the other person's workspace has the same channels, bots and messages of people",
          all(before[t] == now[t] for t in ("workspaces", "channels", "agents")) and not [m for m in now["messages"] if "'human'" in m], now)

    # Signing in with a password.
    people = lambda: sql("select count(*) from auth.users")
    had, seen = people(), []
    for email, password in ((address("one"), "not-it"), (address("nobody"), PASSWORD)):
        st, a = call("POST", BASE + "/auth/v1/token?grant_type=password", {"email": email, "password": password}, headers={"apikey": KEY})
        seen.append((st, a))
    check("a wrong password and an unknown address get the same answer", seen[0] == seen[1] and seen[0][0] == 400, seen)
    check("and no account is made", people() == had)
    late, late_id = person("late")
    sql("update private.invite_settings set required_from = now() - interval '1 hour'")
    try:
        r = script("late")
    finally:
        sql("update private.invite_settings set required_from = null")
    check("without an invite: stops, says so, and no workspace is made", r.returncode == 1 and "invite code" in r.stderr
          and not rest(f"workspace_members?user_id=eq.{late_id}&select=role", late), r.stdout + r.stderr)

    r = script("one", REVIEWER_PASSWORD="not-the-password")
    check("a wrong password: stops, and does not print it", r.returncode == 1 and "stopped:" in r.stderr and "not-the-password" not in r.stdout + r.stderr, r.stdout + r.stderr)
    for what, env in {"no address": {"SUPABASE_URL": "https://[x"}, "no port": {"SUPABASE_URL": "http://localhost:x"}, "a key that is none": {"SUPABASE_ANON_KEY": "鑰匙"}}.items():
        r = script("one", **env)
        check(f"{what}: one line that says so", r.returncode == 1 and r.stderr.startswith("stopped:") and len(r.stderr.splitlines()) == 1, r.stderr)
    r = script("one", REVIEWER_PASSWORD="")
    check("without a password it says which variable", r.returncode == 1 and "REVIEWER_PASSWORD" in r.stderr, r.stderr)
    r = script("one", SUPABASE_URL="http://hub.example")
    check("an address without https is refused", r.returncode == 1 and "https" in r.stderr, r.stderr)
    print(f"{sum(ok for _, ok in results)}/{len(results)} passed")
    return 0 if all(ok for _, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main())
