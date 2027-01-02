"""A person changes a message while something else is at it, on a scratch database (20270102130000_edit_message):

  1. what hub_edit_message takes, in which order, and that it takes no delivery and no connector
  2. a bot fetches the message, or its start goes to a webhook: nobody waits, and nothing is passed over
  3. a bot asks for an approval that rests on it
  4. it is made a task
  5. it is changed twice at once, and many are: 20 a minute
  6. bots answer it, with the limits of the plans and without, while bots are paused and the limits go on and off
  7. its channel is archived or deleted, its author removed, its workspace deleted
  8. messages change keys

Two sessions need committed rows, so this makes throwaway workspaces and deletes them at the end. What is said to wait was
seen waiting for the other session. Meanwhile, and for the whole database: messages can be changed, the plans' limits go on
and off, a message key is in use, and the jobs that take the same rows every minute are off. All of it is put back. It
stops when there is a message key already. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/edit_message_race.py
"""
import json
import os
import sys
import time

from member_removal_race import Session, check, results
from usage_limit_race import pause_jobs, resume_jobs

MAIL = f"edit-race-{os.getpid()}-{int(time.time())}"


def main():
    admin, editor, holder, first, second, third, fourth = sessions = [Session() for _ in range(7)]
    for s in sessions[1:]:
        s.run("set lock_timeout = '20s'")  # what should not wait, and does, fails; nothing here holds a lock that long
    for s in (editor, first, second, third):
        s.run("set role service_role")
    if admin.run("select count(*) from private.message_keys") != "0":
        raise SystemExit("FAIL there is a message key already: this needs a database without one")

    def until(s, sql):
        for _ in range(400):
            if admin.run(f"select {sql} from pg_stat_activity where pid = {s.pid}") == "t":
                return True
            time.sleep(0.025)
        return False

    def waiting(s, for_):
        """Until that session waits for a lock of the other one."""
        return until(s, f"{for_.pid} = any(pg_blocking_pids(pid))")

    def person():
        return admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', 'authenticated' "
                         "from (select gen_random_uuid() u) x returning id")

    class World:
        """A workspace of `owner`, where amy writes too. Bot b1 is the owner's and b2 is amy's; b1 has the smaller id."""

        def __init__(self):
            self.ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('Race', '{owner}') returning id")
            self.ch, self.side = [admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{self.ws}', '{n}', '{owner}') returning id")
                                  for n in ("general", "side")]
            admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{self.ws}', '{amy}', 'member')")
            admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, user_id) select '{self.ws}', c, 'human', '{amy}' "
                      f"from unnest(array['{self.ch}', '{self.side}']::uuid[]) c on conflict do nothing")
            made = []
            for h in ("r1", "r2"):
                token = admin.run(f"select public.hub_pair_token(public.hub_connect_create('{owner}', '{self.ws}', '{h}', null, "
                                  f"array['{self.ch}', '{self.side}']::uuid[], '[]')->>'connect_code')->>'token'")
                made.append((admin.run(f"select id from public.agents where workspace_id = '{self.ws}' and handle = '{h}'"), h, token))
            self.bots = sorted(made)
            self.b1, self.b2 = (b[0] for b in self.bots)
            self.t1, self.t2 = (b[2] for b in self.bots)
            self.both = " ".join("@" + b[1] for b in self.bots)
            admin.run(f"update public.agents set audience = 'members', created_by = case when id = '{self.b2}' then '{amy}'::uuid else created_by end "
                      f"where workspace_id = '{self.ws}'")

        def say(self, text=None, channel=None, who=None):
            return admin.run("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at) values "
                             f"('{self.ws}', '{channel or self.ch}', 'human', '{who or amy}', '{text or self.both + ' v1'}', clock_timestamp()) returning id")

    def edit(m, v, text=None, who=None):
        """Version v becomes v + 1, and says so."""
        return f"select public.hub_edit_message('{who or amy}', '{m}', '{text or world.both + f' v{v + 1}'}', {v})->>'version'"

    def poll(token, cursor=0):
        return f"select public.hub_poll('{token}', {cursor}, 50, true)"

    def answer(token, event, text):
        return f"select public.hub_send_message('{token}', null, '{text}', null, {event}, 'text')->>'hop'"

    def events(m):
        return [int(x) for x in admin.run(f"select id from public.delivery_events where message_id = '{m}' order by agent_id").split()]

    def texts(got):
        """What a fetch or a claim gave: the version in the text of each event."""
        if got.startswith("ERROR"):
            return got
        got = json.loads(got)
        if isinstance(got, dict):
            return {e["event_id"]: e["message"]["body"].split()[-1] for e in got["events"]}
        return {e["data"]["event_id"]: e["data"]["text"].split()[-1] for e in got}

    def noted(m):
        return admin.run(f"select string_agg(coalesce('v' || handed_version, '-'), ' ' order by agent_id) from public.delivery_events where message_id = '{m}'")

    def again(m):
        """Nobody said they have it: it is given out once more."""
        admin.run(f"update public.delivery_events set leased_until = null, next_attempt_at = null, attempt = least(attempt, 1) where message_id = '{m}' and state = 'dispatched'")

    def text_of(m):
        return admin.run(f"select version || ' ' || private.message_text(m) from public.messages m where id = '{m}'")

    def sign_in(s, who):
        """That session asks as this person's page, where the query looks at who asks."""
        login = admin.run(f"insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), '{who}', now(), now()) returning id")
        claims = json.dumps({"sub": who, "role": "authenticated", "session_id": login})
        s.run(f"select set_config('request.jwt.claims', '{claims}', false)")

    def calm():
        """What was changed until now was so more than a minute ago, and every bot has answered."""
        admin.run(f"update public.messages set edited_at = edited_at - interval '61 seconds' where workspace_id in ({ours}) and version > 1")
        admin.run(f"update private.message_versions set written_at = written_at - interval '61 seconds' where message_id in (select id from public.messages where workspace_id in ({ours}))")
        admin.run(f"update public.delivery_events set state = 'replied' where workspace_id in ({ours}) and state <> 'replied'")

    def together(*jobs, turn=0):
        """Sent at the same moment; the first one is another each time."""
        for s, q in jobs[turn % len(jobs):] + jobs[:turn % len(jobs)]:
            s.send(q)
        return [s.answer() for s, _ in jobs]

    owner, amy = sorted((person(), person()))
    stranger = person()
    ours = f"select id from public.workspaces where owner_id = '{owner}'"
    was_edit = admin.run("select quote_literal(enabled) || ', ' || quote_literal(since) from private.edit_settings")
    plan_columns = "enforce, enforced_at, bot_messages_per_hour, human_messages_per_minute"
    was_plan = admin.run(f"select quote_nullable(enforce) || ', ' || quote_nullable(enforced_at) || ', ' || quote_nullable(bot_messages_per_hour) || ', ' "
                         "|| quote_nullable(human_messages_per_minute) from private.plan_settings")
    webhooks = admin.run("select string_agg(jobid::text, ', ') from cron.job where active and jobname = 'botdle-mcp-webhooks'") or "0"
    jobs = pause_jobs(admin)
    try:
        admin.run(f"select cron.alter_job(jobid, active := false) from cron.job where jobid in ({webhooks})")
        admin.run("update private.edit_settings set enabled = true")
        admin.run("update private.plan_settings set enforce = false")
        world = w = World()
        m = w.say()
        if len(events(m)) != 2 or editor.run(edit(m, 1)) != "2":
            raise SystemExit(f"FAIL the workspace for this: {events(m)} {editor.run(edit(m, 2))}")

        # 1. What is taken, one after the other, whether the limits are on or off. Somebody has one of them, the change waits for that one: it has all
        # that come before, and none that come after. Who owns the bots: both accounts, in the order of their ids.
        def advisory(key):
            return (f"select count(*) from pg_locks where pid = {editor.pid} and locktype = 'advisory' and granted "
                    f"and (classid::bigint << 32 | objid::bigint) = hashtextextended('{key}', 0)")

        def row(table, id_, lock="no key update"):
            return f"select 1 - count(*) from (select 1 from {table} where id = '{id_}' for {lock} skip locked) x"

        def order(m):
            turns = [(f"turn {n}", f"select pg_advisory_xact_lock(hashtextextended('botdle.bot_messages.{u}', 0))", advisory(f"botdle.bot_messages.{u}"))
                     for n, u in enumerate((owner, amy), 1)]
            return [("workspace", f"select 1 from public.workspaces where id = '{w.ws}' for no key update", row("public.workspaces", w.ws)),
                    ("channel", f"select 1 from public.channels where id = '{w.ch}' for no key update", row("public.channels", w.ch)),
                    ("account", f"select 1 from auth.users where id = '{amy}' for update", row("auth.users", amy, "update")),
                    ("amy", f"select pg_advisory_xact_lock(hashtextextended('botdle.edits.{amy}', 0))", advisory(f"botdle.edits.{amy}")),
                    *turns,
                    ("b1", f"select 1 from public.agents where id = '{w.b1}' for no key update", row("public.agents", w.b1)),
                    ("b2", f"select 1 from public.agents where id = '{w.b2}' for no key update", row("public.agents", w.b2)),
                    ("message", f"select 1 from public.messages where id = '{m}' for key share", row("public.messages", m, "key share"))], turns

        for limits in (False, True):
            admin.run(f"update private.plan_settings set enforce = {limits}")
            m = w.say()
            steps, turns = order(m)
            wrong = []
            for n, (name, take, _) in enumerate(steps):
                holder.run("begin")
                holder.run(take)
                editor.run("begin")
                editor.send(edit(m, 1))
                ok = waiting(editor, holder)
                # An advisory lock is waited for by its name, a row by the transaction that has it.
                kind = admin.run(f"select string_agg(locktype, ' ') from pg_locks where pid = {editor.pid} and not granted")
                has = [x for i, (x, _, held) in enumerate(steps) if i != n and admin.run(held) == "1"]
                holder.run("commit")
                r = editor.answer()
                editor.run("rollback")
                if not ok or r != "2" or has != [x for x, _, _ in steps[:n]] or kind != ("advisory" if "advisory" in take else "transactionid"):
                    wrong.append((name, ok, kind, has, r))
            check(f"1. {'limits on' if limits else 'limits off'}: taken in this order, {', '.join(x for x, _, _ in steps)}", not wrong, wrong)
            editor.run("begin")
            r = editor.run(edit(m, 1)), [admin.run(x) for _, _, x in turns]
            free = admin.run(f"select (select count(*) from (select 1 from public.delivery_events where message_id = '{m}' for update skip locked) x) || ' ' || "
                             f"(select count(*) from (select 1 from public.connectors where workspace_id = '{w.ws}' for update skip locked) x)")
            editor.run("rollback")
            check("... and kept to the end; no delivery or connector is", r == ("2", ["1", "1"]) and free == "2 2", (r, free))
        admin.run("update private.plan_settings set enforce = false")
        holder.run("begin")
        n = holder.run(f"select count(*) from (select 1 from public.delivery_events where message_id = '{m}' for update) x")
        r = n, editor.run(edit(m, 1))
        holder.run("commit")
        check("... nor is a delivery that is in use waited for", r == ("2", "2"), r)
        holder.run("begin")
        holder.run(order(m)[0][0][1])
        r = editor.run(edit(m, 2, who=stranger))
        holder.run("commit")
        check("... and who can't read the message waits for nobody", r == "ERROR P0002 message not found", r)
        calm()

        # 2. A bot fetches it, or its start goes to a webhook.
        m = w.say()
        e = events(m)
        later = events(w.say())
        at = int(admin.run(f"select event_seq - 1 from public.delivery_events where id = {e[0]}"))
        editor.run("begin")
        editor.run(edit(m, 1))
        r = texts(first.run(poll(w.t1, at)))
        editor.run("commit")
        check("2. a bot that fetches during the change doesn't wait, gets the text from before, and nothing is passed over", r == {e[0]: "v1", later[0]: "v1"}, r)
        again(m)
        r = texts(first.run(poll(w.t1))), texts(second.run(poll(w.t2))), noted(m)
        check("... after it the other bot gets the new text, and the first one what it had", r == ({e[0]: "v1"}, {e[1]: "v2", later[1]: "v1"}, "v1 v2"), r)
        calm()
        m = w.say()
        e = events(m)
        first.run("begin")
        r = texts(first.run(poll(w.t1))), editor.run(edit(m, 1))
        first.run("commit")
        again(m)
        r = *r, texts(first.run(poll(w.t1)))
        check("changed while a bot has it in hand: the change doesn't wait, and the bot keeps what it got", r == ({e[0]: "v1"}, "2", {e[0]: "v1"}), r)
        calm()

        key = admin.run("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'")
        admin.run(f"""insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
            select '{MAIL}-' || c.agent_id, c.id, 'mention.created', '{{}}', 'https://hook.test.invalid/', vault.create_secret('whsec_x', '{MAIL}-' || c.agent_id), now(), now() + interval '1 hour'
              from public.connectors c where c.workspace_id = '{w.ws}'""")
        claim = f"select public.hub_mcp_webhook_claim('{key}', 50)"
        m = w.say()
        e = events(m)
        second.run("begin")
        r = texts(second.run(claim)), editor.run(edit(m, 1))
        second.run("commit")
        r = *r, texts(first.run(poll(w.t1)))
        check("changed while its start goes to a webhook: the change doesn't wait, and the bot then gets the text that began there",
              r == (dict.fromkeys(e, "v1"), "2", {e[0]: "v1"}), r)
        calm()
        m = w.say()
        e = events(m)
        editor.run("begin")
        editor.run(edit(m, 1))
        r = texts(second.run(claim))
        editor.run("commit")
        check("... a webhook during the change gets the text from before", r == dict.fromkeys(e, "v1"), r)
        calm()

        wrong, firsts = [], {}
        for i in range(60):
            m = w.say()
            e = events(m)
            editor.send(edit(m, 1))
            # The changes come from one session, so the answer that is still to come is that of the second.
            *got, one = together((first, poll(w.t1)), (second, poll(w.t2)), (third, claim), (editor, edit(m, 2)), turn=i)
            r = one, editor.answer(), *map(texts, got)
            kept = dict(x.split("|") for x in admin.run(f"select id, 'v' || handed_version from public.delivery_events where message_id = '{m}'").splitlines())
            sent = dict(x.split("|") for x in admin.run(f"select event_id, 'v' || version from private.mcp_webhook_deliveries where event_id in ({e[0]}, {e[1]})").splitlines())
            good = r == ("2", "3", {e[0]: kept[str(e[0])]}, {e[1]: kept[str(e[1])]}, {x: sent[str(x)] for x in e})
            if not good:
                wrong.append((r, kept, sent))
            for got in kept.values():
                firsts[got] = firsts.get(got, 0) + 1
            calm()
        check("60 times at the same moment: everybody gets a text, the one that is noted for them, and both changes are through", not wrong, wrong[:3])
        print(f"      first fetched as: {dict(sorted(firsts.items()))}")

        # 3. A bot asks for an approval.
        def ask(event):
            return f"select public.hub_request_approval('{w.t1}', null, null, {event}, 'May I?', null, null, null)->>'status'"

        def locks(m):
            return admin.run(f"select count(*) from private.message_locks where message_id = '{m}'")

        m = w.say()
        first.run(poll(w.t1))
        editor.run("begin")
        editor.run(edit(m, 1))
        second.send(ask(events(m)[0]))
        ok = waiting(second, editor)
        editor.run("commit")
        r = second.answer(), text_of(m), locks(m), editor.run(edit(m, 2))[:26]
        check("3. a request for approval waits for the change, and rests on the new text", ok and r == ("pending", f"2 {w.both} v2", "1", "ERROR 55000 edit_approval:"), (ok, r))
        calm()
        m = w.say()
        first.run(poll(w.t1))
        second.run("begin")
        second.run(ask(events(m)[0]))
        editor.send(edit(m, 1))
        ok = waiting(editor, second)
        second.run("commit")
        r = editor.answer()[:26], text_of(m)
        check("... is the request first, the change waits and is refused", ok and r == ("ERROR 55000 edit_approval:", f"1 {w.both} v1"), (ok, r))
        calm()
        wrong = []
        for i in range(30):
            m = w.say()
            first.run(poll(w.t1))
            changed, asked = together((editor, edit(m, 1)), (second, ask(events(m)[0])), turn=i)
            late = editor.run(edit(m, 2))
            if (changed != "2" and not changed.startswith("ERROR 55000 edit_approval:")) or asked != "pending" or locks(m) != "1" \
                    or text_of(m)[:1] != ("2" if changed == "2" else "1") or not late.startswith("ERROR 55000 edit_approval:"):
                wrong.append((changed, asked, late))
            calm()
        check("... 30 times at the same moment: one of the two, and never changed after", not wrong, wrong[:3])

        # 4. It is made a task: its title is what the message says.
        def add(m, bot="null"):
            return f"select public.hub_task_add('{owner}', '{m}', null, null, {bot})->>'title'"

        def title(m):
            return admin.run(f"select title from public.tasks where source_message_id = '{m}'")

        for bot in ("null", f"'{w.b1}'"):
            m = w.say("do v1")
            editor.run("begin")
            editor.run(edit(m, 1, "do v2"))
            second.send(add(m, bot))
            ok = waiting(second, editor)
            editor.run("commit")
            r = second.answer(), title(m), admin.run("select string_agg(private.message_text(g), ' ') from public.tasks t join public.messages g on g.id = t.message_id "
                                                     f"where t.source_message_id = '{m}'"), editor.run(edit(m, 2, "do v3"))[:22]
            check(f"4. a task made {'from' if bot == 'null' else 'and given from'} a message that is being changed waits, and has the new text", ok and r[:2] == ("do v2", "do v2")
                  and ("do v2" in r[2] if bot != "null" else r[2] == "") and "v1" not in r[2] and r[3] == "ERROR 55000 edit_task:", (ok, r))
        m = w.say("do v1")
        second.run("begin")
        second.run(add(m))
        editor.send(edit(m, 1, "do v2"))
        ok = waiting(editor, second)
        second.run("commit")
        r = editor.answer()[:22], title(m), text_of(m)
        check("... is the task first, the change waits and is refused", ok and r == ("ERROR 55000 edit_task:", "do v1", "1 do v1"), (ok, r))
        m = w.say("do v1")
        second.run("begin")
        second.run(add(m))
        editor.send(edit(m, 1, "do v2"))
        ok = waiting(editor, second)
        second.run("rollback")
        r = editor.answer()
        check("... and a task that comes to nothing stops no change", ok and r == "2", (ok, r))
        wrong = []
        for i in range(40):
            m = w.say("do v1")
            changed, added = together((editor, edit(m, 1, "do v2")), (second, add(m, f"'{w.b1}'" if i % 4 > 1 else "null")), turn=i)
            if not (changed, added, title(m), text_of(m)) in (("2", "do v2", "do v2", "2 do v2"), (changed if changed.startswith("ERROR 55000 edit_task:") else "", "do v1", "do v1", "1 do v1")):
                wrong.append((changed, added, title(m), text_of(m)))
            if i % 10 == 9:
                calm()
        check("... 40 times at the same moment: the title is always what the message says", not wrong, wrong[:3])
        admin.run(f"delete from public.tasks where workspace_id = '{w.ws}'")
        calm()

        # 5. Two changes at once: two devices of one person.
        m = w.say()
        editor.run("begin")
        editor.run(edit(m, 1, "one"))
        second.send(edit(m, 1, "two"))
        ok = waiting(second, editor)
        editor.run("commit")
        r = second.answer()[:26], text_of(m)
        check("5. a change that began with the same text waits, and is refused", ok and r == ("ERROR 55000 edit_conflict:", "2 one"), (ok, r))
        wrong = []
        for i in range(30):
            m = w.say()
            same = i % 3 == 0  # the same call sent twice
            r = together((editor, edit(m, 1, "one")), (second, edit(m, 1, "one" if same else "two")), turn=i)
            good = ["2", "2"] if same else ["2", "ERROR 55000 edit_conflict:"]
            kept = admin.run(f"select count(*) || ' ' || max(body) from private.message_versions where message_id = '{m}'")
            if sorted(x[:26] for x in r) != good or kept != f"1 {w.both} v1" or (not same and text_of(m) != ("2 one" if r[0] == "2" else "2 two")):
                wrong.append((same, r, kept, text_of(m)))
            if i % 10 == 9:
                calm()
        check("... 30 times at the same moment: one is through, or both when they say the same, and one earlier text is kept", not wrong, wrong[:3])
        calm()
        many = [w.say(channel=w.side) for _ in range(32)]
        takers = (editor, second, third, first)
        for n, m in enumerate(many):
            takers[n % 4].send(edit(m, 1))
        r = [takers[n % 4].answer() for n in range(32)]
        limit = [x for x in r if x.startswith("ERROR 54000 edit_rate:")]
        check("32 messages from four devices at once: 20 are changed, the rest is told to wait", r.count("2") == 20 and len(limit) == 12, r)
        calm()

        # 6. Bots answer it. An answer has its account's turn and its bots before it gets to the message.
        admin.run("update private.plan_settings set human_messages_per_minute = 100000")
        for limits in (True, False):
            admin.run(f"update private.plan_settings set enforce = {limits}")
            m = w.say()
            e = events(m)
            first.run(poll(w.t1))
            other = admin.run(f"select id from public.connectors where agent_id = '{w.b2}'")
            holder.run("begin")
            holder.run(f"select 1 from public.connectors where id = '{other}' for update")
            first.send(answer(w.t1, e[0], f"@{w.bots[1][1]} go on"))
            ok = waiting(first, holder)
            editor.send(edit(m, 1))
            # With the limits on the answer has the turn by now. Without them it has nothing, but the message itself.
            ok = waiting(editor, first) and ok
            holder.run("commit")
            r = first.answer(), editor.answer()
            check(f"6. limits {'on' if limits else 'off'}: the change waits for an answer that is on its way, and not the answer for it", ok and r == ("1", "2"), (ok, r))
            calm()

        def dead(*got):
            return [x for x in got if x.startswith("ERROR 40P01")]

        def soup(name, rounds, extra, before=lambda: None, flips=False):
            """Changes, two answers that wake the other bot and a person who answers in the thread, and something more. flips:
            bots that began while the limits were off have no turn, and can meet those that began after, without the change."""
            wrong = []
            for i in range(rounds):
                before()
                m = w.say()
                e = events(m)
                if len(e) == 2:
                    first.run(poll(w.t1))
                    second.run(poll(w.t2))
                    bots = [(first, answer(w.t1, e[0], f"@{w.bots[1][1]} go on")), (second, answer(w.t2, e[1], f"@{w.bots[0][1]} go on"))]
                else:
                    bots = []
                reply = (f"insert into public.messages (workspace_id, channel_id, thread_root_id, reply_to_id, sender_kind, sender_user_id, body) "
                         f"values ('{w.ws}', '{w.ch}', '{m}', '{m}', 'human', '{owner}', '{w.both} me too') returning 1")
                r = together((editor, edit(m, 1)), *bots, (third, reply), (fourth, extra(i, m)), turn=i)
                if text_of(m) != f"{'2' if r[0] == '2' else '1'} {w.both} v{'2' if r[0] == '2' else '1'}" or r[0] != "2" or dead(*r) and not flips:
                    wrong.append(r)
                calm()
            check(name, not wrong, wrong[:3])

        soup("... 40 times, limits off, with messages that are swept: no deadlock, every change is through", 40, lambda i, m: "select public.hub_sweep()")
        admin.run("update private.plan_settings set enforce = true")

        def unpause():
            admin.run(f"update public.agents set plan_pause = null, plan_resumed_at = clock_timestamp() where workspace_id = '{w.ws}'")

        soup("... 40 times, limits on, while private.plan_sweep looks at the plans", 40, lambda i, m: "select private.plan_sweep()", unpause)
        admin.run("update private.plan_settings set bot_messages_per_hour = 1")
        n = admin.run(f"select count(*) from public.audit_log where workspace_id = '{w.ws}' and action = 'agent.plan_paused'")

        def nearly():
            """Both bots are one message from their pause."""
            unpause()
            for b, t in ((w.b1, w.t1), (w.b2, w.t2)):
                admin.run(f"select public.hub_send_message('{t}', '{w.ch}', 'one', null, null, 'text')")
        soup("... 40 times, and each answer pauses its bot", 40, lambda i, m: "select private.plan_sweep()", nearly)
        n = int(admin.run(f"select count(*) from public.audit_log where workspace_id = '{w.ws}' and action = 'agent.plan_paused'")) - int(n)
        check("... they were paused", n >= 40, n)
        soup("... 40 times, while the limits go off and on: every change is through", 40, lambda i, m: f"update private.plan_settings set enforce = {i % 2 == 1}", nearly, flips=True)
        admin.run(f"update private.plan_settings set ({plan_columns}) = ({was_plan})")
        admin.run("update private.plan_settings set enforce = false")
        unpause()
        sign_in(fourth, amy)
        soup("... 30 times, while somebody reacts to it", 30, lambda i, m: f"insert into public.message_reactions (message_id, user_id, emoji) values ('{m}', '{amy}', '👍') returning 1")
        fourth.run("select set_config('request.jwt.claims', '', false)")

        # 7. Its place, its author.
        def archive(on):
            return f"select public.hub_archive_channel('{owner}', '{w.side}', {on})->>'changed'"

        m = w.say(channel=w.side)
        editor.run("begin")
        editor.run(edit(m, 1))
        second.send(archive(True))
        ok = waiting(second, editor)
        editor.run("commit")
        r = second.answer(), text_of(m), editor.run(edit(m, 2))[:29]
        check("7. archiving the channel waits for the change, and there is none after", ok and r == ("true", f"2 {w.both} v2", "ERROR 55000 channel_archived:"), (ok, r))
        second.run(archive(False))
        second.run("begin")
        second.run(archive(True))
        editor.send(edit(m, 2))
        ok = waiting(editor, second)
        second.run("commit")
        r = editor.answer()[:29], text_of(m)
        check("... is it first, the change waits and is refused", ok and r == ("ERROR 55000 channel_archived:", f"2 {w.both} v2"), (ok, r))
        second.run(archive(False))
        calm()

        remove = f"select public.hub_remove_member('{owner}', '{w.ws}', '{amy}')->>'previous_role'"
        admin.run(f"update public.connectors set paired_by = '{amy}' where agent_id = '{w.b2}'")
        m = w.say()
        second.run(poll(w.t2))
        editor.run("begin")
        editor.run(edit(m, 1))
        first.send(remove)
        ok = waiting(first, editor)
        editor.run("rollback")
        r = [first.answer()]
        # Back, and the other way round.
        again_in = (f"insert into public.workspace_members (workspace_id, user_id, role) values ('{w.ws}', '{amy}', 'member'); "
                    f"insert into public.channel_members (workspace_id, channel_id, kind, user_id) values ('{w.ws}', '{w.ch}', 'human', '{amy}'), ('{w.ws}', '{w.side}', 'human', '{amy}')")
        r.append(editor.run(edit(m, 1)))
        admin.run(again_in)
        check("removing the author waits for the change; who is removed finds no message", ok and r == ["member", "ERROR P0002 message not found"], (ok, r))
        first.run("begin")
        first.run(remove)
        editor.send(edit(m, 1))
        ok = waiting(editor, first)
        first.run("commit")
        r = editor.answer(), text_of(m)
        check("... is the removal first, the change waits and is refused", ok and r == ("ERROR P0002 message not found", f"1 {w.both} v1"), (ok, r))

        # A new one for each, and everything at once: deliveries are open, answers and changes on their way.
        def delete_channel(w):
            return f"select public.hub_delete_channel(p_user_id => '{owner}', p_channel_id => '{w.side}', p_name => 'side')->>'deleted'"

        for what, gone in (("channel", delete_channel), ("workspace", lambda w: f"delete from public.workspaces where id = '{w.ws}' returning 'true'")):
            world = w = World()
            m = w.say(channel=w.side)
            editor.run("begin")
            editor.run(edit(m, 1))
            fourth.send(gone(w))
            ok = waiting(fourth, editor)
            editor.run("commit")
            r = fourth.answer(), editor.run(edit(m, 2)), admin.run(f"select count(*) from private.message_versions where message_id = '{m}'")
            check(f"deleting the {what} waits for the change, and takes all the texts", ok and r == ("true", "ERROR P0002 message not found", "0"), (ok, r))
            world = w = World()
            m = w.say(channel=w.side)
            fourth.run("begin")
            fourth.run(gone(w))
            editor.send(edit(m, 1))
            ok = waiting(editor, fourth)
            fourth.run("commit")
            r = editor.answer()
            check("... is it first, the change waits, and there is no message", ok and r == "ERROR P0002 message not found", (ok, r))
            wrong = []
            for i in range(12):
                world = w = World()
                m = w.say(channel=w.side)
                e = events(m)
                first.run(poll(w.t1))
                # A page deletes a workspace without taking what its bots hold: they are left out of that one.
                bots = [(first, answer(w.t1, e[0], "done")), (second, poll(w.t2))] if what == "channel" else []
                r = together((editor, edit(m, 1)), (fourth, gone(w)), *bots, turn=i)
                if r[0] not in ("2", "ERROR P0002 message not found") or r[1] != "true" or dead(*r):
                    wrong.append(r)
                admin.run(f"delete from public.workspaces where id = '{w.ws}'")
            check(f"... 12 times at the same moment{', while a bot answers and one fetches' if what == 'channel' else ''}: no deadlock", not wrong, wrong[:3])

        # 8. Keys. They are in use for all of the database, until the end. messages_seal takes 500 at a time, the oldest first.
        admin.run(f"delete from public.workspaces where id in ({ours})")
        world = w = World()
        keys = []

        def new_key():
            keys.append(admin.run("select key_id from private.message_key_new()"))
            return f"select private.message_key_use('{keys[-1]}')"

        seal = "select private.messages_seal()"
        m = w.say()
        editor.run("begin")
        editor.run(edit(m, 1))
        admin.run(new_key())
        fourth.send(seal)
        ok = waiting(fourth, editor)
        editor.run("commit")
        fourth.answer()
        r = text_of(m), admin.run(f"select body = '' and body_key = '{keys[0]}' from public.messages where id = '{m}'")
        check("8. encrypting waits for the change, and takes the new text", ok and r == (f"2 {w.both} v2", "t"), (ok, r))
        while fourth.run(seal) != "0":
            pass
        said = {}
        wrong = []
        for i in range(8):
            news = [w.say(channel=w.side) for _ in range(4)]
            said.update({m: 1 for m in news})
            use = new_key()
            # The next key comes into use, then all moves to it, while texts are changed under the one or the other.
            fourth.send(use)
            for _ in range(3):
                fourth.send(seal)
            pairs = [(editor, news[0]), (first, news[1]), (second, news[2]), (third, news[3])]
            for v in (1, 2):
                for s, m in pairs:
                    s.send(edit(m, v))
            got = [fourth.answer() for _ in range(4)] + [s.answer() for _ in (1, 2) for s, _ in pairs]
            if [x for x in got if x.startswith("ERROR")]:
                wrong.append(got)
            for m in news:
                said[m] = 3
            while fourth.run(seal) != "0":
                pass
            if len(keys) > 1:
                r = admin.run(f"select private.message_key_drop('{keys[-2]}')")
                if r.startswith("ERROR"):
                    wrong.append(r)
            calm()
        check("... 8 times, 8 changes while a new key comes into use and everything moves to it: no deadlock, and the old key can go", not wrong, wrong[:3])
        sign_in(fourth, owner)
        r = {m: fourth.run(f"select string_agg(right(body, 2), ' ') from public.message_versions('{m}')") for m in said}
        check("... every text of every message is there", len(r) == 32 and set(r.values()) == {"v1 v2 v3"}, set(r.values()))
    finally:
        for s in sessions[1:]:
            s.p.stdin.close()
            s.p.wait(20)
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
        admin.run("select private.message_key_stop()")
        while admin.run("select private.messages_unseal()") not in ("0", ""):
            pass
        admin.run("with k as (delete from private.message_keys returning secret_id) delete from vault.secrets where id in (select secret_id from k)")
        admin.run(f"delete from vault.secrets where name like '{MAIL}%'")
        admin.run(f"update private.plan_settings set ({plan_columns}) = ({was_plan})")
        admin.run(f"update private.plan_settings set enforced_at = (select x.at from (select {was_plan}) x (e, at, b, h))::timestamptz")
        admin.run(f"update private.edit_settings set (enabled, since) = ({was_edit})")
        resume_jobs(admin, jobs)
        resume_jobs(admin, webhooks)
    left = admin.run(f"select (select count(*) from vault.secrets where name like '{MAIL}%' or name like 'botdle_message_key_%') || ' ' || (select count(*) from private.mcp_subscriptions where id like '{MAIL}%') "
                     f"|| ' ' || (select count(*) from auth.users where email like '{MAIL}%') || ' ' || (select count(*) from public.workspaces where owner_id = '{owner}') || ' ' || (select count(*) from private.message_keys)")
    back = (admin.run("select quote_literal(enabled) || ', ' || quote_literal(since) from private.edit_settings") == was_edit,
            admin.run(f"select count(*) from cron.job where not active and jobid in ({jobs}, {webhooks})"), admin.run("select enforce from private.plan_settings"))
    check("nothing of this is left in the database, and the settings are as they were", left == "0 0 0 0 0" and back == (True, "0", "ft"["t" in was_plan.split(",")[0]]), (left, back))
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
