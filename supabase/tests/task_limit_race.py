"""The last place on the task list, two at the same moment, on a scratch database:

  1. two people add a message, in one workspace and in two of the same owner: one gets the place
  2. a task_request with them: it is always sent, only one of the two is on the list; and several
     in one statement
  3. the same message twice; someone who takes the place and then doesn't
  4. a task ends while another is added
  5. who waits for the place holds nothing that the one before still needs, also when bots go on
     after a pause, a plan changes or the limits are switched on while a task_request is on its way
  6. everything at once, over two workspaces of one owner: no deadlock, never more than the limit;
     once more while plans change and the limits go on and off, and once while bots are paused and go on
  7. a workspace, a channel or an account is deleted, a bot revoked, as someone adds a task

Two sessions need committed rows, so this makes throwaway workspaces and deletes them at the
end, and switches the plan limits on for the whole database meanwhile. In 1 to 5 every step
waits until the other session is seen waiting for a lock, and the minute job that sweeps
tasks and bots is off: it is one more session that takes the same locks, at a moment of its
own. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/task_limit_race.py
"""
import json
import os
import random
import sys
import threading
import time

from member_removal_race import Session, check, results

MAIL = f"task-limit-race-{os.getpid()}-{int(time.time())}"
FULL = "ERROR 55000 task_limit: "


