"""20261229030000_mcp_newer_sign_in on a database where assistants have signed in again already: section 3 of the file
writes down since when their sign-ins count. Runs that section as it is in the file, on rows as they were left before
it. One transaction, rolled back.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/mcp_newer_sign_in_migration.py

What it needs: a scratch database with every migration applied.
"""
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
migration = (Path(__file__).resolve().parents[1] / "migrations/20261229030000_mcp_newer_sign_in.sql").read_text()
found = re.findall(r"(?m)^-- 3\. .*\n-- -+\n((?:.*\n)+)\Z", migration)
if len(found) != 1:
    sys.exit("the migration has no section 3 at its end")

# What happened to each before the file, and whether its first sign-in and its latest work after it.
CASES = {
    "ended, and signed in again": (False, True),
    "ended, the bot deleted, and signed in again": (False, True),
    "ended, and signed in again in another workspace": (False, True),
    "ended, and not signed in again": (False, False),
    "signed in twice, nothing ended": (True, True),
}
script = r"""begin;
create table pg_temp.t (what text, v uuid, k uuid, s1 uuid, s2 uuid);
create function pg_temp.works(v uuid, k uuid, s uuid) returns boolean language plpgsql as $$
begin
  return public.hub_bot_channels(public.hub_mcp_token_for(v, k, s)->>'token') is not null;
exception when sqlstate '28000' then
  return false;
end;
$$;
do $do$
declare t pg_temp.t; w text; c public.connectors; ws uuid;
begin
  foreach w in array array[%s] loop
    t := row(w, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
    insert into auth.users (id, email, aud, role) values (t.v, 'newer-' || t.v || '@example.test', 'authenticated', 'authenticated');
    execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
      values (%%L, %%L, ''http://localhost/cb'', ''authorization_code'', ''Helper'', ''none'')', t.k,
      (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
        where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1));
    insert into public.workspaces (name, owner_id) values ('Own', t.v);
    insert into auth.sessions (id, user_id, created_at, updated_at) values (t.s1, t.v, now() - interval '3 hours', now());
    perform public.hub_mcp_token_for(t.v, t.k, t.s1);
    select x.* into c from private.mcp_connectors m join public.connectors x on x.id = m.connector_id where m.user_id = t.v;
    -- In this one transaction now() stands still, so what happened gets its times by hand.
    update public.connectors set paired_at = now() - interval '3 hours' where id = c.id;
    if w like 'ended%%' then
      perform public.hub_revoke_connector(t.v, c.id, 'test');
      update public.connectors set revoked_at = now() - interval '2 hours' where id = c.id;
    end if;
    if w like '%%deleted%%' then
      perform public.hub_delete_agent(t.v, c.agent_id);
    end if;
    if w like '%%another workspace' then
      insert into public.workspaces (name, owner_id) values ('Second', t.v) returning id into ws;
      perform public.hub_mcp_choose_workspace(t.v, t.k, ws);
      update private.mcp_workspace_choices set chosen_at = now() - interval '4 hours' where user_id = t.v;
    end if;
    insert into auth.sessions (id, user_id, created_at, updated_at)
    values (t.s2, t.v, now() - case when w like '%%not signed%%' then interval '150 minutes' else interval '1 hour' end, now());
    perform pg_temp.works(t.v, t.k, t.s2);
    update private.mcp_connectors set signed_in_after = null where user_id = t.v; -- as it was left before the file
    insert into pg_temp.t select t.*;
  end loop;
end $do$;
savepoint s;
select 'without|' || what || '|' || pg_temp.works(v, k, s1) || '|' || pg_temp.works(v, k, s2) from pg_temp.t;
rollback to s;
%s
select 'with|' || what || '|' || pg_temp.works(v, k, s1) || '|' || pg_temp.works(v, k, s2) from pg_temp.t;
rollback;
""" % (", ".join(f"'{c}'" for c in CASES), found[0])

r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=script, capture_output=True, text=True)
if r.returncode:
    sys.exit(r.stderr.strip())
said = {tuple(line.split("|")[:2]): tuple(x == "true" for x in line.split("|")[2:]) for line in r.stdout.splitlines() if "|" in line}
failed = []


def check(what, ok, got):
    print(("PASS " if ok else "FAIL ") + what + ("" if ok else f"\n  got  {got!r}"))
    if not ok:
        failed.append(what)


for what, then in CASES.items():
    if "and signed in again" in what:
        got = said["without", what]
        check(f"it is the section that makes the difference: {what}", got == (True, True), got)
    got = said["with", what]
    check(f"{what}: the first sign-in {'works' if then[0] else 'does not'}, the latest {'works' if then[1] else 'does not'}", got == then, got)
print(f"{len(failed)} failed" if failed else "all checks passed")
sys.exit(bool(failed))
