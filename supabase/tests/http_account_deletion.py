"""scripts/delete-account.py from start to end on a local Supabase stack (`supabase start`),
with Auth and Storage: people, files, a bot, a token from before, stops halfway, what the
person can do in between, and cancelling.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_account_deletion.py

Leaves throwaway users in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import base64
import hashlib
import hmac
import http.server
import json
import os
import pathlib
import shlex
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "support"))
from http_confirm_first import add, enter, mail_sign_in  # noqa: E402
from passkey import Device  # noqa: E402
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "super-secret-jwt-token-with-at-least-32-characters-long")   # every local stack's
SCRIPT = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "delete-account.py"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def signed(claims):
    def part(b):
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    head = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps(claims).encode())
    return head + "." + part(hmac.new(JWT_SECRET.encode(), head.encode(), hashlib.sha256).digest())


def through_client(token, client):
    """The same sign-in as an OAuth client gets it after the consent page."""
    body = token.split(".")[1]
    return signed({**json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))), "client_id": client})


SERVICE = signed({"role": "service_role", "exp": int(time.time()) + 3600})


def run(account, *args, typed=None, base=BASE):
    r = subprocess.run([sys.executable, str(SCRIPT), account, *args], input=(typed if typed is not None else account) + "\n",
                       capture_output=True, text=True, timeout=120, env={**os.environ, "SUPABASE_URL": base, "SUPABASE_SECRET_KEY": SERVICE})
    return r.returncode, r.stdout + r.stderr


def cancelled_meanwhile(email):
    """--delete, and someone else's --cancel that is through when the first files go: what both said."""
    said = []

    class Between(http.server.BaseHTTPRequestHandler):
        def pass_on(self):
            if self.command == "DELETE" and self.path.startswith("/storage/") and not said:
                said.append(run(email, "--cancel"))
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0)) or None
            headers = {k: v for k, v in self.headers.items() if k.lower() in ("apikey", "authorization", "content-type")}
            try:
                r = urllib.request.urlopen(urllib.request.Request(BASE + self.path, data=body, method=self.command, headers=headers), timeout=60)
            except urllib.error.HTTPError as e:
                r = e
            answer = r.read()
            self.send_response(r.status)
            self.send_header("Content-Type", r.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)
        do_GET = do_POST = do_DELETE = pass_on

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Between)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        return run(email, "--delete", "--workspace", sql(f"select w.id from public.workspaces w join auth.users u on u.id = w.owner_id where u.email = '{email}'"),
                   base=f"http://127.0.0.1:{server.server_port}"), said[0] if said else None
    finally:
        server.shutdown()


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    def person(name):
        email = f"{name}-{int(time.time())}-{os.getpid()}@deletion.example.test"
        st, r = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "deletion-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return email, r["access_token"], r["user"]["id"]

    def workspace(tok):
        ws = call("POST", API + "/owner/bootstrap", {}, tok)[1]["workspace"]["id"]
        return ws, sql(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")

    def bot(tok, ws, ch, handle):
        code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [ch]}, tok)[1]
        return exchange(code["connect_code"])[1]["token"]

    def send_file(bot_tok, ch, name):
        st, slot = call("POST", API + "/v1/attachments", {"channel_id": ch, "name": name, "mime": "image/png", "size": len(PNG)}, bot_tok)
        assert st == 200, (st, slot)
        url = BASE + "/storage/v1/" + slot["upload_url"].split("/storage/v1/", 1)[1]
        urllib.request.urlopen(urllib.request.Request(url, data=PNG, method="PUT", headers=slot["headers"]), timeout=30)
        st, r = call("POST", API + "/v1/messages", {"channel_id": ch, "body": "x", "attachments": [slot["attachment"]]}, bot_tok)
        assert st == 200, (st, r)

    def files(ws):
        return int(sql(f"select count(*) from storage.objects where name like '{ws}/%'"))

    def there(uid):
        return sql(f"select count(*) from auth.users where id = '{uid}'") == "1"

    def read(tok, table):
        st, r = call("GET", f"{BASE}/rest/v1/{table}?select=*", None, tok, headers={"apikey": KEY})
        return len(r) if st == 200 else 0

    _, owner, _ = person("owner")
    ws, gen = workspace(owner)
    email, ann, ann_id = person("ann")
    gone = [email]
    own, own_gen = workspace(ann)
    join(owner, ws, ann, ann_id, "admin")
    phone = Device()
    st, r = add(mail_sign_in(email)[1]["access_token"], phone)

    def passkeys(uid):
        return int(sql(f"select count(*) from auth.webauthn_credentials where user_id = '{uid}'"))
    check("a person with a passkey, which signs in", st == 200 and passkeys(ann_id) == 1 and enter(phone)[0] == 200, (st, r))
    own_bot, ws_bot = bot(ann, own, own_gen, "mine"), bot(ann, ws, gen, "guest")
    for i in range(3):
        send_file(own_bot, own_gen, f"{i}.png")
    send_file(ws_bot, gen, "kept.png")
    st, _ = call("POST", BASE + "/rest/v1/messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": ann_id, "body": "said"},
                 ann, headers={"apikey": KEY})
    check("before: ann writes and reads", st == 201 and read(ann, "messages") > 0, st)

    code, out = run(email)
    check("without --delete it only shows", code == 0 and own in out and "3 files" in out and there(ann_id), out)
    code, out = run(email, "--delete", "--workspace", own, typed="yes")
    check("a wrong answer deletes nothing", code == 1 and there(ann_id) and files(own) == 3, out)
    code, out = run(email, "--delete")
    check("an owned workspace has to be named", code == 1 and "workspace_owned" in out and there(ann_id) and files(own) == 3, out)
    code, out = run(email, "--delete", "--workspace", own)
    check("deleted", code == 0 and "Done." in out and not there(ann_id), out)
    check("and with the account its passkey: it signs in nowhere", passkeys(ann_id) == 0 and enter(phone)[0] == 400, (passkeys(ann_id), enter(phone)))
    check("the key is not printed", SERVICE not in out)
    check("the files of the workspace are gone, the others stay", files(own) == 0 and files(ws) == 1)
    st, r = call("POST", API + "/v1/heartbeat", {}, ws_bot)
    check("the bot's token is refused", st == 401, (st, r))
    check("the token from before reads nothing", all(read(ann, t) == 0 for t in ("workspaces", "channels", "messages", "workspace_members", "agents", "audit_log")))
    st, r = call("POST", API + "/owner/bootstrap", {}, ann)
    check("and makes no workspace", st >= 400 and sql(f"select count(*) from public.workspaces where owner_id = '{ann_id}'") == "0", (st, r))
    check("what ann said stays, without a name", sql(f"select count(*) from public.messages where channel_id = '{gen}' and body = 'said' and sender_user_id is null") == "1")
    code, out = run(ann_id, "--delete")
    check("once more by id: nothing left to do", code == 0 and "Done." in out, out)
    code, out = run(email, "--delete")
    check("the address is unknown now", code == 1 and "no such account" in out, out)

    # Stops halfway: after the database's part, and after the account.
    email, ben, ben_id = person("ben")
    gone.append(email)
    own, own_gen = workspace(ben)
    send_file(bot(ben, own, own_gen, "mine"), own_gen, "a.png")
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_account", {"p_user_id": ben_id, "p_workspaces": [own]}, SERVICE, headers={"apikey": SERVICE})
    check("the database's part alone", st == 200 and there(ben_id) and files(own) == 1, (st, r))
    code, out = run(email, "--delete")
    check("the script finishes it", code == 0 and not there(ben_id) and files(own) == 0, out)
    email, cat, cat_id = person("cat")
    gone.append(email)
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_account", {"p_user_id": cat_id}, SERVICE, headers={"apikey": SERVICE})
    st2, r2 = call("DELETE", BASE + "/auth/v1/admin/users/" + cat_id, None, SERVICE, headers={"apikey": SERVICE})
    code, out = run(cat_id, "--delete")
    check("by id when only the last step is missing", (st, st2, code) == (200, 200, 0) and "Done." in out, (st, r, st2, r2, out))

    # Other people in the workspace.
    email, dan, dan_id = person("dan")
    gone.append(email)
    shared, _ = workspace(dan)
    eve_email, eve, eve_id = person("eve")
    join(dan, shared, eve, eve_id)
    code, out = run(email, "--delete", "--workspace", shared)
    check("other people in it: refused", code == 1 and "workspace_shared" in out and there(dan_id) and read(eve, "workspaces") == 1, out)
    code, out = run(email, "--delete", "--shared-workspace", shared)
    check("unless that is said", code == 0 and not there(dan_id) and there(eve_id), out)

    # Three workspaces of one's own.
    email, joy, joy_id = person("joy")
    gone.append(email)
    three = [workspace(joy)[0]]
    for name in ("Tea house", "Book club"):
        st, r = call("POST", API + "/owner/workspaces/create", {"name": name, "request_id": str(uuid.uuid4())}, joy)
        assert st == 200, (st, r)
        three.append(r["workspace"]["id"])
    for w in three:
        g = sql(f"select id from public.channels where workspace_id = '{w}' and name = 'general'")
        send_file(bot(joy, w, g, "mine"), g, "a.png")
    named = [a for w in three for a in ("--workspace", w)]
    code, out = run(email)
    lines = [line for line in out.splitlines() if line.startswith("owns ")]
    check("each of three workspaces is shown by its name", code == 0 and len(lines) == 3 and all(w in line and f"  {n}: 0 other people" in line and "1 files" in line
          for w, n, line in zip(three, ("My workspace", "Tea house", "Book club"), lines)), out)
    code, out = run(email, "--delete", *named[:4])
    check("one that is not named stops it, by its name", code == 1 and "workspace_owned" in out and f"{three[2]} (Book club)" in out and all(files(w) == 1 for w in three), out)
    code, out = run(email, "--delete", *named)
    check("named, all three go, with their files", code == 0 and "deleted 3 workspaces" in out and "deleted 3 files" in out and "Done." in out and not there(joy_id)
          and not any(files(w) for w in three) and sql(f"select count(*) from public.workspaces where owner_id = '{joy_id}'") == "0", out)

    # Cancelled while the deletion still runs somewhere else.
    ida_email, ida, ida_id = person("ida")
    own, own_gen = workspace(ida)
    send_file(bot(ida, own, own_gen, "mine"), own_gen, "a.png")
    (code, out), other = cancelled_meanwhile(ida_email)
    check("cancelled while it runs: the cancel says so", other and other[0] == 0 and "can be used again" in other[1], other)
    check("and the deletion stops before the account", code == 1 and "cancelled meanwhile" in out and "Done." not in out and there(ida_id), out)
    check("which can be used again", call("POST", API + "/owner/bootstrap", {}, ida)[0] == 200)

    # Between the database's part and the end, with a login that still works.
    def database_part(uid, *own):
        st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_account", {"p_user_id": uid, "p_workspaces": list(own)}, SERVICE, headers={"apikey": SERVICE})
        assert st == 200, (st, r)

    def rest_workspace(tok, uid):
        return call("POST", BASE + "/rest/v1/workspaces", {"name": "one more", "owner_id": uid}, tok, headers={"apikey": KEY})

    def mcp(tok):
        return call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, tok)

    def works(bot_tok):
        return call("POST", API + "/v1/heartbeat", {}, bot_tok)[0] == 200

    def has(uid):
        return sql(f"""select (select count(*) from public.workspaces where owner_id = '{uid}'), (select count(*) from public.workspace_members where user_id = '{uid}'),
            (select count(*) from public.pairing_codes where approved_by = '{uid}' and status = 'approved'),
            (select count(*) from public.connectors where paired_by = '{uid}' and status <> 'revoked'), (select count(*) from private.mcp_connectors where user_id = '{uid}')""")

    def deleting(answer):
        return answer[0] == 403 and "account_deleting" in json.dumps(answer[1])

    client = str(uuid.uuid4())
    sql(f"""insert into auth.oauth_clients (id, client_name, registration_type, redirect_uris, grant_types, token_endpoint_auth_method)
        values ('{client}', 'agent', 'dynamic', 'http://localhost/cb', 'authorization_code', 'none')""")
    email, fay, fay_id = person("fay")
    gone.append(email)
    own, own_gen = workspace(fay)
    join(owner, ws, fay, fay_id, "admin")
    bots = [bot(fay, own, own_gen, "mine"), bot(fay, ws, gen, "fays")]
    unused = [call("POST", API + "/owner/connect", {"workspace_id": w, "handle": "later", "channel_ids": [c]}, fay)[1]["connect_code"] for w, c in ((own, own_gen), (ws, gen))]
    pair = call("POST", API + "/v1/pair/start", {"name": "paired"})[1]
    st, r = call("POST", API + "/owner/pair/approve", {"user_code": pair["user_code"], "workspace_id": ws, "handle": "paired", "channel_ids": [gen]}, fay)
    unused.append(pair["device_code"])
    agent = through_client(fay, client)
    st2, r2 = mcp(agent)
    # The fourth connector is the echo bot a new workspace comes with.
    check("before: two bots, three codes nobody used yet, an agent signed in through OAuth",
          st == 200 and st2 == 200 and all(map(works, bots)) and has(fay_id) == "1|2|3|4|1", (st, st2, has(fay_id)))
    _, gil, _ = person("gil")
    theirs, theirs_gen = workspace(gil)
    invite = call("POST", API + "/owner/workspace-invites/create", {"workspace_id": theirs, "role": "admin", "channel_ids": [theirs_gen]}, gil)[1]["token"]
    late = call("POST", API + "/v1/pair/start", {"name": "late"})[1]
    database_part(fay_id, own)
    check("being deleted: the login itself still works", call("GET", BASE + "/auth/v1/user", None, fay, headers={"apikey": KEY})[0] == 200)
    for name, answer in (("a workspace through REST", rest_workspace(fay, fay_id)),
                         ("a workspace through the API", call("POST", API + "/owner/bootstrap", {}, fay)),
                         ("joining another workspace", call("POST", API + "/owner/workspace-invites/accept", {"token": invite}, fay))):
        check(f"being deleted: {name} is refused", deleting(answer), answer)
    # Where the person would be admin now, had joining worked.
    for name, answer in (("a connect code", call("POST", API + "/owner/connect", {"workspace_id": theirs, "handle": "new", "channel_ids": [theirs_gen]}, fay)),
                         ("approving a pairing code", call("POST", API + "/owner/pair/approve", {"user_code": late["user_code"], "workspace_id": theirs, "handle": "late", "channel_ids": [theirs_gen]}, fay)),
                         ("a new name", call("POST", API + "/owner/me/name", {"workspace_id": theirs, "name": "Fay again"}, fay)),
                         ("an agent signed in through OAuth", mcp(agent))):
        check(f"being deleted: {name} is refused", answer[0] >= 400, answer)
    check("being deleted: and that agent is told why", deleting(mcp(agent)), mcp(agent))
    tries = [exchange(c) for c in unused + [late["device_code"]]]
    check("being deleted: no code gives a token", not any((r or {}).get("token") for _, r in tries), tries)
    check("being deleted: nothing was made", has(fay_id) == "0|0|0|0|0", has(fay_id))
    check("being deleted: the bots are refused", not any(map(works, bots)))
    code, out = run(email, "--delete", "--workspace", str(uuid.uuid4()))
    check("a stop now says the account stays closed", code == 1 and "not_theirs" in out and "stays closed" in out, out)
    code, out = run(email, "--delete")
    check("the script finishes, Auth does not refuse", code == 0 and "Done." in out and not there(fay_id), out)
    tries = [exchange(c) for c in unused]
    check("no code and no bot of the person works after that", not any((r or {}).get("token") for _, r in tries) and not any(map(works, bots)), tries)

    # Cancelling.
    email, hal, hal_id = person("hal")
    gone.append(email)
    code, out = run(email, "--cancel")
    check("nothing to cancel: says so", code == 1 and "not being deleted" in out and "stays closed" not in out, out)
    own, own_gen = workspace(hal)
    old_bot = bot(hal, own, own_gen, "mine")
    send_file(old_bot, own_gen, "a.png")
    code, out = run(email, "--delete", "--cancel")
    check("not both at once", code == 2 and there(hal_id), out)
    code, out = run(email, "--delete")
    check("a stop before anything was deleted does not say closed", code == 1 and "workspace_owned" in out and "stays closed" not in out, out)
    database_part(hal_id, own)
    check("being deleted: closed", deleting(rest_workspace(hal, hal_id)) and files(own) == 1)
    code, out = run(email, "--cancel")
    check("cancelled, and says what does not come back", code == 0 and "can be used again" in out and "does not come back" in out and there(hal_id), out)
    check("the deleted workspace's files are gone", "deleted 1 files" in out and files(own) == 0, out)
    second, second_gen = workspace(hal)
    st, r = rest_workspace(hal, hal_id)
    third = sql(f"select id from public.workspaces where owner_id = '{hal_id}' and id <> '{second}'")
    check("the login makes workspaces again", st == 201 and third, (st, r))
    new_bot = bot(hal, second, second_gen, "mine")
    st, r = call("POST", API + "/owner/me/name", {"workspace_id": second, "name": "Hal"}, hal)
    check("and has a name and a bot in it; the old bot stays out", st == 200 and works(new_bot) and not works(old_bot), (st, r))
    send_file(new_bot, second_gen, "b.png")
    code, out = run(email, "--cancel")
    check("cancelling again takes nothing new", code == 0 and "deleted 0 files" in out and files(second) == 1 and works(new_bot), out)
    # Cancelled in the database, then a stop before the files.
    database_part(hal_id, second, third)
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_account_cancel", {"p_user_id": hal_id}, SERVICE, headers={"apikey": SERVICE})
    left = files(second)
    code, out = run(email, "--cancel")
    check("a cancel that stopped before the files is finished", (st, left, code, files(second)) == (200, 1, 0, 0), (st, r, left, out))
    last, _ = workspace(hal)
    code, out = run(email, "--delete", "--workspace", last)
    check("a later deletion completes", code == 0 and "Done." in out and not there(hal_id), out)
    code, out = run(hal_id, "--cancel")
    check("too late to cancel: refused", code == 1 and "account_gone" in out and "stays closed" not in out, out)

    # No table of any schema has the address of someone who is gone. Eve is still here: the search finds her.
    def tables_with(address):
        return sql(f"""select t from (select format('%I.%I', n.nspname, c.relname) t, (xpath('//n/text()',
              query_to_xml(format('select count(*) as n from %I.%I x where strpos(lower(x::text), %L) > 0', n.nspname, c.relname, lower('{address}')), false, false, '')))[1]::text::bigint found
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'm') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema') s where found > 0 order by t""").split()
    check("the search finds an address", {"auth.users", "auth.audit_log_entries"} <= set(tables_with(eve_email)), tables_with(eve_email))
    left = {a: tables_with(a) for a in gone}
    check("no table has the addresses of the deleted", len(gone) == 7 and not any(left.values()), left)

    failed = [n for n, ok in results if not ok]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
