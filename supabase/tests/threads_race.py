"""Threads (20261229230000_threads), two or more at the same moment, on a scratch database:

  1. two people answer in one thread, the first not committed yet: neither waits
  2. eight connections answer in one thread at once: no deadlock, all counted
  3. the message a thread hangs from is deleted while an answer is written, and the other way round
  4. the phone and the computer say how far they have read, in both orders: the later one stays
  5. somebody says it while they are removed from the workspace: refused, nothing is left

Several sessions need committed rows, so this makes a throwaway workspace and deletes it at the
end. A step that has to wait, or has to not wait, is judged by what the other session is seen
doing. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/threads_race.py
"""
import json
import os
import sys
import time

from member_removal_race import Session, check, results

MAIL = f"threads-race-{os.getpid()}-{int(time.time())}"
NO_SUCH = "ERROR 42501 "


def main():
    admin, first, second = (Session() for _ in range(3))
    crowd = [Session() for _ in range(8)]

    def rest(s):
        """Where its statement came to: it waits for a lock, or it is done in an open transaction."""
        got = ""
        for _ in range(200):
            got = admin.run(f"select coalesce(nullif(wait_event_type, 'Client'), state) from pg_stat_activity where pid = {s.pid}")
            if got in ("Lock", "idle in transaction"):
                return got
            time.sleep(0.05)
        return got

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    def user():
        return admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                         "'authenticated' from (select gen_random_uuid() u) x returning id")

    def web(s, who):
        """The session is this person's web page from here on, on a device of its own."""
        claims = admin.run("insert into auth.sessions (id, user_id, created_at, updated_at) "
                           f"values (gen_random_uuid(), '{who}', now(), now()) "
                           "returning jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', id)")
        s.run("reset role")
        s.run(f"select set_config('request.jwt.claims', '{claims}', false)")
        s.run("set role authenticated")

    try:
        owner, member = user(), user()
        ws = admin.run(f"insert into public.workspaces (name, owner_id) values ('Threads race', '{owner}') returning id")
        ch = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'general', '{owner}') returning id")
        for handle in ("one", "two"):
            admin.run(f"select public.hub_pair_token(public.hub_connect_create('{owner}', '{ws}', '{handle}', null, "
                      f"array['{ch}']::uuid[], '[]')->>'connect_code')->>'token'")
        admin.run(f"update public.agents set audience = 'members' where workspace_id = '{ws}'")

        def join(who):
            admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{who}', 'member')")
            admin.run(f"insert into public.channel_members (workspace_id, channel_id, kind, user_id) values ('{ws}', '{ch}', 'human', '{who}')")

        join(member)

        def say(who, root=None, text="look at this"):
            return (f"insert into public.messages (workspace_id, channel_id, thread_root_id, sender_kind, sender_user_id, body) "
                    f"values ('{ws}', '{ch}', {f"'{root}'" if root else 'null'}, 'human', '{who}', '{text}') returning id")

        def old_message(root, ago):
            """One in a thread written so long ago, by the owner."""
            return admin.run("insert into public.messages (workspace_id, channel_id, thread_root_id, sender_kind, sender_user_id, body, created_at) "
                             f"values ('{ws}', '{ch}', '{root}', 'human', '{owner}', '{ago}', now() - interval '{ago}') returning id")

        def rows(root):
            return admin.run("select count(*) filter (where id = '{0}') || '/' || count(*) filter (where thread_root_id = '{0}') "
                             "from public.messages where id = '{0}' or thread_root_id = '{0}'".format(root))

        def orphans():
            return admin.run(f"select count(*) from public.messages m where m.workspace_id = '{ws}' and m.thread_root_id is not null "
                             "and not exists (select 1 from public.messages r where r.id = m.thread_root_id)")

        def replies(s, root):
            return s.run(f"select replies from public.channel_threads('{ch}', array['{root}']::uuid[])")

        def seen(message):
            return f"select public.thread_seen('{message}')"

        def read_up_to(root, who):
            return admin.run(f"select string_agg(seen_at::text, ' ') from private.thread_reads where root_id = '{root}' and user_id = '{who}'")

        def written(message):
            return admin.run(f"select created_at from public.messages where id = '{message}'")

        # 1. Two answers, the first not committed yet.
        root = admin.run(say(owner))
        web(first, owner)
        web(second, member)
        first.run("begin")
        a = first.run(say(owner, root))
        second.run("begin")
        second.send(say(member, root))
        got = rest(second)
        check("a second answer doesn't wait for the first", got == "idle in transaction", got)
        first.run("commit")
        b = second.answer()
        second.run("commit")
        check("... and both are there", not a.startswith("ERROR") and not b.startswith("ERROR") and rows(root) == "1/2", (a, b, rows(root)))
        got = replies(first, root)
        check("... and channel_threads counts two", got == "2", got)

        # 2. Eight at once, five each, the two bots @mentioned in either order by some of them.
        root = admin.run(say(owner))
        gate = os.getpid()
        texts = ("plain", "@one have a look", "@two have a look", "@two and @one", "@one and @two")
        admin.run(f"select pg_advisory_lock({gate})")
        for i, s in enumerate(crowd):
            web(s, (owner, member)[i % 2])
            s.send(f"select pg_advisory_lock_shared({gate})")
            s.send(f"select pg_advisory_unlock_shared({gate})")
            for j in range(5):
                s.send(say((owner, member)[i % 2], root, texts[(i + j) % len(texts)]))
        together = all(waiting(s) for s in crowd)
        admin.run(f"select pg_advisory_unlock({gate})")
        answers = [s.answer() for s in crowd for _ in range(7)]
        errors = [x for x in answers if x.startswith("ERROR")]
        check("eight connections answer in one thread at once", together)
        check("... without a deadlock or any other error", not errors, errors[:3])
        got = (rows(root), replies(first, root))
        check("... and all forty are counted", got == ("1/40", "40"), got)

        # 3a. The answer is not committed when the message it hangs from is deleted.
        root = admin.run(say(owner))
        answer = old_message(root, "1 hour")
        web(first, member)
        first.run(seen(answer))
        first.run("begin")
        first.run(say(member, root))
        second.run("reset role")
        second.send(f"delete from public.messages where id = '{root}'")
        check("deleting the message a thread hangs from waits for an answer being written", waiting(second))
        first.run("commit")
        r = second.answer()
        check("... and then the whole thread is gone", not r.startswith("ERROR") and rows(root) == "0/0" and orphans() == "0",
              (r, rows(root), orphans()))
        got = read_up_to(root, member)
        check("... with how far it was read", got == "", got)

        # 3b. The deletion is not committed when the answer comes.
        root = admin.run(say(owner))
        second.run("begin")
        second.run(f"delete from public.messages where id = '{root}'")
        first.send(say(member, root))
        check("an answer to a message being deleted waits", waiting(first))
        second.run("commit")
        r = first.answer()
        check("... and is refused", r.startswith(("ERROR 23503", "ERROR 23514")), r)
        check("... and nothing is left", rows(root) == "0/0" and orphans() == "0", (rows(root), orphans()))

        # 4. Two devices of one person, without and with a row from before.
        for had in (False, True):
            for order in (("old", "new"), ("new", "old")):
                root = admin.run(say(owner))
                before, old, new = (old_message(root, ago) for ago in ("3 hours", "2 hours", "1 hour"))
                at = {"old": old, "new": new}
                web(first, member)
                web(second, member)
                if had:
                    first.run(seen(before))
                what = f"{order[0]} then {order[1]}" + (", read before" if had else ", never read")
                first.run("begin")
                r1 = first.run(seen(at[order[0]]))
                second.send(seen(at[order[1]]))
                waited = waiting(second)
                first.run("commit")
                r2 = second.answer()
                check(f"thread_seen, {what}: the second waits", waited and not r1 and not r2, (waited, r1, r2))
                got = read_up_to(root, member)
                check("... and the later message stays", got == written(new), (got, written(new)))

        # 5. Removed from the workspace, not committed yet, when their page says how far they are.
        second.run("reset role")
        for had in (False, True):
            gone = user()
            join(gone)
            root = admin.run(say(owner))
            before, after = (old_message(root, ago) for ago in ("2 hours", "1 hour"))
            web(first, gone)
            if had:
                first.run(seen(before))
            what = "read before" if had else "never read"
            got = replies(first, root)
            assert got == "2", f"before the removal they read the channel: {got}"
            second.run("begin")
            second.run(f"select public.hub_remove_member('{owner}', '{ws}', '{gone}')->>'previous_role'")
            first.send(seen(after))
            check(f"thread_seen during the person's removal waits ({what})", waiting(first))
            second.run("commit")
            r = first.answer()
            check("... and is refused", r.startswith(NO_SUCH), r)
            got = read_up_to(root, gone)
            check("... and no row of theirs is left", got == "", got)
    finally:
        for s in (admin, first, second, *crowd):
            s.run("rollback")
        admin.run("reset role")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
