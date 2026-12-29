"""A person's own invite code opens the account of a friend, and nothing else does, on a local Supabase stack
(`supabase start`) with the real Auth. The sign-in mails come from an Auth of its own whose sign-up is closed, as in the
hosted project (support/auth_with_hook.py); the rules by themselves are in invite_friends.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \\
        PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/http_invite_friends.py

Switches invite codes on for the whole scratch database and off again at the end: run it alone. Never point it at the
hosted project. Standard library only.
"""
import os
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
import http_confirm_first as first  # noqa: E402
from auth_with_hook import SecondAuth  # noqa: E402
from http_confirm_first import PSQL, sql  # noqa: E402
from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results  # noqa: E402

RUN = f"{int(time.time())}-{os.getpid()}"
ON = "update private.invite_settings set required_from = now(), member_codes_enabled = true, open_accounts = true, open_per_day = 100000"
OFF = "update private.invite_settings set required_from = null, member_codes_enabled = false, open_accounts = false, open_per_day = 20"


def address(name):
    return f"friend-{name}-{RUN}@example.test"


def owner(path, body, token):
    return call("POST", f"{API}/owner/{path}", body, token)


def invites(path, **body):
    return call("POST", f"{API}/v1/invites/{path}", body)


def accounts(email):
    return int(sql(f"select count(*) from auth.users where email = '{email}'"))


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")) or "docker" not in PSQL[0]:
        print("Set SUPABASE_ANON_KEY, a local SUPABASE_URL, and PSQL with the container of the database.")
        return 2
    project = next(x for x in PSQL if x.startswith("supabase_db_")).removeprefix("supabase_db_")

    # Ann is there from before, and her own bot has answered her.
    st, r = first.auth("POST", "signup", {"email": address("ann"), "password": "friend-" + os.urandom(6).hex()})
    assert st == 200, (st, r)
    ann, ann_id = r["access_token"], r["user"]["id"]
    ws = owner("bootstrap", {}, ann)[1]["workspace"]["id"]
    rest = lambda method, path, body=None: call(method, f"{BASE}/rest/v1/{path}", body, ann, headers={"apikey": KEY, "Prefer": "return=representation"})  # noqa: E731
    general = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id")[1][0]["id"]
    bot = exchange(owner("connect", {"workspace_id": ws, "handle": "helper", "channel_ids": [general]}, ann)[1]["connect_code"])[1]["token"]
    sql(ON)

    with SecondAuth(project, GOTRUE_DISABLE_SIGNUP="true") as url:
        first.auth = lambda method, path, body=None, token=None: call(method, f"{url}/{path}", body, token, headers={"apikey": KEY})

        def asks_mail(email):  # what the page asks for
            return first.auth("POST", "otp", {"email": email})

        # --- before there is an invite
        st, r = asks_mail(address("nobody"))
        check("sign-up is closed: an address without an account gets no mail", st == 422 and "ignups not allowed" in str(r), (st, r))
        st, r = owner("invites/mine/create", {}, ann)
        check("no invites before one's own bot has answered (409)", st == 409 and r["message"].startswith("invite_not_ready"), (st, r))
        st, said = rest("POST", "messages", {"workspace_id": ws, "channel_id": general, "sender_kind": "human", "sender_user_id": ann_id, "body": "@helper hi"})
        assert st == 201, (st, said)
        event = call("GET", API + "/v1/events?cursor=0&wait=0", None, bot)[1]["events"][0]
        st, r = call("POST", API + "/v1/messages", {"reply_to_event_id": event["event_id"], "body": "hello"}, bot)
        check("the bot answers", st in (200, 201), (st, r))
        st, made = owner("invites/mine/create", {}, ann)
        check("then there is a code to give away", st == 200 and made["left"] == 2 and [x["state"] for x in made["invites"]] == ["open"], (st, made))
        code = made["code"]

        # --- nothing but a good code
        before = int(sql("select count(*) from auth.users"))
        got = [invites("open", email=address("x"), **c)[0] for c in ({}, {"code": ""}, {"code": "BCDF-GHJK-BCDF-GHJK-BCDF-GHJK"}, {"code": None}, {"code": {"a": 1}})]
        got += [invites("open", code=code, email=e)[0] for e in ("", "no address", "a@b", "x" * 250 + "@example.test")]
        sql("update private.invite_settings set open_accounts = false")
        got += [invites("open", code=code, email=address("x"))[0], invites("look", code=code)[0]]
        sql("update private.invite_settings set open_accounts = true")
        check("without a good code there is no account", got == [404] * 5 + [400] * 4 + [403] * 2 and int(sql("select count(*) from auth.users")) == before, got)
        check("and still no mail", asks_mail(address("x"))[0] == 422)
        st, r = call("POST", f"{BASE}/rest/v1/rpc/hub_invite_open", {"p_code": code, "p_email": address("x")}, ann, headers={"apikey": KEY})
        check("nor past the api", st in (401, 403, 404) and accounts(address("x")) == 0, (st, r))

        # --- the friend
        st, r = invites("look", code=code)
        check("the link says that it is good, and nothing of Ann's address", (st, r) == (200, {"status": "ok"}), (st, r))
        ben = address("ben")
        at_once = [None] * 3
        def ask(i):
            at_once[i] = invites("open", code=code, email=ben.upper() if i % 2 else ben)
        threads = [threading.Thread(target=ask, args=(i,)) for i in range(3)]
        for t in threads: t.start()
        for t in threads: t.join()
        check("with the code there is an account, one, also when asked for three times at once", sorted({x[0] for x in at_once}) == [200] and accounts(ben) == 1, at_once)
        check("the account says that a code made it", sql(f"select raw_app_meta_data ? 'invite_opening' and raw_app_meta_data->>'provider' = 'email' from auth.users where email = '{ben}'") == "t")
        st, r = invites("open", code=code, email=address("ann"))
        check("an address that has an account gets the same answer", (st, r) == (200, {"status": "ok"}), (st, r))
        st, r = first.mail_sign_in(ben)
        check("and the sign-in mail comes, with a code that works", st == 200 and "access_token" in r, (st, r))
        ben_in = r["access_token"]
        st, r = owner("bootstrap", {}, ben_in)
        check("signed in, but the invite counts only now (403)", st == 403 and r["message"].startswith("invite_required"), (st, r))
        st, r = owner("invites/redeem", {}, ben_in)
        check("without typing it: free, no trial", (st, r) == (200, {"status": "ok", "kind": "free"}), (st, r))
        check("then there is a workspace", owner("bootstrap", {}, ben_in)[0] == 200)
        mine = owner("invites/mine", {}, ann)[1]
        check("Ann sees that someone joined, not who", [x["state"] for x in mine["invites"]] == ["joined"] and "ben" not in str(mine), mine)
        st, r = invites("open", code=code, email=address("carl"))
        check("the code is used up: nobody else gets in with it (409)", st == 409 and r["message"].startswith("invite_used_up") and accounts(address("carl")) == 0, (st, r))

        # --- taken back
        made = owner("invites/mine/create", {}, ann)[1]
        it = next(x for x in made["invites"] if x["state"] == "open")["id"]
        dora = address("dora")
        opened = invites("open", code=made["code"], email=dora)[0]
        other = owner(f"invites/mine/{it}/take-back", {}, ben_in)[0]
        st, r = owner(f"invites/mine/{it}/take-back", {}, ann)
        check("only who made it takes it back, and can make it again", (opened, other, st, r.get("left")) == (200, 409, 200, 2), (opened, other, st, r))
        check("no id: 400", owner(f"invites/mine/{'-' * 36}/take-back", {}, ann)[0] == 400)
        st, r = first.mail_sign_in(dora)
        st, r = owner("invites/redeem", {}, r["access_token"])
        check("an account it opened doesn't get in any more", st == 409 and r["message"].startswith("invite_revoked"), (st, r))

        # --- the day is full
        code = owner("invites/mine/create", {}, ann)[1]["code"]
        sql("update private.invite_settings set open_per_day = (select sum(opened) from private.invite_open_days where day = private.invite_day())")
        st, r = invites("open", code=code, email=address("eve"))
        check("no account is left for today: 429, and none is made", st == 429 and r["message"].startswith("invite_full") and accounts(address("eve")) == 0, (st, r))
        check("no account was opened that nobody asked for", int(sql("select count(*) from auth.users")) == before + 2)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        code = main()
    finally:
        if BASE.startswith(("http://127.0.0.1", "http://localhost")):
            sql(OFF)
    sys.exit(code)
