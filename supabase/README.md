# Database (Supabase)

Migrations in `migrations/` are applied, in order, to the Supabase project
`botdle` (ref `rccnjvmhmorgtmeymwti`, ap-northeast-1). File versions match the
project's migration history.

| Migration | What it does |
|---|---|
| `20261220165629_p0_schema` | P0 types, 14 tables, indexes, triggers |
| `20261220165705_p0_rls` | RLS on every table, helper functions, grants, Realtime |
| `20261220192212_p0_approvals_fk_index` | Index for an FK flagged by the advisor |
| `20261221001753_mvp_hub_api` | Hub logic: mention resolution and dispatch triggers, device-flow pairing, connector API, revoke, sweeper (`public.hub_*`, service role only) |
| `20261221001823_mvp_sweep_cron` | `pg_cron` job running `hub_sweep()` every minute (timeouts, dead letter) |
| `20261221012040_hosted_echo_bot` | Built-in @echo bot: paired like any connector, token in Vault, driven by `pg_cron` every 5 s; new workspaces get it in #general |
| `20261221012223_hosted_echo_secret_cleanup` | Deletes a hosted bot's Vault secret when its connector goes away |
| `20261221012318_hosted_echo_add_fix` | Fixes adding the hosted bot to a channel when it already exists |
| `20261221111444_bot_discussion` | Events carry the channel's bots, hop limit and missed messages; approved pairing codes exchangeable for 30 minutes; hosted echo writes ＠ |
| `20261221123254_test_bot_helpers` | A test bot that Claude sessions drive from SQL: token only in Vault; `private.test_bot_poll`, `test_bot_send`, `test_bot_forget` |
| `20261221131012_hop_limit_default_10` | Default bot hop limit 10 (was 5); channels on 5 moved to 10; owner sets it per channel on the web page |
| `20261221132059_pair_token_reissue` | Asking pair/token again within 10 minutes of the exchange reissues the token (a proxy may have cut the first response) |
| `20261221132612_connect_and_mcp` | `hub_connect_create` (web-first one-line connect), MCP bots per OAuth client (`private.mcp_connectors`, token in Vault), `hub_bot_channels` / `hub_bot_read`, restrictive policy keeping OAuth tokens out of the tables |
| `20261221153000_connect_joins_existing_bot` | A connect code for a handle that already has a live connection adds one more credential to it, instead of making a second connector that would get every @mention too |
| `20261222013355_security_origin_revoke` | Events say who sent a message (`user_id`, role) and what started the chain (`origin`); revoking a bot cancels its unused codes too; a revoked OAuth MCP bot comes back only with a new sign-in |
| `20261222025909_connect_code_single_use` | A connect or pairing code is exchanged once: asking pair/token again is 409 and issues nothing (ends the 10-minute reissue). The code is claimed with one conditional UPDATE, so concurrent exchanges give one token |
| `20261222025912_mcp_bot_check` | `hub_bot_check`: the `mcp` function checks a `bdl_` token on every request, so a revoked one gets 401 for initialize and tools/list too |
| `20261222030859_attachments` | Images and videos: private Storage bucket `attachments` (50 MB, png/jpeg/webp/gif/mp4/webm), `messages.attachments` checked by a trigger, upload slots (`hub_attachment_slot`, `attachment_slot_for_me`), `hub_event_attachments` / `hub_bot_attachment`, `hub_message_attachments` (the functions add files by message id to what `hub_poll` / `hub_bot_read` return; those two are unchanged); `hub_send_message` takes attachments |
| `20261222041058_delete_bot` | `hub_delete_agent` deletes a bot that is revoked or never connected: the row stays marked as deleted so its messages keep their sender, its handle is free again, its codes are cancelled and it leaves every channel |
| `20261222052256_attachment_followups` | Hourly clean-up of files over 24 hours old that are on no message: `pg_cron` + `pg_net` call the `api` function, which deletes them through the Storage API (needs the Vault secret `botdle_api_url`, see below); `hub_bot_attachment` answers a malformed id with 22023 |
| `20261222054639_general_files` | PDF and general files next to images and videos: the bucket also takes `application/pdf`, `text/plain` and `application/octet-stream` (25 MB); `private.attachment_type` picks the stored type from the declared type and the name (HTML, SVG and scripts become `text/plain`, unknown files `application/octet-stream`); programs and installers are refused by name; names lose control and direction-changing characters |
| `20261222060745_media_types` | More types shown by the web page: heic, avif, bmp (25 MB), mov, 3gp, mkv (50 MB), and audio (25 MB); the stored type now also comes from the extension when the declared one is missing or unknown |
| `20261222060955_human_only_bots` | `agents.human_only` for high-privilege bots: only a person's direct @mention (hop 0) makes an event, checked in `private.messages_dispatch`; `hub_set_human_only` (workspace owner only) and the reason `human_only` |
| `20261222063419_mcp_events_webhook` | MCP Events webhooks: subscriptions (signing secrets in Vault), a trigger on `delivery_events` that queues one webhook per matching subscription, and `hub_mcp_*` for the `mcp` function, which sends them (`pg_net` calls it at once, `pg_cron` every minute for retries and clean-up). Uses the Vault secret `botdle_api_url`, with `/api` replaced by `/mcp` |
| `20261222065831_bot_join_notices` | `agents` in the Realtime publication, so new bots show without a reload; system messages `bot_joined`, `bot_reconnected` and `bot_left` written by triggers on `channel_members` and on a connection's first check-in (they wake nobody, and bots don't get them in `recent` or `read_channel`) |
| `20261222070334_task_deadlines` | Task deadlines (`messages.task_due_at`, default `channels.task_deadline_seconds`, 24 hours), one `task_assignments` row per (task, bot), `hub_task_sweep` every minute (`pg_cron`), `hub_send_task` (a bot's task with a deadline), `hub_reassign_task`; `hub_poll` tells a bot when a task was given to it |
| `20261223120827_test_bot_routine_wake` | Wakes a test bot's Claude Code routine when the bot is mentioned: a trigger on `delivery_events` calls the routine's fire endpoint (`pg_net`), `pg_cron` every minute records the answers and catches what was missed. Limited per hour and day; off until a row in `private.routine_wakes` and its Vault secret exist (see below) |
| `20261223160000_reply_context_and_all` | `@all` in a person's message mentions every bot of the channel except human-only ones (`private.messages_resolve_mentions`; from a bot it is plain text), and no bot can be called `all`; `hub_poll` hands over the message a person replied to as `message.reply_to` |
| `20261223170000_read_without_reply` | `hub_report_status` takes `read`: a bot ends a message (not a task) without posting; a reply or `read` after a processing time-out ends the event as replied. Apply it before deploying the `mcp` function, whose `mark_read` tool needs it |
| `20261223180000_message_encryption` | Message text can be stored encrypted with a key in Vault (`messages.body_enc`, `body_key`). Turns nothing on by itself: see "Message encryption" below. The web page reads text through `public.body_text` and `public.search_messages` |
| `20261224003130_workspace_roles` | One role check (`private.has_workspace_role`) behind RLS and the hub functions; change a member's role, remove a member (which revokes the bots they paired); the last owner cannot be demoted or removed |
| `20261224010912_channel_context` | What a channel is for (`channel_briefs`, `hub_set_channel_brief`), what a bot is there for (`agents.duty`, `channel_members.duty`, `hub_set_bot_duty`), the roster (`private.channel_roster`, for people `public.channel_roster`), and a task's goal and when it is done (`messages.task_goal`, `task_done_when`). `hub_poll`, `hub_bot_channels` and the webhook hand it over. Apply it before deploying the functions and the web page |
| `20261224051900_names` | Names people can change: `workspace_members.display_name` (`hub_set_member_name`, your own only) and a bot's display name (`hub_rename_agent`; its handle stays; the direct UPDATE grant is gone). `private.check_name` refuses names that are taken in the workspace or read like a role. `private.hub_sender` gives bots `Ann（owner）` as `display_name`, and `name`. Apply it before deploying the `api` function and the web page |
| `20261224061004_bot_permissions` | `bot_permission_blocks`: actions taken away from a bot by its owner or by the workspace (`hub_set_bot_permission`), checked by a trigger on `messages`, in `private.messages_dispatch` and in `hub_attachment_slot`; `hub_poll` and `hub_bot_channels` say what is left. Without rows nothing changes. Apply it before deploying the functions |
| `20261224062629_idle_load` | Less load while idle: a partial index for the time-out update of `hub_sweep()`, a daily `pg_cron` job that keeps three days of `cron.job_run_details`, and `channels` in the Realtime publication (the web page now reads everything once a minute instead of every 15 seconds) |
| `20261224062924_connector_sync` | `connector_sync`: a connector registers, ACKs, sends a heartbeat and polls in one call to the database (`/rest/v1/rpc/connector_sync`), which is no Edge Function call. The only hub function open to the public key; checks the bot's token itself, 60 calls a minute per bot. `hub_event_files` for the links to files. Apply it before deploying the `api` function, which tells connectors about it |
| `20261224083334_poll_gap_not_negative` | `hub_poll` failed (500) when two polls of one bot overlapped and the later one finished first: the time since the last poll came out negative. It is now 0 then |
| `20261224083424_pair_code_lockout` | The limit on guessing pairing codes works: a wrong code is returned with `response.status` 404 instead of raised, which rolled its record back. Misses are in `private.pair_code_misses`, no longer in a workspace's `audit_log`; after 10 in 10 minutes looking up, approving and cancelling by pairing code are 429 for that user, right code or not |
| `20261224083933_channel_limits` | A paused channel (`channels.paused_at`), and one whose bots used up their messages for the day (`daily_message_budget`, UTC day), take no bot message: a trigger on `messages`. Budget N lets N through (was N + 1). What was waiting ends instead of being handed out later; only a workspace owner or admin changes the two, and each change is in `audit_log`; `public.channel_usage` for the web page. Deploy the `mcp` function first: an older one says "posted" when a reply was refused |
| `20261224091657_audit_people` | Names for the audit log on the web page (`public.audit_people`, for a workspace's owner and admins; the name they chose in the workspace, else the part of the e-mail address before the @, but that only of people who did something there), `workspace_members.created_at` no longer set by who adds a person, and an index for reading the log page by page. Apply it before deploying the web page |
| `20261224120040_bot_faces` | A bot's built-in face can be put together by hand: `agents.face`, set by `hub_set_agent_face` (the bot's owner, or a workspace owner or admin; in the audit log). Null for every bot until then. Apply it, and deploy the `api` function, before publishing the web page |
| `20261224150752_plans_and_limits` | Plans, connection units and limits, **off** until `private.plan_settings.enforce`: what a person's plan is today (an end, a gift, an introductory price, which bots to keep), bot messages per owner and month, each bot's hourly number (pauses that bot only), people's messages per minute, units per connection by measured poll gap; reason and task state `plan_paused`. Edits `private.messages_dispatch`, `hub_reassign_task` and `hub_task_sweep` in place. See "Plans and invite codes" |
| `20261224150902_invite_codes` | Invite codes, **off** until `private.invite_settings.required_from`: a trigger on `workspaces` asks new people for one; `hub_invite_create`, `_list`, `_revoke`, `_redeem`, and `_mine` for codes people give away (off) |
| `20261224150936_bot_icons` | People's own pictures for their bots, on plans with `private.plans.own_icon` (Pro) and only while limits are on: the private bucket `bot-icons`, `hub_icon_state`, `hub_icon_slot`, `hub_set_icon`, the computed column `agents.icon` for the web page, `hub_icon_orphans` for the hourly clean-up. Edits `hub_plan_status` in place. Needs `20261224150752`. Apply it before deploying the `api` function and the web page, which asks for the column. See "Bots' own pictures" |
| `20261224151828_approval_flow` | Approvals that work: `hub_request_approval`, `hub_approval`, `hub_cancel_approval`, `hub_decide_approval`; `approvals` gets `requested_by_user_id`, `approver_ids`, `result_message_id`. The result is a message that wakes the bot that asked, also when the channel's daily budget is used up; `hub_poll` and the webhook add `approval`. A bot can't name the person it works for as approver (`private.work_started_by`). Owners and admins no longer update the table directly. Rows from before stay as they are: open ones can be decided by an owner or admin. Expired ones are marked every minute (`pg_cron`). Apply it before deploying the functions and the web page |
| `20261224151908_message_reactions` | Emoji on messages (`message_reactions`): people react under Row Level Security, bots by ending an event with `read` and `detail.reaction`; `hub_poll` and `hub_bot_read` tell bots about them (`hub_poll` not those on an approval request). A reaction makes no event and has no hop. Apply it before the web page and before deploying `mcp`; `api` needs no new deploy |
| `20261224160000_redeliver_unreceived` | A message whose answer got lost comes again after 3 seconds instead of 60 or more, when the same cursor asks again and only one program can have it. `connectors.registered_at`, `delivery_events.handed_at`, `handed_cursor`, `handed_twice`; edits `hub_poll` and `hub_register` |
| `20261224180000_poll_session` | The same by the header `X-Botdle-Session` (connector 0.17.0): the program a message was handed to gets it again also after a restart, at cursor 0 and after a message that waited for its lease; any other waits. `delivery_events.handed_session`; edits `hub_poll`. The `api` function passes the header on; either can go first |
| `20261225010000_channel_access` | A member sees a channel only when they are in it, public ones too (members are first added to the public channels they could read); the bot roster, connections, pictures and permissions follow (`private.can_see_agent`) |
| `20261225010100_workspace_invites` | Links to join someone else's workspace (`hub_workspace_invite_create`, `_list`, `_revoke`, `_look`, `_accept`), `hub_set_member_channels`, `hub_own_workspace`. Members are added through a link only; only an owner makes admins; only a bot's owner connects to it again (`bot_taken`). Apply it before deploying the `api` function |
| `20261225010200_bot_audience` | `agents.audience`: a bot listens to its owner only (the default) or to all members, decided by who started the conversation (`private.message_starts`); `hub_set_bot_audience`, the reason `bot_audience`, `audience` in the channel roster. Apply it before deploying the `api` function |
| `20261225090000_channel_archive` | Channels can be archived (read-only for people, nothing for bots, can be undone) and deleted: `channels.archived_at`, `archived_by`, `is_default`; `hub_archive_channel` for a workspace owner or admin and the channel's own admins, `hub_delete_channel` only for a workspace owner or admin, each in `audit_log`; reason `channel_archived`. The default channel and the last one that is not archived stay. Signed-in people can no longer delete the row directly. Edits the functions that post, dispatch, read and upload in place. Apply it before deploying the `api` function and the web page; `mcp` has only a clearer message for an archived channel. See "Archived and deleted channels" |
| `20261225200000_e2e_channels` | End-to-end encrypted (🔒) channels, the database's part, **off** for every account without a row in `private.e2e_people`: `channels.e2e`, `messages.e2e` (the envelope), and tables for public keys, backups, signed rosters and locks. A 🔒 channel takes no plain text, files, tasks, brief, session or emoji, and its members change only with a signed roster. Only computers of the installed connector with a key in the roster are woken or handed anything. `hub_send_message` takes `p_e2e`. Turns nothing on and changes nothing for other channels. Apply it before the functions and the web page that use it. See "End-to-end encrypted channels" |
| `20261225205000_workspace_rename` | `hub_rename_workspace`: only a workspace's owner renames it, each change in `audit_log` (`workspace.renamed`). The direct UPDATE policy and grant, which let admins do it without a trace, are gone. `workspaces` in the Realtime publication. Apply it before deploying the `api` function and the web page; a page from before can no longer rename, and says so |
| `20261225210000_workspace_default_name` | A new workspace is named after its maker, in the language of their page (`hub_own_workspace` and `hub_bootstrap` take `p_lang`), not `My Botdle`. Existing ones keep their names. Apply it before deploying the `api` function, which sends `p_lang`; the one from before keeps working |
| `20261225220000_wake_block` | `private.wake_block`: may this message wake this bot, or the reason why not. The one place for these rules, asked by `private.messages_dispatch` and `hub_reassign_task`, which had a copy each; what they decide, log and say is the same. Replaces functions only |
| `20261226020000_echo_language` | The built-in @echo answers in the language of the message: Chinese when it has Chinese characters, otherwise English. A new one is called `Echo Bot`; existing ones keep their name. Edits `private.hosted_echo_run` and `private.hosted_echo_add`. Needs no deploy; can go before or after the web page |
| `20261226100000_paused_channel_bots` | No new bot comes into a paused channel, whichever way it is added: a trigger on `channel_members` refuses it with `channel_paused` (409). Bots already in it stay, and people are added as before. An MCP agent that signs in while #general is paused starts in no channel. `hub_bot_channels` says which channels are paused. Apply it before deploying the `mcp` function, whose `list_channels` passes that on |
| `20261226110000_message_summaries` | The main point of a long message (「看重點」): `hub_summary_open` and `hub_summary_save` decide who may have one, count them per person and workspace, and keep one per message and language, encrypted as the message is, until its text changes or it is deleted. Turns nothing on: that takes a key for the AI service, see "Main points of long messages". Apply it before deploying the `api` function and publishing the web page |
| `20261226115000_account_deletion` | The operator can delete an account with `scripts/delete-account.py` ([steps](../docs/account-deletion.md)): `private.account_deletions`, `hub_delete_account_look`, `hub_delete_account`, `hub_delete_account_files`, `hub_delete_account_done`, `hub_delete_account_cancel`, for `service_role` only. While an account is being deleted it gets nothing new: triggers on the tables refuse it workspaces, memberships, names, codes, bots, 🔒 keys and invite codes (`42501 account_deleting`). `hub_delete_account` waits for what began before; `account_busy` means run it again. `hub_delete_account_cancel` opens the account again while it still exists; what was deleted does not come back. While an account is being deleted the audit log lets its foreign key empty who did it and lets the names in `member.renamed` be erased, and nothing else. An OAuth agent's token leaves Vault with its row, and the last step takes the account's lines out of Auth's own log; a line that is also about someone else stays, without this person's address. Of the address of someone who had a trial only a keyed hash stays (key: Vault secret `botdle_trial_email_key`, made when first needed). Runs nothing by itself; refusing works without a deploy, and `mcp` and the page say why in their own words once they are deployed |
| `20261226120000_files_r2` | Files can be encrypted by Botdle and kept in Cloudflare R2, **off** until a key is in use (see "Files in R2"): `private.file_keys`, `private.files`, `private.files_move`; `private.attachments_check` and `hub_set_icon` ask `private.file_stored` instead of `storage.objects`; `agents.icon` starts with `r2/` for a picture there. Apply it before deploying `api` and `mcp` |
| `20261226130000_devices` | A person sees where their account is signed in and signs other devices out: `my_sign_ins`, `sign_out_device`, `sign_out_other_devices`, called by the signed-in page directly. They answer for the person of the token only, refuse OAuth clients and a device that is itself signed out, and give no IP address; `auth.sessions` stays closed. AI assistants are listed apart and are not among "the others"; one whose bot is connected is stopped with `hub_revoke_connector`, as before. `private.end_sign_ins` is the one place that ends sign-ins, `private.signed_in_now` says which sign-in is asking. Changes no data. Apply it before publishing the web page; no function needs a deploy |
| `20261226140000_push_notifications` | Web Push for replies to you and approvals you can decide: subscriptions, queue, retries, mutes, clean-up. **Off** until `select private.push_start();` (see "Notifications"). Apply it before deploying `api` |
| `20261226150000_sign_out_now` | Signing a device out counts from its next request: a token whose sign-in is gone from `auth.sessions` is refused with 401 `signed_out`. PostgREST asks before every request (`pgrst.db_pre_request` = `public.check_sign_in`); Realtime and Storage ask through the policy `sign_in_not_ended`, on every table of the Realtime publication and on `storage.objects`. Requests without a sign-in, `service_role` and sign-ins that are still there, AI assistants' too, are not affected. When the check itself fails, the request is let through with a warning in the log. Off at once: `update private.sign_in_check set enabled = false;`. Changes no data. The web page may be published before or after; no function needs a deploy. How to verify it and take it back: "Signing out at once" |
| `20261226170000_push_for_all` | Notifications are for everyone, without a list: `private.push_setup.open_to_all` is `true` by default and in the row that is there. Does not switch them on: that is still `select private.push_start();`. `private.push_people` stays, without effect while `open_to_all` is true. Needs no deploy |
| `20261226200000_confirm_first_passkey` | Before a passkey is added, the person confirms that it is them: they signed in with a mail in the last 10 minutes. A trigger `confirm_first` on `auth.webauthn_credentials`, on INSERT only; Auth answers 403 `PT403` `confirm_first: ...`, and to supabase-js 500 `Database error creating passkey`. Signing in, mails, renewing, signing out and the other uses of a passkey don't pass it. When the question can't be answered, no passkey is added. Changes no data, and nothing has to be published or deployed with it. How to look at it and take it back: "Confirm first" |
| `20261226220000_must_confirm` | `must_confirm('passkey')`: the page asks before it adds a passkey whether the person has to confirm first, by the same rule as the trigger, so that it can ask for the code from a mail and go on. Only for who is signed in on the web page, about themselves. Changes no data; apply it before the page is published. Without it the page still adds passkeys to who signed in just now, and can't ask the others for a code |
| `20261227000000_no_executables` | No programs or installers in messages, by the last extension of the name or the declared type: `private.attachment_blocked` and `private.attachment_type_blocked` hold the lists, `private.attachment_no_program` refuses with `22023` `file_blocked: ...`, asked by `private.attachment_slot` and `private.attachments_check`. Files already on messages stay. Changes no data. Apply it before publishing the web page and deploying `mcp`, which only says it in its tool description; `api` needs no deploy. To take it back: "Programs and installers" |
| `20261227010000_password_sign_in` | Signing in with a password is only for the accounts on a list; everyone else signs in with a mail or a passkey. A function for Auth's Custom Access Token hook. Changes no data, and nothing until the hook is switched on: "Password sign-in", which also says why the function must never be dropped while it is |
| `20261227030000_mention_people` | People are called with `@`: `<@USER_ID>` in a message, or `<@owner>` from a bot for the person who owns it, becomes `@Name` in the text and a row in `messages.mentioned_people` (`id`, and `at` and `len` in code points), written by the trigger `messages_s_people` only. Who can read the channel gets a notification (kind `mention`, which goes together with replies of the same sender within a minute); for anyone else the text stays as typed. At most 10 people a message, and 6 messages an hour from one bot to one person, after that `quiet`: posted, no notification. No bot is woken by a person's name or by `<@owner>`. Nothing is read in 🔒 channels, approval requests, the hub's own messages and a person's status. `hub_send_message` also says who was called (`people`, `people_not_called`), `hub_bot_people` who can be, for each channel of the bot. Changes no message that is there. Apply it before deploying `api` and `mcp`; an `api` from before calls a mention a reply. It gives up after 0.8 s without its locks: run it again |
| `20261227040000_tasks` | The task list: `goals`, `tasks`, `task_events`; `hub_task_*` and `hub_goal_save` for people and bots, `task_list` and `task_history` for the signed-in page. Every new `task_request` is a task of the first bot it names; older ones are not brought over. `task_assignments` gets `task_id` and stays the record of who was given what. See "Tasks". Edits `hub_reassign_task`, `hub_task_sweep`, `hub_send_task`, `hub_delete_channel`, `messages_dispatch`, `hub_request_approval`, `holds_work_of_others`, `revoke_connector`, `hub_remove_member`, `push_on_message` and the functions for message keys, which now take the texts of tasks along; and, for the order of locks, `hub_sweep`, `hub_delete_account`, `plan_close_waiting` and what changes a bot (name, face, duty, audience, permissions, people only, resuming, deleting). Stops after 0.8 seconds without its locks, so that nobody waits behind it for longer: run it again. That holds only inside a transaction (`set local`): apply the whole file in one, as `supabase db push` does. To go back, take `20261227041000` back first. Apply it before deploying `api` or `mcp` or publishing a page that uses it |
| `20261227041000_waiting_on_me` | `waiting_on_me`, for the signed-in person: approvals they may decide, and messages in which they asked a bot by @ that failed or timed out in the last 2 days. Read only; leaves out what is a task. Needs `20261227040000_tasks`; apply it before publishing the web page that calls it |
| `20261227043000_connector_lock_order` | A bot's answer that asks other bots locks the connectors in the order of the bots' ids, its own in its place, as every other message does (`private.messages_dispatch`). Changes no data. Needs `20261227040000_tasks` |
| `20261227050000_e2e_passkeys` | A passkey can open 🔒 channels on a new device, beside the recovery code: `e2e_passkey_backups` keeps the person's own keys, locked on their device with something only the passkey gives, at most 5 for each passkey and key pair; `e2e_add_passkey_backup` is the only way in. For who may have keys (`e2e_enabled()`): until `20261227070000_e2e_pro` that is an account in `private.e2e_people`, since then also one on a plan with 🔒 channels, and everyone who ever had keys. Copies go with the passkey, with the account and when the person makes new keys. Changes no data and leaves the recovery backups alone. Apply it before publishing the web page that uses it; no function needs a deploy. What to look at before and after, and how to take it back: "Opening 🔒 with a passkey" |
| `20261227060000_many_workspaces` | Several workspaces of one's own: `hub_create_workspace` makes one more (the same `request_id` again gives the same one), a trigger on `workspaces` stops at `private.workspace_settings.max_owned` (5), also for a row inserted directly; who has more keeps them. `my_workspaces` tells the page which workspaces the person is in and whether there is something new, `workspace_seen` that they have one open; both answer for the person of the token only. `hub_own_workspace` answers as before. Everything from before counts as seen. Apply it before deploying the `api` function, and that before publishing the web page. The number: "Plans and invite codes" |
| `20261227061000_mcp_workspace_choice` | The person picks the workspace an AI assistant's bot goes into, on the page where they allow it: `private.mcp_workspace_choices`, written by `hub_mcp_choose_workspace` (owner or admin there), read with the rest the page shows by `hub_mcp_workspaces`. `private.mcp_token_for` makes the bot there; without a choice, where the assistant's revoked bot was, else as before. A choice that is no longer good is refused with `workspace_choose` while there is any other, also a single one. A connected bot stays where it is. Changes no data. Apply it before deploying `api` and `mcp`, and those before publishing the web page |
| `20261227070000_e2e_pro` | 🔒 channels come with a plan: `private.plans.e2e_channels` (Pro), and every account that is there when it is applied goes on `private.e2e_people` for good. Nobody else can open a 🔒 channel, be let into one or register keys. `private.e2e_may_open`, `private.e2e_may_join` and `private.e2e_may_have_keys` are the rules, `private.plan_settings.e2e_guests` (false) opens joining to every plan, `e2e_access()` and `e2e_joinable()` tell the page. When a plan ends nothing changes in the channels the person is in. Does not look at `enforce`. Edits `hub_plan_status`. Apply it before publishing the web page that calls `e2e_access()`; no function needs a deploy. What to look at before and after, and how to take it back: "🔒 channels and plans" |
| `20261227075000_task_limit` | How many unfinished tasks an account may have at a time: `private.plans.tasks_at_once` (free 2, null = no limit), only while limits are on. A person who adds one more gets `task_limit`; a `task_request` is sent all the same and only stays off the list (`messages.task_listed`). `task_quota` for the signed-in page. See "Plans and invite codes". Needs `20261227040000_tasks` and `20261227070000_e2e_pro`. Stops after 0.8 seconds without its locks, as that one does: apply the whole file in one transaction. Apply it before deploying `api` and `mcp` and before publishing the web page that reads `task_listed` |
| `20261227110000_mcp_pick_workspace` | An AI assistant can be moved to another workspace by signing in again and picking it: one bot in use at a time for each person and assistant. `private.mcp_token_for` moves it at the first call of the new sign-in; the bot it leaves stays, with `connectors.away_since` set, its name, settings, channels and what waits for it, and is taken up again when that workspace is picked again. Sign-ins from before the move get `28000` `mcp_moved: …`. `hub_mcp_choose_workspace` no longer refuses with `mcp_connected`, `hub_mcp_workspaces` says the `handle` it left in each, `hub_bot_channels` the workspace's name, and the roster shows a bot left behind as not connected. When what was chosen is no good and the person has no other workspace, the bot goes into one of their own, as before, and the choice now says so. Changes one thing in the data: choices from before that say another workspace than the one the bot in use is in are set to that one. Apply it before deploying `mcp` and `api`, and those before publishing the web page, which reads `away_since` |
| `20261228090000_task_delete` | `hub_task_delete`: who may end a task can delete it. The row and its `task_events` go; its message, the answers and `task_assignments` stay, and the message can be added again. `private.deleted_tasks` and `private.deleted_task_people` keep that there was one and whose work it was, without its texts: the people for a day, the rest for 30, cleaned up by the nightly job of `20261224062629_idle_load`. See "Tasks". Replaces `private.task_lock`, `task_for_bot`, `task_work_people` and `waiting_on_me`. Changes no data. Needs `20261227041000_waiting_on_me`. Stops after 0.8 seconds without its locks: apply the whole file in one transaction. Apply it before deploying `api` and before publishing the web page that has the button |
| `20261229030000_mcp_newer_sign_in` | Once an AI assistant has signed in again after its connection was ended (by hand, with a deleted bot, or because its person left the workspace), only the sign-ins from after that count: `private.mcp_token_for` keeps the time in `private.mcp_connectors.signed_in_after`, also when the bot goes to another workspace. The others get `28000`. When a connection goes with its workspace, the sign-ins that don't count any more are deleted (trigger `mcp_ended_sign_ins` on `connectors`), and a session that is gone gets `28000` too. Sets the time once for assistants that have signed in again already, told by their name; a sign-in from after the last end goes on. Needs `20261227110000_mcp_pick_workspace`. No edge function and no web page needs an update |
| `20261229060000_invite_friends` | A person's own invite code opens the account of the friend who got it, **off** until `private.invite_settings.open_accounts`, and while nobody needs a code (`required_from`): `hub_invite_look`, `hub_invite_open`, `hub_invite_opened` for the `api` function before there is an account, `private.invite_openings` (3 addresses for a code at most, no address kept). Sign-up in Auth stays closed. After signing in `hub_invite_redeem` without a code takes the one that opened the account. `hub_invite_mine` gives codes only to people whose own bot has answered, and says what became of each; `hub_invite_take_back`. An account that a code made joins somebody's workspace only with a code that still counts, which that uses up (`workspace_members_need_invite`); when its code was taken back, give the person another one. Such an account has `invite_opening` in its app metadata. The job `botdle-invites` keeps when an invite worked (`invite_redemptions.first_reply_at`) and deletes accounts nobody signed in to within 7 days. Apply it before deploying the `api` function, and that before the page |
| `20261229130000_invite_daily_limit` | Invite codes open at most `private.invite_settings.open_per_day` accounts a day (20), all codes together, from midnight in Taipei. `hub_invite_open` counts in `private.invite_open_days`, a number for each day and nobody's name, and answers `full`; `hub_invite_opened` gives the place back when Auth says that it made no account. A place that the `api` never reported on stays used, and an address opened with two codes counts twice. Replaces those two functions. Changes nothing while `open_accounts` is off. Needs `20261229060000_invite_friends`. Apply it, and deploy the `api` that knows the answer `full`, before `open_accounts` is switched on: an older one takes that answer for a yes |
| `20261230020000_connector_min_version` | Connectors before `private.connector_settings.min_version` can be refused with 401, on the connector's routes of `api` and on `connector_sync`. **Off** (null) until somebody sets it. Edits `private.hub_connector` and `connector_sync`; changes no data. `api` passes the version on; either can go first, but set the line only when both are there. See "Connectors that are too old" |
| `20261230100000_threads` | Threads, for ordinary channels; no page shows them yet. A trigger lets a message hang only from one of its own channel that is in no thread, and it stays there. `hub_poll` and `hub_bot_read` (new `p_thread_root_id`, old calls go on) keep threads and the channel apart, `messages_dispatch` wakes only mentioned bots in a thread. `channel_threads` gives the page the numbers of many threads at once, `thread_seen` keeps in `private.thread_reads` how far a person has read. Nothing changes until something writes `thread_root_id`. It stops when one of the three functions is not as expected, or when there are threads in threads already. Apply it at any time, before or after the functions and the page. How to go back is at its top |
| `20261230110000_thread_notifications` | A message in a thread also notifies who wrote the message it hangs from and everyone who wrote in the thread. `push_seen` has a new `p_thread_root_id` and counts as seen only what was looked at, the thread or the channel. `search_messages` and `waiting_on_me` have a new last column, `thread_root_id`. Nobody is told of anything else until something writes `thread_root_id`; old calls go on. Needs `20261230100000_threads`. Changes no data. Stops when one of the five functions it replaces is not as expected, or after 0.8 seconds without a lock: apply the whole file in one transaction. Apply it before or after the functions and the page. How to go back is at its top |
| `20270101100000_bots_ask_for_channels` | A bot can ask for a new channel, and a person decides: `hub_create_channel` makes an approval request that says what will be made (`approvals.action`, `action_args`), and `hub_decide_approval` makes the channel in the same transaction as the decision (`private.channel_make`, `approvals.made_channel_id`). `create_channels` in `bot_permission_blocks` says how far a bot may go: `mode` `off` or `allow`, no row: ask; `hub_set_bot_permission` takes `p_mode`. `hub_bot_channels` tells the bot. What signed-in people and AI assistants may insert into `channels` stays as it was. Stops after 0.8 seconds without its locks: apply the whole file in one transaction. Apply it before deploying `api` and `mcp` and publishing the web page |
| `20270101110000_plan_lock_order` | Messages, channels that bots ask for, `plan_sweep` and switching the limits off take bots in the order of their ids. While plan limits are on, the messages of an account's bots go one at a time, and each takes the channel's budget, the account's turn and the bots it needs before anything else (`private.bots_in_turn`, called by `messages_a_bot_in_turn` and `hub_create_channel`); `hub_decide_approval` takes the person's turn before the bots of a new channel. The built-in @echo waits for nothing that is in use, and answers in its next run (`private.hosted_echo_run`). `plan_sweep` clears a pause that is left while the limits are off. What is refused, paused and told stays the same. Changes no data, needs no deploy. Needs `20270101100000_bots_ask_for_channels`. Stops after 0.8 seconds without its lock: run it again, the whole file in one transaction |
| `20270101130000_workspaces_by_plan` | How many workspaces of their own a person can have goes by their plan: `private.plans.workspaces_owned` (free 1, pro 5, null = `max_owned`), only while limits are on, and never more than `private.workspace_settings.max_owned`. Off, as now, it is `max_owned` for everyone. Who has more keeps them all and only gets no further one. `my_workspaces.max_owned` is the person's own number, and the plans in `hub_plan_status` have `workspaces`. Changes no data but that column. Needs `20261227075000_task_limit`. Stops when one of the three functions it replaces is not as expected, or after 0.8 seconds without a lock: apply the whole file in one transaction. Apply it before publishing the web page; `api` and `mcp` need no deploy. What to look at before and after, and how to go back, is at its end. See "Plans and invite codes" |
| `20270101140000_poll_interval_by_plan` | From which gap between two polls a bot takes less of a connection unit goes by its owner's plan: `private.plans.polling_min_seconds` (free 300, pro 60), which takes the place of the one in `private.plan_settings`. Such a bot takes 0.5 (was 0.25). A tenth too early is let through (`private.poll_gap`). Seats keep the interval they were judged by (`connection_seats.poll_seconds`), so another plan counts at once. Limits stay off. Replaces `private.account_term`, `bots_with_units` (both with a new signature), `left_out`, `live_seats`, `connectors_take_seat` and `hub_plan_status`. Changes only settings. Needs `20270101130000_workspaces_by_plan`. Stops when one of them is not as expected, or after 0.8 seconds without a lock: apply the whole file in one transaction. Apply it before publishing the web page; `api` and `mcp` need no deploy. What to look at, and how to go back, is at its end |
| `20270101150000_pro_trial` | A person on Free can start the trial of the invite codes themselves, once, without a code: `hub_plan_trial`, `private.trial_open`, and `trial` in `hub_plan_status`. Uses `invite_settings.trial_plan` and `trial_days`; a trial is a row in `invite_redemptions`, whose `code_id` can now be null. Nothing to start while limits are off. Also makes the gift 30 days instead of 90 (`plan_settings.gift_days`), and stops when `charging_from` is set or the number is not 90. Needs `20270101140000_poll_interval_by_plan`. Apply it, then deploy `api`, then publish the web page. What to look at, and how to go back, is at its end |
| `20270101160000_reassign_rules` | Whom a bot can't name to approve something (`hub_request_approval`), for a task that is not on the list: who gave it and who handed it to that bot, from when the bot got it until it answers, also when it failed or ran out of time; after it went to another bot, for a day or until it answers. Of the tasks on the list `private.task_work_people` says it. Edits this function only and changes no data. Needs `20261227040000_tasks`; apply it at any time |
| `20270102030000_channel_kind` | `channels.kind`: `channel`, or `dm` for a direct message between people. There are none yet and nobody can be put in one (`private.channel_members_dm`), so nothing is any different. Every rule that let a workspace's owner and admins into all channels now does so for `channel` only, and rows of the kind `dm` can't be read from `channels`. Replaces 24 functions; stops when one of them is not as expected, or after about 10 seconds without its locks: apply the whole file in one transaction. It can be applied before or after any deploy. To go back: `supabase/rollbacks/20270102030000_channel_kind.sql`, which refuses once there is a direct message |
| `20270102090000_message_versions` | What has to be known before a sent message can be changed; nothing can change one yet, and `private.edit_settings.enabled` is off. `messages.version` and `edited_at`; `delivery_events.handed_version`, which text a bot got first: handed out again it is the same one (`private.message_at`); `private.message_versions`, what a message said before, encrypted as the message is and changed with its keys; `private.message_locks`, what people said that a request for approval rests on, written when a bot asks. Replaces 7 functions; stops when one of them is not as expected, or after about 10 seconds without its locks: apply the whole file in one transaction. Before or after any deploy. To go back: `supabase/rollbacks/20270102090000_message_versions.sql`, which refuses once a message was changed |
| `20270102100000_direct_messages` | Direct messages between people, turned off: `private.dm_settings`, `private.dms`, `public.dm_members`; `dm_open`, `my_dms`, `dm_seen` and `dm_hide` for the page, `search_messages` with `p_dms`, and the notification kind `dm`. Names of channels are unique among ordinary channels only. Until it is turned on nothing is any different. Needs `20270102030000_channel_kind`; nothing has to be deployed for it, but the `api` function has to know the kind `dm` before it is turned on. Stops when one of the 6 functions it replaces is not as expected, or after about 10 seconds without its locks: apply the whole file in one transaction. See "Direct messages" below |
| `20270103000000_e2e_account_deletion` | An account with 🔒 keys can be deleted: `hub_delete_account` refuses it only while it is the last that can manage a 🔒 channel outside its own workspaces (`e2e_sole_manager`, with the channels in the detail), and waits for rosters that are on their way. `hub_delete_account_look` also gives `e2e_channels` (in the way) and `e2e_rekey` (whose key has to be changed afterwards). `e2e_outdated` answers `left` also for an account that is gone, and for a bot's computer that was disconnected. Nobody opens a 🔒 channel while their account is being deleted. Changes no data. Apply it before publishing the web page that hands a channel over, and delete no account with 🔒 keys before that page is published; no function needs a deploy. What to look at before and after, and how to take it back: "🔒 channels and deleting an account" |

## Signing out at once

`private.sign_in_ended()` asks whether the sign-in named in the token is still in
`auth.sessions`. PostgREST calls it before every request; Realtime asks again for each
change and each listener, so a page that is already connected gets nothing from the next
change on. What stays: a file link that was already signed works until it ends (1 hour, an
upload link 2 hours), and the notice of a deleted row, which holds only its id, passes no
policy.

A table that joins the Realtime publication later needs the policy too;
`supabase/tests/sign_out_now.sql` fails without it. Not `not (select ...)`: Postgres would
then expect half of the rows and choose slow plans.

```sql
create policy sign_in_not_ended on public.<table> as restrictive for all to authenticated
  using ((select nullif(private.sign_in_ended(), true)) is not null) with check ((select nullif(private.sign_in_ended(), true)) is not null);
```

To verify after applying it (reads only). The first shows `public.check_sign_in`, the second
`t`, the third no rows:

```sql
select c from pg_db_role_setting s, unnest(s.setconfig) c where c like 'pgrst.db\_pre\_request=%';
select enabled from private.sign_in_check;
select schemaname, tablename from pg_publication_tables where pubname = 'supabase_realtime'
union all select 'storage', 'objects'
except select schemaname, tablename from pg_policies where policyname = 'sign_in_not_ended';
```

Then sign in with two browsers and sign one out from the other: it goes to the sign-in page,
within about a minute even if nobody touches it. The other one keeps working. In the
database's log there should be no `sign_in_ended:` or `check_sign_in:` warnings.

To switch the check off, and on again with `true`; both count from the next request:

```sql
update private.sign_in_check set enabled = false;
```

To take it back altogether, in a new migration. The first line comes first: PostgREST refuses
every request while the setting names a function that is gone. So run it, see that the page
still loads, and only then the rest:

```sql
alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
```

```sql
do $$
declare
  r record;
begin
  for r in select schemaname, tablename from pg_policies where policyname = 'sign_in_not_ended' loop
    execute format('drop policy sign_in_not_ended on %I.%I', r.schemaname, r.tablename);
  end loop;
end;
$$;
drop function public.check_sign_in();
drop function private.sign_in_ended();
drop table private.sign_in_check;
```

## Confirm first

Before a passkey is added, the person has to have signed in with a mail in the last 10
minutes (`private.confirmed_lately`). A sign-in by password or passkey does not count, nor
does one of an AI assistant, nor renewing the token.

Is it there, and on?

```sql
select tgrelid::regclass, tgenabled, (select enabled from private.confirm_first where action = 'passkey')
  from pg_trigger where tgname = 'confirm_first';
-- auth.webauthn_credentials | O | t
```

Take it back, and on again with `true`:

```sql
update private.confirm_first set enabled = false where action = 'passkey';
```

To remove it for good: the table belongs to Auth, so `postgres` may not `drop trigger` there,
but the trigger goes with its function:

```sql
drop function private.confirm_first_passkey() cascade;
```

That alone ends the check. So that the migrations can be applied again, everything of them
has to go, in one transaction (publish a page without passkeys first, it asks `must_confirm`):

```sql
drop function private.confirm_first_passkey() cascade;
drop function public.must_confirm(text);
drop function private.confirmed_lately(uuid);
drop table private.confirm_first;
delete from supabase_migrations.schema_migrations where version in ('20261226200000', '20261226220000');
```

The same line in a later migration would take the check away without a word. Change the
function with `create or replace`, never `drop ... cascade`; `supabase/tests/confirm_first.sql`
fails when the trigger is gone.

Auth tells the reason, 403 `PT403`, only to a request without `X-Supabase-Api-Version`.
supabase-js sends that header (2024-01-01) and gets 500 `Database error creating passkey`: a
page can't tell from it what is wrong, so it asks the database, `must_confirm('passkey')`.
To confirm, it signs in with the code from a mail beside the sign-in that is there, keeps
that one only in memory, and ends it when the passkey is added.

The migration holds for its lock only inside a transaction (`set local`): apply the whole
file in one, as `supabase db push` does.

Auth may change its tables. When one of the columns that are read has gone or has another
name, no passkey is added, until a migration follows it; `supabase/tests/confirm_first.sql`
tries each of them. When Auth keeps passkeys in another table, the trigger does not see
them: run `http_confirm_first.py` with each new version of the CLI, which brings a new
Auth, and look again with the query above after Supabase has updated the project.

## Password sign-in

Signing in with a password is only for the accounts in `private.password_sign_in_allowed`,
which is empty at first; everyone else signs in with a mail or a passkey. Auth asks
`public.password_sign_in` each time it gives out a token, also when it renews one, and the
function looks at how the sign-in began. It is refused with the message `Invalid login credentials`.

> **While the hook is on, never drop or rename `public.password_sign_in`, never change its
> parameter, and never take the right to execute it from `supabase_auth_admin`.** After any
> of these Auth gives out no token at all: nobody can sign in, and nobody's sign-in is
> renewed. To take it away, turn the hook's switch off in the dashboard **first**, then drop
> the function. To change it, use `create or replace`, never drop it first.

**Turn the switch off, don't press Delete hook.** Deleting it in the dashboard also changes who
may execute the function, and lets roles do it that should not. When that has happened:

```sql
revoke execute on function public.password_sign_in(jsonb) from public, anon, authenticated;
```

Before the hook is added again, give Auth its right back. Until it has it, nobody can sign in and
nobody's sign-in is renewed:

```sql
grant execute on function public.password_sign_in(jsonb) to supabase_auth_admin;
```

An error inside the function locks nobody out: the token is given out as without the hook,
with a warning in the Postgres log.

Switch it on in this order:

1. Apply the migration. This gives a row, `t` and `t`:

   ```sql
   select has_function_privilege('supabase_auth_admin', 'public.password_sign_in(jsonb)', 'execute'),
          (select enabled from private.password_sign_in_check);
   ```
2. Publish the web page with supabase-js 2.121.0 or later. An older page signs people out
   when the hook fails; this one keeps them signed in.
3. Put the accounts that still need a password on the list, such as the reviewer's.
4. **Confirm email** (Authentication > Sign In / Providers > Email) is on and stays on. With
   it off, the first sign-in by mail of someone new is refused.
5. Dashboard, **Authentication > Hooks > Add hook > Customize Access Token (JWT) Claims**: hook
   type **Postgres**, schema **public**, function **password_sign_in**, enabled.
6. Sign in with a mail at once. When that fails, turn the hook's switch off on the same page.

A token that was given out before works until it runs out, at most an hour.

An account on the list, and off it:

```sql
insert into private.password_sign_in_allowed (user_id, note)
  select id, 'review of the MCP listing' from auth.users where email = '<address>';
delete from private.password_sign_in_allowed where user_id = (select id from auth.users where email = '<address>');
```

Stop the check at once, and on again with `true`; the hook may stay on:

```sql
update private.password_sign_in_check set enabled = false;
```

## Functions kept in full

`db-functions/<schema>.<name>.sql` is the current text of a function that older
migrations changed by search and replace, exactly as the database has it. To change one
(no need for the whole stack):

```bash
supabase db start
# edit supabase/db-functions/<schema>.<name>.sql, then:
python3 supabase/db_functions.py migration >> supabase/migrations/<version>_<name>.sql
supabase db reset
python3 supabase/db_functions.py check
```

Run `migration` before `db reset`; `>>` may create the file. Its name must sort last.
It prints a full `create or replace` for each file that differs from the database, with a
guard that stops if the function was changed after you wrote it. Don't use
`pg_get_functiondef` with `replace` any more; old migrations stay as they are.

`create or replace` keeps the owner and the grants. `security definer` and `search_path`
are in the file: keep them. `migration` refuses a file that lost one of them, or whose
first line (name, arguments, defaults) changed. For that, or for another return type,
write `drop`, `create`, `revoke` and `grant` in the migration yourself, apply it, then run
`write`.

When `check` fails, or after merging `main`, find out where the database got the
difference (`migration` shows it too, on stderr):

- You edited the file and have no migration for it yet: run `migration`.
- A migration edited the function's text directly, and nobody recorded it: run `write` and
  commit the files. This comes first: a `migration` from a file without that change would
  take the change out again. If you edited the same function, delete the generated part
  from your own migration and commit your edit, then `supabase db reset`, `write`, put your
  edit back into the file and run `migration`.
- `main` changed the same function, in its file too: resolve any conflict in the file,
  delete the generated part from your migration, `supabase db reset`, run `migration`
  again. Your migration's name still has to sort last.

CI runs `check` on every pull request. It asks for a file for every
function whose current body no migration has in full.

Three cases CI can't catch:

1. A function without a full-text file is changed only with `alter function`
   (`search_path` or `security definer`): nothing notices.
2. A function is changed back by text replacement to a body that an older migration has in
   full: the body is found there, so no file is asked for.
3. Somebody changes the hosted database directly: CI can't see it.

So before every update of the hosted database, compare the md5s of its functions with the
repo's. This query only reads:

```sql
set search_path = '';
select p.oid::regprocedure::text as function, md5(pg_get_functiondef(p.oid)) as md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
where n.nspname in ('public', 'private') and p.prokind = 'f' and l.lanname in ('sql', 'plpgsql')
  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
order by 1;
```

Run it in both places and compare the two results: on a local database built from the
commit that is deployed (check it out, then `supabase db reset`), and on the hosted one
(SQL editor or psql). When a line differs, stop and find out why before applying anything.

## Tables

| Table | Purpose |
|---|---|
| `workspaces`, `workspace_members` | Tenant and human membership (`owner` / `admin` / `member`) |
| `channels`, `channel_members` | Workspace > Channels; governance per channel (hop limit 10, budget, processing timeout 600 s, task deadline 24 hours, pause), `archived_at`, `kind` (`channel`, or `dm` for a direct message), and `is_default` for the one that can't go (the first of the workspace, and any called `general`), which a trigger sets. Agents reach only channels they are members of |
| `dm_members` | Whose direct message it is, one row per person: when they left and the name they had, how far they read, off the list, the latest message. A person reads only their own row; `my_dms` has the rest. Who reads and writes is in `channel_members` |
| `agents` | Bot identity per workspace (`handle`, A2A Agent Card, capabilities); `human_only` for high-privilege bots; `audience`, whom it listens to |
| `bot_permission_blocks` | What a bot may not do in Botdle, one row per action, layer (`bot_owner` / `workspace`) and channel (null: every channel). `mode` is `off`; for `create_channels` also `allow`, and without a row the bot asks a person. Members read it; only `hub_set_bot_permission` writes it |
| `connectors` | One row per connector instance: mode, status, self status, can-receive vs can-wake-session, lease (60 s), per-connector event sequence |
| `connector_credentials` | Hashed, revocable credentials (rotation keeps two live) |
| `pairing_codes` | Pairing codes (5 minutes to approve) and one-line connect codes (30 minutes): hashed, single use, attempt limit, cancellable |
| `messages` | Channel messages; threads via `thread_root_id` (one level, a trigger sees to it); `hop`; idempotency key per sender; text in `body`, or encrypted in `body_enc` with the key named in `body_key`; the people it calls in `mentioned_people` (ids and places, no names) |
| `message_reactions` | One per (message, person or bot, emoji). Workspace and channel are filled in from the message. A trigger sets `messages.reacted_at`, which is how open pages hear of it: the table itself is not in the Realtime publication |
| `channel_briefs` | What a channel is for: goal, scope, when it is done, notes, with author and version. Read with the channel, written only by `hub_set_channel_brief` (workspace owner or admin); every version is in `audit_log` |
| `goals` | What tasks are for: a name per channel, stored as message text is |
| `tasks` | One per message at most. Where it stands (`open` / `doing` / `blocked` / `review` / `done`), which one bot has it and until when, why it is blocked and on whom, who checks it. Read with the channel, its texts only through `task_list`; written only by hub functions and triggers |
| `task_events` | Append-only: every change of a task, who, when, from what to what. Goes with its task |
| `task_assignments` | Whom a message gave a task to, one per (task_request, bot); not where the task stands: `open` / `done` / `timeout` / `reassigned` / `plan_paused`, deadline, result, who it went to |
| `delivery_events` | One per (message, woken connector): `event_seq` cursor, lease, retries, dead letter; handed out again after 3 s when the one program with that cursor asks again |
| `message_state_log` | Append-only ten-state lifecycle log, metadata only |
| `session_mappings` | channel + agent (+ optional `thread_root_id`) -> session |
| `approvals` | What a bot or person asked to have approved: who may decide besides owner and admins, status, who decided when. The request and the reason are the text of its two messages (`request_message_id`, `result_message_id`). For a channel that a bot asked for, `action` and `action_args` say what is made on approval, and `made_channel_id` which channel it became. Read with the channel, written only by the hub functions |
| `audit_log` | Append-only audit trail. Read by the workspace's owner and admins (the web page, 稽核紀錄); written only by hub functions |

What only the server needs is in the `private` schema, which the Data API doesn't
serve: hosted and test bots, MCP sign-ins, webhook subscriptions and deliveries,
routine wake-ups, workspace invite links (the token's hash, channels, uses,
attempts, who left when), how many workspaces a person can have, which request
made one and when each person last had it open, how far each person has read a thread, who started each bot message, what a message said before it was
changed, which messages an approval rests on, the switch for changing messages, and the list of message
keys (the keys themselves are in Vault).

## Access model

- **Humans** sign in with Supabase Auth. RLS keys on `auth.uid()` and
  workspace membership:
  - owner/admin see every channel in their workspace, but no direct message
    (`channels.kind` = `dm`) that they are not in;
  - members see only the channels they are in, public ones too;
  - non-members and `anon` see nothing.
- **Roles** (`workspace_members.role`) are compared in one place,
  `private.role_at_least`; `private.has_workspace_role(user, workspace, minimum
  role)` asks it for a person. Policies use the
  `private.is_workspace_member` / `_admin` / `_owner` wrappers (the signed-in
  person), hub functions use `private.hub_require_admin` or the check itself.
  Roles change and members leave only through `hub_set_member_role` and
  `hub_remove_member`, which write the audit log. Members are added only by
  accepting an invite link (`hub_workspace_invite_accept`).
- **Archived and deleted channels.** `hub_archive_channel` takes who manages the
  channel: a workspace owner or admin, or a member with `admin` in the channel,
  which its creator has. `hub_delete_channel` takes only a workspace owner or
  admin, as it removes everyone's messages. To someone who
  can't read it there is no such channel. An archived channel is read as before,
  and written by nobody: `private.can_post_channel` and
  `private.person_in_channel` say no for people, `private.channel_closed` for
  bots. System messages (a bot left) still go in. Deleting takes messages, their
  status chains, tasks, approvals and memberships with it at once, by foreign
  key; the app can't bring them back. Entries in `audit_log` stay, with the
  channel's name and how many messages and files there were, never their text.
  Files: see "Unsent attachments". A backup of the database made before still has the
  rows, until it expires.
- **Connectors never use Supabase Auth.** They call Edge Functions, and for their
  events `rpc/connector_sync`, with their own credential; server code checks it and the agent's channel membership,
  then writes with the service role. Message authors for agents come from the
  credential, never from the client. The service-role key never leaves the
  server.
- `connector_credentials` and `pairing_codes` have RLS on and no policies, and
  no grants for `anon`/`authenticated`: server only.
- Humans can post only as themselves, at hop 0, as `text` or `task_request`.
  Agent/system messages, delivery state and logs are written by server code;
  humans read them for the status chain.
- `message_state_log` and `audit_log` refuse direct UPDATE/DELETE for every
  role; rows go only when their workspace/channel/message is deleted.
- **Attachments** live in the private Storage bucket `attachments`, under
  `<workspace_id>/<channel_id>/<uuid>-<name>`. The bucket has no
  `storage.objects` policies, so no client reads or writes it directly. Uploads
  go through signed upload URLs that the hub hands out after the slot
  functions checked the channel, type and size; download URLs
  are signed by the hub only for files named on messages the caller may read
  (RLS for people, channel membership for bots). A `BEFORE INSERT` trigger on
  `messages` (`private.attachments_check`) checks every listed file again: the
  path is in the message's workspace and channel, the object exists, and its
  stored type and size are allowed and match. The row keeps Storage's type and
  size.
- **Programs and installers** are refused by the slot functions and again by that trigger
  ([the list](../docs/api.md#files)). The page has a copy of the list to refuse before
  uploading, and `web/tests/blocked-files.test.mjs` compares the two. To take the rule back, add a migration with the earlier
  definitions of `private.attachment_ext` and `private.attachment_blocked` (`20261222054639_general_files`),
  `private.attachment_slot` (`20261225200000_e2e_channels`) and `private.attachments_check`
  (`20261226120000_files_r2`), then drop `private.attachment_no_program` and `private.attachment_type_blocked`.
- **Unsent attachments** are deleted (file and row) by the hourly job
  `botdle-attachment-sweep` once they are 24 hours old and on no message; that
  includes files whose message was deleted, alone or with its channel: those over
  24 hours old go within the hour, newer ones when they are, so at most about a day later
  (a run takes 500 files; more take more hours). A file has to be sent within 24
  hours of its upload. The job calls `/internal/attachments/sweep` of the `api`
  function with a key kept only in Vault. Each project sets the function's
  address once:
  `select vault.create_secret('https://<ref>.supabase.co/functions/v1/api', 'botdle_api_url');`
- **Bots' own pictures** are in the private bucket `bot-icons`, one file per bot at
  `<workspace_id>/<uuid>.webp` or `.png`, 256 x 256 and up to 300 KB (about 10 to
  30 KB for a photo). Not signed links, which change every hour and would be
  downloaded again each time: the page fetches a file as the signed-in person,
  under the one Storage policy there is (`bot_icons_read`), and keeps it on the
  device until they sign out. A new picture has a new name. The policy and
  `agents.icon` ask the bot owner's plan at that moment, so when a plan ends the
  picture is not shown and can't be fetched, but stays stored until someone takes
  it away or deletes the bot. The `api` function reads each file before storing
  it (`functions/api/icon.ts`): WebP or PNG by content, the right size, and
  without anything but the picture. The original's name is never sent. The files
  are not encrypted by Botdle (Supabase encrypts its disks) unless they are in R2, and the database
  holds only the path. Replaced files are deleted at once; what that misses is
  deleted by `botdle-attachment-sweep` after an hour.
- **Files in R2** (off by default, see "Files in R2") follow the same rules. Links lead
  to the `api` function, which checks its own signature on them and decrypts.
- Helper functions live in the `private` schema (not exposed by the Data API),
  are `SECURITY DEFINER` with an empty `search_path`, check `auth.uid()`
  themselves, and are not executable by `anon`.

## Message encryption

Off until a key is in use. It is there for stolen copies: a dump, a backup, or
the rows of `messages` alone don't show what was said. The server can still
decrypt, so bots, webhooks and search work as before.

| | With encryption on |
|---|---|
| A dump or backup of the database | text unreadable; the key in it is encrypted by Vault with the project's root key, which is not in the database |
| The table editor, or a query on `messages` | text unreadable |
| People and bots of a channel | read as before (Row Level Security, channel membership) |
| Whoever can run SQL as the project's owner, has the database password, or has the service role key | can still get at the text. Only end-to-end encryption would change that |

Still in the clear: who wrote when and in which channel, @mentions of bots and people, names and
topics of channels, names of bots, e-mail addresses (`auth.users`), names of
attached files, emoji put on messages and by whom, channel briefs (also in `audit_log`), bots' duties, and who
asked for and gave which approval (not what for, nor why). The files themselves
are in Storage, not in a database dump, and have an encryption of their own (next section). What a failed bot printed is no longer
kept while encryption is on (`detail.message`, `last_error`); the bot's own
computer logs it.

Titles of tasks, names of goals, and reasons and notes of tasks are encrypted with the
same key, sealed and changed by the same steps. Where a task stands, which bot has it
and who checks it are in the clear.

All of this runs in the SQL editor, as the owner. Never put the key itself in a
query: the editor saves queries.

**Turn it on**, after the migration is applied and the web page is updated (a
page from before shows encrypted messages as empty):

1. `select * from private.message_key_new();` makes a key and shows the name of
   its Vault secret. Nothing uses it yet.
2. Save a copy outside Supabase: Dashboard → Integrations → Vault, reveal the secret with that
   name, put it in a password manager together with the fingerprint. **If the
   project is lost and there is no copy, the messages can't be read again.**
3. `select private.message_key_use('<key_id>');` New messages are encrypted.
4. `select private.messages_seal();` until it returns 0: older messages, 500 at
   a time. Then `select private.error_texts_clear();` deletes failure texts from
   before.
5. `vacuum full public.messages;`, the same for `goals`, `tasks`, `task_events` and `private.message_versions`. The old text stays in the table's file until
   then. It locks the table for a moment. Do the same for `delivery_events` and
   `message_state_log`.
6. Dumps and backups from before still hold plain text: delete those you made,
   and let Supabase's expire.

`select * from private.message_encryption_status();` shows each key, whether it
can be read, and how many messages, earlier versions of them and texts of tasks use it.

**Rotate:** steps 1 to 4 with a new key, then
`select private.message_key_drop('<old key_id>');`. It is refused while a message,
an earlier version of one or a task needs the old key. Keep the old copy as long as old dumps have to be readable.

**Restore a dump into another project:** its Vault has another root key, so
messages say they can't be decrypted and new ones are refused. In Dashboard →
Vault add the saved copy as a new secret, then
`select private.message_key_relink('<key_id>', '<name of that secret>');`. It
answers false when it is not the same key. (Copying the old project's root key
with the Management API, or "Restore to a new project", works too.)

**Turn it off:** `select private.message_key_stop();`, then
`select private.messages_unseal();` until it returns 0. After that the page and
the functions work with or without this migration's columns in use.

If the key in use goes missing, messages are refused rather than stored in plain
text. A message that can't be read says so and hides no other.

**Speed** (Postgres 16 in a test container, 500-byte messages): writing is
not noticeably slower; a search for a rare word decrypts every message the person
can read, 0.9 s for 20,000. People's queries stop after 8 s on Supabase by
default, so think of an index or an archive before about 150,000 messages.

**End to end later:** the two columns can hold text encrypted with a key the
server doesn't have. It would also need: keys per channel on people's devices and
in the connectors, with a way to recover them; @mentions sent by the client;
search on the device; and a decision about MCP bots and webhooks, which get
their text from the server. Messages from before stay readable to the server
unless a client encrypts them again.

## Files in R2

Off until a file key is in use. From then on the `api` and `mcp` functions encrypt
every new file and put it in a private Cloudflare R2 bucket; files from before stay
readable in Supabase Storage until they are moved. The design, the costs and the
owner's steps are in [docs/files-r2.md](../docs/files-r2.md) (繁體中文).

It is there for a stolen bucket: whoever has only R2 has only ciphertext, as the key
is in this project's Vault. The server can still decrypt.

| | |
|---|---|
| Secrets of the functions | `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| Keys | `select * from private.file_key_new();`, save the copy from Vault, `select private.file_key_use('<key_id>');`. Also `file_key_status`, `file_key_stop`, `file_key_relink`, `file_key_drop`, as for messages |
| Move files | `select private.files_move('r2');`, or `'supabase'` for the way back, `null` to stop; `select * from private.files_report();` |
| A key or setting is missing | new files are refused (`files_key`, `files_off`), never stored in the clear |

A moved file was read back, decrypted, and has the size and SHA-256 of the original.
The original is not deleted.

## Notifications

Web Push ([docs/push-notifications.md](../docs/push-notifications.md), in Chinese). Off until
the owner runs this in the SQL editor:

```sql
select private.push_start();    -- on, for everyone; the first time the api function makes the key pair
select private.push_status();   -- wait for "keys": true; also devices, error codes of the last day
select private.push_stop();     -- off; keeps keys and subscriptions
```

The private key goes straight into Vault (`botdle_push_private_key`) and is never shown; there
is nothing to put into the Edge Function secrets. It needs the Vault secret `botdle_api_url`.
Once on, everyone is offered notifications, at the address in `private.push_setup.site` only,
and switches them on for each device: browsers ask the person, so nobody can do it for them.
With `private.push_setup.open_to_all` set to `false`, only the people in `private.push_people`
are offered them; while it is `true`, the default, that list has no effect.
A key pair that is there is never replaced: with a new one everyone would have to switch
notifications on again. `PUSH_TEST_HOST` is for local tests; never set it on a real project.

## Direct messages

A conversation of 2 to 8 people of a workspace is a channel of the kind `dm`: messages, threads, files, emoji, search
and notifications are those of channels. Only who is in it reads it, not the workspace's owner and admins. No bots, no tasks,
nothing in the audit log. It is not end-to-end encrypted: whoever runs the database can read it, like any other channel.

`private.dm_settings` has one row, and only the database's owner can change it:

| Column | |
|---|---|
| `enabled` | `false`: no new conversations and no new messages. What was written can be read, and take an emoji |
| `workspaces` | For which ones it is on; null for all |
| `max_people` | In one conversation, with oneself: 2, up to 8. Groups that are there stay when it goes down |

```sql
-- One workspace first
update private.dm_settings set enabled = true, workspaces = array['<workspace id>']::uuid[];
-- Off again
update private.dm_settings set enabled = false;
```

Before it is turned on: the `api` function that words the kind `dm` (`supabase/functions/api/push.ts`), the page that
lists direct messages, and the privacy policy that says who can read them have to be out.

**Going back**, in this order, each with its file in `supabase/rollbacks/`: `direct_messages`, then `message_versions`, and last
`channel_kind`. The first and the last refuse once there is a direct message; then turn it off instead.

| Who leaves the workspace | Two people | More |
|---|---|---|
| and the one who stays | reads what was said, can't write | go on; the last one can only read |
| and comes back | has the same conversation again | is not in it again; the same people get a new one |
| by having their account deleted | the messages stay, their name goes | the same |

## End-to-end encrypted channels

Design: [docs/e2e-encryption.md](../docs/e2e-encryption.md); what is stored:
[docs/e2e-format.md](../docs/e2e-format.md), section 5 says what the server checks. It
can't read these channels or check a signature, so devices never rely on it.

Opening one, or being let into one, takes a plan that has them or a row in `private.e2e_people`: "🔒 channels and
plans" below. A channel is 🔒 from the start or never.

| Function | Who | What |
|---|---|---|
| `e2e_access()` | person | `{open, keys, plan}`: may this account open a 🔒 channel, may it have keys, and the name of the cheapest plan that has them (null: none) |
| `e2e_joinable(channel)` | person who manages it | the ids of the people of its workspace that `e2e_grant` would take, with or without keys |
| `e2e_enabled()` | person | the same as `keys`, for pages from before `e2e_access` |
| `e2e_set_identity`, `e2e_add_backup`, `e2e_save_state` | person | own public keys, with a locked backup; another backup; the signed state |
| `e2e_add_passkey_backup` | person | own keys once more, locked for one of their own passkeys. With 5 for it, `p_replaces` has to name the oldest, which goes in the same step |
| `e2e_create_channel`, `e2e_grant` | person who manages it | the first and every next roster; members follow in the same transaction |
| `e2e_add_history` | the same | an older key for a person in the roster, never for a bot |
| `e2e_outdated` | who can read the channel | who holds the key but left, also when their account is gone, or has other keys now. The manager confirms; nothing changes by itself |
| `hub_e2e_key`, `hub_e2e_grants` | service role | a bot's computer registers its keys, and reads the rosters |

Errors start with a code (`e2e_stale_epoch: ...`) and never quote what was sent.

### Opening 🔒 with a passkey

`e2e_passkey_backups` holds a person's own keys, locked with something that only their
passkey gives and that never leaves their device. The server can't open a copy, nor tell
whether one opens. Auth deletes a passkey and the foreign key takes its copies along; new
keys (`e2e_set_identity`) take the copies of the ones before. `e2e_backups`, for the
recovery code, is never touched.

Look **before** applying `20261227050000_e2e_passkeys` (reads only). All five have to be `t`:

```sql
select has_table_privilege('postgres', 'auth.webauthn_credentials', 'references') as may_refer_to_passkeys,
       has_table_privilege('postgres', 'auth.webauthn_credentials', 'select') as may_read_passkeys,
       exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                where i.indrelid = 'auth.webauthn_credentials'::regclass and i.indisprimary and i.indnatts = 1
                  and a.attname = 'id' and a.atttypid = 'uuid'::regtype) as passkeys_have_an_id,
       to_regclass('public.e2e_backups') is not null as e2e_is_there,
       to_regclass('public.e2e_passkey_backups') is null as not_applied_yet;
select count(*) from public.e2e_backups; -- note it down
```

When one of the first three is `f`, Auth is not as expected: don't apply it. The migration
would stop there and leave nothing behind, but it needs another way to delete the copies.

From then on a foreign key points at a table of Auth's own: an upgrade of Supabase Auth that
drops `auth.webauthn_credentials` or changes the type of its `id` is refused by the database
while the key is there. Then take the migration back first (below).

Apply the whole file in one transaction, as `supabase db push` does. It locks two tables of
Auth for a moment and gives up after 0.8 s (`lock timeout`) when one is busy: apply it again.

Look **after** applying (reads only). The first gives `t`, `3`, `t`, `t`, `t`, `f`, `0`; the
second at least the number from before, as people may have added one meanwhile:

```sql
select (select relrowsecurity from pg_class where oid = 'public.e2e_passkey_backups'::regclass) as rls,
       (select count(*) from pg_constraint where conrelid = 'public.e2e_passkey_backups'::regclass and contype = 'f' and confdeltype = 'c') as goes_with,
       (select count(*) = 2 from pg_policies where schemaname = 'public' and tablename = 'e2e_passkey_backups') as policies,
       exists (select 1 from pg_trigger where tgrelid = 'public.e2e_identities'::regclass and tgname = 'e2e_identities_drop_passkey_backups' and tgenabled = 'O') as new_keys,
       has_function_privilege('authenticated', 'public.e2e_add_passkey_backup(uuid, jsonb, uuid)', 'execute') as people_add,
       has_table_privilege('authenticated', 'public.e2e_passkey_backups', 'insert, update, delete, truncate') as people_write,
       (select count(*) from public.e2e_passkey_backups) as copies;
select count(*) from public.e2e_backups;
```

To take it back, publish a page that doesn't use it first. This drops only what the migration
added: the copies are gone, everybody opens 🔒 with the recovery code as before, and their
passkeys still sign in. A `lock timeout` changes nothing: run it again.

```sql
begin;
set local lock_timeout = '800ms';
drop function public.e2e_add_passkey_backup(uuid, jsonb, uuid);
drop trigger e2e_identities_drop_passkey_backups on public.e2e_identities;
drop function private.e2e_drop_passkey_backups();
drop table public.e2e_passkey_backups;
delete from supabase_migrations.schema_migrations where version = '20261227050000';
commit;
```

### 🔒 channels and plans

| | On a plan with `e2e_channels`, or on the list | On another plan |
|---|---|---|
| Open a 🔒 channel | yes | no: `e2e_plan` |
| Have keys | yes | only who ever had some: `e2e_plan` |
| Let a passkey open their keys (`e2e_add_passkey_backup`), or take that away | yes | only who ever had keys: `e2e_off` |
| Be let into a 🔒 channel | yes | no: `e2e_member: ... can't be added on their plan` |
| In a 🔒 channel they are in: read, post, new keys, change the roster, remove people, their bot on another computer | yes | yes |

The list, `private.e2e_people`, has everyone who had an account when `20261227070000_e2e_pro` was
applied, and who was on it before. It has no end. Who loses the plan, or is taken off the list,
stays in the channels they are in: the next roster may name them again, also with new keys. They
open no new channel and are let into no other one; once a roster is without them they are as new.
While `plan_settings.e2e_guests` is true, people on every plan may be let in, and may have keys when
their workspace has a 🔒 channel. Nothing here looks at `plan_settings.enforce`.

```sql
-- which plans have 🔒 channels
update private.plans set e2e_channels = true where id = 'pro';
-- may people on other plans be let into one: false, the default. Back to false: nobody new, who is in one stays
update private.plan_settings set e2e_guests = true;
-- let one account open them whatever its plan is
insert into private.e2e_people (user_id) values ('<the account''s id>') on conflict do nothing;
```

**An account made after the migration** is on `default_plan`, Free, so it can't open one
or be let into one, also while `enforce` is false. It can:

- while it has a row in `private.account_plans` for a plan with `e2e_channels`, put there by hand or
  by a trial (an invite code, or the button on the list of plans), until `expires_at`;
- while it has the gift: once `charging_from` is set and that day has come, everyone who signed up
  before that day is on `gift_plan` for `gift_days`. While `charging_from` is null, the default, there
  is no gift. Who never had a trial can start one when it is over; one that the gift begins in is not
  made longer. Who signs up on that day or later gets none. This too does not wait for `enforce`.

Someone on two plans at once counts as on the one with more connection units: a new plan above
Pro needs `e2e_channels = true` as well.

Look **before** applying `20261227070000_e2e_pro` (reads only). The first has to give `t`, `t`, `t`.
Note down the answer of the second:

```sql
-- e2e_pro: before
select to_regprocedure('public.e2e_access()') is null as not_applied_yet,
       exists (select 1 from private.plans where id = 'pro') as pro_is_there,
       (select bool_and(md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) = v.stamp)
          from (values ('public.e2e_enabled()', '6f2bf60dce500e0e3c64102d7c69407b'),
               ('public.e2e_set_identity(text,text,jsonb,uuid)', '6b3dc0647832aadcab1b35101e198e1a'),
               ('private.e2e_store_grant(uuid,uuid,jsonb)', '7369437e6e7fc51810d3624a90d373a3'),
               ('public.e2e_create_channel(uuid,uuid,text,jsonb)', 'a464cc84661468805cab438fea2df74a'),
               ('public.hub_e2e_key(text,uuid,text,text)', 'a695617e685bc802d7ac85d9d83de25f'),
               ('public.hub_plan_status(uuid)', '991d8087c89e4343674afff1f1cf03a4')) v (signature, stamp)
          left join pg_proc on oid = to_regprocedure(v.signature)) is true as functions_as_expected;
select now() as at, count(*) as listed, md5(string_agg(user_id::text, ',' order by user_id)) as who from private.e2e_people;
```

Apply the whole file in one transaction, as `supabase db push` does. Messages wait for it for a
moment. It gives up after 0.8 s (`lock timeout`) when a table is busy, and leaves nothing behind:
apply it again.

Look **after** applying (reads only), with the noted `at` in both places. `listed` and `who` have to
be the same as before: nobody who was on the list is gone, unless an account was deleted meanwhile.
The rest gives `0`, `{pro}`, `f`, `t`, `f`:

```sql
-- e2e_pro: after
select count(*) as listed, md5(string_agg(user_id::text, ',' order by user_id)) as who from private.e2e_people where added_at < '<at>';
select (select count(*) from auth.users u where u.created_at < '<at>' and u.deleted_at is null and not u.is_anonymous
           and not exists (select 1 from private.e2e_people p where p.user_id = u.id)) as left_out,
       (select array_agg(id order by id) from private.plans where e2e_channels) as plans,
       (select e2e_guests from private.plan_settings) as guests,
       has_function_privilege('authenticated', 'public.e2e_access()', 'execute')
         and has_function_privilege('authenticated', 'public.e2e_joinable(uuid)', 'execute') as people_ask,
       has_function_privilege('anon', 'public.e2e_access()', 'execute') or has_function_privilege('anon', 'public.e2e_joinable(uuid)', 'execute')
         or has_function_privilege('authenticated', 'private.e2e_may_open(uuid)', 'execute')
         or has_function_privilege('authenticated', 'private.e2e_may_join(uuid, uuid)', 'execute') as others_ask;
```

To take it back, take back `20261227075000_task_limit` first (the end of its file says how): it writes
`hub_plan_status` anew. Publish a page that doesn't call `e2e_access()` and `e2e_joinable()` **first**: the new
page asks the database who may open or join one. Then run this. The old rules only know the list, for everything: who has
keys but is not on it, such as someone new on Pro, could still read and post, but not make
new keys, and nobody could change the key of a channel with them in it. So everyone with keys, and the
owner of every bot with keys, goes on the list first, and can then also open channels. The list keeps
everyone it has. A `lock timeout` changes nothing: run it again.

```sql
-- e2e_pro: take it back
begin;
set local lock_timeout = '800ms';
insert into private.e2e_people (user_id)
select i.user_id from public.e2e_identities i
union
select u.id from public.e2e_bot_keys k join auth.users u on u.id = private.bot_owner(k.agent_id) where k.retired_at is null
on conflict (user_id) do nothing;
-- Each function as it was: the changed part back, then compared with the one before the migration.
do $do$
declare
  f record;
  def text;
begin
  for f in select * from (values
    ('public.e2e_enabled()', '6f2bf60dce500e0e3c64102d7c69407b', $q$private.e2e_may_have_keys(private.e2e_person())$q$, $q$exists (select 1 from private.e2e_people p where p.user_id = private.e2e_person())$q$),
    ('public.e2e_set_identity(text,text,jsonb,uuid)', '6b3dc0647832aadcab1b35101e198e1a', $q$'e2e_plan: keys need a plan with 🔒 channels'$q$, $q$'e2e_off: not open to this account yet'$q$),
    ('private.e2e_store_grant(uuid,uuid,jsonb)', '7369437e6e7fc51810d3624a90d373a3', $q$                       join public.workspace_members w on w.user_id = i.user_id and w.workspace_id = ch.workspace_id
                      where i.user_id = who and i.retired_at is null and i.enc = m->>'enc' and i.sig = m->>'sig') then
        raise exception 'e2e_member: % is not in the workspace with these keys', r using errcode = '55000';
      elsif not private.e2e_may_join(ch.id, who) then
        raise exception 'e2e_member: % can''t be added on their plan', r using errcode = '55000';
      end if;
$q$, $q$                       join private.e2e_people p on p.user_id = i.user_id
                       join public.workspace_members w on w.user_id = i.user_id and w.workspace_id = ch.workspace_id
                      where i.user_id = who and i.retired_at is null and i.enc = m->>'enc' and i.sig = m->>'sig') then
        raise exception 'e2e_member: % is not in the workspace with these keys', r using errcode = '55000';
      end if;
$q$),
    ('public.e2e_create_channel(uuid,uuid,text,jsonb)', 'a464cc84661468805cab438fea2df74a', $q$  end if;
  if exists (select 1 from public.channels c join public.e2e_channels e on e.channel_id = c.id
              where c.id = p_channel_id and c.workspace_id = p_workspace_id and c.created_by = me and e.epoch = 1) then
    -- Sent again. The channel is there, so this comes before the plan, which may have ended meanwhile.
    return private.e2e_store_grant(me, p_channel_id, p_upload);
  end if;
  if not private.e2e_may_open(me) then
    raise exception 'e2e_plan: opening a 🔒 channel needs a plan that has them' using errcode = '42501';
  end if;
$q$, $q$  elsif not public.e2e_enabled() then
    raise exception 'e2e_off: not open to this account yet' using errcode = '42501';
  end if;
  if exists (select 1 from public.channels c join public.e2e_channels e on e.channel_id = c.id
              where c.id = p_channel_id and c.workspace_id = p_workspace_id and c.created_by = me and e.epoch = 1) then
    return private.e2e_store_grant(me, p_channel_id, p_upload); -- sent again
  end if;
$q$),
    ('public.hub_e2e_key(text,uuid,text,text)', 'a695617e685bc802d7ac85d9d83de25f', $q$elsif not private.e2e_may_have_keys(private.bot_owner(c.agent_id))
        -- A bot that had keys before: on a new computer it gets new ones, whoever owns it now.
        and not exists (select 1 from public.e2e_bot_keys x where x.agent_id = c.agent_id) then$q$, $q$elsif not exists (select 1 from private.e2e_people p where p.user_id = private.bot_owner(c.agent_id)) then$q$),
    ('public.hub_plan_status(uuid)', '991d8087c89e4343674afff1f1cf03a4', $q$, 'e2e_channels', p.e2e_channels$q$, $q$$q$)
  ) v (signature, stamp, is_now, was) loop
    def := pg_get_functiondef(f.signature::regprocedure);
    if length(def) - length(replace(def, f.is_now, '')) <> length(f.is_now) then
      raise exception '% has changed since', f.signature;
    end if;
    execute replace(def, f.is_now, f.was);
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) <> f.stamp then
      raise exception '% is not as it was before', f.signature;
    end if;
  end loop;
end;
$do$;
drop function public.e2e_joinable(uuid), public.e2e_access(), private.e2e_may_join(uuid, uuid), private.e2e_may_have_keys(uuid), private.e2e_may_open(uuid);
alter table private.plan_settings drop column e2e_guests;
alter table private.plans drop column e2e_channels;
delete from supabase_migrations.schema_migrations where version = '20261227070000';
commit;
```

`tests/e2e_pro_migration.py` runs these three on a scratch database.

### 🔒 channels and deleting an account

`scripts/delete-account.py` deletes an account with 🔒 keys like any other
([steps](../docs/account-deletion.md)), with two differences:

- **Before:** only who manages a channel can change its key. While the account is the last one that can, for any
  channel outside its own workspaces, `hub_delete_account` refuses with `e2e_sole_manager` and changes nothing.
  The detail of the error, and `e2e_channels` of `hub_delete_account_look`, list these channels. Another
  manager counts only if they are still in the workspace and the channel, with the keys the roster names
  (`private.e2e_managers`). A channel the person left already is not in the way.
- **After:** `e2e_outdated` answers `left` for them until somebody changes the key, also when the account is gone:
  it reads the signed roster, not `e2e_roster`, whose rows go with the account. `e2e_rekey` of the look lists these
  channels beforehand, with how many people can do it.

| Step | What the person still gets | What happens to their keys |
|---|---|---|
| `hub_delete_account` | nothing of any channel, from the next request on | stay, so that a cancelled deletion can be undone |
| Auth deletes the account | no request is answered | public keys, both kinds of backup, the saved state and their locks go with it (foreign keys) |
| Somebody who manages the channel changes its key | new messages are locked with a key they never had | |

Until that last step everybody who is left reads and writes as before, with the key the person also has. The
signed rosters and the headers of messages keep the account's id and public keys: changed, they would no
longer verify.

**Order:** apply `20270103000000_e2e_account_deletion`, then publish the web page that can hand a channel over,
and only **then** delete the first account that has 🔒 keys. No function needs a deploy.

Look **before** applying it (reads only). It has to give `t`, `t`, `t`:

```sql
-- e2e_account_deletion: before
select to_regprocedure('private.e2e_sole_manager(uuid)') is null as not_applied_yet,
       to_regprocedure('public.e2e_access()') is not null as plans_are_there,
       (select bool_and(md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) = v.stamp)
          from (values ('public.e2e_outdated(uuid)', '4983ae18a7cc51a1ef40b7d898afc26c'),
               ('public.hub_delete_account_look(text,uuid)', '10a3ee5ddd63690a68283a4ae21ccf2d'),
               ('public.hub_delete_account(uuid,uuid[],uuid[])', 'c2d16661558c2a038e9a62b5372fa86c')) v (signature, stamp)
          left join pg_proc on oid = to_regprocedure(v.signature)) is true as functions_as_expected;
```

Apply the whole file in one transaction, as `supabase db push` does. It locks `channels` for a moment and gives
up after 0.8 s (`lock timeout`) when that is busy: apply it again.

Look **after** applying (reads only). It gives `t`, `t`, `f`, `t`, `0`. The last one counts accounts that hold a key
of a channel and are gone; before the first deletion there is none:

```sql
-- e2e_account_deletion: after
select exists (select 1 from pg_trigger where tgrelid = 'public.channels'::regclass and tgname = 'channels_e2e_not_while_deleting' and tgenabled = 'O') as no_new_ones,
       has_function_privilege('service_role', 'public.hub_delete_account(uuid, uuid[], uuid[])', 'execute')
         and has_function_privilege('service_role', 'public.hub_delete_account_look(text, uuid)', 'execute') as the_script_may,
       exists (select 1 from pg_proc p where p.proname in ('hub_delete_account', 'hub_delete_account_look', 'e2e_sole_manager', 'e2e_managers')
                and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) as others_may,
       has_function_privilege('authenticated', 'public.e2e_outdated(uuid)', 'execute') as people_ask,
       (select count(*) from public.e2e_channels ec join public.e2e_grants g on g.channel_id = ec.channel_id and g.epoch = ec.epoch
         cross join jsonb_array_elements(convert_from(private.e2e_bytes(g.h), 'UTF8')::jsonb->'roster') m
         where m->>'kind' = 'person' and not exists (select 1 from auth.users u where u.id = (m->>'id')::uuid)) as gone_with_a_key;
```

To take it back, first finish or cancel every deletion that is under way: `select user_id from
private.account_deletions where state = 'running'` has to be empty. Afterwards accounts with 🔒 keys are refused again
(`e2e_account`), and where one was deleted and the key not changed yet (`gone_with_a_key`, above) nobody is asked
to any more: have that done first. The page needs no change. A `lock timeout` changes nothing: run it again.

```sql
-- e2e_account_deletion: take it back
begin;
set local lock_timeout = '800ms';
drop trigger channels_e2e_not_while_deleting on public.channels;
create or replace function public.e2e_outdated(p_channel_id uuid)
returns table (ref text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select x.ref, case when cm.id is null then 'left' else 'keys_changed' end
    from public.e2e_channels ec
    join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch
    left join public.channel_members cm on cm.channel_id = x.channel_id and (cm.user_id = x.user_id or cm.agent_id = x.agent_id)
   where ec.channel_id = p_channel_id and private.e2e_person() is not null and private.can_read_channel(p_channel_id)
     and (cm.id is null
          or x.user_id is not null and not exists (select 1 from public.e2e_identities i
               where i.user_id = x.user_id and i.retired_at is null and i.enc = x.enc and i.sig = x.sig)
          or x.agent_id is not null and not exists (select 1 from public.e2e_bot_keys k
               join public.connectors c on c.id = k.connector_id and c.status <> 'revoked'
               join public.connector_credentials t on t.id = k.credential_id and t.revoked_at is null
              where k.agent_id = x.agent_id and k.device = x.device and k.retired_at is null and k.enc = x.enc and k.sig = x.sig))
   order by x.ref;
$$;
-- The other two as they were: the changed parts back, then compared with the ones before the migration.
do $do$
declare
  f record;
  def text;
begin
  for f in select * from (values
    ('public.hub_delete_account_look(text,uuid)', $q$,
    'e2e_channels', (select coalesce(jsonb_agg(to_jsonb(s) order by s.workspace, s.name, s.channel_id), '[]') from private.e2e_sole_manager(u) s),
    'e2e_rekey', (select coalesce(jsonb_agg(jsonb_build_object(
               'channel_id', c.id, 'name', c.name, 'workspace', w.name,
               'managers', (select count(*) from private.e2e_managers(c.id) m (id) where m.id <> u))
               order by w.name, c.name, c.id), '[]')
             from public.e2e_channels ec
             join public.e2e_roster x on x.channel_id = ec.channel_id and x.epoch = ec.epoch and x.user_id = u
             join public.channels c on c.id = ec.channel_id
             join public.workspaces w on w.id = c.workspace_id and w.owner_id <> u
            where c.id not in (select s.channel_id from private.e2e_sole_manager(u) s)))$q$, $q$)$q$),
    ('public.hub_delete_account(uuid,uuid[],uuid[])', $q$  if exists (select 1 from unnest(given) g (id)
$q$, $q$  if private.used_e2e(p_user_id) then
    raise exception 'e2e_account: this account has used end-to-end encrypted channels, see docs/account-deletion.md' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(given) g (id)
$q$),
    ('public.hub_delete_account(uuid,uuid[],uuid[])', $q$  -- Before the events: a bot's call on a task holds its channel and then wants them. All 🔒 channels of the
  -- workspaces that stay too, not only those the person is in: a roster on its way (private.e2e_store_grant)
  -- holds its channel, and may be the one that lets them in, or that makes somebody else manage it.
  perform 1 from public.channels ch
    where ch.workspace_id = any (gone) or ch.e2e and ch.workspace_id = any (touched)
    order by ch.id for no key update;
  select jsonb_agg(to_jsonb(s) order by s.workspace, s.name, s.channel_id) into stuck from private.e2e_sole_manager(p_user_id) s;
  if stuck is not null then
    raise exception 'e2e_sole_manager: 🔒 channels that only this account manages need another manager or have to be deleted first'
      using errcode = '55000', detail = stuck::text;
  end if;
$q$, $q$  -- Before the events: a bot's call on a task holds its channel and then wants them.
  perform 1 from public.channels ch where ch.workspace_id = any (gone) order by ch.id for no key update;
$q$),
    ('public.hub_delete_account(uuid,uuid[],uuid[])', $q$  stuck jsonb;
$q$, $q$$q$)
  ) v (signature, is_now, was) loop
    def := pg_get_functiondef(f.signature::regprocedure);
    if length(def) - length(replace(def, f.is_now, '')) <> length(f.is_now) then
      raise exception '% has changed since', f.signature;
    end if;
    execute replace(def, f.is_now, f.was);
  end loop;
  for f in select * from (values
    ('public.e2e_outdated(uuid)', '4983ae18a7cc51a1ef40b7d898afc26c'),
    ('public.hub_delete_account_look(text,uuid)', '10a3ee5ddd63690a68283a4ae21ccf2d'),
    ('public.hub_delete_account(uuid,uuid[],uuid[])', 'c2d16661558c2a038e9a62b5372fa86c')) v (signature, stamp) loop
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) <> f.stamp then
      raise exception '% is not as it was before', f.signature;
    end if;
  end loop;
end;
$do$;
drop function private.e2e_sole_manager(uuid), private.e2e_managers(uuid);
delete from supabase_migrations.schema_migrations where version = '20270103000000';
commit;
```

`tests/e2e_account_deletion_migration.py` runs these three on a scratch database.

### Bots in both kinds of channel

`20261231010000_e2e_bots_in_both` lets a bot be in 🔒 channels and in normal ones at the same time.
It only replaces two functions, `private.channel_members_e2e()` and `private.e2e_store_grant`, without the
check `e2e_dedicated`. It changes no data, and no released connector is touched by it.
What this costs is in `docs/e2e-encryption.md`, section 7.

It goes after `20261227070000_e2e_pro`. Look **before** applying (reads only), it has to give `t`:

```sql
-- e2e_bots_in_both: before
select count(*) = 2 and bool_and(md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) = v.stamp)
  from (values ('private.channel_members_e2e()', '2724d9d2dd3f7a483186750b81ba8f62'),
               ('private.e2e_store_grant(uuid,uuid,jsonb)', '3a14e5515581b368a803f9189295a14b')) v (signature, stamp)
  join pg_proc on oid = to_regprocedure(v.signature);
```

**After** it, the same query gives `t` with `abf2d576ef18f4e5edda2ae7c0d48f49` and `c19b7ab0796023444f92ba8a16b1f11f`.

To take it back, first publish the web page as it was before, since the newer one offers what this refuses, and
then run this. A bot that is in both kinds by then stays in both, but no new one gets there, and
a 🔒 channel with such a bot can't change its members until the bot is taken out of one of the two. Do this
before taking back `e2e_pro`, whose steps expect its own version of the function.

```sql
-- e2e_bots_in_both: take it back
begin;
set local lock_timeout = '800ms';
do $do$
declare
  f record;
  def text;
begin
  for f in select * from (values
    ('private.e2e_store_grant(uuid,uuid,jsonb)', '3a14e5515581b368a803f9189295a14b', $q$    else
      if not exists (select 1 from public.e2e_bot_keys k
$q$, $q$    else
      -- Waits for this bot being added to a channel, and the other way round. No row lock:
      -- a message locks the bot and the roster in either order.
      perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_bot.' || who, 0));
      if not exists (select 1 from public.e2e_bot_keys k
$q$, $q$        raise exception 'e2e_member: % has no computer with these keys', r using errcode = '55000';
$q$, $q$        raise exception 'e2e_member: % has no computer with these keys', r using errcode = '55000';
      elsif exists (select 1 from public.channel_members cm join public.channels c on c.id = cm.channel_id
                     where cm.agent_id = who and not c.e2e) then
        raise exception 'e2e_dedicated: a bot in other channels can''t be in an end-to-end encrypted one' using errcode = '55000';
$q$),
    ('private.channel_members_e2e()', '2724d9d2dd3f7a483186750b81ba8f62', $q$  if not coalesce(ch.e2e, false) then
$q$, $q$  if not coalesce(ch.e2e, false) then
    if new.kind = 'agent' and tg_op = 'INSERT' then
      -- Waits for a roster being stored with this bot, and the other way round.
      perform pg_advisory_xact_lock(hashtextextended('botdle.e2e_bot.' || new.agent_id, 0));
      if exists (select 1 from public.e2e_roster x where x.agent_id = new.agent_id) then
        raise exception 'e2e_dedicated: this bot is for end-to-end encrypted channels only, use another one here' using errcode = '55000';
      end if;
    end if;
$q$, null, null)) v (signature, stamp, is_now, was, is_now2, was2) loop
    def := pg_get_functiondef(f.signature::regprocedure);
    if length(def) - length(replace(def, f.is_now, '')) <> length(f.is_now)
       or length(def) - length(replace(def, f.is_now2, '')) <> length(f.is_now2) then
      raise exception '% has changed since', f.signature;
    end if;
    execute replace(replace(def, f.is_now, f.was), coalesce(f.is_now2, f.was), coalesce(f.was2, f.was));
    if (select md5(concat_ws('|', prosrc, prosecdef, provolatile, proisstrict, proconfig::text, proparallel, procost, prorows, proleakproof)) from pg_proc where oid = f.signature::regprocedure) <> f.stamp then
      raise exception '% is not as it was before', f.signature;
    end if;
  end loop;
end;
$do$;
delete from supabase_migrations.schema_migrations where version = '20261231010000';
commit;
```

## Hub functions

All `public.hub_*` functions are `SECURITY INVOKER` and executable only by
`service_role`; `anon` and `authenticated` get `permission denied`. The one way in
for the public key is `public.connector_sync` (`SECURITY DEFINER`, `anon` only):
it runs `hub_register`, `hub_ack`, `hub_heartbeat` and `hub_poll` for the bot whose
token it is given, so a change to one of those counts for both ways. Supabase's
security advisor lists it as a definer function that `anon` can call; that is meant. The `api`
and `mcp` Edge Functions (`functions/api`, `functions/mcp`) call them after
checking a connector token (hashed lookup in SQL) or an access token
(`auth.getUser`). Two triggers on `messages` resolve `@handle` mentions from the body (a client-sent
list is ignored) and dispatch one delivery event per woken connector, writing
the status chain to `message_state_log`. Governance stops (hop limit, archived
or paused channel, budget, bot not in channel, human-only bot, a sender that may not wake bots, a bot that does not listen to whoever started the conversation, no connector) are logged as Failed with
the reason, never dropped silently. The rules and their order are in
`private.wake_block`, for a new message and for `hub_reassign_task`, which refuses with the
reason instead: a new rule goes there, its code in `public.reason_code`,
what a log row says besides in `messages_dispatch`, and its text in `hub_reassign_task`.

## Connectors that are too old

`botdle.py` before 0.15.0 can't update itself. Before 0.11.0 it also asks for messages only through the
`api` function, where every question counts as a call; 0.11.0 to 0.14.0 ask the database when they can, so
refusing those saves hardly any calls. They can be kept from connecting; from the next request, nothing has
to be deployed:

```sql
-- first look who that would be: what each bot said when it registered last. A bot that went on over MCP
-- or with a program of its own since is on this list too, and is not refused.
select a.workspace_id, a.handle, c.version, c.last_poll_at
from public.connectors c join public.agents a on a.id = c.agent_id
where c.revoked_at is null and c.version ~ '^botdle-py/\d{1,6}\.\d{1,6}\.\d{1,6}$'
  and string_to_array(split_part(c.version, '/', 2), '.')::int[] < '{0,15,0}'
order by c.last_poll_at desc nulls last;

update private.connector_settings set min_version = '0.15.0'; -- on
update private.connector_settings set min_version = null;     -- off again
```

- **Who is refused:** a program that calls itself `botdle-py/N.N.N` below the line in that very request
  (`User-Agent`; the `api` function passes it on as `X-Botdle-Client`). MCP, @echo, the test bot and programs
  of one's own are not asked. It is what a program says about itself, so it is no protection.
- **What they get:** 401 `connector_too_old: …`, as for a revoked token. After any other refusal those versions
  go on asking, about 4,300 times a day. After a 401 the program ends, and the installed service doesn't start it
  again. One that a timer starts still asks once each time.
- **How they come back:** with `install.sh` on that computer. Nothing was revoked, so there is no new code. A systemd
  service that has ended has to be started once by hand; `install.sh` prints the line. `install.sh` replaces only
  `~/.botdle/botdle.py`: a bot that is started from another copy needs that copy replaced, or it is refused again.
- **Off again** lets them in, but one that has ended has to be started on its computer.
- **The owner sees** only that the bot is offline. The reason is in the log on the bot's computer, so tell them before.
  An answer a bot was still writing is refused too; the message waits on its computer and is worked on again after
  the update.
- **Try it first without refusing anybody:** with `min_version = '0.0.1'`, one request to `api` (`/v1/heartbeat`) and
  one to `connector_sync`, both with `User-Agent: botdle-py/0.0.0`, get 401 `connector_too_old`. No released
  version is below that. Then set it back to `null`.
- The line can't be set above 0.15.0: a 401 ends every connector that gets one. A higher line takes a migration.

## Tasks

`tasks.state` alone says where a task stands:

| From | To | By |
|---|---|---|
| (new) | `open` | a person adds a message (`hub_task_add`), or a `task_request` whose first bot can't be woken; the reason is in `reason_code` |
| (new) | `doing` | any other `task_request`: the first bot in the text has it, the others are listed as `also` |
| `open` | `doing` | a bot takes it (`hub_task_claim`), or anyone who may post gives it to one (`hub_task_give`) |
| `doing` | `blocked` | its bot, with a reason and who it waits for (`hub_task_report`) |
| `blocked` | `doing` | its bot goes on |
| `doing`, `blocked` | `review` | its bot says it is done (`hub_task_report`): `handed_in` = `result`. A `task_result` counts the same from a bot that has used the task tools since it got the task, or whose `connectors.capabilities` has `tasks` |
| `doing` | `review` | any other bot's first `text` or `task_result`: `handed_in` = `reply`. The connector sends every answer to a task as `task_result`, so it does not mean done |
| `doing` | `open` | `claimed_until` is over (`hub_task_sweep`) |
| `doing` | `open` | the message that gave it failed on every computer of its bot, and the bot has not used the task tools (`hub_task_sweep`, within a minute). Not for a time-out: the list shows `processing_timeout` and the bot keeps it |
| `doing`, `blocked` | `open` | its bot left the channel, may only read there, is revoked, deleted or paused by its plan |
| any but `done` | `doing` | who added it, who checks it, or an owner or admin gives it to another bot |
| `review`, `blocked`, `done` | `doing` | the same people send it back (`hub_task_decide`); `open` when its bot can't take it |
| `open` | `review` | its bot's time was over, or the message to it seemed lost, nobody has it since, and now that bot answers (`text`, `task_result`) |
| any | `done` | the same people, and nobody else |
| any | (gone) | the same people delete it (`hub_task_delete`) |

- One bot has a task: `tasks` has one `agent_id`, and everything that changes it locks
  the row first (`private.task_lock`). Who comes too late gets `task_taken` and who has it.
- `done` also ends the message that gave the task, for the bot that has it, as long as its
  program has not received it (`private.task_skip_delivery`): the event becomes `replied`
  with `{"no_reply": true, "task_done": true}` in the log, which is no failure. Once received
  (`delivered`, `accepted`, `processing`) the event stays: the connector does not look at the
  state again before it begins, so the bot may still do the work. Its answer arrives and the
  task stays `done`. Unless the bot had handed it in, the log gets a `published` row with
  `task_done`: only that says that a person ended the task without a result. Other
  bots of the same message keep theirs. Sent back, the bot gets a new message.
- Deleting a task (`private.task_delete`) takes the row and its `task_events`. What no program has
  received ends as for `done`, here for every bot it was given to, with `task_deleted` in the log too. A
  bot that asks for it gets `task_deleted` (404); its answer is a message like any other and brings no task
  back. The page hears of it by the `published` row on the message the task came from: Realtime sends no
  deletes to who asks for one workspace. `audit_log` has `task.deleted`.
- Giving and sending back is a `task_request` in the person's name, checked by
  `private.wake_block`. A bot that takes a task itself passes the same rules in
  `private.task_claim_block`: a new rule goes into both.
- `hub_reassign_task` of a task that has a bot is for the same people as `hub_task_give`.
  One that is not on the list is handed on by who gave it, while they can post in the channel,
  and by an owner or admin (`private.can_reassign_task`).
- A bot that may only read in the channel can't claim or report, with or without a text.
- An answer that comes when another bot has the task changes nothing; the list shows
  `replied` for the first bot under `also`.
- `tasks.reason_code` is why an open task has no bot (any more); `task_list` also gives it
  for a `doing` task whose message failed or timed out.
- Whose work a bot has is asked by approvals (`hub_request_approval`) and for whom a bot
  speaks (`holds_work_of_others`). A claimed task is in no delivery event, so both also ask
  `private.task_work_people`. Something new that puts words of a person into a task must
  go in there, and into `private.task_claim_block`.
  A task counts while the bot has it, and until the bot hands it in or answers the message
  that gave it, at most for a day after
  the bot last worked on it or lost it: it ran out, went to another bot, or a person ended
  it. Of everyone behind it: who added it, who wrote its title, each person who gave it to
  this bot. Whose a task is says `private.task_whose`; when nobody is known any more (the
  account is gone), only a bot that listens to all members takes it, and it can name no
  member as approver. Of a deleted task `private.deleted_task_people` says it, for a day; that
  can be up to a day more for a bot that had handed it in.
  For a task that is not on the list `hub_request_approval` counts itself: who gave it
  and who handed it to this bot, from when the bot got it until it answers, also when it failed;
  after the task went to another bot, for a day or until this one answers.
- Adding a `task_request` from before the list, while a bot is still at it, makes it that
  bot's task (`private.task_of_request`); its answer hands it in.
- No time passes while the channel is paused or archived. Progress gives at least the
  channel's `task_deadline_seconds` from then.
- Who checks a task and can't read the channel any more is replaced by the workspace's
  owner; a task that waits for someone gone waits for who checks it. A task in use at
  that moment follows within a minute. The triggers for this run at the end of the
  transaction: in a test that rolls back, `set constraints … immediate`.
- Read a task's state under its lock, also in a job that has just looked for it: between the
  search and the lock it may have been given anew.
- The order of locks: the bot's token, workspace, channel, delivery events, the
  owner's place on the list (`private.tasks_full`, only with a plan limit; it counts under its
  lock; a message takes it in its first trigger, `messages_a_a_task_limit`; who comes to it later than here only tries, see "Plans and invite codes"), task, its assignment, bots, connectors, other assignments. Several connectors go in the
  order of their bots' ids (`private.messages_dispatch`): a bot, its connectors, the next bot. Who
  takes several bots does so in the order of their ids, whoever owns them. While plan limits are on,
  a bot's message takes the channel's budget, then the turn of its account, so that the bots of one
  account send one message at a time, and who waits for either has no bot yet; then its bots, the
  one that sends it among them (`private.messages_bot_turn`, `usage_limit_race.py`). A function
  that needs a bot before it writes a bot's message calls `private.bots_in_turn` first, with all
  the bots it needs; one that writes a person's message takes the person's turn
  (`private.messages_plan_check`) before its bots. Keep to it, also in a function that has
  nothing to do with tasks. `task_claim_race.py` has a check for each, with two sessions in a
  fixed order; for the owner's place it is `task_limit_race.py`. One exception: a bot that takes
  the task while its answer is on the way holds bots by then, so `messages_task_reply` locks
  that task only if nobody else has it (`skip locked`), never waits, and otherwise leaves it
  as it is.

  | Who | Takes, in this order |
  |---|---|
  | a person's call on a task (`task_lock`), `hub_reassign_task` | workspace (share), channel (share), events, task, assignment, bot (share), connectors |
  | `hub_task_add` | workspace (share), channel (share), events of a `task_request`, the owner's place, its new task, then as above when it is given to a bot |
  | a `task_request`, of a person or a bot | token and the event it answers (a bot), the owner's place; the rest as a bot's answer or a person's message, its new task before it wakes anyone |
  | a bot's call on a task | token, channel (share), events, task, assignment, bot (share) |
  | a bot's answer (`hub_send_message`) | token, event, task, its assignment, with plan limits: the channel's budget, the account's turn, bots (share), itself among them, connectors. Without: itself, the budget, the other bots, connectors |
  | ... that reaches its plan's limit (`messages_bot_turn`) | the same, but the bots it pauses for itself; events and assignments that are not in use |
  | `hub_create_channel` | workspace (share), token, the bot's other calls of it, with plan limits: the channel's budget, the account's turn; bots (share), itself and those of the new channel, and for itself those that its message pauses; the new channel |
  | `hub_decide_approval` | workspace (share), the request; when it makes a channel, with plan limits: the person's turn; bots (share), the one that asked with its connectors; the new channel |
  | `hub_set_member_role`, `hub_set_member_name`, `hub_rename_workspace` | workspace |
  | `hub_remove_member` | workspace, tokens, events, connectors; tasks in use are left |
  | `hub_archive_channel`, `hub_delete_channel` (`channel_to_manage`) | workspace, channel, events, tasks, assignments |
  | `hub_rename_agent`, `hub_set_agent_face`, its icon, `hub_set_bot_duty`, `hub_set_bot_permission`, `hub_resume_agent`, `hub_delete_agent` | workspace, bot, connectors |
  | `hub_set_bot_audience`, `hub_set_human_only` (`bot_and_waiting`) | events that wait for the bot, bot |
  | `hub_delete_account` | workspaces, tokens, channels (those that go, and every 🔒 one of the workspaces it leaves), events, then all that goes |
  | the built-in bot (`hosted_echo_run`), one bot after another | without waiting: with plan limits, the account's turn and the bots its answers may pause; its token and connector. Then events, and the rest as an answer |
  | `plan_sweep`, switching the limits off (`plan_settings_changed`) | bots, of all accounts together; events and assignments that are not in use. While the limits are off, `plan_sweep` takes only paused bots that are not in use |
  | `hub_sweep`, `hub_task_sweep` | what is not in use, the rest the next minute |
  | `messages_seal`, `messages_unseal` | rows of one table for each call |
- The message that gives a task to a bot answers the message the task came from, but sends
  its author no notification (`private.push_on_message`).
- 🔒 channels have no tasks (`task_e2e`): the title would be readable to the server.
- While plan limits are on, the list can be full. Every new row of `tasks` passes the trigger
  `private.tasks_limit`; changes to a task that is there never do. See "Plans and invite codes".

## Main points of long messages

「看重點」 sends one message to [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/)
when someone presses it, and shows the answer. Off until the `api` function has a
key; without one the page shows nothing of it. Set in Dashboard → Edge Functions →
Secrets:

| Name | |
|---|---|
| `WORKERS_AI_ACCOUNT_ID` | the Cloudflare account's id |
| `WORKERS_AI_TOKEN` | an API token with Workers AI Read and Edit and nothing else |
| `WORKERS_AI_MODEL` | optional: another model, such as `@cf/zai-org/glm-4.7-flash` |

Deleting `WORKERS_AI_TOKEN` turns it off again. (`WORKERS_AI_URL` is for the tests.)

- **Long** is 300 Chinese characters or 1,500 other ones (about 300 English words), without
  spaces: a little over a minute of reading. Below that, reading it takes hardly longer
  than pressing and waiting. In `private.is_long_text` and `isLong` in `web/app.js`: change both.
- **Models** ([prices](https://developers.cloudflare.com/workers-ai/platform/pricing/), 2026-12-25):

  | Model | Neurons per million tokens, in / out | A usual press | The longest message |
  |---|---|---|---|
  | `@cf/google/gemma-4-26b-a4b-it` (default) | 9,091 / 27,273 | 14 | about 300 |
  | `@cf/zai-org/glm-4.7-flash` | 5,500 / 36,400 | 10, more if it thinks first | about 180 |

  A usual press is estimated at 1,200 tokens in (a message of 1,000 Chinese characters and
  the instructions) and 100 out; the longest is 32,000 characters at one token each. Gemma is
  the default because Cloudflare documents how to turn its thinking off. Both are on the free plan. `@cf/qwen/qwen3-30b-a3b-fp8` is
  still in the price list but was [retired on 2026-11-20](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/).
  `node scripts/compare-summary-models.mjs` compares models on ten messages (Node 22.18 or
  newer, with the first two settings above in the environment; about 250 neurons for both).
- **Limits** (`PERSON_LIMIT`, `WORKSPACE_LIMIT` in `functions/api/summary.ts`): 20 a day for
  each person and 100 for each workspace, from 00:00 UTC, when Cloudflare starts again too.
  Only what is sent to the service counts, also when it fails; a kept one is free. The free
  10,000 neurons a day are for the whole hub: about 700 usual presses, or 7 workspaces that
  use all of theirs. After that Cloudflare refuses (error 3036) and the page says when it
  works again. On Cloudflare's paid plan it goes on instead and costs $0.011 per 1,000.
- **Data:** Cloudflare [does not train on it and does not keep it](https://developers.cloudflare.com/workers-ai/platform/data-usage/).
  It gets the text of the message, and not who asked or where it was.

## Plans and invite codes

The numbers can change. All of them are rows, changed with SQL by the database
owner; nothing has to be deployed again. No signed-in person can read or write them.

```sql
-- prices, units and messages of a plan; a new plan is a new row
update private.plans set price_month = 5, connection_units = 10, bot_messages_per_month = 30000 where id = 'pro';
-- the day charging starts; null (the default) = not yet, and nobody is affected.
-- From that day: who signed up before it is on gift_plan for gift_days, and the
-- introductory price lasts intro_months. It charges nobody by itself.
update private.plan_settings set charging_from = '2027-04-01 00:00+08';
update private.plan_settings set gift_plan = 'pro', gift_days = 30;
update private.plans set intro_price_month = 3, intro_months = 6 where id = 'pro';
-- another end for the introductory price than those months, or no such price; the page then shows price_month
update private.plans set intro_until = '2027-12-01 00:00+08' where id = 'pro';
update private.plans set intro_price_month = null, intro_until = null where id = 'pro';
-- a yearly price; null (the default) = not offered
update private.plans set price_year = 50 where id = 'pro';
-- how many unfinished tasks at a time; null = no limit, which is what a new plan has
update private.plans set tasks_at_once = 2 where id = 'free';
-- how many workspaces of their own; null = max_owned below, which is what a new plan has and the most any plan gives
update private.plans set workspaces_owned = 1 where id = 'free';
-- which plans may use their own pictures for bots
update private.plans set own_icon = true where id = 'pro';
-- which plans have 🔒 channels, to open and to be let into ("🔒 channels and plans"). Counts also while enforce is false
update private.plans set e2e_channels = true where id = 'pro';
-- limits that are the same for everyone
update private.plan_settings set human_messages_per_minute = 30, bot_messages_per_hour = 60, polling_units = 0.5;
-- how far apart, in seconds, a bot's polls have to be to take polling_units instead of realtime_units; a tenth less is let through
update private.plans set polling_min_seconds = 300 where id = 'free';
-- put someone on a plan (expires_at null = no end); without a row they are on default_plan
insert into private.account_plans (user_id, plan_id, expires_at) values ('<user uuid>', 'pro', null)
  on conflict (user_id) do update set plan_id = excluded.plan_id, expires_at = excluded.expires_at, source = 'manual', leaving = false, updated_at = now();

-- end someone's plan now, as when it runs out by itself
update private.account_plans set expires_at = now(), leaving = false where user_id = '<user uuid>';
-- how long all bots of a plan that ended go on when their owner has not chosen which to keep
update private.plan_settings set downgrade_grace_days = 7;

-- limits on; false again frees every paused bot at once, one in use within a minute. Counting starts at that moment,
-- for the month and for each bot's hour.
update private.plan_settings set enforce = true;

-- workspaces of their own a person can have on any plan, and on all of them while limits are off;
-- who has more keeps them. Plans go by person, so more workspaces give nobody more units or messages
update private.workspace_settings set max_owned = 5;

-- who manages codes (one person; a role in a workspace gives nobody this), then codes needed from now on
update private.invite_settings set admin_user_id = '<user uuid>';
update private.invite_settings set required_from = now();   -- null = off
-- everyone who is in and whose own bot has answered may give away this many free codes; off by default
update private.invite_settings set member_codes_enabled = true, member_codes = 3;
-- such a code opens the friend's account too, so nobody has to add it by hand; off by default, and
-- only while codes are needed (required_from): else nothing would use a code up. All codes together
-- open at most open_per_day accounts a day (20), counted from midnight in Taipei; 0 opens none.
-- false again stops it at once: links that are out open nothing, and the accounts they opened that
-- are not in yet stay out, also with another code that works once. Don't stop it with required_from:
-- null, or a later time, lets in every account from before it. member_codes_enabled = false does the same for people's own codes
update private.invite_settings set open_accounts = true;
update private.invite_settings set open_per_day = 20;
select * from private.invite_open_days order by day desc;   -- how many a day it was
```

When a plan ends, the bot messages are the next plan's at once, counted from 0.
Every bot goes on for `downgrade_grace_days`. A choice (`hub_plan_choose`) made since
that plan began is used as soon as the plan ends. Without one, when the days are over
the bots made first stay, one after the other; one that no longer fits is skipped, and
bots the person chose for an earlier plan go before the others. That is decided once
(`private.plan_auto_choice`) and does not depend on who is online. A system message in
the person's channel says so when the plan ends and again when it is decided. Only bots
seen in the last 14 days count. Bots that are left out are paused, not deleted, and
nobody is left out while all fit. `leaving` is cleared by a trigger when a row is
changed by hand, so an end you set can't be taken back by the person.

`tasks_at_once` counts for the owner of the workspace (`workspaces.owner_id`), over all the
workspaces they own: tasks that are not done, also those in archived channels, or archiving
one would make room and restoring it go over the limit. What is on the list is never
stopped or taken off, also after a change of plan; only one more can't be added. Then
`hub_task_add` raises `task_limit: at most <n> unfinished tasks at a time, on the plan <name>` for
the owner: `api` and the page read the number and the name from these words. Others than the owner
only see whether it is full: `task_limit: the task list is full`, and `{full}` from `task_quota`. So
does the owner who adds a `task_request` that has bots; the page asks `task_quota` then. A `task_request` is never
refused for it: it wakes its bots and is answered, has its rows in `task_assignments` and no
task, and `messages.task_listed` is `false` until someone adds it (then `true`). Several messages in one statement
get their tasks when all of them are written, so `private.tasks_limit` counts again for each and
marks those that find no room: what `returning` gave does not show that yet. There is one
lock per owner (`private.tasks_full`); its place in the order of locks is under "Tasks".

`workspaces_owned` counts only the workspaces a person owns, not those they were invited to. Who has
more, because their plan ended or `enforce` went on, keeps all of them, and they work as before:
only a further one is refused, at once when the plan ends, without the days that bots get. How many
people that will be on each plan, before you switch `enforce` on (`at_limit`: no room for another one,
`over`: more than the plan gives):

```sql
select x.plan, x.most, count(*) as people, count(*) filter (where x.owned = x.most) as at_limit, count(*) filter (where x.owned > x.most) as over
from (select p.id as plan, least(s.max_owned, p.workspaces_owned) as most,
             (select count(*) from public.workspaces w where w.owner_id = u.id) as owned
        from auth.users u cross join private.workspace_settings s cross join lateral private.account_plan(u.id) p) x
group by x.plan, x.most order by x.plan;
```

Two things that may happen with `tasks_at_once`, both rare:

- At the moment a plan changes or `enforce` goes on, every `task_request` already on its way may go
  on the list without being counted, so there can be more than there is room for. Once they are
  written none is added on top. They had no limit when they began and hold later locks by the time they find one, so they do
  not wait for the owner's (`pg_try_advisory_xact_lock`), or messages would fail.
- When one person sends a text and a `task_request` in one REST request, and another `task_request` at
  the same time, a deadlock may refuse one of the messages, also one of someone else who waits behind
  them for the same owner's list: send it again. The page sends one message at a time and never does this.

Prices are only stored: nothing charges anyone. `private.plan_block(agent)` says why
a bot is stopped, and `agents.plan_pause` (every minute) shows it to the page.

A bot that polls more often than its plan's `polling_min_seconds` is not refused: it takes
`realtime_units`. In the days after a plan ended its interval goes on with its units
(`private.poll_seconds`); which bots to keep is worked out with the next plan's interval, so on a
smaller plan a bot can take more than it does now.

## Sign-in mail

`functions/_mail/sign-in.html` is the mail for the first sign-in (`confirmation`)
and for every later one (`magic_link`). `config.toml` names it, so a local stack
sends it. In the first seconds after `supabase start` Auth may still send
Supabase's own mail: it looks for the file before the gateway answers, and looks
again a little later.

It is in `functions/` because `.github/run-supabase-tests.sh` copies only
`config.toml`, `migrations/` and `functions/`, and the CLI does not start when
the file is missing. The CLI takes folders that begin with `_` for no function.

**Language.** The page sends people back to `…?mail=zh-Hant` or `…?mail=en`, the
language it shows. The template looks at the end of `.RedirectTo`: Chinese for
`?mail=zh-Hant`, English for all else, such as a page from before this. The page
takes the mark out of the address again. Not used instead:

- The person's metadata (`.Data`): `signInWithOtp` writes it only for a new
  person, so everyone who is here already would get English.
- The Send Email hook: a function, a secret and a mail service's API to look
  after, and no sign-in when any of them fails.

The mark is 13 characters long; that number is in the template and in both
subjects. `web/tests/sign-in-mail.test.mjs` compares them.

**The code and the button.** Both are one one-time token: using either ends the
other, and so does a newer mail. Some mail programs open links to check them, so
the button does not go to `.ConfirmationURL`, which signs in at once. It opens
the page with `#token_hash=…`; the page takes that out of the address and signs
in only when its own button is pressed. The page still takes the links of
Supabase's own mail, which has no code: opened, or pasted where the code goes.

These numbers of Supabase are in the texts (`login.*` in `web/locales/`, and the
template) and in `web/app.js`; read 2026-12-25 in its docs on
[rate limits](https://supabase.com/docs/guides/auth/rate-limits) and
[the settings](https://supabase.com/docs/guides/local-development/cli/config):

| | | Setting |
|---|---|---|
| Length | 6 digits | Email OTP length |
| Works for | 1 hour | Email OTP expiration (3600) |
| Tries | 30 in 5 minutes for each IP address; no limit for each code | Rate limits → token verification |
| Send again | after 60 seconds | Minimum interval per user |

**What mail programs keep.** Only inline CSS that Gmail, Apple Mail, Outlook and
Yahoo keep, by the tables of [caniemail.com](https://www.caniemail.com) (read
2026-12-25); the test has the list. No picture, so nothing can be blocked: the
face is table cells. No text or ground colour except on the face and the button,
so each program's dark mode fits. Outlook for Windows differs in two ways:
square corners, and the long link may not wrap. HTML comments do not work: Auth
takes them out.

**The hosted project** does not read this file. In Authentication → Emails →
Templates, paste the file into both **Confirm sign up** and **Magic link or OTP**,
and the `subject` from `config.toml` into both subjects. "1 hour" in the text is
Authentication → Sign In / Providers → Email → Email OTP expiration (3600).
Email OTP length, next to it, must be 6.
Publish the page before pasting: a page from before the code ignores
`#token_hash`, so the button would do nothing there. Going back is the other way
round: first the old template, then the old page.
A new project on the Free plan can change templates only once it has its own SMTP.
Turn off click tracking at the mail service: it rewrites the links.

## Tests

`tests/rls_smoke.sql` creates throwaway users and data, checks 37 access rules
as owner, member, outsider and `anon`, and always ends by raising an
exception, so nothing is kept. Run it with psql or the SQL editor; the error
message says `RLS TESTS PASSED: 37 checks` or lists what failed.
`tests/attachments_smoke.sql` does the same for attachments (99 checks: wrong
workspace or channel, missing object, wrong type, which type each file is stored as, refused programs, oversized, mismatched
type/size, who may get an upload slot or a link, malformed ids, which files the
clean-up picks, no bucket policies).

CI runs the `.sql`, `.sh` and `.py` files here on every pull request
(`.github/run-supabase-tests.sh`, on a stack of its own with all migrations
applied from scratch, after `db_functions.py check`), except
`rls_web_user_isolation.sql`. A new `.sql` file
has to say that it passed, with a notice ending in `checks passed` or a line
`... PASSED: n checks`.

The other checks run on a scratch stack, never on the hosted project:
`supabase start` applies every migration and serves the functions. With the
CLI's defaults (`supabase status` shows the URL and keys):

```bash
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/workspace_roles.sql              # rolled back; what each role can do
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/connect_code_single_use.sql     # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/connect_joins_existing_bot.sql  # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/pair_lockout.sql                # rolled back; wrong pairing codes are counted and then refused
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/delete_bot.sql                  # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/account_deletion.sql            # rolled back; what goes with an account and what stays
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/devices.sql                     # rolled back; who sees and ends which sign-in, AI assistants apart
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/no_executables.sql              # rolled back; programs and installers are refused in a slot and in a message, everything else is taken
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/sign_out_now.sql                # rolled back; a token whose sign-in is gone is refused, every live table has the policy, the switch
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/confirm_first.sql               # rolled back; which sign-ins confirm who it is, that a change in Auth's tables ends in no passkey, the switch
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/must_confirm.sql                # rolled back; what the page is told before it adds a passkey, and who is told nothing
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/password_sign_in.sql            # rolled back; what the hook answers, the list, the switch, who may ask it
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/human_only_bots.sql             # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/task_deadlines.sql              # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/tasks.sql                       # rolled back; the task list: every change, who may, who sees it
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/task_delete.sql                 # rolled back; who may delete a task, what goes, what stays, and what its bots are told
python3 supabase/tests/migration_locks.py           # reads the files only: a migration that sets lock_timeout does it for its own transaction
python3 supabase/tests/task_claim_race.py           # many bots take one task, and what else meets at the same moment; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/reply_and_all.sql               # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/read_without_reply.sql          # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/message_encryption.sql          # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/files_r2.sql                    # rolled back; keys, rights, what a message may name
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/mention_people.sql              # rolled back; what calls a person, the places in the text, the limits, which bots wake, what bots are told
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/push.sql                        # rolled back; who is told, when it waits, what is asked again before a send
python3 supabase/tests/push_race.py                 # two senders, two people on one browser, two key pairs; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/channel_context.sql             # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/channel_limits.sql              # rolled back
bash supabase/tests/channel_budget_race.sh          # two bot messages for the last place in a budget; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_channel_limits.py      # pause and budget through the table, api, mcp and the connector
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/channel_archive.sql             # rolled back; archiving, restoring, deleting
python3 supabase/tests/channel_archive_race.py      # the last two channels at once, a message or a decision meanwhile; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_channel_archive.py     # the owner routes, api, mcp and the connector
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/plan_limits.sql                 # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/poll_interval.sql               # rolled back; from which interval a bot takes half a unit, by plan, and what a change of plan does
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/pro_trial.sql                   # rolled back; who can start a trial, once, and what is left after it
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/invite_codes.sql                # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/invite_friends.sql              # rolled back; accounts that a code opens, and that nothing else does
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/account_terms.sql               # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/plan_speed.sql                  # rolled back; the minute check with 1,200 bots, fails over 10 seconds
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/bot_permissions.sql             # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/bots_ask_for_channels.sql  # rolled back; a bot asks for a channel, who decides, limits, what it may not
bash supabase/tests/bot_permission_race.sh          # a permission taken away while the bot is sending; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_bot_permissions.py     # both layers, through api and mcp
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/names.sql  # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/bot_faces.sql  # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/bot_icons.sql                   # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/idle_load.sql                   # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/connector_min_version.sql      # rolled back; which programs are too old to connect, and that nobody is until the line is set
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/connector_sync.sql              # rolled back; one call for a waiting connector
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/poll_gap.sql                    # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/audit_view.sql                  # rolled back; who reads the audit log
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/approvals.sql                   # rolled back; asking, deciding, who is told
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/message_reactions.sql           # rolled back
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/channel_access.sql              # rolled back; what a member sees
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/channel_kind.sql                # rolled back; who gets at a direct message, and that channels are as before
python3 supabase/tests/channel_kind_functions.py   # functions, policies and views that reach a channel by a role or by being in the workspace, against the list of those looked at; set PSQL to change the connection
python3 supabase/tests/channel_kind_migration.py   # that migration taken back and applied again; not once there is a direct message; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/message_versions.sql            # rolled back; which text a bot gets, what an approval rests on, keys
python3 supabase/tests/message_versions_migration.py   # that migration taken back and applied again; not once a message was changed; set PSQL to change the connection
python3 supabase/tests/message_versions_race.py    # a message changed while it is handed out, asked about or encrypted again; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/direct_messages.sql  # rolled back; opening, reading, leaving, coming back, a deleted account, notifications, and that nobody else learns of it
python3 supabase/tests/direct_messages_migration.py  # that migration taken back and applied again; set PSQL to change the connection
python3 supabase/tests/direct_messages_race.py       # opening, writing and leaving at the same moment; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_direct_messages.py     # with real sign-ins: what the page's calls and Realtime give who is in it, and who is not
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/workspace_invites.sql           # rolled back; invite links, joining, leaving
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/mcp_workspace_choice.sql        # rolled back; which workspace an AI assistant's bot goes into, and when it is refused
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/mcp_pick_workspace.sql          # rolled back; an assistant moves to another workspace and back: which bot, what waits, and sign-ins from before
python3 supabase/tests/mcp_pick_workspace_migration.py   # rolled back; choices from before that migration: an assistant that works goes on
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/workspace_rename.sql            # rolled back; only the owner, only through the hub, always logged
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/workspace_default_name.sql      # rolled back; what a new workspace is called, in which language
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/many_workspaces.sql             # rolled back; how many, also by plan, one more, what is new and for whom, and that a plan holds the same with four
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/threads.sql                     # rolled back; what may be a thread, what bots are told, the numbers, how far somebody has read, and for whom
python3 supabase/tests/threads_race.py              # answers at the same moment, a thread that is being deleted, two devices; set PSQL to change the connection
python3 supabase/tests/threads_migration.py         # rolled back; takes the migration back and applies it again, and when it refuses to start
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/thread_notifications.sql        # rolled back; who is told of an answer in a thread, what counts as seen, search and "waiting on me", and who may call them
python3 supabase/tests/thread_notifications_migration.py  # rolled back; takes the migration back and applies it again, and when it refuses to start
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/bot_audience.sql                # rolled back; who wakes whose bot
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/wake_block.sql                  # rolled back; every combination of the rules that keep a message from a bot, for a new message and a reassigned task
python3 supabase/tests/wake_block_race.py          # a bot or the budget changes while a message is on its way; set PSQL to change the connection
python3 supabase/tests/usage_limit_race.py         # a bot reaches a limit of its plan while other messages are on their way; switches limits on for the whole database, run it alone; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/echo_language.sql               # rolled back; the language of the built-in bot's answers
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/message_summaries.sql           # rolled back; who gets a main point, limits, encryption, edits
python3 supabase/tests/invite_friends_race.py       # one invite code in several hands at once; switches invite codes on while it runs, so run it alone; set PSQL to change the connection
python3 supabase/tests/workspace_invite_race.py     # joining while something else happens to the link; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/e2e_channels.sql  # rolled back; what a 🔒 channel takes and from whom
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/e2e_passkeys.sql  # rolled back; who may keep a copy of their 🔒 keys for a passkey, how many, and what makes them go
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f supabase/tests/e2e_account_deletion.sql  # rolled back; deleting an account with 🔒 keys: who hands a channel over first, what the others can do, what goes with the account
python3 supabase/tests/e2e_account_deletion_migration.py  # that migration taken back and applied again, as this file says; set PSQL to change the connection
tests/e2e/.venv/bin/python tests/e2e/database.py    # real keys: the web module and the connector's talk through the database; leaves its rows; set PSQL to change the connection. tests/e2e/run.sh makes .venv
bash supabase/tests/connect_code_race.sh            # two sessions exchange one code; set PSQL to change the connection
python3 supabase/tests/member_removal_race.py       # removing someone while they connect a bot; set PSQL to change the connection
bash supabase/tests/account_deletion_race.sh        # deleting an account while it joins, connects, is renamed, or a 🔒 channel's roster changes; set PSQL to change the connection
python3 supabase/tests/approval_race.py            # two people decide one request; set PSQL to change the connection
python3 supabase/db_functions.py check              # function files match the database; set PSQL to change the connection
python3 supabase/tests/db_functions.py              # the tool for those files; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_connect_and_revoke.py  # over HTTP: api and mcp functions
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_pair_lockout.py        # the limit on wrong pairing codes, also with parallel requests
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_human_only.py          # who wakes a human-only bot, through api and mcp
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_channel_context.py     # brief, duties, roster and task goals, through api and mcp
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_approvals.py           # asking, who can and cannot decide, how the bot is told
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_task_reassign.py       # deadline, the every-minute job, reassigning; up to a minute
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_members.py             # member routes over HTTP
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_workspace_invites.py   # invite links, what a member sees, whom a bot listens to, removal
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_workspace_rename.py    # the rename route, and eight renames at once
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_workspace_default_name.py  # lang through the owner routes, and calls without it
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_many_workspaces.py    # making one more, many at once at the limit and with one request_id; changes the limit and the invite setting and switches plan limits on for a moment, so run it alone; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_audit_view.py          # the audit log as the web page reads it
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_account_deletion.py    # scripts/delete-account.py with Auth, passkeys and Storage, what the person can do meanwhile, cancelling; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_devices.py            # signing out another device: what stops at once, two at the same time; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_sign_out_now.py       # a signed-out device over HTTP, Realtime and Storage, while other devices and AI assistants go on; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_confirm_first.py      # a passkey is added only after a sign-in by mail, with the real Auth, its mails and real passkeys; a fault in the check stops nothing else. Set PSQL and MAILPIT_URL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_password_sign_in.py   # a password only for the accounts on the list; mails, passkeys, renewing and AI assistants go on, also when the check fails. Starts an Auth of its own with the hook; set PSQL (with the container of the database) and MAILPIT_URL
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_e2e_passkeys.py       # the same with the real Auth and real passkeys: deleting a passkey or the account takes its copies along, and two things at once. Set PSQL and MAILPIT_URL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_human_check.py        # which requests of Auth need a token of the human check once that is on, each good once, with a stand-in for Cloudflare. Starts an Auth of its own; set PSQL (with the container of the database) and MAILPIT_URL
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_reviewer_workspace.py  # scripts/reviewer-workspace.py twice, and the accounts it leaves alone; switches invite codes on for a moment, so run it alone; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_attachment_sweep.py    # uploads, then the clean-up job; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_files_r2.py            # encrypted files in R2, with MinIO in its place; needs Docker and Node, PSQL through the database container
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_no_executables.py      # the same over HTTP and MCP, and with the real connector; set PSQL to change the connection
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_connector_sync.py      # the same over HTTP with the real connector; an older botdle.py as argument is tried too
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_plan_limits.py         # limits and invite codes over HTTP; switches both on while it runs, so run it alone; set PSQL to change the connection
  python3 supabase/tests/http_connector_min_version.py  # old connectors from the git history are refused, updated and let in again; sets the line while it runs, so run it alone; set PSQL to change the connection
  python3 supabase/tests/http_invite_friends.py      # an invite code opens an account, with sign-up closed for that moment; switches invite codes on while it runs, so run it alone; set PSQL to change the connection
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/tests/bot_join_notices.sql           # rolled back
python3 supabase/tests/http_reasons.py                 # everything SQL can answer the api with has a code (`reason`), and the other fields are as before; needs Node 24, set PSQL to change the connection
python3 supabase/tests/http_mcp_events.py              # MCP Events webhooks to a receiver on this machine; needs `setup` first, see its header
python3 supabase/tests/http_message_summaries.py       # main points against a stand-in for Workers AI; needs the same `setup` first
python3 supabase/tests/http_push.py                    # Web Push against a stand-in push service; needs the same `setup` first, and Node
deno test --allow-net supabase/functions/api/summary_test.ts   # what Workers AI is sent and which answers are accepted; no stack needed
deno test --allow-env --allow-net supabase/functions/mcp/webhook_test.ts   # callback URL checks, signature, response limits
deno test --no-lock --allow-env supabase/functions/mcp/get_attachment_test.ts   # what get_attachment returns for an image, a text file and a PDF; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/people_test.ts   # calling a person with <@USER_ID>: what the tools pass on and say; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/identity_test.ts   # what a new connection is told: its bot, its workspace, its duty, and that people's words stay in quotes; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/signed_in_test.ts   # what a sign-in is told that has ended, also one from before the assistant moved; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/skills_test.ts   # skills as tools and as MCP extension, unknown ones, digests; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/thread_test.ts   # what read_channel asks for a thread, and thread_root_id in get_new_messages; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/tools_test.ts   # every tool has a title and all four hints, names and arguments stay, texts give no orders; no stack needed
deno test --no-lock --allow-env supabase/functions/mcp/create_channel_test.ts   # where the card shows, what a bot hears while a person decides; no stack needed
node scripts/mcp-skills.mjs --check                    # skills_data.ts is made from the skills as they are now
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_mcp_skills.py          # the same through the served function, and a revoked bot
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_mcp_workspace_choice.py  # an assistant signs in with OAuth, its bot goes where the person chose, and moves when they choose another; needs Docker
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_mcp_create_channel.py  # an assistant signs in with OAuth and asks for a channel; who approves, and that its sign-in makes none; needs Docker
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_mcp_flow.py            # a new MCP bot: skills, messages, files of every kind, whom an @ wakes, a handover with a file
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_mention_people.py      # a bot and a person call people with <@USER_ID>, over the api, MCP and the page's way; the hourly limit
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_e2e_pro.py             # signed-in people call it themselves: refused without a plan, by every way in; a plan that ended keeps the channel
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<publishable key> \
  python3 supabase/tests/http_e2e_account_deletion.py  # scripts/delete-account.py on accounts with 🔒 keys, with the real Auth: what the operator is shown, and what the person's own token still reads. Set PSQL and MAILPIT_URL to change the connection
deno test supabase/functions/api/icon_test.ts          # what a bot's own picture may be; also: node --test (Node 22.18 or newer)
deno test --allow-env supabase/functions/_shared/      # how files are encrypted, links to them, Range, and what the api and mcp functions both do with their key, tokens and files; no stack needed
```

`tests/routine_wake.sql` is rolled back too, and nothing it does is sent, so it
may also run on the hosted project.

Without a local `psql`, pipe the files into
`docker exec -i supabase_db_<project_id> psql -U postgres -d postgres`.

Two checks were written against the hosted project and are kept here:
`tests/rls_web_user_isolation.sql` (rolled back; a second signed-in web user
tries to read and change the first workspace through RLS and reports what it
got) and `tests/concurrency_isolation.ts` (a one-off Edge Function: one
connect code exchanged by 12 requests at once, and two workspaces' bots and
owners calling `api` and `mcp` in parallel; see its header for how to run and
retire it).

## Test bot for Claude sessions

`@claude-test` is a real connector whose token is kept only in Vault
(`private.test_bots`), so a Claude session with the Supabase MCP can take part
in a channel without ever seeing the token:

```sql
select private.test_bot_poll('claude-test');                      -- new events, ACKed and accepted
select private.test_bot_send('claude-test', '[測試] ...', 34);     -- reply to event 34 (hop + 1)
select private.test_bot_send('claude-test', '[測試] @hermes ...', null, '<channel uuid>');  -- new post
select private.test_bot_forget('claude-test');                    -- revoke and delete the token
```

To pair a new one: `public.hub_pair_start(...)` gives a code for the owner to
approve on the web page, then `private.test_bot_pair('<handle>', '<device_code>')`.
It answers only when a session runs those calls; nothing polls it on a schedule.

## Waking a test bot's routine

A test bot (`private.test_bots`) can be answered by a Claude Code routine that
polls on a schedule. To run it as soon as the bot is mentioned as well:

1. In the routine's settings on claude.ai/code/routines, add an API trigger and
   generate a token. Save the token in Vault under a name of your choice.
2. `insert into private.routine_wakes (handle, fire_url, secret_name) values ('<handle>', '<the URL shown with the token>', '<that name>');`

Each call starts a run on the plan of the routine's owner. Mentions that arrive
before a called run has polled share that run; a mention causes at most two
calls; `max_per_hour` (20) and `max_per_day` (100) cap the rest, which waits for
the routine's schedule. `update private.routine_wakes set enabled = false`
stops the calls, for example when the bot moves to a computer that polls by
itself. `select * from private.routine_wake_times order by id desc` shows how
long each step took.
