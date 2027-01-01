"""Several workspaces of one's own over HTTP on a local Supabase stack (`supabase start`):
/owner/workspaces/create, many requests at once at the limit and with the same request_id,
and what the page asks the database itself (my_workspaces, workspace_seen). The rules one
by one are checked in many_workspaces.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_many_workspaces.py

Changes the limit and the invite setting of the whole scratch database, and switches plan limits on, for a moment: run it
alone. Leaves its throwaway users there. Never point it at the hosted project. Standard
library only.
"""
import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor

from http_account_deletion import sql, through_client
from http_connect_and_revoke import API, BASE, KEY, call, check, join, results


def sign_up(name):
    email = f"many-{name}-{os.urandom(6).hex()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "many-" + os.urandom(6).hex()}, headers={"apikey": KEY})
    return auth["access_token"], auth["user"]["id"]


def create(token, name="One more", request_id=None):
    return call("POST", API + "/owner/workspaces/create", {"name": name, "request_id": request_id or str(uuid.uuid4())}, token)


def rest(method, path, body, token):
    return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY, "Prefer": "return=representation"})


def direct(token, uid):
    return rest("POST", "workspaces", {"name": "Straight in", "owner_id": uid}, token)


def mine(token):
    return rest("POST", "rpc/my_workspaces", {}, token)


def owns(uid):
    return int(sql(f"select count(*) from public.workspaces where owner_id = '{uid}'"))


def at_once(calls):
    with ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(lambda f: f(), calls))


