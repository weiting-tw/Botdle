"""Web Push end to end on a local Supabase stack: the hub makes its keys, a browser's
subscription is taken, and an answer to a person's message, or a request that waits for
them, reaches a stand-in push service on this machine, where it is decrypted as a browser
would; also when a bot calls the person with <@…>, and when more than 100 are due at once.
Also what must not be sent, and what the service's answers lead to. The real push
services are never called.

The function has to be told about the stand-in before `supabase start`:
`http_mcp_events.py setup` writes that into the same file as its own settings. Then:

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_push.py

Never set PUSH_TEST_HOST, or point this, at the hosted project. Leaves its throwaway users
in the scratch database and push switched off. Standard library, and Node for the device's
side of the encryption.
"""
import base64
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results

HOST, PORT = "push.test", int(os.environ.get("PUSH_PORT", "25445"))
SITE = "https://app.botdle.com"
got = []  # every request the stand-in saw
answers = {}  # path -> list of (status, headers) to give, then 201

# The other side, apart from the function's code: Node's own HKDF, ECDH and AES-GCM.
DEVICE = r"""
const c = require("node:crypto"), a = JSON.parse(require("node:fs").readFileSync(0)), b64 = (b) => Buffer.from(b).toString("base64url");
if (a.make) {
  const e = c.createECDH("prime256v1");
  e.generateKeys();
  console.log(JSON.stringify({ d: b64(e.getPrivateKey()), p256dh: b64(e.getPublicKey()), auth: b64(c.randomBytes(16)) }));
} else {
  const body = Buffer.from(a.body, "base64url"), e = c.createECDH("prime256v1"), salt = body.subarray(0, 16), from = body.subarray(21, 86);
  e.setPrivateKey(Buffer.from(a.d, "base64url"));
  const kdf = (key, salt, info, n) => Buffer.from(c.hkdfSync("sha256", key, salt, info, n));
  const ikm = kdf(e.computeSecret(from), Buffer.from(a.auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), e.getPublicKey(), from]), 32);
  const open = c.createDecipheriv("aes-128-gcm", kdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), kdf(ikm, salt, "Content-Encoding: nonce\0", 12));
  open.setAuthTag(body.subarray(-16));
  const text = Buffer.concat([open.update(body.subarray(86, -16)), open.final()]);
  const [, jwt, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(a.authorization), [h, p, s] = jwt.split("."), at = Buffer.from(k, "base64url");
  const key = c.createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64(at.subarray(1, 33)), y: b64(at.subarray(33)) } });
  console.log(JSON.stringify({ text: text.subarray(0, -1).toString(), last: text.at(-1), k, claims: JSON.parse(Buffer.from(p, "base64url")),
    signed: c.verify("sha256", Buffer.from(h + "." + p), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")) }));
}
"""


def function_settings(address):
    return f"PUSH_TEST_HOST={HOST}={address}:{PORT}"


def node(**what):
    return json.loads(subprocess.run(["node", "-e", DEVICE], input=json.dumps(what), capture_output=True, text=True, check=True).stdout)


class PushService(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        status, headers = answers[self.path].pop(0) if answers.get(self.path) else (201, {})
        got.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body})
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *a):
        pass


