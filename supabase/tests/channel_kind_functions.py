"""The place that was forgotten: who is an owner or admin of a workspace is let into its channels, and must not be let
into a direct message (20270102030000_channel_kind). Nor must any other member who is not in it. This lists, from the
catalog, every function, policy and view where that could happen, and compares it with the ones that were read for it,
below.

  listed   a function that mentions a channel or what is in one (or is the trigger of such a table), and what somebody
             is in the workspace: owner, admin or member
           one that asks which kind of channel it is, or mentions the tables of direct messages
           one that a page or the api can call, that gets past the row policies to what is in a channel, itself or through
             what it calls, and does not ask itself who is in the channel (ASKS)
           a policy that mentions either of the first two; one that lets in, on a table with what is in a channel, without
             asking who is in the channel. Every policy on files and on Realtime's own channels
           a view that reads with its owner's rights, and every materialized one
  fails    one that is not below, one below that is gone, and one where a number of mentions is another: read it again
           with a direct message in mind, and write down here what is true now
  rules    what the reasons below rest on: no table takes a task, goal, brief or session of a direct message; no table
           with what is in a channel is open to pages without row policies; no operator, aggregate or rule of ours
  proof    fakes of each kind, in a transaction that is rolled back: found, and the harmless ones not

What somebody is in the workspace: 'owner', 'admin', 'member', owner_id, a column or variable role, workspace_role,
workspace_members, and a call of any function that says so without mentioning a channel, or calls one that does, however
deep. Tables with what is in a channel: those with channel_id or message_id, or that point to one, but not those that
take nothing of a direct message (private.not_in_e2e). All are looked up, so a new one counts at once. Comments don't
count.

Not found: names put together while it runs (execute), a copy of a message in a table that points to none,
and a function that asks who is in the channel for one thing and not for another. Nor a trigger or a timed job that says
nothing of a role, a member or the kind. Whether the reasons hold is for channel_kind.sql and direct_messages.sql.
Changes nothing. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/channel_kind_functions.py

What it needs: a database with every migration applied. `... channel_kind_functions.py list` prints what there is.
"""
import json
import os
import re
import shlex
import subprocess
import sys
import textwrap

from member_removal_race import check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))

