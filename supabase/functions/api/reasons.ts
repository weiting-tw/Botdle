// Why the hub said no, as a code for programs: the field `reason` of an answer, next to `error` and `message`, which stay
// as they are. SQL and this function say it in words; here those words get their code. docs/api.md ("Reasons") has the
// same list, with what each one means, and web/tests/reasons.test.mjs holds the two together.
// supabase/tests/http_reasons.py goes through everything SQL can answer and fails when words have no code.
// A code that was sent once keeps its name and its meaning: pages and programs out there go by it.

// Messages that begin with their own code: "task_limit: at most 5 unfinished tasks ...".
const NAMED = [
  "account_deleting", "agent_not_running", "bot_audience", "bot_permission", "bot_taken", "budget_exceeded",
  "channel_archived", "channel_asker_gone", "channel_asker_off", "channel_exists", "channel_paused", "connector_too_old",
  "default_channel", "dm_members", "dm_not_here", "dm_off", "dm_text_only", "e2e_connector", "e2e_create", "e2e_fixed", "e2e_limit", "e2e_malformed", "e2e_members", "e2e_mention",
  "e2e_not_here", "e2e_not_yet", "e2e_off", "e2e_required", "e2e_row_mismatch", "e2e_sender", "e2e_stale_epoch", "e2e_too_large",
  "e2e_unsupported_version", "file_blocked", "files_key", "files_off", "hop_limit", "human_only", "human_rate",
  "icon_bad", "icon_big", "icon_moving", "icon_size", "icon_type",
  "invite_already_on_plan", "invite_already_redeemed", "invite_email", "invite_expired", "invite_full", "invite_gone", "invite_invalid",
  "invite_no_email", "invite_none_left", "invite_not_ready", "invite_off", "invite_rate_limited", "invite_required", "invite_revoked",
  "invite_trial_used", "invite_used_up",
  "join_expired", "join_invalid", "join_left", "join_rate_limited", "join_revoked", "join_used_up",
  "kind_fixed", "last_channel", "name_mismatch", "not_in_channel", "own_task", "plan_choice", "plan_icon", "plan_trial",
  "push_channel", "push_gone", "push_host", "push_key", "push_keys", "push_malformed", "push_off", "push_rate", "push_refused",
  "push_session", "push_site", "push_unauthorized", "rate_limited",
  "edit_approval", "edit_conflict", "edit_e2e", "edit_empty", "edit_kind", "edit_late", "edit_long", "edit_not_yours", "edit_off",
  "edit_often", "edit_rate", "edit_task",
  "summary_changed", "summary_dm", "summary_e2e", "summary_gone", "summary_off", "summary_person_limit", "summary_refused", "summary_short",
  "summary_timeout", "summary_unusable", "summary_used_up", "summary_workspace_limit",
  "task_deleted", "task_e2e", "task_limit", "task_not_yours", "task_taken", "thread_root", "workspace_limit",
];

// Why a bot can't be given a task: "plan_paused: this bot can't be given the task now". In words the page has for the bot,
// not for who reads it, so not the same as the codes above.
const CANT = ["agent_not_running", "bot_audience", "bot_permission", "budget_exceeded", "channel_archived", "channel_paused", "connector_offline",
  "hop_limit", "human_only", "lease_expired", "model_auth_failed", "not_in_channel", "permission_denied", "plan_paused", "processing_timeout",
  "reassigned", "retry_exhausted", "revoked", "session_busy_timeout", "session_reset", "task_overdue"];

