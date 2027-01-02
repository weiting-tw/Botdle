"""Direct messages over HTTP on a local Supabase stack (`supabase start`), with real sign-ups: the functions of the page
(dm_open, my_dms, dm_seen, dm_hide, search_messages as pages from before call it, and with p_dms), and what comes live:

  who is in one       their own row of dm_members when something is written, read or taken off the list, and the message
  the other           nothing of how far one has read
  the workspace's owner, who is not in it: nothing of any of that, with every table subscribed
  a page from before  subscribes what it always did, which works, and hears nothing of a direct message
  a deleted row       Realtime asks no policy about it: it names the row's id, and nothing that was in it

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> SUPABASE_JWT_SECRET=<...> \\
    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/http_direct_messages.py

Turns direct messages on for its own workspace only, and off at the end; the workspace is deleted, the throwaway users
stay in the scratch database. Needs no functions. Never point it at the hosted project. Standard library only.
"""
import os
import sys
import time
import uuid

from http_account_deletion import signed, sql
from http_connect_and_revoke import BASE, KEY, call, check, results
from http_sign_out_now import Live, claims, until

PUBLISHED = ("workspaces", "channels", "agents", "connectors", "messages", "delivery_events", "message_state_log", "e2e_channels", "tasks", "dm_members")


class Page(Live):
    """A live connection that asks for just these changes: (event, table, filter)."""

    def __init__(self, token, *wanted):
        self.wanted = [{"event": e, "schema": "public", "table": t, **({"filter": f} if f else {})} for e, t, f in wanted]
        super().__init__(token)

    def send(self, topic, event, payload):
        if event == "phx_join":
            payload["config"]["postgres_changes"] = self.wanted
        super().send(topic, event, payload)

    def heard(self, table, *types):
        """The changes to this table. Deletes only when asked for: everybody hears those, also of what a test before this one left."""
        return [c for c in list(self.changes) if c["table"] == table and c["type"] in (types or ("INSERT", "UPDATE"))]


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    made, live = [], []
    try:
        return checks(made, live)
    finally:
        for c in live:
            c.stop()
        sql("update private.dm_settings set enabled = false, max_people = 2, workspaces = null")
        for ws in made:
            sql(f"delete from public.workspaces where id = '{ws}'")


