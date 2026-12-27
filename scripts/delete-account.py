"""Delete a Botdle account, for the operator. The steps around it: docs/account-deletion.md.

    export SUPABASE_URL=https://<project>.supabase.co
    read -rs SUPABASE_SECRET_KEY && export SUPABASE_SECRET_KEY
    python3 scripts/delete-account.py someone@example.com             # only shows what would go
    python3 scripts/delete-account.py someone@example.com --delete    # asks, then deletes
    python3 scripts/delete-account.py someone@example.com --cancel    # stops a deletion that is not finished

Every workspace the account owns has to be named: --workspace ID when nobody else is in
it, --shared-workspace ID when other people are, who lose it too. An id works in place of
the address, also to finish a deletion that stopped halfway, or to repeat one after a
backup was restored. From --delete until the end, the account stays closed to changes.
--cancel opens it again while the account still exists; what was deleted does not come
back. Both can be run again at any point. Standard library only.

A `manager` line is a 🔒 channel that only this person manages: it has to be handed over or
deleted before the account can go. A `rekey` line is one whose key somebody who is left has
to change afterwards: write these down, once the account is gone they are not shown any more.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("SUPABASE_URL", "").rstrip("/")
KEY = os.environ.get("SUPABASE_SECRET_KEY", "")
ID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")


class Refused(Exception):
    code = detail = ""


def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"apikey": KEY, "Authorization": "Bearer " + KEY, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            got = json.loads(e.read())
            text, code, detail = got.get("message") or got.get("msg") or got.get("error") or "", got.get("code"), got.get("details")
        except ValueError:
            text = code = detail = ""
        refused = Refused(f"{method} {path.split('?')[0]}: {e.code} {text}")
        refused.code, refused.detail = code, detail
        raise refused from None
    except OSError as e:  # also a connection that breaks halfway
        raise Refused(f"no answer from {BASE}: {getattr(e, 'reason', e)}") from None


def rpc(name, **args):
    return call("POST", "/rest/v1/rpc/" + name, args)


def delete_data(**args):
    """The database's part is all or nothing: again when it met other work on the same workspaces."""
    for tries_left in (4, 3, 2, 1, 0):
        try:
            return rpc("hub_delete_account", **args)
        except Refused as e:
            if not tries_left or (e.code != "40P01" and "account_busy" not in str(e)):  # 40P01: deadlock detected
                raise
        time.sleep(1)


def managed_alone(channels):
    """The 🔒 channels that are in the way, and what the person can do with each."""
    for c in channels:
        todo = "hand it over or have it deleted first" if c["people"] else "nobody to hand it to, have it deleted first"
        yield f"manager   {c['channel_id']}  #{c['name']} ({c['workspace']}): only they manage it, with {c['people']} other people and {c['bots']} bots in it: {todo}"


def show(a):
    print(f"account   {a['user_id']}  {a['email'] or '(gone)'}" + (f"  deletion: {a['state']}" if a["state"] else ""))
    for w in a["owns"]:
        print(f"owns      {w['id']}  {w['name']}: {w['others']} other people, {w['messages']} messages, {w['files']} files")
    for w in a["member_of"]:
        print(f"leaves    {w['id']}  {w['name']}: {w['bots']} bots end")
    print(f"stays     {a['messages_kept']} messages in other people's workspaces, without a name")
    for line in managed_alone(a.get("e2e_channels", [])):
        print(line)
    for c in a.get("e2e_rekey", []):
        print(f"rekey     {c['channel_id']}  #{c['name']} ({c['workspace']}): afterwards its key has to be changed, people who can: {c['managers']}")


def delete_files(uid):
    files, last = 0, None
    while left := rpc("hub_delete_account_files", p_user_id=uid):
        if left == last:
            raise Refused("Storage did not delete the files")
        call("DELETE", "/storage/v1/object/" + left["bucket"], {"prefixes": left["names"]})
        files, last = files + len(left["names"]), left
    print(f"deleted {files} files")


def delete(a, o):
    uid = a["user_id"]
    if a["exists"]:
        print(f"\nThis can't be undone. Type {o.account} to delete it: ", end="", flush=True)
        if sys.stdin.readline().strip() != o.account:
            print("Nothing was deleted.")
            return 1
        try:
            r = delete_data(p_user_id=uid, p_workspaces=o.workspace, p_shared=o.shared_workspace)
        except Refused as e:
            if "e2e_sole_manager" not in str(e):
                raise
            raise Refused("\n".join([str(e), *managed_alone(json.loads(e.detail)),
                                     "Nothing was deleted. What to write to them: docs/account-deletion.md, section 5."])) from None
        print(f"deleted {len(r['deleted_workspaces'])} workspaces, left {r['left_workspaces']}")
    delete_files(uid)
    if a["exists"]:
        now = rpc("hub_delete_account_look", p_user_id=uid)  # deleting the files takes a while
        if now["exists"] and now["state"] != "running":
            print("Stopped: the deletion was cancelled meanwhile. The account was not deleted.")
            return 1
        call("DELETE", "/auth/v1/admin/users/" + uid)
    done = rpc("hub_delete_account_done", p_user_id=uid)
    if waiting := done.get("files_waiting", 0):
        print(f"Not finished: {waiting} files in R2 are left for the hourly clean-up. Run this in a few hours, it says when they are gone:\n"
              f"  python3 scripts/delete-account.py {uid} --delete")
        return 0
    print(f"Done. Write this down outside the database's backups: {uid} {done['done_at']}")
    return 0


def cancel(a):
    if a["state"] != "cancelled":  # else only the files may be left
        rpc("hub_delete_account_cancel", p_user_id=a["user_id"])
    print("\nCancelled: the account can be used again. What was deleted does not come back:"
          "\nits workspaces, its places in other people's workspaces, the bots it connected.")
    delete_files(a["user_id"])
    return 0


def still_closed(uid):
    """What to add when it stopped: is the account waiting for the rest?"""
    try:
        a = rpc("hub_delete_account_look", p_user_id=uid)
        closed = a["exists"] and a["state"] == "running"
    except Refused:
        return "\nThe account may be closed to changes now: look at it again without --delete."
    return "\nThe account stays closed to changes until this is finished, or cancelled with --cancel." if closed else ""


def main():
    p = argparse.ArgumentParser(description="Delete a Botdle account. Without --delete it only shows what would go.")
    p.add_argument("account", help="the address or the id")
    what = p.add_mutually_exclusive_group()
    what.add_argument("--delete", action="store_true")
    what.add_argument("--cancel", action="store_true", help="stop a deletion that is not finished; what was deleted does not come back")
    p.add_argument("--workspace", action="append", default=[], metavar="ID", help="delete this workspace too; only this person is in it")
    p.add_argument("--shared-workspace", action="append", default=[], metavar="ID", help="delete this workspace too, for everyone in it")
    o = p.parse_args()
    if not KEY or not re.match(r"https://|http://(127\.0\.0\.1|localhost)(:|$)", BASE):
        p.error("set SUPABASE_URL and SUPABASE_SECRET_KEY")

    by_id = ID.fullmatch(o.account.lower())
    a = rpc("hub_delete_account_look", **({"p_user_id": o.account.lower()} if by_id else {"p_email": o.account}))
    show(a)
    try:
        return delete(a, o) if o.delete else cancel(a) if o.cancel else 0
    except Refused as e:
        raise Refused(f"{e}{still_closed(a['user_id'])}") from None


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Refused as e:
        print(f"stopped: {e}\nRun it again once that is solved; what is done stays done.", file=sys.stderr)
        sys.exit(1)
