"""A bot asks for a channel, and people decide, while something else happens to it, on a scratch database:

  1. two admins approve at once: one channel, of the first
  2. one approves while another rejects, in either order: a channel only when the approval was first
  3. the same call twice at once: one request
  4. the bot is no longer allowed to while a person approves, or while it asks: whichever is first counts
  5. two requests for the same name are approved at once: one channel, the other request still waits
  6. a bot that is to join is being deleted: the channel is made without it
  7. another bot's message calls the bot while it asks, in a channel with a budget: no deadlock
  8. the bot's owner is being removed while it asks: no deadlock
  9. eight at once: one channel for eight decisions, three requests for eight names

Two sessions need committed rows, so this makes throwaway workspaces and deletes them at the end. Every step but
the last waits until the other session is seen waiting for a lock. Never point it at the hosted project.
Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/bots_ask_for_channels_race.py
"""
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"ask-race-{os.getpid()}-{int(time.time())}"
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

    owner, boss, gone = admin.run(
        f"insert into auth.users (id, email, aud, role) select u, '{MAIL}-' || u || '@example.test', 'authenticated', "
        "'authenticated' from (select gen_random_uuid() u from generate_series(1, 3)) x returning id").split()

    def connect(who, handle):
        code = admin.run(f"select public.hub_connect_create('{who}', '{ws}', '{handle}', null, array['{gen}']::uuid[], '[]')->>'connect_code'")
        token = admin.run(f"select public.hub_pair_token('{code}')->>'token'")
        assert token.startswith("bdl_"), token
        return token, admin.run(f"select id from public.agents where workspace_id = '{ws}' and handle = '{handle}'")

    def ask(token, name, bots=""):
        return (f"select r->>'status' || ' ' || (r->>'duplicate') || ' ' || (r->>'approval_id') "
                f"from public.hub_create_channel('{token}', '{gen}', null, '{name}', null, array[{bots}]::text[]) r")

    def asked(token, name, bots=""):
        r = admin.run(ask(token, name, bots))
        assert r.startswith("pending false "), r
        return r.split()[2]

    def decide(who, a, decision):
        return f"select r->>'status' || ' ' || (r->>'changed') from public.hub_decide_approval('{who}', '{a}', '{decision}', null) r"

    def rule(mode):
        return f"select public.hub_set_bot_permission('{owner}', '{one}', 'workspace', null, 'create_channels', null, '{mode}')->>'mode'"

    def cancel_all():
        admin.run(f"update public.approvals set status = 'cancelled' where workspace_id = '{ws}' and status = 'pending'")

    def channel(name):
        """Who made it and who is in it, once for each channel of the name."""
        return admin.run(f"""select case c.created_by when '{owner}' then 'owner' when '{boss}' then 'boss' end || ':' ||
            (select string_agg(coalesce(a.handle, 'person'), ' ' order by a.handle nulls first) from public.channel_members m
               left join public.agents a on a.id = m.agent_id where m.channel_id = c.id)
            from public.channels c where c.workspace_id = '{ws}' and c.name = '{name}'""")

    def status(a):
        return admin.run(f"select status from public.approvals where id = '{a}'")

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
        t_one, one = connect(owner, "one")
        t_two, two = connect(owner, "two")
        t_gone, _ = connect(gone, "leaver")

        a = asked(t_one, "both")
        x, y, ok = together(decide(owner, a, "approved"), decide(boss, a, "approved"))
        check("1. the second admin waits and is told", ok and x == "approved true" and y.startswith("ERROR 55000"), (x, y, ok))
        check("... one channel, of the first", channel("both") == "owner:person one", channel("both"))

        a = asked(t_one, "yes-no")
        x, y, ok = together(decide(owner, a, "approved"), decide(boss, a, "rejected"))
        check("2. approved first: rejecting waits and is refused", ok and x == "approved true" and y.startswith("ERROR 55000"), (x, y, ok))
        check("... the channel stays", channel("yes-no") == "owner:person one" and status(a) == "approved", channel("yes-no"))
        a = asked(t_one, "no-yes")
        x, y, ok = together(decide(owner, a, "rejected"), decide(boss, a, "approved"))
        check("... rejected first: approving waits and is refused", ok and x == "rejected true" and y.startswith("ERROR 55000"), (x, y, ok))
        check("... no channel", channel("no-yes") == "" and status(a) == "rejected", channel("no-yes"))

        x, y, ok = together(ask(t_one, "twice"), ask(t_one, "twice"))
        check("3. the same call at once waits and gets the same request", ok and x.startswith("pending false ") and y == x.replace("false", "true"), (x, y, ok))

        a = asked(t_one, "off-first")
        x, y, ok = together(rule("off"), decide(boss, a, "approved"))
        check("4. turned off first: approving waits and is refused", ok and x == "off" and y.startswith("ERROR 55000 channel_asker_off"), (x, y, ok))
        check("... no channel, the request still waits", channel("off-first") == "" and status(a) == "pending", (channel("off-first"), status(a)))
        admin.run(rule("ask"))
        x, y, ok = together(decide(boss, a, "approved"), rule("off"))
        check("... approved first: turning off waits, the channel is there", ok and (x, y) == ("approved true", "off") and channel("off-first") == "boss:person one", (x, y, ok))
        admin.run(rule("ask"))
        x, y, ok = together(rule("off"), ask(t_one, "off-ask"))
        check("... turned off while it asks: refused", ok and y.startswith("ERROR 42501 bot_permission"), (x, y, ok))
        admin.run(rule("ask"))
        cancel_all()

        a, b = asked(t_one, "same"), asked(t_two, "same")
        x, y, ok = together(decide(owner, a, "approved"), decide(boss, b, "approved"))
        check("5. two requests for a name: the second one waits and is refused", ok and x == "approved true" and y.startswith("ERROR 55000 channel_exists"), (x, y, ok))
        check("... one channel, the other request still waits", channel("same") == "owner:person one" and status(b) == "pending", (channel("same"), status(b)))
        cancel_all()

        _, extra = connect(owner, "extra")
        admin.run(f"select public.hub_revoke_connector('{owner}', id, 'x') from public.connectors where agent_id = '{extra}'")
        a = asked(t_one, "without", "'extra', 'two'")
        x, y, ok = together(f"select public.hub_delete_agent('{owner}', '{extra}')->>'handle'", decide(boss, a, "approved"))
        check("6. a bot is being deleted: approving waits", ok and (x, y) == ("extra", "approved true"), (x, y, ok))
        check("... and the channel is made without it", channel("without") == "boss:person one two", channel("without"))

        admin.run(f"update public.channels set daily_message_budget = 1000 where id = '{gen}'")
        first.run("begin")
        first.run(f"select pg_advisory_xact_lock(hashtextextended('botdle.channel_budget.{gen}', 0))")  # as any message of a bot there
        second.send(ask(t_one, "budget"))
        ok = waiting(second)
        x = first.run(f"select public.hub_send_message('{t_two}', '{gen}', '@one hi', null, null, 'text')->>'hop'")
        first.run("commit")
        y = second.answer()
        check("7. a message that calls the bot while it asks: both go through", ok and x == "1" and y.startswith("pending false "), (x, y, ok))
        admin.run(f"update public.channels set daily_message_budget = null where id = '{gen}'")

        admin.run("update public.connector_credentials set last_used_at = null")  # the next call writes it
        first.run("begin")
        first.run(f"select 1 from public.workspaces where id = '{ws}' for no key update")  # as hub_remove_member begins
        second.send(ask(t_gone, "leaving"))
        ok = waiting(second)
        x = first.run(f"select public.hub_remove_member('{owner}', '{ws}', '{gone}')->>'revoked_connectors'")
        first.run("commit")
        y = second.answer()
        check("8. its owner is being removed: that goes through, and the bot is refused", ok and x == "1" and y.startswith("ERROR 28000"), (x, y, ok))
        check("... no request", admin.run("select count(*) from public.approvals where action_args->>'name' = 'leaving'") == "0")
        cancel_all()

        a = asked(t_one, "crowd")
        for i, s in enumerate(crowd):
            s.send(decide((owner, boss)[i % 2], a, ("approved", "rejected")[i // 2 % 2]))
        got = [s.answer() for s in crowd]
        check("9. of eight at once exactly one decides", sum(r.endswith(" true") for r in got) == 1
              and all(r.endswith((" true", " false")) or r.startswith("ERROR 55000") for r in got), got)
        check("... and there is a channel only if it was approved", (channel("crowd") != "") == (status(a) == "approved"), (channel("crowd"), status(a)))
        for i, s in enumerate(crowd):
            s.send(ask(t_one, f"crowd-{i}"))
        got = [s.answer() for s in crowd]
        check("... of eight names at once three wait", sum(r.startswith("pending false ") for r in got) == 3
              and sum(r.startswith("ERROR 54000 channel_requests") for r in got) == 5, got)
    finally:
        first.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id in (select id from auth.users where email like '{MAIL}%')")
        admin.run(f"delete from auth.users where email like '{MAIL}%'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
