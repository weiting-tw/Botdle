"""The database with the real encryption modules on both sides: a person on the web page's
module (Node) and a bot on the connector's (Python) make a 🔒 channel, talk, and change the key.

    PSQL="psql <a scratch database with every migration>" tests/e2e/.venv/bin/python tests/e2e/database.py

Leaves its rows there. Needs Node 22 and the packages of connector/requirements-e2e.txt.
"""
import base64
import json
import os
import pathlib
import shlex
import subprocess
import sys
import uuid

HERE = pathlib.Path(__file__).resolve().parent
PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))
checks = 0


def quote(value):
    if value is None:
        return "null"
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False)
    return "'" + str(value).replace("'", "''") + "'"


def sql(text, *args, user=None):
    """One value back; `user`: as that signed-in person, under Row Level Security."""
    text = text % tuple(quote(a) for a in args)
    if user:
        claims = quote({"sub": user, "role": "authenticated"})
        text = f"begin; set local role authenticated; set local request.jwt.claims = {claims}; {text}; commit;"
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=text, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stderr.strip())
    out = r.stdout.strip()
    try:
        return json.loads(out)
    except ValueError:
        return out


def refused(what, code, text, *args, user=None):
    try:
        sql(text, *args, user=user)
    except RuntimeError as e:
        return same(what, code in str(e) or str(e), True)
    same(what, "accepted", code)


def same(what, got, want):
    global checks
    checks += 1
    if got != want:
        sys.exit(f"FAILED {what}\n  got  {got!r}\n  want {want!r}")


class Device:
    """One person or bot with its own keys, in a process of its own."""

    def __init__(self, *command):
        self.p = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=HERE)

    def __call__(self, op, **args):
        self.p.stdin.write(json.dumps({"op": op, "args": args}) + "\n")
        self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        if "ok" not in r:
            raise RuntimeError(f"{op}: {r}")
        return r["ok"]


def web():
    return Device("node", "worker.mjs")


def python():
    return Device(sys.executable, "worker.py")


POST = """insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body, e2e)
          values (%s, %s, 'human', %s, '', %s)"""
ROW = """select private.e2e_message(m)->'e2e' from public.messages m where m.id = %s"""


def fields(mentions=(), reply_to=None):
    return {"type": "text", "reply_to": reply_to, "mentions": list(mentions), "due_at": None, "reassigns": None}


def text(words):
    return {"text": words, "task": None, "files": []}


def message_id(envelope):
    h = envelope["h"]
    return sql("select private.e2e_header(%s, 8192, '{v,channel,epoch,grant,id,sender,device,type,reply_to,mentions,due_at,reassigns,sent_at}')->>'id'", h)


