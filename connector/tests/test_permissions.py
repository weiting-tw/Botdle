"""Offline tests for what a bot may do (`you.permissions` from the hub).

    python3 connector/tests/test_permissions.py
"""
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

os.environ["LC_ALL"] = "zh_TW.UTF-8"    # the checks below read the Chinese texts

spec = importlib.util.spec_from_file_location("botdle", Path(__file__).resolve().parent.parent / "botdle.py")
botdle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(botdle)

ALL = {"wake_bots": True, "create_tasks": True, "attach_files": True}
REPLY = "給你\n```file:a.csv\n1,2\n```\n```task:echo\n畫圖\n```\n完"


def ev(permissions=None, hop=0):
    you = {"handle": "me", "display_name": "Me", **({"permissions": permissions} if permissions else {})}
    bots = [{"handle": "echo", "display_name": "Echo", "online": True}, {"handle": "me", "display_name": "Me", "you": True, "online": True}]
    return botdle.Event({"event_id": 1, "channel": {"id": "c", "name": "general", "bots": bots, "hop_limit": 5}, "you": you,
                         "message": {"id": "m", "body": "hi", "hop": hop, "sender": {"kind": "human", "display_name": "o"}}})


class Refuses:
    """A hub that takes no file from this bot."""
    def call(self, method, path, body=None, **kw):
        raise botdle.HubError(403, "forbidden", "bot_permission: this bot may not send files here; its owner turned it off. Nothing was sent.")


def main():
    results = []

    def check(name, ok, extra=""):
        results.append(ok)
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))

    def run(event):
        ctx = botdle.Context(None, event)
        try:
            text = botdle.take_blocks(REPLY, event, ctx)
            return text, [t[0] for t in ctx.tasks], [f.name for f in ctx.outbox().iterdir()]
        finally:
            ctx.cleanup()

    prompts = {}
    for name, p in (("old hub", None), ("all", ALL), ("no wake", {**ALL, "wake_bots": False, "create_tasks": False}),
                    ("no tasks", {**ALL, "create_tasks": False}), ("no files", {**ALL, "attach_files": False})):
        prompts[name] = botdle.agent_prompt(ev(p), True, outbox="/tmp/out")
    check("a hub that sends no permissions, or all of them, changes nothing",
          prompts["old hub"] == prompts["all"] and "```task:" in prompts["all"] and "```file:" in prompts["all"], prompts["all"])
    check("and blocks work as before", run(ev())[1:] == (["echo"], ["a.csv"]) and run(ev(ALL)) == run(ev()), run(ev()))

    check("no waking: the model is told people decided it, not that the rounds are used up",
          "不能叫醒其他 bot" in prompts["no wake"] and "輪數上限" not in prompts["no wake"] and "它會馬上被叫醒" not in prompts["no wake"], prompts["no wake"])
    check("no waking: no task block is offered", "```task:" not in prompts["no wake"] and "```file:" in prompts["no wake"])
    text, tasks, files = run(ev({**ALL, "wake_bots": False, "create_tasks": False}))
    check("no waking: a task block stays in the reply, so nothing is lost", tasks == [] and "畫圖" in text and files == ["a.csv"], text)
    check("at the hop limit it is still the rounds", "輪數上限" in botdle.channel_context(ev(ALL, hop=4), True))

    check("no tasks: mentions still work, task blocks are not offered", "它會馬上被叫醒" in prompts["no tasks"] and "```task:" not in prompts["no tasks"])
    check("no tasks: the block stays in the reply", run(ev({**ALL, "create_tasks": False}))[1] == [])

    check("no files: the model is told, and no file block is offered",
          "不能傳檔案" in prompts["no files"] and "```file:" not in prompts["no files"] and "```task:" in prompts["no files"], prompts["no files"])
    text, tasks, files = run(ev({**ALL, "attach_files": False}))
    check("no files: the block stays in the reply", files == [] and "1,2" in text and tasks == ["echo"], text)

    # Taken away while the bot was writing: the hub refuses, the reply still goes out and says why.
    c = botdle.Connector.__new__(botdle.Connector)
    c.hub, c.log = Refuses(), lambda *a: None
    with tempfile.NamedTemporaryFile(suffix=".txt") as f:
        f.write(b"x"); f.flush()
        done, note = c.upload(1, [{"file": f.name, "name": "a.txt", "mime": "text/plain"}])
    check("a refused file is named with the reason", done == [] and note == "（沒有附上：a.txt（這個 bot 在這裡不能傳檔案））", note)

    # The same for a task, or a model that wrote only the task has the bot say
    # "handed over" about something that was never sent.
    def hand_over(refused, line="```task:echo\n畫圖給 @boss\n```", error=None, raw=None):
        sent = []

        def call(method, path, body=None, **kw):
            if path == "/v1/messages":
                sent.append(body)
                if body.get("type") == "task_request" and len([b for b in sent if b.get("type") == "task_request"]) in refused:
                    raise error or botdle.HubError(403, "forbidden", "bot_permission: this bot may not give tasks to other bots here; its owner turned it off. Nothing was sent.")
            return {"message_id": "r"}

        class Model:
            def run(self, prompt, resume=None, env=None, folder=None, names=()):
                return botdle.HermesResult(0, line, "s1", "")
        with tempfile.TemporaryDirectory() as d:
            botdle.STATE_DIR = Path(d)
            c = botdle.Connector("http://x", "t", "p", botdle.session_handler(Model(), "h", log=lambda *_: None), log=lambda *_: None)
            c.hub.call = call
            c.process({**ev(ALL).raw, **(raw or {})})
        return [b for b in sent if b.get("type") != "task_request"]

    said = hand_over({1})
    note = said[-1]
    check("a refused task is said in the channel, with the reason and what was asked",
          len(said) == 2 and all(x in note["body"] for x in ("沒有交給 ＠echo", "這個 bot 在這裡不能交任務", "畫圖")), said)
    check("the note wakes nobody, and is sent once however often the event comes",
          "@" not in note["body"] and note.get("reply_to_event_id") == 1 and note.get("idempotency_key") == "refused:1", note)
    check("a task that was taken needs no note", len(hand_over(set())) == 1)
    said = hand_over({2}, "```task:echo\n第一件\n```\n```task:echo\n第二件\n```")
    check("only what was refused is named", len(said) == 2 and "第二件" in said[-1]["body"] and "第一件" not in said[-1]["body"], said)
    said = hand_over({1}, "```task:echo\n" + "長" * 31990 + "\n```")
    GOALS = {"channel_context": None}  # a hub that takes a goal apart from the text sends this key
    said = hand_over({1}, "```task:echo\n目標：給 @boss 看的介紹\n完成條件：三句話以內\n把表寫成介紹\n```", raw=GOALS)
    note = said[-1]["body"]
    check("the goal and when it is done are in the note too, each once and waking nobody",
          len(said) == 2 and [note.count(x) for x in ("目標：給 ＠boss 看的介紹\n", "完成條件：三句話以內\n", "把表寫成介紹")] == [1, 1, 1] and "@" not in note, note)
    said = hand_over({1}, "```task:echo\n完成條件：三句話以內\n把表寫成介紹\n```", raw=GOALS)
    check("what the task did not have is not named", "完成條件：三句話以內\n把表寫成介紹" in said[-1]["body"] and "目標" not in said[-1]["body"], said[-1]["body"])
    check("a long one still fits in a message", len(said) == 2 and len(said[-1]["body"]) <= 32000, [len(b["body"]) for b in said])

    print(f"{sum(results)}/{len(results)} passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
