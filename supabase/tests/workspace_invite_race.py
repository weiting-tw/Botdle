"""Joining by invite link while something else happens, on a scratch database:

  1. two people take the last use at once: exactly one joins
  2. eight at once for one use: exactly one joins
  3. joining and the link being taken back, in either order
  4. joining and the creator being removed or made a member, in either order
  5. the same person twice, with one link and with two
  6. a picked channel being deleted while someone joins: it is skipped

Two sessions need committed rows, so this makes throwaway workspaces and deletes
them at the end. Every step but number 2 waits until the other session is seen
waiting for a lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/workspace_invite_race.py
"""
import json
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"invite-race-{os.getpid()}-{int(time.time())}"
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

    def people(n):
        return admin.run(f"insert into auth.users (id, email, aud, role, email_confirmed_at) select u, '{MAIL}-' || u || '@example.test', "
                         f"'authenticated', 'authenticated', now() from (select gen_random_uuid() u from generate_series(1, {n})) x "
                         "returning id").split()

    def link(by, uses=1, channels=None):
        chs = channels or [gen]
        return json.loads(admin.run(f"select public.hub_workspace_invite_create('{by}', '{ws}', 'member', "
                                    f"array[{','.join(repr(c) for c in chs)}]::uuid[], {uses}, 1)"))

    def accept(who, l):
        return f"select public.hub_workspace_invite_accept('{who}', '{l['token']}')->>'status'"

    def revoke(by, l):
        return f"select public.hub_workspace_invite_revoke('{by}', '{l['id']}')->>'changed'"

    def state(l, *who):
        """Uses, recorded uses, and how many of `who` are members."""
        ids = ",".join(f"'{w}'" for w in who)
        return admin.run(f"""select i.uses || ' ' || (select count(*) from private.workspace_invite_uses u where u.invite_id = i.id)
            || ' ' || (select count(*) from public.workspace_members m where m.workspace_id = i.workspace_id and m.user_id in ({ids}))
            from private.workspace_invites i where i.id = '{l['id']}'""")

    def together(one, two):
        """Runs `one`, starts `two` while it is not committed. The answers, and whether `two` waited."""
        first.run("begin")
        a = first.run(one)
        second.send(two)
        ok = waiting(second)
        first.run("commit")
        return a, second.answer(), ok

    try:
        owner, boss = people(2)
        ws = admin.run(f"select public.hub_bootstrap('{owner}')->'workspace'->>'id'")
        admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{boss}', 'admin')")
        gen = admin.run(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")

        a, b = people(2)
        l = link(owner)
        one, two, ok = together(accept(a, l), accept(b, l))
        check("1. the second of two waits for the first", ok)
        check("... one joins, the other finds it used up", (one, two) == ("ok", "used_up"), (one, two))
        check("... one use, one record, one member", state(l, a, b) == "1 1 1", state(l, a, b))

        many = people(8)
        l = link(owner)
        for s, who in zip(crowd, many):
            s.send(accept(who, l))
        got = sorted(s.answer() for s in crowd)
        check("2. of eight at once exactly one joins", got == ["ok"] + ["used_up"] * 7, got)
        check("... one use, one record, one member", state(l, *many) == "1 1 1", state(l, *many))

        a, = people(1)
        l = link(owner)
        one, two, ok = together(revoke(owner, l), accept(a, l))
        check("3. taken back first: joining waits and is refused", ok and (one, two) == ("true", "revoked"), (ok, one, two))
        check("... nobody joined", state(l, a) == "0 0 0", state(l, a))
        a, = people(1)
        l = link(owner)
        one, two, ok = together(accept(a, l), revoke(owner, l))
        check("... joined first: taking back waits, then counts", ok and (one, two) == ("ok", "true"), (ok, one, two))
        check("... the one who was first is in", state(l, a) == "1 1 1", state(l, a))

        ends = {
            "removed": lambda who: f"select public.hub_remove_member('{owner}', '{ws}', '{who}')->>'previous_role'",
            "made a member": lambda who: f"select public.hub_set_member_role('{owner}', '{ws}', '{who}', 'member')->>'role'",
        }
        for what, end in ends.items():
            for creator_first in (True, False):
                creator, a = people(2)
                admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{creator}', 'admin')")
                l = link(creator, 5)
                if creator_first:
                    _, two, ok = together(end(creator), accept(a, l))
                    check(f"4. creator {what} first: joining waits and is refused", ok and two == "revoked", (ok, two))
                    check("... nobody joined", state(l, a) == "0 0 0", state(l, a))
                else:
                    one, two, ok = together(accept(a, l), end(creator))
                    check(f"... joined first, then creator {what}: it waits", ok and one == "ok" and not two.startswith("ERROR"), (ok, one, two))
                    check("... the one who was first is in, the link closed",
                          state(l, a) == "1 1 1" and admin.run(f"select revoked_at is not null from private.workspace_invites where id = '{l['id']}'") == "t",
                          state(l, a))

        a, = people(1)
        l = link(owner, 5)
        one, two, ok = together(accept(a, l), accept(a, l))
        check("5. the same person twice waits", ok)
        check("... joins once", (one, two) == ("ok", "already_member"), (one, two))
        check("... one use", state(l, a) == "1 1 1", state(l, a))
        a, = people(1)
        l, m = link(owner, 5), link(boss, 5)
        one, two, ok = together(accept(a, l), accept(a, m))
        check("... with two links: once", ok and (one, two) == ("ok", "already_member"), (ok, one, two))
        check("... the second link loses no use", state(m, a) == "0 0 1", state(m, a))

        a, = people(1)
        side = admin.run(f"insert into public.channels (workspace_id, name, created_by) values ('{ws}', 'side', '{owner}') returning id")
        l = link(owner, 5, [gen, side])
        first.run("reset role")
        _, two, ok = together(f"delete from public.channels where id = '{side}'", accept(a, l))
        first.run("set role service_role")
        check("6. a picked channel being deleted: joining waits, skips it", ok and two == "ok", (ok, two))
    finally:
        first.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        left = admin.run(f"delete from auth.users where email like '{MAIL}%'")
        if left.startswith("ERROR"):
            print("cleanup:", left)
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
