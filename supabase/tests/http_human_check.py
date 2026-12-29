"""What asks for a token of the human check (Cloudflare Turnstile) when CAPTCHA protection is on, and what goes on without
one, on a local Supabase stack (`supabase start`) with the real Auth. And with it off, as in the Auth of the stack: all
of it works, with a token or without. It is on only in an Auth of its own (support/auth_with_hook.py), which asks a
stand-in for Cloudflare (support/siteverify.py), so this needs no network.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \
        PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/http_human_check.py
"""
import base64
import hashlib
import os
import sys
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
from siteverify import Siteverify  # noqa: E402

BACK = "http://127.0.0.1:9/back"
JS = {"X-Supabase-Api-Version": "2024-01-01"}  # as supabase-js asks, which decides how an error looks
RUN = f"{int(time.time())}-{os.getpid()}"
EMAIL, PASSWORD = f"human-{RUN}@example.test", "human-" + os.urandom(6).hex()
count = 0


def new_address():
    global count
    count += 1
    return f"human-{RUN}-{count}@example.test"


# What the page sends: the path, the rest of the body, and the status when it is let through.
ROUTES = {
    "a sign-in mail": ("otp", lambda: {"email": EMAIL, "create_user": False}, 200),
    "the mail again": ("resend", lambda: {"type": "signup", "email": EMAIL}, 200),
    "a password": ("token?grant_type=password", lambda: {"email": EMAIL, "password": PASSWORD}, 200),
    "a new account": ("signup", lambda: {"email": new_address(), "password": PASSWORD}, 200),
    "a forgotten password": ("recover", lambda: {"email": EMAIL}, 200),
    "a magic link": ("magiclink", lambda: {"email": EMAIL}, 200),
    "a passkey": ("passkeys/authentication/options", dict, 200),
    "signing in as nobody": ("signup", dict, 422),  # let through, and then Auth says that this is off here
}


def ask(url, path, body, token=None, headers=JS):
    sql(f"update auth.users set recovery_sent_at = null, confirmation_sent_at = null where email = '{EMAIL}'")  # one mail a second
    human = {} if token is None else {"gotrue_meta_security": {"captcha_token": token}}
    return call("POST", f"{url}/{path}", {**body, **human}, headers={"apikey": KEY, **headers})


