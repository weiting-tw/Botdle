"""Removing a member while something of theirs is in flight, on a scratch database:

  1. they ask for a connect code: refused, no code is left behind
  2. their client subscribes a webhook on a bot they share: refused
  3. their connect code is being exchanged: both finish, the token is dead
  4. their connector is being revoked: both finish

Two sessions need committed rows, so this makes throwaway workspaces and deletes
them at the end. Every step waits until the other session is seen waiting for a
lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/member_removal_race.py
"""
import os
import shlex
import subprocess
import sys
import threading
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"removal-race-{os.getpid()}-{int(time.time())}"
results = []
LIMIT = 60  # seconds for one answer: far more than any step takes


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail}"), flush=True)


class Session:
    """One psql. An error comes back as text, 'ERROR <sqlstate> <message>'. Without an answer in LIMIT seconds
    the test fails and says who waits for whom: when a test reads the answer of one session before it lets
    another go on that the first waits for, the database sees no deadlock and waits for ever."""

    def __init__(self):
        self.p = subprocess.Popen(PSQL + ["-qAtX"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  text=True, bufsize=1)
        self.pid = 0
        self.pid = self.run("select pg_backend_pid()")
        # For what is left in the database when the test itself is stopped: all later than LIMIT.
        self.run(f"set lock_timeout = '{LIMIT + 10}s'; set statement_timeout = '{LIMIT + 20}s'; "
                 f"set idle_in_transaction_session_timeout = '{LIMIT + 60}s'")

    def send(self, sql):
        self.p.stdin.write(sql + "\n;\n\\if :ERROR\n\\echo ERROR :SQLSTATE :LAST_ERROR_MESSAGE\n\\endif\n\\echo ~done~\n")

    def stuck(self):
        try:
            state = subprocess.run(PSQL + ["-qAtXc", "select concat_ws(' | ', pid, 'waits for ' || nullif(pg_blocking_pids(pid)::text, '{}'), state, "
                                   "wait_event_type || ':' || wait_event, now() - xact_start, left(query, 300)) from pg_stat_activity "
                                   "where backend_type = 'client backend' and pid <> pg_backend_pid() order by xact_start",
                                   "-c", f"select pg_terminate_backend({self.pid})"],
                                   stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
            state = state.stdout + state.stderr
        except subprocess.TimeoutExpired:
            state = "nor does the database say why"
        check(f"session {self.pid} answers within {LIMIT} seconds", False, "\n" + state)
        self.p.kill()

    def answer(self):
        lines = []
        late = threading.Timer(LIMIT, self.stuck)
        late.daemon = True
        late.start()
        try:
            for line in self.p.stdout:
                if line.strip() == "~done~":
                    return "\n".join(lines)
                lines.append(line.rstrip("\n"))
        finally:
            late.cancel()
        late.join()  # it may be saying why
        raise RuntimeError("psql ended")

    def run(self, sql):
        self.send(sql)
        return self.answer()


def main():
    admin, holder, first, second = (Session() for _ in range(4))
    for s in (first, second):
        s.run("set role service_role")

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    def code(ws, who, handle):
        return admin.run(f"select public.hub_connect_create('{who}', '{ws}', '{handle}', null, '{{}}', '[]')->>'connect_code'")

    def code_of_other(ws, who, handle):
        """Only a bot's owner may connect it now. A bot that two people are connected to comes from
        before: make `who` its creator for the call, then switch back."""
        bot = f"from public.agents where workspace_id = '{ws}' and handle = '{handle}'"
        was = admin.run(f"select created_by {bot}")
        admin.run(f"update public.agents set created_by = '{who}' where workspace_id = '{ws}' and handle = '{handle}'")
        got = code(ws, who, handle)
        admin.run(f"update public.agents set created_by = '{was}' where workspace_id = '{ws}' and handle = '{handle}'")
        return got

    def pair(ws, who, handle, make=code):
        return admin.run(f"select public.hub_pair_token('{make(ws, who, handle)}')->>'token'")

    def alive(token):
        return not first.run(f"select public.hub_heartbeat('{token}', 'idle', null)").startswith("ERROR 28000")

    def workspace():
        """The owner, two admins (the first is the one removed) and the workspace."""
        ids = admin.run(f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
                        "'authenticated' from (select gen_random_uuid() u from generate_series(1, 3)) x returning id").split()
        ws = admin.run(f"select public.hub_bootstrap('{ids[0]}')->'workspace'->>'id'")
        admin.run(f"insert into public.workspace_members (workspace_id, user_id, role) values ('{ws}', '{ids[1]}', 'admin'), ('{ws}', '{ids[2]}', 'admin')")
        return (*ids, ws)

    def remove(owner, who, ws):
        return f"select public.hub_remove_member('{owner}', '{ws}', '{who}')->>'previous_role'"

    try:
        # 1. The removal is not committed yet when they ask for a code.
        owner, gone, other, ws = workspace()
        second.run("begin")
        second.run(remove(owner, gone, ws))
        first.send(f"select public.hub_connect_create('{gone}', '{ws}', 'late', null, '{{}}', '[]')->>'connect_code'")
        check("a connect code asked for during the removal waits for it", waiting(first))
        second.run("commit")
        r = first.answer()
        check("... and is refused", r.startswith("ERROR 42501"), r)
        n = admin.run(f"select count(*) from public.pairing_codes where workspace_id = '{ws}' and approved_by = '{gone}' and status = 'approved'")
        check("... and no code is left", n == "0", n)

        # 2. The same with a webhook on a bot that stays.
        owner, gone, other, ws = workspace()
        theirs, mine = pair(ws, other, "shared"), pair(ws, gone, "shared", code_of_other)
        second.run("begin")
        second.run(remove(owner, gone, ws))
        first.send(f"select public.hub_mcp_subscribe('{mine}', 'mention.created', '{{}}', 'https://hook.test.invalid/', 'whsec_x', 3600, true)")
        check("a webhook subscribed during the removal waits for it", waiting(first))
        second.run("commit")
        r = first.answer()
        check("... and is refused", r.startswith("ERROR 28000"), r)
        check("the shared bot runs on for the other person only", alive(theirs) and not alive(mine))

        # 3. The exchange has claimed the code; the removal waits for that code.
        owner, gone, other, ws = workspace()
        theirs = pair(ws, other, "shared")
        c = code_of_other(ws, gone, "shared")
        holder.run("begin")
        holder.run("select 1 from public.connectors c join public.agents a on a.id = c.agent_id "
                   f"where a.workspace_id = '{ws}' and a.handle = 'shared' for update of c")
        first.send(f"select public.hub_pair_token('{c}')->>'token'")
        ok = waiting(first)
        second.send(remove(owner, gone, ws))
        check("the removal waits for an exchange in flight", ok and waiting(second))
        holder.run("commit")
        token, r = first.answer(), second.answer()
        check("both finish", token.startswith("bdl_") and r == "admin", (token[:40], r))
        check("... and the new token does not work", not alive(token) and alive(theirs))

        # 4. The owner revokes their connector, someone else removes them.
        owner, gone, other, ws = workspace()
        token = pair(ws, gone, "own")
        code_of_other(ws, other, "own")
        conn = admin.run(f"select c.id from public.connectors c join public.agents a on a.id = c.agent_id where a.workspace_id = '{ws}' and a.handle = 'own'")
        holder.run("begin")
        holder.run(f"select 1 from public.pairing_codes where workspace_id = '{ws}' and status = 'approved' for update")
        first.send(f"select public.hub_revoke_connector('{owner}', '{conn}', null)->>'cancelled_codes'")
        ok = waiting(first)
        second.send(remove(other, gone, ws))
        check("the removal waits for a revoke in flight", ok and waiting(second))
        holder.run("commit")
        r = (first.answer(), second.answer())
        check("both finish", r == ("1", "admin"), r)
        check("... and the bot is cut off", not alive(token))
    finally:
        holder.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
