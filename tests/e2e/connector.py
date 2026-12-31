"""The whole way, on a real database: a person with the web page's encryption, the connector's API,
and connector/botdle.py as it is installed. The bot gets its keys, joins a 🔒 channel, answers there,
goes along with a new roster, answers in an ordinary channel too, and says nothing about what it read
where the server can see it.

    PSQL="psql <a scratch database with every migration>" python3 tests/e2e/connector.py

Leaves its rows there. Needs Node 22.18 or newer. `botdle key` fetches the encryption package;
with BOTDLE_E2E_HOME it stays there for the next time.
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import uuid

from database import HERE, POST, ROW, PSQL, fields, message_id, same, sql, text, web

ROOT = HERE.parent.parent
TMP = pathlib.Path(tempfile.mkdtemp())
ENV = {**os.environ, "BOTDLE_CONFIG_DIR": str(TMP / "cfg"), "BOTDLE_STATE_DIR": str(TMP / "state"),
       "BOTDLE_E2E_HOME": os.environ.get("BOTDLE_E2E_HOME", str(TMP / "e2e")), "PYTHON_KEYRING_BACKEND": "keyring.backends.fail.Keyring",
       "LC_ALL": "zh_TW.UTF-8"}      # the checks below read the Chinese texts
WORDS = "鑰匙在花盆底下"


def botdle(*args, code=0, stdin=""):
    r = subprocess.run([sys.executable, "-I", str(ROOT / "connector" / "botdle.py"), *args], env=ENV, input=stdin,
                       capture_output=True, text=True, timeout=300)
    out = r.stdout + r.stderr
    if r.returncode != code:
        sys.exit(f"FAILED botdle {args[0]}: exit {r.returncode}\n{out}")
    return out


def says(what, words, out):
    same(what, out if words not in out else words, words)


def main():
    hub = subprocess.Popen(["node", "--no-warnings", "--experimental-transform-types", str(HERE / "hub.mjs")], stdout=subprocess.PIPE,
                           text=True, env={**os.environ, "PSQL": " ".join(PSQL)})
    try:
        walk(hub.stdout.readline().strip() + "/functions/v1/api")
    finally:
        hub.kill()


def walk(url):
    boss_id, ann_id, channel = (str(uuid.uuid4()) for _ in range(3))
    for i in (boss_id, ann_id):
        sql("insert into auth.users (id, email, aud, role) values (%s, %s, 'authenticated', 'authenticated')", i, f"{i}@example.test")
    ws = sql("select public.hub_bootstrap(%s)", boss_id)["workspace"]["id"]
    sql("insert into public.workspace_members (workspace_id, user_id, role) values (%s, %s, 'admin')", ws, ann_id)
    sql("insert into private.e2e_people (user_id) values (%s)", boss_id)
    code = sql("select public.hub_connect_create(%s, %s, 'helper', null, '{}', '[]')", ann_id, ws)["connect_code"]
    botdle("connect", code, "--hub", url, "--capabilities", "echo", "--profile-file", str(TMP / "name"))
    says("no keys for a bot whose owner may have none, though the workspace's owner may", "主人要有包含 🔒 頻道的方案", botdle("key", "--yes", code=1))
    sql("insert into private.e2e_people (user_id) values (%s)", ann_id)
    number = re.search(r"\n    ([\d ]{35,})\n", botdle("key", "--yes"))[1]

    # Ann, with the web page's module, compares the number and makes the channel.
    ann = web()
    made = ann("init", id=ann_id, kind="person", device=None)
    backup = ann("create_backup", id=ann_id, secret=made["secret"])["backup"]
    sql("select public.e2e_set_identity(%s, %s, %s)", made["contact"]["enc"], made["contact"]["sig"], backup, user=ann_id)
    bot = sql("select jsonb_build_object('id', agent_id, 'kind', 'bot', 'device', device, 'enc', enc, 'sig', sig) from public.e2e_bot_keys"
              " where workspace_id = %s and retired_at is null", ws)
    fp = ann("fingerprint", contact=bot)
    same("the web page shows the number that the bot's computer shows", ann("safety_number", fp=fp), number)
    roster = [{**made["contact"], "manage": True}, {**bot, "manage": False}]
    upload = ann("create", channel=channel, roster=roster, pins={f"{bot['id']}/{bot['device']}": fp})
    sql("select public.e2e_create_channel(%s, %s, 'vault', %s)", ws, channel, upload, user=ann_id)
    ann("accept", delivery=ann("for_member", upload=upload, ref=ann_id))
    says("the bot joins with the channel code", "1 人和 1 個 bot", botdle("trust", "--yes", stdin=ann("code") + "\n"))

    def ask(words, *run, exit=0):
        envelope = ann("seal", fields=fields([bot["id"]]), content=text(words))
        sql(POST, ws, channel, ann_id, envelope, user=ann_id)
        out = botdle("run", "--profile", "helper", "--once", "--sealed", *run, code=exit)
        said = sql("select id from public.messages where reply_to_id = %s", message_id(envelope))
        if not said:
            return None, sql("select row_to_json(d) from public.delivery_events d where message_id = %s", message_id(envelope)), out
        got = sql(ROW, said)
        return ann("open", row=got["row"], envelope=got["envelope"])["content"]["text"], None, out

    said, event, out = ask(f"@helper {WORDS}", "--command", "cat")
    same("the bot reads it on its computer and answers", said, f"@helper {WORDS}")
    sql("delete from private.e2e_people where user_id = %s", ann_id)
    same("its owner may no longer have keys: the bot goes on in the channel", ask("方案結束", "--command", "cat")[0], "方案結束")
    sql("insert into private.e2e_people (user_id) values (%s)", ann_id)
    upload = ann("prepare", roster=roster)
    sql("select public.e2e_grant(%s, %s)", channel, upload, user=ann_id)
    ann("accept", delivery=ann("for_member", upload=upload, ref=ann_id))
    same("and after the channel got a new key", ask("第二次", "--command", "cat")[0], "第二次")
    said, event, out = ask(WORDS, "--command", "sh -c 'cat >&2; exit 1'")
    same("a failure is reported without a word of it", (said, event["state"], event["last_error_code"], event["last_error"]), (None, "failed", "other", None))
    same("not in the bot's log either", WORDS in out, False)

    dump = subprocess.run([*PSQL, "-qtAX"], capture_output=True, text=True, input="".join(
        f"select x::text from public.{t} x where workspace_id = '{ws}';" for t in ("messages", "delivery_events", "message_state_log", "audit_log", "session_mappings")))
    same("the tables are there", dump.stderr, "")
    same("the server has the message and none of its words", (channel in dump.stdout, WORDS in dump.stdout, "第二次" in dump.stdout), (True, False, False))
    general = sql("select id from public.channels where workspace_id = %s and name = 'general'", ws)
    sql("insert into public.channel_members (workspace_id, channel_id, kind, agent_id) values (%s, %s, 'agent', %s)", ws, general, bot["id"])
    asked = sql("insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body) values (%s, %s, 'human', %s, '@helper 一般的問題') returning id",
                ws, general, ann_id)
    botdle("run", "--profile", "helper", "--once", "--command", "cat")
    same("it answers in an ordinary channel as well, in the clear", sql("select body from public.messages where reply_to_id = %s", asked), "@helper 一般的問題")
    same("and goes on in the 🔒 one", ask("第三次", "--command", "cat")[0], "第三次")

    upload = ann("prepare", roster=roster[:1])
    sql("select public.e2e_grant(%s, %s)", channel, upload, user=ann_id)
    says("taken out of the channel: a new code gets it nowhere", "還不在", botdle("trust", "--yes", stdin=ann("code") + "\n", code=1))
    print("all checks passed")


if __name__ == "__main__":
    main()
