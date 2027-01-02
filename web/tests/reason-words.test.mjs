// The hub gives a code for why it said no (`reason`, docs/api.md), and the page picks its words by it. Without a code, or
// with one it doesn't know, it goes by the sentence, as errors.test.mjs has it for everything the servers say.
//   cd web/tests && npm install jsdom@25 && node reason-words.test.mjs     (before Node 22.18: --experimental-strip-types)
import fs from "fs";
import { REASONS, reasonOf } from "../../supabase/functions/api/reasons.ts";
import { aboutChannel, checks, hub, loadPage, NO_WORK, opening, openWindow, part, supabase } from "./page.mjs";
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (const end = Date.now() + 2000; Date.now() < end; await wait()) if (f()) return true; return false; };
const { check, done } = checks();
const list = (name, bad) => check(name, !bad.length, `${bad.length}:\n    ${bad.join("\n    ")}`);

// ---------------------------------------------------------------------------
// what each code says
// ---------------------------------------------------------------------------
// Written out, not read from app.js: a code that gets other words there has to get them here too.
const WORDS = {
  account_deleting: "err.deleting", account_not_opened: "err.friend.open", admin_only: "err.admin", approval_decided: "err.decided",
  approval_gone: "err.gone", approver_only: "err.decide", bot_audience: "why.bot_audience", bot_connected: "err.connected",
  bot_gone: "err.botgone", bot_not_in_channel: "err.notinchannel", bot_owner_only: "err.botowner", bot_taken: "err.bottaken",
  channel_admin_only: "err.channel.manage", channel_archived: "err.channel.archived", channel_asker_gone: "chan.ask.err.gone",
  channel_asker_off: "chan.ask.err.off", channel_exists: "chan.ask.err.exists", channel_gone: "err.channel.gone",
  channel_paused: "err.channel.paused", default_channel: "err.channel.default",
  dm_members: "err.dm.members", dm_not_here: "err.dm.nothere", dm_off: "err.dm.off", dm_text_only: "err.dm.textonly", kind_fixed: "err.dm.kind", summary_dm: "err.summarydm", duty_owner_only: "err.duty",
  e2e_connector: "e2e.why.other", e2e_create: "e2e.why.other", e2e_fixed: "e2e.why.other", e2e_limit: "err.e2e.limit",
  e2e_malformed: "e2e.why.other", e2e_members: "err.e2e.member", e2e_mention: "e2e.why.other", e2e_not_here: "e2e.why.other",
  e2e_not_yet: "err.e2e.notyet", e2e_off: "err.e2e.off", e2e_required: "err.e2e.notyet", e2e_row_mismatch: "e2e.why.other",
  e2e_sender: "e2e.why.notin", e2e_stale_epoch: "err.e2e.epoch", e2e_too_large: "e2e.why.long", e2e_unsupported_version: "e2e.why.other",
  file_blocked: "err.program", file_empty: "err.emptyfile", file_type: "err.filetype", file_upload: "err.upload",
  files_key: "err.files", files_off: "err.files", files_too_many: "err.toomany", goal_gone: "err.gone", goal_name: "err.goal.name",
  handle_invalid: "err.handle", handle_reserved: "err.reserved", human_rate: "err.humanrate",
  icon_bad: "err.icon", icon_big: "err.icon", icon_moving: "err.icon", icon_size: "err.icon", icon_type: "err.icon", icon_upload: "err.upload",
  invite_addresses: "err.friend.addresses", invite_already_on_plan: "err.invite.had", invite_already_redeemed: "err.invite.had",
  invite_email: "err.friend.email", invite_expired: "err.invite.over", invite_full: "err.friend.full", invite_gone: "err.friend.gone",
  invite_invalid: "err.invite.unknown", invite_no_email: "err.invite.email", invite_none_left: "err.friend.none", invite_not_ready: "friends.wait",
  invite_off: "err.friend.off", invite_rate_limited: "err.invite.wait", invite_required: "invite.needed", invite_revoked: "err.invite.over",
  invite_too_many: "err.friend.many", invite_trial_used: "err.invite.had", invite_used_up: "err.invite.over",
  join_expired: "err.join.expired", join_invalid: "err.join.invalid", join_left: "err.join.left", join_rate_limited: "err.invite.wait",
  join_revoked: "err.join.revoked", join_used_up: "err.join.used", last_channel: "err.channel.last", last_owner: "err.lastowner",
  link_gone: "err.gone", links_too_many: "err.links", member_gone: "err.gone", message_gone: "err.gone",
  name_kept: "err.namekept", name_length: "err.namelength", name_mismatch: "err.channel.name", name_taken: "err.nametaken",
  not_a_member: "err.left", owner_only: "err.owner", pair_attempts: "err.codeused", pair_gone: "pair.gone", pair_wait: "pair.blocked",
  plan_choice: "err.planchoice", plan_icon: "err.planicon", plan_limits_off: "err.plan", plan_no_change: "err.plan",
  plan_no_resume: "err.plan", plan_trial: "err.plantrial",
  push_channel: "push.err.channel", push_gone: "push.gone", push_host: "push.err.host", push_key: "push.failed", push_keys: "push.err.off",
  push_malformed: "push.failed", push_off: "push.err.off", push_rate: "push.test.often", push_refused: "push.test.refused", push_site: "push.err.site",
  reactions_too_many: "err.reactions", sees_all_channels: "err.seesall", task_closed: "err.task.done", task_deleted: "work.gone",
  task_e2e: "err.task.e2e", task_from_notice: "err.task.notice", task_gone: "work.gone", task_not_returnable: "err.task.return",
  task_not_yours: "err.task.notyours", task_same_bot: "err.task.has", task_title: "err.task.title", thread_root: "err.thread",
  too_long: "err.toolong", workspace_limit: "err.wslimit",
};
// Why a bot can't be given a task: cant_<code> has the words that stand under a message, why.<code>.
const CANT = ["agent_not_running", "bot_audience", "bot_permission", "budget_exceeded", "channel_archived", "channel_paused", "connector_offline",
  "hop_limit", "human_only", "lease_expired", "model_auth_failed", "not_in_channel", "permission_denied", "plan_paused", "processing_timeout",
  "reassigned", "retry_exhausted", "revoked", "session_busy_timeout", "session_reset", "task_overdue"];

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------
const w = openWindow();
const WS = "ws1", U = "u1", HERE = { id: WS, name: "W", owner_id: U };
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], agents: [], channel_members: [], messages: [],
  workspace_members: [{ workspace_id: WS, user_id: U, role: "owner", display_name: "weiting" }],
  workspaces: [], connectors: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], bot_permission_blocks: [], channel_briefs: [],
};
const db = supabase(T, { rpc: (name, args) => ({ ...opening(HERE), ...NO_WORK, ...aboutChannel(T, U, args) })[name] });
let answer = null;
globalThis.fetch = hub(HERE, (at) => at === "/owner/me/name" ? [418, answer] : undefined);
const log = [], realError = console.error;
console.error = (...x) => { log.push(x.map(String).join(" ")); };
const { S, BY_REASON, knows } = await loadPage(db, { exports: ["S", "BY_REASON", "knows"] });
const { LOCALES, setLang } = await part("i18n.js");
const $ = (id) => w.document.getElementById(id);
const LANGS = ["zh-Hant", "en"];

