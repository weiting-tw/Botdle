"""One invite code in several hands at the same moment, on a scratch database:

  1. two addresses for the last of the 3 places: one is opened, the other gets nothing
  2. ten addresses at once for a new code: exactly 3 are opened
  3. two accounts that one code opened sign in at once: exactly one comes in
  4. an old account is opened again, by a newer code or the same one, while the sweep runs: it stays
  5. two codes for the last account of the day: one is opened, the other gets nothing
  6. ten codes at once on a day with 4 left: exactly 4 are opened

Two sessions need committed rows, so this makes throwaway accounts, switches the
invite codes on while it runs, and puts everything back at the end. Run it alone.
Numbers 1, 3, 4 and 5 wait until the other session is seen waiting for a lock. Never point
it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/invite_friends_race.py
"""
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"invite-friends-race-{os.getpid()}-{int(time.time())}"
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
    admin, first, second, sweep = (Session() for _ in range(4))
    crowd = [Session() for _ in range(10)]
    for s in (first, second, *crowd):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(100):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    def person(name):
        return admin.run("insert into auth.users (id, email, aud, role, email_confirmed_at) values "
                         f"(gen_random_uuid(), '{MAIL}-{name}@example.test', 'authenticated', 'authenticated', now()) returning id")

    def new_code():
        return admin.run(f"select public.hub_invite_create('{boss}', 'free', 1, '{MAIL}', 1, 1)->'codes'->0->>'code'")

    def opens(code, name):
        return f"select public.hub_invite_open('{code}', '{MAIL}-{name}@example.test')->>'status'"

    def places(code):
        return admin.run("select count(*) from private.invite_openings o join private.invite_codes c on c.id = o.code_id "
                         f"where c.code_hash = private.hub_sha256(private.hub_norm_code('{code}'))")

    before = admin.run("select format('required_from = %L, admin_user_id = %L, open_accounts = %L, open_per_day = %L', required_from, admin_user_id, open_accounts, open_per_day) from private.invite_settings")
    today = admin.run("select coalesce(sum(opened), 0) from private.invite_open_days where day = private.invite_day()")
    boss = person("boss")

    def left_today(n):
        admin.run(f"update private.invite_settings set open_per_day = {n} + (select coalesce(sum(opened), 0) from private.invite_open_days where day = private.invite_day())")

    try:
        admin.run(f"update private.invite_settings set required_from = now() - interval '1 hour', admin_user_id = '{boss}', open_accounts = true, open_per_day = 100000")

        code = new_code()
        got = [first.run(opens(code, "a")), first.run(opens(code, "b"))]
        first.run("begin")
        got.append(first.run(opens(code, "c")))
        second.send(opens(code, "d"))
        waited = waiting(second)
        first.run("commit")
        got.append(second.answer())
        check("the last of 3 places, asked for twice at once: the second waits, and gets nothing",
              waited and got == ["ok", "ok", "ok", "too_many"] and places(code) == "3", (waited, got, places(code)))

        code = new_code()
        for i, s in enumerate(crowd):
            s.send(opens(code, f"crowd{i}"))
        got = sorted(s.answer() for s in crowd)
        check("ten addresses at once: exactly 3 are opened", got == ["ok"] * 3 + ["too_many"] * 7 and places(code) == "3", (got, places(code)))

        code = new_code()
        two = [person("x"), person("y")]
        for who in ("x", "y"):
            first.run(opens(code, who))
        first.run("begin")
        got = [first.run(f"select public.hub_invite_redeem('{two[0]}', null)->>'status'")]
        second.send(f"select public.hub_invite_redeem('{two[1]}', null)->>'status'")
        waited = waiting(second)
        first.run("commit")
        got.append(second.answer())
        uses = admin.run(f"select uses from private.invite_codes where code_hash = private.hub_sha256(private.hub_norm_code('{code}'))")
        check("two accounts of one code sign in at once: one comes in", waited and got == ["ok", "used_up"] and uses == "1", (waited, got, uses))

        for name, codes in (("a newer code", (new_code(), new_code())), ("the same code", (new_code(),) * 2)):
            mail = f"old{len(results)}"
            opening = admin.run(f"select public.hub_invite_open('{codes[0]}', '{MAIL}-{mail}@example.test')->>'opening'")
            who = person(mail)
            admin.run(f"update auth.users set created_at = now() - interval '8 days', raw_app_meta_data = jsonb_build_object('invite_opening', '{opening}') where id = '{who}'")
            admin.run(f"select public.hub_invite_opened('{opening}', '{who}')")
            admin.run(f"update private.invite_openings set opened_at = now() - interval '8 days' where id = '{opening}'")
            first.run("begin")
            got = [first.run(opens(codes[1], mail))]
            sweep.send("select private.invite_sweep()")
            waited = waiting(sweep)
            first.run("commit")
            sweep.answer()
            left = admin.run(f"select count(*) from auth.users where id = '{who}'")
            check(f"{name} opens an old account while the sweep runs: it stays", waited and got == ["ok"] and left == "1", (waited, got, left))

        two = [new_code(), new_code()]
        left_today(1)
        first.run("begin")
        got = [first.run(opens(two[0], "last1"))]
        second.send(opens(two[1], "last2"))
        waited = waiting(second)
        first.run("commit")
        got.append(second.answer())
        check("the last account of the day, asked for with two codes at once: the second waits, and gets nothing",
              waited and got == ["ok", "full"] and [places(c) for c in two] == ["1", "0"], (waited, got))

        ten = [new_code() for _ in crowd]
        left_today(4)
        for i, s in enumerate(crowd):
            s.send(opens(ten[i], f"day{i}"))
        got = sorted(s.answer() for s in crowd)
        check("ten codes at once with 4 accounts left: exactly 4 are opened", got == ["full"] * 6 + ["ok"] * 4, got)
    finally:
        for s in (first, second):
            s.run("rollback")
        admin.run(f"update private.invite_settings set {before}")
        admin.run(f"update private.invite_open_days set opened = {today} where day = private.invite_day()")
        admin.run(f"delete from private.invite_redemptions where email like '{MAIL}%'")
        admin.run(f"delete from private.invite_codes where label = '{MAIL}'")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
        for s in (admin, first, second, sweep, *crowd):
            s.p.stdin.close()
            s.p.wait(10)
    print(f"{sum(results)}/{len(results)} passed")
    return 0 if all(results) and len(results) == 7 else 1


if __name__ == "__main__":
    sys.exit(main())
