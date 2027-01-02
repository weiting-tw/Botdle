"""The place that was forgotten: who is an owner or admin of a workspace is let into its channels, and must not be let
into a direct message (20270102030000_channel_kind). This lists, from the catalog, every function and rule where the two
could meet, and compares it with the ones that were read for it, below.

  listed   a function of public or private that mentions a channel or its messages (or is the trigger of such a table)
           and being an owner or admin, or that asks which kind of channel it is; a policy or view that mentions either
  fails    one that is not below, one below that is gone, and one where the number of mentions is another: read it
           again with a direct message in mind, and write down here what is true now
  rules    what the reasons below rest on: no table takes a task, goal, brief or session of a direct message

An owner or admin: 'owner', 'admin', owner_id, role = 'member', and a call of any function that says so itself without
mentioning a channel. Those are looked up, so a new one counts at once. Comments don't count.
Whether the reasons hold is for channel_kind.sql. Reads only. Standard library only.

    PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' python3 supabase/tests/channel_kind_functions.py

What it needs: a database with every migration applied. `... channel_kind_functions.py list` prints what there is.
"""
import json
import os
import re
import shlex
import subprocess
import sys

from member_removal_race import check, results

PSQL = shlex.split(os.environ.get("PSQL", "psql postgresql://postgres:postgres@127.0.0.1:54322/postgres"))

