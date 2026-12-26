"""🔒 channels and plans over HTTP on a local Supabase stack (`supabase start`): signed-in people call the
database themselves, past the page. Without a plan every way in is refused with its code; a plan that ends keeps
the channel and opens no other.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_e2e_pro.py

Keys, locks and signatures are made up: the server can't tell. Leaves throwaway people in the scratch database.
Never point it at the hosted project. Standard library only.
"""
import base64
import hashlib
import json
import os
import sys
import uuid

from http_attachment_sweep import sql
from http_connect_and_revoke import BASE, KEY, call, check, join, results
from http_plan_limits import owner_call, person, rest


def b64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def rpc(name, args, user):
    return call("POST", f"{BASE}/rest/v1/rpc/{name}", args, user, headers={"apikey": KEY})


class Person:
    def __init__(self, name):
        self.token, self.id = person(name)
        self.enc, self.sig = (b64(b"\x04" + os.urandom(64)) for _ in range(2))

    def access(self):
        return rpc("e2e_access", {}, self.token)

    def make_keys(self, replaces=None):
        backup = {"v": 1, "user": self.id, "salt": b64(os.urandom(16)), "n": b64(os.urandom(12)), "ct": b64(os.urandom(450))}
        return rpc("e2e_set_identity", {"p_enc": self.enc, "p_sig": self.sig, "p_backup": backup, "p_replaces": replaces}, self.token)

    def roster(self, channel, epoch, prev, managers, others=()):
        """What a device uploads, and the hash the next one names."""
        people = sorted([(p, True) for p in managers] + [(p, False) for p in others], key=lambda m: m[0].id)
        h = b64(json.dumps({
            "v": 1, "channel": channel, "epoch": epoch, "prev": prev, "key_id": b64(os.urandom(32)), "issuer": self.id,
            "roster": [{"id": p.id, "kind": "person", "device": None, "enc": p.enc, "sig": p.sig, "manage": m} for p, m in people]}).encode())
        grant = b64(hashlib.sha256(base64.urlsafe_b64decode(h + "=" * (-len(h) % 4))).digest())
        return {"h": h, "s": b64(os.urandom(64)), "wraps": {p.id: b64(os.urandom(113)) for p, _ in people}}, grant

    def open(self, ws, channel, upload):
        return rpc("e2e_create_channel", {"p_workspace_id": ws, "p_channel_id": channel, "p_name": "vault-" + channel[:8], "p_upload": upload}, self.token)

    def grant(self, channel, upload):
        return rpc("e2e_grant", {"p_channel_id": channel, "p_upload": upload}, self.token)

    def joinable(self, channel):
        st, r = rpc("e2e_joinable", {"p_channel_id": channel}, self.token)
        return st, sorted(r) if st == 200 else r

    def say(self, ws, channel, epoch, grant):
        h = b64(json.dumps({"v": 1, "channel": channel, "epoch": epoch, "grant": grant, "id": str(uuid.uuid4()), "sender": self.id, "device": None,
                            "type": "text", "reply_to": None, "mentions": [], "due_at": None, "reassigns": None, "sent_at": "2026-12-27T01:02:03.456Z"}).encode())
        return rest("POST", "messages", {"workspace_id": ws, "channel_id": channel, "sender_kind": "human", "sender_user_id": self.id, "body": "",
                                         "e2e": {"h": h, "n": b64(os.urandom(12)), "ct": b64(os.urandom(300)), "s": b64(os.urandom(64))}}, self.token)[0]

    def reads(self, channel):
        return len(rest("GET", f"messages?channel_id=eq.{channel}&e2e=not.is.null&select=id", None, self.token)[1])


