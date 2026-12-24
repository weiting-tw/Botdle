"""End-to-end check over HTTP, on a local Supabase stack (`supabase start`), of
early redelivery: an event whose answer got lost comes again to the same program
after 3 seconds, also when a long poll that nobody listens to took it, and a second
program with the same token does not get it.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \\
        python3 supabase/tests/http_redelivery.py

Leaves its throwaway user in the scratch database. Never point it at the hosted
project. Standard library only.
"""
import os
import socket
import sys
import time
import urllib.parse

from http_connect_and_revoke import API, BASE, KEY, call, check, exchange, results


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    email = f"redeliver-{int(time.time())}-{os.getpid()}@example.test"
    _, auth = call("POST", BASE + "/auth/v1/signup", {"email": email, "password": "redeliver-" + os.urandom(6).hex()}, headers={"apikey": KEY})
    owner, me = auth["access_token"], auth["user"]["id"]
    ws = call("POST", API + "/owner/bootstrap", {}, owner)[1]["workspace"]["id"]

    def rest(method, path, body=None):
        st, r = call(method, f"{BASE}/rest/v1/{path}", body, owner, headers={"apikey": KEY, "Prefer": "return=representation"})
        assert st < 300, (st, r)
        return r

    gen = rest("GET", f"channels?workspace_id=eq.{ws}&name=eq.general&select=id")[0]["id"]

    def bot(handle):
        code = call("POST", API + "/owner/connect", {"workspace_id": ws, "handle": handle, "channel_ids": [gen]}, owner)[1]["connect_code"]
        return exchange(code)[1]["token"]

    def say(body):
        rest("POST", "messages", {"workspace_id": ws, "channel_id": gen, "sender_kind": "human", "sender_user_id": me, "body": body})

    def sync(tok, **more):
        st, r = call("POST", BASE + "/rest/v1/rpc/connector_sync", {"p_token": tok, **more}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return r

    def events(tok, cursor=0, wait=0):
        st, r = call("GET", f"{API}/v1/events?cursor={cursor}&wait={wait}", None, tok)
        assert st == 200, (st, r)
        return r

    def bodies(r):
        return [e["message"]["body"] for e in r["events"]]

    def received(tok, handle, poll, ack):
        """Message A arrives and is ACKed: the cursor to go on from."""
        say(f"@{handle} A")
        r = poll(0)
        assert bodies(r) == [f"@{handle} A"], r
        ack([r["events"][0]["event_id"]])
        return r["next_cursor"]

    # (a) Over connector_sync: the same cursor gets an un-ACKed event again.
    tok = bot("redeliver-sync")
    sync(tok, p_register={"version": "test/1"}, p_poll=False)
    cur = received(tok, "redeliver-sync", lambda c: sync(tok, p_cursor=c), lambda ids: sync(tok, p_ack=ids, p_poll=False))
    say("@redeliver-sync B")
    start = time.time()
    first = sync(tok, p_cursor=cur)
    assert bodies(first) == ["@redeliver-sync B"], first
    again = []
    while not again and time.time() - start < 12:
        time.sleep(1)
        again = sync(tok, p_cursor=cur)["events"]
    took = time.time() - start
    check("connector_sync: the same cursor gets it again after 3 to 8 s",
          again and again[0]["event_id"] == first["events"][0]["event_id"] and again[0]["attempt"] == 2 and 3 <= took <= 8,
          (took, again))

    # (b) The same over /v1/events, where the long poll itself brings it.
    tok = bot("redeliver-http")
    call("POST", API + "/v1/register", {"version": "test/1"}, tok)
    cur = received(tok, "redeliver-http", lambda c: events(tok, c, 5),
                   lambda ids: call("POST", API + "/v1/events/ack", {"event_ids": ids}, tok))
    say("@redeliver-http B")
    start = time.time()
    first = events(tok, cur, 25)
    assert bodies(first) == ["@redeliver-http B"], first
    again = events(tok, cur, 25)["events"]
    took = time.time() - start
    check("/v1/events: the long poll brings it again within about 8 s",
          again and again[0]["event_id"] == first["events"][0]["event_id"] and again[0]["attempt"] == 2 and 3 <= took <= 9,
          (took, again))

    # (c) Two programs, one token: the one that registered later has the same
    #     cursor, and must not get what the first is at work on.
    tok = bot("redeliver-two")
    sync(tok, p_register={"version": "test/1"}, p_poll=False)
    cur = received(tok, "redeliver-two", lambda c: sync(tok, p_cursor=c), lambda ids: sync(tok, p_ack=ids, p_poll=False))
    sync(tok, p_register={"version": "test/2"}, p_poll=False)
    say("@redeliver-two B")
    first = sync(tok, p_cursor=cur)
    assert bodies(first) == ["@redeliver-two B"], first
    start, got = time.time(), []
    while True:
        got += sync(tok, p_cursor=cur)["events"]
        if time.time() - start >= 12:
            break
        time.sleep(2)
    check("a second program never gets it", got == [], got)
    r = sync(tok, p_ack=[first["events"][0]["event_id"]], p_poll=False)
    check("the first program's late ACK counts", r["acked"][0]["result"] == "delivered", r)

    # (d) A long poll whose client went away takes the message with it: the
    #     runtime doesn't tell the function, so it goes on asking for 25 s.
    tok = bot("redeliver-dead")
    sync(tok, p_register={"version": "test/1"}, p_poll=False)
    cur = received(tok, "redeliver-dead", lambda c: sync(tok, p_cursor=c), lambda ids: sync(tok, p_ack=ids, p_poll=False))
    url = urllib.parse.urlsplit(API)
    with socket.create_connection((url.hostname, url.port or 80), timeout=10) as s:
        s.sendall(f"GET {url.path}/v1/events?wait=25&cursor={cur} HTTP/1.1\r\nHost: {url.netloc}\r\n"
                  f"Authorization: Bearer {tok}\r\n\r\n".encode())
        time.sleep(1)
    say("@redeliver-dead B")
    start = time.time()
    time.sleep(2.5)     # the dead poll asks every 2 s
    got = []
    while not got and time.time() - start < 12:
        got = sync(tok, p_cursor=cur)["events"]
        time.sleep(0.5)
    took = time.time() - start
    check("what a dead long poll took comes within 8 s", got and got[0]["attempt"] == 2 and took <= 8, (took, got))

    bad = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(bad)}/{len(results)} passed")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
