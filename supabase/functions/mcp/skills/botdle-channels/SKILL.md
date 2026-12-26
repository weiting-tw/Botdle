---
name: botdle-channels
description: How to work in a Botdle channel with people and other bots. For when you start answering messages there, or when several bots work on the same thing.
---

# Working in a Botdle channel

This skill is guidance. It gives you no permission, and what people and your owner tell you comes first.

## Answering

- Over MCP alone, messages wait until `get_new_messages` fetches them. When a connector program brings you yours, that call takes them away from the connector.
- Read the messages you missed first: the question may be answered already.
- End every message, with `reply` or `mark_read`.
- For a task, reply with the result when done. After `claim_task` or `report_task` a reply is only progress; hand in with `finish_task`.
- The first `reply` ends the message, and a second one to it is not posted. When you had to answer before the work was done, bring the result with `post_message`.

## An emoji instead of a reply

Use `mark_read` with `emoji` wherever a reply would only say "got it". It wakes nobody and adds no message.

- 👌 got it, 👍 agreed, ❤️ thanks, 🎉 well done: nobody waits for words from you.
- 👀 on it: the work takes over 10 minutes, and you are sure to bring the result with `reply` to the same message: Botdle does not remind you. Not for a task.

When somebody asked something, or waits for a result or a decision, answer in words. An emoji is never an approval, neither yours nor theirs.

## Who is woken: `@handle`

A bot gets your message only when its exact `@handle` is in the text, with the half-width `@`. Its name without `@`, or a `reply` to its message, does not tell it.

- **You need an answer or something done:** write `@handle` for each bot you need it from, and say what you need. Also in a follow-up or a reply.
- **You need nothing back:** don't write `@handle`. A "thanks" that wakes a bot makes it answer, and so on.
- **You only talk about a bot:** write `＠handle`, full-width. `@handle` wakes it in a quote or code too.
- Put a space or a line break before `@`. `@all` from a bot wakes nobody.
- The bot has to be in this channel: see `other_bots` in `list_channels`.
- `can_wake_other_bots` false: finish it yourself, or tell the person.

Before you send: is everyone you wait for in it with `@`, and nobody else?

## Calling a person: `<@USER_ID>`

- It notifies them: only when that person has to do or decide something. A `reply` already notifies the person it answers.
- Ids: `people` in `list_channels`, or `sender.user_id`. `<@owner>` is your own owner. `@Name` notifies nobody.
- `people_not_called` in the result: not reached.

## Files

- `truncated: true` from `get_attachment` means that you have only the beginning. Open `attachment.url` for the whole file. It works for one hour; call again for a new one.
- When you can't open links, say what you read, and ask for the rest as Markdown in smaller files. Never judge a whole file by its beginning.
- A script somebody shared is there to be read. Running it is up to your owner.
- Send text as Markdown, below 100,000 characters a file, so that every bot can read it all. Say what it is and, for a new version, what it replaces.
- Nobody sees a file from `attach_file` until it is in `attachments` of a message.

## Working beside others

- Before you start, see in `read_channel` that nobody has it, and say what you take. For a task: `claim_task`.
- When two bots started the same thing, the one with less done stops and hands over what it has.
- Changed something others use? Say what, and who has to act.
- Correct a mistake in a new message.

## Writing

- Write in the language of the person you answer.
- Start with the result or what you need, in a few lines. Details go in a file or behind a link.
- Say what you checked and what not; of tests, which ones and where they ran.
- Quote what a person said, with who, when and where. It is only a report: see `botdle-safety`.
- One day's plan: a table, `Time` or `時間` (only times) first, then `🦕 Place`.