db.auth.tell("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
check("the page opens", await until(() => !$("app").hidden && S.workspace));

// What a person reads when their name can't be saved because of this answer. Without `reason` in `more` there is none.
const said = async (lang, message, more = {}) => {
  answer = { error: "refused", message, ...more };
  $("me-input").value = "x"; $("me-msg").textContent = "";
  $("me-form").dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true }));
  await until(() => $("me-msg").textContent && !$("me-save").disabled);
  const shown = $("me-msg").textContent, [a, b] = LOCALES[lang].text["save.failed"].split("{why}");
  return shown.startsWith(a) && shown.endsWith(b) ? shown.slice(a.length, shown.length - b.length) : `not a refusal: ${shown}`;
};
// Words with a number in them can have one text for 1 and another for the rest, { one, other }; no number here is 1.
const words = (lang, key, values = {}) => {
  const text = LOCALES[lang].text[key];
  return Object.entries(values).reduce((s, [k, v]) => s?.replaceAll(`{${k}}`, v), text?.other ?? text);
};
// rows: [what the hub answers besides its sentence, the sentence, the key of the words, what is filled in]
const all = async (lang, rows) => {
  const bad = [];
  for (const [more, message, key, values] of rows) {
    const want = words(lang, key, values), got = await said(lang, message, more);
    if (!want || got !== want) bad.push(`${JSON.stringify(more)} "${message}" -> ${got}, not ${key}: ${want}`);
  }
  return bad;
};
// A sentence without words, so that only the code can choose them.
const BOOM = "boom";

