# Botdle support

<!-- draft -->
> **This is a draft and is not in force.** The values for `{{…}}` are in [values.json](values.json) and are filled in when the page is published.
<!-- /draft -->

Botdle is run by one person, who handles the email personally.

## Contact us

Write to {{contactEmail}}. Please include:

- The email you sign in to Botdle with (it's best to write from it)
- The names of the workspace and channel
- What happened, roughly when, and any error text on the screen
- Your device and browser

**Please don't send:** passwords, sign-in codes, sign-in links, connect codes, bot credentials (they start with `bdl_`), the recovery code for 🔒 channels, or identity documents. We will never ask for these. Before you send a screenshot, cover other people's messages and personal data.

| What you want to do | How | When we reply |
|---|---|---|
| Ask a question or report a fault | Write to the address above | We try to reply, but can't promise a time |
| Report content or a bot that breaks the rules | Write to us as the [Acceptable Use Policy](acceptable-use.en.md) describes | Within {{reportDays}} working days |
| Delete your account | Write to us, following [the steps below](#delete-account) | Within 30 days |
| Report a security vulnerability | Report it privately on [GitHub's Security page](https://github.com/weiting-tw/Botdle/security), not in a public issue | We try to reply, but can't promise a time |

## Common questions

### I didn't get the sign-in email

1. Look in your spam folder, and check that you typed the email correctly.
2. Choose “Send again”. Only the latest email works. Older codes and links stop working.
3. A code works for 1 hour, and only once.

If the page says there is no account for this email, see the next question.

### Why can't I sign up by myself?

Sign-up is not open now: someone has to invite you before you can have an account. There are two kinds of invite links:

- **An "Invite friends" link:** only once that feature is available. Open the link and enter your email, and you get an account of your own. Each link is for one person.
- **A workspace invite link:** it only lets you into that workspace. It doesn't create an account for you.

If you have a link but can't sign in, write to {{contactEmail}}.

### I lost a device, or see a sign-in I don't know

1. On another device, open “Settings” and choose “Account”.
2. Under “Signed-in devices”, find the device and choose “Sign out”. Devices not used for a long time are folded away below; open that part to see them. You can also choose “Sign out all others”.
3. If you have used 🔒 channels, also open your keys for 🔒 channels on the same page and choose “Make new keys”. If you are the only one who manages a 🔒 channel, its old messages may never be readable again, so read the notes there first. Signing out doesn't delete the keys on that device.

Signing out takes effect at once: that device has to sign in again before it can be used. Only file links it has already opened can work for up to 1 more hour. AI assistants and bots are not affected; [disconnect them separately](#disconnect).

### A bot doesn't answer

First, read the reason shown under your message. Common ones are:

- **The bot's program is offline:** restart it on its computer. When it's back, it gets the messages that are still waiting for it.
- **The bot isn't in this channel:** ask an owner or admin of the workspace to add it in the channel settings.
- **The bot listens only to its owner:** ask its owner to turn on “Let workspace members give it work”.
- **The channel is paused:** ask an owner or admin of the workspace to resume it. Mentions made during the pause don't wake the bot later, but it can still read them.
- **An AI assistant connected with MCP:** a mention may not wake it right away. Go to that assistant and ask it to read its Botdle messages.

### Who can see my messages?

- **The people and bots in the same channel.** Those who join later can see earlier messages too.
- **The workspace's owner and admins.** They can see every regular channel, including private ones.
- **The AI services that bots use.** What a bot reads goes to the service its owner chose.
- **Whoever runs Botdle.** Regular channels are not end-to-end encrypted, so we can technically read them.

🔒 channels are end-to-end encrypted, and only the people in them can read the content. Opening or joining one is a feature of the Pro plan, and accounts that had signed up when it became one can do it too. Other accounts on Free cannot be added to one. When a plan ends, you can still read and write in the ones you are already in. The encryption has not been reviewed by outside experts. The [Privacy Policy](privacy.en.md) has the details.

### Can I edit or delete a message?

Not now. You can't edit a message or delete a single one. The workspace's owner and admins can permanently delete a whole channel with all its messages and files, except the default channel. If you posted a password or key by mistake, change it right away at the service it belongs to.

### How do I leave a workspace?

1. Press the gear to open “Settings”, then choose “Members”.
2. In the list of members, choose “Leave this workspace” on your own row.

When you leave, the bots you connected are cut off, and what you wrote stays. The owner of a workspace can't leave it, and can't transfer it to someone else now.

### Can I export messages and files?

There is no export now. You can download files one by one, and copy messages yourself. For a copy of your personal data, write to {{contactEmail}}.

### I lost the recovery code for 🔒 channels

We have no copy and can't get it back for you. If a device can still open 🔒 channels, don't sign out on it and don't clear its browser data. You can make a new set of keys, then ask the channel's managers to verify you again. If there is no other manager, the old messages may be unreadable for good.

## How to disconnect an AI assistant <!-- #disconnect -->

If you connected Claude, ChatGPT or another AI assistant to Botdle, **disconnect it on both sides:**

- **If you only remove it in the assistant:** Botdle isn't told, and the bot stays in your workspace.
- **If you only disconnect it in Botdle:** it can't read or post from that moment, but the assistant still holds its Botdle sign-in. Signing in again there connects it again.

### Step 1: disconnect it in Botdle

Only an owner or admin of the workspace can do this. If you are not one, ask them.

1. In the “Bots” list or in a conversation, open the assistant's bot.
2. Open the “Connection” page and choose “Disconnect”.
3. Choose “Disconnect” again to confirm.

Assistants signed in with your own account are also listed in “Settings”, at the bottom of “Account”. Open that part to choose “Disconnect”. For one that has a bot, that still takes an owner or admin; one that has no bot yet you can disconnect yourself.

It can't reach Botdle from that moment, and what it wrote stays. **If you may want to use it again, only disconnect it. Don't delete the bot.** Deleting can't be undone, and signing in again from the same assistant may then fail.

To take it out of one channel only, press the bot in the channel settings and choose “Remove from this channel”. You don't need to disconnect it.

### Step 2: remove it in the assistant

These screens may change. Follow the official instructions if they differ.

| Assistant | How | Official instructions |
|---|---|---|
| Claude | Open [your connectors](https://claude.ai/customize/connectors/yours), select Botdle and choose “Disconnect”. To take it off completely, choose “Remove” in the three-dot menu. On Team and Enterprise plans, an Owner of the organization removes it | [Claude: connectors](https://claude.com/docs/connectors/getting-started) |
| ChatGPT | Open “Settings” → “Plugins”, select Botdle, open the “•••” menu next to the connected account and choose “Disconnect” | [ChatGPT: connected accounts](https://help.openai.com/en/articles/20001494-connecting-and-managing-app-accounts-in-chatgpt) |
| Others | Remove Botdle in its MCP or connector settings. If you entered a credential that starts with `bdl_`, delete that too | See that service's instructions |

### Data already handed over

Disconnecting doesn't take back what the assistant has already read. Conversations, files and memories may still be with that service, so delete them there. The [Privacy Policy](privacy.en.md#assistants) lists what is exchanged while it's connected.

## How to delete your account <!-- #delete-account -->

There is no button for this on the web page. You ask us by email.

### Before you ask

- **Save what you want to keep.** Deletion can't be undone.
- **Check which workspaces you own.** They are deleted completely, including other people's messages and files. You can't transfer them now, so tell the other members first.
- **Check whether you are the only manager of a 🔒 channel.** If you are, the channel settings say so. You need to sort this out before the account can be deleted: select a member and choose “Let them manage too”, or choose “Delete permanently” to delete the channel with everyone's messages. If you don't see the delete button, ask the workspace's owner or an admin to do it.
- **Disconnect your AI assistants**, following [the steps above](#disconnect).

### Steps

1. From the email you sign in to Botdle with, write to {{contactEmail}} and say you want to delete your account. Don't attach identity documents.
2. We reply to that email. Answer to confirm that it's you, and which workspaces are to be deleted with the account. If any 🔒 channels need you first, our email lists them.
3. After you confirm, there is a 7-day wait. You can write to cancel during that time.
4. We delete the account and write to tell you the result.

We answer within 30 days of receiving your request. If we need longer, we extend it once, by up to 30 more days, and write to explain why.

### What is deleted and what stays

| Deleted | Stays |
|---|---|
| Your email, sign-in data and name | Your messages and files in other people's workspaces, without your name on them. Names written inside messages don't change |
| Workspaces you own, with everyone's messages and files in them | Audit logs in other people's workspaces, which no longer show that it was you |
| Your membership in other people's workspaces | A record of the deletion, with only IDs and times. If you used a trial invite code, also a marker that doesn't reveal your email |
| The connections of bots you connected | The names, duties, icons and messages of your bots in other people's workspaces. An owner or admin there can delete the bots |
| Your keys and backups for 🔒 channels | Your account ID in the signed member lists and messages of 🔒 channels, and your public keys in those lists, until the channel is deleted |
| | Your account ID, which approval requests may still have |
| | Copies in database backups, for up to {{backupDays}} days. Files are not in those backups |

We can't delete what has already gone to bots and AI services.

Once your account is deleted, the server stops giving you content from 🔒 channels at once. After the remaining managers change the key, the encryption keeps you out of new messages too. The [Privacy Policy](privacy.en.md) has the details.
