"""The button of the trial at the same moment, on a scratch database:

  1. pressed twice by one person: one trial, the second is told no
  2. by two accounts with the same mailbox: one trial
  3. the button and an invite code for a trial, in either order: one trial
  4. the button, and a paid plan written at that moment: the paid one stays, and no trial is used up

Two sessions need committed rows, so this makes throwaway accounts, switches plan limits on while
it runs, and puts everything back at the end. Run it alone. The second session is always seen
waiting for a lock first. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/pro_trial_race.py
"""
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"protrialrace{os.getpid()}t{int(time.time())}"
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
    for s in (first, second):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(100):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    def person(mail):
        u = admin.run("insert into auth.users (id, email, aud, role, email_confirmed_at) values "
                      f"(gen_random_uuid(), '{mail}', 'authenticated', 'authenticated', now()) returning id")
        admin.run(f"select public.hub_bootstrap('{u}')")
        return u

    def press(u):
        return f"select public.hub_plan_trial('{u}')->>'source'"

    def redeem(u):
        return f"select public.hub_invite_redeem('{u}', '{code}')->>'status'"

    def together(one, two):
        first.run("begin")
        got = [first.run(one)]
        second.send(two)
        waited = waiting(second)
        first.run("commit")
        return waited, got + [second.answer()]

    def trials(*who):
        ids = ",".join(f"'{u}'" for u in who)
        return admin.run(f"select count(*) from private.account_plans where source = 'trial' and user_id in ({ids})") \
            + admin.run(f"select count(*) from private.invite_redemptions where kind = 'trial' and user_id in ({ids})")

    before = admin.run("select enforce from private.plan_settings")
    boss_was = admin.run("select coalesce(quote_literal(admin_user_id), 'null') from private.invite_settings")
    try:
        admin.run("update private.plan_settings set enforce = true")
        boss = person(f"{MAIL}boss@example.test")
        admin.run(f"update private.invite_settings set admin_user_id = '{boss}'")
        code = admin.run(f"select public.hub_invite_create('{boss}', 'trial', 1, '{MAIL}', 9, 1)->'codes'->0->>'code'")
        no = "ERROR 55000 plan_trial"

        u = person(f"{MAIL}a@example.test")
        waited, got = together(press(u), press(u))
        check("pressed twice at once: one trial", waited and got[0] == "trial" and got[1].startswith(no) and trials(u) == "11", (waited, got, trials(u)))

        u, v = person(f"{MAIL}b@gmail.com"), person(f"{MAIL}.b@googlemail.com")
        waited, got = together(press(u), press(v))
        check("two accounts of one mailbox at once: one trial", waited and got[0] == "trial" and got[1].startswith(no) and trials(u, v) == "11", (waited, got, trials(u, v)))

        u = person(f"{MAIL}c@example.test")
        waited, got = together(press(u), redeem(u))
        check("the button, and a code at the same time: one trial", waited and got == ["trial", "already_on_plan"] and trials(u) == "11", (waited, got, trials(u)))

        u = person(f"{MAIL}d@example.test")
        waited, got = together(redeem(u), press(u))
        check("a code, and the button at the same time: one trial", waited and got[0] == "ok" and got[1].startswith(no) and trials(u) == "11", (waited, got, trials(u)))
        # first writes the paid plan, as the operator does; second sees no plan yet when it looks.
        first.run("reset role")
        for name, old in (("e", False), ("f", True)):
            u = person(f"{MAIL}{name}@example.test")
            if old:
                admin.run(f"insert into private.account_plans (user_id, plan_id, expires_at) values ('{u}', 'pro', now() - interval '1 day')")
            waited, got = together(f"insert into private.account_plans (user_id, plan_id) values ('{u}', 'pro') on conflict (user_id) do update "
                                   "set expires_at = null, source = 'manual' returning source", press(u))
            plan = admin.run(f"select source || ' ' || coalesce(expires_at::text, 'no end') from private.account_plans where user_id = '{u}'")
            used = admin.run(f"select count(*) from private.invite_redemptions where user_id = '{u}'")
            check(f"a paid plan at the same time ({'an old one goes on' if old else 'the first one'}): it stays, and the trial is not used up",
                  waited and got[0] == "manual" and got[1].startswith(no) and plan == "manual no end" and used == "0", (waited, got, plan, used))
    finally:
        for s in (first, second):
            s.run("rollback")
        admin.run(f"update private.plan_settings set enforce = '{before}'")
        admin.run(f"update private.invite_settings set admin_user_id = {boss_was}")
        admin.run(f"delete from private.invite_redemptions where email like '{MAIL}%'")
        admin.run(f"delete from private.invite_codes where label = '{MAIL}'")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
        for s in (admin, first, second):
            s.p.stdin.close()
            s.p.wait(10)
    print(f"{sum(results)}/{len(results)} passed")
    return 0 if all(results) and len(results) == 6 else 1


if __name__ == "__main__":
    sys.exit(main())