def main():
    admin, first, second, third, sweep = (Session() for _ in range(5))
    for s in (first, second):
        s.run("set role service_role")

    def waiting(s, by=None):
        for _ in range(200):
            if (by or admin).run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    def came_to_rest(s, what, by):
        """Its statement with `what` in it waits for a lock, or is done in an open transaction: which."""
        for _ in range(200):
            got = by.run(f"select coalesce(nullif(wait_event_type, 'Client'), state) from pg_stat_activity where pid = {s.pid} and query like '%{what}%'")
            if got in ("Lock", "idle in transaction"):
                return got
            time.sleep(0.05)
        return got

    def minute_job(on, by=admin):
        """private.plan_sweep for everyone, every minute. Off: also not one that is still at it. Its log
        soon says failed, "job canceled", while its session goes on to the end and has its locks until then."""
        job = "from cron.job j where j.jobname = 'botdle-task-sweep'"
        assert by.run(f"select count(cron.alter_job(j.jobid, active := {on})) {job}") == "1"
        for _ in range(0 if on else 200):
            if by.run(f"select exists (select 1 from cron.job_run_details d where d.jobid = j.jobid and d.status not in ('succeeded', 'failed')) "
                      f"or exists (select 1 from pg_stat_activity a where a.application_name = 'pg_cron' and a.query = j.command) {job}") == "f":
                return
            time.sleep(0.05)
        assert on, "the minute job does not end"

    def user():
        return admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                         "'authenticated' from (select gen_random_uuid() u) x returning id")

    def world(owner, name):
        ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('{name}', '{owner}') returning id")
        ch = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'general', '{owner}') returning id")
        bots = []
        for handle in ("one", "two"):
            token = admin.run(f"select public.hub_pair_token(public.hub_connect_create('{owner}', '{ws}', '{handle}', null, "
                              f"array['{ch}']::uuid[], '[]')->>'connect_code')->>'token'")
            bots.append((token, admin.run(f"select id from public.agents where workspace_id = '{ws}' and handle = '{handle}'")))
        admin.run(f"update public.agents set audience = 'members' where workspace_id = '{ws}'")
        return ws, ch, bots

    settings = admin.run("select enforce || ' ' || human_messages_per_minute || ' ' || bot_messages_per_hour from private.plan_settings").split()
    month = admin.run("select bot_messages_per_month from private.plans where id = 'free'")
    owned = admin.run("select coalesce(workspaces_owned::text, 'null') from private.plans where id = 'free'")
    try:
        minute_job(False)
        admin.run("update private.plan_settings set enforce = true, human_messages_per_minute = 100000, bot_messages_per_hour = 100000")
        admin.run("update private.plans set workspaces_owned = null where id = 'free'")  # one owner has several here
        owner, member, other = user(), user(), user()
        ws, ch, bots = world(owner, "Race")
        ws2, ch2, bots2 = world(owner, "Race two")
        wsx, chx, _ = world(other, "Not theirs")
        for w in (ws, ws2):
            admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{w}', '{member}', 'admin')")

        def say(at=(ws, ch), who=owner, text="look at this", kind="text"):
            return (f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                    f"values ('{at[0]}', '{at[1]}', 'human', '{who}', '{kind}', '{text}') returning id")

        def add(msg, who=owner, to=None):
            return f"select public.hub_task_add('{who}', '{msg}', null, null, {f"'{to}'" if to else 'null'})->>'duplicate'"

        def decide(t, what="done"):
            return f"select public.hub_task_decide('{owner}', '{t}', '{what}')->>'state'"

        def used(who=owner):
            return int(admin.run(f"select private.tasks_used('{who}')"))

        def left(n):
            """That many tasks of the owner, none given to a bot: the ids."""
            admin.run(f"delete from public.tasks where workspace_id in ('{ws}', '{ws2}')")
            for _ in range(n):
                assert admin.run(add(admin.run(say()))) == "false"
            return admin.run(f"select string_agg(id::text, ' ') from public.tasks where workspace_id = '{ws}'").split()

        def both(one, two, end="commit"):
            """`one` is not committed yet when `two` comes: did it wait, and what each got."""
            second.run("begin")
            r1 = second.run(one)
            first.send(two)
            waited = waiting(first)
            second.run(end)
            return waited, r1, first.answer()

        def listed(msg):
            return admin.run(f"select coalesce(m.task_listed::text, 'null') || ' ' || exists (select 1 from public.tasks t where t.source_message_id = m.id) "
                             f"|| ' ' || (select count(*) from public.delivery_events d where d.message_id = m.id) from public.messages m where m.id = '{msg}'")

        # 1.
        for what, at in (("one workspace", (ws, ch)), ("two workspaces of one owner", (ws2, ch2))):
            left(1)
            a, b = admin.run(say()), admin.run(say(at, member))
            got = both(add(a), add(b, member))
            check(f"two people, {what}: the first gets the last place", got[0] and got[1] == "false" and got[2].startswith(FULL) and used() == 2, got)
        left(1)
        a = admin.run(say())
        second.run("begin")
        second.run(add(a))
        got = first.run(add(admin.run(say((wsx, chx), other)), other))
        second.run("commit")
        check("another owner does not wait", got == "false", got)

        # 2.
        for what, at in (("one workspace", (ws, ch)), ("two workspaces of one owner", (ws2, ch2))):
            left(1)
            a = admin.run(say())
            waited, r1, m = both(add(a), say(at, member, "@one do it", "task_request"))
            check(f"a task_request, after a person, {what}: sent, wakes its bot, not on the list", waited and r1 == "false" and listed(m) == "false false 1"
                  and used() == 2, (waited, r1, m))
            left(1)
            a = admin.run(say(at, member))
            waited, m, r2 = both(say(text="@one do it", kind="task_request"), add(a, member))
            check(f"a person, after a task_request, {what}: that is on the list", waited and listed(m) == "null true 1" and r2.startswith(FULL)
                  and used() == 2, (waited, m, r2))
        left(1)
        waited, a, b = both(say(text="@one do it", kind="task_request"), say((ws2, ch2), member, "@one do it", "task_request"))
        check("two task_requests: both sent, the first is on the list", waited and listed(a) == "null true 1" and listed(b) == "false false 1", (waited, a, b))

        def batch(at, who, n=4):
            ids = admin.run(f"select string_agg(gen_random_uuid()::text, ' ') from generate_series(1, {n})").split()
            return ids, ("insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, type, body) values "
                         + ", ".join(f"('{i}', '{at[0]}', '{at[1]}', 'human', '{who}', 'task_request', '@one do it')" for i in ids))
        for what, at in (("one workspace", (ws, ch)), ("two workspaces of one owner", (ws2, ch2))):
            for free, first_ones in ((2, ["null true 1"] * 2 + ["false false 1"] * 2), (1, ["null true 1"] + ["false false 1"] * 3)):
                left(2 - free)
                (a, one), (b, two) = batch((ws, ch), owner), batch(at, member)
                got = both(one, two)
                check(f"four task_requests in one statement, and four of someone else, {what}, {free} free: all sent, the first {free} on the list",
                      got == (True, "", "") and [listed(x) for x in a] == first_ones and [listed(x) for x in b] == ["false false 1"] * 4 and used() == 2,
                      (got, [listed(x) for x in a + b], used()))

        # 3.
        left(1)
        a = admin.run(say())
        got = both(add(a), add(a, member))
        check("the same message: the second gets the task of the first, not that it is full", got == (True, "false", "true") and used() == 2, got)
        left(1)
        a, b = admin.run(say()), admin.run(say())
        got = both(add(a), add(b, member), "rollback")
        check("the first takes it back: the second has the place", got == (True, "false", "false") and used() == 2, got)

        # 4.
        t = left(2)
        b = admin.run(say())
        second.run("begin")
        r1 = second.run(decide(t[0]))
        r2 = first.run(add(b, member))
        second.run("commit")
        check("a task that is only just being ended still has its place, and nobody waits for it", r1 == "done" and r2.startswith(FULL), (r1, r2))
        r2 = first.run(add(b, member))
        check("... once it has ended there is room", r2 == "false" and used() == 2, r2)
        t = left(1)
        a, b = admin.run(say()), admin.run(say())
        second.run("begin")
        r1 = second.run(add(a))
        first.send(add(b, member))
        waited = waiting(first)
        r3 = admin.run(decide(t[0]))
        second.run("commit")
        r2 = first.answer()
        check("one ends while the second waits: it sees the room", waited and (r1, r2, r3) == ("false", "false", "done") and used() == 2, (waited, r1, r2, r3))

        # The id a browser sends is not the message's: it says nothing about a task that is there.
        left(0)
        given = admin.run(say(text="@one do it", kind="task_request"))
        a = admin.run(say())
        first.run(f"select set_config('request.jwt.claims', '{{\"sub\": \"{owner}\", \"role\": \"authenticated\"}}', false)")
        first.run("set role authenticated")
        waited, r1, m = both(add(a), "insert into public.messages (id, workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                             f"values ('{given}', '{ws}', '{ch}', 'human', '{owner}', 'task_request', 'one more') returning id")
        first.run("select set_config('request.jwt.claims', '', false)")
        first.run("set role service_role")
        check("a browser's task_request waits for the place as well, whatever id it sends", waited and r1 == "false" and m not in ("", given)
              and listed(m) == "false false 0" and used() == 2, (waited, r1, m, used()))

        # 5. The one that adds a task goes on to wake its bot, with a message of that person.
        full = f"select private.tasks_full('{owner}', 2)"
        for what, sql in (("a person", say(text="@one do it", kind="task_request")),
                          ("a bot", f"select public.hub_send_message('{bots[1][0]}', '{ch}', '@one do it', null, null, 'task_request')->>'message_id'")):
            left(1)
            a = admin.run(say())
            admin.run("begin")
            admin.run(full)
            first.send(sql)
            waited = waiting(first)
            r1 = admin.run(add(a, to=bots[0][1]))
            admin.run("commit")
            m = first.answer()
            check(f"a task_request of {what} waits before it holds the bot: adding a task and giving it to that bot goes through",
                  waited and r1 == "false" and listed(m) == "false false 1", (waited, r1, m))
        # Two bots go on after a pause, one row after the other in the order of their ids, while the first
        # is given work and the second sends a task_request. The second waits for the owner's place, and
        # holds nothing the other two need.
        (_, gets), (sends, sender) = sorted(bots, key=lambda b: b[1])
        handle = admin.run(f"select handle from public.agents where id = '{gets}'")
        for what in ("a task_request", "adding a task"):
            left(1)
            a = admin.run(say())
            admin.run(f"update public.agents set plan_pause = 'connections' where id in ('{gets}', '{sender}')")
            admin.run("begin")
            admin.run(full)
            second.send(say(text=f"@{handle} do it", kind="task_request") if what == "a task_request" else add(a, to=gets))
            waited = waiting(second, third)
            first.send(f"select public.hub_send_message('{sends}', '{ch}', 'on it', null, null, 'task_request')->>'message_id'")
            waited = waited and waiting(first, third)
            sweep.run("begin")
            sweep.send(f"select private.plan_sweep('{owner}')")
            free = came_to_rest(sweep, "plan_sweep", third)
            admin.run("commit")
            r3 = sweep.answer()
            met = waiting(second)
            sweep.run("commit")
            r1, m = second.answer(), first.answer()
            check(f"bots go on after a pause while one is given work ({what}) and one sends a task_request: all three go through",
                  waited and free == "idle in transaction" and met and not any(x.startswith("ERROR") for x in (r1, m, r3))
                  and listed(m) == "false false 0" and used() == 2, (waited, free, met, r1, m, r3))
        # The message that uses up the month ends what waits for the owner's bots. One of them is answering.
        left(1)
        m = admin.run(say(text="@one hello"))
        event = admin.run(f"select id from public.delivery_events where message_id = '{m}'")
        spent = admin.run(f"select coalesce(sum(messages), 0) from private.bot_message_usage where user_id = '{owner}'")
        admin.run(f"update private.plans set bot_messages_per_month = {int(spent) + 1} where id = 'free'")
        second.run("begin")
        second.run(f"select 1 from public.delivery_events where id = {event} for update")  # as hub_send_message begins
        first.run("begin")
        first.run("set local lock_timeout = '5s'")
        r1 = first.run(f"select public.hub_send_message('{bots[1][0]}', '{ch}', '@one do it', null, null, 'task_request')->>'task_listed' is null")
        second.send(add(admin.run(say()), member))
        waited = waiting(second)
        first.run("commit")
        r2 = second.answer()
        second.run("commit")
        check("the message that uses up the month does not wait for an event in use", r1 == "t" and waited and r2.startswith(FULL), (r1, waited, r2))
        admin.run("select private.plan_sweep()")
        state = admin.run(f"select state from public.delivery_events where id = {event}")
        check("... which is ended a minute later", state == "failed", state)
        admin.run(f"update private.plans set bot_messages_per_month = {month} where id = 'free'")
        admin.run("select private.plan_sweep()")

        # A plan with a limit, or the switch, comes while a task_request is on its way: it began without
        # a limit, and has locks by now that go after the owner's place.
        def under_way(hold, before, change, request, wants):
            left(2)
            old = admin.run(say())
            admin.run(before)
            third.run("begin")
            third.run(hold)
            first.send(request)
            on_its_way = waiting(first)
            admin.run(change)
            second.run("begin")
            second.run("reset role")
            r1 = second.run(full)  # has the owner's place
            second.send(wants(old))
            waited = waiting(second)
            third.run("commit")
            m, r2 = first.answer(), second.answer()
            second.run("commit")
            second.run("set role service_role")
            return on_its_way and waited and r1 == "t" and not r2.startswith("ERROR") and not m.startswith("ERROR") and listed(m)[-7:], (on_its_way, waited, r1, m, r2)
        rate = f"select pg_advisory_xact_lock(hashtext('botdle.human_rate.{owner}'))"
        got = under_way(rate, f"insert into private.account_plans (user_id, plan_id) values ('{owner}', 'pro')", f"delete from private.account_plans where user_id = '{owner}'",
                        say(text="@one do it", kind="task_request"), lambda old: say(text="hello"))
        check("back on a plan with a limit while a task_request is on its way: it is sent and on the list, and nobody gets an error", got[0] == " true 1", got)
        # It has the first bot, and waits for the second.
        by_id = sorted(bots, key=lambda b: b[1])
        got = under_way(f"select 1 from public.connectors where agent_id = '{by_id[1][1]}' for update", "update private.plan_settings set enforce = false",
                        "update private.plan_settings set enforce = true", say(text="@one and @two do it", kind="task_request"),
                        lambda old: f"select 1 from public.connectors where agent_id = '{by_id[0][1]}' for update")
        check("the limits are switched on while a task_request is on its way: the same", got[0] == " true 2", got)

        # 6. From here on nothing has a fixed order, and the minute job may come whenever it does.
        minute_job(True)
        left(0)
        bad, most, lock, stop = [], [0], threading.Lock(), threading.Event()
        rnd = random.Random(7)
        plan = [[rnd.random() for _ in range(4)] for _ in range(6 * 60)]

        def work(k, to=("@two do it", "@one do it")):
            s = Session()
            s.run("set role service_role")
            for a, b, c, d in plan[k::6]:
                w, at, bs = ((ws, ch, bots), (ws2, ch2, bots2))[int(b * 2)]
                who, (token, bot) = (owner, member)[int(c * 2)], bs[int(d * 2)]
                handle = ("one", "two")[int(d * 2)]
                if a < 0.25:
                    r = s.run(add(s.run(say((w, at), who)), who, bot if c < 0.7 else None))
                elif a < 0.45:
                    r = s.run(say((w, at), who, f"@{handle} do it", "task_request"))
                elif a < 0.6:  # a bot hands on what it was given
                    e = s.run(f"select id from public.delivery_events where agent_id = '{bot}' and state = 'dispatched' order by id desc limit 1")
                    r = s.run(f"select public.hub_send_message('{token}', '{at}', '{to[int(d * 2)]}', null, {e or 'null'}, 'task_request')->>'message_id'")
                elif a < 0.75:  # what was left out, while its bot may be at it
                    m = s.run(f"select id from public.messages where workspace_id = '{w}' and task_listed is false order by created_at desc limit 1")
                    r = s.run(add(m, who)) if m else ""
                elif a < 0.8:
                    r = s.run("select public.hub_task_sweep()")
                else:
                    t = s.run(f"select id from public.tasks where workspace_id = '{w}' and state <> 'done' order by state_at limit 1")
                    r = s.run(decide(t)) if t else ""
                if r.startswith("ERROR") and not r.startswith((FULL, "ERROR 55000 hop_limit", "ERROR 55000 task_taken")):
                    with lock:
                        bad.append((round(a, 2), r))

        def watch():
            s = Session()
            while not stop.is_set():
                most[0] = max(most[0], int(s.run(f"select private.tasks_used('{owner}')")))
        threads, eye = [threading.Thread(target=work, args=(k,)) for k in range(6)], threading.Thread(target=watch)
        eye.start()
        for x in threads:
            x.start()
        for x in threads:
            x.join()
        stop.set()
        eye.join()
        out = admin.run(f"select count(*) filter (where task_listed is false) || ' ' || count(*) from public.messages where workspace_id in ('{ws}', '{ws2}') and type = 'task_request'")
        check("six at once, 360 things: nobody gets an error", not bad, (len(bad), bad[:3]))
        check("... and the owner never has more than two", most[0] == 2, most[0])
        check("... some were on the list and some not", 0 < int(out.split()[0]) < int(out.split()[1]), out)
        odd = admin.run(f"select count(*) from public.messages m where m.workspace_id in ('{ws}', '{ws2}') and m.type = 'task_request' and m.task_listed is not null "
                        "and m.task_listed <> exists (select 1 from public.tasks t where t.source_message_id = m.id)")
        check("... and every mark is true", odd == "0", odd)
        left(0)
        bad.clear()
        stop.clear()

        def switch():
            s, n = Session(), 0
            while not stop.is_set():
                n += 1
                r = s.run((f"insert into private.account_plans (user_id, plan_id) values ('{owner}', 'pro')", "update private.plan_settings set enforce = false",
                           f"delete from private.account_plans where user_id = '{owner}'", "update private.plan_settings set enforce = true")[n % 4])
                if r.startswith("ERROR"):
                    with lock:
                        bad.append(("switch", r))
                time.sleep(0.003)
            turns.append(n)
        turns, threads, eye = [], [threading.Thread(target=work, args=(k,)) for k in range(6)], threading.Thread(target=switch)
        eye.start()
        for x in threads:
            x.start()
        for x in threads:
            x.join()
        stop.set()
        eye.join()
        admin.run(f"delete from private.account_plans where user_id = '{owner}'")
        admin.run("update private.plan_settings set enforce = true")
        check("once more, while the plan changes and the limits go on and off: nobody gets an error", not bad and turns[0] > 20, (turns, len(bad), bad[:3]))

        # Bots are paused and go on. Every message of a bot in this channel takes its budget as well. The
        # bots' task_requests wake nobody here: this is about who waits for the owner's place, not about
        # one bot waking another.
        left(0)
        bad.clear()
        stop.clear()
        admin.run(f"update public.channels set daily_message_budget = 100000 where id = '{ch}'")

        def pause():
            s, n = Session(), 0
            while not stop.is_set():
                n += 1
                for _, bot in bots + bots2:
                    s.run(f"update public.agents set plan_pause = 'connections' where id = '{bot}'")
                r = s.run(f"select private.plan_sweep('{owner}')")
                if r.startswith("ERROR"):
                    with lock:
                        bad.append(("sweep", r))
            turns.append(n)
        turns, threads, eye = [], [threading.Thread(target=work, args=(k, ("on it", "on it"))) for k in range(6)], threading.Thread(target=pause)
        eye.start()
        for x in threads:
            x.start()
        for x in threads:
            x.join()
        stop.set()
        eye.join()
        check("once more, while bots are paused and go on: nobody gets an error, never more than two", not bad and turns[0] > 5 and used() <= 2,
              (turns, len(bad), bad[:3], used()))

        # 7.
        for what in ("channel", "bot", "account"):
            wrong = []
            for n in range(10):
                boss = user() if what == "account" else owner
                w, at, bs = world(boss, f"Goes {n}")
                if what == "channel":  # the first one of a workspace stays
                    at = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{w}', 'side', '{boss}') returning id")
                    admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) values ('{w}', '{at}', 'agent', '{bs[0][1]}', 'post')")
                m, old = admin.run(say((w, at), boss)), None
                admin.run(f"delete from public.tasks where workspace_id in ('{ws}', '{ws2}')")
                gone = {"channel": f"select public.hub_delete_channel('{boss}', '{at}', 'side')->>'deleted'",
                        "bot": f"select private.revoke_connector('{boss}', (select id from public.connectors where agent_id = '{bs[0][1]}'), 'x', true)->>'connector_id' is not null",
                        "account": f"select public.hub_delete_account('{boss}', array['{w}']::uuid[])->>'user_id' is not null"}[what]
                use = add(m, boss, bs[0][1]) if n % 2 else say((w, at), boss, "@one do it", "task_request")
                got = {}

                def go(s, sql, wait, k):
                    time.sleep(wait)
                    got[k] = s.run(sql)
                pair = [threading.Thread(target=go, args=x) for x in ((admin, gone, (n % 5) * 0.002, "gone"), (first, use, (4 - n % 5) * 0.002, "use"))]
                for x in pair:
                    x.start()
                for x in pair:
                    x.join()
                late = got["use"].startswith(("ERROR 55000", "ERROR P0002", "ERROR 23503"))
                if got["gone"].startswith("ERROR") or (got["use"].startswith("ERROR") and not late):
                    wrong.append(got)
                if what != "account":
                    admin.run(f"delete from public.workspaces where id = '{w}'")
            check(f"{what} goes as someone adds a task: both go through", not wrong, (len(wrong), wrong[:2]))
    finally:
        # Whatever of this fails, the rest is done all the same, each in a session of its own: those of the
        # test may have ended, or still wait for a lock that another one has. So none of them is waited for.
        failed = []

        def also(step, *args):
            try:
                got = step(*args)
                if str(got).startswith("ERROR"):
                    failed.append(got)
            except Exception as e:
                failed.append(repr(e))
        for s in (second, first, third, sweep, admin):
            also(s.send, "rollback")
        also(lambda: minute_job(True, Session()))
        for sql in (f"update private.plans set bot_messages_per_month = {month}, workspaces_owned = {owned} where id = 'free'",
                    f"update private.plan_settings set enforce = {settings[0]}, human_messages_per_minute = {settings[1]}, bot_messages_per_hour = {settings[2]}",
                    f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')",
                    f"delete from auth.users where email like '{MAIL}%'"):
            also(lambda: Session().run(sql))
        if failed:
            raise RuntimeError(f"not all was cleaned up: {failed}")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
