"""Changing a sent message while something else is at it, on a scratch database (20270102090000_message_versions):

  1. a bot fetches it: the text it gets is the one of delivery_events.handed_version, also when it gets it again, and
     no message is passed over because it is being changed or its start goes to a webhook
  2. its start goes to a webhook: the text is the one of mcp_webhook_deliveries.version, and the bot then gets that one.
     Nor does a webhook get in the way of deleting the channel
  3. a bot asks for an approval that rests on it: either the change is over first, or it is refused
  4. messages change keys (private.messages_seal): both finish, and so does a request for approval meanwhile

pg_temp.edit below is the part of hub_edit_message that matters here: it takes the message for update and no delivery, then
looks in private.message_locks, then keeps the old text. It also changes messages that hub_edit_message finds too old. That
one has its own test, edit_message_race.py.

Two sessions need committed rows, so this makes a throwaway workspace and deletes it at the end. What is said to wait was
seen waiting for the other session. Keys are only made in transactions that are rolled back. The job that has
webhooks sent every minute is off meanwhile, or the mcp function could take those of this test. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/message_versions_race.py
"""
import json
import os
import sys
import time

from member_removal_race import Session, check, results

MAIL = f"versions-race-{os.getpid()}-{int(time.time())}"
ROUNDS = 120
EDIT = """create function pg_temp.edit(p_id uuid) returns text language plpgsql as $$
declare m public.messages;
begin
  select * into m from public.messages where id = p_id for update;
  if exists (select 1 from private.message_locks where message_id = p_id) then
    return 'locked';
  end if;
  insert into private.message_versions (message_id, version, body, body_enc, body_key, mentioned_people, written_at)
  values (m.id, m.version, m.body, m.body_enc, m.body_key, m.mentioned_people, coalesce(m.edited_at, m.created_at));
  update public.messages set body = regexp_replace(private.message_text(m), 'v[0-9]+$', 'v' || m.version + 1), body_enc = null, body_key = null,
         version = m.version + 1, edited_at = clock_timestamp() where id = p_id;
  return 'v' || m.version + 1;
end;
$$"""


