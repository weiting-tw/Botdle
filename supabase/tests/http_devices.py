"""Signing out other devices over HTTP on a local Supabase stack (`supabase start`), with real
sign-ins: that a device that was signed out is refused at once, the same button pressed twice at
once, two devices that sign each other out, and that AI assistants stay. Who may do what is in
devices.sql; live messages, files and everything else that stops, in http_sign_out_now.py.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_devices.py

Leaves a throwaway user in the scratch database. Never point it at the hosted project.
Standard library only.
"""
import base64
import json
import os
import shlex
import subprocess
import sys
import threading
import time
import uuid

from http_connect_and_revoke import API, BASE, KEY, call, check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
ROUNDS = 8


def sql(q):
    return subprocess.run(PSQL + ["-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], capture_output=True, text=True, check=True).stdout.strip()


def at_once(*jobs):
    """The answers of functions called at the same moment."""
    gate, out = threading.Barrier(len(jobs)), [None] * len(jobs)

    def run(i, job):
        gate.wait()
        out[i] = job()
    threads = [threading.Thread(target=run, args=x) for x in enumerate(jobs)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return out


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email, password = f"devices-{int(time.time())}-{os.getpid()}@example.test", "devices-" + os.urandom(6).hex()

    def auth(method, path, body=None, token=None, agent="Test"):
        return call(method, f"{BASE}/auth/v1/{path}", body, token, headers={"apikey": KEY, "User-Agent": agent})

    def rest(method, path, token, body=None):
        return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY})

    def rpc(token, name, **args):
        return rest("POST", f"rpc/{name}", token, args)

    def claims(token):
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))

    def device(agent):
        st, r = auth("POST", "token?grant_type=password", {"email": email, "password": password}, agent=agent)
        assert st == 200, (st, r)
        return {"token": r["access_token"], "refresh": r["refresh_token"], "id": claims(r["access_token"])["session_id"], "user": r["user"]["id"]}

    def alive(*devices):
        ids = ",".join(f"'{d['id']}'" for d in devices)
        return int(sql(f"select count(*) from auth.sessions where id in ({ids})"))

    st, r = auth("POST", "signup", {"email": email, "password": password})
    assert st == 200, (st, r)
    laptop, phone = device("Laptop/1"), device("Phone/1")
    ws = call("POST", API + "/owner/bootstrap", {}, laptop["token"])[1]["workspace"]["id"]
    client = str(uuid.uuid4())
    sql("insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method) "
        f"values ('{client}', 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none')")
    helper = {"id": str(uuid.uuid4())}
    sql("insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) "
        f"values ('{helper['id']}', '{laptop['user']}', now(), now(), '{client}')")

    # --- the list ---------------------------------------------------------------------
    st, r = rpc(laptop["token"], "my_sign_ins")
    seen = {d["id"]: d for d in r["devices"]} if st == 200 else {}
    check("both devices, with the browser Auth saw", seen.get(laptop["id"], {}).get("user_agent") == "Laptop/1"
          and seen.get(phone["id"], {}).get("user_agent") == "Phone/1", (st, r))
    check("this one is marked", seen.get(laptop["id"], {}).get("current") is True and seen.get(phone["id"], {}).get("current") is False, r)
    check("the assistant apart from them", [a["name"] for a in r["assistants"]] == ["Helper"] and helper["id"] not in seen, r)
    st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": phone["refresh"]}, agent="Phone/2")
    check("a device that renews its token stays the same one", st == 200 and claims(r["access_token"])["session_id"] == phone["id"], (st, r))
    phone.update(token=r["access_token"], refresh=r["refresh_token"])
    st, r = rpc(laptop["token"], "my_sign_ins")
    check("with the browser it has now", next(d for d in r["devices"] if d["id"] == phone["id"])["user_agent"] == "Phone/2", r)

    # --- signed out from the other one ------------------------------------------------------
    st, r = rpc(laptop["token"], "sign_out_device", p_session_id=phone["id"])
    check("the laptop signs the phone out", (st, r) == (200, {"signed_out": 1}), (st, r))
    st, r = auth("POST", "token?grant_type=refresh_token", {"refresh_token": phone["refresh"]})
    check("at once: the phone gets no new token", st == 400 and r.get("error_code") == "refresh_token_not_found", (st, r))
    st, r = auth("GET", "user", token=phone["token"])
    check("at once: Auth says that the sign-in is over", st == 403 and r.get("error_code") == "session_not_found", (st, r))
    st, r = call("POST", API + "/owner/bootstrap", {}, phone["token"])
    check("at once: the api function refuses it", st == 401, (st, r))
    for name, args in (("my_sign_ins", {}), ("sign_out_device", {"p_session_id": laptop["id"]}), ("sign_out_other_devices", {})):
        st, r = rpc(phone["token"], name, **args)
        check(f"at once: {name} refuses it", st == 401 and r["message"].startswith("signed_out"), (st, r))
    check("and the laptop is still signed in", auth("GET", "user", token=laptop["token"])[0] == 200)
    # The page tells people so before they sign a device out. If this fails, change its words.
    st, r = rest("GET", f"workspaces?id=eq.{ws}&select=id", phone["token"])
    check("at once: the phone can read nothing", st == 401 and r["message"].startswith("signed_out"), (st, r))
    c = claims(phone["token"])
    check("though its token has not expired", c["exp"] > time.time() + 60, c)
    check("and the laptop reads on", rest("GET", f"workspaces?id=eq.{ws}&select=id", laptop["token"]) == (200, [{"id": ws}]))

    # --- Auth's own sign-out takes along what belongs to the sign-in ----------------------------
    table = f"private.devices_http_{os.getpid()}"
    tablet = device("Tablet/1")
    sql(f"create table {table} (session_id uuid not null references auth.sessions (id) on delete cascade)")
    try:
        sql(f"insert into {table} values ('{tablet['id']}'), ('{laptop['id']}')")
        st, r = auth("POST", "logout?scope=local", {}, tablet["token"])
        check("the sign-out button ends one sign-in", st == 204 and alive(tablet) == 0 and alive(laptop) == 1, (st, r))
        rows = sql(f"select session_id from {table}")
        check("and a row that belongs to it goes too", rows == laptop["id"], rows)
    finally:
        sql(f"drop table {table}")

    # --- at the same time -------------------------------------------------------------------------
    got = []
    for _ in range(ROUNDS):
        phone = device("Phone/1")
        got.append(sorted(str(x) for x in at_once(*[lambda: rpc(laptop["token"], "sign_out_device", p_session_id=phone["id"])] * 2)))
    want = [str((200, {"signed_out": n})) for n in (0, 1)]
    check("pressed twice at once: one did it, one found nothing left", all(g == want for g in got), got)

    # Who loses is refused before the function runs (401), or by it, when both were let in (403).
    wrong = []
    for _ in range(ROUNDS):
        four = [device(f"Four/{i}") for i in range(4)]
        out = at_once(*[lambda d=d: rpc(d["token"], "sign_out_other_devices") for d in four])
        done = [d for d, (st, _) in zip(four, out) if st == 200]
        lost = [r["message"][:10] for st, r in out if st in (401, 403)]
        if len(done) != 1 or alive(*four) != 1 or alive(done[0]) != 1 or lost != ["signed_out"] * 3:
            wrong.append((alive(*four), out))
        laptop = done[0] if done else laptop
    check("four devices sign out all others at once: one is left, the others are told", not wrong, wrong)

    wrong = []
    for _ in range(ROUNDS):
        phone = device("Phone/1")
        out = at_once(lambda: rpc(laptop["token"], "sign_out_device", p_session_id=phone["id"]),
                      lambda: rpc(phone["token"], "sign_out_device", p_session_id=laptop["id"]))
        lost = [r["message"][:10] for st, r in out if st in (401, 403)]
        if [st for st, _ in out].count(200) != 1 or lost != ["signed_out"] or alive(laptop, phone) != 1:
            wrong.append((alive(laptop, phone), out))
        laptop = laptop if alive(laptop) else phone
    check("two devices sign each other out at once: one is left", not wrong, wrong)
    check("the assistant is still signed in after all of that", alive(helper) == 1)

    failed = [n for n, ok in results if not ok]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