def main():
    ann_id, ben_id, channel, device = (str(uuid.uuid4()) for _ in range(4))
    for i in (ann_id, ben_id):
        sql("insert into auth.users (id, email, aud, role) values (%s, %s, 'authenticated', 'authenticated')", i, f"{i}@example.test")
    ws = sql("select public.hub_bootstrap(%s)", ann_id)["workspace"]["id"]
    sql("insert into public.workspace_members (workspace_id, user_id, role) values (%s, %s, 'member')", ws, ben_id)
    sql("insert into private.e2e_people (user_id) values (%s), (%s)", ann_id, ben_id)

    # Keys: people through the web page's functions, the bot through the hub.
    ann, ben, bot = web(), web(), python()
    contacts = {}
    for who, d in ((ann_id, ann), (ben_id, ben)):
        made = d("init", id=who, kind="person", device=None)
        contacts[who] = made["contact"]
        backup = d("create_backup", id=who, secret=made["secret"])
        sql("select public.e2e_set_identity(%s, %s, %s)", made["contact"]["enc"], made["contact"]["sig"], backup["backup"], user=who)
        same("the stored backup opens on a new device", web()("restore", id=who, code=backup["code"],
             backup=sql("select backup from public.e2e_backups", user=who))["contact"], made["contact"])
        passkey = {"id": who, "passkey": base64.urlsafe_b64encode(uuid.uuid4().bytes).rstrip(b"=").decode(),
                   "prf": base64.urlsafe_b64encode(os.urandom(32)).rstrip(b"=").decode()}
        sql("""begin; update private.confirm_first set enabled = false where action = 'passkey'; -- nobody has signed in here
               insert into auth.webauthn_credentials (user_id, credential_id, public_key) values (%s, decode(translate(%s, '-_', '+/') || '==', 'base64'), '\\x00');
               update private.confirm_first set enabled = true where action = 'passkey'; commit""", who, passkey["passkey"])
        for maker in (web(), python()):  # Python makes one too: the database looks at both the same way
            sql("select public.e2e_add_passkey_backup((select id from public.e2e_identities where user_id = %s and retired_at is null), %s)",
                who, maker("create_passkey_backup", **passkey, secret=made["secret"]), user=who)
            copy = sql("select backup from public.e2e_passkey_backups order by created_at desc limit 1", user=who)
            for opener in (web(), python()):
                same("the copy for a passkey opens on a new device", opener("restore_passkey", **passkey, backup=copy)["contact"], made["contact"])
    code = sql("select public.hub_connect_create(%s, %s, 'keybot', null, '{}', '[]')", ann_id, ws)["connect_code"]
    paired = sql("select public.hub_pair_token(%s)", code)
    token, bot_id = paired["token"], paired["agent"]["id"]
    sql("select public.hub_register(%s, 'botdle-py/test', '[\"e2e\"]', true, false)", token)
    contact = contacts[bot_id] = bot("init", id=bot_id, kind="bot", device=device)["contact"]
    sql("select public.hub_e2e_key(%s, %s, %s, %s)", token, device, contact["enc"], contact["sig"])

    def member(i, manage=False):
        return {**contacts[i], "manage": manage}

    def pins(*ids):
        return {(i if contacts[i]["device"] is None else f"{i}/{device}"): ann("fingerprint", contact=contacts[i]) for i in ids}

    # The channel, with the bot.
    upload = ann("create", channel=channel, roster=[member(ann_id, True), member(bot_id)], pins=pins(bot_id))
    sql("select public.e2e_create_channel(%s, %s, 'vault', %s)", ws, channel, upload, user=ann_id)
    ann("accept", delivery=ann("for_member", upload=upload, ref=ann_id))

    def hub_grants(after):
        return [{k: g[k] for k in "hsw"} for g in sql("select public.hub_e2e_grants(%s, %s, %s)", token, channel, after)["grants"]]

    bot("join", code=ann("code"), pins={})
    bot("accept", delivery=hub_grants(0)[0])

    # Ann asks, the bot reads what the hub hands it, and answers.
    ask = ann("seal", fields=fields([bot_id]), content=text("secret question"))
    sql(POST, ws, channel, ann_id, ask, user=ann_id)
    event = sql("select public.hub_poll(%s, 0, 20, true)", token)["events"][0]
    same("the server has no words of it", "secret" in json.dumps(event), False)
    e2e = event["message"]["e2e"]
    same("the bot reads it", bot("handle", row=e2e["row"], envelope=e2e["envelope"])["content"]["text"], "secret question")
    answer = bot("seal", fields=fields(reply_to=e2e["row"]["id"]), content=text("secret answer"))
    sql("select public.hub_send_message(%s, null, null, 'k', %s, null, '[]', %s)", token, event["event_id"], answer)
    got = sql(ROW, message_id(answer))
    same("and Ann reads the answer", ann("open", row=got["row"], envelope=got["envelope"])["content"]["text"], "secret answer")

    # Ben joins, and reads what was said before.
    ann("pin", ref=ben_id, fp=ann("fingerprint", contact=contacts[ben_id]))
    upload = ann("prepare", roster=[member(ann_id, True), member(ben_id), member(bot_id)])
    old = ann("seal", fields=fields(), content=text("under the old key"))
    sql("select public.e2e_grant(%s, %s)", channel, upload, user=ann_id)
    refused("nothing more under the old key", "e2e_stale_epoch", POST, ws, channel, ann_id, old, user=ann_id)
    ann("accept", delivery=ann("for_member", upload=upload, ref=ann_id))
    sql("select public.e2e_add_history(%s, 1, %s)", channel, ann("make_history", epoch=1, to=ben_id), user=ann_id)
    grant = "select jsonb_build_object('h', g.h, 's', g.s, 'w', r.w) from public.e2e_grants g left join public.e2e_roster r using (channel_id, epoch) where g.channel_id = %s and g.epoch = %s"
    ben("join", code=ann("code"), pins={})
    ben("accept", delivery=sql(grant, channel, 2, user=ben_id))
    ben("accept_history", delivery=sql(grant, channel, 1, user=ben_id), history=sql("select history from public.e2e_history", user=ben_id))
    same("Ben reads an older one", ben("open", row=e2e["row"], envelope=e2e["envelope"])["content"]["text"], "secret question")
    early = ben("seal", fields=fields([bot_id]), content=text("not open to Ben yet"))
    sql(POST, ws, channel, ben_id, early, user=ben_id)
    same("in here too a bot listens to its owner only, until the owner opens it",
         sql("select public.hub_poll(%s, 0, 20, true)", token)["events"], [])
    sql("select public.hub_set_bot_audience(%s, %s, 'members')", ann_id, bot_id)
    hello = ben("seal", fields=fields([bot_id]), content=text("hello from Ben"))
    sql(POST, ws, channel, ben_id, hello, user=ben_id)
    bot("accept", delivery=hub_grants(1)[0])
    e2e = sql("select public.hub_poll(%s, 0, 20, true)", token)["events"][0]["message"]["e2e"]
    same("the bot takes the new roster and reads Ben", bot("handle", row=e2e["row"], envelope=e2e["envelope"])["content"]["text"], "hello from Ben")

    # The bot leaves.
    upload = ann("prepare", roster=[member(ann_id, True), member(ben_id)])
    sql("select public.e2e_grant(%s, %s)", channel, upload, user=ann_id)
    refused("a bot that left gets no roster", "not in that channel", "select public.hub_e2e_grants(%s, %s, 2)", token, channel)
    late = bot("seal", fields=fields(), content=text("still here?"))
    refused("and says nothing more", "not allowed to post", "select public.hub_send_message(%s, %s, null, 'k2', null, null, '[]', %s)", token, channel, late)

    # The state, sealed by Ann, comes back whole.
    state = {"version": 1, "pins": pins(ben_id), "channels": [{"channel": channel, "epoch": 2, "grant": ann("hash", epoch=2)}]}
    sql("select public.e2e_save_state(1, %s)", ann("seal_state", state=state), user=ann_id)
    same("the state opens again", ann("open_state", blob=sql("select state from public.e2e_states", user=ann_id)), state)
    print(f"all {checks} checks passed")


if __name__ == "__main__":
    main()
