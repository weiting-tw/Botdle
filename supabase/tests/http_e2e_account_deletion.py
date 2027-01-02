"""scripts/delete-account.py on accounts with 🔒 keys, on a local Supabase stack (`supabase start`), with the real
Auth: what the operator is shown and told, that the person's own token reads nothing the moment the database's
part is through, that the others go on and can change the key, and that keys, recovery backups and copies for a
passkey go with the account.

    SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... MAILPIT_URL=http://127.0.0.1:54324 \\
        python3 supabase/tests/http_e2e_account_deletion.py

Every case of who has to hand a channel over: e2e_account_deletion.sql. Two things at once: account_deletion_race.sh.
Keys, locks and signatures are made up: the server can't tell. Leaves throwaway people in the scratch database.
Never point it at the hosted project. Standard library only.
"""
import os
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "support"))
import http_e2e_passkeys as with_passkey  # noqa: E402
import http_e2e_pro as with_channels  # noqa: E402
from http_account_deletion import SERVICE, run  # noqa: E402
from http_confirm_first import sql  # noqa: E402
from http_connect_and_revoke import BASE, KEY, call, check, join, results  # noqa: E402
from http_plan_limits import owner_call  # noqa: E402


class Person(with_channels.Person):
    """Signs in with a mail, so that they can have a passkey, and has keys."""

    def __init__(self, name):
        self.signed_up = with_passkey.Person(name)
        self.email, self.id, self.token = self.signed_up.email, self.signed_up.id, self.signed_up.token
        self.enc, self.sig = (with_channels.b64(b"\x04" + os.urandom(64)) for _ in range(2))
        st, self.signed_up.keys = self.make_keys()
        assert st == 200, (st, self.signed_up.keys)

    def rows(self):
        return sql("select " + ", ".join(f"(select count(*) from {t} where user_id = '{self.id}')" for t in (
            "private.e2e_people", "public.e2e_identities", "public.e2e_backups", "public.e2e_passkey_backups", "public.e2e_roster")))

    def outdated(self, channel):
        return with_channels.rpc("e2e_outdated", {"p_channel_id": channel}, self.token)

    def sees(self, channel):
        """Rows of each table about this channel that this person's token gets."""
        tables = {"channels": "id", "messages": "channel_id", "e2e_channels": "channel_id", "e2e_grants": "channel_id", "e2e_roster": "channel_id"}
        got = [with_channels.rest("GET", f"{t}?{c}=eq.{channel}&select={c}", None, self.token) for t, c in tables.items()]
        return [len(r) if st == 200 else st for st, r in got]


def there(person):
    return sql(f"select count(*) from auth.users where id = '{person.id}'") == "1"


