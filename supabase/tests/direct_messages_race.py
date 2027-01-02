"""Direct messages (20270102061500_direct_messages), two or more at the same moment, on a scratch database:

  1. two people open the conversation they have with each other, each on two devices: one conversation, made once
  2. somebody opens one while the other is removed, comes back, or their account is deleted, in both orders
  3. two messages at once: the second waits for the first, each takes the people in one order, and who reads or takes the
     conversation off their list meanwhile waits for nobody else
  4. everything at once, in conversations of two, three and five of the same people, while one of them leaves and comes
     back: no deadlock, and in the end the latest message, what is new and who is in it are right
  5. thirty new ones an hour, also when several are opened at once
  6. two and three accounts that share conversations are deleted at once, and one whose workspace goes while people write in it

Several sessions need committed rows, so this turns direct messages on for throwaway workspaces only, and at the end
deletes those and turns them off. A step that has to wait, or has to not wait, is judged by what the other session is
seen doing. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/direct_messages_race.py
"""
import json
import os
import random
import sys
import threading
import time

from member_removal_race import Session, check, results

MAIL = f"dm-race-{os.getpid()}-{int(time.time())}"
NOT_HERE = "ERROR P0002 member not found"
# A conversation is whole: who has not left is in the channel and in the workspace, and nobody else is; who is found by
# their people has all of them, as far as their accounts are there; and the same people have one.
WHOLE = """select coalesce(string_agg(what || ' ' || n, ', '), '') from (
  select 'in the list, not in the channel' what, count(*) n from public.dm_members x where x.left_at is null and x.workspace_id = any ({ws})
     and not exists (select 1 from public.channel_members m where m.channel_id = x.channel_id and m.user_id = x.user_id and m.kind = 'human' and m.permission = 'post')
  union all select 'in the channel, not in the list', count(*) from public.channel_members m join public.channels c on c.id = m.channel_id and c.kind = 'dm'
   where m.workspace_id = any ({ws}) and not exists (select 1 from public.dm_members x where x.channel_id = m.channel_id and x.user_id = m.user_id and x.left_at is null)
  union all select 'in the list, not in the workspace', count(*) from public.dm_members x where x.left_at is null and x.workspace_id = any ({ws})
     and not exists (select 1 from public.workspace_members m where m.workspace_id = x.workspace_id and m.user_id = x.user_id)
  union all select 'without a list or a conversation', count(*) from public.channels c left join private.dms d on d.channel_id = c.id
   where c.kind = 'dm' and c.workspace_id = any ({ws}) and d.people_count is distinct from (select count(*) from public.dm_members x where x.channel_id = c.id)
  union all select 'found by other people', count(*) from private.dms d where d.workspace_id = any ({ws}) and d.people_key is not null
     and (d.people_key is distinct from (select encode(sha256(convert_to(string_agg(x.user_id::text, ',' order by x.user_id), 'UTF8')), 'hex') from public.dm_members x where x.channel_id = d.channel_id)
          and not exists (select 1 from public.dm_members x where x.channel_id = d.channel_id and x.user_id is null)
          or d.people_count > 2 and exists (select 1 from public.dm_members x where x.channel_id = d.channel_id and x.left_at is not null))
  union all select 'two people without a key', count(*) from private.dms d where d.workspace_id = any ({ws}) and d.people_count = 2 and d.people_key is null) x where n > 0"""


