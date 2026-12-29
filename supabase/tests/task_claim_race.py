"""The same task, several at the same moment, on a scratch database:

  1. ten bots take it: exactly one has it, the others are told who
  2. a bot takes it while a person gives it to another, in both orders
  3. a bot says it is done, or answers, while a person gives it to another, in both orders
     ... and a person ends it while its bot comes for the message or answers it
  4. it runs out while its bot reports progress, in both orders
  5. two people add the same message
  6. each lock by itself, in a fixed order: who comes second waits and sees what the first
     did, and whoever takes several takes them in the order at the top of 20261227040000_tasks
  7. everything at once, on a few tasks: no deadlock, and every task as the rules have it
  8. a bot is revoked, a member removed, an account or channel deleted, a channel paused or
     archived, a hair before or after someone uses the bot's task: no deadlock, both are done
  9. a person deletes a task while its bot reports on it or answers, while another person
     deletes it, or while it is given to another bot: who comes second is told, no deadlock
     ... while another bot of its message is replaced, or an account is deleted
     (runs before 7)

Two sessions need committed rows, so this makes a throwaway workspace and deletes it
at the end. In 2 to 6 every step waits until the other session is seen waiting for a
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
    admin, first, second, holder = (Session() for _ in range(4))
    for s in (first, second, holder):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    started = {}

    def send(s, sql):
        """For went_on right after it: until its call begins, `s` is still idle from the one before."""
        started[s.pid] = admin.run(f"select query_start from pg_stat_activity where pid = {s.pid}")
        s.send(sql)

    def went_on(s, by):
        """After a lock that `s` waited for is free: "waits" once it waits for `by`, "through" once its call is done.
        pg_stat_activity won't do for the first: until `s` gets to run it still shows the wait that is over.
        Who blocks whom comes from the locks themselves, and there that wait ends with the other's commit."""
        for _ in range(200):
            got = admin.run(f"select case when {by.pid} = any(pg_blocking_pids(pid)) then 'waits' when state = 'idle' "
                            f"and query_start::text <> '{started.get(s.pid, '')}' then 'through' end "
                            f"from pg_stat_activity where pid = {s.pid}")
            if got:
                return got
            time.sleep(0.05)
        return "neither"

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

        # 6.
        def crossed(hold, use, then):
            """One session holds what a call takes first; `use` comes, and waits or is through; the first goes on."""
            second.run("begin")
            second.run(hold)
            first.send(use)
            waited = waiting(first)
            r1 = second.run(then)
            second.run("commit")
            return waited, r1, first.answer()

        def person(role="member"):
            who = admin.run("insert into auth.users (id, email, aud, role) select u, "
                            f"'{MAIL}-' || u || '@example.test', 'authenticated', 'authenticated' from gen_random_uuid() u returning id")
            admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{who}', '{role}')")
            admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, user_id, permission) values ('{ws}', '{ch}', 'human', '{who}', 'post')")
            return who

        def assignment(t):
            return task(t)["assignment_id"]

        archive = "select public.hub_archive_channel('{}', '{}', {})"
        admin.run("select public.hub_task_sweep()")
        # The workspace: someone who is being removed.
        for what in ("done", "edit", "add", "reassign"):
            who = person()
            msg = say()
            t = json.loads(admin.run(add(msg, who=who, to=bot[0])))["task_id"] if what != "add" else None
            sql = {"done": lambda: f"select public.hub_task_decide('{who}', '{t}', 'done', null)->>'state'",
                   "edit": lambda: f"select public.hub_task_edit('{who}', '{t}', 'other words')->>'title'",
                   "add": lambda: add(msg, who=who),
                   "reassign": lambda: f"select public.hub_reassign_task('{who}', {assignment(t)}, '{bot[1]}', null)->>'agent_id'"}[what]()
            waited, r1, r2 = both(f"select public.hub_remove_member('{owner}', '{ws}', '{who}')->>'user_id'", sql)
            check(f"removed from the workspace, then {what}: it waits, and is refused", waited and r1 == who and r2.startswith("ERROR"), (waited, r1, r2))
        # The channel: one that may be archived.
        attic = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'attic', '{owner}') returning id")
        admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) select '{ws}', '{attic}', 'agent', x, 'post' "
                  f"from unnest(array['{bot[0]}', '{bot[1]}']::uuid[]) x")

        def there():
            return admin.run("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                             f"values ('{ws}', '{attic}', 'human', '{owner}', 'text', 'look at this') returning id")
        for what in ("claim", "report", "done", "add", "goal", "reassign"):
            t = json.loads(admin.run(add(there(), to=None if what == "claim" else bot[0])))["task_id"]
            sql = {"claim": lambda: claim(t, 0), "report": lambda: report(t, 0, "progress"), "done": lambda: done(t), "add": lambda: add(there()),
                   "goal": lambda: f"select public.hub_goal_save('{owner}', '{attic}', null, 'a goal')->>'name'",
                   "reassign": lambda: f"select public.hub_reassign_task('{owner}', {assignment(t)}, '{bot[1]}', null)->>'agent_id'"}[what]()
            waited, r1, r2 = both(archive.format(owner, attic, "true"), sql)
            admin.run(archive.format(owner, attic, "false"))
            check(f"archived, then {what}: it waits, and is refused", waited and "ERROR" not in r1 and "channel_archived" in r2, (waited, r1[:80], r2))
        # Paused by the page: the channel alone, not the workspace.
        for what in ("add", "give", "reassign"):
            msg = there()
            t = json.loads(admin.run(add(there(), to=None if what == "give" else bot[0])))["task_id"]
            sql = {"add": lambda: add(msg, to=bot[0]), "give": lambda: give(t, 0),
                   "reassign": lambda: f"select public.hub_reassign_task('{owner}', {assignment(t)}, '{bot[1]}', null)->>'agent_id'"}[what]()
            waited, r1, r2 = both(f"update public.channels set paused_at = now() where id = '{attic}' returning id", sql)
            admin.run(f"update public.channels set paused_at = null where id = '{attic}'")
            check(f"paused, then {what}: it waits, and is refused", waited and r1.startswith(attic) and "channel_paused" in r2 and r2.startswith("ERROR"), (waited, r1, r2[:200]))
        # The bot.
        t = new()
        waited, r1, r2 = both(f"select public.hub_set_human_only('{owner}', '{bot[0]}', true)->>'human_only'", claim(t, 0))
        admin.run(f"select public.hub_set_human_only('{owner}', '{bot[0]}', false)")
        check("set to people only, then it takes a task: it waits, and is refused", waited and r1 == "true" and r2.startswith("ERROR 55000 human_only:"), (waited, r1, r2))
        who = person("admin")
        t = new(bot[0])
        waited, r1, r2 = both(f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'owner')->>'audience'",
                              f"select public.hub_task_edit('{who}', '{t}', 'other words')->>'title'")
        admin.run(f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'members')")
        check("set to its owner only, then someone else edits the title: it waits, and is refused",
              waited and r1 == "owner" and r2.startswith("ERROR 55000 bot_audience:"), (waited, r1, r2))
        t = new()
        admin.run(claim(t, 0))
        waited, r1, r2 = both(f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'owner')->>'audience'",
                              f"select public.hub_task_edit('{who}', '{t}', 'other words')->>'title'")
        admin.run(f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'members')")
        check("... also of a task that the bot took by itself", waited and r1 == "owner" and r2.startswith("ERROR 55000 bot_audience:"), (waited, r1, r2))
        # The events before the task: a bot's answer holds its event and then wants the task.
        for what in ("done", "give", "report"):
            t = new(bot[0])
            answered = reply(t)
            waited, r1, r2 = crossed(f"select 1 from public.delivery_events where id = {event(t)} for update",
                                     {"done": done(t), "give": give(t, 1), "report": report(t, 0, "progress")}[what], answered)
            check(f"{what} while the bot answers: no deadlock, both are through", waited and r1 == "false"
                  and r2.startswith(("done", "b1", "ERROR 55000 task_state:")), (waited, r1, r2))
        t = new(bot[0])
        answered = reply(t)
        waited, r1, r2 = crossed(f"select 1 from public.tasks where id = '{t}' for no key update", answered,
                                 f"select 1 from public.agents where id = '{bot[0]}' for no key update")
        check("a bot's answer: the task before the bot", waited and (r1, r2) == ("1", "false"), (waited, r1, r2))
        old = say("@b0 from before the list", "task_request")
        admin.run(f"""begin; set local session_replication_role = replica; update public.task_assignments set task_id = null where message_id = '{old}';
            delete from public.task_events where task_id = (select id from public.tasks where source_message_id = '{old}');
            delete from public.tasks where source_message_id = '{old}'; commit""")
        e = admin.run(f"select id from public.delivery_events where message_id = '{old}'")
        waited, r1, r2 = both(f"select public.hub_send_message('{token[0]}', null, 'here', null, {e}, 'task_result')->>'duplicate'", add(old))
        check("the bot answers an old task_request, then someone adds it: it waits, and nobody has it",
              waited and r1 == "false" and json.loads(r2)["state"] == "open", (waited, r1, r2[:200]))
        for what in ("give", "reassign"):
            t = new(bot[0])
            waited, r1, r2 = crossed(f"select 1 from public.channels where id = '{ch}' for no key update",
                                     give(t, 1) if what == "give" else f"select public.hub_reassign_task('{owner}', {assignment(t)}, '{bot[1]}', null)->>'agent_id'",
                                     f"select 1 from public.delivery_events where id = {event(t)} for update")
            check(f"{what}: the channel before the events", waited and r1 == "1" and r2 in ("b1", bot[1]), (waited, r1, r2))
        # Its assignment before a bot: private.plan_sweep holds those of the bots it is through with.
        t = new(bot[0])
        a0, a1 = f"select 1 from public.task_assignments where id = {assignment(t)} for no key update", f"select 1 from public.agents where id = '{bot[1]}' for no key update"
        waited, r1, r2 = crossed(a0, give(t, 1), a1)
        check("given to another while the assignment is in use: the other bot is not taken before", waited and r1 == "1" and r2 == "b1", (waited, r1, r2))
        # What changes a bot, while a person gives it a task, holding the workspace or the bot's events.
        t = new()
        waited, r1, r2 = crossed(f"select 1 from public.workspaces where id = '{ws}' for share",
                                 f"select public.hub_rename_agent('{owner}', '{bot[0]}', 'Name one')->>'display_name'", give(t, 0))
        check("a bot gets another name while it is given a task: no deadlock", waited and (r1, r2) == ("b0", "Name one"), (waited, r1, r2))
        gone = f"select 1 from public.workspaces where id = '{ws}' for no key update"
        for what, sql in (("set_agent_face", f"'{who}', '{bot[2]}', '1 a b 2 c d'"), ("resume_agent", f"'{owner}', '{bot[2]}'"),
                          ("set_bot_duty", f"'{owner}', '{bot[2]}', '{ch}', 'x'"),
                          ("set_bot_permission", f"'{owner}', '{bot[2]}', 'workspace', null, 'attach_files', true"), ("delete_agent", f"'{owner}', '{bot[2]}'")):
            waited, r1, r2 = crossed(gone, f"select public.hub_{what}({sql})->>'agent_id'", f"select 1 from public.agents where id = '{bot[2]}' for update")
            check(f"hub_{what}: the workspace before the bot", waited and r1 == "1" and "40P01" not in r2, (waited, r1, r2))
        first.run("reset role")
        waited, r1, r2 = crossed(gone, f"select (private.icon_agent('{who}', '{bot[2]}')).handle", f"select 1 from public.agents where id = '{bot[2]}' for update")
        check("private.icon_agent: the workspace before the bot", waited and (r1, r2) == ("1", "b2"), (waited, r1, r2))
        first.run("set role service_role")
        # Of a member, and of a bot: what waits for the bot from them ends then.
        other = f"select public.hub_send_task('{token[1]}', '{ch}', '@b0 a task of a bot', null, null, '[]', null)->>'message_id'"
        for what, sql, back in (("its owner only", f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'owner')->>'audience'",
                                 f"select public.hub_set_bot_audience('{owner}', '{bot[0]}', 'members')"),
                                ("people only", f"select public.hub_set_human_only('{owner}', '{bot[0]}', true)->>'human_only'",
                                 f"select public.hub_set_human_only('{owner}', '{bot[0]}', false)")):
            if what == "people only":
                t = admin.run(f"select id from public.tasks where source_message_id = '{admin.run(other)}'")
            else:
                t = json.loads(admin.run(add(say(), who=who, to=bot[0])))["task_id"]
            waited, r1, r2 = crossed(f"select 1 from public.delivery_events where id = {event(t)} for update", sql,
                                     f"select public.hub_task_edit('{owner}', '{t}', 'words again')->>'title'")
            admin.run(back)
            check(f"a bot is set to {what} while its title is edited: no deadlock", waited and r1 == "words again" and "ERROR" not in r2, (waited, r1, r2))
        # An event that comes while it waits for the bot, and is in use by then.
        t = json.loads(admin.run(add(say(), who=who, to=bot[3])))["task_id"]
        t2 = json.loads(admin.run(add(say(), who=who)))["task_id"]
        share = f"select 1 from public.agents where id = '{bot[3]}' for share"
        second.run("begin")
        second.run(share)
        first.send(f"select public.hub_set_bot_audience('{owner}', '{bot[3]}', 'owner')->>'audience'")
        waited = waiting(first)
        admin.run(f"select public.hub_task_give('{who}', '{t2}', '{bot[3]}', null, null)")
        holder.run("begin")
        holder.run(f"select 1 from public.delivery_events where message_id = '{task(t2)['message_id']}' for update")
        second.run("commit")
        waited = waited and went_on(first, holder) == "waits"
        r2 = holder.run(share)
        holder.run("commit")
        r1 = first.answer()
        late = admin.run(f"select count(*) from public.delivery_events where agent_id = '{bot[3]}' and state = 'dispatched'")
        check("a task it is given meanwhile: not left out, and no deadlock", waited and (r1, r2, late) == ("owner", "1", "0"), (waited, r1, r2, late))
        admin.run(f"select public.hub_set_bot_audience('{owner}', '{bot[3]}', 'members')")

        # The jobs of every minute leave what is in use.
        first.run("reset role")
        t = new(bot[4])
        second.run("begin")
        second.run(f"select 1 from public.delivery_events where message_id = '{task(t)['message_id']}' for update")
        second.run(f"select 1 from public.task_assignments where id = {assignment(t)} for no key update")
        first.run("set lock_timeout = '2s'")
        r1 = first.run(f"select private.plan_pause_agent('{bot[4]}', 'quota')")
        second.run("commit")
        r2 = first.run(f"select private.plan_pause_agent('{bot[4]}', 'quota')")
        state = admin.run(f"select d.state || ' ' || a.state from public.delivery_events d join public.task_assignments a using (message_id, agent_id) where a.id = {assignment(t)}")
        check("a bot is paused by its plan while its task is in use: it does not wait, and the next time does the rest",
              "ERROR" not in r1 + r2 and state == "failed plan_paused", (r1, r2, state))
        admin.run(f"update public.agents set plan_pause = null, plan_paused_at = null where id = '{bot[4]}'")
        t, t2 = new(bot[4]), new(bot[4])
        admin.run(f"begin; set local session_replication_role = replica; update public.delivery_events set state = 'processing', updated_at = now() - interval '1 day' "
                  f"where message_id = '{task(t)['message_id']}'; update public.delivery_events set attempt = 6, leased_until = now() - interval '1 hour' "
                  f"where message_id = '{task(t2)['message_id']}'; commit")
        admin.run(f"update public.task_assignments set due_at = now() where id = {assignment(t)}")
        def ends():
            return admin.run(f"select string_agg(d.state || ' ' || a.state, ', ' order by a.id) from public.delivery_events d "
                             f"join public.task_assignments a using (message_id, agent_id) where a.id in ({assignment(t)}, {assignment(t2)})")
        second.run("begin")
        second.run(f"select 1 from public.delivery_events where agent_id = '{bot[4]}' for update")
        second.run(f"select 1 from public.task_assignments where agent_id = '{bot[4]}' for no key update")
        r1 = [first.run(f"select public.{x}()") for x in ("hub_sweep", "hub_task_sweep")]
        before = ends()
        second.run("commit")
        r2 = [first.run(f"select public.{x}()") for x in ("hub_sweep", "hub_task_sweep")]
        after = ends()
        first.run("reset lock_timeout")
        check("the sweeps leave what is in use, and do it the next time", not any(x.startswith("ERROR") for x in r1 + r2)
              and before == "processing open, dispatched open" and after == "timeout timeout, failed open", (r1, r2, before, after))

        # Paused by a transaction that began before the task was given.
        second.run("begin")
        second.run("select now()")
        t = new(bot[5])
        second.run(f"update public.channels set paused_at = now() where id = '{ch}'")
        second.run("commit")
        admin.run(f"update public.channels set paused_at = null where id = '{ch}'")
        why = admin.run(f"select private.tasks_json(array['{t}']::uuid[])->0->>'reason_code'")
        admin.run("select public.hub_task_sweep()")
        now = task(t)
        check("paused at the same moment: the list says why, and the task is open again", why == "channel_paused"
              and (now["state"], now["reason_code"]) == ("open", "channel_paused"), (why, now["state"], now["reason_code"]))

        # Whole workspaces and keys.
        who = admin.run("insert into auth.users (id, email, aud, role) select u, "
                        f"'{MAIL}-' || u || '@example.test', 'authenticated', 'authenticated' from gen_random_uuid() u returning id")
        ws2 = admin.run(f"insert into public.workspaces (name, owner_id) values ('Race 2', '{who}') returning id")
        ch2 = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws2}', 'general', '{who}') returning id")
        key2 = admin.run(f"select public.hub_pair_token(public.hub_connect_create('{who}', '{ws2}', 'solo', null, array['{ch2}']::uuid[], '[]')->>'connect_code')->>'token'")
        solo = admin.run(f"select id from public.agents where workspace_id = '{ws2}'")
        t = []
        for _ in range(2):
            msg = admin.run(f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values ('{ws2}', '{ch2}', 'human', '{who}', 'text', 'x') returning id")
            t.append(json.loads(admin.run(add(msg, who=who, to=solo))))
        admin.run(f"update public.connector_credentials set last_used_at = now() where connector_id = (select id from public.connectors where workspace_id = '{ws2}')")  # its calls don't note it then
        # It is through with the first event and waits for the second when the bot reports on the first task.
        second.run("begin")
        second.run(f"select 1 from public.delivery_events where message_id = '{t[1]['message_id']}' for update")
        first.send(f"select public.hub_delete_account('{who}', array['{ws2}']::uuid[])->>'user_id'")
        waited = waiting(first)
        holder.send(f"select public.hub_task_report('{key2}', '{t[0]['task_id']}', 'progress')->>'state'")
        waited = waited and waiting(holder)
        second.run("commit")
        r1, r2 = first.answer(), holder.answer()
        check("an account goes while its bot reports: no deadlock, and the task is gone", waited and r1 == who and r2.startswith("ERROR")
              and "40P01" not in r2, (waited, r1, r2))
        second.run("reset role")
        t = new()
        src = task(t)["source_message_id"]
        admin.run("select private.message_key_new()")
        key = admin.run("select id from private.message_keys order by created_at desc limit 1")
        admin.run(f"select private.message_key_use('{key}')")
        second.run("begin")
        second.run(f"select 1 from public.tasks where id = '{t}' for no key update")
        first.send("select private.messages_seal(100000)")
        waited = None
        while waited is None:  # it waits only if it holds messages and wants tasks
            waited = {"Lock": True, "through": False}.get(admin.run(
                "select case when wait_event_type = 'Lock' then 'Lock' when state = 'idle' and query like '%messages_seal(100000)%' then 'through' end "
                f"from pg_stat_activity where pid = {first.pid}"))
            time.sleep(0.05)
        r1 = second.run(f"select 1 from public.messages where id = '{src}' for key share")
        second.run("commit")
        r2 = first.answer()
        admin.run("select private.message_key_stop()")
        while int(admin.run("select private.messages_unseal(100000)")):
            pass
        admin.run(f"select private.message_key_drop('{key}')")
        first.run("set role service_role")
        second.run("set role service_role")
        check("texts change their key while a task is given: the messages are through first, no deadlock", (waited, r1) == (False, "1") and r2.isdigit(), (waited, r1, r2))

        # A bot is still sending its answer when it takes the task, and then someone changes that.
        second.run("reset role")
        for how in ("a person ends it", "the bot may only read there"):
            for kind in ("task_result", "text", "status"):
                if how == "a person ends it":
                    msg, late = say("@b1 look"), 1
                    t = json.loads(admin.run(add(msg)))["task_id"]
                    end, state = f"select public.hub_task_decide('{owner}', '{t}', 'done', null)->>'state'", "done"
                else:
                    msg = say("@b0 @b1 look", "task_request")
                    t = admin.run(f"select id from public.tasks where message_id = '{msg}'")
                    late = 1 - bot.index(task(t)["agent_id"])
                    admin.run(f"update public.tasks set claimed_until = now() where id = '{t}'")
                    admin.run("select private.tasks_sweep()")
                    end, state = f"update public.channel_members set permission = 'read' where channel_id = '{ch}' and agent_id = '{bot[late]}'", "open"
                event = admin.run(f"select id from public.delivery_events where message_id = '{msg}' and agent_id = '{bot[late]}'")
                admin.run(f"select public.hub_task_list('{token[late]}', null)")  # writes down that its token is in use
                holder.run("begin")
                holder.run(f"select 1 from public.connectors where agent_id = '{bot[2]}' for update")
                first.send(f"select public.hub_send_message('{token[late]}', null, '@b2 see', null, {event}, '{kind}')->>'duplicate'")
                waited = waiting(first)
                r1 = admin.run(claim(t, late))
                second.run("begin")
                r2 = second.run(end)
                second.run("set constraints all immediate")
                holder.run("commit")
                then = went_on(first, second)
                second.run("commit")
                r3 = first.answer()
                gaps = admin.run(f"select count(*) from (select from_state, lag(to_state) over (order by id) as was from public.task_events where task_id = '{t}') x "
                                 "where from_state is distinct from was")
                check(f"a bot takes a task while its {kind} is on the way, then {how}: that counts, and the record has no gap",
                      waited and then != "neither" and r1 == f"b{late}" and not r2.startswith("ERROR") and r3 == "false" and task(t)["state"] == state and gaps == "0",
                      (waited, then, r1, r2, r3, task(t)["state"], kinds(t), gaps))
                admin.run(f"update public.channel_members set permission = 'post' where channel_id = '{ch}' and kind = 'agent'")
        second.run("set role service_role")

        # It answers, and takes the task before that is through: the record of the message stays answered.
        msg = say("@b0 @b1 look", "task_request")
        t = admin.run(f"select id from public.tasks where message_id = '{msg}'")
        late = 1 - bot.index(task(t)["agent_id"])
        admin.run(f"update public.tasks set claimed_until = now() where id = '{t}'")
        admin.run("select private.tasks_sweep()")
        event = admin.run(f"select id from public.delivery_events where message_id = '{msg}' and agent_id = '{bot[late]}'")
        admin.run(f"select public.hub_task_list('{token[late]}', null)")
        waited, r1, r2 = both(f"select public.hub_send_message('{token[late]}', null, 'here', null, {event}, 'text')->>'duplicate'", claim(t, late))
        rec = admin.run(f"select state, result_message_id is not null from public.task_assignments where message_id = '{msg}' and agent_id = '{bot[late]}'")
        check("a bot takes a task while its answer is on the way: it has it, and what it answered stays answered",
              waited and (r1, r2) == ("false", f"b{late}") and rec == "done|t" and task(t)["agent_id"] == bot[late], (waited, r1, r2, rec, task(t)))

        # The jobs of every minute look for tasks first and come to the last ones later: what has
        # happened to those since counts. More than ten, which is what a loop reads ahead.
        first.run("reset role")
        for what in ("given anew", "its bot is back"):
            many = sorted(new(bot[0]) for _ in range(12))
            all_ = ", ".join(f"'{x}'" for x in many)
            if what == "given anew":
                admin.run(f"update public.tasks t set claimed_until = now() + x.n * interval '1 second' from unnest(array[{all_}]::uuid[]) with ordinality x (id, n) where x.id = t.id")
                admin.run(f"update public.delivery_events set state = 'failed', last_error_code = 'model_auth_failed' where message_id in (select message_id from public.tasks where id in ({all_}))")
                sql = "select private.tasks_sweep()"
            else:
                allow = "begin; set local session_replication_role = replica; update public.channel_members set permission = '{}' where channel_id = '%s' and agent_id = '%s'; commit" % (ch, bot[0])
                admin.run(allow.format("read"))
                sql = f"select private.tasks_mend(p_agent_id => '{bot[0]}')"
            holder.run("begin")
            holder.run(f"select 1 from public.agents where id = '{bot[0]}' for update")  # the first one's record waits for this
            first.send(sql)
            waited = waiting(first)
            r1 = second.run(give(many[-1], 1)) if what == "given anew" else admin.run(allow.format("post"))
            holder.run("commit")
            r2 = first.answer()
            now = task(many[-1])
            check(f"a task is {what} while the job is at others: it keeps its bot" if what == "given anew" else "a task's bot is back while the job is at others: it keeps the task",
                  waited and "ERROR" not in r1 + r2 and now["state"] == "doing" and now["agent_id"] == bot[1 if what == "given anew" else 0], (waited, r1, r2, now, kinds(many[-1])))
        first.run("set role service_role")

        # Two of the bots, in the order in which a message to both locks their connectors.
        low, high = sorted((0, 1), key=lambda i: bot[i])

        def reply(i, to):
            """Bot i answers something it was asked, and asks bot `to`."""
            say(f"@b{i} hello")
            event = admin.run(f"select max(id) from public.delivery_events where agent_id = '{bot[i]}'")
            return f"select public.hub_send_message('{token[i]}', null, '@b{to} over to you', null, {event}, 'text')->>'duplicate'"

        def to_both(kind):
            return ("with x as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) values "
                    f"('{ws}', '{ch}', 'human', '{owner}', '{kind}', '@b{low} @b{high} go') returning id) select 'false' from x")

        for name, one, two in (("a bot answers and asks another, while a person asks both", reply(low, high), to_both("text")),
                               ("... and gives a task to both", reply(low, high), to_both("task_request")),
                               ("... the other way round", reply(high, low), to_both("text")),
                               ("two bots answer and ask each other", reply(low, high), reply(high, low))):
            # Both come for the connector of `high`, one after the other, and go on when it is free.
            admin.run("begin")
            admin.run(f"select 1 from public.connectors where agent_id = '{bot[high]}' for no key update")
            first.send(one)
            waited = waiting(first)
            second.send(two)
            waited = waiting(second) and waited
            admin.run("commit")
            r1, r2 = first.answer(), second.answer()
            check(f"{name}: no deadlock", waited and (r1, r2) == ("false", "false"), (waited, r1, r2))

        # 9. A person deletes it.
        def delete(t, who=owner):
            return f"select public.hub_task_delete('{who}', '{t}')->>'deleted'"

        def gone(t):
            return admin.run(f"select count(*) from public.tasks where id = '{t}'") == "0"

        def held(t):  # the event of the message that gave it to the first bot
            return admin.run(f"select id from public.delivery_events where agent_id = '{bot[0]}' and message_id = '{task(t)['message_id']}'")

        def said(msg):
            return admin.run(f"select count(*) from public.messages where reply_to_id = '{msg}'")

        for what, to in (("claims it", None), ("reports progress", bot[0]), ("hands it in", bot[0])):
            t = new(to)
            sql = claim(t, 0) if to is None else report(t, 0, "progress" if "progress" in what else "review")
            waited, r1, r2 = both(delete(t), sql)
            check(f"deleted while a bot {what}: it waits, and is told", waited and r1 == "true" and r2.startswith("ERROR P0002 task_deleted: ")
                  and gone(t), (waited, r1, r2))
        t = new(bot[0])
        waited, r1, r2 = both(report(t, 0, "progress"), delete(t))
        check("a report, then deleted: it waits, and takes the report with it", waited and (r1, r2) == ("doing", "true") and gone(t), (waited, r1, r2))

        # Its answer. Not received yet, received, and already holding its event when the delete comes.
        for received in (False, True):
            for early in (True, False):
                t = new(bot[0])
                if received:
                    admin.run(f"select public.hub_ack('{token[0]}', array(select (x->>'event_id')::bigint "
                              f"from jsonb_array_elements(public.hub_poll('{token[0]}', 0, 50, true)->'events') x))")
                msg, sql = task(t)["message_id"], answer(t, 0, "task_result")
                waited, r1, r2 = both(*((sql, delete(t)) if early else (delete(t), sql)))
                check(f"{'it answers, then it is deleted' if early else 'deleted, then it answers'} ({'received' if received else 'not received'}): "
                      "the answer is there, the task is not", waited and "ERROR" not in r1 + r2 and gone(t) and said(msg) == "1", (waited, r1, r2, said(msg)))
        t = new(bot[0])
        msg, answered = task(t)["message_id"], answer(t, 0, "task_result")
        waited, r1, r2 = crossed(f"select 1 from public.delivery_events where id = {held(t)} for update", delete(t), answered)
        check("deleted while the bot answers: no deadlock, both are through", waited and (r1, r2) == ("false", "true") and gone(t)
              and said(msg) == "1", (waited, r1, r2, said(msg)))
        # Another bot of the same message answers: the delete leaves its event alone, or waits for its assignment.
        for early in (True, False):
            msg = say("@b0 @b1 look", "task_request")
            t = admin.run(f"select id from public.tasks where message_id = '{msg}'")
            other = 1 - bot.index(task(t)["agent_id"])
            e = admin.run(f"select id from public.delivery_events where message_id = '{msg}' and agent_id = '{bot[other]}'")
            sql = f"select public.hub_send_message('{token[other]}', null, 'here', null, {e}, 'text')->>'duplicate'"
            second.run("begin")
            r1 = second.run(sql if early else delete(t))
            send(first, delete(t) if early else sql)
            then = went_on(first, second)
            second.run("commit")
            r2 = first.answer()
            check(f"{'another bot of the message answers, then it is deleted' if early else 'deleted, then another bot of the message answers'}: both are through",
                  then != "neither" and "ERROR" not in r1 + r2 and gone(t) and said(msg) == "1", (then, r1, r2, said(msg)))

        # Two people.
        who = person("admin")
        t = new(bot[0])
        waited, r1, r2 = both(delete(t), delete(t, who))
        rows = admin.run(f"select count(*) from public.audit_log where action = 'task.deleted' and target_id = '{t}'")
        check("two people delete it: the second is told that there is no such task", waited and r1 == "true"
              and r2 == "ERROR P0002 task not found" and rows == "1", (waited, r1, r2, rows))

        # Given to another bot, both ways round.
        def reassign(t):
            return f"select public.hub_reassign_task('{owner}', {assignment(t)}, '{bot[1]}', null)->>'agent_id'"

        for what in ("give", "reassign"):
            t = new(bot[0])
            sql = give(t, 1) if what == "give" else reassign(t)
            waited, r1, r2 = both(sql, delete(t))
            check(f"{what}, then delete: it waits, and both are done", waited and r1 in ("b1", bot[1]) and r2 == "true" and gone(t), (waited, r1, r2))
            t = new(bot[0])
            sql = give(t, 1) if what == "give" else reassign(t)
            waited, r1, r2 = both(delete(t), sql)
            open_ = admin.run(f"select count(*) from public.delivery_events where agent_id = '{bot[1]}' and state = 'dispatched' and message_id in "
                              f"(select message_id from public.task_assignments where task_id = '{t}')")
            check(f"delete, then {what}: it waits, and gives nothing", waited and r1 == "true" and r2.startswith("ERROR") and "40P01" not in r2
                  and gone(t) and open_ == "0", (waited, r1, r2, open_))
            # The delete comes while the other call holds only what it takes first.
            for first_lock in ("events", "channel"):
                t = new(bot[0])
                hold = (f"select 1 from public.delivery_events where id = {held(t)} for update" if first_lock == "events"
                        else f"select 1 from public.channels where id = '{ch}' for share")
                sql = give(t, 1) if what == "give" else reassign(t)
                if first_lock == "events":
                    waited, r1, r2 = crossed(hold, delete(t), sql)
                    ok = waited and r1 in ("b1", bot[1]) and r2 == "true"
                else:  # shared with the delete: it does not wait
                    second.run("begin")
                    second.run(hold)
                    send(first, delete(t))
                    then = went_on(first, second)
                    r1 = second.run(sql)
                    second.run("commit")
                    r2 = first.answer()
                    ok = then == "through" and r2 == "true" and r1.startswith("ERROR") and "40P01" not in r1
                check(f"delete and {what} at once, {first_lock} taken first: no deadlock", ok and gone(t), (r1, r2))

        # What another bot had of the same message goes to a third one. That does not lock the task, which b2 has by now.
        for early in (True, False):
            msg = say("@b0 @b1 look", "task_request")
            t = admin.run(f"select id from public.tasks where message_id = '{msg}'")
            other = 1 - bot.index(task(t)["agent_id"])
            admin.run(give(t, 2))
            mine = admin.run(f"select id from public.task_assignments where message_id = '{msg}' and agent_id = '{bot[other]}'")
            sql = f"select public.hub_reassign_task('{owner}', {mine}, '{bot[3]}', null)->>'agent_id'"
            waited, r1, r2 = both(*((sql, delete(t)) if early else (delete(t), sql)))
            left = admin.run(f"select count(*) from public.task_assignments where message_id = '{msg}' and state in ('open', 'timeout', 'plan_paused')")
            sent = admin.run(f"select count(*) from public.delivery_events where message_id = '{msg}' and state = 'dispatched'")
            check(f"{'another bot of the message is replaced, then it is deleted' if early else 'deleted, then another bot of the message is replaced'}: "
                  "nobody is left with it", waited and gone(t) and (left, sent) == ("0", "0")
                  and ((r1, r2) == (bot[3], "true") if early else r1 == "true" and r2.startswith("ERROR 55000")), (waited, r1, r2, left, sent))

        # The account of who added it goes: that has the person's row, and comes for the task next.
        second.run("reset role")
        for what in ("not taken yet", "at a bot"):
            who = person()
            t = json.loads(admin.run(add(say(), who=who, to=bot[0] if what == "at a bot" else None)))["task_id"]
            if what == "not taken yet":
                admin.run(claim(t, 0))
            second.run("begin")
            second.run(f"select 1 from auth.users where id = '{who}' for update")
            send(first, delete(t))
            then = went_on(first, second)
            r1 = second.run(f"delete from auth.users where id = '{who}' returning id")
            second.run("commit")
            r2 = first.answer()
            check(f"deleted while the account of who added it goes ({what}): it does not wait, both are through",
                  then == "through" and (r1, r2) == (who, "true") and gone(t), (then, r1, r2))
        second.run("set role service_role")

        # 7. What the api answers with a 4xx is fine; a deadlock (40P01) or a broken check is not.
        tasks = [new() for _ in range(4)]
        before = admin.run("select coalesce(max(id), 0) from public.task_assignments")
        unknown, counts, lock = [], {}, threading.Lock()

        def anything(s, seed):
            rnd = random.Random(seed)
            for _ in range(100):
                k, j = rnd.randrange(len(tasks)), rnd.randrange(BOTS)
                t = tasks[k]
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
                    ("delete", delete(t)),
                ))
                r = s.run(sql)
                if name == "pause":
                    s.run(f"update public.channels set paused_at = null where id = '{ch}'")
                elif name == "leave":
                    s.run(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values ('{ws}', '{ch}', 'agent', '{bot[i]}') on conflict do nothing")
                elif name == "delete" and r == "true":
                    # Another in its place, given to two bots, so that the others go on having something to do.
                    msg = s.run("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                                f"values ('{ws}', '{ch}', 'human', '{owner}', 'task_request', '@b{i} @b{j} go on') returning id")
                    then = s.run(f"select id from public.tasks where source_message_id = '{msg}'") if not msg.startswith("ERROR") else ""
                    if then:
                        tasks[k] = then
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
        check("... and they were not just refused", moved > 50 and counts.get("delete", 0) > 5, counts)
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

        bad = admin.run(f"""select count(*) from public.task_assignments a join private.deleted_tasks d on d.source_message_id = a.message_id
            where a.id > {before} and a.state in ('open', 'timeout', 'plan_paused')
              and not exists (select 1 from public.tasks t where t.source_message_id = a.message_id)""")
        check("... and nobody is left with a deleted one", bad == "0", bad)

        # 8. Real calls, up to 10 ms apart: what each locks, and when, is its own affair.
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
                "delete": delete(has["task_id"]),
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
        for leave, uses in (("revoke", ("done", "delete", "return", "report", "claim", "answer", "give", "sweep")),
                            ("remove member", ("done", "delete", "return", "report", "claim", "answer", "give")),
                            ("delete account", ("done", "delete", "report", "claim", "give")),
                            ("delete channel", ("done", "delete", "return", "report", "claim", "answer", "give", "sweep")),
                            ("pause", ("delete", "return", "report", "claim", "answer", "give")),
                            ("archive", ("delete", "return", "report", "claim", "answer", "give")),
                            ("leave", ("done", "delete", "return", "report", "claim", "give"))):
            bad = [(use, x) for use in uses for n in range(12) for x in [round_(leave, use, f"{leave} {use} {n}")] if x]
            check(f"{leave}, as someone uses the task ({', '.join(uses)}): both go through", not bad, (len(bad), bad[:2]))
    finally:
        second.run("rollback")
        holder.run("rollback")
        admin.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