def refused(answer, code):
    st, r = answer
    return st == 403 and r["code"] == "42501" and r["message"].startswith(code + ": ")


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2

    pro, free = Person("e2e-pro"), Person("e2e-free")
    ws = owner_call("bootstrap", {}, pro.token)[1]["workspace"]["id"]
    ws_free = owner_call("bootstrap", {}, free.token)[1]["workspace"]["id"]
    ch, ch2, ch3 = (str(uuid.uuid4()) for _ in range(3))

    # --- without a plan
    st, r = free.access()
    check("someone new is told: not open to them, Pro has it", st == 200 and r == {"open": False, "keys": False, "plan": "Pro"}, (st, r))
    check("nobody asks without signing in", call("POST", f"{BASE}/rest/v1/rpc/e2e_access", {}, None, headers={"apikey": KEY})[0] in (401, 403))
    check("no keys", refused(free.make_keys(), "e2e_plan"), free.make_keys())
    a = free.open(ws_free, ch, free.roster(ch, 1, None, [free])[0])
    check("no channel, and the answer says why", refused(a, "e2e_plan"), a)
    a = rest("POST", "channels", {"id": ch, "workspace_id": ws_free, "name": "fake", "visibility": "private", "created_by": free.id, "e2e": True}, free.token)
    check("nor by writing the row", refused(a, "e2e_create"), a)
    plain = rest("POST", "channels", {"workspace_id": ws_free, "name": "plain", "visibility": "private", "created_by": free.id}, free.token)[1][0]
    st, r = rest("PATCH", f"channels?id=eq.{plain['id']}", {"e2e": True}, free.token)
    check("nor out of a channel that is there", st == 403, (st, r))
    st, r = free.grant(plain["id"], free.roster(plain["id"], 1, None, [free])[0])
    check("nor by giving one a roster", st == 403, (st, r))
    st = [rest("POST", t, {}, free.token)[0] for t in ("e2e_grants", "e2e_channels", "e2e_roster", "e2e_identities")]
    check("nor in the tables", st == [403] * 4, st)
    st = [rpc(f, {"p_user_id": pro.id}, free.token)[0] for f in ("e2e_may_open", "e2e_may_have_keys", "e2e_may_join")] + [rest("GET", t, None, free.token)[0] for t in ("plans", "e2e_people")]
    check("and the rules are out of reach", st == [404] * 5, st)
    check("nothing came of it", sql(f"select count(*) from public.channels where workspace_id = '{ws_free}' and e2e") == "0")

    # --- on Pro, and somebody on Free in the same workspace
    sql(f"insert into private.account_plans (user_id, plan_id) values ('{pro.id}', 'pro')")
    st, r = pro.access()
    check("on Pro it is open", r == {"open": True, "keys": True, "plan": "Pro"}, (st, r))
    first, hash1 = pro.roster(ch, 1, None, [pro])
    check("keys and a channel", (pro.make_keys()[0], pro.open(ws, ch, first)[0]) == (200, 200))
    general = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", None, pro.token)[1][0]["id"]
    join(pro.token, ws, free.token, free.id, channel_ids=[general])
    st, r = free.access()
    a = free.make_keys()
    check("on Free, in a workspace that has one: no keys", r == {"open": False, "keys": False, "plan": "Pro"} and refused(a, "e2e_plan"), (r, a))
    check("who can be added is told", pro.joinable(ch) == (200, [pro.id]), pro.joinable(ch))
    # A trial of a moment: keys from then don't let anybody in later.
    sql(f"insert into private.account_plans (user_id, plan_id) values ('{free.id}', 'pro')")
    check("on Pro: keys, and can be added", (free.make_keys()[0], pro.joinable(ch)) == (200, (200, sorted([pro.id, free.id]))))
    sql(f"update private.account_plans set expires_at = now() where user_id = '{free.id}'")
    upload, hash2 = pro.roster(ch, 2, hash1, [pro], [free])
    st, r = pro.grant(ch, upload)
    check("without a plan again: refused, and why", st >= 400 and r["message"] == f"e2e_member: {free.id} can't be added on their plan" and pro.joinable(ch) == (200, [pro.id]), (st, r))
    st = [p.joinable(c)[0] for p, c in ((free, ch), (free, plain["id"]), (pro, plain["id"]))]
    check("who can be added is told only to who manages it", st == [403] * 3, st)
    sql(f"update private.account_plans set expires_at = null where user_id = '{free.id}'")
    check("with a plan the same roster is taken; posts and reads", (pro.grant(ch, upload)[0], free.say(ws, ch, 2, hash2), free.reads(ch)) == (200, 201, 1))
    sql(f"update private.account_plans set expires_at = now() where user_id = '{free.id}'")
    a = [free.open(w, ch2, free.roster(ch2, 1, None, [free])[0]) for w in (ws, ws_free)]
    check("that plan over: opens none, in either workspace", all(refused(x, "e2e_plan") for x in a), a)

    # --- the plan ends just after a channel was opened
    upload, _ = pro.roster(ch2, 1, None, [pro])
    once = pro.open(ws, ch2, upload)
    sql(f"update private.account_plans set expires_at = now() where user_id = '{pro.id}'")
    again = pro.open(ws, ch2, upload)
    check("sent again after the end: it is there, once", once[0] == again[0] == 200 and again[1] == {**once[1], "duplicate": True}, (once, again))
    a = [pro.open(ws, ch3, pro.roster(ch3, 1, None, [pro])[0]), pro.open(ws, ch3, upload)]
    check("another one is refused", all(refused(x, "e2e_plan") for x in a), a)
    st, r = pro.access()
    check("told the same", r == {"open": False, "keys": True, "plan": "Pro"}, (st, r))
    upload, hash3 = pro.roster(ch, 3, hash2, [pro], [free])
    check("the channel goes on: new roster, posts, reads", (pro.grant(ch, upload)[0], pro.say(ws, ch, 3, hash3), free.say(ws, ch, 3, hash3), pro.reads(ch)) == (200, 201, 201, 3))
    free.enc, free.sig = (b64(b"\x04" + os.urandom(64)) for _ in range(2))
    renewed = free.make_keys(replaces=sql(f"select id from public.e2e_identities where user_id = '{free.id}' and retired_at is null"))[0]
    upload, hash4 = pro.roster(ch, 4, hash3, [pro], [free])
    check("new keys of who has no plan any more go in with one roster", (renewed, free.id in pro.joinable(ch)[1], pro.grant(ch, upload)[0], free.say(ws, ch, 4, hash4)) == (200, True, 200, 201), renewed)
    upload, _ = pro.roster(ch, 5, hash4, [pro])
    check("takes them out", (pro.grant(ch, upload)[0], free.reads(ch), pro.reads(ch)) == (200, 0, 4))

    failed = [n for n, ok in results if not ok]
    print(f"{len(results) - len(failed)}/{len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
