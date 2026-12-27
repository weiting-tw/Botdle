"""20261227110000_mcp_pick_workspace on a database that has assistants already: choices from before that say
another workspace than the one the bot is in. Section 5 of the file sets them right, or an assistant that works
would be told to choose as soon as the file is applied. Runs that section as it is in the file, on rows as they
were left before it. One transaction, rolled back.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/mcp_pick_workspace_migration.py

What it needs: a scratch database with every migration applied.
"""
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
migration = (Path(__file__).resolve().parents[1] / "migrations/20261227110000_mcp_pick_workspace.sql").read_text()
found = re.findall(r"(?m)^-- 5\. .*\n-- -+\n((?:.*\n)+)\Z", migration)
if len(found) != 1:
    sys.exit("the migration has no section 5 at its end")

# Each person chose `chosen`; `at` is where their bot is. The last column: what the first call after the file says.
CASES = {
    "removed from the chosen one, the bot went into their own": "goes on",
    "the chosen one was deleted, the bot went into their own": "goes on",
    "the bot is where they chose": "goes on",
    "revoked, and another one chosen since": "goes where they chose",
    "chosen, and no bot yet": "goes where they chose",
}
removed, deleted, same, revoked, pending = CASES
script = r"""begin;
create table pg_temp.t (what text, v uuid, k uuid, s uuid, chosen uuid, own uuid);
create function pg_temp.call(t pg_temp.t) returns text language plpgsql as $$
declare tok text; ws uuid;
begin
  tok := public.hub_mcp_token_for(t.v, t.k, t.s)->>'token';
  select c.workspace_id into ws from public.connectors c join public.connector_credentials k on k.connector_id = c.id
   where k.token_hash = private.hub_sha256(tok);
  return case ws when t.own then 'own' when t.chosen then 'chosen' else 'elsewhere' end;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
do $do$
declare o uuid := gen_random_uuid(); t pg_temp.t; w text;
begin
  insert into auth.users (id, email, aud, role) values (o, 'before-' || o || '@example.test', 'authenticated', 'authenticated');
  foreach w in array array[%s] loop
    t := row(w, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), null, null);
    insert into auth.users (id, email, aud, role) values (t.v, 'before-' || t.v || '@example.test', 'authenticated', 'authenticated');
    execute format('insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method)
      values (%%L, %%L, ''http://localhost/cb'', ''authorization_code'', ''Helper'', ''none'')', t.k,
      (select e.enumlabel from pg_enum e join pg_attribute a on a.atttypid = e.enumtypid
        where a.attrelid = 'auth.oauth_clients'::regclass and a.attname = 'registration_type' order by e.enumsortorder limit 1));
    insert into public.workspaces (name, owner_id) values ('Own', t.v) returning id into t.own;
    insert into public.workspaces (name, owner_id) values ('Chosen', o) returning id into t.chosen;
    insert into public.workspace_members (workspace_id, user_id, role) values (t.chosen, t.v, 'admin');
    if w <> '%s' then
      perform public.hub_mcp_choose_workspace(t.v, t.k, case when w = '%s' then t.chosen else t.own end);
      insert into auth.sessions (id, user_id, created_at, updated_at) values (t.s, t.v, clock_timestamp(), now());
      perform public.hub_mcp_token_for(t.v, t.k, t.s);
    end if;
    if w = '%s' then
      perform public.hub_revoke_connector(t.v, (select connector_id from private.mcp_connectors where user_id = t.v), 'test');
      update public.connectors set revoked_at = clock_timestamp() where id = (select connector_id from private.mcp_connectors where user_id = t.v);
    end if;
    -- One choice for each assistant, as the page left it.
    delete from private.mcp_workspace_choices where user_id = t.v;
    insert into private.mcp_workspace_choices (user_id, client_id, workspace_id, chosen_at) values (t.v, t.k, t.chosen, clock_timestamp());
    if w = '%s' then
      perform public.hub_remove_member(o, t.chosen, t.v);
    elsif w = '%s' then
      delete from public.workspaces where id = t.chosen;
    end if;
    delete from auth.sessions where id = t.s;
    insert into auth.sessions (id, user_id, created_at, updated_at) values (t.s, t.v, clock_timestamp(), now());
    insert into pg_temp.t select t.*;
  end loop;
end $do$;
savepoint s;
select 'without|' || what || '|' || pg_temp.call(t) || '|' from pg_temp.t t;
rollback to s;
%s
select 'with|' || what || '|' || pg_temp.call(t) || '|' || pg_temp.call(t) from pg_temp.t t;
rollback;
""" % (", ".join(f"'{c}'" for c in CASES), pending, same, revoked, removed, deleted, found[0])

r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=script, capture_output=True, text=True)
if r.returncode:
    sys.exit(r.stderr.strip())
said = {tuple(line.split("|")[:2]): line.split("|")[2:] for line in r.stdout.splitlines() if "|" in line}
failed = []


def check(what, ok, got):
    print(("PASS " if ok else "FAIL ") + what + ("" if ok else f"\n  got  {got!r}"))
    if not ok:
        failed.append(what)


for what in (removed, deleted):
    got = said["without", what][0]
    check(f"without the section it would be refused: {what}", got.startswith("42501 workspace_choose"), got)
for what, then in CASES.items():
    got, want = said["with", what], "own" if what in (removed, deleted) else "chosen"
    check(f"{what}: {then}, at the first call and the second", got == [want, want], got)
print(f"{len(failed)} failed" if failed else "all checks passed")
sys.exit(bool(failed))
