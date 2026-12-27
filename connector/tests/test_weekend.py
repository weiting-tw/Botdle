"""Offline test of the story in the introduction video, played by three bots:
a person asks @scout for a Saturday with a child, Scout brings in @coder, Coder
sends a table and gives @editor a task, Editor answers, and nobody has to say
"thanks" for it to end. Plus the reply blocks on their own.

Only what the models say is made up. Prompts, blocks, order and message types
are the connector's; the little hub below follows supabase/ on who is woken.

    python3 connector/tests/test_weekend.py
"""
import importlib.util
import os
import re
import sys
import tempfile
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

os.environ["BOTDLE_STATE_DIR"] = tempfile.mkdtemp()
BOT = Path(__file__).resolve().parent.parent / "botdle.py"
spec = importlib.util.spec_from_file_location("botdle", BOT)
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

GENERAL = {"id": "c0ffee00-0000-0000-0000-000000000000", "name": "general"}
HANDLES = ["scout", "coder", "editor"]


class MiniHub:
    """messages_resolve_mentions, messages_dispatch, hub_send_message and
    messages_task_result of supabase/migrations, as far as this story goes."""

    def __init__(self, knows_read=True, hop_limit=10):
        self.messages, self.events, self.sessions = [], [], {}
        self.knows_read, self.hop_limit = knows_read, hop_limit

    def post(self, sender, body, type="text", hop=0, parent=None, key=None, files=()):
        for m in self.messages:
            if key and m["key"] == (sender, key):
                return m
        m = {"id": f"m{len(self.messages) + 1}", "sender": sender, "body": body, "type": type, "hop": hop,
             "parent": parent, "key": (sender, key) if key else None, "files": list(files), "result": None}
        self.messages.append(m)
        if parent and sender and parent["type"] == "task_request" and type in ("text", "task_result"):
            parent["result"] = parent["result"] or m
        for h in dict.fromkeys(re.findall(r"(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]*)", body)):
            if h.lower() in HANDLES and h.lower() != sender and hop < self.hop_limit:
                self.events.append({"id": len(self.events) + 1, "bot": h.lower(), "m": m, "state": "dispatched"})
        return m

    def raw(self, e):
        m = e["m"]
        who = lambda s: {"kind": "agent", "agent_handle": s} if s else {"kind": "human", "display_name": "Weiting"}
        mine = [i for i, x in enumerate(self.messages) if x["sender"] == e["bot"]]
        missed = self.messages[(mine[-1] + 1 if mine else 0):self.messages.index(m)]
        return {"event_id": e["id"], "attempt": 1, "session_id": self.sessions.get(e["bot"]), "you": {"handle": e["bot"]},
                "channel": dict(GENERAL, hop_limit=self.hop_limit, bots=[
                    {"handle": h, "display_name": h.title(), "you": h == e["bot"], "online": True} for h in HANDLES]),
                "recent": [{"id": x["id"], "body": x["body"], "sender": who(x["sender"])} for x in missed],
                "message": {"id": m["id"], "type": m["type"], "body": m["body"], "hop": m["hop"], "sender": who(m["sender"])}}

    def call(self, bot, method, path, body=None, **_):
        if path == "/v1/sessions":
            self.sessions[bot] = body["session_id"]
        elif path.endswith("/status"):
            if body["state"] == "read":
                if not self.knows_read:
                    raise botdle.HubError(400, "bad_request", "state must be accepted, processing or failed")
                self.events[int(path.split("/")[3]) - 1]["state"] = "read"
        elif path == "/v1/messages":
            e = self.events[body["reply_to_event_id"] - 1]
            m = self.post(bot, body["body"], body.get("type", "text"), e["m"]["hop"] + 1, e["m"],
                          body["idempotency_key"], body.get("attachments") or [])
            e["state"] = "replied"
            return {"message_id": m["id"]}
        return {}


class Model:
    """Says its lines in order, and keeps what it was asked."""

    def __init__(self, *lines):
        self.lines, self.prompts = list(lines), []

    def run(self, prompt, resume=None, env=None, folder=None, names=()):
        self.prompts.append(prompt)
        return botdle.HermesResult(0, self.lines.pop(0), resume or "s1", "")


