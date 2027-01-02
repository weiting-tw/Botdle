"""A bot's message that reaches a limit of its owner's plan, while another message is on its way,
on a scratch database. The first one pauses bots, so it needs them for itself:

  1. the same bot sends two at once
  2. it mentions a bot that someone mentions together with it
  3. its answer mentions a bot, and someone mentions it; in the channel, and in a thread
  4. the last message of the month pauses all the bots of the account: one of them sends too,
     or is mentioned
  5. two bots of two people mention each other, and both reach their limit

And the built-in @echo, which fetches what it was asked and answers in the same transaction,
while someone mentions it:

  6. another bot of the same account, with no limit reached
  7. a bot of someone whose own @echo is next in the same run, with no limit reached
  8. a person, and the answer reaches the limit of the hour, or the last of the month

And several paused bots that go on at once, while a message is on its way:

  10. plan_sweep, or switching the limits off: a bot that wakes another, a person who mentions two
      bots of two accounts, and the two jobs together
  11. the limits go on while a message is on its way, and another follows
  12. a bot asks for a channel or makes one, and another bot of the account sends the last message of
      the month, or the plans are looked at
  13. an approval makes a channel, and a message reaches the hour, or is of the person who decides
  14. what an approval request or a text only seems to mention is not waited for
  15. the built-in bot waits neither to fetch nor to say that it is there
  16. a pause that is left while the limits are off is cleared
  17. everything at once, in the channel and in threads, while bots are paused and go on, plans change,
      tasks are deleted, channels are asked for and made, and the limits go off and on

Both messages get through or are told why not, nobody gets past the limit, and the bots are paused
as when nothing else is going on. In every one a third session holds something the first one needs,
or both, until both are seen waiting for it or for each other, or the second is through, so the
order is always the same. The jobs of the database that take the same bots every minute or more
often are off meanwhile.

Two sessions need committed rows, so this makes throwaway workspaces and deletes them at the end,
and switches the plan limits on for the whole database meanwhile. Never point it at the hosted
project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/usage_limit_race.py
"""
import os
import random
import sys
import threading
import time

from member_removal_race import Session, check, results

MAIL = f"usage-race-{os.getpid()}-{int(time.time())}"


def blocked_by(ask, s, *others):
    """Is `s` held up by some of `others`, and by nobody else? That it waits is not enough: the database's own
    jobs take the same rows for a moment."""
    by = ask.run(f"select array_to_string(pg_blocking_pids({s.pid}), ' ')").split()
    return bool(by) and set(by) <= {x.pid for x in others}


def pause_jobs(ask):
    """The database's own jobs that come every minute or more often and take bots, connectors or tasks: off, once
    none of them is running. For resume_jobs."""
    jobs = ask.run("select string_agg(jobid::text, ', ') from cron.job where active "
                   "and jobname in ('botdle-hub-sweep', 'botdle-task-sweep', 'botdle-hosted-echo')") or "0"
    ask.run(f"select cron.alter_job(jobid, active := false) from cron.job where jobid in ({jobs})")
    for _ in range(200):
        if ask.run(f"select count(*) from cron.job_run_details where status in ('starting', 'running') and jobid in ({jobs})") == "0":
            break
        time.sleep(0.05)
    return jobs


def resume_jobs(ask, jobs):
    ask.run(f"select cron.alter_job(jobid, active := true) from cron.job where jobid in ({jobs})")


