"""Notifications when two things happen at once, on a scratch database:

  1. two senders ask for what is due: each notification goes to one of them, and replies
     that belong together are not split
  2. the page says "seen" while a sender takes the same rows: both finish
  3. two people subscribe the same browser: one row, of the later one
  4. two browsers become the 20th of one person: 20 stay
  5. two calls save a key pair: the first one stays
  6. a device signs out while something is noted for it and for others: the others still get it

Two sessions need committed rows, so this makes a throwaway workspace and deletes it at the
end. Notifications are switched on meanwhile with made-up keys; what was set before is put
back. Every step waits until the other session is seen waiting for a lock. Never point it at
the hosted project. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' \\
        python3 supabase/tests/push_race.py
"""
import json
import os
import shlex
import subprocess
import sys
import time

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
MAIL = f"push-race-{os.getpid()}-{int(time.time())}"
PUBLIC, OTHER = "B" + "R" * 86, "B" + "S" * 86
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


admin, first, second = Session(), Session(), Session()
for s in (first, second):
    s.run("set role service_role")


def need(sql):
    out = admin.run(sql)
    if out.startswith("ERROR"):
        raise RuntimeError(f"{out}\n{sql}")
    return out


def together(sql_a, sql_b):
    """a runs and stays open; b has to wait for it; then both finish. Their answers, and whether b waited."""
    first.run("begin")
    a = first.run(sql_a)
    second.send(sql_b)
    waited = False
    for _ in range(200):
        if admin.run(f"select wait_event_type from pg_stat_activity where pid = {second.pid}") == "Lock":
            waited = True
            break
        time.sleep(0.05)
    first.run("commit")
    return a, second.answer(), waited


def put_vault(name, value):
    need(f"delete from vault.secrets where name = '{name}'")
    if value:
        need(f"select vault.create_secret('{value}', '{name}')")