// Messages in words only, and those that begin with a code for more than one thing. The first that fits counts.
const WORDS: [RegExp, string][] = [
  [/^internal error$|^could not (prepare the upload|store the picture|delete the files)$/, "server_error"],
  [/^could not open the account$/, "account_not_opened"],
  [/^message key \S+ is missing/, "message_key"],
  [/^no route |^no such push route$/, "no_route"],
  // who asks
  [/^(sign in again|missing bearer token|user required)$/, "sign_in"],
  [/^OAuth clients cannot /, "person_only"],
  [/^(connector revoked|invalid or revoked connector token)$/, "connector_revoked"],
  [/^invalid key$/, "invalid_key"],
  // codes with more than one meaning
  [/^invite_too_many: this invite code /, "invite_addresses"],
  [/^invite_too_many: you made /, "invite_too_many"],
  [/^task_state: this bot has /, "task_same_bot"],
  [/^task_state: only /, "task_not_returnable"],
  [/^task_state: this task is /, "task_closed"],
  // "plan_limit" has no code of its own: what helps is another thing each time. The word in brackets is from private.plan_blocks().
  [/^plan_limit: the .* plan has [\d.]+ connection units |^plan_paused: .* \(connections\)$/, "plan_units"],
  [/^plan_limit: the bot messages of its owner's plan are used up |^plan_paused: .* \(quota\)$/, "plan_messages"],
  [/^plan_limit: this bot is paused, it sent more than |^plan_paused: .* \(rate\)$/, "plan_hourly"],
  [/^plan_limit: this bot is paused, its owner's plan has no room for it |^plan_paused: .* \(choice\)$/, "plan_left_out"],
  [/^plan_limit: this bot is paused by its owner's plan$|^plan_paused: /, "plan_paused"],
  [/^plan_limit: this bot comes back by itself /, "plan_no_resume"],
  [/^plan_limit: the limits are off, /, "plan_limits_off"],
  [/^plan_limit: there is nothing to change /, "plan_no_change"],
  [/^permission_denied: you may not post |^(you|agent) (cannot|is not allowed to) post in this channel$/, "cannot_post"],
  // what somebody may not do
  [/^only a workspace owner or admin, or an admin of the channel, /, "channel_admin_only"],
  [/^only a workspace owner or admin, or someone the request names, /, "approver_only"],
  [/^workspace owner or admin required$/, "admin_only"],
  [/^workspace owner required$|^only an owner can /, "owner_only"],
  [/^only the owner of the bot can change its default duty$/, "duty_owner_only"],
  [/^only the owner of the bot can change this$/, "bot_owner_only"],
  [/^only the person who manages invite codes /, "invite_admin_only"],
  [/^only the sender of the task /, "task_sender_only"],
  [/^you have no invite codes to give away$/, "invite_not_given"],
  [/^you are not in this workspace$/, "not_a_member"],
  [/^new row violates row-level security |^permission denied for |^\S+ is append-only /, "not_allowed"],
  // what is not there (any more)
  [/^channel not (found|in workspace)$/, "channel_gone"],
  [/^(bot|connector) not found$/, "bot_gone"],
  [/^(the|this|agent) (bot )?is not in (this|that) channel$/, "bot_not_in_channel"],
  [/^approval request not found$/, "approval_gone"],
  [/^invite link not found$/, "link_gone"],
  [/^member not found$/, "member_gone"],
  [/^message not found$/, "message_gone"],
  [/^goal not found$/, "goal_gone"],
  [/^task not found$/, "task_gone"],
  [/^event not found$/, "event_gone"],
  [/^OAuth client not found$/, "app_gone"],
  [/^unknown device code$/, "pair_unknown"],
  [/^code not found or expired$/, "pair_gone"],
  // pairing
  [/^too many attempts on this code; /, "pair_attempts"],
  [/^too many wrong codes, /, "pair_wait"],
  [/^this code was already used: /, "pair_used"],
  // names
  [/^handle: /, "handle_invalid"],
  [/^the handle ".*" is reserved: /, "handle_reserved"],
  [/^this name is taken /, "name_taken"],
  [/^this name is kept /, "name_kept"],
  [/^a name takes /, "name_length"],
  [/^the name must have 1 to /, "goal_name"],
  [/^the title must have 1 to /, "task_title"],
  // files. The path in a sentence can be anything until it is known to be one of an upload slot (private.attachments_check()),
  // so the sentences that come before that go by how they end. In the others it has no spaces.
  [/^attachment [^]* (is not from this workspace|was uploaded for another channel|was not made by the upload slot)$/, "file_upload"],
  [/^file is \d+ bytes, over the |^attachment \S+ is \d+ bytes, over the /, "file_too_big"],
  [/^attachment \S+ has type "[^"]*", which is not allowed$/, "file_type"],
  [/^size \(in bytes\) is required$/, "file_empty"],
  [/^at most 10 attachments /, "files_too_many"],
  [/^attachment \S+ (was not uploaded |was uploaded as |is \d+ bytes, not )/, "file_upload"],
  [/^the picture was not uploaded$/, "icon_upload"],
  // as things stand now
  [/^a workspace must keep at least one owner$/, "last_owner"],
  [/^an owner or admin sees every channel$/, "sees_all_channels"],
  [/^bot @.* is still connected; /, "bot_connected"],
  [/^the bot already has or had this task$/, "task_had"],
  [/^this task is already /, "assignment_closed"],
  [/^the bot that sent a task cannot be given it$/, "own_task"],
  [/^the brief was changed meanwhile: /, "brief_changed"],
  [/^this approval request is already /, "approval_decided"],
  [/^this idempotency_key belongs to /, "key_reused"],
  [/^too many open invite links; /, "links_too_many"],
  [/^too many reactions to one message$/, "reactions_too_many"],
  [/^a notice or an approval request can't be a task$/, "task_from_notice"],
  [/^a task needs a reply with its result$/, "result_needed"],
  [/^the deadline must be in the future, /, "deadline"],
  [/^approver \S+ |^at most 20 approvers$|^you cannot name yourself as an approver$/, "approver"],
  // a text over its limit
  [/^value too long, |^message too long$| is over the \d+ character limit$|^(a note|the goal of a task|the name of a goal|the title of a task|goal) takes \d+ characters/, "too_long"],
  // a request that no page and no connector of Botdle sends
  [/ must (be|say) | (is|are) only for type task_request$| required$| out of range( for type \w+)?$|^unknown field |^bad message type$|^approval requests are not in the MVP$|^a (deadline needs|free code works|goal or none)|^e2e takes no body |^each attachment needs |^give either |^say why |^choose at least |^pick at least |^blocked needs |^waiting_on is for |^create_channels is set for |^the bot's owner sets it /, "bad_value"],
];

const named = new Set(NAMED), cant = new Set(CANT);
// Every code there is, for the tests.
export const REASONS = [...new Set([...NAMED, ...CANT.map((x) => `cant_${x}`), "cant_other", ...WORDS.map(([, code]) => code)])].sort();

// The code of a message, or undefined: then the answer has no `reason`, and `message` is all there is.
export function reasonOf(message: string): string | undefined {
  const own = /^([a-z][a-z0-9_]*): /.exec(message)?.[1];
  if (own && message.startsWith(`${own}: this bot can't be given the task `)) return cant.has(own) ? `cant_${own}` : "cant_other";
  return own && named.has(own) ? own : WORDS.find(([words]) => words.test(message))?.[1];
}