def main():
    admin, holder, first, second, cron = (Session() for _ in range(5))
    for s in (first, second):
        s.run("set role service_role")

    def waits_for(s, *others):
        """`s` comes to wait for some of `others`, and for nobody else."""
        for _ in range(200):
            if blocked_by(admin, s, *others):
                return True
            time.sleep(0.05)
        return False

    def waits_or_ends(s, before, *others):
        """The same, or its statement, sent after `before`, has ended."""
        for _ in range(200):
            if blocked_by(admin, s, *others) or admin.run(
                    f"select state like 'idle%' and query_start > '{before}' from pg_stat_activity where pid = {s.pid}") == "t":
                return True
            time.sleep(0.05)
        return False

    def user():
        return admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                         "'authenticated' from (select gen_random_uuid() u) x returning id")

    class World:
        """A workspace with three bots, in the order of their ids; `owners` says whose each is."""

        def __init__(self, *owners):
            self.boss = owners[0]
            self.ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('Race', '{self.boss}') returning id")
            self.ch = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{self.ws}', 'general', '{self.boss}') returning id")
            for who in set(owners) - {self.boss}:
                admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{self.ws}', '{who}', 'admin')")
            made = []
            for i in range(3):
                token = admin.run(f"select public.hub_pair_token(public.hub_connect_create('{self.boss}', '{self.ws}', 'r{i}', null, "
                                  f"array['{self.ch}']::uuid[], '[]')->>'connect_code')->>'token'")
                made.append((admin.run(f"select id from public.agents where workspace_id = '{self.ws}' and handle = 'r{i}'"), f"r{i}", token))
            self.bots = sorted(made)
            for (bot, _, token), who in zip(self.bots, owners):
                admin.run(f"update public.agents set created_by = '{who}', audience = 'members' where id = '{bot}'")
                # Used just now: the calls below don't write to it.
                admin.run(f"update public.connector_credentials set last_used_at = now() where token_hash = private.hub_sha256('{token}')")

        def post(self, i, text, event=None):
            where = f"null, '{text}', null, {event}" if event else f"'{self.ch}', '{text}', null, null"
            return f"select public.hub_send_message('{self.bots[i][2]}', {where}, 'text')->>'message_id'"

        def say(self, text, thread=None):
            return ("insert into public.messages (workspace_id, channel_id, thread_root_id, sender_kind, sender_user_id, type, body) "
                    f"values ('{self.ws}', '{self.ch}', {f"'{thread}'" if thread else 'null'}, 'human', '{self.boss}', 'text', '{text}') returning id")

        def at(self, *which):
            return " ".join("@" + self.bots[i][1] for i in which)

        def paused(self):
            return admin.run(f"select string_agg(coalesce(plan_pause, '-'), ' ' order by id) from public.agents where workspace_id = '{self.ws}'")

        def notices(self):
            return admin.run(f"select coalesce(string_agg(meta->>'event', ' ' order by created_at), '') from public.messages "
                             f"where workspace_id = '{self.ws}' and sender_kind = 'system' and meta->>'event' in ('bot_rate_paused', 'bot_quota_reached')")

        def sent(self, i):
            return int(admin.run(f"select count(*) from public.messages where sender_agent_id = '{self.bots[i][0]}'"))

        def woke(self, msg):
            """The state of each bot's event for the message."""
            return admin.run("select coalesce(string_agg(a.handle || ' ' || d.state, ', ' order by a.id), '') from public.delivery_events d "
                             f"join public.agents a on a.id = d.agent_id where d.message_id = '{msg}'")

        def both(self, one, two, hold):
            """`one` waits for a connector of the bots `hold`, then `two` comes. Did both wait, and what each got."""
            holder.run("begin")
            holder.run("select 1 from public.connectors where agent_id in (%s) for update" % ", ".join(f"'{self.bots[i][0]}'" for i in hold))
            first.send(one)
            waited = waits_for(first, holder)
            second.send(two)
            waited = waited and waits_for(second, holder, first)
            holder.run("rollback")
            return waited, first.answer(), second.answer()

    def echo(w):
        """The built-in bot in the channel, asked by the owner. The job that runs it doesn't see the question."""
        admin.run(f"select public.hub_enable_hosted_echo('{w.boss}', '{w.ws}', array['{w.ch}']::uuid[])")
        bot = admin.run(f"select a.id from public.agents a join public.connectors c on c.agent_id = a.id "
                        f"join private.hosted_connectors h on h.connector_id = c.id where a.workspace_id = '{w.ws}'")
        handle = admin.run(f"update public.agents set audience = 'members' where id = '{bot}' returning handle")
        admin.run("begin")
        asked = admin.run(w.say(f"@{handle} hello"))
        event = admin.run(f"update public.delivery_events set next_attempt_at = 'infinity' where message_id = '{asked}' returning id")
        admin.run("commit")
        return bot, handle, event

    def answer(events, hold, two):
        """The built-in bots answer `events` and wait for the row `hold` when they have fetched; meanwhile `two` is sent. As `both`."""
        holder.run("begin")
        holder.run(f"select 1 from {hold} for update")
        cron.run("begin")
        cron.run(f"update public.delivery_events set next_attempt_at = null where id in ({', '.join(events)})")
        cron.send("select private.hosted_echo_run()")
        waited = waits_for(cron, holder)
        second.send(two)
        waited = waited and waits_for(second, holder, cron)
        holder.run("rollback")
        ran = cron.answer()
        cron.run("commit")
        return waited, ran, second.answer()

    def state(event):
        return admin.run(f"select state from public.delivery_events where id = {event}")

    def fine(got):
        return got[0] and not any(x.startswith("ERROR") for x in got[1:])

    settings = admin.run("select enforce || ' ' || human_messages_per_minute || ' ' || bot_messages_per_hour from private.plan_settings").split()
    plan = admin.run("select bot_messages_per_month || ' ' || connection_units from private.plans where id = 'free'").split()

    def limits(hour=100000, month=100000):
        admin.run(f"update private.plan_settings set enforce = true, human_messages_per_minute = 100000, bot_messages_per_hour = {hour}")
        admin.run(f"update private.plans set bot_messages_per_month = {month}, connection_units = 1000 where id = 'free'")

    jobs = pause_jobs(admin)
    try:
        # 1. One an hour: the second message reaches it. Its bot comes before the one it mentions, or after.
        limits(hour=1)
        for me, other in ((0, 1), (1, 0)):
            w = World(*[user()] * 3)
            admin.run(w.post(me, "one"))
            got = w.both(w.post(me, f"{w.at(other)} two"), w.post(me, "three"), [other])
            check(f"the same bot twice ({me}, {other}): one gets through, the other is told that the bot is paused",
                  got[0] and not got[1].startswith("ERROR") and got[2].startswith("ERROR 54000 plan_limit: this bot is paused"), got)
            check("... nothing gets past the limit, and it is paused and told about once",
                  (w.sent(me), w.paused(), w.notices()) == (2, "rate - -" if me == 0 else "- rate -", "bot_rate_paused"), (w.sent(me), w.paused(), w.notices()))

        # 2.
        w = World(*[user()] * 3)
        admin.run(w.post(0, "one"))
        got = w.both(w.post(0, f"{w.at(1, 2)} two"), w.say(f"{w.at(0, 1)} hello"), [2])
        check("it mentions a bot that a person mentions together with it: both are sent", fine(got), got)
        check("... it is paused, and the person's message wakes only the other one",
              w.paused() == "rate - -" and w.notices() == "bot_rate_paused" and w.woke(got[2]) == f"{w.bots[1][1]} dispatched"
              and w.woke(got[1]) == f"{w.bots[1][1]} dispatched, {w.bots[2][1]} dispatched", (w.paused(), w.woke(got[1]), w.woke(got[2])))

        # 3. In a thread, its answer is in the thread too.
        for where in ("", " in a thread"):
            w = World(*[user()] * 3)
            root = admin.run(w.say("about this")) if where else None
            asked = admin.run(w.say(f"{w.at(0)} please", root))
            event = admin.run(f"select id from public.delivery_events where message_id = '{asked}'")
            admin.run(w.post(0, "one"))
            got = w.both(w.post(0, f"{w.at(1)} two", event), w.say(f"{w.at(0, 2)} hello", root), [1])
            check(f"its answer{where} mentions a bot, a person mentions it: both are sent", fine(got), got)
            check("... the answer counts, and the bot is paused before the next message",
                  w.woke(asked) == f"{w.bots[0][1]} replied" and w.paused() == "rate - -" and w.woke(got[1]) == f"{w.bots[1][1]} dispatched"
                  and w.woke(got[2]) == f"{w.bots[2][1]} dispatched"
                  and admin.run(f"select count(*) from public.messages where id in ('{got[1]}', '{got[2]}') and thread_root_id is not distinct from {f"'{root}'" if root else 'null'}") == "2",
                  (w.woke(asked), w.paused(), w.woke(got[1]), w.woke(got[2])))

        # 4. Two a month. The third bot is someone else's: those of the account are not woken any more.
        limits(month=2)
        for mine, other in (((0, 1), 2), ((1, 2), 0)):
            one, two = user(), user()
            w = World(*(two if i == other else one for i in range(3)))
            admin.run(w.post(mine[0], "one"))
            got = w.both(w.post(mine[0], f"{w.at(other)} two"), w.post(mine[1], "three"), [other])
            check(f"the last message of the month, and one of another bot {mine}: that one is told that they are used up",
                  got[0] and not got[1].startswith("ERROR") and got[2].startswith("ERROR 54000 plan_limit: the bot messages of its owner"), got)
            check("... all bots of the account are paused and it is told once",
                  (w.sent(mine[0]), w.sent(mine[1]), w.paused(), w.notices()) == (2, 0, "quota quota -" if other == 2 else "- quota quota", "bot_quota_reached"),
                  (w.sent(mine[0]), w.sent(mine[1]), w.paused(), w.notices()))
        one, two = user(), user()
        w = World(one, one, two)
        admin.run(w.post(0, "one"))
        got = w.both(w.post(0, f"{w.at(2)} two"), w.say(f"{w.at(1, 2)} hello"), [2])
        check("the last message of the month, and a person mentions another bot of the account: both are sent", fine(got), got)
        check("... the bots of the account are paused, and the person's message wakes only the other one",
              w.paused() == "quota quota -" and w.woke(got[2]) == f"{w.bots[2][1]} dispatched", (w.paused(), w.woke(got[1]), w.woke(got[2])))

        # 5.
        limits(hour=1)
        one, two = user(), user()
        w = World(one, two, two)
        admin.run(w.post(0, "one"))
        admin.run(w.post(1, "one"))
        got = w.both(w.post(0, f"{w.at(1)} two"), w.post(1, f"{w.at(0)} two"), [0, 1])
        check("two bots of two people mention each other: both are sent", fine(got), got)
        check("... and both are paused", w.paused() == "rate rate -" and w.notices() == "bot_rate_paused bot_rate_paused", (w.paused(), w.notices()))

        # 6.
        limits()
        w = World(*[user()] * 3)
        _, handle, event = echo(w)
        got = answer([event], f"public.channels where id = '{w.ch}'", w.post(0, f"@{handle} hi"))
        check("the built-in bot answers, and another bot of the account mentions it: both are sent",
              fine(got) and state(event) == "replied" and w.woke(got[2]).startswith(handle), (got, state(event)))

        # 7. The bot is in the first one's workspace. Whichever comes first in the run.
        one, two = user(), user()
        w, other = World(two, one, one), World(one, one, one)
        _, handle, event = echo(w)
        _, _, next_one = echo(other)
        got = answer([event, next_one], f"public.channels where id = '{w.ch}'", w.post(1, f"@{handle} hi"))
        check("the built-in bots of two people answer, and a bot of the second mentions the first: both are sent",
              fine(got) and state(event) == "replied" and w.woke(got[2]).startswith(handle), (got, state(event)))
        admin.run("select private.hosted_echo_run()")
        check("... and the second one has answered after the next run", state(next_one) == "replied", state(next_one))

        # 8. Held where the answer is counted. For the month, a bot that comes before @echo is asked too.
        limits(hour=1)
        w = World(*[user()] * 3)
        bot, handle, event = echo(w)
        admin.run(f"insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, type, body) values ('{w.ws}', '{w.ch}', 'agent', '{bot}', 'text', 'one')")
        got = answer([event], f"private.bot_message_usage where user_id = '{w.boss}'", w.say(f"@{handle} again"))
        check("the built-in bot's answer reaches the limit of the hour, and a person mentions it: both are sent", fine(got) and state(event) == "replied", (got, state(event)))
        check("... it is paused and told about once, and not asked again", (admin.run(f"select plan_pause from public.agents where id = '{bot}'"), w.notices(), w.woke(got[2])) == ("rate", "bot_rate_paused", ""),
              (w.paused(), w.notices(), w.woke(got[2])))
        while True:
            limits(month=2)
            w = World(*[user()] * 3)
            bot, handle, event = echo(w)
            if w.bots[0][0] < bot:
                break
        admin.run(w.post(1, "one"))
        got = answer([event], f"private.bot_message_usage where user_id = '{w.boss}'", w.say(f"{w.at(0)} @{handle} again"))
        check("the built-in bot's answer is the last of the month, and a person mentions it and another bot: both are sent", fine(got) and state(event) == "replied", (got, state(event)))
        check("... all bots are paused and it is told once", (w.paused(), w.notices()) == ("quota quota quota quota", "bot_quota_reached"), (w.paused(), w.notices()))

        # 9. No turn without plan limits, for either.
        limits()

        def turns(on):
            admin.run(f"update private.plan_settings set enforce = {on}")
            w = World(*[user()] * 3)
            _, _, event = echo(w)
            found = []
            for sql in (w.post(0, "hi"), f"update public.delivery_events set next_attempt_at = null where id = {event}; select private.hosted_echo_run()"):
                cron.run("begin")
                cron.run(sql)
                found.append(cron.run("select count(*) from pg_locks l, hashtextextended('botdle.bot_messages.%s', 0) k where l.pid = pg_backend_pid() "
                                      "and l.locktype = 'advisory' and l.objsubid = 1 and (l.classid::bigint << 32) + l.objid::bigint = k" % w.boss))
                cron.run("rollback")
            return found
        got = turns("true"), turns("false")
        check("a bot and the built-in one take the account's turn, and none while plan limits are off", got == (["1", "1"], ["0", "0"]), got)

        # 10. Bots are paused, and the job lets them go on.
        limits()

        def paused_in(owners, *order):
            """A workspace whose bots are the only ones paused, their rows one after the other as in `order`: a job
            that reads the table meets them so, and nothing that a check before this one left behind. The table is
            written anew with these rows first, so that it doesn't matter where there was room in it."""
            admin.run("update public.agents set plan_pause = null, plan_paused_at = null where plan_pause is not null")
            w = World(*owners)
            ids = [w.bots[i][0] for i in order]
            listed = ", ".join(f"'{x}'" for x in ids)
            for sql in (f"update public.agents set plan_pause = 'connections' where id in ({listed})",
                        f"create index agents_in_turn on public.agents (array_position(array[{listed}]::uuid[], id))",
                        "cluster public.agents using agents_in_turn",
                        "drop index public.agents_in_turn"):
                done = admin.run(sql)
                if done.startswith("ERROR"):
                    raise RuntimeError(done)
            if admin.run("select string_agg(id::text, ' ' order by ctid) from public.agents where plan_pause is not null").split() != ids:
                raise RuntimeError("the rows of the bots are not in that order")
            return w
        sweep, off = "select private.plan_sweep()", "update private.plan_settings set enforce = false"

        def meets(hold, one, job):
            """`one` waits for `hold`, then the job comes, and waits too or is through: with no bot held there is
            nothing to wait for. Did they, and what each got."""
            holder.run("begin")
            holder.run(hold)
            first.send(one)
            waited = waits_for(first, holder)
            before = cron.run("select now()")
            cron.send(job)
            waited = waited and waits_or_ends(cron, before, holder, first)
            holder.run("rollback")
            return waited, first.answer(), cron.answer()
        for name, job in (("the plans are looked at", sweep), ("the limits are switched off", off)):
            for me, other in ((1, 0), (0, 1)):
                # It waits where it is counted, and then for the bot it wakes.
                for at, hold in (("counted", "private.bot_message_usage where user_id = '{0.boss}'"), ("there", "public.connectors where agent_id = '{1}'")):
                    w = paused_in([user()] * 3, 0, 1, 2)
                    admin.run(f"insert into private.bot_message_usage (user_id, month, plan_id, messages) values ('{w.boss}', private.usage_month(now()), 'free', 1)")
                    got = meets(f"select 1 from {hold.format(w, w.bots[other][0])} for update", w.post(me, f"{w.at(other)} hi"), job)
                    check(f"{name} while a bot wakes another ({me}, {other}), before it is {at}: it is sent and the bots go on",
                          fine(got) and w.paused() == "- - -", (got, w.paused()))
                    limits()
            # The account that comes first has the bot that comes last.
            low, high = sorted((user(), user()))
            w = paused_in((high, low, low), 2, 1, 0)
            got = meets(f"select 1 from public.connectors where agent_id = '{w.bots[0][0]}' for update", w.say(f"{w.at(0, 1)} hello"), job)
            check(f"{name} while a person mentions bots of two accounts: both are woken and go on",
                  fine(got) and w.paused() == "- - -" and w.woke(got[1]) == f"{w.bots[0][1]} dispatched, {w.bots[1][1]} dispatched",
                  (got, w.paused()))
            limits()
        w = paused_in([user()] * 3, 2, 0, 1)
        first.run("reset role")
        got = meets(f"select 1 from public.agents where id = '{w.bots[1][0]}' for update", sweep, off)
        first.run("set role service_role")
        check("the limits are switched off while the plans are looked at: the bots go on", fine(got) and w.paused() == "- - -", (got, w.paused()))

        # 11. The first one began without the limits and goes on without them: they go on while it waits for the
        # budget. The second wants it too.
        limits()
        w = World(*[user()] * 3)
        admin.run(f"update public.channels set daily_message_budget = 100000 where id = '{w.ch}'")
        admin.run(off)
        holder.run("begin")
        holder.run(f"select pg_advisory_xact_lock(hashtextextended('botdle.channel_budget.{w.ch}', 0))")
        first.send(w.post(0, "one"))
        waited = waits_for(first, holder)
        admin.run("update private.plan_settings set enforce = true")
        second.send(w.post(1, "two"))
        waited = waited and waits_for(second, holder, first)
        holder.run("rollback")
        got = waited, first.answer(), second.answer()
        check("the limits are switched on while a message waits for the channel's budget, and one of another bot follows: both are sent", fine(got), got)

        # Then it waits for a bot it wakes, and the second comes, in a channel without a budget.
        limits()
        w = World(*[user()] * 3)
        other = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{w.ws}', 'other', '{w.boss}') returning id")
        admin.run("insert into public.channel_members (workspace_id, channel_id, kind, agent_id, permission) select workspace_id, "
                  f"'{other}', kind, agent_id, permission from public.channel_members where channel_id = '{w.ch}' and kind = 'agent'")
        admin.run(f"update public.channels set daily_message_budget = 100000 where id = '{w.ch}'")
        admin.run(off)
        cron.run("begin")
        cron.run(f"select 1 from public.connectors where agent_id = '{w.bots[1][0]}' for update")
        holder.run("begin")
        holder.run(f"select pg_advisory_xact_lock(hashtextextended('botdle.channel_budget.{w.ch}', 0))")
        first.send(w.post(0, f"{w.at(1, 2)} one"))
        waited = waits_for(first, holder)
        admin.run("update private.plan_settings set enforce = true")
        holder.run("rollback")
        waited = waited and waits_for(first, cron)
        second.send(w.post(1, f"{w.at(2)} two").replace(w.ch, other))
        # For its own connector, which the test holds, and not for the first one.
        waited = waited and waits_for(second, cron)
        cron.run("rollback")
        got = waited, first.answer(), second.answer()
        check("the limits are switched on while a message is on its way, and one of another bot follows: both are sent", fine(got), got)
        check("... and the one that began with them is counted", admin.run(f"select private.bot_messages_used('{w.boss}')") == "1")

        # 12. The bot in the middle asks; each of its account's bots comes before or after it.
        def channel(w, i, name, rule="ask", bots=()):
            """The call that asks for a channel, or makes it."""
            for layer, who in (("bot_owner", f"private.bot_owner('{w.bots[i][0]}')"), ("workspace", f"'{w.boss}'")):
                admin.run(f"select public.hub_set_bot_permission({who}, '{w.bots[i][0]}', '{layer}', null, 'create_channels', null, '{rule}')")
            return (f"select r->>'status' || coalesce(' ' || (r->>'approval_id'), '') from public.hub_create_channel('{w.bots[i][2]}', '{w.ch}', null, "
                    f"'{name}', null, array[{', '.join(f"'{w.bots[b][1]}'" for b in bots)}]::text[]) r")

        def members(w, name):
            """The bots of the channel, if it is there."""
            return admin.run("select string_agg(a.handle, ' ' order by a.id) from public.channels c join public.channel_members m on m.channel_id = c.id "
                             f"join public.agents a on a.id = m.agent_id where c.workspace_id = '{w.ws}' and c.name = '{name}'")
        for rule in ("ask", "allow"):
            for budget in ("null", "100000"):
                limits(month=1)
                w = World(*[user()] * 3)
                admin.run(f"update public.channels set daily_message_budget = {budget} where id = '{w.ch}'")
                got = w.both(w.post(2, f"{w.at(0)} hi"), channel(w, 1, "side", rule), [0])
                check(f"the last message of the month, and another bot of the account wants a channel ({rule}, budget {budget}): it is told that they are used up",
                      got[0] and not got[1].startswith("ERROR") and got[2].startswith("ERROR 54000 plan_limit: the bot messages of its owner")
                      and w.paused() == "quota quota quota" and members(w, "side") == "", (got, w.paused()))
            limits()
            w = paused_in([user()] * 3, 0, 1, 2)
            admin.run(f"insert into private.bot_message_usage (user_id, month, plan_id, messages) values ('{w.boss}', private.usage_month(now()), 'free', 1)")
            got = meets(f"select 1 from private.bot_message_usage where user_id = '{w.boss}' for update", channel(w, 1, "side", rule, (0, 2)), sweep)
            check(f"the plans are looked at while a bot wants a channel with two others ({rule}): it gets its answer and the bots go on",
                  fine(got) and got[1].startswith("pending" if rule == "ask" else "created") and w.paused() == "- - -"
                  and members(w, "side") == ("" if rule == "ask" else " ".join(b[1] for b in w.bots)), (got, w.paused(), members(w, "side")))

        # 13. The third bot reaches its hour and is to be in the channel too.
        def decide(w, asked):
            return f"select public.hub_decide_approval('{w.boss}', '{asked.split()[-1]}', 'approved', null)->>'status'"
        limits()
        w = World(*[user()] * 3)
        asked = admin.run(channel(w, 0, "side", "ask", (2,)))
        admin.run(w.post(2, "one"))
        limits(hour=1)
        got = w.both(w.post(2, f"{w.at(0, 1)} two"), decide(w, asked), [1])
        check("a message reaches the hour while an approval makes a channel with its bot: it is sent and the channel is there",
              fine(got) and got[2] == "approved" and w.paused() == "- - rate" and members(w, "side") == f"{w.bots[0][1]} {w.bots[2][1]}", (got, w.paused(), members(w, "side")))
        limits()
        w = World(*[user()] * 3)
        asked = admin.run(channel(w, 1, "side", "ask", (0,)))
        got = w.both(w.say(f"{w.at(0, 1)} hello"), decide(w, asked), [0])
        check("a person's message is on its way while they approve a channel: it is sent and the channel is there",
              fine(got) and got[2] == "approved" and w.woke(got[1]) == f"{w.bots[0][1]} dispatched, {w.bots[1][1]} dispatched"
              and members(w, "side") == f"{w.bots[0][1]} {w.bots[1][1]}", (got, members(w, "side")))

        # 14, 15.
        def passes(s, hold, sql):
            """Does `sql` end while the rows `hold` are in use? And its answer."""
            holder.run("begin")
            for row in hold:
                holder.run(f"select 1 from {row} for update")
            before = s.run("select now()")
            s.send(sql)
            ended = waits_or_ends(s, before)
            holder.run("rollback")
            return ended, s.answer()
        w = World(*[user()] * 3)
        row, conn = f"public.agents where id = '{w.bots[0][0]}'", f"public.connectors where agent_id = '{w.bots[0][0]}'"
        name = w.bots[0][1]
        for what, hold, sql in (
                ("an approval request names a bot in its text", (row, conn),
                 f"select public.hub_request_approval('{w.bots[1][2]}', null, '{w.ch}', null, '@{name} may do it', '{{}}', null, null)->>'approval_id'"),
                ("a bot asks for a channel with another bot", (conn,), channel(w, 1, "side", "ask", (0,))),
                ("a text has a bot's name in an address and in a longer name", (row, conn), w.post(1, f"me@{name} and @{name}-x and .@{name}"))):
            got = passes(first, hold, sql)
            check(f"{what}, which is in use: it doesn't wait for that bot", fine(got), got)
        got = passes(first, (conn,), w.post(1, f"(@{name.upper()})"))
        check("... but one that mentions it does", not got[0] and w.woke(got[1]) == f"{name} dispatched", got)

        w = World(*[user()] * 3)
        bot, handle, event = echo(w)
        conn, run = f"public.connectors where agent_id = '{bot}'", "select private.hosted_echo_run()"
        token = f"public.connector_credentials where connector_id = (select id from {conn})"
        seen = f"select coalesce(last_heartbeat_at > now() - interval '10 seconds', false) from {conn}"
        for what, hold in (("connector", conn), ("token", token)):
            admin.run(f"update public.connectors set last_heartbeat_at = null where agent_id = '{bot}'")
            got = passes(cron, (hold,), run), admin.run(seen), cron.run(run), admin.run(seen)
            check(f"the built-in bot would say that it is there, and its {what} is in use: it doesn't wait, and says so in the next run",
                  got == ((True, "0"), "f", "0", "t"), got)
        for what, hold in (("connector", conn), ("token", token)):
            admin.run(f"update public.delivery_events set next_attempt_at = null where id = {event}")
            got = passes(cron, (hold,), run), state(event), cron.run(run), state(event)
            check(f"the built-in bot has something to answer, and its {what} is in use: it doesn't wait, and answers in the next run",
                  got == ((True, "0"), "dispatched", "1", "replied"), got)
            event = admin.run(f"select id from public.delivery_events where message_id = '{admin.run(w.say(f'@{handle} again'))}'")

        # 16.
        w = paused_in([user()] * 3, 0, 1, 2)
        admin.run(off)
        admin.run(f"update public.agents set plan_pause = 'connections' where workspace_id = '{w.ws}'")
        got = passes(cron, (f"public.agents where id = '{w.bots[1][0]}'",), sweep), w.paused(), cron.run(sweep), w.paused()
        check("bots are left paused while the limits are off: the plans are looked at and they go on, one in use the next time",
              got == ((True, ""), "- connections -", "", "- - -"), got)

        # 17. Two workspaces, the bots of two accounts in both.
        limits()
        one, two = user(), user()
        worlds = World(one, two, one), World(two, one, two)
        for w in worlds:
            admin.run(f"update public.channels set daily_message_budget = 100000 where id = '{w.ch}'")
        bad, turns, lock, stop = [], {}, threading.Lock(), threading.Event()
        rnd = random.Random(11)

        # The limits go on and off when no message is on its way, and off when the job is not in the middle of it:
        # a message then has them on or off from its beginning to its end. The checks above in a fixed order switch
        # them off meanwhile.
        alone, shared = (f"select pg_advisory_xact_lock{x}(hashtext('{MAIL} %s'))" for x in ("", "_shared"))
        before = {"a channel": shared % "message", "a bot": shared % "message", "a person": shared % "message", "sweep": shared % "job",
                  off: f"{alone % 'message'}; {alone % 'job'}", "update private.plan_settings set enforce = true": alone % "message"}

        def go(s, what, sql):
            s.run("begin")
            if what in before or sql in before:
                s.run(before.get(what) or before[sql])
            r = s.run(sql)
            s.run("commit")
            if r.startswith("ERROR") and not r.startswith(("ERROR 55000 task_limit", "ERROR 54000 plan_limit", "ERROR 54000 channel_requests")):
                with lock:
                    bad.append((what, r))

        def talk(todo):
            s = Session()
            s.run("set role service_role")
            for what, sql in todo:
                go(s, what, sql)

        def job(what, *statements):
            s, n = Session(), 0
            while not stop.is_set():
                go(s, what, statements[n % len(statements)])
                n += 1
            turns[what] = n
        # A third is in a thread: what people write, and what a bot answers that was asked there, each once.
        roots = {w: admin.run(w.say("about this")) for w in worlds}
        asked = {(w, i): admin.run("select string_agg(id::text, ' ') from public.delivery_events where message_id in (select unnest('{%s}'::uuid[]))"
                                   % ",".join(admin.run(w.say(f"{w.at(i)} please", roots[w])) for _ in range(30))).split() for w in worlds for i in range(3)}
        todo = [[] for _ in range(6)]
        for n in range(6 * 60):
            w, kind = rnd.choice(worlds), rnd.choice(("text", "text", "task_request"))
            i, some, thread = rnd.randrange(3), rnd.sample(range(3), rnd.choice((1, 2, 2, 3))), rnd.random() < 0.33
            if rnd.random() < 0.6:
                event = asked[w, i].pop() if thread and asked[w, i] else None
                todo[n % 6].append(("a bot", w.post(i, f"{w.at(*some)} hi", event).replace("'text')", f"'{kind}')")))
            else:
                todo[n % 6].append(("a person", w.say(f"{w.at(*some)} hello", roots[w] if thread else None).replace("'text'", f"'{kind}'")))
        bots = [b[0] for w in worlds for b in w.bots]
        work = (("pause", *(f"update public.agents set plan_pause = 'connections' where id = '{b}'" for b in rnd.sample(bots, 6))),
                ("sweep", sweep),
                ("a channel", *(x for w in worlds for i in range(3) for x in (
                    channel(w, i, "NAME", ("ask", "ask", "allow")[i], {0, 1, 2} - {i}).replace("'NAME'", "'c-' || md5(random()::text)"),
                    f"select public.hub_decide_approval('{w.boss}', x.id, 'approved', null) from (select id from public.approvals where workspace_id = '{w.ws}' and status = 'pending' limit 1) x"))),
                ("switch", off, "select pg_sleep(0.01)", "update private.plan_settings set enforce = true", "select pg_sleep(0.05)"),
                ("plan", f"insert into private.account_plans (user_id, plan_id) values ('{one}', 'pro')", f"delete from private.account_plans where user_id = '{one}'", "select pg_sleep(0.02)"),
                ("delete", *(f"select public.hub_task_delete('{w.boss}', t.id) from (select id from public.tasks where workspace_id = '{w.ws}' order by random() limit 1) t" for w in worlds), "select pg_sleep(0.02)"))
        busy, talks = [threading.Thread(target=job, args=x) for x in work], [threading.Thread(target=talk, args=(x,)) for x in todo]
        for x in busy + talks:
            x.start()
        for x in talks:
            x.join()
        stop.set()
        for x in busy:
            x.join()
        check("six at once, 360 messages and all of that: nobody gets an error", not bad and min(turns.values()) > 5, (turns, len(bad), bad[:3]))
        there = admin.run("select count(*) filter (where sender_kind = 'agent') || ' ' || count(*) filter (where body like '%hello') from public.messages "
                          f"where thread_root_id in ('{roots[worlds[0]]}', '{roots[worlds[1]]}')").split()
        check("... some of them in threads, of people and of bots", min(map(int, there)) > 5, there)
        gone = int(admin.run(f"select count(*) from private.deleted_tasks d join public.messages m on m.id = d.source_message_id where m.workspace_id in ('{worlds[0].ws}', '{worlds[1].ws}')"))
        check("... and some of their tasks were deleted meanwhile", gone > 5, gone)
        made = int(admin.run(f"select count(*) from public.approvals where made_channel_id is not null and workspace_id in ('{worlds[0].ws}', '{worlds[1].ws}')"))
        check("... and channels were made", made > 5, made)
        limits()
        admin.run(sweep)
        check("... and in the end no bot is left paused", [w.paused() for w in worlds] == ["- - -"] * 2, [w.paused() for w in worlds])
    finally:
        # In a session of its own, and without those: one of them may be what it ended for.
        pids = ", ".join(s.pid for s in (admin, holder, first, second, cron))
        admin = Session()
        admin.run(f"select pg_terminate_backend(x) from unnest(array[{pids}]) x")
        admin.run("drop index if exists public.agents_in_turn")
        admin.run(f"update private.plan_settings set enforce = {settings[0]}, human_messages_per_minute = {settings[1]}, bot_messages_per_hour = {settings[2]}")
        admin.run(f"update private.plans set bot_messages_per_month = {plan[0]}, connection_units = {plan[1]} where id = 'free'")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}-%')")
        admin.run(f"delete from auth.users where email like '{MAIL}-%'")
        resume_jobs(admin, jobs)

    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if results and all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
