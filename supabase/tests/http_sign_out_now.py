"""Signing a device out counts from its next request, on a local Supabase stack (`supabase start`),
with real sign-ins: reading, writing, functions, live messages (over a real websocket) and files stop
for the device that was signed out, and go on for the others, other people, AI assistants, connectors
and the service key. What a link that was made before still opens; the switch; and that a fault
in the check locks nobody out. The answers of the check itself are in sign_out_now.sql.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> SUPABASE_JWT_SECRET=<...> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_sign_out_now.py

Switches the check off and on, and plan limits on, for the whole database, so nothing else may run beside it; it is as
before at the end. Leaves throwaway users in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import base64
import contextlib
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from http_account_deletion import PSQL, SERVICE, signed, sql
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, join, results
from http_files_r2 import png

PICTURE = png(256, 1)
FILE = b"\x89PNG\r\n\x1a\n" + b"0" * 100
SET = "alter role authenticator set pgrst.db_pre_request = 'public.check_sign_in'; notify pgrst, 'reload config'"
RESET = "alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config'"


def until(fn, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.1)
    return False


def psql(text):
    return subprocess.run([*PSQL, "-v", "ON_ERROR_STOP=1", "-qAt"], input=text, capture_output=True, text=True, timeout=60)


@contextlib.contextmanager
def locked(table):
    """Nobody else can read the table meanwhile."""
    p = subprocess.Popen([*PSQL, "-qAt"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        p.stdin.write(f"begin; lock table {table} in access exclusive mode; select 'locked';\n")
        p.stdin.flush()
        assert p.stdout.readline().strip() == "locked"
        yield
    finally:
        p.communicate("rollback;\n", timeout=30)


def claims(token):
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


class Live:
    """One device's live connection: supabase-js as far as postgres_changes needs it."""

    def __init__(self, token, *tables):
        host, port = urllib.parse.urlsplit(BASE).hostname, urllib.parse.urlsplit(BASE).port
        self.sock = socket.create_connection((host, port), timeout=20)
        self.sock.sendall((f"GET /realtime/v1/websocket?apikey={KEY}&vsn=1.0.0 HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        self.buf = b""
        while b"\r\n\r\n" not in self.buf:
            more = self.sock.recv(4096)
            assert more, self.buf
            self.buf += more
        head, self.buf = self.buf.split(b"\r\n\r\n", 1)
        assert b" 101 " in head.split(b"\r\n")[0], head
        self.sock.settimeout(None)
        self.lock, self.changes, self.said, self.up, self.closed = threading.Lock(), [], [], False, False
        threading.Thread(target=self.read, daemon=True).start()
        topic = f"realtime:test-{uuid.uuid4()}"
        self.send(topic, "phx_join", {"access_token": token, "config": {
            "broadcast": {"ack": False, "self": False}, "presence": {"key": ""}, "private": False,
            "postgres_changes": [{"event": "*", "schema": "public", "table": t} for t in tables or ("messages",)]}})
        threading.Thread(target=self.beat, daemon=True).start()

    def frame(self, opcode, data):
        mask, n = os.urandom(4), len(data)
        size = bytes([0x80 | n]) if n < 126 else b"\xfe" + struct.pack(">H", n)
        with self.lock:
            self.sock.sendall(bytes([0x80 | opcode]) + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def send(self, topic, event, payload):
        self.frame(1, json.dumps({"topic": topic, "event": event, "payload": payload, "ref": "1", "join_ref": "1"}).encode())

    def beat(self):
        while not self.closed:
            time.sleep(20)
            try:
                self.send("phoenix", "heartbeat", {})
            except OSError:
                return

    def take(self, n):
        while len(self.buf) < n:
            more = self.sock.recv(65536)
            if not more:
                raise OSError("closed")
            self.buf += more
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def read(self):
        text = b""
        try:
            while True:
                a, b = self.take(2)
                n = b & 127
                n = struct.unpack(">H", self.take(2))[0] if n == 126 else struct.unpack(">Q", self.take(8))[0] if n == 127 else n
                data, op = self.take(n), a & 15
                if op == 8:
                    raise OSError("closed")
                if op == 9:
                    self.frame(10, data)
                if op not in (0, 1):
                    continue
                text += data
                if a & 128:
                    self.got(json.loads(text))
                    text = b""
        except OSError:
            self.closed = True

    def got(self, m):
        p = m["payload"]
        if m["event"] == "postgres_changes":
            self.changes.append({**p["data"], "at": time.time()})
        elif m["event"] != "phx_reply" or p.get("status") != "ok":
            self.said.append(m)
            if m["event"] == "system" and p.get("extension") == "postgres_changes" and p.get("status") == "ok":
                self.up = True

    def of(self, row, *types):
        """The changes to this row: in what came, its id is in the record, or in the old one."""
        return [c for c in list(self.changes) if row in ((c.get("record") or {}).get("id"), (c.get("old_record") or {}).get("id"))
                and (not types or c["type"] in types)]

    def stop(self):
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    limits = sql("select enforce from private.plan_settings")
    sql("update private.plan_settings set enforce = true")  # pictures for bots are only there with plans
    try:
        return checks()
    finally:
        sql(f"update private.plan_settings set enforce = {'true' if limits == 't' else 'false'}")


def checks():
    run = f"{int(time.time())}-{os.getpid()}"

    def auth(method, path, body=None, token=None):
        return call(method, f"{BASE}/auth/v1/{path}", body, token, headers={"apikey": KEY})

    def person(name):
        who = {"email": f"{name}-now-{run}@example.test", "password": "now-" + os.urandom(6).hex()}
        st, r = auth("POST", "signup", who)
        assert st == 200, (st, r)
        return {**who, "id": r["user"]["id"]}

    def device(who):
        st, r = auth("POST", "token?grant_type=password", {"email": who["email"], "password": who["password"]})
        assert st == 200, (st, r)
        return {"token": r["access_token"], "id": claims(r["access_token"])["session_id"], "user": who["id"]}

    def rest(method, path, d, body=None, **headers):
        return call(method, f"{BASE}/rest/v1/{path}", body, d["token"], headers={"apikey": KEY, **headers})

    def rpc(d, name, **args):
        return rest("POST", f"rpc/{name}", d, args)

    def out(answer):
        """Refused because the device is signed out: 401, and words that the page knows."""
        return answer[0] == 401 and (answer[1] or {}).get("message", "").startswith("signed_out")

    ann, bob = person("ann"), person("bob")
    laptop, phone, bobs = device(ann), device(ann), device(bob)
    ws = call("POST", API + "/owner/bootstrap", {}, laptop["token"])[1]["workspace"]["id"]
    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id", laptop)[1][0]["id"]
    join(laptop["token"], ws, bobs["token"], bob["id"])

    def say(d, body, files=()):
        return rest("POST", "messages", d, {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": d["user"],
                                            "body": body, "attachments": list(files)}, Prefer="return=representation")

    def said(d, body, files=()):
        st, r = say(d, body, files)
        assert st == 201, (st, r)
        return r[0]["id"]

    def reads(d):
        st, r = rest("GET", f"messages?channel_id=eq.{gen}&select=id", d)
        return st == 200 and len(r) > 0

    def writes(d):
        return say(d, "still here")[0] == 201

    def messages():
        return int(sql(f"select count(*) from public.messages where channel_id = '{gen}'"))

    def live(d, *tables):
        c = Live(d["token"], *tables)
        assert until(lambda: c.up), c.said
        return c

    # --- files, a connector, an AI assistant ----------------------------------------------------
    def slot(d, name="a.png"):
        return call("POST", API + "/owner/attachments", {"channel_id": gen, "name": name, "mime": "image/png", "size": len(FILE)}, d["token"])

    def put(s):
        url = BASE + "/storage/v1/" + s["upload_url"].split("/storage/v1/", 1)[1]
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=FILE, method="PUT", headers=s["headers"]), timeout=30) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code

    def fetch(url, d=None):
        req = urllib.request.Request(BASE + "/storage/v1/" + url.split("/storage/v1/", 1)[-1])
        if d:
            req.add_header("apikey", KEY)
            req.add_header("Authorization", "Bearer " + d["token"])
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def links(d, ids):
        return call("POST", API + "/owner/attachments/urls", {"message_ids": ids}, d["token"])

    def sign_icon(d):
        return call("POST", f"{BASE}/storage/v1/object/sign/bot-icons/{icon}", {"expiresIn": 60}, d["token"], headers={"apikey": KEY})

    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "clerk", "channel_ids": [gen]}, laptop["token"])[1]
    bot = exchange(code["connect_code"])[1]["token"]
    agent = rest("GET", f"agents?workspace_id=eq.{ws}&handle=eq.clerk&select=id", laptop)[1][0]["id"]
    sql(f"insert into private.account_plans (user_id, plan_id) values ('{ann['id']}', 'pro')")
    st, r = call("POST", f"{API}/owner/agents/{agent}/icon", {"image": base64.b64encode(PICTURE).decode()}, laptop["token"])
    assert st == 200, (st, r)
    icon = r["icon"]

    def syncs():
        st, r = call("POST", BASE + "/rest/v1/rpc/connector_sync", {"p_token": bot}, headers={"apikey": KEY})
        return st == 200 and "events" in r

    def service():
        st, r = call("GET", f"{BASE}/rest/v1/workspaces?id=eq.{ws}&select=id", None, SERVICE, headers={"apikey": SERVICE})
        return (st, r) == (200, [{"id": ws}])

    client = str(uuid.uuid4())
    sql("insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method) "
        f"values ('{client}', 'dynamic', 'http://localhost/cb', 'authorization_code', 'Helper', 'none')")
    helper_id = str(uuid.uuid4())
    sql(f"insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values ('{helper_id}', '{ann['id']}', now(), now(), '{client}')")
    # The token Auth would give it: a person's, with the client and a sign-in of its own.
    helper = {"token": signed({**claims(laptop["token"]), "session_id": helper_id, "client_id": client})}

    def assists():
        st, r = call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_channels", "arguments": {}}}, helper["token"])
        return st == 200 and not r["result"].get("isError") and rest("GET", "workspaces?select=id", helper) == (200, [])

    def others():
        return {"the laptop reads and writes": reads(laptop) and writes(laptop), "bob reads and writes": reads(bobs) and writes(bobs),
                "the AI assistant works": assists(), "a connector gets its work with the publishable key": syncs(), "the service key works": service()}

    # --- before -------------------------------------------------------------------------------------
    check("before: the phone reads and writes", reads(phone) and writes(phone))
    for name, ok in others().items():
        check(f"before: {name}", ok)
    st, before = slot(phone, "before.png")
    assert st == 200 and put(before) == 200, (st, before)
    with_file = said(phone, "a file", [before["attachment"]])
    st, spare = slot(phone, "spare.png")
    assert st == 200, (st, spare)
    asked = time.time()
    st, r = links(phone, [with_file])
    link = r["urls"][before["attachment"]["path"]]
    check("before: the phone opens files and pictures", fetch(link) == (200, FILE) and fetch(f"object/authenticated/bot-icons/{icon}", phone) == (200, PICTURE)
          and sign_icon(phone)[0] == 200, (st, r))
    on = {"laptop": live(laptop), "phone": live(phone), "bob": live(bobs)}
    first = said(laptop, "to all")
    check("before: a message reaches all three live", until(lambda: all(c.of(first) for c in on.values())), {k: c.said for k, c in on.items()})

    # --- signed out: the very next request -----------------------------------------------------------
    n = messages()
    ended_at = time.time()
    st, r = rpc(laptop, "sign_out_device", p_session_id=phone["id"])
    check("the laptop signs the phone out", (st, r) == (200, {"signed_out": 1}), (st, r))
    r = rest("GET", f"messages?channel_id=eq.{gen}&select=id", phone)
    check("at once: messages are refused", out(r), r)
    for table in ("workspaces", "channels", "agents", "workspace_members", "message_reactions", "audit_log"):
        r = rest("GET", f"{table}?select=*&limit=1", phone)
        check(f"at once: {table} is refused", out(r), r)
    r = rest("HEAD", f"messages?channel_id=eq.{gen}&select=id", phone)
    check("at once: HEAD too", r[0] == 401, r)
    r = say(phone, "from the grave")
    check("at once: a message is refused", out(r), r)
    r = rest("PATCH", f"channels?id=eq.{gen}", phone, {"name": "taken"})
    check("at once: a change is refused", out(r), r)
    r = rest("DELETE", f"message_reactions?channel_id=eq.{gen}", phone)
    check("at once: deleting is refused", out(r), r)
    for name, args in (("search_messages", {"p_workspace_id": ws, "p_words": ["all"]}), ("channel_roster", {"p_channel_id": gen}),
                       ("e2e_enabled", {}), ("attachment_slot_for_me", {"p_channel_id": gen, "p_name": "a.png", "p_mime": "image/png", "p_size": 9}),
                       ("my_sign_ins", {}), ("sign_out_other_devices", {})):
        r = rpc(phone, name, **args)
        check(f"at once: the function {name} is refused", out(r), r)
    r = call("POST", BASE + "/graphql/v1", {"query": "{__typename}"}, phone["token"], headers={"apikey": KEY})
    check("at once: GraphQL is refused", out(r), r)
    check("nothing was written", messages() == n and sql(f"select name from public.channels where id = '{gen}'") == "general", (n, messages()))

    # --- live ------------------------------------------------------------------------------------------
    second = said(laptop, "not for the phone")
    check("live: the laptop and bob get the next message", until(lambda: on["laptop"].of(second) and on["bob"].of(second)))
    third = said(bobs, "nor this")
    sql(f"update public.messages set attachments = '[]' where id = '{with_file}'")
    check("live: and one more, and a change", until(lambda: all(on[k].of(third) and on[k].of(with_file, "UPDATE") for k in ("laptop", "bob"))))
    sql(f"delete from public.messages where id = '{first}'")
    heard = until(lambda: all(on[k].of(first, "DELETE") for k in ("laptop", "bob")))
    check("live: and that one was deleted", heard, on["laptop"].changes[-2:])
    until(lambda: on["phone"].of(first, "DELETE"), 5)
    late = [c for c in on["phone"].changes if c["at"] > ended_at]
    print(f"     the signed-out phone still got: {[(c['type'], c.get('record'), c.get('old_record')) for c in late]}; its connection is {'closed' if on['phone'].closed else 'open'}")
    # Realtime asks no policy about a DELETE. It names the row that is gone, and nothing that was in it.
    check("live: the phone gets no message and no change", not [c for c in late if c["type"] != "DELETE"], late)
    check("live: of a deleted row at most its id", all(not c.get("record") and set(c["old_record"]) == {"id"} for c in late), late)
    again = Live(phone["token"])
    until(lambda: again.up or again.said, 20)
    time.sleep(1)
    print(f"     joining anew with the old token: {[(m['event'], m['payload']) for m in again.said][:3]}")
    fourth = said(laptop, "nor by joining anew")
    fifth = said(laptop, "nor this one")
    check("live: the laptop has both", until(lambda: on["laptop"].of(fourth) and on["laptop"].of(fifth)))
    time.sleep(1)
    check("live: joining anew with the old token brings nothing", not again.changes, again.changes)
    check("live: nor has the connection from before", not any(on["phone"].of(m) for m in (second, third, fourth, fifth)))

    # --- files ------------------------------------------------------------------------------------------
    st, r = fetch(f"object/authenticated/bot-icons/{icon}", phone)
    check("files: a picture is refused", st in (400, 401, 403, 404) and r != PICTURE, (st, r[:200]))
    r = sign_icon(phone)
    check("files: a link to it too", r[0] >= 400 and "signedURL" not in (r[1] or {}), r)
    check("files: and not to the laptop", fetch(f"object/authenticated/bot-icons/{icon}", laptop) == (200, PICTURE) and sign_icon(laptop)[0] == 200)
    for name, r in (("links to files", links(phone, [with_file])), ("a new upload", slot(phone))):
        check(f"files: {name}: refused", r[0] == 401, r)
    # What was handed out before works by itself, without the sign-in.
    exp = claims(link.split("token=", 1)[1])["exp"]
    check("files: a link from before still opens, for an hour at most", fetch(link) == (200, FILE) and exp <= asked + 3600 + 5, exp - asked)
    put_late = put(spare)
    n = messages()
    r = say(phone, "with a file", [spare["attachment"]])
    check("files: an upload begun before arrives at most as a file that nobody sees", put_late in (200, 400, 403) and out(r) and messages() == n
          and not int(sql(f"select count(*) from public.messages where attachments::text like '%{spare['attachment']['path']}%'")), (put_late, r))
    print(f"     putting a file in the place handed out before: {put_late}")

    # --- everyone else, while there are devices signed out ------------------------------------------------
    for name, ok in others().items():
        check(f"after: {name}", ok)
    st, r = rpc(laptop, "sign_out_other_devices")
    check("all other devices signed out: the AI assistant works", st == 200 and assists(), (st, r))

    # --- the phone signs in again, and then out by itself ----------------------------------------------------
    old, phone = phone, device(ann)
    back = live(phone)
    sixth = said(laptop, "welcome back")
    check("signed in again: the phone reads, writes and gets live messages", reads(phone) and writes(phone) and until(lambda: back.of(sixth)))
    check("signed in again: its files too", fetch(f"object/authenticated/bot-icons/{icon}", phone) == (200, PICTURE) and slot(phone)[0] == 200)
    check("signed in again: the old token stays refused", out(rest("GET", "workspaces?select=id", old)))
    st, r = auth("POST", "logout?scope=local", {}, phone["token"])
    r = rest("GET", "workspaces?select=id", phone)
    check("its own sign-out button ends its token at once", st == 204 and out(r), (st, r))
    seventh = said(laptop, "gone again")
    check("live: the laptop gets a message after that", until(lambda: on["laptop"].of(seventh)))
    eighth = said(laptop, "still gone")
    until(lambda: on["laptop"].of(eighth))
    check("live: the phone gets none", not back.of(seventh) and not back.of(eighth))
    for c in (*on.values(), again, back):
        c.stop()

    # --- the ways to switch it off ---------------------------------------------------------------------------
    try:
        sql("update private.sign_in_check set enabled = false")
        check("switched off: the old token is accepted on the next request", reads(phone) and fetch(f"object/authenticated/bot-icons/{icon}", phone)[0] == 200)
        sql("update private.sign_in_check set enabled = true")
        check("switched on: refused on the next request", out(rest("GET", "workspaces?select=id", phone)))
        sql(RESET)
        # The policies are still there: 200, and nothing in it.
        check("taken out of PostgREST: no 401, and still nothing to read", until(lambda: rest("GET", "workspaces?select=id", phone) == (200, [])),
              rest("GET", "workspaces?select=id", phone))
        check("taken out of PostgREST: the laptop works", reads(laptop) and writes(laptop))
        sql(SET)
        check("put back: refused with 401", until(lambda: out(rest("GET", "workspaces?select=id", phone))))
        # Auth's table is locked, as when Auth changes it: a request that names no sign-in doesn't even ask for it, and one that does is let in after a moment.
        with locked("auth.sessions"):
            for name, who, waits in (("the publishable key", {"role": "anon"}, False), ("the service key", {"role": "service_role"}, False), ("the laptop", claims(laptop["token"]), True)):
                r = psql(f"select set_config('request.jwt.claims', $c${json.dumps(who)}$c$, false); select 'ended: ' || private.sign_in_ended()")
                check(f"while the sign-ins are locked: {name} is let in{' after a moment' if waits else ', without waiting'}",
                      r.returncode == 0 and "ended: false" in r.stdout and ("sign_in_ended: 55P03" in r.stderr) == waits, (r.stdout, r.stderr))
            check("while the sign-ins are locked: a connector and the service key work", syncs() and service())
        sql("alter function private.sign_in_ended() rename to sign_in_ended_gone")
        for name, ok in others().items():
            check(f"with the check broken: {name}", ok)
    finally:
        sql("do $$ begin if to_regprocedure('private.sign_in_ended_gone()') is not null then "
            "alter function private.sign_in_ended_gone() rename to sign_in_ended; end if; end $$")
        sql("update private.sign_in_check set enabled = true")
        sql(SET)
    check("mended: refused again", until(lambda: out(rest("GET", "workspaces?select=id", phone))) and reads(laptop))

    failed = [n for n, ok in results if not ok]
    print(f"{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
