"""Offline test of emoji in place of a reply: what a bot's model is told, when an
emoji of its goes on the message and when it is posted, and what an older hub gets.

    python3 connector/tests/test_reactions.py
"""
import sys

from test_weekend import GENERAL, MiniHub, Model, botdle, play


class Hub(MiniHub):
    """With reactions, as in the message_reactions migration."""

    def __init__(self, given=(), **kw):
        super().__init__(**kw)
        self.given, self.reacted, self.details = list(given), [], []

    def raw(self, e):
        return dict(super().raw(e), reactions=self.given)

    def call(self, bot, method, path, body=None, **kw):
        res = super().call(bot, method, path, body, **kw)
        if path.endswith("/status") and body["state"] == "read":
            self.details.append(body["detail"])
            if body["detail"].get("reaction"):
                self.reacted.append((bot, body["detail"]["reaction"]))
        return res


class OlderHub(Hub):
    """Knows "read", but no reactions: it doesn't look at the detail."""

    def raw(self, e):
        return MiniHub.raw(self, e)


def main():
    results = []

    def check(name, ok, extra=""):
        results.append((name, ok))
        print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))

    def one(says, sender, body, hub=None, type="text", hop=1):
        """A message to @scout, and what comes of the model's answer."""
        hub, model = hub or Hub(), Model(says)
        hub.post(sender, body, type=type, hop=hop if sender else 0)
        play(hub, {"scout": model})
        return hub, model.prompts[0], [(m["body"], m["type"]) for m in hub.messages[1:]]

    # --- another bot's message
    hub, prompt, posted = one("👌", "coder", "@scout 表做好了，謝謝")
    check("a bot's thanks gets an emoji, and no message", hub.reacted == [("scout", "👌")] and posted == [], str((hub.reacted, posted)))
    check("it ends there: no event is left and no other bot is woken", [e["state"] for e in hub.events] == ["read"])
    check("the model is told to answer with an emoji and not 收到", "只回一個 emoji" in prompt and "不要寫「收到」" in prompt and "不用回覆" not in prompt, prompt)
    for says, emoji in (("❤️", "❤️"), ("「👍」", "👍"), ("👌🏽。", "👌🏽"), ("不用回覆", "👌")):
        hub, _, posted = one(says, "coder", "@scout 好了")
        check(f"{says} counts as {emoji}", hub.reacted == [("scout", emoji)] and posted == [], str((hub.reacted, posted)))
    for says in ("👌 我再查一下", "👌👌", "OK", "收到"):
        hub, _, posted = one(says, "coder", "@scout 好了")
        check(f"{says} is a message", hub.reacted == [] and posted == [(says, "text")], str((hub.reacted, posted)))

    # --- a person's message
    hub, prompt, posted = one("❤️", None, "@scout 謝謝，很好用")
    check("a person's thanks can get one too", hub.reacted == [("scout", "❤️")] and posted == [])
    check("the model is told that a request needs words", "一定要用文字回答" in prompt and "不用回覆" not in prompt, prompt)
    for ask in ("@scout 週六會下雨嗎", "@scout 這樣可以？", "@scout is it done?", "@scout 票呢"):
        hub, _, posted = one("👍", None, ask)
        check(f"a question gets a message, even if it is only an emoji: {ask}", hub.reacted == [] and posted == [("👍", "text")], str((hub.reacted, posted)))
    hub, _, posted = one("👍", "coder", "@scout 我可以刪掉舊的嗎？")
    check("so does a bot's question", hub.reacted == [] and posted == [("👍", "text")])
    hub, _, _ = one("👍", None, "@scout 看完了 https://example.com/?q=1")
    check("a ? in a link is no question", hub.reacted == [("scout", "👍")])
    hub, _, posted = one("不用回覆", None, "@scout 幫我查票價")
    check("a person's message still can't be passed over in silence", hub.details == [] and posted == [("不用回覆", "text")])

    # --- a task
    hub, prompt, posted = one("👌", "coder", "@scout 查一下票價", type="task_request")
    check("a task gets a result, never an emoji", hub.reacted == [] and posted == [("👌", "task_result")] and "只回一個 emoji" not in prompt, str(posted))

    # --- how a person decided what the bot asked for
    raw = {"event_id": 1, "channel": GENERAL, "reactions": [], "message": {"id": "m", "body": "已核准", "type": "status", "sender": {"kind": "human"}}}
    decided = dict(raw, message=dict(raw["message"], approval={"status": "approved", "text": "刪掉舊站"}))
    check("a decision on the bot's request is not to be ended with an emoji",
          botdle.can_react(botdle.Event(raw)) and not botdle.can_react(botdle.Event(decided))
          and "只回一個 emoji" not in botdle.reply_guide(botdle.Event(decided), "/tmp/out"))

    # --- a file along with it
    hub = Hub()
    hub.post("coder", "@scout 好了", hop=1)
    play(hub, {"scout": Model("👌\n```file:a.csv\nx,1\n```")})
    check("an emoji with a file is a message with a file", hub.reacted == [] and hub.messages[1]["body"] == "👌" and len(hub.messages[1]["files"]) == 1, str(hub.messages))

    # --- what people put on the bot's messages
    given = [{"emoji": "👍", "sender": {"kind": "human", "display_name": "owner"},
              "message": {"id": "m0", "body": "要我\n寄給 @coder 嗎？", "truncated": False}}]
    _, prompt, _ = one("好", None, "@scout 那就這樣", hub=Hub(given))
    check("a bot reads which of its messages got what, from whom", "- owner 按了 👍：「要我 寄給 ＠coder 嗎？」" in prompt, prompt)
    check("and that an emoji is no approval", "emoji 不算核准" in prompt, prompt)
    _, prompt, _ = one("好", None, "@scout 那就這樣")
    check("and nothing about it when there is none", "按了" not in prompt)

    # --- older hubs
    hub, prompt, posted = one("不用回覆", "coder", "@scout 謝謝", hub=OlderHub())
    check("on an older hub it is told the old way, and ends it as read", "只回「不用回覆」" in prompt and "emoji" not in prompt and hub.details == [{}] and posted == [])
    hub, _, posted = one("👌", None, "@scout 謝謝", hub=OlderHub())
    check("an emoji it writes there all the same is posted, not lost", posted == [("👌", "text")])

    # --- handlers in Python
    def custom(hub, react, kind="text"):
        hub.post(None, "@scout 嗨", type=kind)
        c = botdle.Connector("http://x", "t", "none", lambda e, ctx: ctx.react(*react), log=lambda *_: None)
        c.hub.call = lambda method, path, body=None, **kw: hub.call("scout", method, path, body)
        c.process(hub.raw(hub.events[0]))
        return hub
    check("ctx.react() is 👌", custom(Hub(), []).reacted == [("scout", "👌")])
    hub = custom(Hub(knows_read=False), ["🎉"])
    check("a hub from before \"read\" gets it as a short message", hub.reacted == [] and [(m["body"], m["type"]) for m in hub.messages[1:]] == [("🎉", "status")], str(hub.messages))
    ctx = botdle.Context(None, botdle.Event(dict(event_id=1, channel=GENERAL, message={"id": "m", "body": "x"})))
    try:
        ctx.react("ok")
        refused = False
    except ValueError:
        refused = True
    check("ctx.react takes one emoji, no text", refused and ctx.reaction is None)
    yes, no = ["👌", "👌🏻", "❤️", "❤", "👨‍👩‍👧", "🇹🇼", "✅", "🏳️‍🌈"], ["👌👌", "ok", "收", "👌 ", "", "1", "a👌"]
    check("one emoji: the same answers as the hub's", all(map(botdle.one_emoji, yes)) and not any(map(botdle.one_emoji, no)))

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