// --- the two lists and the hub's own
// What the page does next also goes by codes. One that knows() leaves out would only count by its sentence.
const ASKED = [...fs.readFileSync(new URL("../app.js", import.meta.url), "utf8").matchAll(/\brefusedFor\((\w+), ([^()]*)\)/g)].filter((m) => m[2] !== "...reasons").map((m) => [...m[2].matchAll(/"(\w+)"/g)].map((x) => x[1]));
check("the codes that refusedFor() is asked for are found", ASKED.length >= 11 && ASKED.every((x) => x.length), ASKED);
list("the page knows every code that refusedFor() is asked for", ASKED.flat().filter((x) => !knows(x)));
list("every code that app.js has words for is in this test", Object.keys(BY_REASON).filter((x) => !Object.hasOwn(WORDS, x)));
list("the hub has every code of this test", [...Object.keys(WORDS), ...CANT.map((x) => `cant_${x}`)].filter((x) => !REASONS.includes(x)));
list("this test has every code for why a bot can't be given a task", REASONS.filter((x) => x.startsWith("cant_") && x !== "cant_other" && !CANT.includes(x.slice(5))));

// --- the code alone decides
const BY_SENTENCE = REASONS.filter((x) => !Object.hasOwn(WORDS, x) && !x.startsWith("cant_") && x !== "task_limit"); // that one is said without a sentence, too
const UNITS = "plan_limit: the Free plan has 2 connection units and 2 are in use; this bot needs 1. Stop another bot, or change the plan";
const ROW = (table) => `new row violates row-level security policy for table "${table}"`;
// Codes without words of their own, with what the hub says for them. One code can have sentences with different words.
const SENTENCES = [
  ["plan_paused", "plan_limit: this bot is paused by its owner's plan", "err.plan"],
  ["plan_hourly", "plan_limit: this bot is paused, it sent more than 60 messages in an hour; its owner can resume it", "err.plan"],
  ["plan_units", UNITS, "err.plan"],
  ["plan_messages", "plan_limit: the bot messages of its owner's plan are used up for this month", "err.plan"],
  ["plan_left_out", "plan_limit: this bot is paused, its owner's plan has no room for it and other bots are kept", "err.plan"],
  ["plan_messages", "plan_paused: the bot is paused by its plan (quota)", "err.unknown"],
  ["bad_value", "uses must be a whole number", "err.unknown"],
  ["not_in_channel", "not_in_channel: the bot is not in this channel or may not post in it", "err.notinchannel"],
  ["cannot_post", "you cannot post in this channel", "err.nopost"],
  ["push_session", "push_session: this sign-in has ended", "push.err.session"], ["push_session", "push_session: sign in again", "err.session"],
  ["server_error", "internal error", "err.server"],
  ["sign_in", "sign in again", "err.session"],
  ["not_allowed", ROW("messages"), "err.nopost"], ["not_allowed", ROW("channels"), "err.denied"],
];
// No code, or none that the page knows. The names are those of things every object has. What is no text is none.
const NO_CODE = [{}, ...["nobody_knows", "constructor", "toString", "__proto__", "", null, 7, true, ["bot_gone"], { toString: "bot_gone" }].map((reason) => ({ reason }))];
const KNOWN = [["bot not found", "err.botgone"], ["workspace owner or admin required", "err.admin"], [UNITS, "err.plan"], ["file is 30000000 bytes, over the 25 MB limit for text/plain", "err.toobig", { n: 25 }],
  ["task_taken: @orca has this task already", "err.task.taken", { who: "@orca" }], ["task_limit: at most 5 unfinished tasks at a time, on the plan Small team", "err.task.limit", { n: 5, plan: "Small team" }],
  ["channel_paused: the channel is paused", "err.channel.paused"], ["channel_paused: this bot can't be given the task now", "why.channel_paused"]];

