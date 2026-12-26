"""The main point of a long message ("看重點") over HTTP on a local Supabase stack:
who gets one from the `api` function, what the AI service is sent, that one is made
only once, the limits, and every way the service can fail. A stand-in for
Cloudflare Workers AI runs on this machine; the real one is never called.

The function has to be told about the stand-in before `supabase start`:
`http_mcp_events.py setup` writes that into the same file as its own settings. Then:

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_message_summaries.py

Leaves its throwaway users in the scratch database. Never point it at the hosted
project. Standard library only. What an unconfigured hub answers needs a stack
without those settings: summary_test.ts and web/tests/summary.test.mjs check that.
"""
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, join, results

PORT = int(os.environ.get("WORKERS_AI_PORT", "25444"))
ACCOUNT, TOKEN = "0123456789abcdef0123456789abcdef", "stand-in-token"
LONG = "這一段是報告的內容，說明目前的進度。" * 20
asked = []  # what the stand-in was sent
answer = {}  # what it says next: status, body, or a function to run first


def function_settings(address):
    return f"WORKERS_AI_URL=http://{address}:{PORT}\nWORKERS_AI_ACCOUNT_ID={ACCOUNT}\nWORKERS_AI_TOKEN={TOKEN}"


def says(content, status=200, before=None, finish="stop"):
    answer.update(status=status, before=before, body={"success": True, "errors": [], "messages": [], "result": {
        "choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": finish}],
        "usage": {"prompt_tokens": 500, "completion_tokens": 40}}})


def fails(status, code):
    answer.update(status=status, before=None, body={"success": False, "result": None, "errors": [{"code": code, "message": "no"}]})