def refused(st, r, why):
    return st == 400 and r == {"code": "captcha_failed", "message": f"captcha protection: request disallowed ({why})"}


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def assistant(url, signed_in):
    """An AI assistant asks to be let in, as somebody who is signed in: each step of it with its status."""
    said = {}

    def step(name, method, path, body=None, token=None, headers=None):
        st, r = call(method, f"{url}/{path}", body, token, headers={"apikey": KEY, **(headers or {})})
        said[name] = st
        assert st in (200, 201), (name, st, r)
        return r
    client = step("register", "POST", "oauth/clients/register", {"client_name": "Assistant", "redirect_uris": [BACK], "grant_types": ["authorization_code", "refresh_token"], "token_endpoint_auth_method": "none"})
    verifier = base64.urlsafe_b64encode(os.urandom(40)).rstrip(b"=").decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    query = urllib.parse.urlencode({"client_id": client["client_id"], "redirect_uri": BACK, "response_type": "code", "code_challenge": challenge, "code_challenge_method": "S256", "state": "s"})
    try:
        urllib.request.build_opener(Stay).open(f"{url}/oauth/authorize?{query}", timeout=10)
        raise AssertionError("no redirect")
    except urllib.error.HTTPError as e:
        said["authorize"], where = e.code, e.headers["Location"]
    request = urllib.parse.parse_qs(urllib.parse.urlparse(where).query)["authorization_id"][0]
    origin = {"Origin": "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(where))}
    step("details", "GET", f"oauth/authorizations/{request}", None, signed_in, origin)
    r = step("consent", "POST", f"oauth/authorizations/{request}/consent", {"action": "approve"}, signed_in, origin)
    code = urllib.parse.parse_qs(urllib.parse.urlparse(r["redirect_url"]).query)["code"][0]
    r = step("token", "POST", "oauth/token", {"client_id": client["client_id"], "grant_type": "authorization_code", "code": code, "redirect_uri": BACK, "code_verifier": verifier})
    step("renew", "POST", "oauth/token", {"client_id": client["client_id"], "grant_type": "refresh_token", "refresh_token": r["refresh_token"]})
    return said


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or "docker" not in PSQL[0]:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    project = next(x for x in PSQL if x.startswith("supabase_db_")).removeprefix("supabase_db_")
    st, r = first.auth("POST", "signup", {"email": EMAIL, "password": PASSWORD})
    assert st == 200, (st, r)

    # --- off: the Auth of the stack ---------------------------------------------------------
    for what, (path, body, fine) in ROUTES.items():
        for how, token in (("without a token", None), ("with one that nobody knows", "made-up")):
            st, r = ask(f"{BASE}/auth/v1", path, body(), token)
            check(f"off: {what} {how}", st == fine, (st, r))

    # --- on ---------------------------------------------------------------------------------
    with Siteverify() as cloudflare, SecondAuth(
            project, mounts=cloudflare.mounts, **cloudflare.settings,
            GOTRUE_OAUTH_SERVER_ENABLED="true", GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION="true", GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH="/oauth/consent") as url:
        people = lambda: sql("select count(*) from auth.users")  # noqa: E731
        for what, (path, body, fine) in ROUTES.items():
            had = (people(), len(first.mails(EMAIL)))
            st, r = ask(url, path, body())
            check(f"{what}: refused without a token", refused(st, r, "no captcha_token found"), (st, r))
            st, r = ask(url, path, body(), "made-up")
            check(f"{what}: refused with one that nobody gave out", refused(st, r, "invalid-input-response"), (st, r))
            check(f"{what}: neither did anything", (people(), len(first.mails(EMAIL))) == had)
            token = cloudflare.token()
            st, r = ask(url, path, body(), token)
            check(f"{what}: goes on with one", st == fine, (st, r))
            st, r = ask(url, path, body(), token)
            check(f"{what}: refused with the same one again", refused(st, r, "timeout-or-duplicate"), (st, r))

        token = cloudflare.token()
        st, r = ask(url, "token?grant_type=password", {"email": EMAIL, "password": "no" + PASSWORD}, token)
        check("a wrong password with a token is a wrong password", (st, r["code"]) == (400, "invalid_credentials"), (st, r))
        st, r = ask(url, "token?grant_type=password", {"email": EMAIL, "password": PASSWORD}, token)
        check("and the token is used up by it", refused(st, r, "timeout-or-duplicate"), (st, r))
        st, r = ask(url, "otp", {"email": EMAIL}, headers={})
        check("without the version that supabase-js sends, the code is in error_code",
              (st, r["code"], r["error_code"]) == (400, 400, "captcha_failed"), (st, r))

        # Cloudflare is asked only where the page has to bring a token.
        def auth(method, path, body=None, token=None, headers=None):
            if path in ("otp", "passkeys/authentication/options"):
                body = {**body, "gotrue_meta_security": {"captcha_token": cloudflare.token()}}
            return call(method, f"{url}/{path}", body, token, headers={"apikey": KEY, **(headers or {})})
        first.auth = auth  # the mails and passkeys of that file, at this Auth
        had = len(cloudflare.asked)
        st, mailed = first.mail_sign_in(EMAIL)
        check("the code of a mail needs none", st == 200 and "access_token" in mailed, (st, mailed))
        phone = Device()
        st, r = first.add(mailed["access_token"], phone)
        check("nor does adding a passkey", st == 200, (st, r))
        st, r = first.enter(phone)
        check("nor the answer of the passkey", st == 200 and "access_token" in r, (st, r))
        check("one token for the mail and one for the passkey", len(cloudflare.asked) == had + 2, cloudflare.asked[had:])

        had = len(cloudflare.asked)
        st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": mailed["refresh_token"]})
        check("staying signed in needs none", st == 200, (st, r))
        here = r["access_token"]
        st, r = auth("POST", "token?grant_type=pkce", {"auth_code": "made-up", "code_verifier": "made-up"})
        check("nor does the code of a link that came back", st in (400, 404) and r["error_code"] != "captcha_failed", (st, r))
        st, r = auth("GET", "user", None, here)
        check("nor who is signed in", st == 200 and r["email"] == EMAIL, (st, r))
        st, r = auth("PUT", "user", {"data": {"name": "Ann"}}, here)
        check("nor changing that", st == 200, (st, r))
        said = assistant(url, here)
        check("nor an AI assistant, at any step", set(said) == {"register", "authorize", "details", "consent", "token", "renew"}, said)
        st, r = auth("POST", "logout?scope=local", None, here)
        check("nor signing out", st == 204, (st, r))
        check("and Cloudflare was not asked for any of them", len(cloudflare.asked) == had, cloudflare.asked[had:])

        # --- a fault at Cloudflare, or a secret that is not the one of the page -------------------
        broken = {"code": "unexpected_failure", "message": "captcha verification process failed"}
        for state in ("down", "page", "slow"):
            cloudflare.state, token = state, cloudflare.token()
            st, r = ask(url, "otp", {"email": EMAIL, "create_user": False}, token)
            check(f"Cloudflare is {state}: refused, and it does not look like a refused token", (st, r) == (500, broken), (st, r))
            cloudflare.state = "up"
            st, r = ask(url, "otp", {"email": EMAIL, "create_user": False}, token)
            check(f"Cloudflare was {state}: the token is still good", st == 200, (st, r))
        cloudflare.secret = "another"
        st, r = ask(url, "otp", {"email": EMAIL, "create_user": False}, cloudflare.token())
        check("a wrong secret: refused, and the message says so", refused(st, r, "invalid-input-secret"), (st, r))

    failed = [r for r in results if not r[1]]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
