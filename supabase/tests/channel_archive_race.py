"""Archiving and deleting a channel while something else happens to it, on a
scratch database:

  1. two people archive a workspace's last two channels at once: one is refused
  2. a message that wakes a bot is being written meanwhile: its event ends closed
  3. an approval in the channel is being decided meanwhile: refused, still open
  4. a connector reports on an event while the channel is deleted: both finish

Two sessions need committed rows, so this makes a throwaway workspace and deletes
it at the end. Every step waits until the other session is seen waiting for a
lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/channel_archive_race.py
"""
import os
import sys
import time

from member_removal_race import Session, check, results

MAIL = f"archive-race-{os.getpid()}-{int(time.time())}"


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

    def archive(who, ch):
        return f"select public.hub_archive_channel('{who}', '{ch}', true)->>'changed'"

    def channel(ws, who, name):
        return admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', '{name}', '{who}') returning id")

    try:
        owner, boss = admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                                "'authenticated' from (select gen_random_uuid() u from generate_series(1, 2)) x returning id").split()

        # 1. The workspace has no #general yet, so either can go.
        ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('Bare', '{owner}') returning id")
        admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{boss}', 'admin')")
        a, b = channel(ws, owner, "a"), channel(ws, owner, "b")
        second.run("begin")
        r = second.run(archive(owner, a))
        first.send(archive(boss, b))
        check("1. the second of the last two waits for the first", r == "true" and waiting(first), r)
        second.run("commit")
        r = first.answer()
        check("... and is refused", r.startswith("ERROR 55000 last_channel:"), r)
        n = admin.run(f"select count(*) from public.channels where workspace_id = '{ws}' and archived_at is null")
        check("... one channel is left open", n == "1", n)

        channel(ws, owner, "general")
        side = channel(ws, owner, "side")
        token = admin.run("select public.hub_pair_token(public.hub_connect_create("
                          f"'{owner}', '{ws}', 'racer', null, array['{side}']::uuid[], '[]')->>'connect_code')->>'token'")

        def say(text):
            return ("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) "
                    f"values ('{ws}', '{side}', 'human', '{owner}', '{text}') returning id")

        def event(msg):
            return admin.run(f"select state || ' ' || coalesce(last_error_code::text, '-') from public.delivery_events where message_id = '{msg}'")

        # 3 comes first: it needs the channel open.
        ask = admin.run(f"select public.hub_request_approval('{token}', null, '{side}', null, 'May I?', null, null, null)->>'approval_id'")
        first.run("begin")
        first.run(archive(owner, side))
        second.send(f"select public.hub_decide_approval('{owner}', '{ask}', 'approved', null)->>'status'")
        check("3. a decision waits for the archiving", waiting(second))
        first.run("commit")
        r = second.answer()
        check("... and is refused", r.startswith("ERROR 55000 channel_archived:"), r)
        r = admin.run(f"select status from public.approvals where id = '{ask}'")
        check("... the request stays open", r == "pending", r)
        first.run(f"select public.hub_archive_channel('{owner}', '{side}', false)")

        first.run("begin")
        msg = first.run(say("@racer hello"))
        second.run("set lock_timeout = '5s'")
        r = second.run(archive(owner, side))
        check("2. archiving does not wait for a message being written", r == "true", r)
        first.run("commit")
        r = second.run(f"select public.hub_poll('{token}', 0, 50, true)->'events'")
        check("... the bot does not get it", r == "[]", r)
        r = event(msg)
        check("... and its event is closed with the reason", r == "failed channel_archived", r)
        second.run("reset lock_timeout")
        second.run(f"select public.hub_archive_channel('{owner}', '{side}', false)")

        # The report locks the event, then writes a log line that needs the channel.
        msg = admin.run(say("@racer work"))
        ev = admin.run(f"select id from public.delivery_events where message_id = '{msg}'")
        second.run(f"select public.hub_ack('{token}', array[{ev}])")
        first.run("begin")
        first.run(f"select 1 from public.delivery_events where id = {ev} for update")
        second.send(f"select public.hub_delete_channel('{owner}', '{side}', 'side')->>'deleted'")
        check("4. deleting waits for an event in use", waiting(second))
        r = first.run(f"select public.hub_report_status('{token}', {ev}, 'processing', null, '{{}}')->>'state'")
        check("... the report goes through, without a deadlock", r == "processing", r)
        first.run("commit")
        r = second.answer()
        check("... and then the channel is deleted", r == "true", r)
        n = admin.run(f"select count(*) from public.messages where channel_id = '{side}'")
        check("... with its messages", n == "0", n)
    finally:
        first.run("rollback")
        second.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
