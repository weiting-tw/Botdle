// The codes for why the hub said no (supabase/functions/api/reasons.ts): the list in docs/api.md is the same, and everything
// the api says itself has one. What SQL says is in supabase/tests/http_reasons.py, which needs a database.
//   node --experimental-strip-types web/tests/reasons.test.mjs     (Node 24 needs no flag)
import { readFileSync } from "node:fs";
import { REASONS, reasonOf } from "../../supabase/functions/api/reasons.ts";

const results = [], read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${JSON.stringify(extra)}`}`); };
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

// --- the list for people
const doc = /^## Reasons$([\s\S]*?)^## /m.exec(read("docs/api.md"))[1];
const rows = [...doc.matchAll(/^\| (`.*?`) \| (.+) \|$/gm)].filter(([, code]) => code !== "`reason`");
const listed = rows.flatMap(([, codes]) => [...codes.matchAll(/`(\w+)`/g)].map(([, x]) => x));
same("docs/api.md lists every code", REASONS.filter((x) => !listed.includes(x)), []);
same("docs/api.md lists no other", listed.filter((x) => !REASONS.includes(x)), []);
same("docs/api.md lists each once", listed.filter((x, i) => listed.indexOf(x) !== i), []);

// --- what the api says itself, without SQL: every message in its source
const api = (file) => read(`supabase/functions/api/${file}.ts`), index = api("index"), said = ["internal error"], unread = [];
for (const source of [index, api("push"), api("icon"), read("supabase/functions/_shared/files.ts")]) {
  for (const { 0: start, index: at } of source.matchAll(/new (?:HttpError|PushError)\(\s*[\w.[\]]+,\s*[\w.[\]"]+,\s*|new (?:BadIcon|NoFiles)\(|throw bad\(/g)) {
    const rest = source.slice(at + start.length), [, plain, filled] = /^(?:"([^"]*)"|`([^`]*)`)/.exec(rest) ?? [];
    if (plain ?? filled?.replace(/^(invite|join|summary)_\$.*/, "")) said.push(plain ?? filled.replace(/\$\{[^}]*\}/g, "7"));
    else unread.push(rest.split("\n")[0]);
  }
}
// Words from elsewhere: SQL's, a BadIcon's (read where it is made), push.ts's own bad() and the three tables below.
check("every place that refuses was read", said.length > 50 && unread.length === 6, [said.length, unread]);
// These tables are answers too: "invite_<status>: words".
for (const [name, table] of [["invite", "INVITE_REFUSED"], ["join", "JOIN_REFUSED"], ["summary", "NO_SUMMARY"]]) {
  const body = index.split(`const ${table}`)[1].split("\n};")[0], lines = [...body.matchAll(/^ {2}(\w+): \[\d+, "\w+", "([^"]*)"\],$/gm)];
  check(`the answers of ${table} are found`, lines.length === body.trim().split("\n").length - 1, lines.length);
  for (const [, status, words] of lines) said.push(`${name}_${status}: ${words}`);
}
same("everything the api says itself has a code", said.filter((x) => !reasonOf(x)), []);

// --- one sentence of each kind
same("a code in front is the reason, and only one that is known", ["task_limit: at most 5 unfinished tasks at a time, on the plan Free", "nobody_knows: this", "Task_limit: x", ""].map(reasonOf), ["task_limit", undefined, undefined, undefined]);
same("a code for two things is told apart by its words", ["invite_too_many: this invite code was used with 3 email addresses already", "invite_too_many: you made 10 invite codes in 30 days, wait before you make another",
  "task_state: this bot has the task already", "task_state: this task is done; send it back first", "task_state: only a task that is handed in, blocked or done can be sent back"].map(reasonOf),
["invite_addresses", "invite_too_many", "task_same_bot", "task_closed", "task_not_returnable"]);
same("why a bot can't be given a task is not what the same word says of a channel", ["channel_paused: the channel is paused", "channel_paused: this bot can't be given the task now", "internal_error: this bot can't be given the task now"].map(reasonOf),
  ["channel_paused", "cant_channel_paused", "cant_other"]);
same("a name, a text and a field", ["a name takes 1 to 80 characters", "the title must have 1 to 200 characters", "the name must have 1 to 80 characters", "message too long", "value too long, or not one that fits", "max_uses must be a whole number", "push_malformed: muted must be true or false"].map(reasonOf),
  ["name_length", "task_title", "goal_name", "too_long", "too_long", "bad_value", "push_malformed"]);
same("what somebody wrote into a field does not choose the code", ["unknown field row-level security: a brief has goal, scope, done_when and notes", "attachment w/c/row-level security is not from this workspace", 'value "99999999999" is out of range for type integer', "integer out of range"].map(reasonOf),
  ["bad_value", "file_upload", "bad_value", "bad_value"]);
// So that a rule that is lost shows here: otherwise such a sentence ends up as a bad_value.
same("who has to sign in", ["user required", "missing bearer token", "sign in again", "workspace owner required", "workspace owner or admin required"].map(reasonOf), ["sign_in", "sign_in", "sign_in", "owner_only", "admin_only"]);
same("each kind of plan_limit has its own, so that a page can say what helps", ["the Free plan has 2 connection units and 2 are in use; this bot needs 1. Stop another bot, or change the plan",
  "the bot messages of its owner's plan are used up for this month", "this bot is paused, it sent more than 60 messages in an hour; its owner can resume it", "this bot is paused, its owner's plan has no room for it and other bots are kept",
  "this bot is paused by its owner's plan", "this bot comes back by itself when its plan has room again", "the limits are off, every bot goes on", "the limits are off, there is no plan to leave", "there is nothing to change about this plan", "something new"].map((x) => reasonOf(`plan_limit: ${x}`)),
["plan_units", "plan_messages", "plan_hourly", "plan_left_out", "plan_paused", "plan_no_resume", "plan_limits_off", "plan_limits_off", "plan_no_change", undefined]);
same("and why a plan pauses a bot", ["connections", "quota", "rate", "choice", "something new"].map((x) => reasonOf(`plan_paused: the bot is paused by its plan (${x})`)), ["plan_units", "plan_messages", "plan_hourly", "plan_left_out", "plan_paused"]);
same("a path with other words, or with a line break, does not change the code", ["a is 9 bytes, over the x", 'a has type "b", which is not allowed', "a\nb", "\n"].flatMap((p) =>
  [`attachment ${p} is not from this workspace`, `attachment ${p} was uploaded for another channel`, `attachment path ${p} was not made by the upload slot`]).filter((x) => reasonOf(x) !== "file_upload"), []);
same("files", ["file is 30000000 bytes, over the 25 MB limit for text/plain", 'attachment a/b.x has type "x/y", which is not allowed', "attachment a/b.x was not uploaded (or the upload did not finish)", "attachment a/b.x is 5 bytes, over the 25 MB limit for x/y", "attachment a/b.x is 5 bytes, not 6"].map(reasonOf),
  ["file_too_big", "file_type", "file_upload", "file_too_big", "file_upload"]);

// --- long texts. The time is for a slow machine: it takes a few milliseconds, and seconds where a rule goes back over the text again and again.
const starts = ["", "attachment ", "attachment path ", "the handle \"", "bot @", "plan_limit: the ", "plan_paused: ", "approver ", "message key ", "file is "];
const bits = [' has type "', " is 9 bytes, over the ", " is 9 bytes, not ", " was uploaded as ", " is not from this workspace", '" is reserved: ', " is still connected; ", " plan has ", " connection units ", " (rate)",
  " out of range for type ", " must be", " is over the 9 character limit", " required", "9", "a", " ", "\n", '"'];
const slow = [];
for (const start of starts) for (const bit of bits) {
  const text = start + bit.repeat(Math.ceil(400000 / bit.length)) + "!", from = performance.now();
  reasonOf(text);
  const ms = performance.now() - from;
  if (ms > 1000) slow.push([start, bit, Math.round(ms)]);
}
same("a long text is done quickly, too", slow, []);

// --- the answer: `error` and `message` as ever, and nothing about a reason where there is none
const handler = index.slice(index.indexOf("Deno.serve("));
check("every refusal goes out with its reason", handler.match(/json\(\{/g).length === 4 && handler.match(/\.\.\.why\(/g).length === 4 && !/message:/.test(handler), handler);
same("without a reason the field is left out", JSON.stringify({ message: "x", reason: reasonOf("x") }), '{"message":"x"}');
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