def main():
    admin, first, second, hub = (Session() for _ in range(4))
    crowd = [Session() for _ in range(8)]
    everyone = [admin, first, second, hub, *crowd]
    hub.run("set role service_role")
    made, gone, asked = [], [], [0]

    def need(sql, s=None):
        got = (s or admin).run(sql)
        assert "ERROR" not in got, (sql, got)
        return got

    def start(s, sql):
        """Sends it, and where it came to: it waits for a lock, or it is done."""
        asked[0] += 1
        s.send(f"/* {asked[0]} */ {sql}")
        return rest(s, asked[0])

    def rest(s, n):
        got = ""
        for _ in range(500):
            got = admin.run(f"select coalesce(nullif(wait_event_type, 'Client'), state) from pg_stat_activity where pid = {s.pid} and query like '/* {n} */%'")
            if got in ("Lock", "idle", "idle in transaction"):
                return got
            time.sleep(0.02)
        return got

    def users(n):
        return sorted(need(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                           f"'authenticated' from (select gen_random_uuid() u from generate_series(1, {n})) x returning id").split())

    def web(s, who):
        """The session is this person's web page from here on, on a device of its own."""
        claims = need("insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), "
                      f"'{who}', now(), now()) returning jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', id)")
        for sql in ("reset role", f"select set_config('request.jwt.claims', '{claims}', false)", "set role authenticated"):
            need(sql, s)
        s.who = who

    def workspace(owner, *members):
        ws = need(f"insert into public.workspaces (name, owner_id) values ('Race', '{owner}') returning id")
        made.append(ws)
        need("update private.dm_settings set enabled = true, max_people = 8, workspaces = '{" + ",".join(made) + "}'")
        for m in members:
            need(join(ws, m))
        return ws

    # As hub_workspace_invite_accept does it: the workspace first.
    def join(ws, who):
        return (f"do $$ begin perform 1 from public.workspaces where id = '{ws}' for share; "
                f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{who}', 'member'); end $$")

    def remove(ws, owner, who):
        return f"select public.hub_remove_member('{owner}', '{ws}', '{who}')->>'previous_role'"

    def open_(ws, *people):
        return f"select x->>'channel_id', x->>'made' from public.dm_open('{ws}', '{{{','.join(people)}}}') x"

    def say(ws, ch, who, text="hello"):
        return f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values ('{ws}', '{ch}', 'human', '{who}', '{text}') returning id"

    def whole(name, ws=None):
        got = need(WHOLE.format(ws="'{" + ",".join(ws or made) + "}'::uuid[]"))
        check(name, got == "", got)

    def dms(ws):
        return int(need(f"select count(*) from public.channels where workspace_id = '{ws}' and kind = 'dm'"))

    def at_once(jobs):
        """Every job on a session of its own, all starting together: what each said."""
        gate, said = threading.Barrier(len(jobs)), [None] * len(jobs)

        def go(i, s, sql):
            gate.wait()
            said[i] = s.run(sql)

        threads = [threading.Thread(target=go, args=(i, *job)) for i, job in enumerate(jobs)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return said

    def delete_account(who):
        return f"select public.hub_delete_account('{who}')->>'left_workspaces'"

    try:
        for s in everyone:
            need("set statement_timeout = '30s'", s)
            need("set client_min_messages = error", s)

        # 1. ------------------------------------------------------------------------------------------
        owner, ann, bob, *more = users(7)
        ws = workspace(owner, ann, bob, *more)
        web(first, ann)
        web(second, bob)
        need("begin", first)
        ch, new = need(open_(ws, bob), first).split("|")
        where = start(second, open_(ws, ann))
        need("commit", first)
        got = second.answer()
        check("two open it at once: the second waits, and gets the one that the first made", (where, new, got) == ("Lock", "true", f"{ch}|false"), (where, new, got))
        need("begin", first)
        need(open_(ws, bob, more[0]), first)
        where = start(second, open_(ws, more[1]))
        got = second.answer()
        need("rollback", first)
        check("... with other people: nobody waits", where == "idle" and got.endswith("|true"), (where, got))

        people, bad, before = [owner, ann, bob, *more], [], dms(ws)
        pairs = [(a, b) for i, a in enumerate(people) for b in people[i + 1:] if {a, b} not in ({ann, bob}, {bob, more[1]})]
        for i in range(8):
            web(crowd[i], people[i % 7])
        by = {p: [s for s in crowd if s.who == p] for p in people}
        for a, b in pairs:
            jobs = [(s, open_(ws, b if s.who == a else a)) for s in by[a] + by[b]]
            said = at_once(jobs)
            if len({x.split("|")[0] for x in said}) != 1 or [x.split("|")[-1] for x in said].count("true") != 1 or "ERROR" in "".join(said):
                bad.append(said)
        check(f"{len(pairs)} times two people open theirs at once: one each", not bad and dms(ws) == before + len(pairs), (bad[:2], dms(ws)))
        said = at_once([(s, open_(ws, *random.sample([p for p in people[:5] if p != s.who], 4))) for s in crowd if s.who in people[:5]])
        check("five people open theirs at once, naming them in any order: one", len({x.split("|")[0] for x in said}) == 1 and [x.split("|")[-1] for x in said].count("true") == 1, said)
        whole("... every conversation is whole")

        # 2. ------------------------------------------------------------------------------------------
        owner, ann, bob, cat = users(4)
        ws = workspace(owner, ann, bob, cat)
        web(first, ann)
        need("begin", hub)
        need(remove(ws, owner, bob), hub)
        where = start(first, open_(ws, bob))
        need("commit", hub)
        got = first.answer()
        check("opened while the other is removed: waits, and there is nobody to open it with", where == "Lock" and got == NOT_HERE and dms(ws) == 0, (where, got, dms(ws)))
        # Who is not in the workspace, and a workspace that is not there: refused before that wait.
        web(second, users(1)[0])
        need("begin", hub)
        need(f"select 1 from public.workspaces where id = '{ws}' for update", hub)
        where = start(second, open_(ws, ann))
        need("rollback", hub)
        got = second.answer()
        check("opened by somebody who is not in the workspace: refused, and does not wait for it", (where, got) == ("idle", "ERROR 42501 you are not in this workspace"), (where, got))
        need(join(ws, bob))

        need("begin", first)
        pair = need(open_(ws, bob), first).split("|")[0]
        group = need(open_(ws, bob, cat), first).split("|")[0]
        where = start(hub, remove(ws, owner, bob))
        need("commit", first)
        got = hub.answer()
        check("removed while it is opened: waits, and then leaves it", (where, got) == ("Lock", "member"), (where, got))

        def state(ch):
            return need(f"""select (select people_key is not null from private.dms where channel_id = '{ch}'),
              (select string_agg(case user_id when '{ann}' then 'ann' when '{bob}' then 'bob' else 'cat' end || case when left_at is null then '' else ' left' end, ', ' order by 1)
                 from (select * from public.dm_members where channel_id = '{ch}' order by user_id) x),
              (select count(*) from public.channel_members where channel_id = '{ch}')""")

        def is_state(ch, key, left, n):
            k, who, members = state(ch).split("|")
            return (k, {w for w in who.split(", ") if w.endswith(" left")}, members) == (key, left, str(n))

        check("... two people keep theirs, three do not", is_state(pair, "t", {"bob left"}, 1) and is_state(group, "f", {"bob left"}, 2), (state(pair), state(group)))
        whole("... every conversation is whole")

        need("begin", hub)
        need("reset role", hub)
        need(join(ws, bob), hub)
        got = first.run(open_(ws, bob))
        check("opened while the other is coming back: not yet", got == NOT_HERE, got)
        need("commit", hub)
        got = first.run(open_(ws, bob))
        check("... and then it is the same one, with both in it", got == f"{pair}|false" and is_state(pair, "t", set(), 2) and is_state(group, "f", {"bob left"}, 2), (got, state(pair), state(group)))
        got = first.run(open_(ws, bob, cat)).split("|")
        check("... and the three get a new one", got[1:] == ["true"] and got[0] != group, got)
        need("set role service_role", hub)

        need("begin", hub)
        need(delete_account(bob), hub)
        where = start(first, open_(ws, bob))
        need("commit", hub)
        got = first.answer()
        check("opened while the other's account is deleted: waits, and there is nobody", (where, got) == ("Lock", NOT_HERE), (where, got))
        got = first.run(say(ws, pair, ann))
        check("... and nothing can be written to them any more", got.startswith("ERROR 42501"), got)
        gone.append(bob)
        need(f"delete from auth.users where id = '{bob}'")
        got = need(f"select (select string_agg(people_key, ' ') from private.dms where people_count > 2 and channel_id in (select channel_id from public.dm_members where user_id is null and workspace_id = '{ws}')), "
                   f"count(*), count(left_at), count(left_name) from public.dm_members where user_id is null and workspace_id = '{ws}'")
        check("... with the account the name goes, and nobody finds a group by its people", got == "|3|3|0", got)

        need("begin", first)
        pair = need(open_(ws, cat), first).split("|")[0]
        where = start(hub, delete_account(cat))
        need("commit", first)
        got = hub.answer()
        check("an account is deleted while one is opened with it: waits, and then leaves it", (where, got) == ("Lock", "1"), (where, got))
        gone.append(cat)
        need(f"delete from auth.users where id = '{cat}'")
        whole("... every conversation is whole")

        # Again and again, without an order.
        ann, bob = users(2)
        ws = workspace(owner, ann, bob)
        web(first, ann)
        web(second, bob)
        bad = []
        for i in range(25):
            need(f"delete from private.dms where workspace_id = '{ws}' and {i % 5} = 0")
            need(f"delete from public.channels where workspace_id = '{ws}' and kind = 'dm' and {i % 5} = 0")
            said = at_once([(first, open_(ws, bob)), (second, open_(ws, ann)), (hub, remove(ws, owner, bob))])
            left = need(WHOLE.format(ws=f"'{{{ws}}}'::uuid[]"))
            ok = said[2] == "member" and all(x.count("|") == 1 or x in (NOT_HERE, "ERROR 42501 you are not in this workspace") for x in said[:2])
            said += at_once([(first, open_(ws, bob)), (admin, join(ws, bob))])
            left += need(WHOLE.format(ws=f"'{{{ws}}}'::uuid[]"))
            if not ok or left or dms(ws) > 1 or said[4] or not (said[3].count("|") == 1 or said[3] == NOT_HERE):
                bad.append((said, left, dms(ws)))
        check("25 times at once: both open it, one is removed, and comes back: one conversation, and whole every time", not bad, bad[:2])

        # 3. ------------------------------------------------------------------------------------------
        owner, ann, bob, cat, dan = users(5)
        ws = workspace(owner, ann, bob, cat, dan)
        web(first, ann)
        web(second, bob)
        group = need(open_(ws, bob, cat, dan, owner), first).split("|")[0]
        # Neither the order of the people nor the order they were written in is the one of the ids.
        for n, who in enumerate((cat, owner, dan, ann, bob)):
            need(f"update public.dm_members set id = '00000000-0000-4000-8000-{os.getpid() % 10**7:07d}0000{n}' where channel_id = '{group}' and user_id = '{who}'")
        order = [cat, owner, dan, ann, bob]
        bad = []
        for n, who in enumerate(order):
            need("begin", hub)
            need("reset role", hub)
            need(f"select 1 from public.dm_members where channel_id = '{group}' and user_id = '{who}' for update", hub)
            where = start(first, say(ws, group, ann))
            # Who is left of them is locked by the message: those before in the order.
            free = set(need(f"select user_id from public.dm_members where channel_id = '{group}' for update skip locked").split())
            need("commit", hub)
            got = first.answer()
            if where != "Lock" or "ERROR" in got or free != set(order[n + 1:]):
                bad.append((n, where, got, sorted(order.index(x) for x in free)))
        check("a message takes the people of a conversation in the order of their ids", not bad, bad)
        need("set role service_role", hub)

        need("begin", first)
        m1 = need(say(ws, group, ann), first)
        where = start(second, say(ws, group, bob))
        need("commit", first)
        m2 = second.answer()
        check("two messages at once: the second waits, and both are there", where == "Lock" and "ERROR" not in m2, (where, m2))
        got = need(f"select count(*), count(*) filter (where last_message_at = (select max(created_at) from public.messages where channel_id = '{group}')) from public.dm_members where channel_id = '{group}'")
        check("... and the later one is the latest for everybody", got == "5|5", got)
        need("begin", first)
        need("begin", second)
        late = [need("select now()", s) for s in (first, second)]
        need(say(ws, group, bob), second)
        need("commit", second)
        need(say(ws, group, ann), first)  # its time is the one it began at, before the other
        need("commit", first)
        got = need(f"select count(distinct last_message_at), max(last_message_at) = '{max(late)}' from public.dm_members where channel_id = '{group}'")
        check("... also when the earlier one is written last", got == "1|t", (got, late))

        other = need(open_(ws, bob), first).split("|")[0]
        need("begin", first)
        need(f"select public.dm_seen('{group}', '{m1}')", first)
        need(f"select public.dm_hide('{other}')", first)
        where = start(second, f"select public.dm_seen('{group}', '{m1}'), public.dm_hide('{other}')")
        got = second.answer()
        check("two people read and put away the same conversations at once: nobody waits", where == "idle" and "ERROR" not in got, (where, got))
        where = start(second, say(ws, group, bob))
        need("commit", first)
        got = second.answer()
        check("a message waits for who is reading just now, and is there", where == "Lock" and "ERROR" not in got, (where, got))

        # The phone has read further than the computer, which says so a moment later.
        web(crowd[0], ann)
        need("begin", first)
        need(f"select public.dm_seen('{group}', '{m2}')", first)
        where = start(crowd[0], f"select public.dm_seen('{group}', '{m1}')")
        need("commit", first)
        got = crowd[0].answer(), need(f"select x.seen_at = m.created_at from public.dm_members x, public.messages m where x.channel_id = '{group}' and x.user_id = '{ann}' and m.id = '{m2}'")
        check("one person reads on two devices at once: the later message counts", where == "Lock" and got == ("", "t"), (where, got))

        # Somebody leaves while a message to them is not committed yet, and the other way round.
        need("begin", first)
        need(say(ws, other, ann), first)
        where = start(hub, remove(ws, owner, bob))
        need("commit", first)
        got = hub.answer()
        check("removed while a message to them is written: both go through", (where, got) == ("Lock", "member"), (where, got))
        latest = f"select last_message_at from public.dm_members where channel_id = '{group}' and user_id = '{cat}'"
        was = need(latest)
        need("begin", hub)
        need(remove(ws, owner, cat), hub)
        where = start(first, say(ws, group, ann))
        need("commit", hub)
        got = first.answer()
        check("a message written while somebody is removed: waits, and is none of theirs", where == "Lock" and "ERROR" not in got and need(latest) == was, (where, got, was))
        whole("... every conversation is whole")

        # The same two: one is removed while the other writes, and is back and writes too before that message is through.
        need(join(ws, bob))
        for n, who in enumerate((bob, ann)):
            need(f"update public.dm_members set id = '00000000-0000-4000-9000-{os.getpid() % 10**7:07d}0000{n}' where channel_id = '{other}' and user_id = '{who}'")
        stop1, stop2, back = crowd[:3]
        for s in crowd[:3]:
            need("reset role", s)
        need("begin", stop1)
        need(f"select 1 from auth.users where id = '{ann}' for update", stop1)
        went = [start(first, say(ws, other, ann))]  # it was allowed, and now waits for its sender's row
        need(remove(ws, owner, bob), hub)
        need("begin", stop2)
        need(f"select 1 from public.dm_members where channel_id = '{other}' and user_id = '{ann}' for update", stop2)
        need("commit", stop1)
        for _ in range(200):  # now for her row in the list
            if need(f"select {stop2.pid} = any (pg_blocking_pids({first.pid}))") == "t":
                break
            time.sleep(0.02)
        went.append(start(back, join(ws, bob)))
        if went[1] != "Lock":
            went.append(start(second, say(ws, other, bob)))
        need("commit", stop2)
        got = [first.answer(), back.answer(), second.answer() if len(went) > 2 else second.run(say(ws, other, bob))]
        check("one is removed, comes back and writes while the other writes: no deadlock, and both messages are there", "ERROR" not in "".join(got), (went, got))
        whole("... every conversation is whole")

        # 4. ------------------------------------------------------------------------------------------
        owner, ann, bob, cat, dan = users(5)
        ws = workspace(owner, ann, bob, cat, dan)
        for i, s in enumerate(crowd):
            web(s, (ann, bob, cat, dan)[i % 4])
            # Half of them find the rows another way, as with other statistics: what keeps the order must not be the plan.
            for sql in (("set enable_indexscan = off", "set enable_bitmapscan = off") if i % 8 < 4 else ("set enable_seqscan = off",)):
                need(sql, s)
        web(first, ann)
        web(second, bob)
        stay = {"the two": {ann, bob}, "the three": {ann, bob, cat}, "the five": {ann, bob, cat, dan, owner}, "two others": {bob, cat}, "the last two": {cat, dan}}
        chats = {name: need(open_(ws, *p), next(s for s in crowd if s.who in p)).split("|")[0] for name, p in stay.items()}
        for name in ("the three", "the five"):
            # The order of the ids is neither of those a plan gives.
            need(f"update public.dm_members x set id = gen_random_uuid() where channel_id = '{chats[name]}'")
        stop, said = time.time() + 8, []

        def page(s, seed):
            pick = random.Random(seed)
            mine = [c for n, c in chats.items() if s.who in stay[n]]
            last = {}
            while time.time() < stop:
                ch, what = pick.choice(mine), pick.random()
                if what < 0.6:
                    got = s.run(say(ws, ch, s.who))
                    last[ch] = got if "ERROR" not in got else last.get(ch)
                elif what < 0.8 and last.get(ch):
                    got = s.run(f"select public.dm_seen('{ch}', '{last[ch]}')")
                elif what < 0.9:
                    got = s.run(f"select public.dm_hide('{ch}')")
                else:
                    got = s.run(f"select jsonb_array_length(public.my_dms('{ws}')->'dms')")
                said.append((s.who, got))

        def coming_and_going():
            while time.time() < stop:
                said.append((owner, hub.run(remove(ws, owner, dan))))
                said.append((owner, admin.run(join(ws, dan))))

        threads = [threading.Thread(target=page, args=(s, i)) for i, s in enumerate(crowd)] + [threading.Thread(target=coming_and_going)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        locked = [x for _, x in said if "ERROR 40P01" in x or "ERROR 57014" in x]
        check(f"{len(said)} things at once: no deadlock", not locked and len(said) > 300, (len(said), locked[:2]))
        # Who is out at that moment is refused, and whoever writes to them alone.
        odd = [(who, x) for who, x in said if "ERROR" in x and not (who in (dan, cat) and x.startswith(("ERROR 42501", "ERROR P0002")))]
        check("... and nobody is refused who is in it", not odd, odd[:3])
        check("... most of it got through", sum("ERROR" not in x for _, x in said) > len(said) / 2, [x for _, x in said if "ERROR" in x][:3])
        whole("... every conversation is whole")
        got = need(f"""select count(*) from public.dm_members x where x.workspace_id = '{ws}' and x.left_at is null and x.user_id <> '{dan}'
          and x.last_message_at is distinct from (select max(m.created_at) from public.messages m where m.channel_id = x.channel_id)""")
        check("... the latest message is right for everybody", got == "0", got)
        got = need(f"select count(*) from public.dm_members x where x.workspace_id = '{ws}' and x.user_id <> '{dan}' and x.seen_at > x.last_message_at")
        check("... nobody has read further than the latest", got == "0", got)
        bad = []
        for s in crowd[:3]:
            shown = {d["channel_id"]: d for d in json.loads(need(f"select public.my_dms('{ws}')->'dms'", s))}
            for name, ch in chats.items():
                if s.who not in stay[name]:
                    continue
                want = need(f"""select least(count(*), 100) from public.messages m join public.dm_members x on x.channel_id = m.channel_id and x.user_id = '{s.who}'
                  where m.channel_id = '{ch}' and m.sender_user_id <> '{s.who}' and (x.seen_at is null or m.created_at > x.seen_at)""")
                newest = need(f"select id from public.messages where channel_id = '{ch}' order by created_at desc limit 1")
                need(f"select public.dm_seen('{ch}', '{newest}')", s)
                after = {d["channel_id"]: d["unread"] for d in json.loads(need(f"select public.my_dms('{ws}')->'dms'", s))}
                if ch not in shown or str(shown[ch]["unread"]) != want or after[ch] != 0:
                    bad.append((name, want, shown.get(ch), after.get(ch)))
        check("... what is new is counted right, and is nothing after the latest was read", not bad, bad[:2])
        for n in range(3):
            need(say(ws, chats["the two"], bob), second)
        got = json.loads(need(f"select public.my_dms('{ws}')->'dms'", first))
        check("... and three more are three", [d["unread"] for d in got if d["channel_id"] == chats["the two"]] == [3], got)
        for s in crowd:
            need("reset enable_indexscan", s), need("reset enable_bitmapscan", s), need("reset enable_seqscan", s)

        # 5. ------------------------------------------------------------------------------------------
        owner, ann, *more = users(9)
        ws = workspace(owner, ann, *more)
        for s in crowd[:6]:
            web(s, ann)
        web(first, ann)
        web(second, owner)
        sets = [[p for i, p in enumerate(more) if n >> i & 1] for n in range(1, 128)]  # 127 conversations that Ann can open
        random.shuffle(sets)
        for p in sets[:28]:
            need(open_(ws, *p), first)
        said = at_once([(s, open_(ws, *p)) for s, p in zip(crowd[:6], sets[28:])])
        ok, late = [x for x in said if x.endswith("|true")], [x for x in said if x.startswith("ERROR 54000 dm_rate: ")]
        n = need(f"select count(*) from private.dms where opened_by = '{ann}'")
        check("28 opened within the hour, and six more at once: two of them, the others are told so", (len(ok), len(late), n) == (2, 4, "30"), said)
        got = [first.run(open_(ws, *sets[0])), second.run(open_(ws, *sets[0]))]
        check("... one there is opens, and somebody else makes new ones", got[0].endswith("|false") and got[1].endswith("|true"), got)
        need(f"update private.dms set opened_at = now() - interval '61 minutes' where channel_id in (select channel_id from private.dms where opened_by = '{ann}' limit 1)")
        need("begin", first)
        got = need(open_(ws, *sets[40]), first)
        where = start(crowd[0], open_(ws, *sets[41]))
        need("commit", first)
        late = crowd[0].answer()
        check("an hour later one more; the next waits until that one is there, and is refused", got.endswith("|true") and where == "Lock" and late.startswith("ERROR 54000"), (got, where, late))
        whole("... every conversation is whole")

        # 6. ------------------------------------------------------------------------------------------
        owner, ann, bob, *more = users(7)
        shared = [workspace(owner, ann, bob, *more) for _ in range(2)]
        web(first, ann)
        web(second, bob)
        for w in shared:
            for n in range(12):
                need(open_(w, bob, *[p for i, p in enumerate(more) if n >> i & 1]), first)
        talks = need(f"select workspace_id || ' ' || channel_id from private.dms where workspace_id in ('{shared[0]}', '{shared[1]}')").splitlines()
        for who, s in ((ann, first), (bob, second)):
            for w, ch in random.sample([t.split() for t in talks], len(talks)):
                need(say(w, ch, who), s)
        for s in (first, second):
            need("reset role", s)
        said = at_once([(first, delete_account(ann)), (second, delete_account(bob))])
        check("two accounts that share 24 conversations leave at once: both through", said == ["2", "2"], said)
        gone += [ann, bob]
        # What one deletion holds the other must not want: each comes by the conversations in an order of its own. Bob's: the
        # ones Ann opened name her, and only she wants those.
        need("reset role", hub)
        need("begin", hub)
        need(f"select count(*) from (select 1 from private.dms where workspace_id in ('{shared[0]}', '{shared[1]}') and people_count > 2 for update) x", hub)
        need("begin", first)
        where = start(first, f"delete from auth.users where id = '{bob}'")
        need("rollback", hub)
        got = first.answer()
        need("rollback", first)
        need("set role service_role", hub)
        check("... deleting one of them waits for none of the conversations they had with others", (where, got) == ("idle in transaction", ""), (where, got))
        said = at_once([(first, f"delete from auth.users where id = '{ann}'"), (second, f"delete from auth.users where id = '{bob}'")])
        check("... and are deleted at once: both through", said == ["", ""], said)
        got = need(f"select count(*), count(left_at), count(left_name) from public.dm_members where user_id is null and workspace_id in ('{shared[0]}', '{shared[1]}')")
        check("... nothing of theirs is left in the 24", got == "48|48|0", got)
        whole("... every conversation is whole")

        # Each opened one of the groups they are both in. To delete an account changes what it opened, and then goes by what
        # it is in.
        ws, bad = shared[0], []
        for n in range(20):
            a, b = users(2)
            gone += [a, b]
            for who, s in ((a, first), (b, second)):
                need(join(ws, who))
                web(s, who)
            need(open_(ws, b), first)
            need(open_(ws, b, more[0]), first)
            need(open_(ws, a, more[1], more[2]), second)
            for s in (first, second):
                need("reset role", s)
            said = at_once([(first, delete_account(a)), (second, delete_account(b))])
            said += at_once([(first, f"delete from auth.users where id = '{a}'"), (second, f"delete from auth.users where id = '{b}'")])
            if said != ["1", "1", "", ""]:
                bad.append((n, said))
        check("20 times two accounts that share three conversations, each having opened one group: deleted at once, no deadlock", not bad, (len(bad), bad[:2]))
        whole("... every conversation is whole")

        # Three people, each two of them have a conversation, and each opened one. Who is deleted holds the one they opened
        # and comes to the one the next opened: round in a ring, if they wait for it.
        ring, bad = (first, second, crowd[0]), []
        for n in range(20):
            three = users(3)
            gone += three
            for who, s in zip(three, ring):
                need(join(ws, who))
                web(s, who)
            for i, s in enumerate(ring):
                need(open_(ws, three[(i + 1) % 3]), s)
            for s in ring:
                need("reset role", s)
            said = at_once([(s, delete_account(who)) for who, s in zip(three, ring)])
            said += at_once([(s, f"delete from auth.users where id = '{who}'") for who, s in zip(three, ring)])
            if said != ["1"] * 3 + [""] * 3:
                bad.append((n, said))
        check("20 times three accounts, each two with a conversation, opened in turn: deleted at once, no deadlock", not bad, (len(bad), bad[:2]))
        whole("... every conversation is whole")

        for i, s in enumerate(crowd[:4]):
            web(s, more[i])
        talk = need(open_(ws, *more), crowd[0]).split("|")[0]
        stop, said = threading.Event(), []

        def write(s):
            while not stop.is_set():
                said.append(s.run(say(ws, talk, s.who)))

        threads = [threading.Thread(target=write, args=(s,)) for s in crowd[:4]]
        for t in threads:
            t.start()
        while len(said) < 40:
            time.sleep(0.01)
        got = hub.run(f"select public.hub_delete_account('{owner}', '{{}}', (select array_agg(id) from public.workspaces where owner_id = '{owner}'))->'deleted_workspaces'")
        stop.set()
        for t in threads:
            t.join()
        gone.append(owner)
        # Refused once it is gone: by the row policy, or by what says that the channel is not there.
        odd = [x for x in said if "ERROR" in x and not x.startswith(("ERROR 42501", "ERROR 23503"))]
        check("the owner's account goes while four people write: no deadlock, and the workspace goes with all of it", ws in got and not odd and "ERROR" not in got, (got, odd[:2]))
        left = need(f"select (select count(*) from public.dm_members where workspace_id = '{ws}') + (select count(*) from private.dms where workspace_id = '{ws}') + (select count(*) from public.messages where workspace_id = '{ws}')")
        check("... nothing of it is left", left == "0", left)
    finally:
        for s in everyone:
            s.run("rollback")
        admin.run("update private.dm_settings set enabled = false, max_people = 2, workspaces = null")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
        admin.run("delete from private.account_deletions where user_id in (" + ", ".join(f"'{x}'::uuid" for x in gone or ["00000000-0000-0000-0000-000000000000"]) + ")")
    left = need(f"select (select count(*) from public.channels where kind = 'dm' and workspace_id in ({', '.join(f"'{w}'" for w in made)})) "
                f"|| ' ' || (select count(*) from auth.users where email like '{MAIL}%') || ' ' || (select enabled from private.dm_settings)")
    check("nothing of this is left, and direct messages are off", left == "0 0 false", left)
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
