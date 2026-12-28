"""The connection of an AI assistant is ended while one of its sign-ins makes its first call, on a scratch database:

  1. it goes back to a bot it left, which is ended meanwhile
  2. it goes to another workspace, and the bot it uses is ended meanwhile
  3. it has gone back, and then the bot is ended: that waits for it, and counts
  4. its bot is deleted, or gets another name: both finish
  5. its workspace is deleted, while a sign-in from before the end waits behind a newer one

Two sessions need committed rows, so this makes a throwaway person and deletes them at the end. Every step waits
until the other session is seen waiting for a lock. Never point it at the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/mcp_newer_sign_in_race.py
"""
import os
import sys
import time

from member_removal_race import Session, check, results


def main():
    admin, caller, second, other = (Session() for _ in range(4))

    def waiting(s):
        for _ in range(200):
            if admin.run(f"select wait_event_type from pg_stat_activity where pid = {s.pid}") == "Lock":
                return True
            time.sleep(0.05)
        return False

    who = admin.run(f"insert into auth.users (id, email, aud, role) values (gen_random_uuid(), 'newer-race-{os.getpid()}-{int(time.time())}@example.test', 'authenticated', 'authenticated') returning id")
    clients = []
    try:
        home, work = (admin.run(f"insert into public.workspaces (name, owner_id) values ('{name}', '{who}') returning id") for name in ("Home", "Work"))

        def client():
            kind = admin.run("select atttypid::regtype from pg_attribute where attrelid = 'auth.oauth_clients'::regclass and attname = 'registration_type'")
            clients.append(admin.run("insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method) values "
                                     f"(gen_random_uuid(), (enum_range(null::{kind}))[1], 'http://localhost/cb', 'authorization_code', 'Racer', 'none') returning id"))
            return clients[-1]

        def sign_in(k, workspace):
            if workspace:
                admin.run(f"select public.hub_mcp_choose_workspace('{who}', '{k}', '{workspace}')")
            return admin.run(f"insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) values (gen_random_uuid(), '{who}', clock_timestamp(), now(), '{k}') returning id")

        def call(k, s):
            return f"select 'got a bot' from public.hub_mcp_token_for('{who}', '{k}', '{s}')"

        def bot(k, workspace):
            return admin.run(f"select c.id from private.mcp_connectors m join public.connectors c on c.id = m.connector_id where m.client_id = '{k}' and c.workspace_id = '{workspace}'")

        def end(c):
            return f"select public.hub_revoke_connector('{who}', '{c}', 'test')->>'failed_events'"

        def live(k):
            return admin.run(f"select count(*) from private.mcp_connectors m join public.connectors c on c.id = m.connector_id where m.client_id = '{k}' and not m.away and c.status <> 'revoked'")

        ended = lambda x: x.startswith("ERROR 28000 this bot was revoked")

        k = client()
        got = [admin.run(call(k, sign_in(k, home))), admin.run(call(k, sign_in(k, work)))]
        back = sign_in(k, home)
        there, here = bot(k, home), bot(k, work)
        other.run("begin")
        other.run(f"select 1 from public.connectors where id = '{here}' for update")
        caller.send(call(k, back))
        met = waiting(caller)
        r = admin.run(end(there))
        other.run("commit")
        a = caller.answer()
        check("the bot it goes back to is ended meanwhile: refused, and no new connection", got == ["got a bot"] * 2 and met and r == "0" and ended(a) and bot(k, home) == there, (got, met, r, a))
        a = admin.run(call(k, sign_in(k, home)))
        check("a sign-in from after that connects it", a == "got a bot" and live(k) == "1", a)
        check("and the one from before doesn't count any more", admin.run(call(k, back)).startswith("ERROR 28000"))

        k = client()
        got = admin.run(call(k, sign_in(k, home)))
        go = sign_in(k, work)
        other.run("begin")
        r = other.run(end(bot(k, home)))
        caller.send(call(k, go))
        met = waiting(caller)
        other.run("commit")
        a = caller.answer()
        check("the bot it uses is ended as it goes elsewhere: refused, and nothing is made there", got == "got a bot" and r == "0" and met and ended(a) and bot(k, work) == "", (got, r, met, a))

        k = client()
        got = [admin.run(call(k, sign_in(k, home))), admin.run(call(k, sign_in(k, work)))]
        back = sign_in(k, home)
        caller.run("begin")
        a = caller.run(call(k, back))
        other.send(end(bot(k, home)))
        met = waiting(other)
        caller.run("commit")
        r = other.answer()
        check("it has gone back first: the end waits for that, and ends it", got == ["got a bot"] * 2 and a == "got a bot" and met and r == "0" and ended(admin.run(call(k, back))) and live(k) == "0", (got, a, met, r))

        k = client()
        got = admin.run(call(k, sign_in(k, home)))
        gone = bot(k, home)
        admin.run(end(gone))
        agent = admin.run(f"select agent_id from public.connectors where id = '{gone}'")
        other.run("begin")
        other.run(f"select 1 from public.agents where id = '{agent}' for update")  # as hub_delete_agent begins
        caller.send(call(k, sign_in(k, home)))
        met = waiting(caller)
        r = other.run(f"select public.hub_delete_agent('{who}', '{agent}')->>'left_channels'")
        other.run("commit")
        a = caller.answer()
        check("its bot is deleted meanwhile: that goes through, and it gets a new one", got == "got a bot" and met and r.isdigit() and a == "got a bot" and live(k) == "1", (got, met, r, a))

        k = client()
        got = admin.run(call(k, sign_in(k, home)))
        gone = bot(k, home)
        admin.run(end(gone))
        agent = admin.run(f"select agent_id from public.connectors where id = '{gone}'")
        newer = sign_in(k, home)
        other.run("begin")
        other.run(f"select 1 from public.workspaces where id = '{home}' for no key update")  # as hub_rename_agent begins
        caller.send(call(k, newer))
        met = waiting(caller)
        r = other.run(f"select public.hub_rename_agent('{who}', '{agent}', 'Another name')->>'display_name'")
        other.run("commit")
        a = caller.answer()
        check("its bot gets another name meanwhile: both go through", got == "got a bot" and met and r == "Another name" and a == "got a bot" and live(k) == "1", (got, met, r, a))

        # Without a choice of workspace, as an assistant from before there was one: it goes to the oldest.
        k = client()
        oldest = admin.run(f"insert into public.workspaces (name, owner_id, created_at) values ('Oldest', '{who}', now() - interval '1 year') returning id")
        before = sign_in(k, None)
        got = admin.run(call(k, before))
        r = admin.run(end(bot(k, oldest)))
        newer = sign_in(k, None)
        other.run("begin")
        other.run(f"delete from public.workspaces where id = '{oldest}'")
        caller.send(call(k, newer))
        met = waiting(caller)
        second.send(call(k, before))
        met = met and waiting(second)
        other.run("commit")
        caller.answer()  # what it ran into is gone: it may have to call again
        a = second.answer()
        check("its workspace is deleted: the sign-in from before the end gets nothing", got == "got a bot" and r == "0" and met and a.startswith("ERROR 28000"), (got, r, met, a))
    finally:
        for s in (caller, second, other):
            s.run("rollback")
        admin.run(f"delete from public.workspaces where owner_id = '{who}'")
        admin.run(f"delete from auth.users where id = '{who}'")
        for k in clients:
            admin.run(f"delete from auth.oauth_clients where id = '{k}'")
    print(f"\n{sum(results)}/{len(results)} passed")
    return 0 if len(results) == 8 and all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
