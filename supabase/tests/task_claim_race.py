"""The same task, several at the same moment, on a scratch database:

  1. ten bots take it: exactly one has it, the others are told who
  2. a bot takes it while a person gives it to another, in both orders
  3. a bot says it is done, or answers, while a person gives it to another, in both orders
     ... and a person ends it while its bot comes for the message or answers it
  4. it runs out while its bot reports progress, in both orders
  5. two people add the same message
  6. everything at once, on a few tasks: no deadlock, and every task as the rules have it
  7. a bot is revoked, a member removed, an account or channel deleted, a channel paused or
     archived, a hair before or after someone uses the bot's task: no deadlock, both are done

Two sessions need committed rows, so this makes a throwaway workspace and deletes it
at the end. In 2 to 5 every step waits until the other session is seen waiting for a
lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/task_claim_race.py
"""
import json
import os
import random
import sys
import threading
import time

from member_removal_race import Session, check, results

MAIL = f"task-race-{os.getpid()}-{int(time.time())}"
BOTS = 10


def main():
    admin, first, second = (Session() for _ in range(3))
    for s in (first, second):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    try:
        owner, member = admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                                  "'authenticated' from (select gen_random_uuid() u from generate_series(1, 2)) x returning id").split()
        ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('Race', '{owner}') returning id")
        admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{member}', 'admin')")
        ch = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'general', '{owner}') returning id")
        bot, token = [], []
        for i in range(BOTS):
            token.append(admin.run(f"select public.hub_pair_token(public.hub_connect_create('{owner}', '{ws}', 'b{i}', null, "
                                   f"array['{ch}']::uuid[], '[]')->>'connect_code')->>'token'"))
            bot.append(admin.run(f"select id from public.agents where workspace_id = '{ws}' and handle = 'b{i}'"))
        admin.run(f"update public.agents set audience = 'members' where workspace_id = '{ws}'")

        def say(text="look at this", kind="text"):
            return admin.run("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                             f"values ('{ws}', '{ch}', 'human', '{owner}', '{kind}', '{text}') returning id")

        def add(msg, who=owner, to=None):
            return f"select public.hub_task_add('{who}', '{msg}', null, null, {f"'{to}'" if to else 'null'}, null)"

        def new(to=None):
            return json.loads(admin.run(add(say(), to=to)))["task_id"]

        def claim(t, i):
            return f"select public.hub_task_claim('{token[i]}', '{t}')->>'agent_handle'"

        def report(t, i, state, text="x", on=None):
            return f"select public.hub_task_report('{token[i]}', '{t}', '{state}', '{text}', {f"'{on}'" if on else 'null'})->>'state'"

        def give(t, i):
            return f"select public.hub_task_give('{owner}', '{t}', '{bot[i]}', null, null)->>'agent_handle'"

        def answer(t, i, kind="text"):
            return (f"select public.hub_send_message('{token[i]}', null, 'here', null, (select e.id from public.delivery_events e "
                    f"where e.agent_id = '{bot[i]}' and e.message_id = (select message_id from public.tasks where id = '{t}')), '{kind}')->>'duplicate'")

        def task(t):
            return json.loads(admin.run(f"select to_jsonb(x) from public.tasks x where id = '{t}'"))

        def kinds(t):
            return admin.run(f"select string_agg(kind, ' ' order by id) from public.task_events where task_id = '{t}'")

        def both(one, two):
            """`one` is not committed yet when `two` comes: did it wait, and what each got."""
            second.run("begin")
            r1 = second.run(one)
            first.send(two)
            waited = waiting(first)
            second.run("commit")
            return waited, r1, first.answer()

        # 1. All ten wait for the same row, then go at once.
        sessions = [Session() for _ in range(BOTS)]
        for s in sessions:
            s.run("set role service_role")
        t = new()
        admin.run("begin")
        admin.run(f"select 1 from public.tasks where id = '{t}' for update")
        for i, s in enumerate(sessions):
            s.send(claim(t, i))
        ok = all(waiting(s) for s in sessions)
        admin.run("commit")
        got = [s.answer() for s in sessions]
        won = [i for i, r in enumerate(got) if r == f"b{i}"]
        check("ten bots at once: exactly one has it", ok and len(won) == 1 and task(t)["agent_id"] == bot[won[0]], got)
        check("... the others are told that it is taken and by whom",
              won and all(r.startswith(f"ERROR 55000 task_taken: @b{won[0]} ") for i, r in enumerate(got) if i != won[0]), got)
        check("... and it is recorded once", kinds(t) == "added claimed", kinds(t))

        # 2.
        t = new()
        waited, r1, r2 = both(claim(t, 0), give(t, 1))
        check("given while a bot takes it: the person's word counts", waited and (r1, r2) == ("b0", "b1") and task(t)["agent_id"] == bot[1], (waited, r1, r2))
        t = new()
        waited, r1, r2 = both(give(t, 1), claim(t, 0))
        check("taken while a person gives it: too late", waited and r1 == "b1" and r2.startswith("ERROR 55000 task_taken: @b1 ")
              and task(t)["agent_id"] == bot[1], (waited, r1, r2))

        # 3.
        for what, said in (("says it is done", report), ("answers", answer)):
            args = ("review",) if said is report else ("task_result",)
            t = new(bot[0])
            waited, r1, r2 = both(said(t, 0, *args), give(t, 1))
            now = task(t)
            check(f"a bot {what}, then it is given to another: the other has it", waited and "ERROR" not in r1 and r2 == "b1"
                  and now["state"] == "doing" and now["agent_id"] == bot[1], (waited, r1, r2))
            t = new(bot[0])
            before = admin.run(answer(t, 0, "status")) if said is answer else ""
            sql = said(t, 0, *args)
            if said is answer:  # the event of the message it had, looked up before the change
                event = admin.run(f"select e.id from public.delivery_events e where e.agent_id = '{bot[0]}' and e.message_id = '{task(t)['message_id']}'")
                sql = f"select public.hub_send_message('{token[0]}', null, 'here', null, {event}, 'task_result')->>'duplicate'"
            waited, r1, r2 = both(give(t, 1), sql)
            now = task(t)
            check(f"given to another, then the first {what}: it stays with the other", waited and r1 == "b1" and now["state"] == "doing"
                  and now["agent_id"] == bot[1] and (said is answer or r2.startswith("ERROR 42501 task_not_yours:")), (waited, before, r1, r2, now["state"]))

        # ... A person ends it while its bot comes for the message, or answers it.
        def event(t):
            return admin.run(f"select id from public.delivery_events where agent_id = '{bot[0]}' and message_id = '{task(t)['message_id']}'")

        def done(t):
            return f"select public.hub_task_decide('{owner}', '{t}', 'done', null)->>'state'"

        def reply(t):
            return f"select public.hub_send_message('{token[0]}', null, 'here', null, {event(t)}, 'task_result')->>'duplicate'"

        poll = f"select count(*) from jsonb_array_elements(public.hub_poll('{token[0]}', 0, 50, true)->'events')"
        t = new(bot[0])
        first.run(poll)
        ack = f"select public.hub_ack('{token[0]}', array[{event(t)}]::bigint[])->'results'->0->>'result'"
        waited, r1, r2 = both(done(t), ack)
        check("ended, then the bot says it received it: told that it is over", waited and (r1, r2) == ("done", "already_replied"), (waited, r1, r2))
        t = new(bot[0])
        second.run("begin")
        r1 = second.run(done(t))
        r2 = first.run(poll)
        second.run("commit")
        r3 = first.run(poll)
        check("the bot comes while it is being ended: it does not wait, and does not get it", (r1, r2, r3) == ("done", "0", "0"), (r1, r2, r3))
        t = new(bot[0])
        waited, r1, r2 = both(poll, done(t))
        state = admin.run(f"select state from public.delivery_events where id = {event(t)}")
        check("it comes a hair before: it is over all the same", waited and (r1, r2, state) == ("1", "done", "replied"), (waited, r1, r2, state))
        for early, order in ((True, "answers, then it is ended"), (False, "answers after it is ended")):
            t = new(bot[0])
            waited, r1, r2 = both(*((reply(t), done(t)) if early else (done(t), reply(t))))
            said = admin.run(f"select count(*) from public.messages where reply_to_id = '{task(t)['message_id']}'")
            check(f"the bot {order}: the answer is there, the task is done", waited and "ERROR" not in r1 + r2
                  and task(t)["state"] == "done" and said == "1", (waited, r1, r2, said))

        # 4.
        def run_out(t):
            return f"update public.tasks set claimed_until = now() - interval '1 second' where id = '{t}'"

        sweep = "select private.tasks_sweep()"
        t = new()
        admin.run(claim(t, 0))
        # Overdue only once it is in use: the every-minute job can't come between.
        admin.run(f"update public.tasks set claimed_until = clock_timestamp() + interval '1 second' where id = '{t}'")
        second.run("begin")
        second.run(report(t, 0, "progress"))
        admin.run(f"select pg_sleep(extract(epoch from claimed_until - clock_timestamp()) + 0.01) from public.tasks where id = '{t}'")
        first.run("set lock_timeout = '2s'")
        r = first.run(sweep)
        first.run("reset lock_timeout")
        second.run("commit")
        first.run(sweep)
        check("progress as it runs out: the sweep does not wait, and the bot keeps it", not r.startswith("ERROR") and task(t)["state"] == "doing"
              and kinds(t) == "added claimed progress", (r, kinds(t)))
        t = new()
        admin.run(claim(t, 0))
        second.run("begin")
        second.run(run_out(t))
        second.run(sweep)
        first.send(report(t, 0, "progress"))
        waited = waiting(first)
        second.run("commit")
        r = first.answer()
        check("it ran out, then progress: refused, it is open", waited and r.startswith("ERROR 42501 task_not_yours:") and task(t)["state"] == "open"
              and kinds(t) == "added claimed expired", (waited, r, kinds(t)))

        # 5.
        msg = say()
        waited, r1, r2 = both(add(msg), add(msg, member, bot[0]))
        r1, r2 = json.loads(r1), json.loads(r2)
        check("two people add one message: one task, and the second is told", waited and r1["task_id"] == r2["task_id"]
              and (r1["duplicate"], r2["duplicate"]) == (False, True) and r2["state"] == "open"
              and admin.run(f"select count(*) from public.tasks where source_message_id = '{msg}'") == "1", (waited, r1, r2))

        # 6. What the api answers with a 4xx is fine; a deadlock (40P01) or a broken check is not.
        tasks = [new() for _ in range(4)]
        unknown, counts, lock = [], {}, threading.Lock()

        def anything(s, seed):
            rnd = random.Random(seed)
            for _ in range(100):
                t, j = rnd.choice(tasks), rnd.randrange(BOTS)
                # Mostly the bot that has it, or had it a moment ago.
                has = s.run(f"select agent_id from public.tasks where id = '{t}'")
                i = bot.index(has) if has in bot and rnd.random() < 0.9 else rnd.randrange(BOTS)
                # One in eight: what stops most of the others for a while.
                name, sql = rnd.choice((
                    ("claim", claim(t, j)), ("claim", claim(t, j)), ("give", give(t, j)), ("progress", report(t, i, "progress")),
                    ("blocked", report(t, i, "blocked", "why", f"b{(i + 1) % BOTS}")),
                    ("blocked", report(t, i, "blocked", "why", f"b{(i + 1) % BOTS}")),
                    ("review", report(t, i, "review")),
                    ("answer", answer(t, i)), ("result", answer(t, i, "task_result")),
                    ("answer to a bot", answer(t, i).replace("'here'", f"'@b{j} here'")),
                    ("return", f"select public.hub_task_decide('{owner}', '{t}', 'return', 'again')->>'state'"),
                    ("edit", f"select public.hub_task_edit('{member}', '{t}', 'title {rnd.random()}')->>'title'"),
                    ("reassign", f"select public.hub_reassign_task('{owner}', (select assignment_id from public.tasks where id = '{t}'), '{bot[j]}', null)"),
                    ("reassign", f"select public.hub_reassign_task('{owner}', (select assignment_id from public.tasks where id = '{t}'), '{bot[j]}', null)"),
                    ("reassign", f"select public.hub_reassign_task('{owner}', (select assignment_id from public.tasks where id = '{t}'), '{bot[j]}', null)"),
                    ("new", f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                            f"values ('{ws}', '{ch}', 'human', '{owner}', 'task_request', '@b{i} @b{j} go')"),
                    ("sweep", "select public.hub_task_sweep()"),
                ) if rnd.random() < 0.875 else (
                    ("done", f"select public.hub_task_decide('{owner}', '{t}', 'done', null)->>'state'"),
                    ("pause", f"update public.channels set paused_at = now() where id = '{ch}'"),
                    ("leave", f"delete from public.channel_members where channel_id = '{ch}' and agent_id = '{bot[i]}'"),
                ))
                r = s.run(sql)
                if name == "pause":
                    s.run(f"update public.channels set paused_at = null where id = '{ch}'")
                elif name == "leave":
                    s.run(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values ('{ws}', '{ch}', 'agent', '{bot[i]}') on conflict do nothing")
                with lock:
                    good = not r.startswith("ERROR")
                    counts[name] = counts.get(name, 0) + good
                    if not good and r.split()[1] not in ("55000", "42501", "P0002", "22023", "28000"):
                        unknown.append((name, r))

        for s in sessions:
            s.run("reset role")
        threads = [threading.Thread(target=anything, args=(s, n)) for n, s in enumerate(sessions)]
        for x in threads:
            x.start()
        for x in threads:
            x.join()
        check("1000 changes at once: no deadlock, nothing unexpected", not unknown, unknown[:5])
        moved = sum(n for name, n in counts.items() if name not in ("edit", "new", "sweep", "pause", "leave"))
        check("... and they were not just refused", moved > 50, counts)
        admin.run(f"update public.channels set paused_at = null where id = '{ch}'")
        admin.run("select public.hub_task_sweep()")
        bad = admin.run(f"""select string_agg(t.id || ' ' || t.state, ', ') from public.tasks t
            left join public.task_assignments a on a.id = t.assignment_id
            where t.channel_id = '{ch}' and (
              t.state is distinct from (select e.to_state from public.task_events e where e.task_id = t.id order by e.id desc limit 1)
              or (t.state in ('doing', 'blocked') and (private.task_bot_gone(t.agent_id, t.channel_id) is not null
                                                       or (a.id is not null and a.agent_id <> t.agent_id))))""")
        check("... every task is where its record says, with a bot that is there", bad == "", bad)
        bad = admin.run(f"""select count(*) from (select e.from_state, lag(e.to_state) over (partition by e.task_id order by e.id) as was
            from public.task_events e join public.tasks t on t.id = e.task_id where t.channel_id = '{ch}') x where from_state is distinct from was""")
        check("... and each record begins where the one before ended", bad == "0", bad)

        # 7. Real calls, up to 10 ms apart: what each locks, and when, is its own affair.
        def round_(leave, use, seed):
            """A bot that `member` connected, with a task it was given and one that is open."""
            rnd = random.Random(seed)
            who = admin.run("insert into auth.users (id, email, aud, role) select u, "
                            f"'{MAIL}-' || u || '@example.test', 'authenticated', 'authenticated' from gen_random_uuid() u returning id")
            admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{who}', 'admin')")
            name = f"r{who[:8]}"
            at = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', '{name}', '{owner}') returning id")
            key = admin.run(f"select public.hub_pair_token(public.hub_connect_create('{who}', '{ws}', '{name}', null, "
                            f"array['{at}']::uuid[], '[]')->>'connect_code')->>'token'")
            it, conn = admin.run(f"select agent_id || ' ' || id from public.connectors where paired_by = '{who}'").split()
            admin.run(f"update public.agents set audience = 'members' where id = '{it}'")
            # Its token was last used a while ago: every call of the bot writes that down first.
            old = f"update public.connector_credentials set last_used_at = now() - interval '5 minutes' where connector_id = '{conn}'"
            def one(to):
                msg = admin.run("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                                f"values ('{ws}', '{at}', 'human', '{owner}', 'text', 'x') returning id")
                return json.loads(admin.run(add(msg, to=to)))
            has, open_ = one(it), one(None)
            event = admin.run(f"select id from public.delivery_events where message_id = '{has['message_id']}'")
            if use == "return":
                admin.run(f"select public.hub_send_message('{key}', null, 'here', null, {event}, 'text')")
                again = one(it)  # something it has not answered
                assert again["state"] == "doing"
            admin.run(old)
            leaving = {
                "revoke": f"select public.hub_revoke_connector('{owner}', '{conn}', 'x')->>'connector_id'",
                "remove member": f"select public.hub_remove_member('{owner}', '{ws}', '{who}')->>'user_id'",
                "delete account": f"select public.hub_delete_account('{who}')->>'user_id'",
                "delete channel": f"select public.hub_delete_channel('{owner}', '{at}', '{name}')->>'channel_id'",
                "pause": f"update public.channels set paused_at = now() where id = '{at}' returning id",
                "archive": f"select public.hub_archive_channel('{owner}', '{at}', true)",
                "leave": f"delete from public.channel_members where channel_id = '{at}' and agent_id = '{it}' returning agent_id",
            }[leave]
            using = {
                "done": f"select public.hub_task_decide('{owner}', '{has['task_id']}', 'done', null)->>'state'",
                "return": f"select public.hub_task_decide('{owner}', '{has['task_id']}', 'return', 'again')->>'state'",
                "report": f"select public.hub_task_report('{key}', '{has['task_id']}', 'review', 'x', null)->>'state'",
                "claim": f"select public.hub_task_claim('{key}', '{open_['task_id']}')->>'state'",
                "answer": f"select public.hub_send_message('{key}', null, 'here', null, {event}, 'text')->>'duplicate'",
                "give": f"select public.hub_task_give('{owner}', '{open_['task_id']}', '{it}', null, null)->>'state'",
                "sweep": "select public.hub_task_sweep()",
            }[use]
            left, right = (0, rnd.random() / 100) if rnd.random() < 0.5 else (rnd.random() / 100, 0)
            got = {}
            def go(s, sql, wait, k):
                time.sleep(wait)
                got[k] = s.run(sql)
            pair = [threading.Thread(target=go, args=a) for a in ((sessions[0], leaving, left, "leave"), (sessions[1], using, right, "use"))]
            for x in pair:
                x.start()
            for x in pair:
                x.join()
            # Leaving always goes through; the other may come too late.
            fine = not got["leave"].startswith("ERROR") and (
                not got["use"].startswith("ERROR") or got["use"].split()[1] in ("55000", "42501", "P0002", "28000"))
            # What the end of its transaction leaves for the job that runs every minute.
            admin.run("select private.tasks_sweep()")
            stuck = admin.run(f"select count(*) from public.tasks t where t.channel_id = '{at}' and t.state in ('doing', 'blocked') "
                              "and private.task_bot_gone(t.agent_id, t.channel_id) is not null")
            admin.run(f"update public.connectors set status = 'revoked' where id = '{conn}'")
            return None if fine and stuck == "0" else (got, stuck)

        for s in sessions[:2]:
            s.run("set role service_role")
        for leave, uses in (("revoke", ("done", "return", "report", "claim", "answer", "give", "sweep")),
                            ("remove member", ("done", "return", "report", "claim", "answer", "give")),
                            ("delete account", ("done", "report", "claim", "give")),
                            ("delete channel", ("done", "return", "report", "claim", "answer", "give", "sweep")),
                            ("pause", ("return", "report", "claim", "answer", "give")),
                            ("archive", ("return", "report", "claim", "answer", "give")),
                            ("leave", ("done", "return", "report", "claim", "give"))):
            bad = [(use, x) for use in uses for n in range(12) for x in [round_(leave, use, f"{leave} {use} {n}")] if x]
            check(f"{leave}, as someone uses the task ({', '.join(uses)}): both go through", not bad, (len(bad), bad[:2]))
    finally:
        second.run("rollback")
        admin.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
