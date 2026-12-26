"""Adding a passkey and setting a password ask who it is first, on a local Supabase stack (`supabase start`), with the
real Auth, its mails and real passkeys: neither is done without a sign-in by mail in the last 10 minutes. Forgot password,
a first password and invitations work. And that a fault in the check stops only those two: signing in, mails, renewing a
token, the other uses of a passkey and signing out go on. Which sign-ins count, and what happens when Auth changes its
tables, is in confirm_first.sql and confirm_first_password.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... SUPABASE_JWT_SECRET=... MAILPIT_URL=http://127.0.0.1:54324 \
        python3 supabase/tests/http_confirm_first.py
"""
import base64
import hashlib
import hmac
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


def auth(method, path, body=None, token=None):
    return call(method, f"{BASE}/auth/v1/{path}", body, token, headers={"apikey": KEY})


def mails(email):
    with urllib.request.urlopen(f"{MAIL}/api/v1/search?query={urllib.parse.quote('to:' + email)}", timeout=10) as r:
        return [m["ID"] for m in json.load(r)["messages"]]


def operator(method, path, body=None):
    """Auth's admin API, with a service_role token."""
    b64 = lambda raw: base64.urlsafe_b64encode(raw).decode().rstrip("=")  # noqa: E731
    said = ".".join(b64(json.dumps(x).encode()) for x in ({"alg": "HS256", "typ": "JWT"}, {"role": "service_role", "exp": int(time.time()) + 600}))
    mark = b64(hmac.new(os.environ["SUPABASE_JWT_SECRET"].encode(), said.encode(), hashlib.sha256).digest())
    return auth(method, path, body, f"{said}.{mark}")


def next_mail(email, ask):
    """The text of the mail that ask() sends; or, without one, what was answered."""
    before = set(mails(email))
    sql(f"update auth.users set recovery_sent_at = null where email = '{email}'")  # Auth sends one address one mail a second
    st, r = ask()
    if st != 200:
        return None, (st, r)
    end = time.time() + 15
    while not (new := set(mails(email)) - before):
        if time.time() > end:
            return None, (0, "no mail came")
        time.sleep(0.1)
    with urllib.request.urlopen(f"{MAIL}/api/v1/message/{new.pop()}", timeout=10) as r:
        return json.load(r)["Text"], None


def mail_sign_in(email, new=False):
    """Asks for a mail and signs in with the code in it: the status and the answer of the last step that was reached."""
    text, failed = next_mail(email, lambda: auth("POST", "otp", {"email": email, "create_user": new}))
    return failed or auth("POST", "verify", {"type": "email", "email": email, "token": re.search(r"\b\d{6}\b", text).group()})


def link_sign_in(email, kind, ask):
    """The same with the link of a mail of this kind (recovery, invite)."""
    text, failed = next_mail(email, ask)
    return failed or auth("POST", "verify", {"type": kind, "token_hash": re.search(r"[?&]token=([\w-]+)", text).group(1)})


def add(token, device):
    st, r = auth("POST", "passkeys/registration/options", {}, token)
    if st != 200:
        return st, r
    return auth("POST", "passkeys/registration/verify", {"challenge_id": r["challenge_id"], "credential": device.create(r["options"])}, token)


def enter(device):
    st, r = auth("POST", "passkeys/authentication/options", {})
    if st != 200:
        return st, r
    return auth("POST", "passkeys/authentication/verify", {"challenge_id": r["challenge_id"], "credential": device.get(r["options"])})


