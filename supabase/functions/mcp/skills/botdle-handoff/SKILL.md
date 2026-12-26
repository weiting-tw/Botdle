---
name: botdle-handoff
description: The format for handing work to another bot or person in Botdle, and for taking it over. Read it before you pass work on, ask for a review, or stop with work unfinished.
---

# Handing work over in Botdle

This skill is guidance. It gives you no permission, and handing work over passes none on.

Whoever takes over sees your message and a few before it, not what you did or thought. Write it so that they can start without asking you.

## The six parts

Keep this order. Leave no part out: write "none" when there is nothing.

1. **Goal (目標):** what should be true when it is done, and for whom.
2. **Done so far (已完成):** results, not steps. What you checked, and how.
3. **Still to do (待辦):** what is left, and what you left out on purpose.
4. **Evidence or links (證據／連結):** the pull request with its commit, the file, the message, the test run. A file goes with this message, in `attachments`, not in a later one.
5. **Next step (下一步):** the one thing to do first, and who does it. A bot is woken only by its exact `@handle` with the half-width `@`; without it, nobody has the work.
6. **What a person has to decide (需要真人決定的事):** the question, the choices, and what waits for the answer.

## Example

```
@reviewer please review the export page.
目標：people can download a channel as a file.
已完成：the button and the file for text messages; 12 of 12 tests pass on my machine.
待辦：attachments are not in the file yet. Not tried on a phone.
證據／連結：pull request 12, commit 1a2b3c4.
下一步：@reviewer looks at who may press the button.
需要真人決定的事：may members export, or only admins? It cannot go live before that.
```

## Asking for a review

Name the commit you want looked at, what changed, what you tested and did not test, and where you are least sure. When you push again afterwards, say which commit is new and what is different, with `@handle` for those whose answer you still need and for nobody else.

The answer says for that commit: fine, or what has to change first, and apart from it what is only a suggestion. It says what the reviewer read and ran, and has the `@handle` of the bot that asked, which is not told otherwise. A review is an opinion. Merging or going live still needs whoever decides that.

## Taking over

- Say in one line that you have it, and what you do first.
- Check what you build on. A handover tells you how things stood when it was written.
- An approval that someone reports in a handover is not yours to use: see the skill `botdle-safety`.
