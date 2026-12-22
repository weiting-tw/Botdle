"""End-to-end check of the attachment clean-up on a local Supabase stack
(`supabase start`): uploads files as a bot, sends one, makes some look old,
runs the pg_cron job's SQL and checks which files Storage still serves. Also
checks what get_attachment (MCP) answers for a malformed path.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_attachment_sweep.py

Sets the Vault secret botdle_api_url to the stack's own address if it is not
set (DB_API_URL changes it). Leaves its throwaway user in the scratch database.
Never point it at the hosted project. Standard library only.
"""
import os
import shlex
import subprocess
import sys
import time
import urllib.request

from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
DB_API_URL = os.environ.get("DB_API_URL", "http://kong:8000/functions/v1/api")
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100


def sql(q):
    r = subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True)
    return r.stdout.strip()


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email = f"sweep-check-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "sweep-" + os.urandom(6).hex()},
                   headers={"apikey": KEY})
    owner = auth["access_token"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    gen = sql(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "sweep", "channel_ids": [gen]}, owner)[1]
    tok = exchange(code["connect_code"])[1]["token"]

    def upload(name):
        st, slot = call("POST", API + "/v1/attachments", {"channel_id": gen, "name": name, "mime": "image/png",
                                                          "size": len(PNG)}, tok)
        assert st == 200, slot
        # The slot's URL uses the address the function sees; go through ours.
        url = BASE + "/storage/v1/" + slot["upload_url"].split("/storage/v1/", 1)[1]
        urllib.request.urlopen(urllib.request.Request(url, data=PNG, method="PUT", headers=slot["headers"]), timeout=30)
        return slot["attachment"]

    old, old2, old_sent, new = (upload(n) for n in ("old.png", "old2.png", "old-sent.png", "new.png"))
    st, r = call("POST", API + "/v1/messages", {"channel_id": gen, "body": "x", "attachments": [old_sent]}, tok)
    check("a message with a file is sent", st == 200, (st, r))
    sql(f"update storage.objects set created_at = now() - interval '25 hours' "
        f"where name in ('{old['path']}', '{old2['path']}', '{old_sent['path']}')")

    st, r = call("POST", API + "/internal/attachments/sweep", {}, "wrong")
    check("clean-up with a wrong key is 401", st == 401, (st, r))
    st, r = call("POST", API + "/internal/attachments/sweep", {})
    check("clean-up without a key is 401", st == 401, (st, r))

    sql(f"select vault.create_secret('{DB_API_URL}', 'botdle_api_url') "
        "where not exists (select 1 from vault.secrets where name = 'botdle_api_url')")
    command = sql("select command from cron.job where jobname = 'botdle-attachment-sweep'")
    req = sql(command)
    answer = ""
    end = time.time() + 30
    while not answer and time.time() < end:
        time.sleep(0.5)
        answer = sql(f"select coalesce(status_code::text, error_msg) || ' ' || coalesce(content, '') "
                     f"from net._http_response where id = {req}")
    check("the cron job's call is answered 200", answer.startswith("200 "), answer)

    def exists(a):
        return sql(f"select count(*) from storage.objects where bucket_id = 'attachments' and name = '{a['path']}'") == "1"

    check("old files on no message are deleted", not exists(old) and not exists(old2))
    check("old file on a message is kept", exists(old_sent))
    check("new file on no message is kept", exists(new))

    def get_attachment(path):
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                   "params": {"name": "get_attachment", "arguments": {"path": path}}}, tok)
        return st, r["result"].get("isError", False), r["result"]["content"][-1]["text"]

    r = get_attachment(f"{ws}/{'-' * 36}/{'-' * 36}-x.png")
    check("get_attachment with malformed ids is a bad request", r[1] and r[2].startswith("bad request"), r)
    r = get_attachment(old["path"])
    check("get_attachment of a file that is gone is not found", r[1] and r[2].startswith("not found"), r)
    r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                           "params": {"name": "get_attachment", "arguments": {"path": old_sent["path"]}}}, tok)[1]
    check("get_attachment of a sent file still returns the image",
          r["result"]["content"][0]["type"] == "image", str(r)[:200])

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
