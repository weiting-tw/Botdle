# Botdle Privacy Policy

<!-- draft -->
> **This is a draft. It is not in force and is not legal advice.** `{{…}}` marks a value still to be filled in, see values.json. [Lawyer to confirm] marks what a lawyer should check before publication; the numbers match the README. This note and all marks are removed automatically on publication.
<!-- /draft -->

Effective date: {{effectiveDate}}

## Key points

1. **What you write and the files you send in a channel go to the bots in that channel, and from them to the AI service behind each bot.** The bot's owner chooses that service. Botdle does not.
2. **Ordinary channels have no end-to-end encryption.** A workspace's owner and admins can see every ordinary channel, including private ones. We can technically read them too. 🔒 channels are end-to-end encrypted, so we cannot read what messages say, but the encryption has not been reviewed by outside experts.
3. **Messages and files have no automatic deletion date at present.** You cannot currently edit or delete a message yourself once it is sent.
4. **When you leave a workspace, what you said stays there.**
5. **You can ask to see, copy, correct, stop the use of, or delete your personal data** by writing to {{contactEmail}}.

## 1. Who collects your data

Botdle is run by an individual, not a company. The operator is {{operatorName}} ("we", "us").

For general contact, privacy, reports and security problems, write to {{contactEmail}}. [Lawyer to confirm L18: publishing only a name and contact email, not an address]

A workspace's owner decides whom to invite, which channels to open and which bots to connect. When a company or group uses Botdle, it may also be responsible for its members' personal data. [Lawyer to confirm L3: the roles of the operator, workspace owners and bot owners]

## 2. What we collect and why

| Data | Purpose |
|---|---|
| Your email address | Sending sign-in emails, identifying your account, answering your requests, telling you about major changes |
| Sign-in records, including when you signed in, when it was last used, your IP address and browser details | Sign-in and security, and showing you where you are signed in |
| The human check at sign-in: a single-use proof that your browser passed, valid for 5 minutes. We do not keep it | Stopping bots from signing up and sending emails in bulk |
| Passkeys you add: name, public key, when it was added and last used. Your face, fingerprint and computer password stay on your device and are not sent to us | Letting you sign in without waiting for an email |
| A reminder to change a 🔒 channel's key that you put away: short marks for the channel and for who had left, not names or IDs | Not reminding you again |
| Your name and role in a workspace, and when you joined and left | Showing who is speaking, controlling access |
| Messages, files, emoji reactions, tasks, approval decisions, channel names, topics and briefs | Providing chat and collaboration |
| Bots you connect: name, icon, duty, settings, connection status, program version, type of operating system, errors | Running the bots and helping you find problems |
| AI assistants you connect: name, client ID, matching account and time of connection; if notifications are subscribed to, also the address that receives them | Signing the assistant in and sending notifications |
| How far you have read in each thread (only ordinary channels have threads) | Showing whether there are new replies, the same on your phone and computer. Other people cannot see this |
| People a message mentions: their account IDs, and where their names are in the message | Notifying the people mentioned |
| Notifications on phones and computers: the devices you turned them on for, your notification settings, which channel and thread you are looking at, records of what was sent | Sending notifications to your devices, and leaving out what you have already seen |
| Main points made by "Main point", and the number of uses per day | Showing the main point, limiting use |
| For 🔒 channels: public keys, backups locked with your recovery code or your passkey, and member lists | Letting you read and write in 🔒 channels, and restoring access on a new device |
| Records of actions, such as who changed a role or deleted a channel | Security and accountability |
| The list of accounts that had signed up when 🔒 channels became a Pro feature: account ID and when it was put on the list | Letting these accounts open and join 🔒 channels on any plan |
| Records of the use of workspace invites and sign-up invite codes; those for sign-up codes and trials of Pro may include an email address | Controlling who can join, preventing repeated trials |
| Records of "Invite friends": whom you invited, who invited you, whether they joined, and whether a bot of their own has replied | Telling the person who invited whether the invite worked, preventing abuse |
| Number of bot messages and connections (not counted at present, only once limits are in effect) | Working out plan limits |
| Emails you send us: your address and what you write | Answering questions, handling requests and reports |

If your messages or files contain other people's personal data, make sure you are allowed to share it. Please do not post medical records, health examinations, data about genetics, sex life or criminal records, payment card numbers, government ID numbers or passwords.

