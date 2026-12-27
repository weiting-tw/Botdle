"""In-memory stand-in for the Botdle hub API, same contract as
supabase/functions/api (lease, ACK, forward-only states, reply idempotency,
401 after revoke, attachment slots and signed file URLs). For testing the
connector offline only. State(sync=True) is a hub that also offers the
connector_sync RPC (PostgREST errors, events without attachments)."""
import copy
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

EDGE = "/functions/v1/api"
SYNC_PATH = "/rest/v1/rpc/connector_sync"
GENERAL = {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"}
RANK = {"dispatched": 1, "delivered": 2, "accepted": 3, "processing": 4, "replied": 5, "failed": 9}
def key_name(name):
    """ASCII-only object key, as the hub makes it."""
    return "".join(c if (c.isascii() and c.isalnum()) or c in "._-" else "-" for c in (name or "")).strip("-.") or "file"


LIMITS = {"image/png": 10 << 20, "image/jpeg": 10 << 20, "image/webp": 10 << 20, "image/gif": 10 << 20,
          "video/mp4": 50 << 20, "video/webm": 50 << 20, "video/quicktime": 50 << 20, "audio/mp4": 25 << 20, "audio/mpeg": 25 << 20,
          "application/pdf": 25 << 20, "text/plain": 25 << 20, "application/octet-stream": 25 << 20}


def stored_type(mime, name):
    """Short form of the hub's private.attachment_type."""
    ext = (name or "").rsplit(".", 1)[-1].lower()
    if mime in LIMITS and mime.split("/")[0] in ("image", "video", "audio"):
        return mime
    if mime == "application/pdf" or ext == "pdf":
        return "application/pdf"
    if (mime or "").startswith("text/") or ext in ("txt", "md", "csv", "json", "html", "svg"):
        return "text/plain"
    return "application/octet-stream"


class State:
    def __init__(self, lease=60, auto_approve=True, sync=False):
        self.sync = sync
        self.sync_path = SYNC_PATH
        self.apikey = "sb_publishable_one"
        self.edge_calls = []    # (method, path without the Edge prefix, body)
        self.rpc_calls = []     # {"at", "answered", "path", "headers", "body"}
        self.rpc_error = None   # (status, body) every RPC call gets
        self.poll_errors = []   # (status, body) for the next polling RPC calls, one each
        self.rpc_delay = 0      # seconds before an RPC answer
        self.sign_fails = 0     # how many calls to /v1/events/:id/attachments fail
        self.lock = threading.Lock()
        self.lease = lease
        self.auto_approve = auto_approve
        self.pair_starts = 0
        self.drop_next = set()  # paths whose next response is cut off after the work is done
        self.pairings = {}      # device_code -> dict
        self.pair_calls = []    # what happens to the next calls of pair/token and pair/cancel: "cut", "error" or None
        self.token = None
        self.revoked = False
        self.conn = 1           # number of the current connector
        self.seq = 0            # event numbers count per connector, as in the hub
        self.events = {}        # id -> dict
        self.messages = []      # bot replies
        self.log = []           # (event_id, state)
        self.next_id = 1
        self.sessions = {}      # channel_id -> session_id (session mapping)
        self.session_log = []   # (channel_id, session_id, reset, event_id)
        self.heartbeats = []    # self_status of every POST /v1/heartbeat
        self.knows_read = True  # False: a hub from before the state "read"
        self.polls = []         # (time, wait) of every GET /v1/events
        self.base = ""          # http://127.0.0.1:port, set by serve()
        self.files = {}         # path -> (bytes, mime) in "Storage"
        self.expired = set()    # paths whose first-issued URL no longer works
        self.padded = set()     # paths served with more bytes than their size
        self.file_gets = []     # (path, Authorization header) per download
        self.resigned = 0       # calls to /v1/events/:id/attachments
        self.agent = {"id": "a1", "handle": "echo", "display_name": "Echo"}
        self.e2e_key = None     # what the bot registered: {"device", "enc", "sig"}
        self.key_error = None   # (status, message) for POST /v1/e2e/key
        self.grants = {}        # channel id -> [{"epoch", "h", "s", "w"}]: signed rosters, for this bot
        self.grant_epoch = {}   # channel id -> the newest epoch the hub speaks of, when it isn't the last of those
        self.send_errors = []   # (status, message, function to run first) for the next calls of POST /v1/messages

    def put_file(self, name, data, mime):
        """Store a file the way an upload would; returns its attachment dict."""
        path = f"ws-1/{GENERAL['id']}/{uuid.uuid4()}-{key_name(name)}"
        self.files[path] = (data, mime)
        return {"path": path, "name": name, "mime": mime, "size": len(data)}

    def signed(self, att, fresh=False):
        return dict(att, url=f"{self.base}/files/{att['path']}" + ("?fresh=1" if fresh else ""))

    def take(self, cur):
        """Lease the events that are due, in the shape of GET /v1/events. Call with the lock held."""
        now, out = time.time(), []
        for e in sorted(self.events.values(), key=lambda e: e["seq"]):
            if self.event(e["id"]) and e["state"] == "dispatched" and e["leased_until"] < now and (e["seq"] > cur or e["attempt"] > 0):
                e["attempt"] += 1
                e["leased_until"] = now + self.lease
                out.append(self.wire(e))
        return out, max([cur] + [o["seq"] for o in out])

    def wire(self, e):
        return {"event_id": e["id"], "seq": e["seq"], "attempt": e["attempt"],
                "channel": e.get("channel", GENERAL),
                "session_id": self.sessions.get(e.get("channel", GENERAL)["id"]),
                "message": {"id": f"m{e['id']}", "type": "text", "body": e["body"], "hop": 0,
                            "attachments": [self.signed(a) for a in e.get("attachments", [])],
                            "sender": {"kind": "human", "display_name": "owner"}},
                **copy.deepcopy(e.get("extra", {}))}

    @staticmethod
    def split_files(event):
        """Take the attachments off an event's messages, as connector_sync does: {message id: files}."""
        m, files = event["message"], {}
        for msg in [m, m.get("reply_to"), *(event.get("recent") or [])]:
            if msg:
                atts = msg.pop("attachments", None)
                if atts:
                    files[msg["id"]] = [{k: v for k, v in a.items() if k != "url"} for a in atts]
        return files

    def ack(self, ids):
        res = []
        with self.lock:
            for i in ids:
                e = self.event(i)
                if e and e["state"] == "dispatched":
                    e["state"] = "delivered"
                    self.log.append((i, "delivered"))
                    res.append({"event_id": i, "result": "delivered"})
                else:
                    res.append({"event_id": i, "result": "already_" + (e["state"] if e else "missing")})
        return res

    def registered(self):
        return {"connector": {"id": f"conn-{self.conn}"}, "agent": {k: self.agent[k] for k in ("id", "handle")},
                "channels": [{"id": "c0ffee00", "name": "general"}, *({"id": c, "name": "vault"} for c in self.grants)], "pending_events": 0}

    def approve_all(self):
        for pc in self.pairings.values():
            if pc["status"] == "pending":
                pc["status"] = "approved"

    def post_human(self, text, channel=None, extra=None, attachments=None):
        with self.lock:
            self.seq += 1
            eid = self.next_id
            self.next_id += 1
            self.events[eid] = {"id": eid, "conn": self.conn, "seq": self.seq, "state": "dispatched", "attempt": 0,
                                "leased_until": 0, "body": text, "attachments": attachments or [],
                                "channel": channel or GENERAL, "extra": extra or {}}
            self.log.append((eid, "dispatched"))
            return eid

    def event(self, eid):
        """An event of the current connector; the hub finds no others."""
        e = self.events.get(eid)
        return e if e and e.get("conn", self.conn) == self.conn else None

    def new_connector(self):
        """Pairing after a revoke makes a new connector: a new token, events
        numbered from 1 again, and the old one's open events failed."""
        for e in self.events.values():
            if RANK[e["state"]] < RANK["replied"]:
                e["state"] = "failed"
        self.conn, self.seq, self.revoked = self.conn + 1, 0, False


def make_handler(st: State):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code, obj):
            data = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the connector was killed on purpose

        def _auth(self):
            tok = (self.headers.get("Authorization") or "").replace("Bearer ", "")
            if st.revoked or tok != st.token:
                self._send(401, {"error": "unauthorized", "message": "invalid or revoked connector token"})
                return False
            return True

        def _drop(self, path):
            """Cut the connection without an answer, like a proxy that drops a response."""
            if path in st.drop_next:
                st.drop_next.discard(path)
                self.close_connection = True
                return True
            return False

        def _route(self):
            u = urlparse(self.path)
            return u.path[len(EDGE):] if u.path.startswith(EDGE) else u.path

        def _rpc(self, b):
            call = {"at": time.time(), "answered": None, "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()}, "body": b}
            st.rpc_calls.append(call)
            code, obj = self._rpc_answer(b)
            time.sleep(st.rpc_delay)
            call["answered"] = time.time()
            self._send(code, obj)

        def _rpc_answer(self, b):
            def error(status, code, message):
                return status, {"code": code, "message": message, "details": None, "hint": None}
            if st.rpc_error:
                return st.rpc_error
            if self.headers.get("apikey") != st.apikey:
                return 401, {"message": "Invalid API key", "hint": "Double check your API key."}
            if self.headers.get("Authorization"):
                return error(401, "PGRST301", "JWSError")
            if st.revoked or b.get("p_token") != st.token:
                return error(401, "PT401", "invalid or revoked connector token")
            polling = b.get("p_poll", True)
            if polling and st.poll_errors:
                return st.poll_errors.pop(0)
            out = {}
            if b.get("p_register"):
                out["registered"] = st.registered()
            out["acked"] = st.ack(b.get("p_ack") or [])
            if polling:
                with st.lock:
                    events, nxt = st.take(b.get("p_cursor") or 0)
                files = {}
                for e in events:
                    files.update(st.split_files(e))
                out.update(events=events, next_cursor=nxt, lease_seconds=st.lease, files=files)
            return 200, out

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")

        def do_PUT(self):
            p = self._route()
            if p.startswith("/upload/"):
                n = int(self.headers.get("Content-Length") or 0)
                st.files[p[len("/upload/"):]] = (self.rfile.read(n), self.headers.get("Content-Type"))
                return self._send(200, {"Key": p})
            self._send(404, {"error": "not_found"})

        def do_GET(self):
            u = urlparse(self.path)
            if u.path.startswith("/files/"):
                path = u.path[len("/files/"):]
                st.file_gets.append((path, self.headers.get("Authorization")))
                if path not in st.files or (path in st.expired and "fresh=1" not in u.query):
                    return self._send(400, {"statusCode": "403", "error": "InvalidJWT", "message": "expired"})
                data = st.files[path][0] + (b"x" * 100 if path in st.padded else b"")
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            route = self._route()
            st.edge_calls.append(("GET", route, None))
            if route == "/v1/events":
                if not self._auth():
                    return
                q = parse_qs(u.query)
                cur = int(q.get("cursor", ["0"])[0])
                wait = min(int(q.get("wait", ["0"])[0]), 2)
                with st.lock:
                    st.polls.append((time.time(), int(q.get("wait", ["0"])[0])))
                deadline = time.time() + wait
                while True:
                    with st.lock:
                        out, nxt = st.take(cur)
                    if out or time.time() >= deadline:
                        return self._send(200, {"events": out, "next_cursor": nxt, "lease_seconds": st.lease})
                    time.sleep(0.1)
            if route == "/v1/e2e/grants":
                if not self._auth():
                    return
                q = parse_qs(u.query)
                cid, after = q["channel_id"][0], int(q["after"][0])
                grants = st.grants.get(cid)
                if grants is None:
                    return self._send(403, {"error": "forbidden", "message": "this bot is not in that channel"})
                epoch = st.grant_epoch.get(cid, grants[-1]["epoch"])
                return self._send(200, {"epoch": epoch, "grants": [g for g in grants if g["epoch"] > after][:50]})
            self._send(404, {"error": "not_found"})

        def do_POST(self):
            p = self._route()
            b = self._body()
            if st.sync and urlparse(self.path).path.startswith("/rest/v1/rpc/"):
                if urlparse(self.path).path != SYNC_PATH:
                    return self._send(404, {"code": "PGRST202", "message": "no such function"})
                return self._rpc(b)
            st.edge_calls.append(("POST", p, b))
            if p in ("/v1/pair/token", "/v1/pair/cancel") and st.pair_calls:
                now = st.pair_calls.pop(0)
                if now == "cut":  # before the hub did anything
                    self.close_connection = True
                    return
                if now == "error":
                    return self._send(500, {"error": "internal", "message": "broken"})
            if p == "/v1/pair/start":
                dc = f"bdd_{len(st.pairings)}"
                st.pair_starts += 1
                st.pairings[dc] = {"status": "approved" if st.auto_approve else "pending"}
                return self._send(200, {"device_code": dc, "user_code": "BCDF-GHJK", "expires_in": 300, "interval": 0})
            if p == "/v1/pair/token":
                pc = st.pairings.get(b.get("device_code"))
                if pc is None:
                    return self._send(404, {"error": "not_found", "message": "unknown device code"})
                if pc["status"] == "pending":
                    return self._send(200, {"status": "authorization_pending"})
                if pc["status"] in ("expired", "cancelled"):
                    return self._send(200, {"status": pc["status"]})
                if pc["status"] == "consumed":
                    # A code is exchanged once; the hub answers a repeat with 409.
                    return self._send(409, {"error": "conflict", "message": "this code was already used"})
                if pc["status"] != "approved":
                    return self._send(200, {"status": "already_used"})  # what hubs before 409 answered
                pc["status"] = "consumed"
                if st.revoked:
                    st.new_connector()
                st.token = "bdl_mocktoken" + (str(st.conn) if st.conn > 1 else "")
                if self._drop(p):
                    return
                return self._send(200, {"status": "ok", "token": st.token, "connector_id": f"conn-{st.conn}",
                                        "workspace_id": "ws-1", "agent": st.agent})
            if p == "/v1/pair/cancel":
                return self._send(200, {"cancelled": True})
            if not self._auth():
                return
            if p == "/v1/register":
                offer = {"sync": {"path": st.sync_path, "apikey": st.apikey}} if st.sync else {}
                return self._send(200, dict(st.registered(), **offer))
            if p == "/v1/heartbeat":
                st.heartbeats.append(b.get("self_status"))
                return self._send(200, {"ok": True})
            if p == "/v1/disconnect":
                return self._send(200, {"ok": True})
            if p == "/v1/sessions":
                with st.lock:
                    st.sessions[b["channel_id"]] = b["session_id"]
                    st.session_log.append((b["channel_id"], b["session_id"], bool(b.get("reset")), b.get("event_id")))
                return self._send(200, {"session_id": b.get("session_id")})
            if p == "/v1/events/ack":
                return self._send(200, {"results": st.ack(b.get("event_ids", []))})
            if p == "/v1/attachments":
                mime, size = stored_type(b.get("mime"), b.get("name")), int(b.get("size") or 0)
                if (b.get("name") or "").lower().endswith((".exe", ".apk")):
                    return self._send(400, {"error": "bad_request", "message": "programs and installers (.exe) are not allowed"})
                if size <= 0 or size > LIMITS[mime]:
                    return self._send(400, {"error": "bad_request", "message":
                                            f"file is {size} bytes, over the {LIMITS[mime] >> 20} MB limit for {mime}"})
                path = f"ws-1/{GENERAL['id']}/{uuid.uuid4()}-{key_name(b.get('name'))}"
                return self._send(200, {"path": path, "upload_url": f"{st.base}/upload/{path}", "method": "PUT",
                                        "headers": {"Content-Type": mime}, "expires_in": 7200,
                                        "attachment": {"path": path, "name": b.get("name"), "mime": mime, "size": size}})
            if p.startswith("/v1/events/") and p.endswith("/attachments"):
                i = int(p.split("/")[3])
                with st.lock:
                    st.resigned += 1
                    e = st.event(i)
                    if not e:
                        return self._send(404, {"error": "not_found", "message": "event not found"})
                    if st.sign_fails:
                        st.sign_fails -= 1
                        return self._send(500, {"error": "internal", "message": "broken"})
                    out = {"event_id": i, "attachments": [st.signed(a, fresh=True) for a in e["attachments"]]}
                    if st.sync:
                        event = st.wire(e)
                        files, own = st.split_files(event), event["message"]["id"]
                        out["attachments"] = [st.signed(a, fresh=True) for a in files.get(own) or []]
                        out["files"] = {m: [st.signed(a, fresh=True) for a in files[m]]
                                        for m in b.get("message_ids") or [] if m in files}
                    return self._send(200, out)
            if p.startswith("/v1/events/") and p.endswith("/status"):
                i = int(p.split("/")[3])
                if b["state"] not in ("accepted", "processing", "failed") + (("read",) if st.knows_read else ()):
                    return self._send(400, {"error": "bad_request", "message": "bad state"})
                with st.lock:
                    e = st.event(i)
                    if not e:
                        return self._send(404, {"error": "not_found", "message": "event not found"})
                    if b["state"] == "read":      # ends the event as answered, with no message
                        st.log.append((i, "read"))
                        b["state"] = "replied"
                    if RANK[b["state"]] > RANK[e["state"]]:
                        e["state"] = b["state"]
                        st.log.append((i, b["state"]))
                return self._send(200, {"event_id": i, "state": e["state"]})
            if p == "/v1/e2e/key":
                if st.key_error:
                    return self._send(st.key_error[0], {"error": "forbidden", "message": st.key_error[1]})
                changed, st.e2e_key = st.e2e_key != b, b
                return self._send(200, {"agent_id": st.agent["id"], "device": b["device"], "changed": changed})
            if p == "/v1/messages":
                if st.send_errors:
                    status, message, first = st.send_errors.pop(0)
                    first()
                    return self._send(status, {"error": "conflict", "message": message})
                with st.lock:
                    if b.get("reply_to_event_id") and not st.event(b["reply_to_event_id"]):
                        return self._send(404, {"error": "not_found", "message": "event not found"})
                    key = b.get("idempotency_key")
                    for m in st.messages:
                        if key and m["key"] == key:
                            return self._send(200, {"message_id": m["id"], "duplicate": True, "hop": 1})
                    for a in b.get("attachments") or []:
                        if a.get("path") not in st.files:
                            return self._send(404, {"error": "not_found", "message": "attachment was not uploaded"})
                    m = {"id": f"r{len(st.messages) + 1}", "key": key, "body": b.get("body"), "e2e": b.get("e2e"),
                         "event": b.get("reply_to_event_id"), "type": b.get("type") or "text", "attachments": b.get("attachments") or []}
                    st.messages.append(m)
                    e = st.events.get(b.get("reply_to_event_id"))
                    if e and RANK[e["state"]] < RANK["replied"]:
                        e["state"] = "replied"
                        st.log.append((e["id"], "replied"))
                return self._send(200, {"message_id": m["id"], "duplicate": False, "hop": 1})
            self._send(404, {"error": "not_found"})
    return H


def serve(st: State):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(st))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    st.base = f"http://127.0.0.1:{srv.server_address[1]}"
    return srv, st.base + (EDGE if st.sync else "")