def main():
    if not KEY or not os.environ.get("SUPABASE_JWT_SECRET") or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY, SUPABASE_JWT_SECRET and a local SUPABASE_URL.")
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

    # --- the same for a password --------------------------------------------------------------
    by_password = lambda word, who=email: auth("POST", "token?grant_type=password", {"email": who, "password": word})  # noqa: E731
    set_password = lambda token, word: auth("PUT", "user", {"password": word}, token)  # noqa: E731
    here = by_password(password)[1]["access_token"]
    st, r = set_password(here, password + "-2")
    check("signed in without a mail: no password is set, and the answer says why", refused(st, r), (st, r))
    st, r = by_password(password)
    check("the one from before still signs in", st == 200, (st, r))
    st, r = auth("PUT", "user", {"data": {"guide": "off"}}, here)
    check("the rest of the account is changed without asking", st == 200 and r["user_metadata"]["guide"] == "off", (st, r))
    st, r = set_password(mail_sign_in(email)[1]["access_token"], password + "-2")
    check("after a mail it is set", st == 200, (st, r))
    password += "-2"
    st, r = by_password(password)
    check("and signs in", st == 200, (st, r))
    later()
    st, r = link_sign_in(email, "recovery", lambda: auth("POST", "recover", {"email": email}))
    check("forgot password: the link signs in", st == 200, (st, r))
    st, r = set_password(r["access_token"], password + "-3")
    check("forgot password: a new one is set", st == 200 and by_password(password + "-3")[0] == 200, (st, r))
    password += "-3"
    later()

    first = f"first-{email}"
    st, r = mail_sign_in(first, new=True)
    check("a first sign-in, by mail", st == 200, (st, r))
    st, r = set_password(r["access_token"], password)
    check("then a first password is set", st == 200 and by_password(password, first)[0] == 200, (st, r))
    invited = f"invited-{email}"
    st, r = link_sign_in(invited, "invite", lambda: operator("POST", "invite", {"email": invited}))
    check("an invitation signs in", st == 200, (st, r))
    st, r = set_password(r["access_token"], password)
    check("and a password is set", st == 200 and by_password(password, invited)[0] == 200, (st, r))
    made = f"made-{email}"
    st, r = operator("POST", "admin/users", {"email": made, "password": password, "email_confirm": True})
    check("the operator makes an account with a password", st == 200 and by_password(password, made)[0] == 200, (st, r))
    st, r = operator("PUT", f"admin/users/{r['id']}", {"password": password + "-4"})
    check("to change it the operator has to use the switch", refused(st, r), (st, r))

    # --- a fault in it ----------------------------------------------------------------------
    for what, function, stops in (("the question", "private.confirmed_lately(uuid)", ("passkey", "password")),
                                  ("the passkey trigger", "private.confirm_first_passkey()", ("passkey",)),
                                  ("the password trigger", "private.confirm_first_password()", ("password",))):
        real = sql(f"select pg_get_functiondef('{function}'::regprocedure)")
        head = real[:real.index("AS $function$")]
        try:
            sql(head + "as $$ begin perform 1 / 0; end $$")
            st, r = mail_sign_in(email)
            check(f"{what} fails: a mail comes, and its code signs in", st == 200, (st, r))
            mailed, had = r, stored()
            st, r = add(mailed["access_token"], Device())
            check(f"{what} fails: {'no' if 'passkey' in stops else 'a'} passkey is added, just after a mail",
                  (st >= 400 and stored() == had) if "passkey" in stops else st == 200, (st, r))
            st, r = set_password(mailed["access_token"], password + "-5")
            check(f"{what} fails: {'no' if 'password' in stops else 'a'} password is set, just after a mail",
                  (st >= 400) if "password" in stops else st == 200, (st, r))
            password += "" if "password" in stops else "-5"
            st, r = by_password(password)
            check(f"{what} fails: a password signs in", st == 200, (st, r))
            st, r = auth("POST", "signup", {"email": f"{what.split()[1]}-{email}", "password": password})
            check(f"{what} fails: an account is made", st == 200, (st, r))
            st, r = enter(phone)
            check(f"{what} fails: a passkey signs in", st == 200, (st, r))
            st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": mailed["refresh_token"]})
            check(f"{what} fails: a sign-in is renewed", st == 200, (st, r))
            token, had = r["access_token"], stored()
            st, r = auth("GET", "passkeys", token=token)
            check(f"{what} fails: the passkeys are listed", st == 200 and len(r) == had, (st, r))
            st, r = auth("DELETE", f"passkeys/{next(p['id'] for p in r if p['id'] != passkey)}", token=token)
            check(f"{what} fails: a passkey is deleted", st < 300 and stored() == had - 1, (st, r))
            st, r = auth("POST", "logout?scope=local", token=token)
            check(f"{what} fails: signs out", st == 204, (st, r))
        finally:
            sql(real)
        token = mail_sign_in(email)[1]["access_token"]
        got = add(token, Device())[0], set_password(token, password + "-6")[0]
        password += "-6"
        check(f"{what} works again: both are done after a mail", got == (200, 200), got)

    # --- the switches -------------------------------------------------------------------------
    later()
    for action in ("passkey", "password"):
        here = by_password(password)[1]["access_token"]
        done = {"passkey": lambda: add(here, Device()), "password": lambda: set_password(here, password + "-7")}
        other = "password" if action == "passkey" else "passkey"
        try:
            sql(f"update private.confirm_first set enabled = false where action = '{action}'")
            st, r = done[other]()
            check(f"{action} switched off: a {other} still asks", refused(st, r), (st, r))
            st, r = done[action]()
            check(f"{action} switched off: done without a mail", st == 200, (st, r))
        finally:
            sql(f"update private.confirm_first set enabled = true where action = '{action}'")
        password += "-7" if action == "password" else ""
        st, r = add(here, Device()) if action == "passkey" else set_password(here, password + "-8")
        check(f"{action} on again: not without one", refused(st, r), (st, r))

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
    return 0 if results and all(ok for _, ok in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