def checks(made, live):
    def person(name):
        st, r = call("POST", BASE + "/auth/v1/signup", {"email": f"dm-{name}-{int(time.time())}-{os.getpid()}@example.test", "password": "dm-" + os.urandom(6).hex()}, headers={"apikey": KEY})
        assert st == 200, (st, r)
        return {"token": r["access_token"], "id": r["user"]["id"]}

    def rest(method, path, who, body=None):
        return call(method, f"{BASE}/rest/v1/{path}", body, who and who["token"], headers={"apikey": KEY, "Prefer": "return=representation"})

    def rpc(who, name, **args):
        return rest("POST", f"rpc/{name}", who, args)

    owner, ann, bob, cat, eve = (person(n) for n in ("owner", "ann", "bob", "cat", "eve"))
    ws = sql(f"select public.hub_own_workspace('{owner['id']}')->'workspace'->>'id'")
    made.append(ws)
    gen = sql(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
    for p in (ann, bob, cat):
        link = sql(f"select public.hub_workspace_invite_create('{owner['id']}', '{ws}', 'member', '{{{gen}}}', 1, 1)->>'token'")
        assert sql(f"select public.hub_workspace_invite_accept('{p['id']}', '{link}')->>'status'") == "ok"

    def say(who, ch, body):
        return rest("POST", "messages", who, {"workspace_id": ws, "channel_id": ch, "sender_kind": "human", "sender_user_id": who["id"], "body": body})

    def said(who, ch, body):
        st, r = say(who, ch, body)
        assert st == 201, (st, r)
        return r[0]["id"]

    def words(answer):
        return (answer[1] or {}).get("message", "") if isinstance(answer[1], dict) else ""

    def mine(who):
        st, r = rpc(who, "my_dms", p_workspace_id=ws)
        assert st == 200, (st, r)
        return r

    def open_(who, *people):
        return rpc(who, "dm_open", p_workspace_id=ws, p_people=[p["id"] for p in people])

    # --- off, then on for this workspace ------------------------------------------------------------
    check("off: the list is empty and says so", mine(ann) == {"enabled": False, "max_people": 2, "dms": []}, mine(ann))
    r = open_(ann, bob)
    check("off: none can be opened", r[0] >= 400 and words(r).startswith("dm_off: "), r)
    sql(f"update private.dm_settings set enabled = true, workspaces = '{{{ws}}}'")
    check("on: the list says so", mine(ann)["enabled"] is True, mine(ann))
    st, r = open_(ann, bob)
    check("one opens it with the other", st == 200 and r["made"] is True, (st, r))
    dm = r["channel_id"]
    check("... it is on their own list, and not on the other's before something is written", mine(bob)["dms"] == [] and [d["channel_id"] for d in mine(ann)["dms"]] == [dm], (mine(ann), mine(bob)))
    r = open_(bob, ann)
    check("the other opens it and gets the same one", r == (200, {"channel_id": dm, "made": False}), r)
    r = open_(ann, eve)
    check("somebody who is not in the workspace: not found", r[0] >= 400 and words(r) == "member not found", r)
    r = open_(eve, ann)
    check("... and they can open none in it: 403", r[0] == 403, r)
    for name, args in (("dm_open", {"p_workspace_id": ws, "p_people": [bob["id"]]}), ("my_dms", {"p_workspace_id": ws}), ("dm_seen", {"p_channel_id": dm, "p_message_id": str(uuid.uuid4())}), ("dm_hide", {"p_channel_id": dm})):
        r = rpc(None, name, **args)
        check(f"{name}: not without signing in", r[0] == 401, r)
        if "p_channel_id" in args:
            r = rpc(owner, name, **args)
            check(f"{name}: the workspace's owner, who is not in it, is told that there is none", r[0] >= 400 and words(r).endswith(" not found"), r)

    # --- live ------------------------------------------------------------------------------------------
    def hear(who, *wanted):
        c = Page(who["token"], *wanted)
        live.append(c)
        assert until(lambda: c.up), c.said
        return c

    everything = [("*", t, None) for t in PUBLISHED]
    new = lambda p: [("*", "messages", f"channel_id=eq.{dm}"), ("*", "dm_members", f"user_id=eq.{p['id']}")]  # noqa: E731
    # What web/app.js asked for before there were direct messages: subscribe() and hearWork().
    old = [*(("*", t, f"channel_id=eq.{gen}") for t in ("messages", "message_state_log", "delivery_events")), ("*", "connectors", f"workspace_id=eq.{ws}"),
           ("UPDATE", "workspaces", f"id=eq.{ws}"), ("*", "agents", f"workspace_id=eq.{ws}"), ("*", "channels", f"workspace_id=eq.{ws}"),
           ("*", "tasks", f"workspace_id=eq.{ws}"), ("INSERT", "message_state_log", "state=in.(failed,timeout)")]
    bobs, anns, theirs = hear(bob, *new(bob)), hear(ann, *everything), hear(owner, *everything)
    before, outside = hear(ann, *old), hear(eve, *everything)

    def settled():
        """What was written until now has come to all who get it: a later message in the channel has."""
        m = said(ann, gen, "in the channel")
        return until(lambda: all(c.of(m) for c in (anns, theirs, before)))

    check("a page from before: subscribes, and hears the channel", settled())
    st, r = open_(ann, cat)
    assert st == 200 and r["made"], (st, r)
    check("one more is made while all listen: who made it hears of their own row", until(lambda: [c for c in anns.heard("dm_members", "INSERT") if c["record"]["channel_id"] == r["channel_id"]]), anns.changes)
    first = said(ann, dm, "between us, pineapple")
    check("the other hears the message, and their own row change", until(lambda: bobs.of(first, "INSERT") and bobs.heard("dm_members", "UPDATE")), (bobs.changes, bobs.said))
    row, message = (bobs.heard("dm_members") or [{}])[-1].get("record") or {}, (bobs.of(first) or [{}])[0].get("record") or {}
    check("... with the time of the message, and no longer hidden", (row.get("user_id"), row.get("channel_id"), row.get("hidden_at")) == (bob["id"], dm, None)
          and row.get("last_message_at") and row["last_message_at"] == message.get("created_at"), (row, message))
    check("who wrote it hears both too", until(lambda: anns.of(first, "INSERT") and anns.heard("dm_members", "UPDATE")), anns.changes)
    got = mine(bob)["dms"]
    check("... it is on the other's list, with one new", [(d["channel_id"], d["unread"], d["hidden"], d["can_post"], [p["user_id"] for p in d["people"]]) for d in got] == [(dm, 1, False, True, [ann["id"]])], got)

    st, r = rpc(bob, "dm_seen", p_channel_id=dm, p_message_id=first)
    check("read: nothing is new", st in (200, 204) and mine(bob)["dms"][0]["unread"] == 0, (st, r))
    check("... and another device of theirs hears it", until(lambda: [c for c in bobs.heard("dm_members", "UPDATE") if c["record"]["seen_at"]]), bobs.heard("dm_members"))
    st, r = rpc(bob, "dm_hide", p_channel_id=dm)
    check("taken off the list", st in (200, 204) and mine(bob)["dms"][0]["hidden"] is True, (st, r))
    check("... and heard", until(lambda: [c for c in bobs.heard("dm_members", "UPDATE") if c["record"]["hidden_at"]]), bobs.heard("dm_members"))
    second = said(bob, dm, "and an answer")
    check("the answer is heard", until(lambda: anns.of(second, "INSERT")), anns.changes)
    sql(f"update public.messages set attachments = '[]' where id = '{first}'")
    check("a change of the message too", until(lambda: bobs.of(first, "UPDATE") and anns.of(first, "UPDATE")), bobs.heard("messages"))
    check("(everything so far has come)", settled())
    check("nobody hears of a channel that is one, neither who made it nor the owner", not [c for p in live for c in p.heard("channels") if c["record"]["kind"] == "dm"],
          [c for p in live for c in p.heard("channels")])
    check("nobody hears how far the other has read", anns.heard("dm_members") and all(c["record"]["user_id"] == ann["id"] for c in anns.heard("dm_members")), anns.heard("dm_members"))
    for name, c in (("the workspace's owner", theirs), ("somebody from outside", outside)):
        bad = [x for x in c.changes if x["type"] != "DELETE" and (x["table"] == "dm_members" or dm in str(x)) or "pineapple" in str(x)]
        check(f"{name} hears nothing of it, with every table subscribed", not bad and not c.closed, bad)
    bad = [x for x in before.changes if x["type"] != "DELETE" and (x["table"] == "dm_members" or dm in str(x))]
    check("nor does a page from before, of somebody who is in it", not bad and not before.closed, bad)

    # --- reading ------------------------------------------------------------------------------------------
    for name, who, want in (("who is in it", ann, [first, second]), ("the owner", owner, []), ("somebody from outside", eve, [])):
        r = rest("GET", f"messages?channel_id=eq.{dm}&select=id&order=created_at", who)
        check(f"the messages, for {name}: {len(want)}", r == (200, [{"id": m} for m in want]), r)
        r = rest("GET", f"channels?or=(id.eq.{dm},kind.eq.dm)&select=id", who)
        check("... the channel: not in the list of channels", r == (200, []), r)
        r = rest("GET", f"dm_members?channel_id=eq.{dm}&select=user_id", who)
        check("... in dm_members only their own row", r == (200, [{"user_id": who["id"]}] if want else []), r)
    r = rest("PATCH", f"dm_members?channel_id=eq.{dm}", ann, {"hidden_at": None})
    check("dm_members is not written directly: 403", r[0] == 403, r)
    r = say(owner, dm, "me too")
    check("the owner can't write in it: 403", r[0] == 403, r)
    helper = {"token": signed({**claims(ann["token"]), "client_id": str(uuid.uuid4())}), "id": ann["id"]}
    r = rest("GET", "dm_members?select=user_id", helper), rpc(helper, "my_dms", p_workspace_id=ws), rest("GET", f"messages?channel_id=eq.{dm}&select=id", helper)
    check("an AI assistant signed in for one of them: no row, no list, no message", r[0] == (200, []) and r[1][0] >= 400 and r[2] == (200, []), r)

    public = said(ann, gen, "pineapple for all")

    def found(who, **more):
        st, r = rpc(who, "search_messages", p_workspace_id=ws, p_words=["pineapple"], p_channel_id=None, p_limit=51, **more)
        return [m["id"] for m in r] if st == 200 else (st, r)

    check("search as a page from before asks: only in the channels", found(ann) == [public], found(ann))
    check("... with p_dms also there", found(ann, p_dms=True) == [public, first] and found(bob, p_dms=True) == [public, first], found(ann, p_dms=True))
    check("... and never for the owner", found(owner, p_dms=True) == [public], found(owner, p_dms=True))

    # --- one leaves, then it is turned off --------------------------------------------------------------------
    n = len(bobs.changes)
    sql(f"select public.hub_remove_member('{owner['id']}', '{ws}', '{bob['id']}')")
    r = say(ann, dm, "still there?")
    check("the other is removed: nobody can write, and what was written is there", r[0] == 403 and len(rest("GET", f"messages?channel_id=eq.{dm}&select=id", ann)[1]) == 2, r)
    link = sql(f"select public.hub_workspace_invite_create('{owner['id']}', '{ws}', 'member', '{{{gen}}}', 1, 1)->>'token'")
    assert sql(f"select public.hub_workspace_invite_accept('{bob['id']}', '{link}')->>'status'") == "ok"
    third = said(ann, dm, "there you are")
    check("... back in the workspace, they hear the next one", until(lambda: bobs.of(third, "INSERT")), bobs.changes[n:])
    sql("update private.dm_settings set enabled = false")
    r = say(ann, dm, "one more")
    check("turned off: nobody writes, and everything can be read", r[0] >= 400 and words(r).startswith("dm_off: ") and len(rest("GET", f"messages?channel_id=eq.{dm}&select=id", bob)[1]) == 3, r)
    check("... the list stays, and says that one can't write", [(d["channel_id"], d["can_post"]) for d in mine(bob)["dms"]] == [(dm, False)] and mine(bob)["enabled"] is False, mine(bob))

    # --- deleted ------------------------------------------------------------------------------------------------
    rows = sql(f"select string_agg(id::text, ' ') from public.dm_members where channel_id = '{dm}'").split()
    sql(f"delete from public.messages where id = '{second}'")
    sql(f"delete from public.channels where id = '{dm}'")
    # Without a filter: a deleted row has no other column that one could look at.
    check("deleted: the messages and the rows of dm_members", until(lambda: all(anns.of(x, "DELETE") for x in (second, *rows))), anns.heard("dm_members", "DELETE"))
    check("(everything so far has come)", settled())
    gone = [x for c in (bobs, anns, theirs, before, outside) for x in c.changes if x["type"] == "DELETE"]
    check("... of a deleted row at most its id", gone and all(not x.get("record") and set(x["old_record"]) == {"id"} for x in gone), gone)
    print(f"     somebody from outside hears of these deletes: {[(x['table'], x['old_record']) for x in outside.changes if x['old_record'].get('id') in (second, dm, *rows)]}")
    bad = [x for c in (theirs, outside) for x in c.changes if x["type"] != "DELETE" and (x["table"] == "dm_members" or dm in str(x))]
    check("the owner and somebody from outside heard nothing else of it, to the end", not bad, bad)

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
