// How far a bot is with a message, as each place of the page tells it: the line under the message, the moving dots, the
// pill of a task and the steps for a new member. They read the same log (web/progress.js) and differ on purpose here
// and there; this holds each of them to what it says. What the line looks like is in render, the dots in typing.
//   cd web/tests && npm install jsdom@25 && node progress.test.mjs
import { checks, hub, loadPage, opening, openWindow, part, supabase, NO_WORK, wait } from "./page.mjs";
openWindow(); const { check, done } = checks(), same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
const WS = "ws1", ME = "u1", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const conn = (id, agent_id) => ({ id, agent_id, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.6.2", paired_at: iso(90000), last_poll_at: iso(5), last_heartbeat_at: iso(5), observed_poll_interval_seconds: 10 });
const db = supabase({
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS, audience: "workspace" }, { id: "a2", handle: "coder", display_name: "Coder", workspace_id: WS, audience: "workspace" }],
  connectors: [conn("k1", "a1"), conn("k2", "a1"), conn("k3", "a2")], channel_members: [1, 2].map((n) => ({ id: `cm${n}`, kind: "agent", agent_id: `a${n}`, channel_id: "ch1", user_id: null, permission: "task" })),
  messages: [{ id: "m1", workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: ME, sender_agent_id: null, type: "text", body: "@scout hi", hop: 0, created_at: iso(60) }],
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], workspaces: [], workspace_members: [], message_reactions: [],
}, { rpc: (fn) => ({ ...opening({ id: WS, name: "W", owner_id: ME }), ...NO_WORK })[fn] });
globalThis.fetch = hub({ id: WS, name: "W", owner_id: ME });
const { S, chainFor, botsAtWork, taskStatus, memberAt, saidLater } = await loadPage(db, { exports: ["S", "chainFor", "botsAtWork", "taskStatus", "memberAt", "saidLater"] });
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(400);

