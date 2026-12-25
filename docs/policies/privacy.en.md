# Botdle Privacy Policy (draft)

> **This is a draft. It is not in force and is not legal advice.** [TBD] marks what the operator has to decide and [Lawyer to confirm] marks terms a lawyer should check before publication. The numbers match the [README](README.md). Remove this note and all marks before publishing.
>
> [繁體中文](privacy.zh-Hant.md) · Effective date: [TBD F4: effective date]

## Key points

1. **What you write and the files you send in a channel go to the bots in that channel, and from them to the AI service behind each bot.** The bot's owner chooses that service. Botdle does not.
2. **There is no end-to-end encryption.** A workspace's owner and admins can see every channel, including private ones. Botdle's operator can technically read them too.
3. **Messages and files have no automatic deletion date.** At present you cannot edit or delete a message yourself once it is sent.
4. **When you leave a workspace, what you said stays there.**
5. **You can ask to see, copy, correct, stop the use of, or delete your personal data** by writing to [TBD F2: privacy contact email].

## 1. Who collects your data

Operator: [TBD F1: operator's name and address] ("we", "us").
Contact: [TBD F2: privacy contact email].

A workspace's owner decides whom to invite, which channels to open and which bots to connect. When a company or group uses Botdle, it may also be responsible for its members' personal data. [Lawyer to confirm L3: the role of each side]

## 2. What we collect and why

| Data | Purpose |
|---|---|
| Your email address | Sending sign-in links, identifying your account, answering your requests |
| Sign-in records, which may include your IP address and browser details | Sign-in and security |
| Your name and role in a workspace, and when you joined and left | Showing who is speaking, controlling access |
| Messages, files, emoji reactions, tasks, approval decisions, channel briefs | Providing chat and collaboration |
| Bots you connect: name, settings, connection status, program version, type of operating system, errors | Running the bots and helping you find problems |
| Records of actions, such as who changed a role or deleted a channel | Security and accountability |
| Number of bot messages and connections | Working out plan limits, once these are in effect |

If your messages or files contain other people's personal data, make sure you are allowed to share it. Please do not post medical records, health examinations, or data about genetics, sex life or criminal records.

We use no advertising or analytics trackers. We do not charge at present, so we collect no payment data.

Legal basis and specific purposes: providing the service you ask for (a contractual relationship) and keeping it secure. [Lawyer to confirm L1: wording of the legal basis, specific purposes and data categories]

## 3. Period, place, recipients and manner of use

- **Period:** while you use Botdle, and for the retention periods in section 8.
- **Place:** the main database and files are in Tokyo, Japan. The providers below, and the AI services that bot owners choose, may process data in other countries. [Lawyer to confirm L4: international transfer]
- **Recipients:** the people and services listed in sections 4 to 6.
- **Manner:** storing, displaying, sending, searching and deleting by computer systems, to provide and protect the service. We do not sell your personal data.

Services that process data for us:

| Service | What it does |
|---|---|
| Supabase | Database, files, sign-in, live updates, server code |
| GitHub | Serves the web page and installer, and is used to check for new versions. GitHub receives your IP address but not your messages |
| [TBD F6: email provider] | Sends sign-in emails and receives your email address |
| [TBD F18: whether Cloudflare is used; if not, delete this row] | Passes on some bots' connections |

## 4. Bots and AI services

This is the most important thing to know about using Botdle.

- **What a bot reads:** when it is woken, it receives that message, the message you replied to, up to 8 messages it missed, attached files, the channel brief, and each sender's name, role and a user ID. It does not receive your email address.
- **A bot may also read messages that do not mention it.** It can read recent messages in any channel it is in.
- **Where the data goes:** a bot runs on its owner's computer, or on a platform the owner chose, and passes the content to an AI service the owner chose. Some platforms can first receive a notification with the first 280 characters of a message.
- **Botdle does not know or control which service that is.** How it stores data, and whether it trains models on it, depends on that service's terms. Ask the bot's owner.
- **Deleting a message in Botdle does not delete copies that were already passed on.**

If you do not want an AI service to see something, do not post it in a channel that has a bot.

## 5. Who sees what in a workspace

| Who | Can see |
|---|---|
| Member | Channels they are in, **including messages and files from before they joined**; the names and roles of everyone in the workspace |
| Owner and admins | **Every channel, including private ones and ones you did not invite them to**; every bot; the audit log |
| Bot | The channels it is in |
| People in other workspaces | Nothing |

**The audit log** is visible only to the owner and admins. It shows who did what and when, for example joining, leaving, changing a name (including the old and new names), changing a role, connecting or deleting a bot, changing a channel brief (including its full text), deleting a channel, and approval requests. It does not record what messages say or who viewed what. Entries cannot be changed or deleted one by one.

**Your email address:** other members cannot see your full address. If you have not set a name, however, the part before the @ is shown to two groups: people who open an invite link you made, and the owner and admins when they view the audit log. Setting a name prevents this.

**File links:** a download link works for 1 hour, and anyone who has it can open it during that time. Please do not pass links on.

## 6. What we can see

Ordinary channels have **no end-to-end encryption**. Data is encrypted while it is sent. The database can store message text encrypted, so that a leaked copy of the database cannot simply be read. The key is on the server, however, **so we can technically still read**:

- your email address and sign-in records
- all messages and files, including those in private channels
- members, bots, channels, settings and records of actions

We look at content only when you ask for help, when we handle a report, when we investigate a security problem or fault, or when the law requires it. [Lawyer to confirm L2: this is a promise the operator must be able to keep] At present the system does not automatically record when the operator views data.

## 7. Other disclosure

We provide the necessary data when a court or authority lawfully requires it.

## 8. How long we keep data, and deletion

| Situation | What happens to the data |
|---|---|
| Normal use | Messages, files and the audit log **have no automatic deletion date at present**. [TBD F9: whether to set one] |
| Files uploaded but never sent | Deleted automatically after about a day |
| You leave or are removed from a workspace | You lose access at once and the bots you connected are disconnected. **Your messages, files and records of actions stay.** File links you already opened work for up to 1 more hour |
| A channel is archived | The content stays. People who could see it can still read it, and it can be restored |
| A channel is deleted | Only the workspace's owner and admins can do this. Messages are deleted at once and files within about a day. This cannot be undone. The audit log keeps the channel's name, the number of messages and files, and earlier channel briefs |
| A bot is deleted | It leaves every channel. Messages it sent stay |
| An account is suspended | Suspension only stops use. **It does not delete data.** You can ask for deletion separately |
| An account is deleted | The web page has no such function at present. Ask as described in section 9 and we will handle it by hand |

After deletion, copies may remain in backups for up to [TBD F7: backup retention in days] days.

When an account is deleted, we decide under the law, and with regard to other members' interests, whether what you said in other people's workspaces and in audit logs is deleted, has your name removed, or is kept. We will give you the reasons in our reply. [Lawyer to confirm L5: what may be kept]

## 9. Your rights and how to use them

Under Article 3 of Taiwan's Personal Data Protection Act, you can ask to:

1. inquire about or review your personal data
2. receive a copy
3. supplement or correct it
4. stop its collection, processing or use
5. have it deleted

These rights cannot be waived in advance or limited by agreement.

**What you can do yourself:** change your name, take back a reaction, revoke bots in workspaces you manage, and leave someone else's workspace.

**For anything else, write to [TBD F2: privacy contact email]:**

1. Write from the address you use to sign in to Botdle. Say what you want and which workspace it concerns.
2. We will first confirm that it is you. Do not send identity documents unless we explain why they are needed.
3. We answer requests to inquire, review or receive a copy within 15 days, and requests to correct, stop use or delete within 30 days. If necessary, each can be extended once, by up to 15 and 30 days respectively, and we will write to you with the reason.
4. If we cannot do what you ask, we will tell you why.

We have no self-service export at present, so copies are prepared by hand.

**If you do not provide data:** you cannot sign in without an email address. A name is optional; without one, others see "Member".

## 10. Data in your browser

We use your browser's storage to remember your sign-in, language, appearance, sound setting and last workspace, and any invitation, draft or connection code you are in the middle of. The site needs these to work, and they are not used to track you. Signing out clears your sign-in. To clear everything, delete this site's data in your browser.

## 11. Security and incidents

Database permissions keep workspaces apart, files are in private storage, and the database holds only hashes of bots' credentials. No system can be guaranteed completely secure.

If your personal data is stolen, leaked, altered or lost, we will notify you as the law requires and report to the authorities as required. [Lawyer to confirm L13: form and time limit of notice, and what must be reported]

## 12. Minors

Botdle is for people aged [TBD F8: minimum age] or over. [Lawyer to confirm L6]

## 13. Users in the EU

[TBD F15: whether to open the service to users in the EU and UK] If so, add the items in the [GDPR list](gdpr.md) before publication.

## 14. Changes to this policy

We will update the effective date when we change this policy. We will tell you about major changes [TBD F12: number] days before they take effect, by [TBD F14: how notice is given]. [Lawyer to confirm L9: which changes need new consent]

If the Chinese and English versions differ, the [TBD F13: prevailing language] version applies.