class WorkersAI(BaseHTTPRequestHandler):
    def do_POST(self):
        asked.append((self.path, self.headers.get("Authorization"), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
        now = dict(answer)
        if now["before"]:
            now["before"]()
        raw = json.dumps(now["body"]).encode()
        try:
            self.send_response(now["status"])
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except OSError:
            pass  # the function stopped waiting

    def log_message(self, *a):
        pass


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    from http_attachment_sweep import sql  # needs PSQL
    server = ThreadingHTTPServer(("0.0.0.0", PORT), WorkersAI)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def sign_up(name):
        _, auth = call("POST", BASE + "/auth/v1/signup", {"email": f"sum-{name}-{int(time.time())}-{os.getpid()}@example.test",
                                                          "password": "sum-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        return auth["access_token"], auth["user"]["id"]

    (owner, owner_id), (member, member_id), (beside, beside_id), (outsider, _) = map(sign_up, ("owner", "member", "beside", "outsider"))
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]
    st, r = call("POST", BASE + "/rest/v1/channels", {"workspace_id": ws, "name": "plans", "visibility": "private", "created_by": owner_id}, owner,
                 headers={"apikey": KEY, "Prefer": "return=representation"})
    assert st == 201, (st, r)
    ch = r[0]["id"]
    join(owner, ws, member, member_id, channel_ids=[ch])
    general = sql(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
    join(owner, ws, beside, beside_id, channel_ids=[general])

    def say(body, token=owner, uid=owner_id):
        st, r = call("POST", BASE + "/rest/v1/messages?select=id", {"workspace_id": ws, "channel_id": ch, "sender_kind": "human", "sender_user_id": uid,
                     "body": body, "idempotency_key": os.urandom(8).hex()}, token, headers={"apikey": KEY, "Prefer": "return=representation"})
        assert st == 201, (st, r)
        return r[0]["id"]

    def summary(token, message, lang="zh-Hant"):
        return call("POST", f"{API}/owner/messages/{message}/summary", {"lang": lang}, token)

    def refused(name, got, status, word):
        check(name, got[0] == status and got[1]["message"].startswith(word), got)

    st, r = call("POST", API + "/owner/summary", {}, owner)
    check("a hub with a key says so", (st, r) == (200, {"enabled": True}), (st, r))

    # Who
    m = say(LONG)
    says("請決定要不要部署。")
    refused("a member who is not in the channel gets none", summary(beside, m), 404, "summary_gone")
    refused("someone of another workspace gets none", summary(outsider, m), 404, "summary_gone")
    check("no sign-in: 401", summary(None, m)[0] == 401)
    code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": "sum", "channel_ids": [ch]}, owner)[1]["connect_code"]
    bot = exchange(code)[1]["token"]
    check("a bot's token is no sign-in: 401", summary(bot, m)[0] == 401)
    check("an id that is none: 400", summary(owner, "x")[0] == 400)
    check("a language the page has not: 400", summary(owner, m, "fr")[0] == 400)
    refused("a short message: 400", summary(owner, say("短")), 400, "summary_short")
    locked = sql(f"""insert into public.channels (workspace_id, name, visibility, human_wake_policy, created_by, e2e)
                     values ('{ws}', 'locked', 'private', 'mentions_only', '{owner_id}', true) returning id""").split()[0]
    # No text gets into such a channel. Put some there past the checks, as if one had failed.
    sealed = sql(f"""begin; alter table public.messages disable trigger user;
                     insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
                     values ('{ws}', '{locked}', 'human', '{owner_id}', repeat('字', 400)) returning id;
                     alter table public.messages enable trigger user; commit""").split()[0]
    refused("a 🔒 channel, for its workspace's owner too", summary(owner, sealed), 403, "summary_e2e")
    check("the service heard of none of these", asked == [], asked)

    # One is made, once
    st, r = summary(member, m)
    check("who can read the message gets the main point", (st, r) == (200, {"summary": "請決定要不要部署。"}), (st, r))
    path, auth, sent = asked[-1] if asked else ("", "", {"messages": [{}, {}]})
    check("the service gets the key and the message, and nothing about who asks", auth == f"Bearer {TOKEN}" and f"/accounts/{ACCOUNT}/ai/run/@cf/" in path
          and LONG in sent["messages"][1].get("content", "") and not any(x in json.dumps(sent) for x in (ws, ch, m, owner_id, member_id)), (path, auth))
    says("Another answer.")
    st, r = summary(owner, m)
    check("the next person gets the same, without another call", (st, r, len(asked)) == (200, {"summary": "請決定要不要部署。"}, 1), (st, r, len(asked)))
    st, r = summary(owner, m, "en")
    check("another language is made by itself", (st, r, len(asked)) == (200, {"summary": "Another answer."}, 2), (st, r, len(asked)))
    by_bot = call("POST", API + "/v1/messages", {"channel_id": ch, "body": LONG}, bot)[1]
    check("a bot's message has one too", summary(owner, by_bot["message_id"], "en")[0] == 200, by_bot)

    # Edited
    sql(f"update public.messages set body = body || '改了' where id = '{m}'")
    says("改過之後的重點。")
    st, r = summary(owner, m)
    check("after an edit it is made anew", (st, r) == (200, {"summary": "改過之後的重點。"}), (st, r))
    during = say(LONG)
    says("舊的重點。", before=lambda: sql(f"update public.messages set body = body || '改了' where id = '{during}'"))
    refused("edited while the service was at work: not kept", summary(owner, during), 409, "summary_changed")

    # The service fails
    m = say(LONG)
    for name, act, status, word in [
        ("a blank answer", lambda: says(""), 502, "summary_unusable"),
        ("nonsense", lambda: says("部署" * 60), 502, "summary_unusable"),
        ("another language", lambda: says("Please decide."), 502, "summary_unusable"),
        ("an answer that was cut off", lambda: says("請決定", finish="length"), 502, "summary_unusable"),
        ("an error", lambda: fails(500, 0), 502, "summary_refused"),
        ("no room", lambda: fails(429, 3040), 502, "summary_refused"),
        ("the neurons of the day are used up", lambda: fails(429, 3036), 429, "summary_used_up"),
    ]:
        act()
        refused(name, summary(owner, m), status, word)
    gone = threading.Event()
    says("太晚了。", before=lambda: gone.wait(60))
    began = time.time()
    refused("no answer in 20 seconds", summary(owner, m), 504, "summary_timeout")
    check("and not much later", 19 < time.time() - began < 40, time.time() - began)
    gone.set()
    says("這次好了。")
    check("after all these it still works, and nothing wrong was kept", summary(owner, m) == (200, {"summary": "這次好了。"}))

    # Limits
    sql(f"delete from private.summary_uses where user_id = '{owner_id}' or workspace_id = '{ws}'")
    fresh = [say(LONG) for _ in range(24)]
    before = len(asked)
    with ThreadPoolExecutor(8) as pool:
        got = [s for s, _ in pool.map(lambda x: summary(owner, x), fresh)]
    check("of 24 at once 20 are made for one person", (got.count(200), got.count(429), len(asked) - before) == (20, 4, 20), (got, len(asked) - before))
    refused("the next one", summary(owner, fresh[got.index(429)]), 429, "summary_person_limit")
    check("one that is there can still be read", summary(owner, fresh[got.index(200)])[0] == 200)
    sql(f"update private.summary_uses set uses = 100 where workspace_id = '{ws}'")
    refused("a workspace that has had its 100", summary(member, fresh[got.index(429)]), 429, "summary_workspace_limit")

    server.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
