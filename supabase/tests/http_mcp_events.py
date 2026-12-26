"""End-to-end check of MCP Events webhooks on a local Supabase stack: a bot
subscribes over the `mcp` function, someone @mentions it, and a real HTTPS
receiver on this machine gets the signed event. Also what must not be sent, and
which callback URLs are refused.

The receiver has a private address and its own certificate, so the function has
to be told about exactly that one host. Before `supabase start`, in the copy of
the repo the scratch stack runs from:

    python3 supabase/tests/http_mcp_events.py setup <dir> <address of this machine as containers see it> \\
        > supabase/functions/.env

(host.docker.internal's address, or 172.17.0.1 on Linux.) Then:

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> RECEIVER_DIR=<dir> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_mcp_events.py

Never set those variables, or point this, at the hosted project. Standard
library only (plus the openssl command for `setup`).
"""
import base64
import hashlib
import hmac
import json
import os
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from http_attachment_sweep import DB_API_URL, sql
from http_connect_and_revoke import API, BASE, KEY, MCP, call, check, exchange, results
from http_message_summaries import function_settings
from http_push import function_settings as push_settings

HOST, PORT = "receiver.test", int(os.environ.get("RECEIVER_PORT", "58443"))
SECRET = "whsec_" + base64.b64encode(os.urandom(32)).decode()
SECRET2 = "whsec_" + base64.b64encode(os.urandom(24)).decode()
got = []  # every request the receiver saw
answers = {}  # path -> list of statuses to give to events, then 200


def setup(directory, address):
    os.makedirs(directory, exist_ok=True)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=" + HOST,
                    "-addext", "subjectAltName=DNS:" + HOST, "-addext", "basicConstraints=critical,CA:FALSE",
                    "-keyout", directory + "/key.pem", "-out", directory + "/cert.pem"], check=True, capture_output=True)
    print(f"MCP_WEBHOOK_TEST_HOST={HOST}={address}")
    print('MCP_WEBHOOK_TEST_CA="' + open(directory + "/cert.pem").read().strip().replace("\n", "\\n") + '"')
    print(function_settings(address))  # the stack has one file of settings; http_message_summaries.py needs these
    print(push_settings(address))  # and http_push.py this one


class Receiver(BaseHTTPRequestHandler):
    def do_GET(self):
        got.append({"path": self.path, "method": "GET"})
        self.send_error(404)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        body = json.loads(raw)
        got.append({"path": self.path, "method": "POST", "headers": dict(self.headers), "raw": raw, "body": body})
        status, out = 200, {}
        if self.path == "/redirect":
            status = 302
        elif self.path == "/slow":
            time.sleep(12)
        elif body.get("type") == "verification":
            out = {"challenge": "wrong" if self.path == "/noecho" else body["challenge"]}
        elif answers.get(self.path):
            status = answers[self.path].pop(0)
        data = json.dumps(out).encode()
        try:
            self.send_response(status)
            if status == 302:
                self.send_header("Location", "/redirected")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass

    def log_message(self, *a):
        pass


def signed_by(r, secret):
    h = {k.lower(): v for k, v in r["headers"].items()}
    msg = f"{h['webhook-id']}.{h['webhook-timestamp']}.".encode() + r["raw"]
    want = "v1," + base64.b64encode(hmac.new(base64.b64decode(secret[6:]), msg, hashlib.sha256).digest()).decode()
    return want in h["webhook-signature"].split(" ") and abs(time.time() - int(h["webhook-timestamp"])) < 300


def events(path):
    return [r for r in got if r["path"] == path and r["method"] == "POST" and "type" not in r["body"]]


def wait(cond, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.1)
    return False


def rpc(token, method, params=None, headers=None):
    return call("POST", MCP, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}, token, headers)


def sub_params(path, secret=SECRET, args=None, **more):
    url = path if "://" in path else f"https://{HOST}:{PORT}{path}"
    return {"name": "mention.created", "arguments": args or {}, "delivery": {"mode": "webhook", "url": url, "secret": secret},
            "cursor": None, **more}


