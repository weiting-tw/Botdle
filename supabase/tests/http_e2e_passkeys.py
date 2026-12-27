"""Copies of one's 🔒 keys for a passkey, on a local Supabase stack (`supabase start`), with the real Auth and real
passkeys: who adds and reads them over HTTP, that deleting the passkey or the account through Auth works and takes
them along, and what holds when two things happen at once. Every shape that is refused is in e2e_passkeys.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \
        python3 supabase/tests/http_e2e_passkeys.py

Leaves throwaway users in the scratch database. Never point it at the hosted project. Standard library only.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
from http_account_deletion import SERVICE, through_client  # noqa: E402
from http_confirm_first import PSQL, add as add_passkey, auth, enter, mail_sign_in, sql  # noqa: E402
from http_connect_and_revoke import BASE, KEY, call, check, results  # noqa: E402
from passkey import Device, b64  # noqa: E402


def rest(method, path, body=None, token=None):
    return call(method, f"{BASE}/rest/v1/{path}", body, token, headers={"apikey": KEY})


def said(answer, status, code):
    # PostgREST answers 500 to 55000 and 54000, as for the other e2e functions; the page reads the message.
    return answer[0] == status and isinstance(answer[1], dict) and str(answer[1].get("message", "")).startswith(code)


class Session:
    """One psql, as a signed-in person. An error comes back as text, 'ERROR <sqlstate> <message>'."""

    def __init__(self, user=None):
        self.p = subprocess.Popen(PSQL + ["-qAtX"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
        self.pid = self.run("select pg_backend_pid()")
        if user:
            self.run(f"""select set_config('request.jwt.claims', '{json.dumps({"sub": user, "role": "authenticated"})}', false)""")
            self.run("set role authenticated")

    def send(self, q):
        self.p.stdin.write(q + "\n;\n\\if :ERROR\n\\echo ERROR :SQLSTATE :LAST_ERROR_MESSAGE\n\\endif\n\\echo ~done~\n")

    def answer(self):
        lines = []
        for line in self.p.stdout:
            if line.strip() == "~done~":
                return "\n".join(lines)
            lines.append(line.rstrip("\n"))
        raise RuntimeError("psql ended")

    def run(self, q):
        self.send(q)
        return self.answer()


class Person:
    def __init__(self, name, listed=True):
        self.email = f"{name}-{int(time.time())}-{os.getpid()}@e2e-passkeys.example.test"
        st, r = auth("POST", "signup", {"email": self.email, "password": "e2e-" + os.urandom(6).hex()})
        assert st == 200, (st, r)
        self.id = r["user"]["id"]
        self.token = mail_sign_in(self.email)[1]["access_token"]
        if listed:
            sql(f"insert into private.e2e_people (user_id) values ('{self.id}')")
        self.keys = None

    def passkey(self):
        device = Device()
        st, r = add_passkey(self.token, device)
        assert st == 200, (st, r)
        device.passkey = r["id"]
        return device

    def backup(self, device=None):
        text = {"v": 1, "user": self.id, "salt": b64(os.urandom(16)), "n": b64(os.urandom(12)), "ct": b64(os.urandom(400))}
        return {**text, "passkey": b64(device.id)} if device else text

    def new_keys(self):
        """The arguments of e2e_set_identity."""
        return {"p_enc": b64(b"\x04" + os.urandom(64)), "p_sig": b64(b"\x04" + os.urandom(64)), "p_backup": self.backup(), "p_replaces": self.keys}

    def make_keys(self):
        st, r = rest("POST", "rpc/e2e_set_identity", self.new_keys(), self.token)
        if st == 200:
            self.keys = r
        return st, r

    def copy(self, device, token=None, keys=None, replaces=None):
        return rest("POST", "rpc/e2e_add_passkey_backup", {"p_identity_id": keys or self.keys, "p_backup": self.backup(device), "p_replaces": replaces}, token or self.token)

    def copies(self, token=None):
        """As the page reads them, oldest first."""
        st, r = rest("GET", "e2e_passkey_backups?select=id,passkey_id,identity_id,backup,created_at&order=created_at,id", None, token or self.token)
        return r if st == 200 else (st, r)


def kept(device):
    return int(sql(f"select count(*) from public.e2e_passkey_backups where passkey_id = '{device.passkey}'"))


def call_sql(name, *args):
    def part(a):
        return "null" if a is None else "'" + (json.dumps(a) if isinstance(a, dict) else a) + "'"
    return f"select public.{name}({', '.join(map(part, args))})"


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    ann, ben, out = Person("ann"), Person("ben"), Person("out", listed=False)
    phone, laptop, bens, outs = ann.passkey(), ann.passkey(), ben.passkey(), out.passkey()

    # --- who adds and reads ---------------------------------------------------------------------
    st, r = out.make_keys()
    check("no plan, not on the list: no keys", said((st, r), 403, "e2e_plan"), (st, r))
    assert ann.make_keys()[0] == 200 and ben.make_keys()[0] == 200
    st, r = out.copy(outs, keys=ann.keys)
    check("no plan, not on the list: no copy", said((st, r), 403, "e2e_off"), (st, r))
    st, r = ann.copy(phone)
    check("a copy for one's own passkey", st == 200 and [c["id"] for c in ann.copies()] == [r], (st, r))
    check("is read back as it was sent, with the passkey as Auth lists it",
          [(c["passkey_id"], c["backup"]["passkey"]) for c in ann.copies()] == [(phone.passkey, b64(phone.id))]
          and phone.passkey in [p["id"] for p in auth("GET", "passkeys", token=ann.token)[1]], ann.copies())
    st, r = enter(phone)
    check("the passkey signs in, and that sign-in reads the copy", st == 200 and len(ann.copies(r["access_token"])) == 1, (st, r))
    elsewhere = r["access_token"]
    st, r = ann.copy(bens)
    check("someone else's passkey: refused", said((st, r), 500, "e2e_passkey_gone"), (st, r))
    st, r = ann.copy(phone, keys=ben.keys)
    check("someone else's keys: refused", said((st, r), 500, "e2e_identity_changed"), (st, r))
    assert ben.copy(bens)[0] == 200
    check("nobody reads another's", [c["passkey_id"] for c in ben.copies()] == [bens.passkey] and out.copies() == [], (ben.copies(), out.copies()))
    st, r = rest("GET", "e2e_passkey_backups?select=id")
    check("nor does a request without a sign-in", st in (401, 403), (st, r))
    client = sql("""insert into auth.oauth_clients (id, client_name, registration_type, redirect_uris, grant_types, token_endpoint_auth_method)
        values (gen_random_uuid(), 'agent', 'dynamic', 'http://localhost/cb', 'authorization_code', 'none') returning id""")
    helper = through_client(ann.token, client)
    st, r = ann.copy(phone, helper)
    check("an AI assistant adds none and reads none", st == 403 and ann.copies(helper) == [] and kept(phone) == 1, (st, r, ann.copies(helper)))
    row = {"user_id": ann.id, "identity_id": ann.keys, "passkey_id": phone.passkey, "backup": ann.backup(phone)}
    tries = [rest("POST", "e2e_passkey_backups", row, ann.token), rest("PATCH", f"e2e_passkey_backups?user_id=eq.{ann.id}", {"backup": {}}, ann.token),
             rest("DELETE", f"e2e_passkey_backups?user_id=eq.{ann.id}", None, ann.token)]
    check("the table takes no direct change", [t[0] for t in tries] == [403] * 3 and kept(phone) == 1, tries)
    st, r = auth("POST", "logout?scope=local", token=elsewhere)
    st2, r2 = ann.copy(phone, elsewhere)
    check("a device that is signed out: neither", st == 204 and said((st2, r2), 401, "signed_out") and said(ann.copies(elsewhere), 401, "signed_out"), (st, st2, r2))

    # --- five for each --------------------------------------------------------------------------
    added = [ann.copy(phone)[0] for _ in range(5)]
    was = [c["id"] for c in ann.copies()]
    check("five, not six", added == [200] * 4 + [500] and len(was) == 5, added)
    st, r = ann.copy(phone, replaces=was[1])
    check("not in place of a newer one", said((st, r), 500, "e2e_limit") and [c["id"] for c in ann.copies()] == was, (st, r))
    st, r = ann.copy(phone, replaces=was[0])
    check("in place of the oldest", st == 200 and [c["id"] for c in ann.copies()] == was[1:] + [r], (st, r))
    st, r = ann.copy(laptop, replaces=was[1])
    check("nothing is replaced for a passkey with room", said((st, r), 400, "e2e_malformed") and kept(phone) == 5, (st, r))
    assert ann.copy(laptop)[0] == 200

    # --- what makes them go ----------------------------------------------------------------------
    recovery = f"select count(*) from public.e2e_backups where user_id = '{ann.id}'"
    before = sql(recovery)
    st, r = auth("DELETE", f"passkeys/{phone.passkey}", token=ann.token)
    check("Auth deletes the passkey, and its copies go; the others' stay",
          st < 300 and enter(phone)[0] >= 400 and (kept(phone), kept(laptop), kept(bens)) == (0, 1, 1), (st, r, kept(phone), kept(laptop), kept(bens)))
    st, r = ann.make_keys()
    check("new keys: the copies of the ones before go", st == 200 and (kept(laptop), kept(bens)) == (0, 1), (st, r))
    check("the recovery backups stay", int(sql(recovery)) == int(before) + 1, sql(recovery))
    assert ann.copy(laptop)[0] == 200
    st, r = call("DELETE", f"{BASE}/auth/v1/admin/users/{ben.id}", None, SERVICE, headers={"apikey": SERVICE})
    check("Auth deletes the account, and its copies go", st == 200 and (kept(bens), kept(laptop)) == (0, 1) and enter(bens)[0] >= 400, (st, r))

    # --- two at once -------------------------------------------------------------------------------
    # The first stays open until the second is seen waiting for it. The waiting is part of what is checked.
    watch, one, two, owner = Session(), Session(ann.id), Session(ann.id), Session()

    def together(first, sql_a, sql_b):
        first.run("begin")
        a = first.run(sql_a)
        two.send(sql_b)
        b, waited, end = [], False, time.time() + 30
        reading = threading.Thread(target=lambda: b.append(two.answer()))
        reading.start()
        while not waited and reading.is_alive() and time.time() < end:
            waited = watch.run(f"select wait_event_type from pg_stat_activity where pid = {two.pid} and state = 'active'") == "Lock"
        first.run("commit")
        reading.join()
        return a, b[0], waited

    def adding(device, replaces=None):
        return call_sql("e2e_add_passkey_backup", ann.keys, ann.backup(device), replaces)

    is_id = re.compile(r"[0-9a-f-]{36}").fullmatch
    for _ in range(3):
        assert ann.copy(laptop)[0] == 200
    a, b, waited = together(one, adding(laptop), adding(laptop))
    check("two add the fifth: one does", is_id(a) and b.startswith("ERROR 54000 e2e_limit") and waited and kept(laptop) == 5, (a, b, waited))
    oldest = ann.copies()[0]["id"]
    a, b, waited = together(one, adding(laptop, oldest), adding(laptop, oldest))
    check("two replace the oldest: one does", is_id(a) and b.startswith("ERROR 54000 e2e_limit") and waited and kept(laptop) == 5, (a, b, waited))
    # Auth has the passkey, and goes for its copies only when the other one is under way.
    oldest = ann.copies()[0]["id"]
    owner.run("begin")
    owner.run(f"select 1 from auth.webauthn_credentials where id = '{laptop.passkey}' for update")
    two.send(adding(laptop, oldest))
    end = time.time() + 30
    while not (waited := watch.run(f"select wait_event_type from pg_stat_activity where pid = {two.pid} and state = 'active'") == "Lock") and time.time() < end:
        pass
    a = owner.run(f"delete from public.e2e_passkey_backups where passkey_id = '{laptop.passkey}'")
    owner.run("rollback")
    b = two.answer()
    check("the passkey is deleted while the oldest is replaced: neither waits for the other", waited and "ERROR" not in a and is_id(b) and kept(laptop) == 5, (a, b, waited))
    new = ann.new_keys()
    a, b, waited = together(one, call_sql("e2e_set_identity", new["p_enc"], new["p_sig"], new["p_backup"], new["p_replaces"]), adding(laptop))
    check("a copy while the keys are replaced: none for the old ones", is_id(a) and b.startswith("ERROR 55000 e2e_identity_changed") and waited and kept(laptop) == 0, (a, b, waited))
    ann.keys = a
    a, b, waited = together(owner, f"delete from auth.webauthn_credentials where id = '{laptop.passkey}'", adding(laptop))
    check("a copy while its passkey is deleted: none, and it says why", b.startswith("ERROR 55000 e2e_passkey_gone") and waited and kept(laptop) == 0, (a, b, waited))

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
    return 0 if results and all(ok for _, ok in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
