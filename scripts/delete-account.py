"""Delete a Botdle account, for the operator. The steps around it: docs/account-deletion.md.

    export SUPABASE_URL=https://<project>.supabase.co
    read -rs SUPABASE_SECRET_KEY && export SUPABASE_SECRET_KEY
    python3 scripts/delete-account.py someone@example.com             # only shows what would go
    python3 scripts/delete-account.py someone@example.com --delete    # asks, then deletes

Every workspace the account owns has to be named: --workspace ID when nobody else is in
it, --shared-workspace ID when other people are, who lose it too. An id works in place of
the address, also to finish a deletion that stopped halfway, or to repeat one after a
backup was restored. Can be run again at any point. Standard library only.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("SUPABASE_URL", "").rstrip("/")
KEY = os.environ.get("SUPABASE_SECRET_KEY", "")
ID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")


class Refused(Exception):
    pass


def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"apikey": KEY, "Authorization": "Bearer " + KEY, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            got = json.loads(e.read())
            text = got.get("message") or got.get("msg") or got.get("error") or ""
        except ValueError:
            text = ""
        raise Refused(f"{method} {path.split('?')[0]}: {e.code} {text}") from None
    except urllib.error.URLError as e:
        raise Refused(f"no answer from {BASE}: {e.reason}") from None


def rpc(name, **args):
    return call("POST", "/rest/v1/rpc/" + name, args)


def show(a):
    print(f"account   {a['user_id']}  {a['email'] or '(gone)'}" + (f"  deletion: {a['state']}" if a["state"] else ""))
    for w in a["owns"]:
        print(f"owns      {w['id']}  {w['name']}: {w['others']} other people, {w['messages']} messages, {w['files']} files")
    for w in a["member_of"]:
        print(f"leaves    {w['id']}  {w['name']}: {w['bots']} bots end")
    print(f"stays     {a['messages_kept']} messages in other people's workspaces, without a name")
    if a["e2e"]:
        print("stop      has used end-to-end encrypted channels: see docs/account-deletion.md")


def main():
    p = argparse.ArgumentParser(description="Delete a Botdle account. Without --delete it only shows what would go.")
    p.add_argument("account", help="the address or the id")
    p.add_argument("--delete", action="store_true")
    p.add_argument("--workspace", action="append", default=[], metavar="ID", help="delete this workspace too; only this person is in it")
    p.add_argument("--shared-workspace", action="append", default=[], metavar="ID", help="delete this workspace too, for everyone in it")
    o = p.parse_args()
    if not KEY or not re.match(r"https://|http://(127\.0\.0\.1|localhost)(:|$)", BASE):
        p.error("set SUPABASE_URL and SUPABASE_SECRET_KEY")

    by_id = ID.fullmatch(o.account.lower())
    a = rpc("hub_delete_account_look", **({"p_user_id": o.account.lower()} if by_id else {"p_email": o.account}))
    show(a)
    if not o.delete:
        return 0
    uid = a["user_id"]
    if a["exists"]:
        print(f"\nThis can't be undone. Type {o.account} to delete it: ", end="", flush=True)
        if sys.stdin.readline().strip() != o.account:
            print("Nothing was deleted.")
            return 1
        r = rpc("hub_delete_account", p_user_id=uid, p_workspaces=o.workspace, p_shared=o.shared_workspace)
        print(f"deleted {len(r['deleted_workspaces'])} workspaces, left {r['left_workspaces']}")
    files, last = 0, None
    while left := rpc("hub_delete_account_files", p_user_id=uid):
        if left == last:
            raise Refused("Storage did not delete the files")
        call("DELETE", "/storage/v1/object/" + left["bucket"], {"prefixes": left["names"]})
        files, last = files + len(left["names"]), left
    print(f"deleted {files} files")
    if a["exists"]:
        call("DELETE", "/auth/v1/admin/users/" + uid)
    done = rpc("hub_delete_account_done", p_user_id=uid)
    waiting = done.get("files_waiting", 0)
    if waiting:
        print(f"Not finished: {waiting} files in R2 are left for the hourly clean-up. Run this in a few hours, it says when they are gone:\n"
              f"  python3 scripts/delete-account.py {uid} --delete")
    print(f"{'' if waiting else 'Done. '}Write this down outside the database's backups: {uid} {done['done_at']}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Refused as e:
        print(f"stopped: {e}\nRun it again once that is solved; what is done stays done.", file=sys.stderr)
        sys.exit(1)