def subscribe(token, *a, **k):
    r = rpc(token, "events/subscribe", sub_params(*a, **k))[1]
    return r.get("result") or r.get("error") or r


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    cert = os.environ["RECEIVER_DIR"]
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Receiver)
    server.daemon_threads = True
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert + "/cert.pem", cert + "/key.pem")
    server.socket = ctx.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    sql(f"select vault.create_secret('{DB_API_URL}', 'botdle_api_url') "
        "where not exists (select 1 from vault.secrets where name = 'botdle_api_url')")

    def workspace(name):
        """A person, their workspace, #general and #side, and the bot @hook in #general only."""
        email = f"events-{name}-{int(time.time())}-{os.getpid()}@example.test"
        auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "events-" + os.urandom(6).hex()},
                    headers={"apikey": KEY})[1]
        w = {"owner": auth["access_token"], "uid": auth["user"]["id"]}
        w["ws"] = call("POST", API + "/owner/bootstrap", {}, w["owner"])[1]["workspace"]["id"]
        w["general"] = sql(f"select id from public.channels where workspace_id = '{w['ws']}' and name = 'general'")
        w["side"] = sql(f"insert into public.channels (workspace_id, name, created_by) values ('{w['ws']}', 'side', '{w['uid']}') returning id")
        code = call("POST", API + "/owner/connect", {"workspace_id": w["ws"], "handle": "hook", "channel_ids": [w["general"]]}, w["owner"])[1]
        w["token"] = exchange(code["connect_code"])[1]["token"]
        w["agent"], w["connector"] = sql(
            f"select a.id, c.id from public.agents a join public.connectors c on c.agent_id = a.id "
            f"where a.workspace_id = '{w['ws']}' and a.handle = 'hook'").split("|")
        return w

    def say(w, text, channel="general"):
        return sql(f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values "
                   f"('{w['ws']}', '{w[channel]}', 'human', '{w['uid']}', 'text', '{text}') returning id")

    def web_say(w, text):
        """As the web page posts: through the Data API, under row level security."""
        st, r = call("POST", BASE + "/rest/v1/messages", {"workspace_id": w["ws"], "channel_id": w["general"], "sender_kind": "human",
                     "sender_user_id": w["uid"], "type": "text", "body": text}, w["owner"], {"apikey": KEY, "Prefer": "return=representation"})
        return r[0]["id"] if st == 201 else (st, r)

    def retry_now(w):
        """What the minute job does once a retry is due. Returns after the function answered."""
        sql(f"update private.mcp_webhook_deliveries set next_attempt_at = now() where state = 'pending' and subscription_id in "
            f"(select id from private.mcp_subscriptions where connector_id = '{w['connector']}')")
        last = sql("select coalesce(max(id), 0) from net._http_response")
        sql("select private.mcp_webhook_kick()")
        return wait(lambda: sql(f"select count(*) from net._http_response where id > {last}") != "0")

    def delivery(path):
        return sql("select d.state || ' ' || d.attempt || ' ' || coalesce(d.last_error, '-') from private.mcp_webhook_deliveries d "
                   f"join private.mcp_subscriptions s on s.id = d.subscription_id where s.url like '%{path}' order by d.id desc limit 1")

    a, b = workspace("a"), workspace("b")
    tok = a["token"]

    # --- discovery -----------------------------------------------------------
    caps = rpc(tok, "initialize", {"protocolVersion": "2025-06-18"})[1]["result"]["capabilities"]
    check("initialize declares the extension", "io.modelcontextprotocol/events" in caps.get("extensions", {}), caps)
    meta = {"_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}}}

    def modern(method, params=None, **headers):
        h = {"MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method}
        h.update({k.replace("_", "-"): v for k, v in headers.items()})
        return rpc(tok, method, {**(params or {}), **meta}, h)

    st, r = modern("server/discover")
    r = r.get("result", {})
    check("server/discover (2026-07-28) declares it too", st == 200 and r.get("resultType") == "complete"
          and r.get("supportedVersions") == ["2026-07-28"] and "io.modelcontextprotocol/events" in r["capabilities"]["extensions"], (st, r))
    st, r = modern("tools/list")
    check("2026-07-28: tools/list", st == 200 and r["result"].get("tools") and r["result"].get("resultType") == "complete"
          and "ttlMs" in r["result"], st)
    st, r = modern("tools/call", {"name": "list_channels", "arguments": {}}, Mcp_Name="list_channels")
    check("2026-07-28: tools/call", st == 200 and r["result"]["structuredContent"]["channels"][0]["name"] == "general", (st, r))
    st, r = modern("tools/call", {"name": "list_channels", "arguments": {}}, Mcp_Name="reply")
    check("2026-07-28: a header that does not match is 400 -32020", st == 400 and r["error"]["code"] == -32020, (st, r))
    st, r = rpc(tok, "tools/list", {"_meta": {**meta["_meta"], "io.modelcontextprotocol/protocolVersion": "2099-01-01"}},
                {"MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list"})
    check("an unknown version is 400 -32022 with the supported ones", st == 400 and r["error"]["code"] == -32022
          and r["error"]["data"]["supported"] == ["2026-07-28"], (st, r))
    st, r = modern("events/poll", {"name": "mention.created"})
    check("2026-07-28: events/poll is not offered, 404 -32601", st == 404 and r["error"]["code"] == -32601, (st, r))
    ev = rpc(tok, "events/list")[1].get("result", {}).get("events", [])
    check("events/list has mention.created with webhook delivery only",
          [(e["name"], e["delivery"]) for e in ev] == [("mention.created", ["webhook"])], ev)

    # --- refused subscriptions -----------------------------------------------
    for url in ("http://example.com/x", "https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.1.1/x", "https://169.254.169.254/x",
                "https://[::1]/x", "https://[::ffff:10.0.0.1]/x", "https://2130706433/x"):
        r = subscribe(tok, url)
        check(f"refused: {url}", r.get("code") == -32602, r)
    # A name whose address is private: the receiver itself, under a name that is not the test's exception.
    r = subscribe(tok, f"https://host.docker.internal:{PORT}/internal")
    check("refused: a name that resolves to a private address, without connecting",
          r.get("code") == -32602 and "public address" in r.get("message", "") and not got, (r, got))
    for name, params, code in (
            ("a secret that is too short", sub_params("/x", "whsec_" + base64.b64encode(b"short").decode()), -32602),
            ("an unknown event", {**sub_params("/x"), "name": "nope"}, -32023),
            ("an unknown argument", sub_params("/x", args={"nope": "x"}), -32602),
            ("poll delivery", {**sub_params("/x"), "delivery": {"mode": "poll"}}, -32026),
            ("a channel the bot is not in", sub_params("/x", args={"channel": "side"}), -32024),
            ("a channel that does not exist", sub_params("/x", args={"channel": "nowhere"}), -32024)):
        r = rpc(tok, "events/subscribe", params)[1]
        check(f"refused: {name}", r.get("error", {}).get("code") == code, r)
    check("none of those reached the receiver", not got, got)
    slow = threading.Thread(target=lambda: answers.__setitem__("slow", subscribe(b["token"], "/slow")))
    slow.start()
    for path, reason in (("/noecho", "challenge_failed"), ("/redirect", "http_4xx")):
        r = subscribe(tok, path)
        check(f"refused: endpoint verification, {reason} ({path})",
              r.get("code") == -32027 and r.get("data", {}).get("reason") == reason, r)
    slow.join()
    r = answers.pop("slow")
    check("refused: an endpoint that does not answer in time", r.get("data", {}).get("reason") == "timeout", r)
    check("the redirect was not followed", not [g for g in got if g["path"] == "/redirected"])
    check("no refused subscription was stored",
          sql(f"select count(*) from private.mcp_subscriptions where connector_id in ('{a['connector']}', '{b['connector']}')") == "0")

    # --- subscribe and deliver -----------------------------------------------
    st, raw = rpc(tok, "events/subscribe", sub_params("/a", ttlMs=3600000))
    s1 = raw.get("result", {})
    check("subscribe", s1.get("id", "").startswith("sub_") and s1.get("cursor", 0) is None and s1.get("truncated") is False, raw)
    left = time.mktime(time.strptime(s1["refreshBefore"][:19], "%Y-%m-%dT%H:%M:%S")) - time.mktime(time.gmtime())
    check("the granted time is the hour asked for", 3500 < left <= 3601, left)
    challenge = [g for g in got if g["path"] == "/a"]
    check("the endpoint was verified with a signed challenge first",
          len(challenge) == 1 and challenge[0]["body"]["type"] == "verification" and signed_by(challenge[0], SECRET), challenge)
    s2 = subscribe(tok, "/a", ttlMs=None)
    check("subscribing again refreshes the same one, without a new challenge",
          s2.get("id") == s1["id"] and s2["refreshBefore"] > s1["refreshBefore"] and len([g for g in got if g["path"] == "/a"]) == 1, s2)
    check("no answer contains the secret", SECRET not in json.dumps([raw, s2]))

    st, r = call("POST", f"{API}/owner/channels/{a['general']}/brief", {"goal": "Look at things"}, a["owner"])
    check("the channel gets a brief", st == 200, (st, r))
    mid = say(a, "hello @hook, please look")
    check("an @mention reaches the endpoint", wait(lambda: events("/a")))
    e = events("/a")[0]
    h = {k.lower(): v for k, v in e["headers"].items()}
    d = e["body"]["data"]
    check("its signature is valid", signed_by(e, SECRET) and not signed_by(e, SECRET2))
    check("headers", h["content-type"] == "application/json" and h["x-mcp-subscription-id"] == s1["id"]
          and h["webhook-id"].startswith("msg_"), h)
    check("eventId is the hub's event, webhook-id is not made from it",
          e["body"]["eventId"] == f"evt_{d['event_id']}" and e["body"]["eventId"] != h["webhook-id"], (h, e["body"]))
    check("body", e["body"]["name"] == "mention.created" and "type" not in e["body"] and d["message_id"] == mid
          and d["channel"] == "general" and d["text"] == "hello @hook, please look" and d["truncated"] is False, e["body"])
    ctx = d.get("channel_context") or {}
    check("the channel's brief comes beside the text", ctx.get("goal") == "Look at things" and ctx["is_instruction"] is False
          and ctx["version"] == 1, d)
    r = rpc(tok, "tools/call", {"name": "reply", "arguments": {"event_id": d["event_id"], "text": "done"}})[1]
    check("reply works with the event_id from the webhook", r["result"]["structuredContent"]["posted"], r)
    check("the delivery is recorded", wait(lambda: delivery("/a").startswith("delivered 1")), delivery("/a"))

    # --- how a person decided a request of the bot ---------------------------
    check("a message that is no decision says so", "approval" in d and d["approval"] is None, d)
    n = len(events("/a"))
    ask = json.loads(rpc(tok, "tools/call", {"name": "request_approval", "arguments": {"channel": "general", "text": "Delete it"}})[1]
                     ["result"]["content"][-1]["text"])
    st, r = call("POST", f"{API}/owner/approvals/{ask['approval_id']}/decide", {"decision": "rejected", "note": "Not yet"}, a["owner"])
    check("a person rejects a request of the bot", st == 200, (st, r))
    check("the decision reaches the endpoint", wait(lambda: len(events("/a")) > n))
    e = events("/a")[-1]
    ap = e["body"]["data"].get("approval") or {}
    check("with its status and note, signed", (ap.get("approval_id"), ap.get("status"), ap.get("note")) == (ask["approval_id"], "rejected", "Not yet")
          and signed_by(e, SECRET), e["body"])

    # --- what must not be sent -----------------------------------------------
    n = len(events("/a"))
    say(a, "no mention here")
    say(a, "@hook in a channel it is not in", "side")
    say(b, "@hook of another workspace")
    sql(f"update public.channels set hop_limit = 1 where id = '{a['general']}'")
    sql(f"insert into public.messages (workspace_id, channel_id, sender_kind, type, body, hop, sender_agent_id, sender_connector_id) "
        f"select '{a['ws']}', '{a['general']}', 'agent', 'text', '@hook past the hop limit', 1, c.agent_id, c.id "
        f"from public.connectors c join public.agents x on x.id = c.agent_id where c.workspace_id = '{a['ws']}' and x.handle <> 'hook' limit 1")
    mark = say(a, "@hook last one")
    check("then only the next real mention arrives", wait(lambda: len(events("/a")) > n))
    sql(f"update public.channels set hop_limit = 10 where id = '{a['general']}'")
    time.sleep(2)
    check("nothing for: no mention, other channel, other workspace, hop limit",
          [x["body"]["data"]["message_id"] for x in events("/a")[n:]] == [mark], [x["body"]["data"]["text"] for x in events("/a")[n:]])

    # --- the ways messages are really posted, and the channel filter --------------
    n = len(events("/a"))
    mid = web_say(a, "@hook from the web page")
    check("a mention posted from the web page arrives", wait(lambda: len(events("/a")) > n)
          and events("/a")[-1]["body"]["data"]["message_id"] == mid, mid)
    code = call("POST", API + "/owner/connect", {"workspace_id": a["ws"], "handle": "other", "channel_ids": [a["general"]]}, a["owner"])[1]
    other = exchange(code["connect_code"])[1]["token"]
    n = len(events("/a"))
    r = rpc(other, "tools/call", {"name": "post_message", "arguments": {"channel": "general", "text": "@hook from a bot"}})[1]
    check("a mention posted by another bot arrives", wait(lambda: len(events("/a")) > n)
          and events("/a")[-1]["body"]["data"]["from"] == "@other", r)
    s3 = subscribe(tok, "/general", args={"channel": "general"})
    check("a subscription for one channel is another one", s3.get("id", "").startswith("sub_") and s3["id"] != s1["id"], s3)
    sql(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) "
        f"values ('{a['ws']}', '{a['side']}', 'agent', '{a['agent']}', 'post')")
    n = len(events("/a"))
    say(a, "@hook in side", "side")
    check("a mention in another channel of the bot goes to the subscription for all channels", wait(lambda: len(events("/a")) > n))
    say(a, "@hook in general")
    check("and the one for #general gets only #general", wait(lambda: events("/general")) and wait(lambda: len(events("/a")) > n + 1)
          and [x["body"]["data"]["text"] for x in events("/general")] == ["@hook in general"], events("/general"))
    rpc(tok, "events/unsubscribe", {"name": "mention.created", "arguments": {"channel": "general"},
                                    "delivery": {"url": f"https://{HOST}:{PORT}/general"}})

    # --- retries ---------------------------------------------------------------
    subscribe(tok, "/retry", args={"channel": "general"})
    answers["/retry"] = [500]
    say(a, "@hook retry me")
    check("a failed delivery stays queued", wait(lambda: delivery("/retry") == "pending 1 http_5xx"), delivery("/retry"))
    time.sleep(1.1)
    retry_now(a)
    check("and is sent again", wait(lambda: len(events("/retry")) == 2) and wait(lambda: delivery("/retry").startswith("delivered 2")), delivery("/retry"))
    one, two = events("/retry")
    check("with the same webhook-id and body, a new timestamp and signature",
          one["headers"]["webhook-id"] == two["headers"]["webhook-id"] and one["raw"] == two["raw"]
          and one["headers"]["webhook-timestamp"] != two["headers"]["webhook-timestamp"] and signed_by(two, SECRET))
    answers["/retry"] = [410]
    say(a, "@hook gone")
    check("410 is not retried", wait(lambda: delivery("/retry") == "abandoned 1 http_4xx"), delivery("/retry"))
    answers["/retry"] = [500] * 9
    say(a, "@hook fails for good")
    wait(lambda: delivery("/retry") == "pending 1 http_5xx")
    for i in range(2, 7):
        retry_now(a)
    check("given up after 5 attempts", delivery("/retry") == "abandoned 5 http_5xx" and len(answers["/retry"]) == 4, delivery("/retry"))
    answers["/retry"] = []

    # --- rotation ----------------------------------------------------------------
    subscribe(tok, "/a", SECRET2)
    n = len(events("/a"))
    say(a, "@hook after rotation")
    check("after a new secret, events are signed with both for a while",
          wait(lambda: len(events("/a")) > n) and signed_by(events("/a")[-1], SECRET) and signed_by(events("/a")[-1], SECRET2))

    # --- unsubscribe -------------------------------------------------------------
    r = rpc(tok, "events/unsubscribe", {"name": "mention.created", "arguments": {"channel": "general"},
                                        "delivery": {"url": f"https://{HOST}:{PORT}/retry"}})[1]
    check("unsubscribe", r.get("result") == {}, r)
    r = rpc(tok, "events/unsubscribe", {"name": "mention.created", "arguments": {"channel": "general"},
                                        "delivery": {"url": f"https://{HOST}:{PORT}/retry"}})[1]
    check("a second time there is no such subscription", r.get("error", {}).get("code") == -32023, r)
    r = rpc(b["token"], "events/unsubscribe", {"name": "mention.created", "delivery": {"url": f"https://{HOST}:{PORT}/a"}})[1]
    check("another bot can't unsubscribe it", r.get("error", {}).get("code") == -32023, r)
    n, m = len(events("/a")), len(events("/retry"))
    say(a, "@hook after unsubscribe")
    wait(lambda: len(events("/a")) > n)
    time.sleep(1)
    check("nothing is sent to it any more, the other one still gets events", len(events("/a")) == n + 1 and len(events("/retry")) == m)

    # --- permission lost while a retry is waiting ----------------------------------
    def queued(text):
        answers["/a"] = [500]
        k = len(events("/a"))
        say(a, "@hook " + text)
        ok = wait(lambda: len(events("/a")) == k + 1) and wait(lambda: delivery("/a") == "pending 1 http_5xx")
        check(f"({text}: one attempt failed, retry waiting)", ok, delivery("/a"))
        return k + 1

    k = queued("left the channel")
    sql(f"delete from public.channel_members where agent_id = '{a['agent']}' and channel_id = '{a['general']}'")
    retry_now(a)
    check("not sent after the bot left the channel", len(events("/a")) == k and delivery("/a").startswith("abandoned 1"), delivery("/a"))
    sql(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) "
        f"values ('{a['ws']}', '{a['general']}', 'agent', '{a['agent']}', 'post')")
    k = queued("expired")
    # The minute job deletes the subscriptions that expired or whose bot is revoked, and the two checks
    # below need the row to stay: pause it.
    sql("select cron.alter_job(jobid, active := false) from cron.job where jobname = 'botdle-mcp-webhooks'")
    try:
        sql(f"update private.mcp_subscriptions set expires_at = now() - interval '1 second' where id = '{s1['id']}'")
        retry_now(a)
        check("not sent after the subscription expired", len(events("/a")) == k and delivery("/a").startswith("abandoned 1"), delivery("/a"))
        subscribe(tok, "/a", SECRET2)
        k = queued("revoked")
        st, r = call("POST", f"{API}/owner/connectors/{a['connector']}/revoke", {}, a["owner"])
        check("the owner revokes the bot", st == 200, (st, r))
        # Undo what the revoke did to the event: the send must be stopped by the connector's own state.
        sql(f"update public.delivery_events set state = 'dispatched' where connector_id = '{a['connector']}' and state = 'failed'")
        retry_now(a)
        check("not sent after the revoke, though the subscription row is still there", len(events("/a")) == k
              and delivery("/a").startswith("abandoned 1"), delivery("/a"))
    finally:
        sql("select cron.alter_job(jobid, active := true) from cron.job where jobname = 'botdle-mcp-webhooks'")
    say(a, "@hook are you there")
    time.sleep(2)
    check("new mentions are not sent either", len(events("/a")) == k)
    st, r = rpc(tok, "events/subscribe", sub_params("/a"))
    check("a revoked bot can't subscribe (401)", st == 401, (st, r))
    sql("select private.mcp_webhook_tick()")
    check("clean-up removes its subscriptions and their secrets",
          sql(f"select count(*) from private.mcp_subscriptions where connector_id = '{a['connector']}'") == "0"
          and sql(f"select count(*) from vault.decrypted_secrets where decrypted_secret like '%{SECRET}%' or decrypted_secret like '%{SECRET2}%'") == "0")

    # --- the internal route and where secrets end up ---------------------------------
    st, r = call("POST", MCP + "/internal/webhooks/send", {}, "wrong")
    check("the send route needs the database's key", st == 401, (st, r))
    check("pg_net's tables don't contain a signing secret",
          sql("select (select count(*) from net.http_request_queue q where q::text like '%whsec%' or convert_from(q.body, 'utf8') like '%whsec%') + "
              "(select count(*) from net._http_response r where r::text like '%whsec%')") == "0")

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["setup"]:
        setup(*sys.argv[2:4])
        sys.exit(0)
    # retry_now takes the next answer in pg_net's table as its own, so the hourly attachment clean-up must not call now.
    job = "select cron.alter_job(jobid, active := %s) from cron.job where jobname = 'botdle-attachment-sweep'"
    local = BASE.startswith(("http://127.0.0.1", "http://localhost"))
    try:
        if local:
            sql(job % "false")
        code = main()
    finally:
        if local:
            sql(job % "true")
    sys.exit(code)