def wait(cond, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.1)
    return False


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    from http_attachment_sweep import DB_API_URL, sql  # needs PSQL
    ThreadingHTTPServer.request_queue_size = 256  # 131 devices connect at once; the default holds 5 and refuses the rest
    server = ThreadingHTTPServer(("0.0.0.0", PORT), PushService)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    sql(f"select vault.create_secret('{DB_API_URL}', 'botdle_api_url') "
        "where not exists (select 1 from vault.secrets where name = 'botdle_api_url')")

    def person(name):
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": f"push-{name}-{int(time.time())}-{os.getpid()}@example.test",
                                                          "password": "push-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    def push(what, token, **body):
        return call("POST", f"{API}/owner/push/{what}", body, token)

    def state(token):
        return call("POST", BASE + "/rest/v1/rpc/push_state", {}, token, {"apikey": KEY})[1]

    def secret(name):
        return sql(f"select decrypted_secret from vault.decrypted_secrets where name = '{name}'")

    owner, uid = person("owner")
    other, _ = person("other")
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    general = sql(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "codex", "channel_ids": [general]}, owner)[1]
    bot = exchange(code["connect_code"])[1]["token"]
    device = node(make=True)
    keys = {"p256dh": device["p256dh"], "auth": device["auth"]}

    def answer(text):
        """The person asks the bot, and it answers: a message with reply_to_id."""
        st, _ = call("POST", BASE + "/rest/v1/messages", {"workspace_id": ws, "channel_id": general, "sender_kind": "human", "sender_user_id": uid,
                     "type": "text", "body": "@codex " + text}, owner, {"apikey": KEY, "Prefer": "return=representation"})
        assert st == 201, st
        events = call("GET", API + "/v1/events?cursor=0&wait=5", None, bot)[1]["events"]
        call("POST", API + "/v1/events/ack", {"event_ids": [e["event_id"] for e in events]}, bot)
        st, r = call("POST", API + "/v1/messages", {"body": text, "reply_to_event_id": events[-1]["event_id"]}, bot)
        assert st == 200, (st, r)

    def later():
        """As if more than a minute had gone by since the last one was sent: they are not put together then."""
        sql(f"update private.push_deliveries set sent_at = sent_at - interval '10 minutes' where user_id = '{uid}' and sent_at is not null")

    def last():
        return sql(f"select state || ' ' || attempt || ' ' || coalesce(last_error, '-') from private.push_deliveries where user_id = '{uid}' order by id desc limit 1")

    def opened(r):
        out = node(body=base64.urlsafe_b64encode(r["body"]).decode(), authorization=r["headers"]["authorization"], d=device["d"], auth=device["auth"])
        return {**out, "json": json.loads(out["text"])}

    def says():
        return opened(got[-1])["json"]["notification"]["body"]

    # --- off, as after a deploy ------------------------------------------------
    sql("select private.push_stop()")
    good = {"endpoint": "https://fcm.googleapis.com/fcm/send/" + os.urandom(8).hex(), **keys, "origin": SITE, "lang": "zh-Hant"}
    st, r = push("subscribe", owner, **good, vapid_key=device["p256dh"])
    check("while it is off, no device is taken: 403 push_off", st == 403 and r["message"].startswith("push_off"), (st, r))
    answer("nothing is on yet")
    check("and nothing is queued", sql(f"select count(*) from private.push_deliveries where user_id = '{uid}'") == "0")

    # --- on --------------------------------------------------------------------
    sql("select private.push_start()")
    check("one line in SQL: the database calls the function, which makes the keys", wait(lambda: sql("select coalesce(public_key, '') from private.push_setup")))
    public = sql("select public_key from private.push_setup")
    private = secret("botdle_push_private_key")
    check("the private key is in Vault", len(private) == 43)
    st, r = call("POST", API + "/internal/push/keys", {}, secret("botdle_push_key"))
    check("asked again, the first pair stays, and the answer has no private key", st == 200 and r == {"saved": False, "public_key": public}
          and secret("botdle_push_private_key") == private, (st, list(r)))
    for route in ("send", "keys"):
        st, r = call("POST", f"{API}/internal/push/{route}", {}, "wrong")
        check(f"/internal/push/{route} needs the database's key: 401", st == 401, (st, r))
        st, r = call("POST", f"{API}/internal/push/{route}", {}, owner)
        check(f"/internal/push/{route}: not a person's token either", st == 401, (st, r))

    sql("update private.push_setup set open_to_all = false where only_row")
    st, r = push("subscribe", owner, **good, vapid_key=public)
    check("not open to this person yet: 403 push_off", st == 403 and r["message"].startswith("push_off"), (st, r))
    sql("update private.push_setup set open_to_all = true where only_row")
    check("open to all, with nobody on the list, and the page gets the public key", state(owner).get("public_key") == public, state(owner))
    for name, change, status, code in (("an unknown push service", {"endpoint": "https://example.com/x"}, 400, "push_host"),
                                       ("the stand-in, which only the function knows", {"endpoint": f"https://{HOST}/x"}, 400, "push_host"),
                                       ("another site", {"origin": "https://example.com"}, 400, "push_site"),
                                       ("another key", {"vapid_key": device["p256dh"]}, 409, "push_key"),
                                       ("a key that is none", {"p256dh": "A" * 87}, 400, "push_malformed")):
        st, r = push("subscribe", owner, **{**good, "vapid_key": public, **change})
        check(f"refused: {name}", st == status and r["message"].startswith(code), (st, r))
    st, r = push("subscribe", owner, **good, vapid_key=public, session_id="00000000-0000-4000-8000-000000000000")
    check("a device is taken", st == 200 and r == {"ok": True}, (st, r))
    session = json.loads(base64.urlsafe_b64decode(owner.split(".")[1] + "=="))["session_id"]
    check("with the sign-in of the token, not one from the body",
          sql(f"select session_id from private.push_subscriptions where user_id = '{uid}'") == session)

    def move(path):
        """The browser's address, at the stand-in from now on."""
        sql(f"update private.push_subscriptions set endpoint = 'https://{HOST}{path}' where user_id = '{uid}'")
        return f"https://{HOST}{path}"

    # --- a test notification -----------------------------------------------------
    endpoint = move("/phone")
    st, r = push("test", owner, endpoint=endpoint)
    check("the test notification is taken by the push service", st == 200 and r == {"ok": True} and len(got) == 1, (st, r, len(got)))
    one, h = opened(got[0]), got[0]["headers"]
    check("the device can decrypt it", one["json"] == {"web_push": 8030, "notification": {
        "title": "Botdle", "body": "通知可以用了。", "navigate": SITE + "/", "lang": "zh-Hant", "tag": "botdle:test"}}, one)
    check("it has the fixed length", len(one["text"].encode()) == 1024 and one["last"] == 2 and len(got[0]["body"]) == 1127, len(got[0]["body"]))
    check("headers", h["content-encoding"] == "aes128gcm" and h["urgency"] == "normal" and "topic" not in h and int(h["ttl"]) > 0, h)
    left = one["claims"]["exp"] - time.time()
    check("signed with the hub's key, for this push service, for 12 hours", one["signed"] and one["k"] == public
          and one["claims"]["aud"] == f"https://{HOST}" and one["claims"]["sub"].startswith(("https:", "mailto:")) and 11.9 * 3600 < left <= 12 * 3600, one["claims"])
    st, r = push("test", other, endpoint=endpoint)
    check("another person can't send to it", st in (403, 404) and len(got) == 1, (st, r))

    # --- an answer, a request ------------------------------------------------------
    answer("the first answer, with a secret word")
    check("an answer to the person's message arrives", wait(lambda: len(got) == 2), last())
    n = opened(got[-1])
    check("it says who and where, not what", n["json"]["notification"]["body"] == "@codex 在 #general 回覆了你" and "secret" not in n["text"]
          and n["json"]["notification"]["navigate"] == f"{SITE}/#c={general}", n["json"])
    check("with the signature from before", got[-1]["headers"]["authorization"] == h["authorization"])
    check("recorded as sent", wait(lambda: last() == "sent 1 -"), last())
    st, r = call("POST", API + "/v1/approvals", {"channel_id": general, "text": "Delete it all"}, bot)
    check("a request that waits for the person arrives", st == 200 and wait(lambda: len(got) == 3), (st, r, last()))
    check("and says so, without what it is about", says() == "#general 有一則核准請求等你決定" and "Delete" not in opened(got[-1])["text"], says())

    # --- the person's choices --------------------------------------------------------
    st, r = push("settings", owner, hide_names=True)
    check("names can be left out", st == 200 and r == {"hide_names": True}, (st, r))
    later()
    answer("without names")
    check("then it says only that there is a message", wait(lambda: len(got) == 4) and says() == "有新訊息" and "codex" not in opened(got[-1])["text"], len(got))
    push("settings", owner, hide_names=False)
    st, r = push("mute", owner, channel_id=general, muted=True)
    check("a channel can be muted", st == 200 and r == {"muted": True} and state(owner)["muted"] == [general], (st, r))
    later()
    answer("muted")
    push("mute", owner, channel_id=general, muted=False)

    # --- what the push service answers -------------------------------------------------
    answers["/busy"] = [(503, {"Retry-After": "120"})]
    move("/busy")
    later()
    answer("the service is busy")
    check("a busy service: it stays queued", wait(lambda: last() == "pending 1 http_503"), last())
    check("(nothing was sent from the muted channel)", [g["path"] for g in got[4:]] == ["/busy"], [g["path"] for g in got])
    due = float(sql(f"select extract(epoch from next_attempt_at - now()) from private.push_deliveries where user_id = '{uid}' order by id desc limit 1"))
    check("until the time the service named", 90 < due <= 120, due)
    sql(f"update private.push_deliveries set next_attempt_at = now() where user_id = '{uid}' and state = 'pending'")
    st, r = call("POST", API + "/internal/push/send", {}, secret("botdle_push_key"))
    check("then it is sent", wait(lambda: last() == "sent 2 -") and got[-1]["path"] == "/busy" and len(got) == 6, (st, r, last()))
    answers["/bad"] = [(403, {})]
    move("/bad")
    later()
    answer("refused")
    check("refused: not tried again, and the device stays", wait(lambda: "http_403" in last()) and not last().startswith("pending")
          and state(owner)["devices"] == 1, last())
    answers["/gone"] = [(410, {})]
    move("/gone")
    later()
    answer("gone")
    check("410: the device is forgotten", wait(lambda: state(owner)["devices"] == 0), last())

    # --- called by a bot: <@owner> --------------------------------------------------------
    push("subscribe", owner, **good, vapid_key=public)
    move("/called")
    later()
    n = len(got)
    st, r = call("POST", API + "/v1/messages", {"channel_id": general, "body": "<@owner> the secret plan needs you"}, bot)
    check("a person whom a bot calls is notified, though it answers nothing of theirs", st == 200 and r["people"][0]["notified"] is True
          and wait(lambda: len(got) == n + 1), (st, r, last()))
    called = opened(got[-1])
    check("it says who, where and that they were called, not what for", called["json"]["notification"]["body"] == "@codex 在 #general 提到你"
          and called["json"]["notification"]["tag"] == f"botdle:mention:{general}" and "secret" not in called["text"], called["json"])
    check("and is recorded as sent", wait(lambda: last() == "sent 1 -"), last())

    # --- more than one call of the function sends (100): it calls itself for the rest ---------
    many = 130
    sql(f"insert into private.push_subscriptions (user_id, session_id, endpoint, p256dh, auth, vapid_key, origin, lang) "
        f"select user_id, session_id, 'https://{HOST}/many/' || n, p256dh, auth, vapid_key, origin, lang "
        f"from private.push_subscriptions, generate_series(1, {many}) n where user_id = '{uid}'")
    # The minute job would send the rest as well, and hide that the function did not.
    minute = "select cron.alter_job(jobid, active := %s) from cron.job where jobname = 'botdle-push'"
    sql(minute % "false")
    try:
        later()
        st, r = call("POST", API + "/v1/messages", {"channel_id": general, "body": "<@owner> on every device"}, bot)
        waiting = f"select count(*) from private.push_deliveries where message_id = '{r['message_id']}'"
        check(f"one message for {many + 1} devices is queued for each", sql(waiting) == str(many + 1), (st, r))
        # The database calls the function once for a message, so whatever is past 100 comes from the function's own call.
        done = wait(lambda: sql(waiting + " and state = 'sent'") == str(many + 1), 30)
        check("all of them are sent, without the minute job", done, sql(waiting + " and state = 'sent'"))
        paths = [g["path"] for g in got if g["path"].startswith("/many/")]
        check("each device gets it once", len(paths) == len(set(paths)) == many, (len(paths), len(set(paths))))
    finally:
        sql(minute % "true")
    sql(f"delete from private.push_subscriptions where user_id = '{uid}'")

    # --- off again, one device at a time --------------------------------------------------
    push("subscribe", owner, **good, vapid_key=public)
    st, r = push("unsubscribe", other, endpoint=good["endpoint"])
    check("another person can't take it off", st == 200 and state(owner)["devices"] == 1, (st, r))
    for again in ("", " again"):
        st, r = push("unsubscribe", owner, endpoint=good["endpoint"])
        check("the person can" + again, st == 200 and r == {"ok": True} and state(owner)["devices"] == 0, (st, r))
    push("subscribe", owner, **good, vapid_key=public)
    move("/signed-out")
    sql(f"delete from auth.sessions where id = '{session}'")
    n = len(got)
    st, r = push("test", owner, endpoint=f"https://{HOST}/signed-out")
    check("after signing out, the old token does nothing: 401", st == 401, (st, r))
    sql(f"insert into public.messages (workspace_id, channel_id, sender_kind, type, body, sender_agent_id, sender_connector_id, reply_to_id) "
        f"select m.workspace_id, m.channel_id, 'agent', 'text', 'after signing out', c.agent_id, c.id, m.id from public.messages m "
        f"join public.agents a on a.workspace_id = m.workspace_id and a.handle = 'codex' join public.connectors c on c.agent_id = a.id "
        f"where m.channel_id = '{general}' and m.sender_user_id = '{uid}' and m.type = 'text' order by m.created_at desc limit 1")
    st, r = call("POST", API + "/internal/push/send", {}, secret("botdle_push_key"))
    check("and nothing is sent to that device", (st, r) == (200, {"claimed": 0}) and len(got) == n and not [g for g in got if g["path"] == "/signed-out"], (st, r))

    # --- where secrets end up ------------------------------------------------------------
    header = h["authorization"].split("t=")[1].split(",")[0]
    for name, value in (("private key", private), ("signature", header), ("push address", HOST)):
        check(f"no {name} in pg_net's tables or the queue", sql(
            f"select (select count(*) from net.http_request_queue q where q::text like '%{value}%' or convert_from(q.body, 'utf8') like '%{value}%') "
            f"+ (select count(*) from net._http_response r where r::text like '%{value}%') "
            f"+ (select count(*) from private.push_deliveries d where d::text like '%{value}%')") == "0")

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        code = main()
    finally:
        if BASE.startswith(("http://127.0.0.1", "http://localhost")):
            from http_attachment_sweep import sql as _sql
            _sql("select private.push_stop()")
    sys.exit(code)
