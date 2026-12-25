"""scripts/delete-account.py from start to end on a local Supabase stack (`supabase start`),
with Auth and Storage: people, files, a bot, a token from before, and stops halfway.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_account_deletion.py

Leaves throwaway users in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import base64
import hashlib
import hmac
import json
import os
import pathlib
import shlex
import subprocess
import sys
import time
import urllib.request

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "super-secret-jwt-token-with-at-least-32-characters-long")   # every local stack's
SCRIPT = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "delete-account.py"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def service_key():
    def part(b):
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    head = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps({"role": "service_role", "exp": int(time.time()) + 3600}).encode())
    return head + "." + part(hmac.new(JWT_SECRET.encode(), head.encode(), hashlib.sha256).digest())


SERVICE = service_key()


def run(account, *args, typed=None):
    r = subprocess.run([sys.executable, str(SCRIPT), account, *args], input=(typed if typed is not None else account) + "\n",
                       capture_output=True, text=True, timeout=120, env={**os.environ, "SUPABASE_URL": BASE, "SUPABASE_SECRET_KEY": SERVICE})
    return r.returncode, r.stdout + r.stderr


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

    # No table of any schema has the address of someone who is gone. Eve is still here: the search finds her.
    def tables_with(address):
        return sql(f"""select t from (select format('%I.%I', n.nspname, c.relname) t, (xpath('//n/text()',
              query_to_xml(format('select count(*) as n from %I.%I x where strpos(lower(x::text), %L) > 0', n.nspname, c.relname, lower('{address}')), false, false, '')))[1]::text::bigint found
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'm') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema') s where found > 0 order by t""").split()
    check("the search finds an address", {"auth.users", "auth.audit_log_entries"} <= set(tables_with(eve_email)), tables_with(eve_email))
    left = {a: tables_with(a) for a in gone}
    check("no table has the addresses of the deleted", len(gone) == 4 and not any(left.values()), left)

    failed = [n for n, ok in results if not ok]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