# name: (mentions of an owner or admin, mentions of the kind, why a direct message is safe there)
REVIEWED = {
    "policy agents_insert on public.agents": (1, 0, "a bot of the workspace; it says nothing of a channel"),
    "policy agents_insert_owner_audience on public.agents": (1, 0, "'owner' is who the bot listens to, not a role"),
    "policy agents_select on public.agents": (1, 0, "bots; the owner and admins see every one, and none is in a direct message"),
    "policy agents_update on public.agents": (2, 0, "a bot of the workspace; it says nothing of a channel"),
    "policy audit_log_select on public.audit_log": (1, 0,
        "the owner and admins read all of it, so nothing may log a direct message: what logs a channel needs one to manage, a bot or a "
        "task"),
    "policy channel_members_delete on public.channel_members": (1, 0,
        "nobody manages a direct message; channel_members_delete_no_dm also refuses leaving one"),
    "policy channel_members_delete_no_dm on public.channel_members": (0, 1, "refuses it for everyone"),
    "policy channel_members_insert on public.channel_members": (1, 0, "nobody manages a direct message"),
    "policy channel_members_update on public.channel_members": (2, 0, "nobody manages a direct message"),
    "policy channels_insert_no_dm on public.channels": (0, 1, "a page can't make one"),
    "policy channels_no_dm on public.channels": (0, 1, "nobody reads the row, also not who is in it"),
    "policy channels_update on public.channels": (2, 0, "nobody manages a direct message"),
    "policy workspaces_delete on public.workspaces": (1, 0, "the workspace goes with all there is in it; nothing is shown"),
    "policy workspaces_insert on public.workspaces": (1, 0, "the workspace only"),
    "policy workspaces_select on public.workspaces": (1, 0, "the workspace only"),
    "private.add_channel_creator": (1, 0, "makes the creator its admin; a direct message has no created_by (channels_dm_check)"),
    "private.bot_audience_end": (3, 0, "what waits for one bot, and its owner; no bot is in a direct message"),
    "private.bot_channel_rule": (1, 0, "who owns a bot that wants to create channels; names none"),
    "private.bots_in_turn": (1, 0, "locks for a bot that is about to post; no bot is in a direct message"),
    "private.bots_leave_with_owner": (1, 0, "takes bots out of channels their owner left; no bot is in a direct message"),
    "private.can_post_channel": (2, 2,
        "owner and admins only in an ordinary channel; in a direct message who is in it, while someone else is. 'admin' is also a "
        "permission"),
    "private.can_read_channel": (1, 1, "owner and admins only in an ordinary channel"),
    "private.can_reassign_task": (1, 1, "owner and admins not in a direct message; there is no task in one either"),
    "private.can_see_agent": (1, 0, "bots, not channels; sharing a direct message shows none, as none is in it"),
    "private.channel_limits_check": (1, 0,
        "a page that changes limits must first pass the policy channels_update, which nobody does for a direct message"),
    "private.channel_members_dm": (0, 1, "refuses everyone in a direct message"),
    "private.channel_members_e2e": (2, 0, "only in a 🔒 channel, which a direct message can't be (channels_dm_check); 'admin' is a permission"),
    "private.channel_members_paused": (1, 0, "only in a paused channel, which a direct message can't be (channels_dm_check)"),
    "private.channel_must_stay": (0, 1, "counts ordinary channels only"),
    "private.channel_roster": (2, 0, "the bots of a channel and who owns them: none in a direct message. Who may ask is checked by its callers"),
    "private.channel_to_manage": (2, 1, "P0002 for a direct message, for everyone"),
    "private.e2e_managers": (1, 0, "only in a 🔒 channel, which a direct message can't be (channels_dm_check); 'admin' is a permission"),
    "private.e2e_sole_manager": (1, 0,
        "only 🔒 channels, which a direct message can't be (channels_dm_check); owner_id leaves out the workspaces that go with the account"),
    "private.e2e_store_grant": (3, 0, "only in a 🔒 channel, which a direct message can't be; 'admin' is a permission"),
    "private.hosted_echo_add": (2, 1, "passes over what is not an ordinary channel; for a new echo, hub_pair_approve refuses it"),
    "private.hosted_echo_run": (1, 0, "answers what the built-in bot was sent; no bot is in a direct message"),
    "private.is_channel_manager": (2, 1, "false for a direct message, for everyone"),
    "private.is_dm": (0, 1, "the question itself: yes or no, for an id one has to know"),
    "private.mcp_token_for": (1, 0, "puts the bot in the channel named general, and hub_pair_approve refuses a direct message"),
    "private.messages_dispatch": (2, 0, "who owns a bot that was not woken, in the log of that message; only who reads the channel sees that"),
    "private.messages_dm": (0, 1, "only people's text and files; who writes must be in it, whatever their role"),
    "private.messages_people": (2, 0, "names and calls only people who can read the channel (person_in_channel)"),
    "private.messages_start": (2, 0, "who a bot's message is for; no bot is in a direct message"),
    "private.messages_task_limit": (3, 0, "how many tasks the workspace's owner has open; the message is refused in a direct message"),
    "private.my_task_channels": (1, 1, "ordinary channels only"),
    "private.not_in_e2e": (0, 1, "refuses a brief, session, task or goal in a direct message, whoever writes it"),
    "private.person_in_channel": (2, 2,
        "owner and admins only in an ordinary channel; in a direct message who is in it, and to post while someone else is. 'admin' is "
        "also a permission"),
    "private.plan_blocks": (1, 0, "which bots of a person their plan pauses; names no channel"),
    "private.plan_notice": (1, 0, "a notice where a bot just posted; no bot is in a direct message"),
    "private.plan_tell": (2, 1, "the notice goes to an ordinary channel"),
    "private.push_decides": (1, 1, "owner and admins not in a direct message; there is no approval in one either"),
    "private.push_who": (4, 0, "who wrote a message, for a notification; push_why_not asks person_in_channel first"),
    "private.readers_gone": (2, 1, "owner and admins count as readers only in an ordinary channel"),
    "private.revoke_connector": (1, 0, "'owner' is who did it, in the log of what a bot was sent; no bot is in a direct message"),
    "private.summary_message": (0, 1, "refuses a direct message, also to who is in it"),
    "private.task_confirmer": (1, 1, "the workspace's owner only in an ordinary channel"),
    "private.task_delete": (3, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.task_give": (1, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.task_require_manager": (1, 1, "owner and admins not in a direct message; there is no task in one either"),
    "private.task_skip_delivery": (2, 0, "'owner' is who did it, in the log; there is no task in a direct message"),
    "private.tasks_limit": (8, 0, "counts unfinished tasks of the workspace's owner; there is none in a direct message"),
    "private.waiting_on_me": (1, 1, "ordinary channels only"),
    "private.workspace_make": (1, 0, "owner_id of a new workspace, and its first, ordinary channel"),
    "public.audit_people": (1, 1, "for the owner and admins: whoever wrote only in direct messages gets no name from it"),
    "public.e2e_joinable": (1, 0, "only in a 🔒 channel, which a direct message can't be; 'admin' is a permission"),
    "public.hub_archive_channel": (1, 0, "P0002 for a direct message, from channel_to_manage"),
    "public.hub_bot_people": (2, 1, "the channels the bot is in; no bot is in a direct message, and owner and admins count only in an ordinary one"),
    "public.hub_bot_read": (1, 0, "a channel the bot is in; no bot is in a direct message. 'owner' is a word for the sender"),
    "public.hub_connect_create": (1, 0, "hub_pair_approve refuses a direct message"),
    "public.hub_create_channel": (2, 0,
        "where the bot is; no bot is in a direct message. That a name is taken tells nothing while its name is random"),
    "public.hub_decide_approval": (1, 0,
        "who can't read the channel is told there is no such request; there is no approval in a direct message either"),
    "public.hub_delete_account": (5, 0, "deletes workspaces the person owns, and leaves the others; shows and logs no channel"),
    "public.hub_delete_account_look": (4, 0,
        "for who runs the hub, not a page: counts all messages of a workspace, in direct messages too. Text is not told, and the names "
        "only of 🔒 channels, which a direct message can't be (channels_dm_check)"),
    "public.hub_delete_agent": (1, 0, "takes a bot out of its channels; no bot is in a direct message"),
    "public.hub_delete_channel": (2, 0, "P0002 for a direct message, from channel_to_manage"),
    "public.hub_pair_approve": (3, 1, "a direct message is refused as not in the workspace"),
    "public.hub_plan_status": (1, 0, "one's own plan and how many tasks are open; names no channel"),
    "public.hub_reassign_task": (1, 0, "can_reassign_task leaves the owner and admins out of a direct message; there is no task in one either"),
    "public.hub_remove_member": (1, 0, "the person loses their place in direct messages too; only the person is logged, no channel"),
    "public.hub_request_approval": (2, 0, "messages_dm refuses the request in a direct message; approvers must be able to read the channel"),
    "public.hub_send_message": (2, 0, "a channel the bot is in; no bot is in a direct message"),
    "public.hub_set_bot_duty": (2, 0, "a channel the bot is in, else P0002; no bot is in a direct message"),
    "public.hub_set_bot_permission": (2, 1, "a direct message is P0002, channel not found"),
    "public.hub_set_channel_brief": (1, 1, "a direct message is P0002, channel not found"),
    "public.hub_set_human_only": (2, 0, "what waits for one bot; no bot is in a direct message"),
    "public.hub_set_member_channels": (1, 2,
        "a direct message in the list is passed over, and one that is not in it stays; neither is told or logged"),
    "public.hub_task_sweep": (1, 0, "tasks that are overdue, and bots over their plan; there is no task in a direct message"),
    "public.hub_workspace_invite_create": (5, 1, "a direct message is refused as not in the workspace"),
    "public.hub_workspace_invite_list": (2, 0, "names the channels of an invitation: hub_workspace_invite_create takes ordinary ones only"),
    "public.my_workspaces": (5, 0, "one's own workspaces; something new in a direct message counts only for who is in it (can_read_channel)"),
}

QUERY = """set search_path = '';
select json_build_object(
  'functions', (select json_agg(json_build_object('name', n.nspname || '.' || p.proname, 'head', concat_ws(' ', p.proname, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
                    (select string_agg(distinct t.tgrelid::regclass::text, ' ') from pg_trigger t where t.tgfoid = p.oid)),
                  'body', p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), '')) order by 1)
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
                where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') and l.lanname in ('sql', 'plpgsql')
                  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')),
  'others', (select json_agg(json_build_object('name', x.name, 'body', x.body)) from (
      select 'policy ' || p.polname || ' on ' || p.polrelid::regclass as name,
             concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) as body
        from pg_policy p
      union all
      select 'view ' || c.oid::regclass, pg_get_viewdef(c.oid) from pg_class c
       where c.relkind in ('v', 'm') and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)) x),
  'not_in_e2e', (select json_agg(t.tgrelid::regclass::text || case when t.tgtype & 4 > 0 and t.tgtype & 2 > 0 and t.tgenabled = 'O' then '' else ' (not before insert)' end)
                   from pg_trigger t where t.tgfoid = 'private.not_in_e2e()'::regprocedure));
"""
# A channel, or what is said in one.
CHANNEL = re.compile(r"channel|message|approval|deliver(?:y|ies)", re.I)
SAYS_ROLE = r"'(?:owner|admin)'|\bowner_id\b|\brole\s*(?:=|<>|!=)\s*'member'"
# These mention a channel, and say who manages it.
MANAGERS = {"private.is_channel_manager", "private.channel_to_manage"}
KIND = re.compile(r"\bkind\s*(?:=|<>|!=)\s*'(?:channel|dm)'|\bis_dm\s*\(", re.I)


def bare(sql):
    """Without comments; what is quoted stays."""
    return re.sub(r"('(?:[^']|'')*')|--[^\n]*|/\*.*?\*/", lambda m: m[1] or " ", sql, flags=re.S)


def found():
    """name: (mentions of an owner or admin, mentions of the kind)"""
    r = subprocess.run([*PSQL, "-qtAX", "-v", "ON_ERROR_STOP=1"], input=QUERY, capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr.strip() or f"psql failed with exit code {r.returncode}")
    db = json.loads(r.stdout)
    functions = {}
    for f in db["functions"]:  # two of the same name are read as one
        head, body = functions.get(f["name"], ("", ""))
        functions[f["name"]] = (head + " " + f["head"], body + "\n" + bare(f["body"]))
    helpers = MANAGERS | {name for name, (head, body) in functions.items()
                          if re.search(SAYS_ROLE, body, re.I) and not CHANNEL.search(head + body)}
    role = re.compile("|".join([SAYS_ROLE, *(rf"\b{re.escape(h.split('.')[1])}\s*\(" for h in sorted(helpers))]), re.I)
    there = {}
    for name, (head, body) in functions.items():
        roles, kinds = len(role.findall(body)), len(KIND.findall(body))
        if kinds or (roles and CHANNEL.search(head + body)):
            there[name] = (roles, kinds)
    for o in db["others"]:
        roles, kinds = len(role.findall(o["body"])), len(KIND.findall(o["body"]))
        if roles or kinds:
            there[o["name"]] = (roles, kinds)
    return there, db["not_in_e2e"]


def main():
    there, closed = found()
    if sys.argv[1:] == ["list"]:
        for name, (roles, kinds) in sorted(there.items()):
            print(f'    "{name}": ({roles}, {kinds}, "{REVIEWED.get(name, (0, 0, "?"))[2]}"),')
        return

    here = "supabase/tests/channel_kind_functions.py"
    new = sorted(there.keys() - REVIEWED.keys())
    check("every place where an owner or admin and a channel meet was read", not new,
          f"not in the list: {', '.join(new)}. An owner or admin who is not in a direct message must not read, change or "
          f"hear of it there. Make it so (private.is_dm, or kind = 'channel'), then add it to {here} with the reason")
    gone = sorted(REVIEWED.keys() - there.keys())
    check("... and each is still there", not gone,
          f"gone, or it no longer mentions them: {', '.join(gone)}. If it was to keep a direct message closed, put that back; "
          f"else take it out of {here}")
    for what, i in (("an owner or admin", 0), ("the kind of a channel", 1)):
        other = [f"{n} ({REVIEWED[n][i]} times when it was read, now {there[n][i]})"
                 for n in sorted(there.keys() & REVIEWED.keys()) if there[n][i] != REVIEWED[n][i]]
        check(f"... and mentions {what} as often as when it was read", not other,
              f"changed: {', '.join(other)}. Read it again with a direct message in mind, then correct the number and the reason in {here}")
    check("every reason is written down", all(len(why) > 9 for _, _, why in REVIEWED.values()))
    want = {"channel_briefs", "goals", "message_reactions", "session_mappings", "tasks"}
    check("no task, goal, brief or session in a direct message: private.not_in_e2e is asked before each", {c.removeprefix("public.") for c in closed} == want, closed)

    print(f"\n{len(there)} places, {sum(results)}/{len(results)} passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