def main(people):
    key = need("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_key'")
    logins = {}
    for name in ("ann", "ben"):
        people[name] = need(f"insert into auth.users (id, email, aud, role) values (gen_random_uuid(), '{MAIL}-{name}@example.test', 'authenticated', 'authenticated') returning id")
        logins[name] = need(f"insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), '{people[name]}', now(), now()) returning id")
    ann, ben = people["ann"], people["ben"]
    ws = need(f"select public.hub_bootstrap('{ann}')->'workspace'->>'id'")
    gen = need(f"select id from public.channels where workspace_id = '{ws}' and name = 'general'")
    bot = need(f"insert into public.agents (workspace_id, handle, display_name) values ('{ws}', 'racer', 'Racer') returning id")

    # 5. The keys, while there are none.
    save = "select public.hub_push_keys_save('{}', '{}', '{}')"
    a, b, waited = together(save.format(key, PUBLIC, "r" * 43), save.format(key, OTHER, "s" * 43))
    kept = need("select c.public_key || s.decrypted_secret from private.push_setup c, vault.decrypted_secrets s where s.name = 'botdle_push_private_key'")
    check("two key pairs at once: the first one stays, whole", waited and json.loads(a)["saved"] and b.startswith("{") and not json.loads(b)["saved"] and json.loads(b)["public_key"] == PUBLIC and kept == PUBLIC + "r" * 43,
          (waited, a, b))
    need("update private.push_setup set enabled = true, open_to_all = true, site = 'https://race.example' where only_row")

    def subscribe(who, device):
        return (f"select public.hub_push_subscribe('{people[who]}', '{logins[who]}', 'https://fcm.googleapis.com/{MAIL}/{device}', "
                f"'B{'d' * 86}', '{'a' * 22}', '{PUBLIC}', 'https://race.example', 'en')")

    # 1. Two senders. Two replies that belong together, and an approval.
    first.run(subscribe("ann", "phone"))
    need(f"""with q as (insert into public.messages (workspace_id, channel_id, sender_kind, sender_agent_id, body)
                        select '{ws}', '{gen}', 'agent', '{bot}', 'x' from generate_series(1, 3) returning id),
                  r as (select id, row_number() over () n from q),
                  a as (insert into public.approvals (workspace_id, channel_id, request_message_id, requested_by_agent_id)
                        select '{ws}', '{gen}', id, '{bot}' from r where n = 3)
             insert into private.push_deliveries (subscription_id, user_id, message_id, kind, channel_id, sender_id)
             select s.id, s.user_id, r.id, case r.n when 3 then 'approval' else 'reply' end, '{gen}', '{bot}'
               from r, private.push_subscriptions s where s.user_id = '{ann}' on conflict do nothing""")
    a, b, waited = together(f"select public.hub_push_claim('{key}', 1)", f"select public.hub_push_claim('{key}', 50)")
    got = [(i["kind"], i["count"]) for x in (a, b) for i in json.loads(x)["items"]]
    check("two senders: everything once, and what belongs together as one", waited and sorted(got) == [("approval", 1), ("reply", 2)], (waited, got))
    check("and nothing is left", json.loads(first.run(f"select public.hub_push_claim('{key}', 50)"))["items"] == [])

    # 2. Seen while a sender has the rows.
    need(f"update private.push_deliveries set next_attempt_at = now(), attempt = 0, merged_into = null where user_id = '{ann}'")
    second.run("reset role")
    second.run(f"select set_config('request.jwt.claims', '{json.dumps({'sub': ann, 'role': 'authenticated', 'session_id': logins['ann']})}', false)")
    second.run("set role authenticated")
    a, b, waited = together(f"select public.hub_push_claim('{key}', 50)", f"select public.push_seen('{gen}')")
    check("seen waits for a sender that has just taken them, and both finish", waited and len(json.loads(a)["items"]) == 2 and b == "", (waited, a[:200], b))
    check("then nothing is tried again", need(f"select string_agg(distinct state || '/' || last_error, ' ') from private.push_deliveries where user_id = '{ann}'") == "dropped/seen")
    second.run("reset role")
    second.run("set role service_role")

    # 3. The same browser.
    a, b, waited = together(subscribe("ann", "shared"), subscribe("ben", "shared"))
    owner = need(f"select string_agg(user_id::text, ' ') from private.push_subscriptions where endpoint like '%{MAIL}/shared'")
    check("two people on one browser: it belongs to the later one", waited and a == b == '{"ok": true}' and owner == ben, (waited, a, b, owner))

    # 4. 19 there, two more at once.
    for n in range(1, 19):
        first.run(subscribe("ann", f"d{n}"))
    before = need(f"select count(*) from private.push_subscriptions where user_id = '{ann}'")
    a, b, waited = together(subscribe("ann", "x1"), subscribe("ann", "x2"))
    after = need(f"select count(*) from private.push_subscriptions where user_id = '{ann}'")
    check("two more at 19: 20 stay", (before, after, waited) == ("19", "20", True) and a == b == '{"ok": true}', (before, after, waited, a, b))

    # 6. Signing out, not committed yet.
    second.run("reset role")
    first.run("reset role")
    message = need(f"select id from public.messages where channel_id = '{gen}' and sender_agent_id = '{bot}' limit 1")
    need(f"delete from private.push_deliveries where message_id = '{message}'")
    first.run("begin")
    first.run(f"delete from auth.sessions where id = '{logins['ann']}'")
    second.run("set lock_timeout = '3s'")
    b = second.run(f"select private.push_queue('approval', '{message}', '{gen}', '{bot}', array['{ann}', '{ben}']::uuid[])")
    first.run("commit")
    got = need(f"select string_agg(distinct user_id::text, ' ') from private.push_deliveries where message_id = '{message}'")
    check("a device that is signing out: not waited for, and the other person still gets theirs", b == "" and got == ben, (b, got))


setup = json.loads(need("select to_jsonb(c) from private.push_setup c"))
private = need("select decrypted_secret from vault.decrypted_secrets where name = 'botdle_push_private_key'")
people = {}
try:
    need("select cron.alter_job(jobid, active := false) from cron.job where jobname = 'botdle-push'")  # its clean-up and calls would get in between
    need("update private.push_setup set public_key = null, enabled = false where only_row")
    put_vault("botdle_push_private_key", None)
    main(people)
finally:
    for s in (first, second):
        s.run("rollback")
    put_vault("botdle_push_private_key", private)
    need("update private.push_setup c set enabled = o.enabled, open_to_all = o.open_to_all, site = o.site, public_key = o.public_key "
         f"from jsonb_populate_record(null::private.push_setup, '{json.dumps(setup)}') o where c.only_row")
    for who in people.values():
        need(f"delete from public.workspaces where owner_id = '{who}'")
        need(f"delete from auth.users where id = '{who}'")
    need("select cron.alter_job(jobid, active := true) from cron.job where jobname = 'botdle-push'")
if not all(results):
    sys.exit(f"push_race: {results.count(False)} of {len(results)} failed")
print(f"push_race: all {len(results)} checks passed")
