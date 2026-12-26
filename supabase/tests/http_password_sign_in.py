"""Signing in with a password is for the accounts on the list, on a local Supabase stack (`supabase start`) with the real
Auth: mails, passkeys, renewing and AI assistants go on as before, a password is refused and also not renewed. And that a
fault in the check locks nobody out. The hook is on only in an Auth of its own (support/auth_with_hook.py), so no other
test meets it; what the function answers by itself is in password_sign_in.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \
        PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/http_password_sign_in.py
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
import http_confirm_first as first  # noqa: E402
from auth_with_hook import SecondAuth  # noqa: E402
from http_confirm_first import PSQL, sql  # noqa: E402
from http_connect_and_revoke import BASE, KEY, call, check, results  # noqa: E402
from passkey import Device  # noqa: E402

BACK = "http://127.0.0.1:9/back"


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or "docker" not in PSQL[0]:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    project = next(x for x in PSQL if x.startswith("supabase_db_")).removeprefix("supabase_db_")
    run = f"{int(time.time())}-{os.getpid()}"
    email, password = f"password-{run}@example.test", "password-" + os.urandom(6).hex()
    st, r = first.auth("POST", "signup", {"email": email, "password": password})  # the Auth of the stack: no hook
    assert st == 200, (st, r)
    user, began = r["user"]["id"], r

    with SecondAuth(project, GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED="true",
                    GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_URI="pg-functions://postgres/public/password_sign_in",
                    GOTRUE_OAUTH_SERVER_ENABLED="true", GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION="true", GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH="/oauth/consent") as url:
        def auth(method, path, body=None, token=None, headers=None):
            return call(method, f"{url}/{path}", body, token, headers={"apikey": KEY, **(headers or {})})
        first.auth = auth  # the mails and passkeys of that file, at this Auth
        by_password = lambda word=None: auth("POST", "token?grant_type=password", {"email": email, "password": word or password})  # noqa: E731
        renew = lambda x: auth("POST", "token?grant_type=refresh_token", {"refresh_token": x["refresh_token"]})  # noqa: E731
        reads = lambda x: call("GET", f"{BASE}/rest/v1/workspaces?select=id", None, x["access_token"], headers={"apikey": KEY})[0]  # noqa: E731

        def by_link():
            before = set(first.mails(email))
            sql(f"update auth.users set recovery_sent_at = null where email = '{email}'")
            st, r = auth("POST", "otp", {"email": email, "create_user": False})
            assert st == 200, (st, r)
            end = time.time() + 15
            while not (new := set(first.mails(email)) - before):
                assert time.time() < end, "no mail came"
                time.sleep(0.1)
            with urllib.request.urlopen(f"{first.MAIL}/api/v1/message/{new.pop()}", timeout=10) as r:
                token = re.search(r"token_hash=([\w-]+)", json.load(r)["HTML"]).group(1)
            return auth("POST", "verify", {"type": "email", "token_hash": token})

        # --- a password -------------------------------------------------------------------
        sessions = lambda: sql(f"select count(*) from auth.sessions where user_id = '{user}'")  # noqa: E731
        had = sessions()
        st, r = by_password()
        wrong = by_password(os.urandom(6).hex())
        check("a password is refused", st == 400 and "access_token" not in r, (st, r))
        check("with the message Invalid login credentials", (st, r["msg"]) == (wrong[0], wrong[1]["msg"]), (st, r, wrong))
        check("and no sign-in is left of it", sessions() == had, (sessions(), had))
        st, r = renew(began)
        check("a sign-in that began with a password is not renewed", st == 400 and "access_token" not in r, (st, r))

        # --- everything else ----------------------------------------------------------------
        st, mailed = first.mail_sign_in(email)
        check("the code of a mail signs in", st == 200 and reads(mailed) == 200, (st, mailed))
        st, r = by_link()
        check("so does its link", st == 200 and reads(r) == 200, (st, r))
        st, again = renew(mailed)
        check("and it is renewed", st == 200 and reads(again) == 200, (st, again))
        phone = Device()
        st, r = first.add(again["access_token"], phone)
        assert st == 200, (st, r)
        st, r = first.enter(phone)
        check("a passkey signs in", st == 200 and reads(r) == 200, (st, r))
        st, r = renew(r)
        check("and it is renewed", st == 200, (st, r))

        st, client = auth("POST", "oauth/clients/register", {"client_name": "Assistant", "redirect_uris": [BACK], "grant_types": ["authorization_code", "refresh_token"], "token_endpoint_auth_method": "none"})
        assert st in (200, 201), (st, client)
        verifier = base64.urlsafe_b64encode(os.urandom(40)).rstrip(b"=").decode()
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        ask = urllib.parse.urlencode({"client_id": client["client_id"], "redirect_uri": BACK, "response_type": "code", "code_challenge": challenge, "code_challenge_method": "S256", "state": "s"})
        try:
            urllib.request.build_opener(Stay).open(f"{url}/oauth/authorize?{ask}", timeout=10)
            raise AssertionError("no redirect")
        except urllib.error.HTTPError as e:
            where = e.headers["Location"]
        request = urllib.parse.parse_qs(urllib.parse.urlparse(where).query)["authorization_id"][0]
        site = {k: v for k, v in (x.split("=", 1) for x in json.loads(subprocess.run(["docker", "inspect", f"supabase_auth_{project}"], capture_output=True, text=True, check=True).stdout)[0]["Config"]["Env"])}["GOTRUE_SITE_URL"]
        origin = {"Origin": "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(site))}
        st, r = auth("GET", f"oauth/authorizations/{request}", None, again["access_token"], origin)
        assert st == 200, (st, r)
        st, r = auth("POST", f"oauth/authorizations/{request}/consent", {"action": "approve"}, again["access_token"], origin)
        assert st == 200, (st, r)
        code = urllib.parse.parse_qs(urllib.parse.urlparse(r["redirect_url"]).query)["code"][0]

        def token(**form):
            body = urllib.parse.urlencode({"client_id": client["client_id"], **form}).encode()
            try:
                with urllib.request.urlopen(urllib.request.Request(f"{url}/oauth/token", data=body), timeout=10) as x:
                    return x.status, json.load(x)
            except urllib.error.HTTPError as e:
                return e.code, e.read().decode()
        st, r = token(grant_type="authorization_code", code=code, redirect_uri=BACK, code_verifier=verifier)
        check("an AI assistant signs in", st == 200 and "access_token" in r, (st, r))
        st, r = token(grant_type="refresh_token", refresh_token=r["refresh_token"])
        check("and is renewed", st == 200 and "access_token" in r, (st, r))

        # --- the list and the switch ----------------------------------------------------------
        sql(f"insert into private.password_sign_in_allowed (user_id, note) values ('{user}', 'test')")
        st, r = by_password()
        check("on the list a password signs in", st == 200 and reads(r) == 200, (st, r))
        listed = r
        st, r = renew(listed)
        check("and is renewed", st == 200, (st, r))
        listed = r
        sql(f"delete from private.password_sign_in_allowed where user_id = '{user}'")
        st, r = renew(listed)
        check("taken off the list: not renewed any more", st == 400, (st, r))
        sql("update private.password_sign_in_check set enabled = false")
        try:
            st, r = by_password()
            check("switched off: a password signs in", st == 200, (st, r))
        finally:
            sql("update private.password_sign_in_check set enabled = true")

        # --- a fault in it locks nobody out -----------------------------------------------------
        def go_on(what):
            st, r = first.mail_sign_in(email)
            check(f"{what}: a mail signs in", st == 200, (st, r))
            st, r = renew(r)
            check(f"{what}: and it is renewed", st == 200, (st, r))
            st, r = by_password()
            check(f"{what}: a password too, nothing is refused", st == 200, (st, r))
        for table in ("password_sign_in_allowed", "password_sign_in_check"):
            sql(f"alter table private.{table} rename to gone")
            try:
                go_on(f"{table} is gone")
            finally:
                sql(f"alter table private.gone rename to {table}")
        # Both tables locked, by someone who holds them until told to let go.
        lock = subprocess.Popen(PSQL + ["-qtAX"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            lock.stdin.write("begin; lock table private.password_sign_in_allowed, private.password_sign_in_check in access exclusive mode; select 'locked';\n")
            lock.stdin.flush()
            guard = threading.Timer(20, lock.kill)
            guard.start()
            assert lock.stdout.readline().strip() == "locked"
            began_at = time.time()
            go_on("the tables are locked")
            check("the tables are locked: nobody waits for long", time.time() - began_at < 5, time.time() - began_at)
            # Who came with a password does wait, but only as long as the function allows: without that it is the 2 s of Auth.
            began_at = time.time()
            st, r = by_password()
            took = time.time() - began_at
            check("the tables are locked: a password waits half a second, not the 2 s that Auth gives", st == 200 and took < 1.5, (st, took))
            # With a longer wait allowed, up to the 2 s that Auth gives a hook, it shows who waits at all.
            sql("alter function public.password_sign_in(jsonb) set lock_timeout = '10s'")
            try:
                st, r = first.mail_sign_in(email)
                began_at = time.time()
                st, r = renew(r)
                took = time.time() - began_at
                check("the tables are locked: who came by mail does not wait for them", st == 200 and took < 1.5, (st, took))
            finally:
                sql("alter function public.password_sign_in(jsonb) set lock_timeout = '500ms'")
        finally:
            guard.cancel()
            lock.stdin.write("rollback;\n")
            lock.stdin.close()
            lock.wait(10)
        check("and after that a password is refused again", by_password()[0] == 400)

    failed = [r for r in results if not r[1]]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