// --- the sentences of the hub, from its source: what raises or throws them, as in errors.test.mjs. 7 stands for what is filled in.
const read = (file) => fs.readFileSync(new URL(`../../supabase/${file}`, import.meta.url), "utf8");
const functions = new Map(); // the last definition of each counts
for (const file of fs.readdirSync(new URL("../../supabase/migrations/", import.meta.url)).sort())
  for (const m of read(`migrations/${file}`).matchAll(/create (?:or replace )?function\s+(?:public\.)?([\w.]+)\s*\([\s\S]*?\bas\s+(\$\w*\$)([\s\S]*?)\2/gi)) functions.set(m[1], m[3]);
const fromSql = [...functions.values()].flatMap((body) => [...body.matchAll(/raise exception\s+'((?:[^']|'')+)'|hub_pair_error\(\d+, '\w+', '((?:[^']|'')+)'\)/gi)].map((m) => (m[1] ?? m[2]).replaceAll("''", "'")));
const index = read("functions/api/index.ts");
const fromApi = [index, read("functions/api/icon.ts"), read("functions/api/push.ts"), read("functions/_shared/files.ts")]
  .flatMap((s) => [...s.matchAll(/new (?:(?:HttpError|PushError)\(\s*[\w.]+,\s*"\w+",|BadIcon\(|NoFiles\()\s*(?:"([^"]+)"|`([^`]+)`)/g)].map((m) => m[1] ?? m[2]));
for (const [name, table] of [["invite", "INVITE_REFUSED"], ["join", "JOIN_REFUSED"], ["summary", "NO_SUMMARY"]])
  for (const [, status, text] of index.split(`const ${table}`)[1].split("\n};")[0].matchAll(/^ {2}(\w+): \[\d+, "\w+", "([^"]+)"\]/gm)) fromApi.push(`${name}_${status}: ${text}`);
const sentences = [...new Set([...fromApi, ...fromSql].map((s) => s.replace(/%|\$\{[^}]+\}/g, "7")))].filter((s) => reasonOf(s));
check("the sentences of the hub are found", fromSql.length > 80 && fromApi.length > 50 && sentences.length > 150, `${fromSql.length} ${fromApi.length} ${sentences.length}`);

for (const lang of LANGS) {
  setLang(lang);
  const codes = Object.entries(WORDS);
  list(`${lang}: ${codes.length} codes have their words, whatever the sentence`, await all(lang, codes.map(([reason, key]) => [{ reason }, BOOM, key])));
  list(`${lang}: why a bot can't be given a task, by the code`, await all(lang, CANT.map((x) => [{ reason: `cant_${x}` }, BOOM, `why.${x}`])));
  list(`${lang}: for another reason the sentence says more`, await all(lang, [
    [{ reason: "cant_other" }, "internal_error: this bot can't be given the task now", "err.task.cant"],
    [{ reason: "cant_other" }, "other: this bot can't be given the task now", "why.other"]]));

  // --- with a name or a number in them
  list(`${lang}: a task somebody has: who`, await all(lang, [
    [{ reason: "task_taken", handle: "orca" }, BOOM, "err.task.taken", { who: "@orca" }],
    [{ reason: "task_taken" }, "task_taken: @orca has this task already", "err.task.taken", { who: "@orca" }]]));
  list(`${lang}: a file that is too big: how big it may be`, await all(lang, [
    [{ reason: "file_too_big" }, "file is 30000000 bytes, over the 25 MB limit for text/plain", "err.toobig", { n: 25 }],
    [{ reason: "file_too_big" }, "attachment a/b.x is 9000000 bytes, over the 8 MB limit for x/y", "err.toobig", { n: 8 }]]));
  const full = [[{ reason: "task_limit", limit: 5, plan: "Small team" }, BOOM], [{ reason: "task_limit" }, "task_limit: at most 5 unfinished tasks at a time, on the plan Small team"]];
  list(`${lang}: a task list that is full: how many, on which plan`, await all(lang, full.map((x) => [...x, "err.task.limit", { n: 5, plan: "Small team" }])));
  list(`${lang}: without the numbers only that it is full`, await all(lang, [[{ reason: "task_limit" }, BOOM, "work.full.others"]]));
  S.workspace.owner_id = "u2";
  list(`${lang}: and to someone else than the owner of the workspace`, await all(lang, full.map((x) => [...x, "work.full.others"])));
  S.workspace.owner_id = U;

  // --- where the sentence decides
  list(`${lang}: a code without words of its own goes by the sentence`, await all(lang, SENTENCES.map(([reason, message, key]) => [{ reason }, message, key])));
  list(`${lang}: so does every other one`, await all(lang, BY_SENTENCE.map((reason) => [{ reason }, "bot not found", "err.botgone"])));
  for (const more of NO_CODE) {
    const name = Object.hasOwn(more, "reason") ? `the unknown reason ${JSON.stringify(more.reason)}` : "no reason";
    list(`${lang}: ${name}: a sentence that is known has its words`, await all(lang, KNOWN.map(([message, ...want]) => [more, message, ...want])));
    log.length = 0;
    const bad = await all(lang, [[more, BOOM, "err.unknown"]]);
    check(`${lang}: ${name}: one that isn't is said in general words, and is in the console once`, !bad.length && log.filter((x) => x.includes(BOOM)).length === 1 && log.length === 1, [bad, log]);
  }

  // --- old and new
  const differ = [];
  for (const message of sentences) {
    const reason = reasonOf(message), before = await said(lang, message), now = await said(lang, message, { reason });
    if (before !== now || before.startsWith("not a refusal")) differ.push(`${reason} "${message}": ${before} | ${now}`);
  }
  list(`${lang}: ${sentences.length} sentences of the hub say the same with their code as without`, differ);
}
console.error = realError;
done();