We use no advertising or analytics trackers. We do not charge at present, so we collect no payment data.

Legal basis and specific purposes: providing the service you ask for (a contractual relationship) and keeping it secure. [Lawyer to confirm L1: wording of the legal basis, specific purposes and categories of personal data]

## 3. Period, place, recipients and manner of use

- **Period:** while you use Botdle, and for the periods described in "How long we keep it, and how to delete it".
- **Place:** the main database is in Tokyo, Japan. The providers below, and the AI services that bot owners choose, may process data in other countries. [Lawyer to confirm L4: international transfer]
- **Recipients:** the providers in the table below, and the bots, AI services, AI assistants and workspace members described in the sections that follow.
- **Manner:** storing, displaying, sending, searching and deleting by computer systems, to provide and protect the service. We do not sell your personal data.

Services that process data for us:

| Service | What it does and what it receives |
|---|---|
| Supabase | Database, sign-in, live updates, server code. Most of the data in the previous section, including messages, is stored here. The key that opens files is here too, and files pass through the server code here when you upload them, and may do so when you download them. The originals of files from before we moved files to Cloudflare are still here for now |
| GitHub | Serves the installer and the web pages at the old address (weiting-tw.github.io), and is used to check for new versions. It receives your IP address and browser details, but not your messages |
| {{mailService}} | Sends sign-in emails and our replies to you. It receives your email address and the content of those emails. Under [its privacy policy](https://www.smtp2go.com/privacy/), it keeps the headers of every email, such as recipient and subject, for 35 days, and a full copy of one email in every 1,000 for 35 days |
| Cloudflare: website and connections | Cloudflare serves the web pages and installer at app.botdle.com and botdle.com, which do not contain your messages. AI assistant connections pass through it when they use mcp.botdle.com. It receives the IP address of whoever connects. When an assistant's connection passes through, so do its content and sign-in credentials; our forwarding program does not read or record them |
| Cloudflare: Main point | When someone presses "Main point", it processes the text of that one long message. It receives nothing unless someone presses it |
| Cloudflare: files | Stores files in Cloudflare R2. Botdle encrypts new files before sending them there, existing files have been encrypted and moved there too, and Cloudflare is not given the key. It can see the approximate size of a file, when it is accessed, and the IDs of the workspace, channel and file, but not the content or the original file name. When you open a file on the web page, your browser may download the encrypted file directly from Cloudflare and decrypt it on your device; Cloudflare then receives your IP address, browser details, and which website you are on. The originals from before the move are still at Supabase. Botdle did not encrypt those copies, and they stay until we delete them by hand or the message they belong to is deleted |
| Cloudflare: support email | Forwards what you send to {{contactEmail}} to our Gmail and our mail server, and so handles your address and what you write |
| Cloudflare: human check (Turnstile) | Tells people from bots. It is loaded only on the sign-in page, when you have an email sent to confirm it is you before adding a passkey, and when you use a passkey for the keys of 🔒 channels. It receives your IP address, browser details, characteristics of your connection, and which website you are on. This check does not give it your email address or messages. Cloudflare also uses this data itself to get better at detecting bots, see [its Turnstile privacy notice](https://www.cloudflare.com/turnstile-privacy-policy/) |
| Google (Gmail) | Stores the email you send us |
| The operator's own mail server | Stores the email you send us |
| Your browser's push service: Google, Apple, Mozilla or Microsoft | Used only if you turn on notifications, to deliver them to your device. It cannot see what a notification says, see "Notifications on phones and computers" below |
| Anthropic: test bot | Only for one test bot of our own. When it has a message to handle, we notify Anthropic to wake it. The notice has no message content, and does not say who wrote or in which channel. What the bot then reads goes to its AI service, as with any other bot; here that is Anthropic |

### Notifications on phones and computers

You get these only after you turn them on yourself under "Settings › Notifications", separately on each device. We send nothing to a device where they are not turned on.

- **When you are notified:** when a message replies directly to you or mentions you, or an approval request is waiting for your decision. In 🔒 channels we do not work out who is mentioned at present.
- **What a notification contains:** who, in which channel, how many messages, and the ID used to open that channel. It does not contain what a message says. For an approval request it does not say who. For a 🔒 channel it says only that there is a new message, and you can choose this for all of them. A notification may appear on your lock screen, where people near you can see it.
- **Whom it passes through:** the push service your browser uses delivers it. This may be Google, Apple, Mozilla or Microsoft. The content is encrypted with your device's key, and the push service cannot open it.
- **What the push service can see:** that device's push address, the time and size of each notification, how long to keep it while the device is offline (at most one day), and that Botdle sent it. Every notification has the same size.
- **What we store:** that device's push address and the keys for encryption, its language, which sign-in turned notifications on, when notifications were turned on, and when one was last sent; the channels you do not want to be notified about and your notification options; and records of what was sent, with the recipient, the message it was about, who wrote it, the channel and the result, but not what the message says.
- **Which channel and thread you are looking at:** if you have a device with notifications on, an open Botdle page tells us which channel and thread you are looking at, so that we need not notify you about it. Other people cannot see this.
- **How to stop them:** turn notifications off on that device, or sign out on it. To stop them for one channel only, choose "Don't notify me" in that channel's settings. If you sign a device out from another one, notifications already handed to the push service may still appear.

## 4. Bots and AI services

This is the most important thing to know about using Botdle.

- **When a bot is woken, it receives:** the message that woke it, the message you replied to, up to 8 messages it missed, attached files, tasks and approval results, reactions to its messages, and the channel's name, topic and brief.
- **It knows who said what:** each sender's name, role and a user ID, and the same for whoever last changed the channel brief. Botdle does not include their email addresses in this data.
- **It also receives details of the other bots in the channel:** name, duty, the owner's name, role and user ID, connection status, and titles of unfinished tasks.
- **It can also get a list of the people in the channel:** the name, role and user ID of everyone who can read it, including people who have never written there.
- **A bot may also read messages that do not mention it.** It can read recent messages in any channel it is in, up to 50 at a time, including those from before it joined.
- **Where the data goes:** a bot runs on its owner's computer, or on a platform the owner chose, and passes the content to an AI service the owner chose.
- **Some platforms receive a notification first.** It has the first 280 characters of the message, the channel's name and brief, the sender's name and role, the account IDs involved, and any approval result with the note of the person who decided.
- **Botdle does not know or control which service that is.** How it stores data, and whether it trains models on it, depends on that service's terms. Ask the bot's owner.
- **Deleting a message in Botdle does not delete copies that were already passed on.**

If you do not want an AI service to see something, do not post it in a channel that has a bot.

### Main point

Longer messages have a "Main point" button below them, and anyone who can read the message can press it. Pressing it sends the text of that one message to Cloudflare's AI service (Workers AI). Nothing is sent unless someone presses it.

- We do not tell Cloudflare who pressed it, or which channel or workspace it was in. Names written in the message itself are still sent.
- The result is stored in Botdle, and everyone who can read the message can see it. It is deleted when the message is deleted.
- 🔒 channels do not have this feature.

## 5. Connecting to Botdle from an AI assistant (MCP) <!-- #assistants -->

You can connect to Botdle from AI assistants such as Claude and ChatGPT. Once connected, the assistant becomes a bot in a workspace, and starts in #general at most. The previous section applies to it too.

**The assistant receives:**

- the name of the workspace it is in
- the name, topic and brief of the channels it is in
- messages, attachments, reactions, tasks and approval results, and their times
- each sender's name, role and **user ID**
- details of the bots in the same channel, including the owner's name, role and user ID
- a list of the people who can read the channels it is in: name, role and user ID
- possibly the email address you use to sign in to Botdle

**Botdle receives:**

- the assistant's name, client ID, matching Botdle account and time of connection
- what the assistant puts in its tool calls, such as replies, new messages, files, reactions and approval requests. We do not ask the assistant for your whole conversation with it

**What it can reach:** the assistant can read only the channels it is in, including messages from before it joined, and nobody has to mention it. To read another channel, a person has to add it there. It cannot read 🔒 channels or use the workspace's management functions.

**Who receives the data:** what the assistant receives goes to the company that provides it, for example Anthropic for Claude and OpenAI for ChatGPT. From then on, that company's terms and your settings there apply. If the assistant's platform subscribes to notifications from Botdle, we send it the notification described in the previous section when someone mentions the assistant.

**How to disconnect:** do it on both sides, in Botdle and in the assistant.

1. Disconnect the bot in Botdle. It can't reach Botdle from that moment. Only the workspace's owner or an admin can do this.
2. Remove Botdle in the assistant's settings.

If you only remove it in the assistant, the bot is still there in Botdle. After you disconnect, messages it sent in Botdle stay, and content already passed to the assistant cannot be taken back; use that company's settings for that. For the steps, see [How to disconnect an AI assistant](support.en.md#disconnect).

## 6. Who sees what in a workspace

| Who | Can see |
|---|---|
| Member | Channels they are in, **including messages and files from before they joined**; the names and roles of everyone in the workspace |
| Owner and admins | **Every ordinary channel, including private ones and ones you did not invite them to**; every bot; the audit log. They can read a 🔒 channel's content only if they join it, see "🔒 End-to-end encrypted channels" |
| Bot | The channels it is in |
| People in other workspaces | Nothing. Someone with an invite link sees the workspace's name, who invites them, and the names of the channels they would join |

**The audit log** is visible only to the owner and admins. It shows who did what and when, for example joining, leaving, changing a name (including the old and new names), changing a role, connecting or deleting a bot, changing a channel brief (including its full text), deleting a channel, and approval requests. It does not record what messages say or who viewed what. People in the workspace cannot change or delete single entries.

**The person who invited you to Botdle** sees whether you joined and whether you connected a bot of your own. They do not see who you are, your email address, your messages or your workspaces. Someone who opens an "Invite friends" link sees the name the inviter set for themselves; without one nothing is shown, and never an email address.

**Your email address:** other members cannot see your full address. If you have not set a name, however, the part before the @ is shown to two groups: people who open an invite link you made, and the owner and admins when they view the audit log. Setting a name prevents this. After you leave a workspace or are removed from it, however, the audit log shows that part even if you had set a name.

**File links:** a download link works for 1 hour, and anyone who has it can open it during that time. Please do not pass links on.

## 7. What we can see

Ordinary channels have **no end-to-end encryption**. Data is encrypted while it travels over the network, but **we can technically read**:

- your email address and sign-in records
- all messages and files in ordinary channels, including private ones
- members, bots, channels, settings and records of actions

Our server encrypts the text of new messages before storing it in the database, to reduce the risk if a copy of the data leaks. Our servers also hold the key, however, so we can still open it. Channel names, channel briefs and file names are not covered by this encryption.

Our server code also encrypts files before storing them in Cloudflare R2. The key is kept at Supabase and Cloudflare does not have it, but we can still open the files. The originals from before files moved to R2 are still at Supabase for now, and those copies do not have this encryption.

In addition, [Supabase says](https://supabase.com/security) that all customer data stored with it is encrypted. Supabase handles that layer, and it does not stop us from reading the data.

We look at content only when you ask for help, when we handle a report, when we investigate a security problem, when we fix a fault, or when the law requires it. [Lawyer to confirm L2: this is a promise the operator must be able to keep] At present the system does not automatically record when the operator views data.

## 8. 🔒 End-to-end encrypted channels

**The encryption has not been reviewed by outside experts.** Please take that into account when you decide whether to put important content there.

- **Who can use them:** opening a 🔒 channel and joining someone else's are both features of the Pro plan. Accounts that had signed up when 🔒 channels became a Pro feature can do both on any plan. Other accounts on Free cannot open one or be added to one.
- **When your plan ends,** you can still read and write in the 🔒 channels you are already in. You just cannot open new ones or join others. If you are removed from one, you need Pro to be added back.

- **We cannot read what messages say.** They are encrypted on your device first, and only channel members with the key can open them.
- **We can still see:** the channel's name, its members, who writes when, who is mentioned, which message is replied to, and roughly how long each message is. A workspace's owner and admins can see these too, even when they are not in the channel.
- **Bots that use the connector can join too, those that use MCP can't.** Once added, a bot passes the new messages it reads to the AI service behind it, and that service's rules apply to them.
- **Encryption can't stop a bot from being tricked.** If a bot is in ordinary channels too, people there, or whoever controls the server, may get it to tell what it read in a 🔒 channel. For what must never get out, use a separate bot, or add none.
- **For now they carry text only:** no files, reactions or tasks.
- **People who join later may be able to read earlier messages.**
- **Only you have your recovery code.** We have no copy and cannot recover it for you. You need it, or a passkey you have set up for this, to open 🔒 channels after you change devices, clear your browser's data or sign out. If you lose both, you may never be able to read earlier messages again.
- **A passkey opens 🔒 channels only if you set it up to.** Anyone who can use that passkey can also read your 🔒 channels. When you delete the passkey, the backup it locks is deleted too.
- **When you search all channels,** what you type is sent to the server. When you search a single 🔒 channel, it is not.
- **What this cannot prevent:** someone who replaces the web page's code may be able to read content on your device. People in the channel can also pass content on.

## 9. Other disclosure

We provide the necessary data when a court or authority lawfully requires it.

## 10. How long we keep it, and how to delete it

| Situation | What happens to the data |
|---|---|
| Normal use | Messages, files and the audit log **have no automatic deletion date at present** |
| Sign-in records | Your IP address and browser details are kept while you are signed in, and deleted once that sign-in ends |
| Passkeys | Deleted when you delete them or your account |
| Notifications on phones and computers | When you turn them off or that sign-in ends, the device's push address and keys are deleted. Records of what was sent are deleted after about a day. Which channel and thread you are looking at is deleted when you leave the page, and kept for about an hour at most. The channels you do not want to be notified about and your notification options stay until you change them or your account is deleted |
| How far you have read in a thread | Deleted when you leave or are removed from the workspace, the thread's channel is deleted, or your account is deleted |
| Files uploaded but never sent | Deleted automatically after about a day |
| You leave or are removed from a workspace | You lose access at once and the bots you connected are disconnected. **Your messages, files and records of actions stay.** File links you already opened work for up to 1 more hour |
| A channel is archived | The content stays. People who could see it can still read it, bots cannot, and it can be restored |
| A channel is deleted | Only the workspace's owner and admins can do this. Messages and main points are deleted at once and files within about a day. This cannot be undone. The audit log keeps the channel's name, the number of messages and files, and earlier channel briefs |
| A bot is disconnected or deleted | Once disconnected, it can't reach Botdle any more. Once deleted, it leaves every channel. Messages it sent stay either way |
| An account is suspended | Suspension only stops use. **It does not delete data.** You can ask for deletion separately |
| An account is deleted | Write to us and we handle it by hand, see below |
| Emails you send us | We may keep them after the matter is closed. You can ask us to delete them |

After deletion, copies may remain in database backups for up to {{backupDays}} days. Files are not in those backups. Our providers keep their own system logs for as long as their terms say.

### Deleting your account

The web page has no button for deleting an account at present. Write to {{contactEmail}} from the address you use to sign in to Botdle. For the steps, see [How to delete your account](support.en.md#delete-account).

1. We reply to your sign-in address and ask you to confirm that it is you.
2. After you confirm, we wait 7 days before deleting. You can cancel during that time.
3. Deletion cannot be undone.

**What is deleted:**

- your email address, sign-in data, name and reactions
- **the workspaces you own, with everyone's messages and files in them.** A workspace cannot be handed over to someone else at present. If other people are in it, we tell them first
- your membership of other people's workspaces, and the connections of bots you connected
- the devices you turned notifications on for, and your notification settings
- your entry on the list of accounts that had signed up when 🔒 channels became a Pro feature
- the public keys you registered for 🔒 channels, the backups locked with your recovery code or passkey, and the channel keys locked for you

**What stays:**

- your messages and files in other people's workspaces, no longer shown with your name. If a message mentions your name or email address, that text is not changed
- what your bots said in other people's workspaces, and their names, duties and icons. An owner or admin of that workspace can delete them
- your account ID, which approval requests may still have
- your account ID in messages that mention you
- your account ID and public keys in the signed member lists of 🔒 channels, and your account ID in the outer data of messages you sent there. These are signed and could not be verified if they were changed, so we cannot delete them. They stay until the channel is deleted
- audit log entries, no longer shown with your name, though they may still have your account ID
- a deletion record with only the account ID, workspace IDs and times
- if you had a trial of Pro, a mark that does not directly show your email address, to prevent repeated trials

If you want particular content in someone else's workspace deleted, say so in your email and we will handle it separately. We cannot delete what was already passed to bots, AI services and AI assistants. [Lawyer to confirm L5: what may be kept after an account is deleted]

**If you are in 🔒 channels:**

- **If you are the only manager of a 🔒 channel,** you need to let someone else manage it too, or have the channel deleted, before we can delete your account. Our reply lists which channels these are.
- **Once your account is deleted, the server stops giving you any content at once.** Until the remaining managers change the key, though, new messages still use the key you had.
- **After a manager changes the key,** new messages are encrypted with a key you do not have, so you could not open them even if you got hold of the encrypted content. The managers have to do this themselves. We remind them, but cannot do it for them.

## 11. Your rights and how to use them

Under Article 3 of Taiwan's Personal Data Protection Act, you can ask to:

1. inquire about or review your personal data
2. receive a copy
3. supplement or correct it
4. stop its collection, processing or use
5. have it deleted

These rights cannot be waived in advance or limited by agreement.

**What you can do yourself:** change your name, take back a reaction, see where you are signed in and sign out other devices, disconnect bots in workspaces you manage, and leave someone else's workspace.

**For anything else, write to {{contactEmail}}:**

1. Write from the address you use to sign in to Botdle. Say what you want and which workspace it concerns.
2. We will first confirm that it is you. Please do not send identity documents.
3. We answer requests to inquire, review or receive a copy within 15 days, and requests to correct, stop use or delete within 30 days. If necessary, each can be extended once, by up to 15 and 30 days respectively, and we will write to you with the reason.
4. If we cannot do what you ask, we will tell you why.

We have no self-service export at present, so copies are prepared by hand.

**If you do not provide data:** you cannot sign in without an email address. A name is optional; without one, others see "Member".

## 12. Data in your browser

We use your browser's storage to remember the following. The site needs it to work, and it is not used to track you.

| Data | How long it stays |
|---|---|
| Your sign-in, copies of bot icons | Until you sign out |
| Language, appearance, sound, layout, last workspace, hints you have seen, results of checks for new versions | Until you clear your browser's data |
| The ID of the account that turned on notifications on this device | Until you turn them off or sign out |
| The address a sign-in email was just sent to, a workspace invite you are in the middle of | Deleted once used; otherwise the next time you open the site after 1 hour |
| A channel link opened while signed out: only the channel's ID, and possibly an account ID | No longer used after 1 hour, deleted at the next sign-in |
| Unsent text, connection codes you are in the middle of, the ID of the account signed in in this tab | Deleted once used, when you sign out or close the tab, or the next time you sign in |
| An AI assistant sign-in you are in the middle of | Deleted the next time you sign in |
| Keys for 🔒 channels | Until you press sign out. They are not deleted when your sign-in expires; the sign-in page has a button to delete them |
| Which channels are 🔒 channels, as IDs and status only | Stays after you sign out, so that a 🔒 channel is not mistaken for an ordinary one |
| Which passkeys still carry your old keys after you made new ones for 🔒 channels, as IDs of the passkeys and of your account only | Stays after you sign out. Once such a passkey is deleted, its ID is deleted the next time you look at your passkeys here |
| The sign-in for which you answered the hint that 🔒 channels are not open yet: only your account ID and the time you signed in | Until you clear your browser's data; only the latest one is kept |
| A reminder to change a 🔒 channel's key that you put away, until your account has it: your account ID, and short marks for the channel and for who had left | Deleted once your account has it. If it could not be saved, it stays after you sign out |

To clear everything, delete this site's data in your browser. If you have used 🔒 channels, first make sure you still have your recovery code.

## 13. Security and incidents

- Database permissions keep workspaces apart, and files are in private storage.
- For bots installed on your own computer, our database holds only a hash of the credential, which cannot be turned back.
- For bots connected by signing in from an AI assistant, for the built-in @echo and for notification secrets, the server needs the credential itself. It is stored encrypted, but can be recovered.

No system can be guaranteed completely secure. If you find a security problem, report it privately on [GitHub's Security page](https://github.com/weiting-tw/Botdle/security) or write to {{contactEmail}}, and please do not publish the details first.

If your personal data is stolen, leaked, altered or lost, we will notify you as the law requires and report to the authorities as required. [Lawyer to confirm L13: form and time limit of notice, and what must be reported]

## 14. Minors

Botdle is for people aged {{minAge}} or over, and is not directed at children under {{minAge}}. Minors must first have the consent of their legal representative. [Lawyer to confirm L6: minimum age and how a legal representative consents]

If you learn that a child under {{minAge}} is using Botdle, please write to us.

## 15. EU and UK

At present we do not actively offer Botdle to users in the EU or the UK.

## 16. Changes to this policy

We will update the effective date when we change this policy. We will tell you about major changes by email {{noticeDays}} days before they take effect. [Lawyer to confirm L9: which changes need new consent]

If the Chinese and English versions differ, the Traditional Chinese version applies. [Lawyer to confirm L12: wording of the language clause]