def main():
    admin, editor, holder, poller, other, claimer, sealer = sessions = [Session() for _ in range(7)]
    editor.run(EDIT)
    for s in (poller, other, claimer):
        s.run("set role service_role")

    def until(s, sql):
        for _ in range(200):
            if admin.run(f"select {sql} from pg_stat_activity where pid = {s.pid}") == "t":
                return True
            time.sleep(0.05)
        return False

    def waiting(s, for_):
        """Until that session waits for a lock of the other one."""
        return until(s, f"{for_.pid} = any(pg_blocking_pids(pid))")

    def settled(s, for_):
        """Until it is through, or waits for a lock of the other one."""
        return until(s, f"state <> 'active' or {for_.pid} = any(pg_blocking_pids(pid))")

    def say(created="clock_timestamp()", channel=None, kind="text", to="@one @two", reply="null"):
        """A message from a person, and its events, one for each bot, each with a webhook."""
        m = admin.run(f"""insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, created_at, type, reply_to_id)
                          values ('{ws}', '{channel or gen}', 'human', '{owner}', '{to} do this v1', {created}, '{kind}', {reply}) returning id""")
        events = [int(x) for x in admin.run(f"select id from public.delivery_events where message_id = '{m}' order by id").split()]
        admin.run("insert into private.mcp_webhook_deliveries (subscription_id, event_id, next_attempt_at) "
                  f"select '{sub}' || agent_id, id, '2000-01-01' from public.delivery_events where message_id = '{m}'")
        return m, events

    def edit(m):
        return f"select pg_temp.edit('{m}')"

    def poll(token, cursor=0):
        return f"select public.hub_poll('{token}', {cursor}, 50, true)"

    def claim(events):
        return f"select public.hub_mcp_webhook_claim('{key}', {len(events)})"

    def texts(answer):
        """What a fetch or a claim gave: the version in the text of each event."""
        if answer.startswith("ERROR"):
            return answer
        got = json.loads(answer)
        if isinstance(got, dict):
            return {e["event_id"]: e["message"]["body"].split()[-1] for e in got["events"]}
        return {e["data"]["event_id"]: e["data"]["text"].split()[-1] for e in got}

    def handed(*events):
        return [admin.run(f"select coalesce('v' || handed_version, '-') from public.delivery_events where id = {e}") for e in events]

    def sent(*events):
        return [admin.run(f"select coalesce('v' || version, '-') from private.mcp_webhook_deliveries where event_id = {e}") for e in events]

    def again(*events):
        """Nobody said they have it: it is given out once more."""
        admin.run("update public.delivery_events set leased_until = null, next_attempt_at = null, attempt = least(attempt, 1) "
                  f"where id = any(array{list(events)}::bigint[]) and state = 'dispatched'")

    def due(*events):
        """No answer from the webhook: its next try is due."""
        admin.run(f"update private.mcp_webhook_deliveries set next_attempt_at = '2000-01-01' where event_id = any(array{list(events)}::bigint[])")

    def done():
        admin.run(f"update private.mcp_webhook_deliveries set state = 'delivered' where subscription_id like '{sub}%'")
        admin.run(f"update public.delivery_events set state = 'replied' where workspace_id = '{ws}' and state = 'dispatched'")

    owner = admin.run("insert into auth.users (id, email, aud, role) "
                      f"values (gen_random_uuid(), '{MAIL}@example.test', 'authenticated', 'authenticated') returning id")
    every_minute = "from cron.job where jobname = 'botdle-mcp-webhooks'"
    was_on = admin.run(f"select active {every_minute}") == "t"
    try:
        admin.run(f"select cron.alter_job(jobid, active := false) {every_minute}")
        ws = admin.run(f"select public.hub_bootstrap('{owner}')->'workspace'->>'id'")
        gen = admin.run(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
        side = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'side', '{owner}') returning id")
        tokens = []
        for handle in ("one", "two"):
            code = admin.run(f"select public.hub_connect_create('{owner}', '{ws}', '{handle}', null, array['{gen}', '{side}']::uuid[], '[]')->>'connect_code'")
            tokens.append(admin.run(f"select public.hub_pair_token('{code}')->>'token'"))
        # Events are made in the order of the bots' ids: t1 is the token of the first.
        name1 = admin.run(f"select handle from public.agents where workspace_id = '{ws}' and handle in ('one', 'two') order by id limit 1")
        t1, t2 = tokens if name1 == "one" else tokens[::-1]
        key = admin.run("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_mcp_webhook_key'")
        sub = f"{MAIL}-"
        # Of a name for which nothing is queued by itself.
        made = admin.run(f"""insert into private.mcp_subscriptions (id, connector_id, name, arguments, url, secret_id, verified_at, expires_at)
            select '{sub}' || a.id, c.id, 'test', '{{}}', 'https://hook.test.invalid/', vault.create_secret('whsec_x', '{sub}' || a.id), now(), now() + interval '1 hour'
              from public.connectors c join public.agents a on a.id = c.agent_id where a.workspace_id = '{ws}' and a.handle in ('one', 'two') returning 1""")
        m, e = say()
        if made.split() != ["1", "1"] or len(e) != 2 or sent(*e) != ["-", "-"] or not t2.startswith("bdl_"):
            raise SystemExit(f"FAIL the workspace for this: {made} {e} {t2[:4]}")

        # 1. A bot fetches it. Neither waits for the other.
        editor.run("begin")
        editor.run(edit(m))
        r = texts(poller.run(poll(t1))), handed(*e)
        editor.run("commit")
        check("1. while a message is being changed a bot gets the text from before, and that is noted", r == ({e[0]: "v1"}, ["v1", "-"]), r)
        again(e[0])
        r = texts(poller.run(poll(t1))), texts(other.run(poll(t2))), handed(*e)
        check("... given out again it is the same text, and the other bot gets the new one", r == ({e[0]: "v1"}, {e[1]: "v2"}, ["v1", "v2"]), r)
        editor.run(edit(m))
        again(*e)
        r = texts(poller.run(poll(t1))), texts(other.run(poll(t2))), handed(*e)
        check("... and so it stays when it is changed again", r == ({e[0]: "v1"}, {e[1]: "v2"}, ["v1", "v2"]), r)
        done()

        for end, want, what in (("commit", "v1", "changed while a bot is fetching it: what the bot got stays what it gets"),
                                ("rollback", "v2", "... and a fetch that came to nothing holds no version")):
            m, e = say()
            poller.run("begin")
            first = texts(poller.run(poll(t1)))
            said = editor.run(edit(m))
            poller.run(end)
            again(e[0])
            r = first, said, texts(poller.run(poll(t1))), handed(e[0])
            check(what, r == ({e[0]: "v1"}, "v2", {e[0]: want}, [want]), r)
            done()

        # The connector asks only for what comes after the last one it got: one that is passed over never comes.
        for what, by, job in (("is being changed", editor, edit), ("goes to a webhook", claimer, claim)):
            m, e = say()
            at = int(admin.run(f"select event_seq - 1 from public.delivery_events where id = {e[0]}"))
            _, later = say()
            by.run("begin")
            by.run(job(m if by is editor else e))
            r = texts(poller.run(poll(t1, at)))
            by.run("commit")
            check(f"a message that {what} is not passed over", r == {e[0]: "v1", later[0]: "v1"}, f"events {e[0]} and {later[0]}, given out: {r}")
            done()

        # 2. Its start goes to a webhook. Nobody waits here either.
        m, e = say()
        editor.run("begin")
        editor.run(edit(m))
        r = texts(claimer.run(claim(e))), sent(*e)
        editor.run("commit")
        check("2. while a message is being changed a webhook gets the text from before, and that is noted",
              r == (dict.fromkeys(e, "v1"), ["v1", "v1"]), r)
        r = texts(poller.run(poll(t1))), texts(other.run(poll(t2))), handed(*e)
        check("... the bots then get the whole of that one", r == ({e[0]: "v1"}, {e[1]: "v1"}, ["v1", "v1"]), r)
        editor.run(edit(m))
        due(*e)
        r = texts(claimer.run(claim(e))), sent(*e)
        check("... and the next try sends the same", r == (dict.fromkeys(e, "v1"), ["v1", "v1"]), r)
        done()

        m, e = say()
        claimer.run("begin")
        first = texts(claimer.run(claim(e)))
        said = editor.run(edit(m))
        claimer.run("commit")
        due(*e)
        r = first, said, texts(claimer.run(claim(e))), texts(poller.run(poll(t1))), sent(*e), handed(*e)
        check("changed while it goes to a webhook: the next try and the bot get the text that began there",
              r == (dict.fromkeys(e, "v1"), "v2", dict.fromkeys(e, "v1"), {e[0]: "v1"}, ["v1", "v1"], ["v1", "-"]), r)
        done()

        m, e = say()
        poller.run(poll(t1))
        editor.run(edit(m))
        r = texts(claimer.run(claim(e))), sent(*e)
        check("a bot had it before the change: its webhook gets that text, the other bot's the new one",
              r == ({e[0]: "v1", e[1]: "v2"}, ["v1", "v2"]), r)
        done()

        # Deleting takes the deliveries, then waits here for the task; the webhook comes in between.
        m, e = say(channel=side, kind="task_request", to="@one")
        holder.run("begin")
        n = holder.run(f"select count(*) from (select 1 from public.task_assignments where message_id = '{m}' for update) x")
        other.send(f"select public.hub_delete_channel(p_user_id => '{owner}', p_channel_id => '{side}', p_name => 'side')->>'deleted'")
        ok = n == "1" and waiting(other, holder)
        claimer.run("begin")
        claimer.send(claim(e))
        ok = settled(claimer, other) and ok
        holder.run("commit")
        got = texts(claimer.answer())
        ok = waiting(other, claimer) and ok
        claimer.run("commit")
        r = got, other.answer()
        check("a channel is being deleted while its message goes to a webhook: no deadlock", ok and r == ({e[0]: "v1"}, "true"), (ok, r))

        # 1 and 2, at the same moment.
        given, began, wrong, firsts, edits, recent = {}, {}, [], {}, 0, []
        for i in range(ROUNDS):
            m, e = say()
            recent = [*recent[-4:], *e]
            again(*recent)
            jobs = [(editor, edit(m)), (poller, poll(t1)), (other, poll(t2)), (claimer, claim(e))]
            jobs = jobs[i % 4:] + jobs[:i % 4]
            for s, q in jobs:
                s.send(q)
            editor.send(edit(m))
            answers = {s.pid: s.answer() for s, _ in jobs}
            edits += (answers[editor.pid], editor.answer()) == ("v2", "v3")
            for s, into in ((poller, given), (other, given), (claimer, began)):
                r = texts(answers[s.pid])
                if isinstance(r, str):
                    wrong.append(r)
                    continue
                for event, text in r.items():
                    into.setdefault(event, []).append(text)
        for what, into, noted in (("fetched", given, f"select id, 'v' || handed_version from public.delivery_events where workspace_id = '{ws}'"),
                                  ("webhook", began, f"select event_id, 'v' || version from private.mcp_webhook_deliveries where subscription_id like '{sub}%'")):
            noted = dict(line.split("|") for line in admin.run(noted).splitlines())
            wrong += [(what, event, got, noted.get(str(event))) for event, got in into.items() if set(got) != {noted.get(str(event))}]
            for got in into.values():
                firsts[f"{what} {got[0]}"] = firsts.get(f"{what} {got[0]}", 0) + 1
        check(f"{ROUNDS} times at the same moment: every text given out is the one of the version noted, and none is missing",
              not wrong and len(given) == len(began) == 2 * ROUNDS, (len(given), len(began), wrong[:5]))
        check("... and every change went through", edits == ROUNDS, edits)
        print(f"      {sum(map(len, given.values()))} texts of {len(given)} events; first as: {dict(sorted(firsts.items()))}")
        done()

        # 3. A bot asks for an approval. Once with the event it is about, once without: then only the locks say it.
        def ask(event):
            return (f"select public.hub_request_approval('{t1}', null, " + (f"null, {event}" if event else f"'{gen}', null")
                    + ", 'May I?', null, null, null)->>'status'")

        def state(m):
            return admin.run(f"select 'v' || version || ' ' || (select count(*) from private.message_locks where message_id = id) from public.messages where id = '{m}'")

        for about in (True, False):
            m, e = say()
            poller.run(poll(t1))
            editor.run("begin")
            editor.run(edit(m))
            other.send(ask(about and e[0]))
            ok = waiting(other, editor)
            editor.run("commit")
            r = other.answer(), state(m), editor.run(edit(m))
            check(f"3. a request {'naming the message' if about else 'without naming it'} waits for the change, and rests on the new text from then on",
                  ok and r == ("pending", "v2 1", "locked"), (ok, r))
            done()

            m, e = say()
            poller.run(poll(t1))
            other.run("begin")
            asked = other.run(ask(about and e[0]))
            editor.send(edit(m))
            ok = waiting(editor, other)
            other.run("commit")
            r = asked, editor.answer(), state(m)
            check("... is the request first, the change waits and is refused", ok and r == ("pending", "locked", "v1 1"), (ok, r))
            done()

        bad = []
        for i in range(20):
            m, e = say()
            poller.run(poll(t1))
            jobs = [(editor, edit(m)), (other, ask(i % 4 > 1 and e[0]))]
            for s, q in jobs[::1 if i % 2 else -1]:
                s.send(q)
            changed, asked = editor.answer(), other.answer()
            r = changed, asked, state(m), editor.run(edit(m))
            if r not in (("v2", "pending", "v2 1", "locked"), ("locked", "pending", "v1 1", "locked")):
                bad.append(r)
            done()
        check("... 20 times at the same moment: one of the two, and never changed once it is asked", not bad, bad)

        # 4. Keys. The messages are the oldest there are: messages_seal(3) takes these and no other.
        old = [say(f"'1999-01-0{n}'")[0] for n in (1, 2, 3)]
        listed = ", ".join(f"'{m}'" for m in old)

        def with_key():
            sealer.run("begin")
            return sealer.run("select private.message_key_use(key_id) from private.message_key_new()")

        oldest = admin.run("select string_agg(id::text, ',') from (select id from public.messages order by created_at limit 3) x")
        if oldest != ",".join(old):
            raise SystemExit(f"FAIL there are older messages than those of this test: {oldest}")
        editor.run("begin")
        editor.run(edit(old[1]))
        with_key()
        sealer.send("select private.messages_seal(3)")
        ok = waiting(sealer, editor)
        editor.run("commit")
        r = sealer.answer(), sealer.run("select string_agg(right(private.message_text(m), 2), ',' order by created_at) || ' ' || count(body_key) "
                                        f"from public.messages m where id in ({listed})")
        check("4. changing keys waits for the change, and takes the new text", ok and r == ("3", "v1,v2,v1 3"), (ok, r))
        editor.send(edit(old[2]))
        ok = waiting(editor, sealer)
        sealer.run("rollback")
        r = editor.answer()
        check("... the keys are first: the change waits, and comes after", ok and r == "v2", (ok, r))

        # A request about the newer of two, which answers the older. It holds the newer from when its own message is
        # there, and takes the older with the approval. `since` is moved in its transaction only: these are that old.
        m, _ = say("'1999-01-02 12:00'", reply=f"'{old[0]}'")
        bot = f"select workspace_id, id from public.agents where workspace_id = '{ws}' and handle = 'one'"
        with_key()
        holder.run("begin")
        holder.run("update private.edit_settings set since = '1998-01-01'")
        asked = holder.run(f"""insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, sender_connector_id, reply_to_id, type, body, hop)
            select a.workspace_id, '{gen}', 'agent', a.id, c.id, '{m}', 'approval_request', 'May I?', 1
              from ({bot}) a join public.connectors c on c.agent_id = a.id returning id""")
        sealer.send("select private.messages_seal(4)")
        ok = settled(sealer, holder)
        r = holder.run("insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id) "
                       f"select workspace_id, '{gen}', '{asked}', id from ({bot}) a returning status")
        r = r, sealer.answer(), holder.run(f"select count(*) from private.message_locks where message_id in ('{old[0]}', '{m}')")
        holder.run("rollback")
        sealer.run("rollback")
        check("... a request for approval and the keys: no deadlock", ok and r == ("pending", "4", "2"), (ok, r))
        admin.run(f"delete from public.messages where id = '{m}'")

        bad = []
        for i in range(25):
            with_key()
            jobs = [(editor, edit(old[i % 3])), (sealer, "select private.messages_seal(3)")]
            for s, q in jobs[::1 if i % 2 else -1]:
                s.send(q)
            r = sealer.answer()
            sealer.run("rollback")
            r = r, editor.answer()
            if r[0] != "3" or not r[1].startswith("v"):
                bad.append(r)
        check("... 25 times at the same moment: both finish", not bad, bad)
    finally:
        if was_on:
            admin.run(f"select cron.alter_job(jobid, active := true) {every_minute}")
        for s in sessions[1:]:
            s.p.stdin.close()
            s.p.wait(20)
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    left = admin.run(f"select (select count(*) from vault.secrets where name like '{MAIL}%') + (select count(*) from private.mcp_subscriptions where id like '{MAIL}%') "
                     f"+ (select count(*) from auth.users where email like '{MAIL}%') + (select count(*) from public.workspaces where owner_id = '{owner}')")
    on = admin.run(f"select active {every_minute}") == "t"
    check("nothing of this is left in the database, and the job is as it was", left == "0" and on == was_on, (left, on, was_on))
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
