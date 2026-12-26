"""What changes while a message is on its way to its bots, or a task to another
bot, on a scratch database:

  1. a message waits at its first bot: the next one is judged as it is by then
     (taken out of the channel, disconnected), but the budget as it was at first
  2. a bot becomes human-only, or listens only to its owner, meanwhile: message
     and task wait for that and then don't reach it
  3. a message that wakes nobody does not wait for its bots

Two sessions need committed rows, so this makes a throwaway workspace and deletes
it at the end. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/wake_block_race.py
"""
import os
import sys
import time

from member_removal_race import Session, check, results

MAIL = f"wake-race-{os.getpid()}-{int(time.time())}"


def main():
    admin, first, second = (Session() for _ in range(3))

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
        for name in ("one", "two", "three"):
            admin.run(f"select public.hub_pair_token(public.hub_connect_create('{owner}', '{ws}', '{name}', null, array['{ch}']::uuid[], '[]')"
                      "->>'connect_code') is not null")
        # The bots of a message are taken in the order of their ids.
        a, b, c = admin.run(f"select id from public.agents where workspace_id = '{ws}' order by id").split()
        handle = {x: admin.run(f"select handle from public.agents where id = '{x}'") for x in (a, b, c)}

        def say(who, bots, kind="text"):
            return ("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, type, body) "
                    f"values ('{ws}', '{ch}', 'human', '{who}', '{kind}', '{' '.join('@' + handle[x] for x in bots)}') returning id")

        def woke(msg, bot):
            # The first row: the every-minute job may already have closed the event.
            return admin.run("select coalesce(reason_code::text, state::text) from public.message_state_log "
                             f"where message_id = '{msg}' and detail->>'agent_id' = '{bot}' order by id limit 1")

        # 1.
        for what, sql, want in (
                ("taken out of the channel", f"delete from public.channel_members where channel_id = '{ch}' and agent_id = '{b}'", "not_in_channel"),
                ("disconnected", f"update public.connectors set status = 'revoked', revoked_at = now() where agent_id = '{b}'", "agent_not_running"),
                ("the budget used up", "insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body) "
                                       f"values ('{ws}', '{ch}', 'agent', '{c}', 'x')", "dispatched")):
            admin.run(f"update public.channels set daily_message_budget = 1 where id = '{ch}'")
            first.run("begin")
            first.run(f"select 1 from public.connectors where agent_id = '{a}' for update")
            second.send(say(owner, (a, b)))
            ok = waiting(second)
            r = admin.run(sql)
            first.run("commit")
            msg = second.answer()
            check(f"1. {what} meanwhile: {want}", ok and "ERROR" not in r and (woke(msg, a), woke(msg, b)) == ("dispatched", want), (ok, r, msg, woke(msg, a), woke(msg, b)))
            admin.run(f"update public.connectors set status = 'connected', revoked_at = null where agent_id = '{b}'")
            admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values ('{ws}', '{ch}', 'agent', '{b}') on conflict do nothing")
        admin.run(f"update public.channels set daily_message_budget = null where id = '{ch}'")

        # 2. Handed over by someone who does not own the bot, in a task that does not name it.
        for name, setting, undo, reason in (
                ("human-only", "human_only = true", "human_only = false", "human_only"),
                ("its owner's only", "audience = 'owner'", "audience = 'members'", "bot_audience")):
            admin.run(f"update public.agents set {undo} where id = '{b}'")
            admin.run(f"update public.channels set human_wake_policy = 'mentions_only' where id = '{ch}'")
            task = admin.run(say(owner, (a,), "task_request"))
            asg = admin.run(f"select id from public.task_assignments where message_id = '{task}'")
            # A person's mention reaches a human-only bot: there it takes all_agents.
            admin.run(f"update public.channels set human_wake_policy = 'all_agents' where id = '{ch}'")
            for way, sql in (("message", say(member, () if reason == "human_only" else (b,))),
                             ("task", f"select public.hub_reassign_task('{member}', {asg}, '{b}', null)")):
                first.run("begin")
                first.run(f"update public.agents set {setting} where id = '{b}'")
                second.send(sql)
                ok = waiting(second)
                first.run("commit")
                r = second.answer()
                got = woke(r, b) if way == "message" else r
                check(f"2. {name} meanwhile: the {way} waits and is stopped", ok and (got == reason or got.startswith(f"ERROR 55000 {reason}:")), (ok, r, got))
                admin.run(f"update public.agents set {undo} where id = '{b}'")

        # 3.
        admin.run(f"update public.channels set paused_at = now() where id = '{ch}'")
        first.run("begin")
        first.run(f"update public.agents set human_only = true where id = '{b}'")
        second.run("set lock_timeout = '2s'")
        r = second.run(say(owner, (b,)))
        check("3. in a paused channel it does not wait", "ERROR" not in r and woke(r, b) == "channel_paused", r)
    finally:
        first.run("rollback")
        second.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