# name: (mentions of what somebody is in the workspace, of the kind, questions who is in the channel, why a direct message is safe there)
REVIEWED = {
    "policy agents_insert on public.agents": (1, 0, 0, "a bot of the workspace; it says nothing of a channel"),
    "policy agents_insert_owner_audience on public.agents": (1, 0, 0, "'owner' is who the bot listens to, not a role"),
    "policy agents_select on public.agents": (1, 0, 0, "bots; the owner and admins see every one, and none is in a direct message"),
    "policy agents_update on public.agents": (2, 0, 0, "a bot of the workspace; it says nothing of a channel"),
    "policy audit_log_select on public.audit_log": (1, 0, 0,
        "the owner and admins read all of it, so nothing may log a direct message: what logs a channel needs one to manage, a bot or a task"),
    "policy bot_icons_read on storage.objects": (1, 0, 0,
        "pictures of bots only; files of messages are in another bucket, which no policy opens"),
    "policy channel_members_delete on public.channel_members": (1, 0, 1,
        "nobody manages a direct message; channel_members_delete_no_dm also refuses leaving one"),
    "policy channel_members_delete_no_dm on public.channel_members": (0, 1, 0, "refuses it for everyone"),
    "policy channel_members_insert on public.channel_members": (2, 0, 1, "nobody manages a direct message"),
    "policy channel_members_update on public.channel_members": (2, 0, 2, "nobody manages a direct message"),
    "policy channels_insert on public.channels": (1, 0, 0,
        "a channel of one's own in one's workspace; channels_insert_no_dm refuses a direct message"),
    "policy channels_insert_no_dm on public.channels": (0, 1, 0, "a page can't make one"),
    "policy channels_no_dm on public.channels": (0, 1, 0, "nobody reads the row, also not who is in it"),
    "policy channels_select on public.channels": (1, 0, 1,
        "can_read_channel, or the channel one is making at this moment; channels_no_dm leaves out every direct message"),
    "policy channels_update on public.channels": (2, 0, 2, "nobody manages a direct message"),
    "policy dm_members_select on public.dm_members": (0, 0, 0, "one's own row, until one has left; who else is in it is not told here"),
    "policy e2e_bot_keys_select on public.e2e_bot_keys": (1, 0, 0, "public keys of bots; says nothing of a channel"),
    "policy e2e_identities_select on public.e2e_identities": (1, 0, 0,
        "public keys of people one shares a workspace with; says nothing of a channel"),
    "policy sign_in_not_ended on storage.objects": (0, 0, 0, "only restricts: refuses a device that is signed out"),
    "policy workspace_members_select on public.workspace_members": (2, 0, 0, "who is in the workspace; says nothing of a channel"),
    "policy workspaces_delete on public.workspaces": (1, 0, 0, "the workspace goes with all there is in it; nothing is shown"),
    "policy workspaces_insert on public.workspaces": (1, 0, 0, "the workspace only"),
    "policy workspaces_select on public.workspaces": (2, 0, 0, "the workspace only"),
    "private.add_channel_creator": (1, 0, 0, "makes the creator its admin; a direct message has no created_by (channels_dm_check)"),
    "private.approval_json": (1, 0, 0, "its callers check who may see the request; there is no approval in a direct message"),
    "private.bot_audience_end": (3, 0, 0, "what waits for one bot, and its owner; no bot is in a direct message"),
    "private.bot_channel_rule": (1, 0, 0, "who owns a bot that wants to create channels; names none"),
    "private.bots_in_turn": (2, 0, 0, "locks for a bot that is about to post; no bot is in a direct message"),
    "private.bots_leave_with_owner": (3, 0, 0, "takes bots out of channels their owner left; no bot is in a direct message"),
    "private.can_post_channel": (5, 2, 0,
        "owner and admins only in an ordinary channel; in a direct message who is in it, while someone else is. 'admin' is also a "
        "permission"),
    "private.can_read_channel": (4, 1, 0, "owner and admins only in an ordinary channel"),
    "private.can_reassign_task": (2, 1, 1, "owner and admins not in a direct message; there is no task in one either"),
    "private.can_see_agent": (4, 0, 0, "bots, not channels; sharing a direct message shows none, as none is in it"),
    "private.channel_bot_messages_today": (0, 0, 0, "how many messages of bots: none in a direct message"),
    "private.channel_context": (1, 0, 0, "the brief of a channel: a direct message has none (not_in_e2e)"),
    "private.channel_is_archived": (0, 0, 0,
        "yes or no, for an id one has to know; always no for a direct message, which can't be archived (channels_dm_check)"),
    "private.channel_limits_check": (1, 0, 0,
        "a page that changes limits must first pass the policy channels_update, which nobody does for a direct message"),
    "private.channel_members_dm": (0, 4, 0,
        "lets in only who is in dm_members and has not left, never a bot; for a page it refuses as the row policy does"),
    "private.channel_members_e2e": (2, 0, 0,
        "only in a 🔒 channel, which a direct message can't be (channels_dm_check); 'admin' is a permission"),
    "private.channel_members_paused": (1, 0, 1, "only in a paused channel, which a direct message can't be (channels_dm_check)"),
    "private.channel_must_stay": (0, 1, 0, "counts ordinary channels only"),
    "private.channel_roster": (3, 0, 0,
        "the bots of a channel and who owns them: none in a direct message. Who may ask is checked by its callers"),
    "private.channel_to_manage": (3, 1, 1, "P0002 for a direct message, for everyone"),
    "private.connectors_take_seat": (4, 0, 0, "which bots of a person their plan has room for; reads no channel"),
    "private.dm_on_message": (0, 4, 0, "tells only who is in the direct message now: its rows of dm_members and channel_members"),
    "private.dm_person_back": (0, 2, 0, "puts back only who was in a direct message of two, when they are in the workspace again"),
    "private.dm_person_left": (0, 4, 0, "takes out who left the workspace; lets nobody in"),
    "private.e2e_managers": (2, 0, 0, "only in a 🔒 channel, which a direct message can't be (channels_dm_check); 'admin' is a permission"),
    "private.e2e_may_have_keys": (1, 0, 0, "whether there is any 🔒 channel in one's workspaces, which a direct message can't be"),
    "private.e2e_sole_manager": (1, 0, 0,
        "only 🔒 channels, which a direct message can't be (channels_dm_check); owner_id leaves out the workspaces that go with the account"),
    "private.e2e_store_grant": (5, 0, 0, "only in a 🔒 channel, which a direct message can't be; 'admin' is a permission"),
    "private.hosted_echo_add": (2, 1, 0, "passes over what is not an ordinary channel; for a new echo, hub_pair_approve refuses it"),
    "private.hosted_echo_run": (3, 0, 0, "answers what the built-in bot was sent; no bot is in a direct message"),
    "private.hub_origin": (1, 0, 0, "the name and role of who wrote something, in what a bot is told; no bot is in a direct message"),
    "private.icon_place": (0, 0, 0, "where the picture of a bot is kept: only the bucket bot-icons"),
    "private.icon_readable": (1, 0, 0, "pictures of bots only, by can_see_agent"),
    "private.is_channel_manager": (5, 1, 0, "false for a direct message, for everyone"),
    "private.is_dm": (0, 1, 0, "the question itself: yes or no, for an id one has to know"),
    "private.mcp_token_for": (2, 0, 0, "puts the bot in the channel named general, and hub_pair_approve refuses a direct message"),
    "private.messages_dispatch": (3, 0, 0,
        "who owns a bot that was not woken, in the log of that message; only who reads the channel sees that"),
    "private.messages_dm": (0, 1, 2,
        "only people's text and files, and only while it is turned on; who writes must be in it, whatever their role"),
    "private.messages_people": (4, 0, 1, "names and calls only people who can read the channel (person_in_channel)"),
    "private.messages_plan_check": (2, 0, 0,
        "counts what one person wrote in a minute, to refuse them, and the messages of bots; shows neither"),
    "private.messages_start": (3, 0, 0, "who a bot's message is for; no bot is in a direct message"),
    "private.messages_task_limit": (4, 0, 0, "how many tasks the workspace's owner has open; the message is refused in a direct message"),
    "private.messages_usage": (2, 0, 0, "counts messages of bots; no bot is in a direct message"),
    "private.my_task_channels": (4, 1, 0, "ordinary channels only"),
    "private.not_in_e2e": (0, 1, 0, "refuses a brief, session, task or goal in a direct message, whoever writes it"),
    "private.not_while_deleting": (1, 0, 0, "refuses a person whose account is being deleted; reads no channel"),
    "private.person_in_channel": (5, 2, 0,
        "owner and admins only in an ordinary channel; in a direct message who is in it, and to post while someone else is. 'admin' is also"
        " a permission"),
    "private.plan_blocks": (3, 0, 0, "which bots of a person their plan pauses; names no channel"),
    "private.plan_notice": (2, 0, 0, "a notice where a bot just posted; no bot is in a direct message"),
    "private.plan_tell": (3, 1, 0, "the notice goes to an ordinary channel"),
    "private.push_decides": (2, 1, 0, "owner and admins not in a direct message; there is no approval in one either"),
    "private.push_on_approval": (1, 0, 0, "tells who may decide, by push_decides: nobody in a direct message, and there is no approval in one"),
    "private.push_on_mention": (0, 1, 0, "does nothing in a direct message: dm_on_message tells there"),
    "private.push_on_message": (0, 1, 0, "does nothing in a direct message: dm_on_message tells there"),
    "private.push_who": (9, 0, 0, "who wrote a message, for a notification; push_why_not asks person_in_channel first"),
    "private.reactions_on": (1, 0, 0, "the name and role of who wrote something, in what a bot is told; no bot is in a direct message"),
    "private.reactions_to": (1, 0, 0, "the name and role of who wrote something, in what a bot is told; no bot is in a direct message"),
    "private.readers_gone": (4, 1, 1, "owner and admins count as readers only in an ordinary channel"),
    "private.replied_to": (1, 0, 0, "the name and role of who wrote something, in what a bot is told; no bot is in a direct message"),
    "private.revoke_connector": (1, 0, 0, "'owner' is who did it, in the log of what a bot was sent; no bot is in a direct message"),
    "private.started_by": (1, 0, 0, "which person a bot's work is for, to decide whom it listens to; no bot is in a direct message"),
    "private.summary_message": (0, 1, 1, "refuses a direct message, also to who is in it"),
    "private.task_bot_gone": (1, 0, 0, "why a bot can't have a task; there is no task in a direct message"),
    "private.task_claim_block": (3, 0, 0, "why a bot can't take a task; there is no task in a direct message"),
    "private.task_confirmer": (1, 1, 1, "the workspace's owner only in an ordinary channel"),
    "private.task_delete": (3, 0, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.task_give": (1, 0, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.task_require_manager": (2, 1, 0, "owner and admins not in a direct message; there is no task in one either"),
    "private.task_skip_delivery": (2, 0, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.tasks_limit": (10, 0, 0, "counts unfinished tasks of the workspace's owner; there is none in a direct message"),
    "private.waiting_on_me": (4, 1, 1, "ordinary channels only"),
    "private.wake_block": (2, 0, 0,
        "whether a bot that is mentioned is woken: only one that is in the channel, and none is in a direct message"),
    "private.workspace_make": (1, 0, 0, "owner_id of a new workspace, and its first, ordinary channel"),
    "public.audit_people": (4, 1, 0, "for the owner and admins: whoever wrote only in direct messages gets no name from it"),
    "public.channel_threads": (1, 0, 1, "returns nothing unless can_read_channel; workspace_members is only for when the person joined"),
    "public.connector_sync": (0, 0, 0,
        "calls hub_register, hub_ack, hub_heartbeat and hub_poll with the bot's key; the files are of messages hub_poll just gave"),
    "public.dm_hide": (0, 1, 0, "one's own row only; for another's conversation the same answer as for none"),
    "public.dm_open": (6, 6, 0,
        "finds only the conversation of these people with oneself in it; each must be in the workspace. Puts in nobody else"),
    "public.dm_seen": (0, 1, 1, "one's own row, and only for a message one can read (person_in_channel)"),
    "public.e2e_access": (0, 0, 0, "only 🔒 channels, which a direct message can't be (channels_dm_check); one's own plan"),
    "public.e2e_add_history": (0, 0, 0, "only 🔒 channels, which a direct message can't be (channels_dm_check)"),
    "public.e2e_add_passkey_backup": (0, 0, 0, "one's own keys; reads only whether one may have any"),
    "public.e2e_create_channel": (1, 0, 0, "makes a 🔒 channel, which a direct message can't be (channels_dm_check)"),
    "public.e2e_enabled": (0, 0, 0, "whether one may have keys; yes or no about oneself"),
    "public.e2e_grant": (0, 0, 0, "only 🔒 channels, which a direct message can't be (channels_dm_check)"),
    "public.e2e_joinable": (3, 0, 0, "only in a 🔒 channel, which a direct message can't be; 'admin' is a permission"),
    "public.e2e_set_identity": (1, 0, 0, "one's own keys; logs in one's workspaces that they changed, and names no channel"),
    "public.hub_ack": (0, 0, 0, "what a bot was sent, with its key; no bot is in a direct message"),
    "public.hub_archive_channel": (1, 0, 1, "P0002 for a direct message, from channel_to_manage"),
    "public.hub_attachment_orphans": (0, 0, 0, "takes the key of the clean-up job, and gives it paths to delete; only of files no message has"),
    "public.hub_attachment_slot": (0, 0, 0, "a channel the bot is in; no bot is in a direct message"),
    "public.hub_bootstrap": (4, 0, 0, "one's own workspace, or a new one with its ordinary channel"),
    "public.hub_bot_attachment": (0, 0, 0, "a channel the bot is in; no bot is in a direct message"),
    "public.hub_bot_channels": (0, 0, 0, "the channels the bot is in; no bot is in a direct message"),
    "public.hub_bot_people": (9, 1, 0,
        "the channels the bot is in; no bot is in a direct message, and owner and admins count only in an ordinary one"),
    "public.hub_bot_read": (2, 0, 0, "a channel the bot is in; no bot is in a direct message. 'owner' is a word for the sender"),
    "public.hub_cancel_approval": (0, 0, 0, "only a request one made oneself; there is no approval in a direct message"),
    "public.hub_connect_create": (1, 0, 0, "hub_pair_approve refuses a direct message"),
    "public.hub_create_channel": (2, 0, 0,
        "where the bot is; no bot is in a direct message. That a name is taken tells nothing while its name is random"),
    "public.hub_create_workspace": (0, 0, 0, "a new workspace and its first, ordinary channel"),
    "public.hub_decide_approval": (2, 0, 1,
        "who can't read the channel is told there is no such request; there is no approval in a direct message either"),
    "public.hub_delete_account": (7, 0, 0, "deletes workspaces the person owns, and leaves the others; shows and logs no channel"),
    "public.hub_delete_account_done": (0, 0, 0, "counts files of workspaces that are gone; names none"),
    "public.hub_delete_account_look": (6, 0, 0,
        "for who runs the hub, not a page: counts all messages of a workspace, in direct messages too. Text is not told, and the "
        "names only of 🔒 channels, which a direct message can't be (channels_dm_check)"),
    "public.hub_delete_agent": (1, 0, 0, "takes a bot out of its channels; no bot is in a direct message"),
    "public.hub_delete_channel": (3, 0, 1, "P0002 for a direct message, from channel_to_manage"),
    "public.hub_e2e_grants": (0, 0, 0, "a channel the bot is in; no bot is in a direct message, nor is one 🔒"),
    "public.hub_e2e_key": (1, 0, 0, "keys of the bot itself; names no channel"),
    "public.hub_enable_hosted_echo": (0, 0, 0, "hosted_echo_add passes over what is not an ordinary channel"),
    "public.hub_event_attachments": (0, 0, 0, "what a bot was sent, with its key; no bot is in a direct message"),
    "public.hub_event_files": (0, 0, 0,
        "what a bot was sent, with its key; no bot is in a direct message. Other messages only of that channel, while the bot is in it"),
    "public.hub_file": (0, 0, 0,
        "the api alone calls it, with the path of a file it has already looked up as the person or the bot; it asks nobody, so a new caller"
        " must"),
    "public.hub_file_arrived": (0, 0, 0, "notes that an upload ended; shows nothing"),
    "public.hub_file_move_end": (0, 0, 0,
        "the key and lock of moving the files; the api calls it while it moves one, and shows nobody anything"),
    "public.hub_file_move_next": (0, 0, 0,
        "takes the key of the job that moves files, whichever channel they are of; no person gets the answer"),
    "public.hub_file_moved": (0, 0, 0, "the key and lock of moving the files; the api calls it while it moves one, and shows nobody anything"),
    "public.hub_file_new": (0, 0, 0, "notes an upload the api has allowed; shows nothing"),
    "public.hub_file_objects": (0, 0, 0,
        "the api alone calls it, with the path of a file it has already looked up as the person or the bot; it asks nobody, so a new caller"
        " must"),
    "public.hub_file_orphans": (0, 0, 0, "takes the key of the clean-up job, and gives it paths to delete; only of files nothing uses"),
    "public.hub_files_gone": (0, 0, 0, "forgets files the api has deleted; shows nothing"),
    "public.hub_files_in_r2": (0, 0, 0,
        "the api alone calls it, with the path of a file it has already looked up as the person or the bot; it asks nobody, so a new caller"
        " must"),
    "public.hub_heartbeat": (0, 0, 0, "how many events wait for the bot itself; no bot is in a direct message"),
    "public.hub_invite_mine": (1, 0, 0, "one's own invite codes, and whether one's bot has answered; names no channel"),
    "public.hub_invite_take_back": (1, 0, 0, "one's own invite codes; names no channel"),
    "public.hub_mcp_subscribe": (0, 0, 0, "a channel the bot is in (mcp_subscription_channel); no bot is in a direct message"),
    "public.hub_mcp_subscribe_check": (0, 0, 0, "a channel the bot is in (mcp_subscription_channel); no bot is in a direct message"),
    "public.hub_mcp_token_for": (0, 0, 0, "calls mcp_token_for, which is below"),
    "public.hub_mcp_webhook_claim": (1, 0, 0, "only channels the bot is in at this moment; no bot is in a direct message"),
    "public.hub_message_attachments": (0, 0, 0,
        "files of the messages it is given; the api, mcp and connector_sync give it only what the hub just returned to that bot. It asks "
        "nobody, so a new caller must"),
    "public.hub_own_workspace": (2, 0, 0, "one's own workspace, or a new one with its ordinary channel"),
    "public.hub_pair_approve": (3, 1, 0, "a direct message is refused as not in the workspace"),
    "public.hub_plan_choose": (4, 0, 0, "a person's own plan; a notice about it goes to an ordinary channel (plan_tell)"),
    "public.hub_plan_leave": (0, 0, 0, "a person's own plan; a notice about it goes to an ordinary channel (plan_tell)"),
    "public.hub_plan_status": (5, 0, 0, "one's own plan and how many tasks are open; names no channel"),
    "public.hub_plan_trial": (0, 0, 0, "a person's own plan; a notice about it goes to an ordinary channel (plan_tell)"),
    "public.hub_poll": (2, 0, 0, "what a bot was sent, with its key; no bot is in a direct message"),
    "public.hub_push_claim": (0, 5, 0,
        "push_why_not drops what somebody can no longer read; a direct message goes as 'dm', without the channel's name"),
    "public.hub_push_result": (0, 0, 0, "takes the sender's key, and notes whether one notification went out; returns nothing"),
    "public.hub_reassign_task": (2, 0, 0,
        "can_reassign_task leaves the owner and admins out of a direct message; there is no task in one either"),
    "public.hub_register": (0, 0, 0, "the channels the bot is in; no bot is in a direct message"),
    "public.hub_remove_member": (4, 0, 0, "the person loses their place in direct messages too; only the person is logged, no channel"),
    "public.hub_report_status": (0, 0, 0, "what a bot was sent, with its key; no bot is in a direct message"),
    "public.hub_request_approval": (4, 0, 2, "messages_dm refuses the request in a direct message; approvers must be able to read the channel"),
    "public.hub_revoke_connector": (1, 0, 0, "ends a bot's connection, and logs how many events it had; no bot is in a direct message"),
    "public.hub_send_message": (3, 0, 0, "a channel the bot is in; no bot is in a direct message"),
    "public.hub_send_task": (0, 0, 0, "hub_send_message with a task: a channel the bot is in; no bot is in a direct message"),
    "public.hub_set_bot_audience": (6, 0, 0, "what waits for one bot; no bot is in a direct message"),
    "public.hub_set_bot_duty": (2, 0, 0, "a channel the bot is in, else P0002; no bot is in a direct message"),
    "public.hub_set_bot_permission": (2, 1, 0, "a direct message is P0002, channel not found"),
    "public.hub_set_channel_brief": (1, 1, 0, "a direct message is P0002, channel not found"),
    "public.hub_set_human_only": (3, 0, 0, "what waits for one bot; no bot is in a direct message"),
    "public.hub_set_icon": (2, 0, 0, "the picture of a bot; names no channel"),
    "public.hub_set_member_channels": (2, 2, 0,
        "a direct message in the list is passed over, and one that is not in it stays; neither is told or logged"),
    "public.hub_summary_open": (0, 0, 0, "summary_message refuses who can't read the message, and every direct message"),
    "public.hub_summary_save": (0, 0, 0, "summary_message refuses who can't read the message, and every direct message"),
    "public.hub_sweep": (0, 0, 0, "ends what bots left waiting, and returns two counts; no bot is in a direct message"),
    "public.hub_task_claim": (0, 0, 0, "there is no task in a direct message"),
    "public.hub_task_decide": (0, 0, 0, "task_for_person asks person_in_channel; there is no task in a direct message"),
    "public.hub_task_delete": (0, 0, 0, "task_for_person asks person_in_channel; there is no task in a direct message"),
    "public.hub_task_edit": (1, 0, 0, "task_for_person asks person_in_channel; there is no task in a direct message"),
    "public.hub_task_give": (0, 0, 0, "task_for_person asks person_in_channel; there is no task in a direct message"),
    "public.hub_task_list": (0, 0, 0, "tasks of channels the bot is in; there is no task in a direct message"),
    "public.hub_task_report": (1, 0, 1, "a task of a channel the bot is in; there is no task in a direct message"),
    "public.hub_task_sweep": (1, 0, 0, "tasks that are overdue, and bots over their plan; there is no task in a direct message"),
    "public.hub_upsert_session": (0, 0, 0, "a channel the bot is in; no bot is in a direct message"),
    "public.hub_workspace_invite_accept": (8, 0, 0,
        "puts somebody in the channels of the invitation: hub_workspace_invite_create takes ordinary ones only"),
    "public.hub_workspace_invite_create": (15, 1, 0, "a direct message is refused as not in the workspace"),
    "public.hub_workspace_invite_list": (4, 0, 0, "names the channels of an invitation: hub_workspace_invite_create takes ordinary ones only"),
    "public.hub_workspace_invite_look": (4, 0, 0, "names the channels of the invitation: hub_workspace_invite_create takes ordinary ones only"),
    "public.my_dms": (2, 4, 1, "only conversations one is in and has not left; who else is in those, and how many messages are new"),
    "public.my_workspaces": (8, 0, 1, "one's own workspaces; something new in a direct message counts only for who is in it (can_read_channel)"),
    "public.push_state": (0, 0, 0, "one's own settings, and the channels one has muted oneself"),
    "public.search_messages": (0, 1, 0, "with the reader's own rights, so messages_select decides; without p_dms only ordinary channels"),
    "public.task_list": (0, 0, 0, "channels from my_task_channels: ordinary ones only"),
    "public.thread_seen": (1, 0, 1, "refuses unless can_read_channel; keeps only how far one has read oneself"),
}

# The functions are those of this product: in public or private, or of the same owner.
QUERY = """set local search_path = '';
select json_build_object(
  'functions', (select json_agg(json_build_object('name', n.nspname || '.' || p.proname, 'head', concat_ws(' ', p.proname, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
                    (select string_agg(distinct t.tgrelid::regclass::text, ' ') from pg_trigger t where t.tgfoid = p.oid)),
                  'called', p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype) and (
                    p.prosecdef and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
                    or n.nspname = 'public' and has_function_privilege('service_role', p.oid, 'execute')),
                  'body', p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), '')) order by 1)
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
                where (n.nspname in ('public', 'private') or p.proowner = (select c.relowner from pg_class c where c.oid = 'public.channels'::regclass))
                  and p.prokind in ('f', 'p') and l.lanname not in ('c', 'internal')
                  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')),
  'policies', (select json_agg(json_build_object('name', 'policy ' || p.polname || ' on ' || p.polrelid::regclass, 'table', p.polrelid::regclass::text, 'lets_in', p.polpermissive,
                  'body', concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)))) from pg_policy p),
  'views', (select coalesce(json_agg(json_build_object('name', c.oid::regclass::text, 'body', pg_get_viewdef(c.oid))), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where c.relkind in ('v', 'm') and not coalesce((select o.option_value::boolean from pg_options_to_table(c.reloptions) o where o.option_name = 'security_invoker'), false)
               and (n.nspname in ('public', 'private') or c.relowner = (select x.relowner from pg_class x where x.oid = 'public.channels'::regclass))
               and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')),
  'tables', (select json_agg(json_build_object('name', c.oid::regclass::text, 'open', not c.relrowsecurity and (
                 has_any_column_privilege('authenticated', c.oid, 'select') or has_any_column_privilege('anon', c.oid, 'select')))) from pg_class c
              where c.relkind in ('r', 'p') and (c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
                or c.relowner = (select x.relowner from pg_class x where x.oid = 'public.channels'::regclass)) and (
                c.oid in ('public.channels'::regclass, 'public.messages'::regclass, 'private.files'::regclass)
                or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname in ('channel_id', 'message_id') and not a.attisdropped)
                or exists (select 1 from pg_constraint f where f.conrelid = c.oid and f.contype = 'f'
                             and f.confrelid in ('public.channels'::regclass, 'public.messages'::regclass, 'private.dms'::regclass)))),
  'others', (select coalesce(json_agg(x.name), '[]') from (
      select 'operator ' || o.oid::regoperator as name, o.oprowner as owner, 'pg_operator'::regclass as class, o.oid from pg_operator o
      union all select 'aggregate ' || p.oid::regprocedure, p.proowner, 'pg_proc'::regclass, p.oid from pg_proc p where p.prokind in ('a', 'w')
      union all select 'rule ' || u.rulename || ' on ' || u.ev_class::regclass, c.relowner, 'pg_rewrite'::regclass, u.oid
        from pg_rewrite u join pg_class c on c.oid = u.ev_class where u.rulename <> '_RETURN') x
     where x.owner = (select c.relowner from pg_class c where c.oid = 'public.channels'::regclass)
       and not exists (select 1 from pg_depend d where d.classid = x.class and d.objid = x.oid and d.deptype = 'e')),
  'not_in_e2e', (select json_agg(t.tgrelid::regclass::text || case when t.tgtype & 4 > 0 and t.tgtype & 2 > 0 and t.tgenabled = 'O' then '' else ' (not before insert)' end)
                   from pg_trigger t where t.tgfoid = 'private.not_in_e2e()'::regprocedure));
"""
# A channel, or what is said in one.
CHANNEL = re.compile(r"channel|message|approval|deliver(?:y|ies)|attachment|(?<![a-z])dms?(?![a-z])", re.I)
SAYS_ROLE = r"'(?:owner|admin|member)'|\bowner_id\b|(?<!auth\.)\brole\b|\bworkspace_role\b|\bworkspace_members\b"
KIND = re.compile(r"'dm'|\bkind(?:::\w+|\))*\s*(?:=|<>|!=|(?:not\s+)?in\s*\(|is\s+(?:not\s+)?distinct\s+from)\s*'channel'|\bis_dm\"?\s*\(|\b(?:dms|dm_members)\b", re.I)
# Who is in the channel. For a direct message each answers by that alone, or with no (channel_kind.sql).
ASKS = {"private.can_read_channel", "private.can_post_channel", "private.person_in_channel", "private.can_read_tasks",
        "private.is_channel_manager", "private.channel_to_manage"}
# These mention a channel, and say who manages it.
MANAGERS = {"private.is_channel_manager", "private.channel_to_manage"}
# What a bot wants to be sent: it names a channel the bot is in, and holds nothing of it.
NOTHING_OF_ONE = {"private.mcp_subscriptions"}
# Not ours, and a policy on them can let somebody at a file, or at what Realtime sends.
ELSEWHERE = {"storage.objects", "realtime.messages"}


def bare(sql):
    """Without comments; what is quoted stays."""
    return re.sub(r"(\bE'(?:[^'\\]|\\.|'')*'|'(?:[^']|'')*'|\$(\w*)\$.*?\$\2\$)|--[^\n]*|/\*.*?\*/", lambda m: m[1] or " ", sql, flags=re.S | re.I)


def unquoted(sql):
    return re.sub(r"'(?:[^']|'')*'", "''", sql)


def calls(names):
    """A call of one of them."""
    return "|".join(rf'\b{re.escape(n.split(".")[1])}"?\s*\(' for n in sorted(names)) or "(?!)"


def found(before=""):
    """name: (mentions of what somebody is in the workspace, of the kind, questions who is in the channel), and what the
    rules need. `before` is run first; nothing of it stays."""
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=f"begin;\n{before}\n{QUERY}\nrollback;\n", capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr.strip() or f"psql failed with exit code {r.returncode}")
    db = json.loads(r.stdout)
    functions, called = {}, set()
    for f in db["functions"]:  # two of the same name are read as one
        head, body = functions.get(f["name"], ("", ""))
        functions[f["name"]] = (head + " " + f["head"], body + "\n" + bare(f["body"]))
        if f["called"]:
            called.add(f["name"])
    views = {v["name"] for v in db["views"]}
    inside = {t["name"] for t in db["tables"]} - set(db["not_in_e2e"]) - NOTHING_OF_ONE
    content = re.compile(rf"\b(?:{'|'.join(re.escape(n.split('.')[-1]) for n in sorted(inside | views))})\b", re.I)

    short = {}
    for name in functions:
        short.setdefault(name.split(".")[1].lower(), set()).add(name)
    uses = {name: {n for word in re.findall(r'\b(\w+)"?\s*\(', body) for n in short.get(word.lower(), ())} - {name}
            for name, (_, body) in functions.items()}

    plain = {name for name, (head, body) in functions.items() if not CHANNEL.search(head + unquoted(body))}
    helpers = MANAGERS | {name for name in plain if re.search(SAYS_ROLE, " ".join(functions[name]), re.I)}
    while more := {name for name in plain - helpers if uses[name] & helpers}:
        helpers |= more
    role = re.compile(f"{SAYS_ROLE}|{calls(helpers)}", re.I)
    asks = re.compile(calls(ASKS), re.I)

    reaches = {name for name, (_, body) in functions.items() if content.search(body)} - ASKS
    while more := {name for name in functions.keys() - reaches - ASKS if uses[name] & reaches}:
        reaches |= more

    def count(body):
        return len(role.findall(body)), len(KIND.findall(body)), len(asks.findall(body))

    there = {}
    for name, (head, body) in functions.items():
        n = count(body)
        twin = name not in ASKS and short[name.split(".")[1].lower()] & ASKS  # a call of it would count as a question
        if twin or n[1] or (n[0] and (CHANNEL.search(head + body) or content.search(body))) or (name in called & reaches and not n[2]):
            there[name] = n
    for p in db["policies"]:
        n = count(p["body"])
        # Only members see the row of a workspace, so to look for it is to ask for a member.
        n = (n[0] + len(re.findall(r"\b(?:from|join)\s+\(*public\.workspaces\b", p["body"], re.I)), *n[1:])
        if n[0] or n[1] or p["table"] in ELSEWHERE or (p["lets_in"] and p["table"] in inside and not n[2]):
            there[p["name"]] = n
    for v in db["views"]:
        there["view " + v["name"]] = count(v["body"])
    return there, db["not_in_e2e"], sorted([t["name"] for t in db["tables"] if t["open"]] + db["others"])


# Made, looked at and rolled back with the scan: each has to be found, or not.
FAKES = """
set local lock_timeout = '5s';
create table private.fake_notes (channel_id uuid, body text);
alter table private.fake_notes enable row level security;
create policy fake_member on private.fake_notes for select to authenticated using (private.is_workspace_member(channel_id));
create policy fake_anyone on private.fake_notes for select to authenticated using (body <> '');
create policy fake_fine on private.fake_notes for select to authenticated using (private.can_read_channel(channel_id));
create table private.fake_open (message_id uuid, body text);
grant select on private.fake_open to authenticated;

create function private.fake_boss(w uuid) returns boolean language sql security definer set search_path = '' as
  $$ select exists (select 1 from public.workspaces x where x.id = w and x.owner_id = auth.uid()) $$;
create function private.fake_boss_2(w uuid) returns boolean language sql security definer set search_path = '' as $$ select private.fake_boss(w) $$;
create function private.fake_boss_3(w uuid) returns boolean language sql security definer set search_path = '' as $$ select private.fake_boss_2(w) $$;
create function private.fake_in(w uuid) returns boolean language sql security definer set search_path = '' as
  $$ select private.is_workspace_member(w) $$;
create function private.fake_read(c uuid) returns bigint language sql security definer set search_path = '' as
  $$ select count(*) from public.messages m where m.channel_id = c $$;
create function private.fake_rank(r public.workspace_role) returns integer language sql immutable as $$ select length(r::text) $$;
create view private.fake_view as select m.id, m.body from public.messages m;
create view private.fake_view_invoker with (security_invoker = true) as select m.id from public.messages m;
create materialized view private.fake_view_kept as select m.channel_id from public.messages m with no data;

do $do$
declare
  f record;
begin
  for f in select * from (values
    ('one_layer', 'private.fake_boss(m.workspace_id)'),
    ('two_layers', 'private.fake_boss_2(m.workspace_id)'),
    ('three_layers', 'private.fake_boss_3(m.workspace_id)'),
    ('quoted', '"private"."fake_boss_2" (m.workspace_id)'),
    ('role_text', 'exists (select 1 from private.workspace_people w where w.role::text = $a$ow$a$ || $a$ner$a$)'),
    ('role_any', 'exists (select 1 from private.workspace_people w where w.role = any (array[$a$x$a$]))'),
    ('role_in', 'exists (select 1 from private.workspace_people w where w.role in ($a$x$a$))'),
    ('role_not', 'exists (select 1 from private.workspace_people w where w.role <> $a$x$a$)'),
    ('role_member', ' ''member'' <> (select w.standing from private.workspace_people w)'),
    ('role_cast', '(select w.standing from private.workspace_people w) >= $a$x$a$::public.workspace_role'),
    ('role_rank', 'private.fake_rank((select w.standing from private.workspace_people w)) >= 2'),
    ('role_at_least', 'private.role_at_least((select w.standing from private.workspace_people w), $a$x$a$)'),
    ('member', 'private.is_workspace_member(m.workspace_id)'),
    ('members_table', 'exists (select 1 from public.workspace_members w where w.workspace_id = m.workspace_id and w.user_id = auth.uid())'),
    ('member_wrapped', 'private.fake_in(m.workspace_id)'),
    ('member_and_asks', 'private.can_read_channel(m.channel_id) or private.is_workspace_member(m.workspace_id)'),
    ('anyone', 'true'),
    ('kind', '(select c.kind::text from public.channels c where c.id = m.channel_id) in (''dm'')'),
    ('dm_members', 'exists (select 1 from public.dm_members d where d.channel_id = m.channel_id)'),
    ('fine', 'private.can_read_channel(m.channel_id)')
  ) x (name, condition) loop
    execute format('create function public.fake_%s() returns setof text language plpgsql security definer as %L', f.name,
      'begin return query select m.body from public.messages m where ' || f.condition || '; end');
    execute format('revoke all on function public.fake_%1$s() from public, anon; grant execute on function public.fake_%1$s() to authenticated', f.name);
  end loop;
end
$do$;
create function public.fake_through(c uuid) returns bigint language sql security definer set search_path = '' as $$ select private.fake_read(c) $$;
create function public.fake_through_view() returns bigint language sql security definer set search_path = '' as $$ select count(*) from private.fake_view_kept $$;
create function public.fake_api(c uuid) returns bigint language sql set search_path = '' as $$ select private.fake_read(c) $$;
revoke all on function public.fake_api(uuid), private.fake_read(uuid) from public, anon, authenticated;
grant execute on function public.fake_through(uuid), public.fake_through_view() to authenticated;
grant execute on function public.fake_api(uuid) to service_role;
create function public.can_read_channel() returns boolean language sql as $$ select true $$;
create aggregate private.fake_all(uuid) (sfunc = array_append, stype = uuid[]);
create policy fake_sees_workspace on private.fake_notes for select to authenticated
  using (private.can_read_channel(channel_id) or exists (select 1 from public.workspaces w where w.id = channel_id));
create function public.fake_sum(a integer) returns integer language sql as $$ select a + 1 -- not of a message, or its 'owner'
$$;
"""
# What it is found by: 0 and 1 are mentions of what somebody is in the workspace, and of the kind; None that it asks nothing.
FOUND = {
    "a helper that looks at the role": ("public.fake_one_layer", 0),
    "... through another": ("public.fake_two_layers", 0),
    "... through two others": ("public.fake_three_layers", 0),
    "... with its name in quotes": ("public.fake_quoted", 0),
    "role::text": ("public.fake_role_text", 0),
    "role = any": ("public.fake_role_any", 0),
    "role in": ("public.fake_role_in", 0),
    "role <>": ("public.fake_role_not", 0),
    "<> 'member'": ("public.fake_role_member", 0),
    "::workspace_role": ("public.fake_role_cast", 0),
    "a number made of the role": ("public.fake_role_rank", 0),
    "role_at_least": ("public.fake_role_at_least", 0),
    "a function that asks only for a member of the workspace": ("public.fake_member", 0),
    "... from the table": ("public.fake_members_table", 0),
    "... through a helper": ("public.fake_member_wrapped", 0),
    "... or for who is in the channel": ("public.fake_member_and_asks", 0),
    "a function for pages that asks nothing": ("public.fake_anyone", None),
    "... and reads through another": ("public.fake_through", None),
    "... and through a view": ("public.fake_through_view", None),
    "... for the api, without security definer": ("public.fake_api", None),
    "kind::text in": ("public.fake_kind", 1),
    "the people of a direct message": ("public.fake_dm_members", 1),
    "another function with the name of one that answers it": ("public.can_read_channel", None),
    "a policy that asks only for a member of the workspace": ("policy fake_member on private.fake_notes", 0),
    "... by whether one sees the workspace": ("policy fake_sees_workspace on private.fake_notes", 0),
    "a policy that asks nothing": ("policy fake_anyone on private.fake_notes", None),
    "a view of messages": ("view private.fake_view", None),
    "a materialized view": ("view private.fake_view_kept", None),
}


def line(name, n, why):
    """As it stands in REVIEWED."""
    one = f'    "{name}": ({n[0]}, {n[1]}, {n[2]}, "{why}"),'
    if len(one) <= 145:
        return one
    rows = textwrap.wrap(why, 130, break_on_hyphens=False, drop_whitespace=False)
    return f'    "{name}": ({n[0]}, {n[1]}, {n[2]},\n' + "\n".join(f'        "{row}"' for row in rows) + "),"


def prove(before):
    """That the scan finds what it says, in the transaction that makes the fakes."""
    there, _, unguarded = found(FAKES)
    fakes = there.keys() - before.keys()
    for what, (name, by) in FOUND.items():
        check(f"found: {what}", name in fakes and (there[name][by] > 0 if by is not None else there[name] == (0, 0, 0)), there.get(name))
    extra = sorted(fakes - {name for name, _ in FOUND.values()})
    check("not found: what asks who is in the channel, adds two numbers, or reads with the reader's own rights", not extra, extra)
    check("found: a table without row policies, and an aggregate", unguarded == ["aggregate private.fake_all(uuid)", "private.fake_open"], unguarded)
    # One that was read, and stops asking.
    there, _, _ = found("""do $$ begin execute replace(pg_get_functiondef('public.thread_seen'::regproc), 'not private.can_read_channel(m.channel_id)', 'false'); end $$;""")
    check("found: one that was read and no longer asks who is in the channel", there["public.thread_seen"] != before["public.thread_seen"])
    check("... and nothing of it stays", found()[0] == before)


def main():
    there, closed, unguarded = found()
    if sys.argv[1:] == ["list"]:
        for name, n in sorted(there.items()):
            print(line(name, n, REVIEWED.get(name, (0, 0, 0, "?"))[3]))
        return

    here = "supabase/tests/channel_kind_functions.py"
    how = f"`python3 {here} list` prints the lines"
    new = sorted(there.keys() - REVIEWED.keys())
    check("every place where somebody who is not in a direct message could get at it was read", not new,
          f"not in the list: {', '.join(new)}. Whoever is not in a direct message, the workspace's owner and admins too, must not read, "
          f"change or hear of it there. Make it so (private.can_read_channel or person_in_channel; private.is_dm, or kind = 'channel'), "
          f"then add it to {here} with the reason; {how}")
    gone = sorted(REVIEWED.keys() - there.keys())
    check("... and each is still there", not gone,
          f"gone, or it no longer mentions them: {', '.join(gone)}. If it was to keep a direct message closed, put that back; "
          f"else take it out of {here}")
    for what, i in (("what somebody is in the workspace", 0), ("the kind of a channel", 1), ("who is in the channel", 2)):
        other = [f"{n} ({REVIEWED[n][i]} times when it was read, now {there[n][i]})"
                 for n in sorted(there.keys() & REVIEWED.keys()) if there[n][i] != REVIEWED[n][i]]
        check(f"... and mentions {what} as often as when it was read", not other,
              f"changed: {', '.join(other)}. Read it again with a direct message in mind, then correct the number and the reason in {here}; {how}")
    check("every reason is written down", all(len(why) > 9 for *_, why in REVIEWED.values()))
    want = {"channel_briefs", "goals", "message_reactions", "session_mappings", "tasks"}
    check("no task, goal, brief or session in a direct message: private.not_in_e2e is asked before each", {c.removeprefix("public.") for c in closed} == want, closed)
    check("every table with what is in a channel has row policies, or pages can't read it; and no operator, aggregate or rule of ours, which "
          "this does not look into", not unguarded, unguarded)
    prove(there)

    print(f"\n{len(there)} places, {sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