def main():
    if not KEY or not BASE.startswith(("http://127.0.0.1", "http://localhost")):
        print("Set SUPABASE_ANON_KEY and a local SUPABASE_URL.")
        return 2
    boss, ann, ben = Person("boss"), Person("ann"), Person("ben")
    ws = owner_call("bootstrap", {}, boss.token)[1]["workspace"]["id"]
    sql(f"update public.workspaces set name = 'Team' where id = '{ws}'")
    for p in (ann, ben):
        join(boss.token, ws, p.token, p.id)
    ch, alone = str(uuid.uuid4()), str(uuid.uuid4())
    name, name_alone = "#vault-" + ch[:8], "#vault-" + alone[:8]
    upload, grant = ann.roster(ch, 1, None, [ann])
    st, r = ann.open(ws, ch, upload)
    assert st == 200, (st, r)
    upload, grant = ann.roster(ch, 2, grant, [ann], [boss, ben])
    st, r = ann.grant(ch, upload)
    assert st == 200, (st, r)
    st, r = ann.open(ws, alone, ann.roster(alone, 1, None, [ann])[0])
    assert st == 200, (st, r)
    phone = ann.signed_up.passkey()
    st, r = ann.signed_up.copy(phone)
    check("ann manages two channels alone, and has a recovery backup and a copy for a passkey", st == 200 and ann.rows() == "1|1|1|1|3", (st, r, ann.rows()))
    check("ann writes and reads", ann.say(ws, ch, 2, grant) == 201 and ann.sees(ch) == [1, 1, 1, 2, 2], ann.sees(ch))

    # --- the only one who manages them ------------------------------------------------------------
    code, out = run(ann.email)
    lines = [line for line in out.splitlines() if line.startswith(("manager", "rekey"))]
    check("the look names both, with the id, the workspace and what to do",
          code == 0 and sorted(lines) == sorted([
              f"manager   {ch}  {name} (Team): only they manage it, with 2 other people and 0 bots in it: hand it over or have it deleted first",
              f"manager   {alone}  {name_alone} (Team): only they manage it, with 0 other people and 0 bots in it: nobody to hand it to, have it deleted first"]), out)
    code, out = run(ann.email, "--delete")
    check("--delete is refused, says why and names them again", code == 1 and "e2e_sole_manager" in out and all(out.count(line) == 2 for line in lines) and "Nothing was deleted" in out, out)
    check("without a stack trace, and the account is not closed", "Traceback" not in out and "stays closed" not in out and there(ann) and ann.sees(ch) == [1, 1, 1, 2, 2], out)
    # What docs/account-deletion.md says to do.
    upload, grant = ann.roster(ch, 3, grant, [ann, boss], [ben])
    st, r = ann.grant(ch, upload)
    check("ann hands one over", st == 200, (st, r))
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_channel", {"p_user_id": boss.id, "p_channel_id": alone, "p_name": name_alone[1:]}, SERVICE, headers={"apikey": SERVICE})
    check("the owner deletes the other", st == 200, (st, r))
    code, out = run(ann.email)
    rekey = f"rekey     {ch}  {name} (Team): afterwards its key has to be changed, people who can: 1"
    check("the look: nothing in the way, one key to change afterwards", code == 0 and "manager  " not in out and rekey in out, out)

    # --- the database's part, and nothing after it -----------------------------------------------
    before = ann.rows()
    st, r = call("POST", BASE + "/rest/v1/rpc/hub_delete_account", {"p_user_id": ann.id}, SERVICE, headers={"apikey": SERVICE})
    check("the database's part", st == 200, (st, r))
    check("boss and ben write before anyone changes the key", (boss.say(ws, ch, 3, grant), ben.say(ws, ch, 3, grant)) == (201, 201))
    check("ann's token still signs in, and gets nothing of the channel", there(ann) and ann.sees(ch) == [0] * 5 and ann.say(ws, ch, 3, grant) == 403, ann.sees(ch))
    check("the others read all of it", boss.sees(ch) == [1, 3, 1, 3, 2] and ben.sees(ch) == [1, 3, 1, 3, 2], (boss.sees(ch), ben.sees(ch)))
    check("keys and backups are there while it can be cancelled", ann.rows() == before, (before, ann.rows()))
    check("ann opens no new channel", ann.open(ws, str(uuid.uuid4()), ann.roster(ch, 1, None, [ann])[0])[0] == 403)

    # --- the rest ----------------------------------------------------------------------------------
    code, out = run(ann.email, "--delete")
    check("the script finishes", code == 0 and "Done." in out and not there(ann), out)
    check("keys, backups, the copy for the passkey and the locks are gone", ann.rows() == "0|0|0|0|0", ann.rows())
    st, r = boss.outdated(ch)
    check("who manages the channel is still asked to change its key", st == 200 and r == [{"ref": ann.id, "reason": "left"}], (st, r))
    upload, grant = boss.roster(ch, 4, grant, [boss], [ben])
    st, r = boss.grant(ch, upload)
    check("and can", st == 200 and boss.outdated(ch)[1] == [] and ben.say(ws, ch, 4, grant) == 201, (st, r, boss.outdated(ch)))
    code, out = run(ben.email, "--delete")
    check("somebody who only is a member goes at once", code == 0 and "rekey" in out and "Done." in out and not there(ben) and ben.rows() == "0|0|0|0|0", out)

    print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
    return 0 if results and all(ok for _, ok in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
