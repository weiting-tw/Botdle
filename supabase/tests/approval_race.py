"""Deciding an approval request while something else happens to it, on a scratch
database:

  1. two people decide differently: the first one counts, the second is told
  2. one person's double click: one result
  3. a decision and the bot taking it back, in either order
  4. the person is being removed from the workspace: refused
  5. the time runs out while the decision waits: refused
  6. the channel is being deleted: refused
  7. eight sessions at once: one decision, one message, one event, one audit entry

Two sessions need committed rows, so this makes throwaway workspaces and deletes
them at the end. Every step but the last waits until the other session is seen
waiting for a lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/approval_race.py
"""
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"approval-race-{os.getpid()}-{int(time.time())}"
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"))


class Session:
    """One psql. An error comes back as text, 'ERROR <sqlstate> <message>'."""

    def __init__(self):
        self.p = subprocess.Popen(PSQL + ["-qAtX"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  text=True, bufsize=1)
        self.pid = self.run("select pg_backend_pid()")

    def send(self, sql):
        self.p.stdin.write(sql + "\n;\n\\if :ERROR\n\\echo ERROR :SQLSTATE :LAST_ERROR_MESSAGE\n\\endif\n\\echo ~done~\n")

    def answer(self):
        lines = []
        for line in self.p.stdout:
            if line.strip() == "~done~":
                return "\n".join(lines)
            lines.append(line.rstrip("\n"))
        raise RuntimeError("psql ended")

    def run(self, sql):
        self.send(sql)
        return self.answer()


def main():
    admin, first, second = (Session() for _ in range(3))
    crowd = [Session() for _ in range(8)]
    for s in (first, second, *crowd):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    ids = admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                    "'authenticated' from (select gen_random_uuid() u from generate_series(1, 3)) x returning id").split()
    owner, boss, gone = ids

    def ask(until="null"):
        return admin.run(f"select public.hub_request_approval('{token}', null, '{gen}', null, 'Do it', null, {until}, null)->>'approval_id'")

    def decide(who, a, decision):
        return f"select r->>'status' || ' ' || (r->>'changed') from public.hub_decide_approval('{who}', '{a}', '{decision}', null) r"

    def cancel(a):
        return f"select public.hub_cancel_approval('{token}', null, '{a}')->>'status'"

    def outcome(a):
        """The status, and how many results, events and audit entries of a decision there are."""
        return admin.run(f"""select a.status || ' ' || (select count(*) from public.messages m where m.reply_to_id = a.request_message_id)
            || ' ' || (select count(*) from public.delivery_events d join public.messages m on m.id = d.message_id where m.reply_to_id = a.request_message_id)
            || ' ' || (select count(*) from public.audit_log l where l.target_id = a.id::text and l.action in ('approval.approved', 'approval.rejected'))
            from public.approvals a where a.id = '{a}'""")

    def together(one, two):
        """Runs `one`, starts `two` while it is not committed. The answers, and whether `two` waited."""
        first.run("begin")
        a = first.run(one)
        second.send(two)
        ok = waiting(second)
        first.run("commit")
        return a, second.answer(), ok

    try:
        ws = admin.run(f"select public.hub_bootstrap('{owner}')->'workspace'->>'id'")
        admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{boss}', 'admin'), ('{ws}', '{gone}', 'admin')")
        gen = admin.run(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
        code = admin.run(f"select public.hub_connect_create('{owner}', '{ws}', 'asker', null, array['{gen}']::uuid[], '[]')->>'connect_code'")
        token = admin.run(f"select public.hub_pair_token('{code}')->>'token'")
        assert token.startswith("bdl_"), token

        a = ask()
        one, two, ok = together(decide(owner, a, "approved"), decide(boss, a, "rejected"))
        check("1. the second person waits for the first", ok)
        check("... the first one's decision counts, the second is told", one == "approved true" and two.startswith("ERROR 55000"), (one, two))
        check("... one result, event and audit entry", outcome(a) == "approved 1 1 1", outcome(a))

        a = ask()
        one, two, ok = together(decide(owner, a, "approved"), decide(owner, a, "approved"))
        check("2. a double click waits and gets the same result", ok and (one, two) == ("approved true", "approved false"), (one, two))
        check("... one result, event and audit entry", outcome(a) == "approved 1 1 1", outcome(a))

        a = ask()
        one, two, ok = together(cancel(a), decide(owner, a, "approved"))
        check("3. taken back first: the decision waits and is refused", ok and one == "cancelled" and two.startswith("ERROR 55000"), (one, two))
        check("... no result", outcome(a) == "cancelled 0 0 0", outcome(a))
        a = ask()
        one, two, ok = together(decide(owner, a, "approved"), cancel(a))
        check("... decided first: taking back waits and is refused", ok and one == "approved true" and two.startswith("ERROR 55000"), (one, two))
        check("... the decision stands", outcome(a) == "approved 1 1 1", outcome(a))

        a = ask()
        one, two, ok = together(f"select public.hub_remove_member('{owner}', '{ws}', '{gone}')->>'previous_role'", decide(gone, a, "approved"))
        check("4. a person being removed: the decision waits and is refused", ok and one == "admin" and two.startswith("ERROR P0002"), (one, two))
        check("... still open", outcome(a) == "pending 0 0 0", outcome(a))

        a = ask("clock_timestamp() + interval '3 seconds'")
        first.run("begin")
        first.run(f"select 1 from public.approvals where id = '{a}' for update")
        second.send(decide(owner, a, "approved"))
        early = admin.run(f"select expires_at > clock_timestamp() from public.approvals where id = '{a}'") == "t"
        ok = waiting(second)
        time.sleep(3.2)
        first.run("commit")
        r = second.answer()
        check("5. pressed in time, the lock came too late: refused", early and ok and r.startswith("ERROR 55000"), (early, ok, r))
        check("... no result", outcome(a).endswith(" 0 0 0"), outcome(a))

        side = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'side', '{owner}') returning id")
        a = admin.run(f"select public.hub_request_approval(null, '{boss}', '{side}', null, 'Do it', null, null, null)->>'approval_id'")
        first.run("reset role")
        _, two, ok = together(f"delete from public.channels where id = '{side}'", decide(owner, a, "approved"))
        first.run("set role service_role")
        check("6. a channel being deleted: the decision waits and is refused", ok and two.startswith("ERROR P0002"), two)

        a = ask()
        for i, s in enumerate(crowd):
            s.send(decide((owner, boss)[i % 2], a, ("approved", "rejected")[i // 2 % 2]))
        got = [s.answer() for s in crowd]
        check("7. of eight at once exactly one decides", sum(r.endswith(" true") for r in got) == 1
              and all(r.endswith((" true", " false")) or r.startswith("ERROR 55000") for r in got), got)
        won = next((r.split()[0] for r in got if r.endswith(" true")), "?")
        check("... one result, event and audit entry", outcome(a) == f"{won} 1 1 1", outcome(a))
    finally:
        first.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
