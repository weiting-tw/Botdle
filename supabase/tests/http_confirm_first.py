"""Adding a passkey asks who it is first, on a local Supabase stack (`supabase start`), with the real Auth, its mails and
real passkeys: without a sign-in by mail in the last 10 minutes none is added, with one it is. And that a fault in the
check stops only that: signing in, mails, renewing a token, the other uses of a passkey and signing out go on.
Which sign-ins count, and what happens when Auth changes its tables, is in confirm_first.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \
        python3 supabase/tests/http_confirm_first.py
"""
import json
import os
import re
import shlex
import subprocess
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
from http_connect_and_revoke import BASE, KEY, call, check, results  # noqa: E402
from passkey import Device  # noqa: E402

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = os.environ.get("MAILPIT_URL", "http://127.0.0.1:54324")


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def auth(method, path, body=None, token=None, headers=None):
    return call(method, f"{BASE}/auth/v1/{path}", body, token, headers={"apikey": KEY, **(headers or {})})


def mails(email):
    with urllib.request.urlopen(f"{MAIL}/api/v1/search?query={urllib.parse.quote('to:' + email)}", timeout=10) as r:
        return [m["ID"] for m in json.load(r)["messages"]]


def mail_sign_in(email):
    """Asks for a mail and signs in with the code in it: the status and the answer of the last step that was reached."""
    before = set(mails(email))
    sql(f"update auth.users set recovery_sent_at = null where email = '{email}'")  # Auth sends one address one mail a second
    st, r = auth("POST", "otp", {"email": email, "create_user": False})
    if st != 200:
        return st, r
    end = time.time() + 15
    while not (new := set(mails(email)) - before):
        if time.time() > end:
            return 0, "no mail came"
        time.sleep(0.1)
    with urllib.request.urlopen(f"{MAIL}/api/v1/message/{new.pop()}", timeout=10) as r:
        code = re.search(r"\b\d{6}\b", json.load(r)["Text"]).group()
    return auth("POST", "verify", {"type": "email", "email": email, "token": code})


def add(token, device, headers=None):
    st, r = auth("POST", "passkeys/registration/options", {}, token)
    if st != 200:
        return st, r
    return auth("POST", "passkeys/registration/verify", {"challenge_id": r["challenge_id"], "credential": device.create(r["options"])}, token, headers)


def enter(device):
    st, r = auth("POST", "passkeys/authentication/options", {})
    if st != 200:
        return st, r
    return auth("POST", "passkeys/authentication/verify", {"challenge_id": r["challenge_id"], "credential": device.get(r["options"])})


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email, password = f"confirm-{int(time.time())}-{os.getpid()}@example.test", "confirm-" + os.urandom(6).hex()
    st, r = auth("POST", "signup", {"email": email, "password": password})
    assert st == 200, (st, r)
    user, here = r["user"]["id"], r["access_token"]

    def stored():
        return int(sql(f"select count(*) from auth.webauthn_credentials where user_id = '{user}'"))

    def later():  # as if the mails were used 11 minutes ago
        sql("update auth.mfa_amr_claims set created_at = created_at - interval '11 minutes' "
            f"where session_id in (select id from auth.sessions where user_id = '{user}')")

    refused = lambda st, r: st == 403 and r.get("code") == "PT403" and r["message"].startswith("confirm_first")  # noqa: E731  the page reads this

    # --- confirm first --------------------------------------------------------------------
    st, r = add(here, Device())
    check("signed in without a mail: no passkey is added, and the answer says why", refused(st, r) and stored() == 0, (st, r))
    st, r = add(here, Device(), {"X-Supabase-Api-Version": "2024-01-01"})  # as supabase-js asks
    check("supabase-js: none either, but the answer does not say why: a page has to ask the database", st == 500 and r == {"code": "unexpected_failure", "message": "Database error creating passkey"} and stored() == 0, (st, r))
    st, r = mail_sign_in(email)
    check("a mail comes, and its code signs in", st == 200 and "access_token" in r, (st, r))
    phone, now = Device(), r["access_token"]
    st, r = add(now, phone)
    check("then the passkey is added", st == 200 and stored() == 1, (st, r))
    passkey = r["id"]
    st, r = enter(phone)
    check("and signs in", st == 200 and r["user"]["id"] == user, (st, r))
    st, r = add(r["access_token"], Device())
    check("within the 10 minutes one more", st == 200 and stored() == 2, (st, r))
    later()
    st, r = enter(phone)
    check("later the passkey still signs in", st == 200, (st, r))
    st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": r["refresh_token"]})
    check("and that sign-in is renewed", st == 200, (st, r))
    st, r = add(r["access_token"], Device())
    check("but neither lets a passkey be added", refused(st, r) and stored() == 2, (st, r))
    st, r = add(now, Device())
    check("nor does the sign-in by mail of back then", refused(st, r) and stored() == 2, (st, r))
    st, r = auth("PATCH", f"passkeys/{passkey}", {"friendly_name": "Phone"}, now)
    check("a passkey is renamed without asking", st == 200 and r["friendly_name"] == "Phone", (st, r))

    # --- a fault in it ----------------------------------------------------------------------
    for what, function in (("the question", "private.confirmed_lately(uuid)"), ("the trigger", "private.confirm_first_passkey()")):
        real = sql(f"select pg_get_functiondef('{function}'::regprocedure)")
        head = real[:real.index("AS $function$")]
        try:
            sql(head + "as $$ begin perform 1 / 0; end $$")
            st, r = mail_sign_in(email)
            check(f"{what} fails: a mail comes, and its code signs in", st == 200, (st, r))
            mailed = r
            had = stored()
            st, r = add(mailed["access_token"], Device())
            check(f"{what} fails: no passkey is added, just after a mail", st >= 400 and stored() == had, (st, r))
            st, r = auth("POST", "token?grant_type=password", {"email": email, "password": password})
            check(f"{what} fails: a password signs in", st == 200, (st, r))
            st, r = auth("POST", "signup", {"email": f"{what.split()[1]}-{email}", "password": password})
            check(f"{what} fails: an account is made", st == 200, (st, r))
            st, r = enter(phone)
            check(f"{what} fails: a passkey signs in", st == 200, (st, r))
            st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": mailed["refresh_token"]})
            check(f"{what} fails: a sign-in is renewed", st == 200, (st, r))
            token = r["access_token"]
            st, r = auth("GET", "passkeys", token=token)
            check(f"{what} fails: the passkeys are listed", st == 200 and len(r) == had, (st, r))
            st, r = auth("DELETE", f"passkeys/{next(p['id'] for p in r if p['id'] != passkey)}" if had > 1 else "passkeys/none", token=token)
            check(f"{what} fails: a passkey is deleted", st < 300 and stored() == had - 1, (st, r))
            st, r = auth("POST", "logout?scope=local", token=token)
            check(f"{what} fails: signs out", st == 204, (st, r))
        finally:
            sql(real)
        st, r = add(mail_sign_in(email)[1]["access_token"], Device())
        check(f"{what} works again: added after a mail", st == 200, (st, r))

    # --- the switch ---------------------------------------------------------------------------
    later()
    here = auth("POST", "token?grant_type=password", {"email": email, "password": password})[1]["access_token"]
    try:
        sql("update private.confirm_first set enabled = false where action = 'passkey'")
        st, r = add(here, Device())
        check("switched off: added without a mail", st == 200, (st, r))
    finally:
        sql("update private.confirm_first set enabled = true where action = 'passkey'")
    st, r = add(here, Device())
    check("on again: not without one", refused(st, r), (st, r))

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
    return 0 if results and all(ok for _, ok in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