// A log in short: "1" and "2" are the two computers of @scout, "h" is the hub itself, and the letter is what it notes.
const STATES = { d: "dispatched", g: "delivered", a: "accepted", p: "processing", r: "replied", f: "failed", t: "timeout" };
const rows = (log) => log.split(" ").filter(Boolean).map((x, i) => ({ id: i + 1, message_id: "m1", connector_id: x[0] === "h" ? null : `k${x[0]}`, state: STATES[x[1]], reason_code: x[1] === "f" ? "model_auth_failed" : x[1] === "t" ? "processing_timeout" : null, detail: { agent_id: "a1" }, at: iso(30 - i) }));
const m = S.messages[0];
const places = (log, given) => {
  S.log = rows(log); S.assignments = given ? [{ id: "t1", message_id: "m1", agent_id: "a1", state: "open" }] : [];
  const c = chainFor(m), { how, answered } = memberAt();
  return [c?.eyes ? `eyes ${c.eyes.badge?.className ?? "badge none"}` : c?.chain ? c.chain.querySelector(".target").className.replace("target ", "") : "-", botsAtWork().length ? "dots" : "-", taskStatus(m, "a1")[0], answered ? "answered" : how].join(" | ");
};
// The line under the message | the dots | the pill of a task (before assignments; in brackets: one that is still open) | the steps for a new member.
const WORKS = "eyes badge busy | dots";
for (const [what, log, want, open] of [
  ["nothing is noted yet", "", "- | - | 待處理 | sent", "待處理"],
  ["it waits for the bot", "1d", "now | - | 待處理 | sent", "待處理"],
  // Differs: for a task, work begins when the bot accepts it, not when the message is on its computer.
  ["it is on the computer", "1d 1g", `${WORKS} | 待處理 | sent`, "待處理"],
  ["it is accepted", "1d 1g 1a", `${WORKS} | 處理中 | sent`, "處理中"],
  ["it is at work", "1d 1a 1p", `${WORKS} | 處理中 | sent`, "處理中"],
  ["it has answered", "1d 1p 1r", "ok | - | 已回覆 | answered", "處理中"],
  ["it failed", "1d 1p 1f", "fail | - | 失敗 | failed", "失敗"],
  // Differs: the steps only know a failure.
  ["its time ran out", "1d 1p 1t", "fail | - | 逾時 | sent", "處理中斷"],
  ["it answers after its time ran out", "1p 1t 1r", "ok | - | 已回覆 | answered", "處理中"],
  // Differs: to a task an answer stays one.
  ["it fails after its answer", "1p 1r 1f", "fail | - | 已回覆 | failed", "處理中"],
  // Differs: the steps go by what came last.
  ["it goes on after a failure", "1p 1f 1p", "fail | - | 失敗 | sent", "失敗"],
  // The line has the later of the two in words, the task always the failure.
  ["a failure, then a time-out", "1p 1f 1t", "fail | - | 失敗 | sent", "失敗"],
  ["a time-out, then a failure", "1p 1t 1f", "fail | - | 失敗 | failed", "失敗"],
  // Two computers. Differs: the line and the dots show who is at work still, the task the answer.
  ["one works, the other has answered", "1p 2r", `${WORKS} | 已回覆 | answered`, "處理中"],
  ["the same, in the other order", "1r 2p", `${WORKS} | 已回覆 | sent`, "處理中"],
  ["one has failed, the other waits", "1f 2d", "now | - | 待處理 | sent", "待處理"],
  ["one works, the other has failed", "2p 1f", `${WORKS} | 處理中 | failed`, "處理中"],
  ["one works, the other still waits", "1p 2d", `${WORKS} | 處理中 | sent`, "處理中"],
  ["one is out of time, the other has failed", "1t 2f", "fail | - | 失敗 | failed", "失敗"],
  // The hub itself: no computer got it.
  ["the hub doesn't pass it on", "hf", "fail | - | 失敗 | failed", "失敗"],
  ["the hub's deadline passes while it works", "1p ht", `${WORKS} | 處理中 | sent`, "處理中"],
  ["and then it answers", "1p ht 1r", "ok | - | 已回覆 | answered", "處理中"],
]) {
  same(`${what}: ${log || "-"}`, [places(log), places(log, true).split(" | ").at(-2)], [want, open]);
}
S.log = rows("1p 1f 1t"); const late = chainFor(m).chain.textContent; S.log = rows("1p 1t 1f");
check("the line says what came last, the time-out or the failure", late.includes("逾時") && !chainFor(m).chain.querySelector(".line").textContent.includes("逾時"), [late, chainFor(m).chain.textContent]);
// The first to take its message is the first of the dots, whoever was asked or spoke first.
const of = (x, bot) => ({ ...rows(x)[0], detail: { agent_id: bot } });
S.log = [of("1d", "a1"), of("3d", "a2"), of("3g", "a2"), of("1g", "a1"), of("3p", "a2")].map((l, i) => ({ ...l, id: i + 1 }));
same("the dots: who took it first stands first", botsAtWork().map((a) => a.id), ["a2", "a1"]);
// The bot of a row whose computer now belongs to another one. Differs: the task goes by the note, the rest (the line, the steps for a new member) by the computer.
// @coder is the first of the list, so the steps would name it if they didn't look whose row it is.
S.assignments = []; S.log = [of("1r", "a2")];
same("a row that names another bot than its computer's", [S.agents[0].id, taskStatus(m, "a1")[0], taskStatus(m, "a2")[0], chainFor(m).chain.querySelector("b").textContent, memberAt().answered?.handle], ["a2", "待處理", "已回覆", "@scout", "scout"]);
// The other one's row stands last: the steps go by the last row.
S.log = [of("1a", "a1"), { ...of("1r", "a1"), id: 2, message_id: "m2" }];
same("what came of another message says nothing of this one", [taskStatus(m, "a1")[0], chainFor(m).eyes?.badge.className, memberAt().how, memberAt().answered?.handle ?? null], ["處理中", "badge busy", "sent", null]);
S.log = [{ ...of("1a", "a1"), message_id: "m2" }];
same("no dots for work in a thread, which isn't shown here", botsAtWork(), []);
S.log = [{ ...of("1r", "a1"), detail: { agent_id: "a1", no_reply: true, reaction: "👀" } }];
same("it said it answers later", [saidLater(m, "a1"), saidLater(m, "a2"), chainFor(m).eyes.badge.className], [true, false, "badge later"]);

// --- the reading by itself
const { progress } = await part("progress.js");
const read = (log, x = {}) => { const p = progress(rows(log).map((l) => ({ ...l, ...x[l.id] }))); return [p.state, p.step, p.ended?.id ?? null, p.took?.id ?? null, p.resent]; };
same("state, furthest step, the failure that counts, the latest row of work, sent again", ["", "1d", "1d 1p 1g", "1p 1t 1r", "1p 1r 1f", "1p 1t 1f", "1f 1p"].map((l) => read(l)),
  [["wait", null, null, null, 0], ["wait", "dispatched", null, null, 0], ["work", "processing", null, 3, 0], ["replied", "replied", null, 1, 0], ["failed", "replied", 3, 1, 0], ["failed", "processing", 3, 1, 0], ["failed", "processing", 1, 2, 0]]);
same("how often it went out again", read("1d 1d 1d", { 2: { reason_code: "lease_expired" }, 3: { reason_code: "lease_expired" } }), ["wait", "dispatched", null, null, 2]);
same("a step is told by its first row", progress(rows("1p 1p")).reached.get("processing").id, 1);
done();