def over(answer):
    return "workspace_limit" in str(answer[1]) and answer[0] >= 400


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    ann, ann_id = sign_up("ann")
    first = call("POST", API + "/owner/bootstrap", {"lang": "en"}, ann)[1]["workspace"]["id"]

    # One more.
    rid = str(uuid.uuid4())
    st, r = create(ann, "  Tea house ", rid)
    second = r["workspace"]["id"] if st == 200 else None
    check("one more, with the name tidied up", st == 200 and second != first and (r["workspace"]["name"], r["workspace"]["owner_id"]) == ("Tea house", ann_id), (st, r))
    st, r = rest("GET", f"channels?workspace_id=eq.{second}&select=name", None, ann)
    check("the page reads #general in it at once", (st, r) == (200, [{"name": "general"}]), (st, r))
    st, r = create(ann, "Tea house", rid)
    check("the same request again: the same one", st == 200 and r["workspace"]["id"] == second and owns(ann_id) == 2, (st, r))
    st, r = mine(ann)
    check("my_workspaces has both, the oldest first", st == 200 and [w["id"] for w in r["workspaces"]] == [first, second] and (r["owned"], r["max_owned"]) == (2, 5), (st, r))
    for route in ("own", None):
        st, r = call("POST", f"{API}/owner/" + (f"workspaces/{route}" if route else "bootstrap"), {}, ann)
        check(f"{route or 'bootstrap'}, which older pages call, still gives the first", st == 200 and r["workspace"]["id"] == first, (st, r))

    # What is refused.
    for name, got, want in [
        ("no sign-in: 401", create(None), 401),
        ("a blank name: 400", create(ann, " \u3000 "), 400),
        ("no name: 400", create(ann, None), 400),
        ("a name that is no text: 400", create(ann, {"a": 1}), 400),
        ("81 characters: 400", create(ann, "x" * 81), 400),
        ("no request_id: 400", call("POST", API + "/owner/workspaces/create", {"name": "x"}, ann), 400),
        ("a request_id that is no id: 400", create(ann, "x", "1"), 400),
        ("an OAuth client: 403", create(through_client(ann, str(uuid.uuid4()))), 403),
        ("an OAuth client asks for the list: 403", mine(through_client(ann, str(uuid.uuid4()))), 403),
        ("the hub's function past the api function: 403", rest("POST", "rpc/hub_create_workspace", {"p_user_id": ann_id, "p_name": "x", "p_request_id": rid}, ann), 403),
    ]:
        check(name, got[0] == want, got)
    check("and nothing was made", owns(ann_id) == 2, owns(ann_id))

    # At once. The same request eight times, twice, while there is room for more.
    for have in (3, 4):
        rid = str(uuid.uuid4())
        got = at_once([lambda: create(ann, "Twin", rid)] * 8)
        check("the same request eight times at once makes one", [g[0] for g in got] == [200] * 8 and len({g[1]["workspace"]["id"] for g in got}) == 1 and owns(ann_id) == have, (got, owns(ann_id)))
    got = at_once([lambda: create(ann)] * 10)
    check("ten at once with room for one: one", owns(ann_id) == 5 and sorted(g[0] for g in got) == [200] + [429] * 9 and sum(map(over, got)) == 9, (owns(ann_id), got))
    st, r = create(ann, "Twin", rid)
    check("at the limit an earlier request still has its answer", st == 200 and r["workspace"]["name"] == "Twin" and owns(ann_id) == 5, (st, r))
    ben, ben_id = sign_up("ben")
    for _ in range(4):
        create(ben)
    got = at_once([lambda: direct(ben, ben_id), lambda: create(ben)] * 5)
    check("the same with the page's own inserts among them", owns(ben_id) == 5 and sum(map(over, got)) == 9, (owns(ben_id), got))

    try:
        sql("update private.workspace_settings set max_owned = 6")
        got = create(ben), create(ben)
        check("another number in the settings counts at once", got[0][0] == 200 and got[1][0] == 429 and "at most 6" in got[1][1]["message"] and mine(ben)[1]["max_owned"] == 6, got)

        # Without an invite code, also when all come at once.
        sql("update private.invite_settings set required_from = now() - interval '1 second'")
        cat, cat_id = sign_up("cat")
        join(ann, first, cat, cat_id, "admin")
        got = at_once([lambda: create(cat), lambda: direct(cat, cat_id)] * 4)
        check("without an invite code there is none, whichever way", owns(cat_id) == 0 and all(g[0] == 403 and "invite_required" in str(g[1]) for g in got), got)
    finally:
        sql("update private.workspace_settings set max_owned = 5")
        sql("update private.invite_settings set required_from = null")

    # By plan, while the limits are on.
    try:
        sql("update private.plan_settings set enforce = true")
        st, r = call("POST", API + "/owner/plan", {}, ben)
        check("the plans say how many", st == 200 and {p["id"]: p["workspaces"] for p in r["plans"]} == {"free": 1, "pro": 5}, (st, r))
        check("who has six on Free keeps them, and gets no more", create(ben)[0] == 429 and (owns(ben_id), mine(ben)[1]["max_owned"], len(mine(ben)[1]["workspaces"])) == (6, 1, 6), mine(ben))
        dan, dan_id = sign_up("dan")
        join(ann, first, dan, dan_id, "admin")
        got = at_once([lambda: create(dan), lambda: create(dan)])
        check("two at once on Free: one", owns(dan_id) == 1 and sorted(g[0] for g in got) == [200, 429] and sum(map(over, got)) == 1, (owns(dan_id), got))
        eve, eve_id = sign_up("eve")
        rid = str(uuid.uuid4())
        got = at_once([lambda: create(eve, "Twin", rid)] * 8)
        check("the same request eight times at once on Free: one, for all", [g[0] for g in got] == [200] * 8 and len({g[1]["workspace"]["id"] for g in got}) == 1 and owns(eve_id) == 1, (got, owns(eve_id)))
        fay, fay_id = sign_up("fay")
        got = at_once([lambda: direct(fay, fay_id), lambda: create(fay), lambda: call("POST", API + "/owner/workspaces/own", {}, fay)] * 3)
        check("the first of a new account, every way at once: one", owns(fay_id) == 1 and all(g[0] in (200, 201) or over(g) for g in got), (owns(fay_id), got))
        # The plan changes, and the job that looks at the plans runs, as workspaces are made.
        sql(f"insert into private.account_plans (user_id, plan_id) values ('{dan_id}', 'pro')")
        got = at_once([lambda: create(dan), lambda: direct(dan, dan_id), lambda: sql("select private.plan_sweep()"),
                       lambda: sql(f"update private.account_plans set updated_at = now() where user_id = '{dan_id}'")] * 4)
        made = [g for g in got if isinstance(g, tuple)]
        check("Pro: five, and nobody gets in the way of another", owns(dan_id) == 5 and sum(g[0] in (200, 201) for g in made) == 4 and sum(map(over, made)) == 4, (owns(dan_id), got))
        sql(f"update private.account_plans set expires_at = now() where user_id = '{dan_id}'")
        st, r = mine(dan)
        check("Pro ended: all are there, and there is no further one", create(dan)[0] == 429 and owns(dan_id) == 5 and (r["max_owned"], r["owned"], len(r["workspaces"])) == (1, 5, 6), (st, r))
    finally:
        sql("update private.plan_settings set enforce = false")

    # News, and the end of a sign-in.
    st, r = mine(cat)
    check("nothing new right after joining", st == 200 and [(w["id"], w["news"], w["mine"], w["role"]) for w in r["workspaces"]] == [(first, False, False, "admin")], (st, r))
    general = rest("GET", f"channels?workspace_id=eq.{first}&select=id", None, ann)[1][0]["id"]
    st, r = rest("POST", "messages", {"workspace_id": first, "channel_id": general, "sender_kind": "human", "sender_user_id": ann_id, "body": "hi"}, ann)
    check("ann writes: new for cat, not for ann", st == 201 and mine(cat)[1]["workspaces"][0]["news"] is True and mine(ann)[1]["workspaces"][0]["news"] is False, (st, r))
    st, r = rest("POST", "rpc/workspace_seen", {"p_workspace_id": first}, cat)
    check("seen", st in (200, 204) and mine(cat)[1]["workspaces"][0]["news"] is False, (st, r))
    st, r = rest("POST", "rpc/workspace_seen", {"p_workspace_id": second}, cat)
    check("not one that cat is not in", st == 403, (st, r))
    call("POST", f"{API}/owner/members/{cat_id}/remove", {"workspace_id": first}, ann)
    check("removed, cat sees nothing of it", mine(cat)[1] == {"max_owned": 5, "owned": 0, "workspaces": []}, mine(cat))
    st, _ = call("POST", BASE + "/auth/v1/logout?scope=local", {}, ben, headers={"apikey": KEY})
    got = mine(ben), rest("POST", "rpc/workspace_seen", {"p_workspace_id": first}, ben), create(ben)
    check("signed out: 401", st == 204 and [g[0] for g in got] == [401] * 3, (st, got))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
