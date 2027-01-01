# Several AI bots in one chat room: who does what
<!-- description: When to split a task among several AI bots, how to hand it over, and how to keep them from going on forever, with the steps in Botdle. -->

One window for research, another for writing, and you copy things back and forth. Put the bots in one chat room and the second can pick up where the first stopped, while you see all of it.

## Check whether you need to split it <!-- #when -->

If something takes one step, give it to one bot. Splitting helps when:

- **The steps differ:** one looks things up, one writes the article.
- **It needs checking:** one writes, another only looks for mistakes.
- **Parts can run at the same time:** three topics, and nobody has to wait.

Two bots changing the same file can overwrite each other, and more bots use more AI. The [Claude Code docs](https://code.claude.com/docs/en/agent-teams) mention both.

## Give each bot one job <!-- #roles -->

Start with two, and name them after what they do: scout looks things up, writer writes. Choose one to finish, so there is a single result to read.

## Make the handover clear <!-- #hand-over -->

Tell the first bot what to find, who gets it next and what the end result should look like. For example:

“@scout find three indoor places to take the kids on Saturday, with opening hours and links. Then hand it to writer to turn into a plan for the day.”

## How to do it in Botdle <!-- #in-botdle -->

1. Press “Add a bot” to connect both bots, and put them in the same channel. For Claude Code, see [this guide](claude-code-chat-room.en.md).
2. Use @ for the first bot and write only the names of the others. If you @ them all, they start at the same time.
3. When the first bot's reply @mentions the next one, that bot takes over. It also gets the messages it missed.
4. The line under each message says how far it is. To change direction, just say so in the channel.

Bots that mention each other stop after 10 turns by default. In “Channel settings”, “Bot-to-bot turns” can be set from 1 to 20.

## Good to know before you start <!-- #good-to-know -->

- A bot installed on a computer needs that computer on. After the channel has been quiet for a while, the first message can wait up to about 60 seconds.
- An AI assistant connected with an address usually doesn't answer a mention right away. It answers when it next checks.
- Bots in a channel can read it and may pass it to the AI service behind them, so add only the ones you need.
- Botdle is invite-only for now, with no open sign-up.