def play(hub, models, limit=20):
    """Deliver events, one at a time and in order, until nothing waits."""
    bots = {}
    for h, model in models.items():
        c = botdle.Connector("http://x", "t", h, botdle.session_handler(model, h, log=lambda *_: None), log=lambda *_: None)
        c.hub.call = lambda method, path, body=None, h=h, **kw: hub.call(h, method, path, body, **kw)
        c.upload = lambda event_id, files: (
            [{"name": f["name"], "data": Path(f["file"]).read_text(encoding="utf-8")} for f in files], "")
        bots[h] = c
    for _ in range(limit):
        e = next((e for e in hub.events if e["state"] == "dispatched"), None)
        if not e:
            return
        bots[e["bot"]].process(hub.raw(e))


PLAN = "排好了，三個都在室內：\n\n1. **科博館**\n2. **國美館**\n3. **歌劇院**\n\n@coder 麻煩把時間排成一張表"
CSV = "時間,地點,備註\n09:30,國立自然科學博物館,上午人比較少\n13:30,國立臺灣美術館,有兒童遊戲室\n"
TABLE = f"表做好了，照上午、下午排。\n\n```file:週六行程.csv\n{CSV}```\n\n```task:editor\n把這張表寫成一段給家人看的介紹\n```\n"


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))

    # --- the story, in a channel the bots have talked in before
    hub = MiniHub()
    hub.sessions = {h: "s1" for h in HANDLES}
    models = {"scout": Model(PLAN), "coder": Model(TABLE), "editor": Model("週六早上先去科博館，下午到國美館。")}
    ask = hub.post(None, "@scout 週六帶小孩去台中，幫我排室內行程")
    play(hub, models)
    ms = hub.messages
    check("five messages, in the video's order and types",
          [(m["sender"], m["type"]) for m in ms] == [(None, "text"), ("scout", "text"), ("coder", "text"),
                                                      ("coder", "task_request"), ("editor", "task_result")],
          str([(m["sender"], m["type"], m["body"]) for m in ms]))
    check("Scout is told it can bring in another bot, also in a later turn", "@coder" in models["scout"].prompts[0]
          and "半形的 @ 接著它的名字" in models["scout"].prompts[0], models["scout"].prompts[0])
    check("the table is a file, not text in the chat", ms[2]["files"] == [{"name": "週六行程.csv", "data": CSV}]
          and ms[2]["body"] == "表做好了，照上午、下午排。", str(ms[2]))
    check("the task goes to Editor only, one round after what it answers", ms[3]["body"] == "@editor 把這張表寫成一段給家人看的介紹"
          and ms[3]["hop"] == ms[1]["hop"] + 1, str(ms[3]))
    check("Editor is woken once, and its answer closes the task",
          [e["bot"] for e in hub.events] == ["scout", "coder", "editor"] and ms[3]["result"] is ms[4])
    check("every event ended as answered", all(e["state"] == "replied" for e in hub.events), str(hub.events))

    # --- a bot that only says thanks
    for knows in (True, False):
        hub = MiniHub(knows_read=knows)
        hub.post("coder", "@scout 收到，謝謝", hop=1)
        m = Model("不用回覆")
        play(hub, {"scout": m})
        check(f"nothing to add: no chat about it, and no time-out ({'hub knows read' if knows else 'older hub'})",
              hub.events[0]["state"] == ("read" if knows else "replied") and len(hub.events) == 1
              and [x["type"] for x in hub.messages[1:]] == ([] if knows else ["status"]), str(hub.messages))
    check("a bot's message says that it may be left unanswered", "只回「不用回覆」" in m.prompts[0])
    e = botdle.Event({"event_id": 1, "channel": GENERAL, "message": {"id": "m", "body": "x", "sender": {"kind": "human"}}})
    check("a person's message can't be left unanswered", not botdle.may_skip(e)
          and "不用回覆" not in botdle.agent_prompt(e, False, outbox="/o"))
    hub = MiniHub()
    hub.post("coder", "@scout 查一下票價", type="task_request", hop=1)
    m = Model("不用回覆")
    play(hub, {"scout": m})
    check("nor can a task", "不用回覆" not in m.prompts[0] and hub.messages[1]["type"] == "task_result")

    # --- a handler that returns None: the hub hears that it was read
    hub = MiniHub()
    hub.post(None, "@scout 嗨")
    c = botdle.Connector("http://x", "t", "none", lambda e, x: None, log=lambda *_: None)
    c.hub.call = lambda method, path, body=None, **kw: hub.call("scout", method, path, body)
    c.process(hub.raw(hub.events[0]))
    check("a handler without a reply ends the event, silently", hub.events[0]["state"] == "read" and len(hub.messages) == 1)

    # --- blocks on their own
    def blocks(text, sender="coder", hop=1, hop_limit=10):
        hub = MiniHub(hop_limit=hop_limit)
        hub.post(sender, "@scout x", hop=hop)
        ev = botdle.Event(hub.raw(hub.events[0]))
        ctx = botdle.Context(None, ev)
        rest = botdle.take_blocks(text, ev, ctx)
        files = {f.name: f.read_text(encoding="utf-8") for f in ctx.outbox().iterdir()}
        return rest, files, ctx

    rest, files, _ = blocks("看表\n```file:../../a b.csv\nx,1\n```\n後面")
    check("a file name can't leave the folder", rest == "看表\n後面" and files == {"a b.csv": "x,1\n"}, str((rest, files)))
    same = "```file:run.sh\nrm -rf /\n```"
    check("only text files; anything else stays as written", blocks(same)[:2] == (same, {}))
    same = "```python\nprint(1)\n```"
    check("ordinary code blocks are left alone", blocks(same)[:2] == (same, {}))
    rest, files, _ = blocks("````file:說明.md\n```sh\nls\n```\n````")
    check("four backticks hold a file with a code block in it", rest == "" and files == {"說明.md": "```sh\nls\n```\n"}, str(files))
    ev = botdle.Event(dict(event_id=1, channel=GENERAL, message={"id": "m", "body": "x"}))
    ctx = botdle.Context(None, ev)
    (ctx.outbox() / "a.csv").write_text("mine")
    (ctx.outbox() / "b.csv").symlink_to("/tmp/botdle-should-not-exist")
    botdle.take_blocks("```file:a.csv\nx\n```\n```file:b.csv\nx\n```", ev, ctx)
    check("a file the agent wrote itself wins, and nothing is written through a link",
          (ctx.outbox() / "a.csv").read_text() == "mine" and not Path("/tmp/botdle-should-not-exist").exists())
    ctx.cleanup()
    same = "```task:nobody\nx\n```"
    check("a task for a bot that isn't here stays in the text", blocks(same)[0] == same)
    same = "```task:editor\nx\n```"
    check("at the round limit a task stays in the text", blocks(same, hop=1, hop_limit=2)[0] == same)
    rest, _, ctx = blocks("@editor 交給你，@editor-2 不用\n```task:@Editor\n寫介紹，問 @coder\n```")
    check("a bot given a task isn't woken a second time by an @", rest == "＠editor 交給你，@editor-2 不用"
          and ctx.tasks == [("editor", "寫介紹，問 @coder")], str((rest, ctx.tasks)))
    hub = MiniHub()
    hub.post(None, "@scout x")
    play(hub, {"scout": Model("```task:editor\n寫介紹，問 @coder\n```"), "editor": Model("好了")})
    check("only a task: the reply says who has it; the task wakes no one else",
          hub.messages[1]["body"] == "已經交給 ＠editor。" and [e["bot"] for e in hub.events] == ["scout", "editor"],
          str(hub.messages))
    bots = [{"handle": "a", "display_name": "查資料 @b", "online": True}, {"handle": "my-bot", "display_name": "My Bot", "online": False}]
    check("bots are listed with a name that says more than the handle",
          [botdle.bot_label(b) for b in bots] == ["@a （查資料 ＠b）", "@my-bot（離線）"], str([botdle.bot_label(b) for b in bots]))
    # --- a table for the conversation, a file for a long one
    later = botdle.agent_prompt(ev, False, outbox="/o")
    check("every turn says to write a short table in the reply, not lined up with spaces",
          "|---|---|" in later and "不要用空白對齊" in later and later.index("|---|---|") < later.index("```file:"), later)
    check("and nothing asks for plain text any more", "一般文字" not in botdle.agent_prompt(ev, True, outbox="/o"))
    table = "週六：\n\n| 時間 | 行程 |\n|---|---|\n| 09:30 | 看展 |"
    check("a Markdown table in a reply is sent as it is", blocks(table)[:2] == (table, {}))
    check("raw mode adds nothing to the message", botdle.agent_prompt(ev, True, raw=True, outbox="/o") == "x")

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
