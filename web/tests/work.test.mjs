// "任務": what waits for this person and the tasks by goal, as task_list() and waiting_on_me() give them, how a message
// becomes a task, and what can be done with one. web/app.js with a mocked Supabase client and hub.
//   cd web/tests && npm install jsdom@25 && node work.test.mjs
import { checks, hub as api, loadPage, opening, openWindow, part, supabase } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
let hidden = false; Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
const into = []; w.HTMLElement.prototype.scrollIntoView = function () { into.push(this.dataset.id); };
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(30); return f(); };

const WS = "ws1", U = "u1", start = Date.now(), iso = (ago = 0) => new Date(start - ago * 1000).toISOString();
const msg = (id, channel_id, ago, body, x = {}) => ({ id, workspace_id: WS, channel_id, reply_to_id: null, sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 0, created_at: iso(ago), ...x });
const HANDLES = ["orca", "muse", "scout", "coder", "away", "lost"];
const conn = (i, x = {}) => ({ id: `k${i}`, agent_id: `a${i}`, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/9.9.9", paired_at: iso(90000), last_heartbeat_at: iso(1), last_poll_at: iso(1), ...x });
const T = {
  channels: [["ch1", "general"], ["ch2", "dev"], ["ch4", "secret", { e2e: true }], ["ch5", "old", { archived_at: iso(900) }]].map(([id, name, x]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e: false, ...x })),
  agents: HANDLES.map((handle, i) => ({ id: `a${i + 1}`, handle, display_name: handle, workspace_id: WS, created_by: U })),
  connectors: [...[1, 2, 3, 4].map((i) => conn(i)), conn(5, { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) })], // lost has none
  channel_members: [1, 2, 3, 5, 6].map((i) => ({ id: `m${i}`, workspace_id: WS, kind: "agent", user_id: null, agent_id: `a${i}`, channel_id: "ch1", permission: "post" })), // coder is not in it
  workspace_members: [{ user_id: U, workspace_id: WS, role: "member", display_name: "小安" }, { user_id: "u2", workspace_id: WS, role: "owner", display_name: "阿明" }],
  messages: [msg("here", "ch1", 700, "@orca 修好登入"), msg("there", "ch2", 600, "@orca 寫文件"), msg("plain", "ch1", 500, "@orca @muse, ## 整理旅館\n第二行"), msg("sealed", "ch4", 400, "祕密的事")],
  workspaces: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
};
const far = Array.from({ length: 160 }, (_, i) => msg(`dev${i}`, "ch2", 90000 - i, `dev ${i}`)); // "old1" is not among the latest 100
T.messages.push(msg("old1", "ch2", 90000.5, "@orca 很久以前"), ...far);
// ---- what the database gives ----
const task = (id, state, x = {}) => ({ task_id: id, channel_id: "ch1", source_message_id: `src-${id}`, message_id: null, title: `做 ${id}`, goal_id: null, goal_name: null, state, agent_id: state === "open" ? null : "a1", agent_handle: state === "open" ? null : "orca",
  claimed_until: null, handed_in: state === "review" ? "result" : null, reason: null, reason_code: null, waiting_user_id: null, waiting_agent_id: null, confirm_user_id: U, added_by_user_id: U, added_by_agent_id: null, created_at: iso(900), state_at: iso(600), also: [], ...x });
const bot = (i, state, x = {}) => ({ agent_id: `a${i}`, connector_id: `k${i}`, state, reason: null, sealed: null, reaction: null, no_reply: false, at: iso(600), ...x });
const row = (message_id, bots, x = {}) => ({ kind: "message", message_id, channel_id: "ch1", created_at: iso(720), at: iso(720), body: `@orca ${message_id}`, files: [], bots, ...x });
let TASKS = [], WAITS = [], LOG = [], QUOTA = null, early = null;
const says = { task_list: () => ({ data: structuredClone(TASKS), error: null }), waiting_on_me: () => ({ data: structuredClone(WAITS), error: null }), task_history: () => ({ data: structuredClone(LOG), error: null }), task_quota: () => ({ data: structuredClone(QUOTA), error: null }) };
const asked = { task_list: [], waiting_on_me: [], task_history: [], task_quota: [] }, hub = [];
let hubSays = () => ({});
let PLAN = { enforced: false }, wanted = 0; // wanted: how often messages.task_listed was asked for
let columnless = false, refused = 0; // columnless: a database without messages.task_listed
let slow = null; // while it is there, one message that is asked for by its id waits for it
const HERE = { id: WS, name: "W", owner_id: "u2" };
const db = supabase(T, {
  read: async ({ table, columns, by }) => {
    if (table !== "messages") return;
    if (by.id?.eq) await slow;
    if (!/task_listed/.test(columns)) return;
    wanted++;
    if (columnless) { refused++; return { error: { code: "42703", message: "column messages.task_listed does not exist" } }; }
  },
  rpc: (fn, args) => { if (!says[fn]) return opening(HERE, U)[fn]; asked[fn].push(args); return says[fn](); },
});
const subs = [], gone = [], { channel, removeChannel } = db; // every live connection there was, with what it hears; those let go
db.channel = (name) => {
  const c = Object.assign(channel(name), { heard: {}, filters: {} }), { on } = c;
  c.on = (event, f, cb) => { if (f.table) { const as = f.filter === "component=eq.owner" ? "owner" : f.table; c.heard[as] = cb; c.filters[as] = f.filter; } return on(event, f, cb); };
  subs.push(c); setTimeout(() => c.status("SUBSCRIBED")); return c;
};
db.removeChannel = (c) => { gone.push(c); removeChannel(c); };
const timers = [5000], { setInterval } = globalThis; // 5000: the clock that loadPage() takes out
globalThis.setInterval = (f, ms) => { timers.push(ms); return setInterval(f, ms); };
globalThis.fetch = api(HERE, async (at, sent = {}, method) => {
  if (at === "/owner/plan") return PLAN;
  if (at === "/owner/summary") return { enabled: false };
  if (!/^\/owner\/(tasks|goals)/.test(at)) return;
  hub.push([at, sent, method]);
  const got = await hubSays(at, sent);
  return got.error ? [got.status ?? 409, { ...got, message: got.error }] : got;
});
localStorage.setItem(`botdle.guide.${U}`, "off");
const { S, tick, unsealed } = await loadPage(db, { exports: ["S", "unsealed"] });
const { setLang } = await part("i18n.js");

const $ = (id) => w.document.getElementById(id);
const tidy = (n) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
const groups = () => [...$("work-groups")?.children ?? []];
const heads = () => groups().map((g) => tidy(g.querySelector("h2"))).join();
const ids = (n) => [...groups()[n]?.querySelectorAll(":scope > ul > li") ?? []].map((li) => li.dataset.id).join();
const doneIds = (n) => [...groups()[n]?.querySelectorAll("details li") ?? []].map((li) => li.dataset.id).join();
const li = (id) => $("work")?.querySelector(`li[data-id="${id}"]`);
const reads = (id) => tidy(li(id)?.firstChild);
const acts = (id) => [...li(id)?.querySelectorAll(".work-acts button") ?? []].map(tidy).join();
const press = (id, what) => li(id)?.querySelector(`[data-do="${what}"]`)?.click();
const listed = () => $("work") && !$("work").hidden;
const click = (name) => [...w.document.querySelectorAll("#channels li > :first-child")].find((b) => b.textContent.includes(name)).click();
const live = () => subs.findLast((c) => c.heard.tasks), main = () => subs.findLast((c) => c.heard.messages);
const heard = () => live().heard.tasks({ eventType: "UPDATE", new: {}, old: {}, errors: null });
const again = () => { if (listed()) heard(); else { S.refreshedAt = 0; tick(); } }; // closed, a sign alone may take ten seconds
const show = async (tasks, waits = []) => { TASKS = tasks; WAITS = waits; const was = asked.task_list.length; again(); await until(() => asked.task_list.length > was); await wait(40); };
const quietly = async (f) => { const { warn, error } = console; console.warn = console.error = () => {}; try { await f(); } finally { Object.assign(console, { warn, error }); } };
const toastSays = () => tidy(w.document.querySelector("#toast"));
const count = () => $("work-count")?.hidden ? "" : $("work-count")?.querySelector("[aria-hidden]")?.textContent;
const key = (n, k) => n.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const menuOf = (id) => $("messages").querySelector(`[data-id="${id}"] .more-btn`), item = () => $("msg-menu")?.querySelector("button:last-child"); // a thread comes first, where there are any
const options = (id) => [...$(id).options].map((o) => o.textContent).join("|");
const sheet = (id) => !!$(id)?.open;
const set = (id, value, event = "input") => { $(id).value = value; $(id).dispatchEvent(new w.Event(event, { bubbles: true })); };
const submit = (id) => $(id).dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
process.on("uncaughtException", (e) => { check("nothing goes wrong", false, String(e.stack)); process.exit(1); });
process.on("unhandledRejection", (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });

// --- reading it holds up nothing: at first the function never answers
const real = says.task_list; says.task_list = () => new Promise((ok) => { early = ok; });
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await until(() => asked.task_list.length);
check("both are asked for once the page is there, for this workspace alone", asked.task_list.length === 1 && asked.waiting_on_me.length === 1 && [...asked.task_list, ...asked.waiting_on_me].every((a) => a.p_workspace_id === WS) && $("messages").textContent.includes("修好登入"), { asked, page: tidy($("messages")) });
click("dev"); await until(() => $("messages").querySelector('[data-id="there"]'));
check("while no answer comes, another channel opens all the same", S.channelId === "ch2" && !!$("messages").querySelector('[data-id="there"]'));
click("general"); await wait(200);
check("and nothing more is listened to yet", !live());
$("work-open")?.click();
check("opened before there is an answer: it says that it loads, not that there is nothing", listed() && tidy($("work-none")).includes("載入中") && !groups().length, tidy($("work-none")));
says.task_list = real; early?.({ data: [], error: null }); await until(() => live());
check("nothing at all: one sentence, and one button back to the channel", tidy($("work-none")) === "還沒有任務，從訊息的 ⋯ 加入回到 #general" && $("work-none").querySelectorAll("button").length === 1 && !groups().length, tidy($("work-none")));
check("the sentence is no longer than 18", [..."還沒有任務，從訊息的⋯加入"].length <= 18);
$("work-none")?.querySelector("button")?.click();
check("the button leads back", !listed() && $("channel-title").textContent === "# general", $("channel-title").textContent);
check("the live signs: tasks of this workspace, on a connection of its own; the first one is as it was", live()?.filters.tasks === "workspace_id=eq.ws1" && live() !== main() && !main().heard.tasks && main().filters.message_state_log === "channel_id=eq.ch1", subs.map((s) => s.filters));
$("work-open")?.click();

// --- groups, the number
const badge = () => $("menu-count").hidden ? "" : $("menu-count").textContent;
check("nothing waits: no number", count() === "" && !$("work-count").textContent && !$("menu").classList.contains("waits") && $("menu-count").hidden && !$("menu-count").textContent);
await show([task("t1", "doing"), task("t2", "open")]);
check("only what goes on: still no number", heads() === "沒有目標" && ids(0) === "t1,t2" && count() === "" && $("work-none").hidden, heads());
const G1 = { goal_id: "g1", goal_name: "春遊" }, G2 = { goal_id: "g2", goal_name: "新網站" };
const readsOf = () => [asked.task_list.length, asked.waiting_on_me.length], readsBefore = readsOf();
await show([task("mine", "review", G1), task("stuck", "blocked", { reason: "缺帳號", waiting_user_id: U, ...G1 }), task("late", "open", { reason_code: "task_overdue" }), task("g1a", "doing", { ...G1, state_at: iso(500) }), task("g1b", "done", G1), task("g2a", "open", { ...G2, state_at: iso(100) }), task("g3", "done", { goal_id: "g3", goal_name: "舊的" }), task("free", "doing", { state_at: iso(1) }),
  task("theirs", "review", { confirm_user_id: "u2", ...G1, state_at: iso(550) }), task("waitsbot", "blocked", { reason: "等資料", waiting_agent_id: "a2", ...G1, state_at: iso(560) })],
  [row("ask", [{ agent_id: "a3" }], { kind: "approval", body: "要訂票" }), row("miss", [bot(1, "timeout", { reason: "processing_timeout" }), bot(2, "replied")])]);
check("what waits for me first, then by goal with the latest change first, without a goal last", heads() === "等你處理,新網站,春遊,舊的,沒有目標", heads());
check("in the first: to check, blocked on me, late or failed, approvals; not a message that is no task", ids(0) === "mine,stuck,late,ask" && !li("miss"), ids(0));
check("nothing is in it and in its goal's group too", ids(2) === "g1a,theirs,waitsbot" && w.document.querySelectorAll("#work li").length === 11, ids(2));
check("what is done is folded behind its group, and how many", doneIds(2) === "g1b" && tidy(groups()[2].querySelector("summary")) === "30 天內完成 1 件" && !groups()[2].querySelector("details").open && !groups()[2].querySelector("details").hidden && groups()[1].querySelector("details").hidden);
check("the number counts only what waits for me, and is said in words", count() === "4" && $("work-count").querySelector(".sr").textContent === "4 件等你處理", tidy($("work-count")));
check("with the side bar put away the button for it says so too", $("menu").classList.contains("waits") && $("menu").getAttribute("aria-describedby") === "menu-waits" && $("menu-waits").textContent === "4 件等你處理");
check("and shows the number, which is not read out a second time", $("menu").contains($("menu-count")) && badge() === "4" && $("menu-count").getAttribute("aria-hidden") === "true", $("menu").outerHTML);
check("one read gave both numbers: the button asks for nothing of its own", readsOf().join() === readsBefore.map((n) => n + 1).join(), [readsBefore, readsOf()]);
const active = w.document.querySelector("#channels .active, #channels [aria-current]");
check("it is a page, not a window: its name on top, no channel is the current one, the button is", $("channel-title").textContent === "任務" && !active && $("work-open").getAttribute("aria-current") === "true" && $("channel-gear").hidden && !$("work").closest("dialog"));
check("what is under it can't be reached", $("talk").inert === true && $("channel").classList.contains("working"));
check("the way to it is above the channels", !!($("work-open").compareDocumentPosition($("channels")) & 4));

// --- each state
check("to check: the state, the bot, the channel, the time", /^做 mine 待你確認 @orca # ?general \d+ 分鐘前$/.test(reads("mine")), reads("mine"));
check("blocked: why, and that it waits for me", reads("stuck").includes("缺帳號 · 在等你") && reads("stuck").includes("卡住"), reads("stuck"));
check("blocked on a bot: which", reads("waitsbot").includes("等資料 · 在等 @muse"), reads("waitsbot"));
check("someone else checks it: who", reads("theirs").includes("待 阿明 確認"), reads("theirs"));
check("late: it can be claimed again, and why", reads("late").includes("待認領") && reads("late").includes("放回待認領：") && !reads("late").includes("other"), reads("late"));
check("in progress, unclaimed, done", reads("g1a").includes("進行中") && reads("g2a").includes("待認領") && reads("g1b").includes("完成"));
check("an approval: that it waits, and who asks", reads("ask").includes("要訂票") && reads("ask").includes("待核准 @scout"), reads("ask"));
const why = async (x) => { await show([task("x", "doing", x)]); return reads("x"); };
check("handed in by a reply: that it may not be done", await (async () => { await show([task("x", "review", { handed_in: "reply" })]); return reads("x").includes("回覆了，請看是不是做完"); })(), reads("x"));
check("handed in as done: nothing of it", await (async () => { await show([task("x", "review")]); return !reads("x").includes("回覆了"); })());
check("the message to the bot failed: that and why", (await why({ reason_code: "processing_timeout" })).includes("✗ 逾時："), reads("x"));
check("a code this page does not know has words all the same", !(await why({ reason_code: "from_tomorrow" })).includes("from_tomorrow"), reads("x"));
check("its bot is away: that too", /離線|睡著/.test(await why({ agent_id: "a5", agent_handle: "away" })), reads("x"));
check("a bot that is gone keeps its name", (await why({ agent_id: "a99", agent_handle: "former" })).includes("@former"), reads("x"));

// --- what is not shown
await show([task("no1", "review", { channel_id: "ch9" }), task("no2", "doing", { channel_id: "ch5" }), task("t1", "doing")], [row("no3", [{ agent_id: "a3" }], { kind: "approval", channel_id: "ch9" })]);
check("nothing of a channel that can't be read or is archived", w.document.querySelectorAll("#work li").length === 1 && count() === "", tidy($("work-groups")));
await show([], [row("lock", [{ agent_id: "a3" }], { kind: "approval", channel_id: "ch4", body: "祕密的事" })]);
check("of a 🔒 channel no word is shown", reads("lock").startsWith("🔒 頻道的訊息") && !tidy($("work")).includes("祕密"), reads("lock"));

// --- a message that is no task, and that a bot failed: not in the list, whatever became of the bot
await show([], [row("here", [bot(1, "failed")], { body: "@orca 修好登入" }), row("miss", [bot(99, "failed", { reason: "connector_revoked" }), bot(98, "timeout", { reason: "processing_timeout" })]), row("lock", [bot(1, "failed")], { channel_id: "ch4" })]);
check("failed messages that are no task: no row, no number here or on the menu's button", !w.document.querySelector("#work li") && !groups().length && count() === "" && badge() === "" && !$("menu").classList.contains("waits") && !$("work-none").hidden, tidy($("work")));

// --- what only a person can do is there though it is no task, and is done at its message
T.messages.push(msg("ok1", "ch1", 2, "要訂票嗎", { type: "approval_request", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a3" }));
T.approvals.push({ id: "ap-ok1", request_message_id: "ok1", action_summary: "訂票", payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
main().heard.messages({ eventType: "INSERT", new: {}, old: {}, errors: null });
await show([], [row("ok1", [{ agent_id: "a3" }], { kind: "approval", body: "要訂票嗎" }), row("miss", [bot(1, "failed")])]);
check("an approval that is no task waits for me, and counts", heads() === "等你處理" && ids(0) === "ok1" && count() === "1" && badge() === "1", tidy($("work-groups")));
press("ok1", "go"); await until(() => $("messages").querySelector('[data-id="ok1"] .card-decide button'));
check("pressing it leads to its card, where it is approved or refused", !listed() && [...$("messages").querySelectorAll('[data-id="ok1"] .card-decide button')].map(tidy).join() === "核准,拒絕", tidy($("messages").querySelector('[data-id="ok1"]')));
T.messages.splice(T.messages.findIndex((m) => m.id === "ok1"), 1); T.approvals.length = 0; $("work-open").click();

// --- a task that failed stays, with its ⋯, also when every bot of it is deleted
const NOBODY = [task("lost1", "open", { reason_code: "removed", agent_id: null, agent_handle: null }), task("lost2", "doing", { reason_code: "processing_timeout", agent_id: "a99", agent_handle: "former" })];
await show(NOBODY, [row("miss", [bot(99, "failed")])]);
check("failed tasks whose bots are all deleted: listed, counted, each with its ⋯", ids(0).split(",").sort().join() === "lost1,lost2" && count() === "2" && ["lost1", "lost2"].every((id) => !!li(id).querySelector(".work-more")), tidy($("work-groups")));
for (const id of ["lost1", "lost2"]) {
  press(id, "more"); await wait(60);
  check(`its window, ${id}: it can be marked done, given to another and deleted`, sheet("task-sheet") && ["done", "delete"].every((what) => !!$("task-acts").querySelector(`[data-do="${what}"]`)) && !$("task-give").hidden, tidy($("task-acts")));
  $("task-sheet").close();
}
press("lost2", "more"); await wait(60); hub.length = 0; hubSays = () => { TASKS = [NOBODY[0]]; return { task_id: "lost2", deleted: true }; };
$("task-acts").querySelector('[data-do="delete"]').click(); await wait(30); $("ask-yes").click(); await until(() => !li("lost2"));
check("and deleting it takes it out of the list and the number", hub[0]?.[0] === "/owner/tasks/lost2/delete" && !li("lost2") && count() === "1", hub);
await show(Array.from({ length: 120 }, (_, i) => task(`r${i}`, "review")));
check("more than 99: 99+", count() === "99+" && badge() === "99+" && $("work-count").querySelector(".sr").textContent === "超過 99 件等你處理");
check("below the limits nothing is said of them", !tidy($("work-most")));
await show([...Array.from({ length: 500 }, (_, i) => task(`o${i}`, "open")), ...Array.from({ length: 200 }, (_, i) => task(`d${i}`, "done"))], Array.from({ length: 101 }, (_, i) => row(`w${i}`, [{ agent_id: "a3" }], { kind: "approval" })));
check("at the limits: that only the latest are here", tidy($("work-most")) === "較早的核准請求可能沒列出未完成的只列最近 500 件完成的只列最近 200 件" && ids(0).split(",").length === 101, tidy($("work-most")));

// --- drawn again, it stays the same nodes, and the keyboard where it was
await show([task("a", "doing"), task("b", "doing", { state_at: iso(700) }), task("c", "done")]);
const nodeB = li("b"), fold = groups()[0].querySelector("details"); fold.open = true; nodeB.firstChild.focus();
await show([task("b", "review"), task("c", "done"), task("n", "open")]);
check("a row that goes to another group is the same one, with the keyboard still on it", li("b") === nodeB && w.document.activeElement === nodeB.firstChild && ids(0) === "b", w.document.activeElement?.className);
check("what was unfolded stays so", groups()[1].querySelector("details") === fold && fold.open);
await show([task("c", "done"), task("n", "open")]);
check("when it is gone the keyboard is on the one in its place, not lost", $("work").contains(w.document.activeElement) && w.document.activeElement !== $("work"), w.document.activeElement?.id);

// --- what can be done in the row
const ORIGIN = [task("mine", "review", G1), task("stuck", "blocked", { reason: "缺帳號", waiting_user_id: U }), task("fail", "doing", { reason_code: "processing_timeout", also: [{ agent_id: "a5", agent_handle: "away", state: "done", replied: true }, { agent_id: "a3", agent_handle: "scout", state: "open", replied: false }, { agent_id: "a2", agent_handle: "muse", state: "done", replied: true }] }), task("alone", "doing", { reason_code: "processing_timeout" })];
await show(ORIGIN);
check("the buttons: done and send back; answer; give to a bot that was given it, has answered and is there; or pick one", [acts("mine"), acts("stuck"), acts("fail"), acts("alone")].join("|") === "完成,退回|回答|改交給 @muse|改交給別的 bot", [acts("mine"), acts("stuck"), acts("fail"), acts("alone")]);
press("stuck", "answer"); await wait(60);
check("answer: its window, with the keyboard where the answer goes, and the button that sends it", sheet("task-sheet") && w.document.activeElement === $("task-note") && tidy($("task-acts")) === "完成回答並請它繼續刪除", tidy($("task-acts"))); $("task-sheet").close();
press("alone", "pick"); await until(() => $("task-bot").options.length > 1);
check("give to another: its window, with the keyboard on the bots", sheet("task-sheet") && w.document.activeElement === $("task-bot") && options("task-bot").includes("@muse")); $("task-sheet").close();
let hold; hubSays = () => new Promise((ok) => { hold = ok; });
hub.length = 0; press("mine", "done"); press("mine", "done"); await wait(30);
check("pressed twice it is sent once, and says that it can't be pressed now", hub.length === 1 && hub[0][0] === "/owner/tasks/mine/decide" && hub[0][1].decision === "done" && li("mine").querySelector('[data-do="done"]').getAttribute("aria-disabled") === "true", hub);
TASKS = [{ ...ORIGIN[0], state: "done" }, ...ORIGIN.slice(1)]; hold({ ...ORIGIN[0], state: "done" }); await until(() => !li("mine")?.querySelector(".work-acts"));
check("done: it goes to what is done of its goal, and the number is one less", heads().includes("春遊") && doneIds(1) === "mine" && count() === "3", { heads: heads(), n: count() });
{ const had = TASKS, id = "00000000-0000-4000-8000-0000000000ab"; await show([task("asks", "blocked", { title: `問 <@${id}>`, reason: `等 <@${id}> 給帳號`, waiting_user_id: U })]);
  check("a person that a bot names in its reason is a name, not an id", tidy(li("asks")).includes("等 @成員 給帳號") && tidy(li("asks")).includes("問 @成員") && !tidy(li("asks")).includes(id), tidy(li("asks"))); await show(had); }
{ const at = (id, x, y) => li(id).querySelector('[data-do="done"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true, detail: 1, clientX: x, clientY: y })), had = TASKS, two = [task("one", "review"), task("two", "review")];
  await show(two); hub.length = 0; let late = 900; hubSays = async (to) => { await wait(late); late = 0; return { ...two.find((x) => to.includes(x.task_id)), state: "done" }; }; // slow: the row leaves long after the first press
  const first = [...$("work-groups").querySelectorAll("li")].map((n) => n.dataset.id).find((id) => id === "one" || id === "two"), next = first === "one" ? "two" : "one";
  at(first, 50, 50); await wait(1050); at(next, 52, 51); at(next, 52, 51); await wait(30);
  check("the row left and the next came under the finger: the second of two presses is not for that one", hub.length === 1 && hub[0][0].includes(`/${first}/`), hub);
  at(next, 52, 120); await wait(30); check("pressed somewhere else it is", hub.length === 2 && hub[1][0].includes(`/${next}/`), hub); await show(had); }
hub.length = 0; hubSays = () => ({ ...ORIGIN[2], agent_id: "a2", agent_handle: "muse", reason_code: null }); press("fail", "give"); await wait(60);
check("one press gives it to the other bot", JSON.stringify(hub[0]?.slice(0, 2)) === '["/owner/tasks/fail/give",{"agent_id":"a2"}]', hub);
for (const [error, says] of [["task_taken: @scout has this task already", "已經有人認領了：@scout"], ["task_not_yours: only who added it", "只有加入任務的人"], ["task_state: this task is done", "先退回才能再改"], ["permission_denied: you may not post in this channel", "你"], ["hop_limit: this bot can't be given the task now", "沒有成功："]]) {
  await show(ORIGIN); hubSays = () => ({ error }); await quietly(async () => { press("fail", "give"); await wait(60); });
  check(`refused, ${error.split(":")[0]}: said in words`, toastSays().includes(says) && !toastSays().includes(error.split(":")[0]), toastSays());
}
await show([task("ret", "review")]); hubSays = () => task("ret", "open", { reason_code: "daily_limit" }); press("ret", "return"); await wait(60);
check("sent back, but the bot can't take it: that it is unclaimed, and why", hub.at(-1)[1].decision === "return" && toastSays().includes("放回待認領："), toastSays());
await show([task("view", "review", { confirm_user_id: U, added_by_user_id: "u2" }), task("other", "review", { confirm_user_id: "u2", added_by_user_id: "u2" })]);
check("someone else's: no buttons in the row", acts("view") === "完成,退回" && acts("other") === "" && !!li("other"));

// --- to its message
await show([task("t-far", "doing", { channel_id: "ch2", source_message_id: "old1" }), task("t-gone", "doing", { source_message_id: "nowhere" })]);
into.length = 0; press("t-far", "go"); await until(() => $("messages").querySelector('[data-id="old1"].found'));
check("a row leads to its message, also an old one of another channel: there, marked, and the list is closed", !listed() && S.channelId === "ch2" && into.includes("old1") && !!$("messages").querySelector('[data-id="old1"].found') && w.document.activeElement.dataset.id === "old1", { ch: S.channelId, into });
$("work-open").click(); press("t-gone", "go"); await wait(60);
check("a message that is gone: said, and the list stays", listed() && toastSays().length > 3, toastSays());
click("general"); await until(() => $("messages").querySelector('[data-id="plain"]'));

// The message is still being looked up when the person goes somewhere else: they are not taken away from there.
await show([task("t-slow", "doing", { channel_id: "ch2", source_message_id: "old1" }), task("t-gone", "doing", { source_message_id: "nowhere" })]);
const meanwhile = async (id, what, away) => {
  let on; if (!listed()) $("work-open").click();
  slow = new Promise((ok) => { on = ok; }); $("toast").textContent = "";
  press(id, what); await wait(30); if (what === "more") { $("task-now").querySelector('[data-do="go"]').click(); await wait(30); }
  await away(); on(); slow = null; await wait(150);
};
$("work-open").click();
await meanwhile("t-slow", "go", () => click("general"));
check("pressed, and then a channel: the late answer does not lead away from it", S.channelId === "ch1" && !S.found && !listed(), S.channelId);
await meanwhile("t-slow", "go", async () => { click("general"); await wait(30); $("work-open").click(); });
check("left and opened again: it stays open", listed() && S.channelId === "ch1", S.channelId);
await meanwhile("t-gone", "go", () => click("general"));
check("nor is there a word of a message that is gone", !toastSays(), toastSays());
await meanwhile("t-slow", "more", () => $("task-sheet").close());
check("asked for in the task's window, which was closed: the list stays", listed() && S.channelId === "ch1", S.channelId);
await meanwhile("t-slow", "go", () => {});
check("nobody went anywhere: it leads there", !listed() && S.channelId === "ch2" && S.found === "old1", S.channelId);
click("general"); await until(() => $("messages").querySelector('[data-id="plain"]'));

// --- a change while the list is being read: what was read before it does not undo it
const during = async (tasks, f) => { // f makes the change while a read that began before is on its way; then that one answers
  if (!listed()) $("work-open").click();
  await show(tasks);
  let on; const old = structuredClone(tasks); says.task_list = () => new Promise((ok) => { on = () => ok({ data: old, error: null }); });
  const was = asked.task_list.length; heard(); await until(() => asked.task_list.length > was);
  says.task_list = real; await f(); on(); await wait(60);
  return asked.task_list.length - was;
};
const answers = (now, x = {}) => { hubSays = () => { TASKS = [now]; return { ...now, ...x }; }; };
answers(task("race", "done")); let reread = await during([task("race", "review")], async () => { press("race", "done"); await wait(60); });
check("done: it does not come back, nor the number, and the list is read again at once", count() === "" && doneIds(0) === "race" && acts("race") === "" && reread === 2, { n: count(), reread });
answers(task("race", "doing", { agent_id: "a2", agent_handle: "muse" })); reread = await during([task("race", "doing", { reason_code: "processing_timeout", also: [{ agent_id: "a2", agent_handle: "muse", state: "done", replied: true }] })], async () => { press("race", "give"); await wait(60); });
check("given to another: it stays with that one", reads("race").includes("@muse") && count() === "" && reread === 2, { reads: reads("race"), reread });
answers(task("race", "open", { source_message_id: "plain" }), { duplicate: false }); reread = await during([], async () => { click("general"); menuOf("plain").click(); item().click(); submit("task-add-form"); await until(() => !sheet("task-add-sheet")); });
menuOf("plain").click();
check("added: its message still has it", tidy(item()) === "打開任務" && reread === 2, { menu: tidy(item()), reread });
key(item(), "Escape");

// --- making a message a task
TASKS = []; await show([]);
check("every message has the menu, named after who wrote it", $("messages").querySelectorAll(".more-btn").length === $("messages").querySelectorAll(".msg:not(.system)").length && /你|小安/.test(menuOf("plain").getAttribute("aria-label")) && menuOf("plain").getAttribute("aria-haspopup") === "menu", menuOf("plain")?.outerHTML);
menuOf("plain").focus(); menuOf("plain").click();
check("it opens with the keyboard in it", !$("msg-menu").hidden && w.document.activeElement === $("msg-menu").firstChild && tidy($("msg-menu").firstChild) === "開討論串" && tidy(item()) === "加入任務" && item().getAttribute("role") === "menuitem" && menuOf("plain").getAttribute("aria-expanded") === "true", tidy($("msg-menu")));
key(item(), "Escape");
check("Escape closes it, and the keyboard is back on its button", $("msg-menu").hidden && w.document.activeElement === menuOf("plain") && menuOf("plain").getAttribute("aria-expanded") === "false");
menuOf("plain").click(); item().click(); await wait(60);
check("the title is filled in: without the names, the first line, no marks", sheet("task-add-sheet") && $("task-add-title").value === "整理旅館" && w.document.activeElement === $("task-add-title"), $("task-add-title").value);
check("the bots of this channel that can take it, or let one claim it; one that is away says so", /^先不指定\|@away · .+\|@muse\|@orca\|@scout$/.test(options("task-add-bot").split("|").toSorted((a, b) => a.startsWith("先") ? -1 : b.startsWith("先") ? 1 : a < b ? -1 : 1).join("|")) && !$("task-add-help").hidden, options("task-add-bot"));
check("a goal need not be picked", options("task-add-goal") === "沒有目標|新增目標…" && $("task-add-goal").value === "" && $("task-add-new").hidden, options("task-add-goal"));
set("task-add-title", "  "); hub.length = 0; submit("task-add-form"); await wait(30);
check("without a title it is not sent, and that is said", !hub.length && tidy($("task-add-msg")).includes("標題") && w.document.activeElement === $("task-add-title"));
set("task-add-title", "訂旅館"); set("task-add-goal", "new", "change"); set("task-add-goal-name", " 春遊 "); set("task-add-bot", "a2", "change");
hubSays = (at) => at === "/owner/goals" ? { goal_id: "g9", name: "春遊" } : { error: "bot not found", status: 404 };
await quietly(async () => { submit("task-add-form"); await until(() => tidy($("task-add-msg"))); });
check("the goal was made and the task refused: the window stays, with what was typed and why", sheet("task-add-sheet") && $("task-add-title").value === "訂旅館" && tidy($("task-add-msg")).startsWith("沒有加入："), tidy($("task-add-msg")));
const made = task("new1", "doing", { source_message_id: "plain", title: "訂旅館", goal_id: "g9", goal_name: "春遊", agent_id: "a2", agent_handle: "muse" });
hubSays = () => { TASKS = [made]; return { ...made, duplicate: false }; }; submit("task-add-form"); await until(() => !sheet("task-add-sheet"));
check("tried again: the same goal, not another; with the title, the goal and the bot", hub.filter(([at]) => at === "/owner/goals").length === 1 && JSON.stringify(hub.at(-1).slice(0, 2)) === JSON.stringify(["/owner/tasks", { message_id: "plain", title: "訂旅館", goal_id: "g9", agent_id: "a2" }]) && toastSays().includes("交給 @muse"), { hub, t: toastSays() });
await wait(60); menuOf("plain").click();
check("it is a task now: the menu says open", tidy(item()) === "打開任務", tidy(item()));
hub.length = 0; item().click(); await wait(60);
check("the second time opens the one there is, and sends nothing", !hub.length && sheet("task-sheet") && !sheet("task-add-sheet") && $("task-title").textContent === "訂旅館");
$("task-sheet").close();
menuOf("here").click(); item().click(); await wait(30);
check("a goal that was made can be picked for the next", options("task-add-goal") === "沒有目標|春遊|新增目標…", options("task-add-goal"));
hubSays = () => ({ ...task("dup", "doing", { source_message_id: "here", title: "別人先加的" }), duplicate: true }); submit("task-add-form"); await until(() => sheet("task-sheet"));
check("someone else was first: theirs opens, and that is said", !sheet("task-add-sheet") && $("task-title").textContent === "別人先加的" && toastSays() === "這則已經是任務了", toastSays());
$("task-sheet").close();
T.messages.push(msg("long", "ch1", 1, "長".repeat(300)), msg("mail", "ch1", 1, "@orca's 說明"), msg("asks", "ch1", 1, "可以嗎", { type: "approval_request" }));
main().heard.messages({ eventType: "INSERT", new: {}, old: {}, errors: null }); await until(() => menuOf("long"));
menuOf("long").click(); item().click();
check("a long first line is cut", [...$("task-add-title").value].length === 120 && $("task-add-title").value.endsWith("…")); $("task-add-sheet").close();
menuOf("mail").click(); item().click();
check("a name that belongs to the sentence stays", $("task-add-title").value === "@orca's 說明", $("task-add-title").value); $("task-add-sheet").close();
check("a request for approval can't be one: no menu", !menuOf("asks") && !!$("messages").querySelector('[data-id="asks"]'));

// --- 🔒
click("secret"); await until(() => menuOf("sealed"));
menuOf("sealed").click(); hub.length = 0;
check("🔒: it can be reached, says that it can't and why", item().getAttribute("aria-disabled") === "true" && w.document.activeElement === item() && $(item().getAttribute("aria-describedby")).textContent === "🔒 頻道還不能加任務，因為標題會存成沒有加密的文字", tidy($("msg-menu")));
item().click(); await wait(30);
check("and pressing it does nothing", !hub.length && !sheet("task-add-sheet"));
key(item(), "Escape"); click("general"); await until(() => menuOf("plain"));

// --- one task
$("work-open").click();
const FULL = task("full", "review", { ...G1, title: "比價", also: [{ agent_id: "a2", agent_handle: "muse", state: "done", replied: true }, { agent_id: "a3", agent_handle: "scout", state: "timeout", replied: false }] });
LOG = [{ at: iso(900), kind: "added", from_state: null, to_state: "open", by_user_id: U, by_agent_id: null, agent_id: null, reason_code: null, note: null }, { at: iso(800), kind: "claimed", from_state: "open", to_state: "doing", by_user_id: null, by_agent_id: "a1", agent_id: "a1", reason_code: null, note: null },
  { at: iso(700), kind: "expired", from_state: "doing", to_state: "open", by_user_id: null, by_agent_id: null, agent_id: "a1", reason_code: "task_overdue", note: null }, { at: iso(600), kind: "returned", from_state: "review", to_state: "doing", by_user_id: "u2", by_agent_id: null, agent_id: "a1", reason_code: null, note: "少了一家" }];
await show([FULL]); press("full", "more"); await until(() => $("task-log").children.length === 4);
check("its window: the state, the channel, the goal, who checks it", /待你確認 @orca/.test(tidy($("task-now"))) && ["general", "春遊", "確認的人 你"].every((x) => tidy($("task-now")).includes(x)), tidy($("task-now")));
check("what happened to it: who, what, why, and the word that was added", asked.task_history.at(-1).p_task_id === "full" && /你 加入任務.*@orca 認領了.*@orca 逾期，放回待認領.*阿明 退回給 @orca少了一家/.test(tidy($("task-log"))), tidy($("task-log")));
check("whom it was given to as well, and one press to give it to the one that answered", /也派給了@muse .*改交給 @muse.*@scout/.test(tidy($("task-also"))) && $("task-also").querySelectorAll("button").length === 1, tidy($("task-also")));
await until(() => $("task-bot").options.length > 1);
check("it can be given to another bot of this channel, not to the one that has it", !options("task-bot").includes("orca") && options("task-bot").includes("@scout") && $("task-give-go").disabled, options("task-bot"));
const readOnly = { id: "m4", workspace_id: WS, kind: "agent", user_id: null, agent_id: "a4", channel_id: "ch1", permission: "read" }; T.channel_members.push(readOnly);
$("task-sheet").close(); press("full", "more"); await until(() => $("task-bot").options.length > 1);
check("nor to one that may only read here", options("task-bot").includes("@scout") && !options("task-bot").includes("coder"), options("task-bot"));
T.channel_members.splice(T.channel_members.indexOf(readOnly), 1);
set("task-note", "再找一家"); set("task-name", "比價（改");
await show([{ ...FULL, handed_in: "reply" }]);
check("what is typed stays when the task changes under it", $("task-note").value === "再找一家" && $("task-name").value === "比價（改" && tidy($("task-now")).includes("回覆了，請看是不是做完"));
hub.length = 0; hubSays = () => { TASKS = [{ ...FULL, state: "doing" }]; return TASKS[0]; }; $("task-acts").querySelector('[data-do="return"]').focus(); $("task-acts").querySelector('[data-do="return"]').click(); await until(() => !$("task-note").value);
check("sent back with the word, which is used up; the state follows", hub[0][1].decision === "return" && hub[0][1].note === "再找一家" && tidy($("task-now")).includes("進行中") && !$("task-acts").querySelector('[data-do="return"]'), hub);
check("the button that was pressed is gone, the keyboard is not", $("task-sheet").contains(w.document.activeElement));
hub.length = 0; hubSays = () => { TASKS = [{ ...TASKS[0], title: "比價（改" }]; return TASKS[0]; }; submit("task-edit"); await until(() => toastSays() === "存好了");
check("only what was changed is sent", JSON.stringify(hub[0]) === JSON.stringify(["/owner/tasks/full/edit", { title: "比價（改" }, "POST"]) && $("task-title").textContent === "比價（改" && $("task-save").disabled, hub);
{ const was = structuredClone(TASKS[0]); hub.length = 0; hubSays = (at) => { if (at === "/owner/goals") return new Promise((ok) => { setTimeout(() => ok({ goal_id: "g77", name: "新的" }), 40); }); TASKS = [{ ...TASKS[0], goal_id: "g77", goal_name: "新的" }]; return TASKS[0]; };
  set("task-goal", "new", "change"); set("task-goal-name", "新的"); submit("task-edit"); const off = $("task-save").disabled; submit("task-edit"); await until(() => hub.some(([at]) => at.endsWith("/edit"))); await wait(60);
  check("saved twice with a new goal: the goal is made once, and the task changed once", off && hub.map(([at]) => at).join() === "/owner/goals,/owner/tasks/full/edit", { off, hub }); await show([was]); }
hub.length = 0; hubSays = () => { TASKS = [{ ...TASKS[0], goal_id: null, goal_name: null }]; return TASKS[0]; }; set("task-goal", "", "change"); $("task-edit").dispatchEvent(new w.Event("input", { bubbles: true })); submit("task-edit"); await until(() => hub.length); await wait(30);
check("the goal can be taken away", JSON.stringify(hub[0]?.[1]) === '{"goal_id":null}', hub);
hub.length = 0; hubSays = () => { TASKS = [{ ...TASKS[0], agent_id: "a3", agent_handle: "scout" }]; return TASKS[0]; }; set("task-bot", "a3", "change"); submit("task-give"); await until(() => tidy($("task-now")).includes("scout"));
check("given to the bot that was picked", hub[0][0] === "/owner/tasks/full/give" && hub[0][1].agent_id === "a3", hub);
$("task-sheet").close();
await show([task("over", "done", { also: [{ agent_id: "a2", agent_handle: "muse", state: "open", replied: false }, { agent_id: "a3", agent_handle: "scout", state: "done", replied: false }] })]); press("over", "more"); await wait(60);
check("done: a bot that had not begun is told as under the message, one that only read it says so, and it can be sent back but not given", /@muse 任務已完成.*@scout 看過了，沒有回覆/.test(tidy($("task-also"))) && tidy($("task-acts")) === "退回刪除" && $("task-give").hidden, [tidy($("task-also")), tidy($("task-acts"))]); $("task-sheet").close();

// --- deleting
const del = () => $("task-acts").querySelector('[data-do="delete"]'), open = async (id) => { press(id, "more"); await wait(60); };
const yes = async () => { del().click(); $("ask-yes").click(); await wait(60); };
const quiet = () => $("toast").replaceChildren();
await show([task("d1", "doing"), task("d2", "review"), task("d3", "done")]); await open("d1"); hub.length = 0;
check("a task of mine: delete comes last, as a dangerous one", tidy($("task-acts")) === "完成刪除" && $("task-acts").lastElementChild === del() && del().classList.contains("danger"), $("task-acts").innerHTML);
del().click();
check("it asks first, in these words and no others", sheet("ask") && tidy($("ask-title")) === "刪除這個任務？" && tidy($("ask-text")) === "原訊息會留著。" && tidy($("ask-yes")) === "刪除" && tidy($("ask-no")) === "取消" && $("ask-yes").classList.contains("danger") && !hub.length, [tidy($("ask")), hub]);
$("ask-no").click(); await wait(30);
check("cancelled: nothing is sent, the task stays", !sheet("ask") && !hub.length && sheet("task-sheet") && !!li("d1"), hub);
del().click(); $("ask").close(); await wait(30);
check("closed any other way, as signing out does: nothing either", !hub.length && sheet("task-sheet"), hub);
{ let answer; hubSays = () => new Promise((ok) => { answer = ok; }); quiet(); await yes();
  says.task_history = () => ({ data: null, error: { message: "task not found" } }); TASKS = [TASKS[1], TASKS[2]]; const n = asked.task_history.length; heard(); await until(() => asked.task_history.length > n); await wait(60);
  check("on its way, and gone from the database already: the window stays and nothing says that it can't be seen", sheet("task-sheet") && toastSays() === "", toastSays());
  del().click(); await wait(30);
  check("it can't be pressed again", !sheet("ask") && del().getAttribute("aria-disabled") === "true" && hub.length === 1, hub);
  // An answer about its record that is still on its way when the deletion is.
  let late; const gone = says.task_history; says.task_history = () => new Promise((ok) => { late = ok; }); heard(); await until(() => late);
  const reads0 = asked.task_list.length, box = $("task-sheet");
  // As a browser does: "close" is told later, and the answer about the record can come in between.
  box.close = function () { this.open = false; late(gone()); setTimeout(() => this.dispatchEvent(new w.Event("close")), 20); };
  answer({ task_id: "d1", deleted: true }); await wait(90); delete box.close; says.task_history = () => ({ data: [], error: null });
  check("confirmed: sent once", JSON.stringify(hub) === JSON.stringify([["/owner/tasks/d1/delete", {}, "POST"]]), hub);
  check("done: the window closes, the row is gone, and it says so, not that the task can't be seen", !sheet("task-sheet") && !li("d1") && !!li("d2") && toastSays() === "已刪除", toastSays());
  check("the keyboard is in the list, which is read again", w.document.activeElement === $("work") && asked.task_list.length > reads0, [w.document.activeElement?.id, asked.task_list.length - reads0]); }
await open("d3"); hub.length = 0; hubSays = () => { TASKS = [TASKS[0]]; return { task_id: "d3", deleted: true }; }; await yes();
check("a done one can be deleted too", hub[0]?.[0] === "/owner/tasks/d3/delete" && !li("d3") && !sheet("task-sheet"), hub);
await open("d2"); quiet(); hubSays = () => ({ error: "task_not_yours: only who added it" }); await quietly(yes);
check("refused: why, and the task and its window stay", toastSays().startsWith("沒有成功：只有加入任務的人") && sheet("task-sheet") && !!li("d2") && del().getAttribute("aria-disabled") !== "true", toastSays());
for (const error of ["task not found", "task_deleted: a person deleted this task; there is nothing left to do or hand in"]) for (const [what, press] of [["delete", yes], ["done", async () => { $("task-acts").querySelector('[data-do="done"]').click(); await wait(60); }]]) {
  quiet(); hubSays = () => ({ error }); await quietly(press);
  check(`someone else was a moment earlier (${what}, ${error.slice(0, 14)}): it says that the task can't be seen any more`, toastSays() === "沒有成功：這個任務看不到了", toastSays());
}
{ let answer; hubSays = () => new Promise((ok) => { answer = ok; }); quiet(); await yes(); const me = S.session; S.session = { ...me, user: { ...me.user, id: "u9" } }; answer({ task_id: "d2", deleted: true }); await wait(60); S.session = me;
  check("another account by the time it answers: nothing is said or taken away", toastSays() === "" && S.work.tasks.some((x) => x.task_id === "d2"), toastSays()); }
await show(TASKS); hub.length = 0; del().click(); const asking = sheet("ask"); says.task_history = () => ({ data: null, error: { message: "task not found" } }); await quietly(async () => { heard(); await until(() => !sheet("task-sheet")); });
check("someone else deletes it while it asks: the window closes and says so", asking && !sheet("task-sheet") && toastSays() === "這個任務看不到了", toastSays());
$("ask-yes").click(); await wait(60);
check("and yes then sends nothing", asking && !hub.length && !sheet("ask"), hub);
says.task_history = () => ({ data: [], error: null });
await show([task("theirs", "review", { confirm_user_id: "u2", added_by_user_id: "u2" })]); press("theirs", "more"); await wait(60);
check("not mine: nothing to delete it with", !del());
check("not mine: no buttons but why, and the title can only be read", $("task-acts").hidden && $("task-give").hidden && $("task-note-row").hidden && tidy($("task-only")).startsWith("只有加入任務的人") && $("task-name").readOnly, tidy($("task-only")));
says.task_history = () => ({ data: null, error: { message: "task not found" } }); await quietly(async () => { heard(); await until(() => !sheet("task-sheet")); });
check("it can't be seen any more: the window closes and says so", !sheet("task-sheet") && toastSays() === "這個任務看不到了", toastSays());

await show([task("asksme", "blocked", { reason: "缺帳號", waiting_user_id: U, confirm_user_id: "u2", added_by_user_id: "u2" })]);
check("it waits for me, but I can't send it back: the row says where to answer, and pressing it leads there", count() === "1" && acts("asksme") === "" && reads("asksme").includes("請到原訊息回覆"), reads("asksme"));
says.task_history = () => ({ data: [], error: null }); press("asksme", "more"); await wait(60);
check("so does its window, and who can do the rest", /^請到原訊息回覆.*只有加入任務的人/.test(tidy($("task-only"))) && $("task-note-row").hidden, tidy($("task-only"))); $("task-sheet").close();
await show([task("stuck", "blocked", { reason: "缺帳號", waiting_user_id: U })]);
check("who can answer it here is not sent there", acts("stuck") === "回答" && !reads("stuck").includes("請到原訊息"), reads("stuck"));

// --- how often it is read: open as things happen, else only for the number
await (async () => {
  await wait(1300); // what was asked for before is read
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout, now = Date.now, clocks = new Map(); let n = 0;
  const soon = () => [...clocks.values()].map(([, ms]) => ms), run = async () => { const all = [...clocks.values()]; clocks.clear(); for (const [f] of all) f(); await wait(60); };
  // Only the clocks of the list: those of the time limits are longer, all others shorter.
  globalThis.setTimeout = (f, ms, ...rest) => { if (!(ms >= 900 && ms <= 10000)) return set(f, ms, ...rest); clocks.set(`c${++n}`, [f, ms]); return `c${n}`; };
  globalThis.clearTimeout = (id) => clocks.delete(id) || clear(id);
  try {
    heard(); check("open: within a second", soon().join() === "1000", soon()); await run();
    click("general"); clocks.clear(); const was = asked.task_list.length;
    for (let i = 0; i < 20; i++) heard();
    check("closed and just read: one read, up to ten seconds after the last", soon().length === 1 && soon()[0] > 9000 && soon()[0] <= 10000 && asked.task_list.length === was, soon());
    TASKS = [task("new", "review")]; $("work-open").click(); await wait(60);
    check("opened meanwhile: read at once, not when that time is over", asked.task_list.length === was + 1 && !soon().length && !!li("new"), { more: asked.task_list.length - was, soon: soon() });
    click("general"); heard();
    check("closed again: the long one", soon().length === 1 && soon()[0] > 9000, soon());
    const later = now() + 60000; clocks.clear(); $("work-open").click(); await wait(60); click("general"); Date.now = () => later; heard();
    check("closed, and long not read: the number does not wait", soon().join() === "1000", soon());
    $("work-open").click(); await wait(60); // reads what is still waiting
  } finally { Date.now = now; globalThis.setTimeout = set; globalThis.clearTimeout = clear; }
})();

// --- a plan with room for so many tasks at a time
{
  const quota = () => tidy($("work-quota").querySelector("[aria-hidden]")), spoken = () => tidy($("work-quota").querySelector(".sr")), rest = () => $("work-unlisted").hidden ? "" : tidy($("work-unlisted")), note = () => tidy($("work-full"));
  const FULL = "Free 方案同時最多 2 個任務，完成一個就能再加", two = [task("q1", "review"), task("q2", "doing")];
  const LESS = "Free 方案同時最多 2 個任務，少於 2 個就能再加";
  S.workspace.owner_id = U; // the plan is theirs; for a member see below
  if (!listed()) $("work-open").click();
  const planIs = async (x) => { PLAN = x; S.planAt = 0; tick(); await until(() => S.plan?.enforced === x.enforced && !!S.plan.tasks === !!x.tasks); await wait(300); };
  const PLANS = { plan: "free", source: "default", expires_at: null, choice: { plan: "free", units: 3, bots: [] }, bot_messages: { used: 0 }, light_per_bot: 4, plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000 }] };
  QUOTA = { used: 2, limit: 2, plan: "Free" }; await show(two);
  check("limits are off: neither the number nor the column of messages is asked for, by any read so far, and nothing shows", !asked.task_quota.length && !wanted && $("work-quota").hidden && $("work-full").hidden && $("work-unlisted").hidden && !!li("q1"), [asked.task_quota.length, wanted]);
  await planIs({ ...PLANS, enforced: true }); await show(two);
  check("nor of a database that has limits, but none for tasks yet", !asked.task_quota.length && !wanted && $("work-quota").hidden, [asked.task_quota.length, wanted]);
  await planIs({ ...PLANS, enforced: true, tasks: { used: 2, limit: 2 } });
  check("one that has: both are asked for as soon as the page knows", asked.task_quota.length > 0 && wanted > 0 && quota().includes("2 / 2"), [asked.task_quota.length, wanted, quota()]);
  QUOTA = null; await show(two); check("a plan without a limit: nothing of it", $("work-quota").hidden && !tidy($("work-quota")) && $("work-full").hidden);
  QUOTA = { used: 1, limit: 2, plan: "Free" }; await show([two[0]]);
  check("with a limit: how many of how many, and in words for who hears it", !$("work-quota").hidden && quota().includes("1 / 2") && spoken() === "未完成的任務 1 個，最多 2 個" && $("work-full").hidden, tidy($("work-quota")));
  QUOTA.used = 2; await show(two);
  check("full: that too, with the plan and the number as the server says them", quota().includes("2 / 2") && note() === FULL && !$("work-full").hidden, note());
  QUOTA = { used: 4, limit: 3, plan: "Basic" }; await show(two);
  check("more than there is room for now: as it is, and when there is room again", quota().includes("4 / 3") && note() === "Basic 方案同時最多 3 個任務，少於 3 個就能再加", note());
  QUOTA = { used: 2, limit: 2, plan: "Free" }; await show(two);
  check("all of them are listed: no word of others", rest() === "", rest());
  const REST = "沒列在這裡的也算，例如封存頻道、其他工作區";
  await show([two[0], task("q9", "done"), task("q8", "open", { channel_id: "ch5" })]);
  check("full, but fewer are listed, one is in an archived channel: that others count too", quota().includes("2 / 2") && note() === FULL && rest() === REST, rest());
  await show([]);
  check("nothing is listed and it is full all the same: how much, why, and that it is not from here", quota().includes("2 / 2") && note() === FULL && rest() === REST && !$("work-none").hidden, rest());
  check("and it does not say to add one: there is no room", tidy($("work-none")) === "這裡沒有任務回到 #general", tidy($("work-none")));
  QUOTA.used = 1; await show([]); check("not full: that is of no use yet", rest() === "" && quota().includes("1 / 2"), rest());
  check("room again: how to add one", tidy($("work-none")).startsWith("還沒有任務，從訊息的 ⋯ 加入"), tidy($("work-none")));
  QUOTA.used = 2; await show(two);
  // Before the list is read again.
  const late = async (f) => { let on; says.task_list = () => new Promise((ok) => { on = () => ok({ data: structuredClone(TASKS), error: null }); }); await f(); const got = [quota(), note()].join(); says.task_list = real; on(); await wait(60); return got; };
  answers(task("q1", "done")); let now = await late(async () => { press("q1", "done"); await wait(60); });
  check("one is done: there is room at once", now.includes("1 / 2") && !now.includes("最多"), now);
  await show([task("q1", "done"), two[1]]); QUOTA.used = 1; await show([task("q1", "done"), two[1]]);
  answers(task("q1", "doing")); now = await late(async () => { li("q1").querySelector(".work-more").click(); $("task-acts").querySelector('[data-do="return"]').click(); await wait(60); $("task-sheet").close(); });
  check("sent back: it counts again at once", now.includes("2 / 2") && now.includes(FULL), now);
  QUOTA.used = 1; await show([two[1]]);
  answers(task("q3", "open", { source_message_id: "plain" }), { duplicate: false });
  now = await late(async () => { click("general"); menuOf("plain").click(); item().click(); submit("task-add-form"); await until(() => !sheet("task-add-sheet")); $("work-open").click(); });
  check("added: it counts at once", now.includes("2 / 2"), now);
  const drop = async (id) => { hubSays = () => { TASKS = TASKS.filter((x) => x.task_id !== id); return { task_id: id, deleted: true }; }; li(id).querySelector(".work-more").click(); $("task-acts").querySelector('[data-do="delete"]').click(); $("ask-yes").click(); await wait(60); };
  QUOTA.used = 2; await show(two); now = await late(() => drop("q1"));
  check("an unfinished one is deleted: there is room at once", now.includes("1 / 2") && !now.includes("最多"), now);
  QUOTA.used = 1; await show([task("q1", "done"), two[1]]); now = await late(() => drop("q1"));
  check("a done one is deleted: the number stays", now.includes("1 / 2"), now);
  QUOTA.used = 2; await show(two); click("general"); hub.length = 0;
  hubSays = (at) => at === "/owner/goals" ? { goal_id: "g77", name: "新的" } : { error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" };
  const full = async () => { set("task-add-title", "我打的標題"); await quietly(async () => { submit("task-add-form"); await until(() => tidy($("task-add-msg"))); }); return [sheet("task-add-sheet"), $("task-add-title").value, tidy($("task-add-msg"))].join("|"); };
  const same = `true|我打的標題|${FULL}`;
  menuOf("plain").click(); item().click();
  check("full, and another is to be added: it is said before anything is typed", tidy($("task-add-full")) === FULL && !$("task-add-full").hidden, tidy($("task-add-full")));
  now = await full(); check("pressed all the same: not added, why, and what was typed stays", now === same && $("task-add-full").hidden && !$("task-add-go").disabled, now);
  hub.length = 0; set("task-add-goal", "new", "change"); set("task-add-goal-name", "新的"); now = await full();
  check("nor is a goal made for nothing", now === same && !hub.some(([at]) => at === "/owner/goals") && $("task-add-goal-name").value === "新的", hub);
  $("task-add-sheet").close();
  QUOTA.used = 1; await show([two[1]]); $("work-open").click(); menuOf("here").click(); item().click(); await wait(30);
  check("room as far as this page knows", $("task-add-full").hidden); QUOTA.used = 2; now = await full();
  check("someone else took it meanwhile, here from another message: the same words", now === same, now); $("task-add-sheet").close(); await wait(60);
  check("and the list shows that it is full", quota().includes("2 / 2") && note() === FULL, quota());
  menuOf("plain").click(); item().click();
  hubSays = () => { QUOTA.used = 7; return { error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" }; };
  now = await full();
  check("over it by now, after a change of plan: not that one of them makes room", now === same.replace(FULL, LESS), now);
  says.task_quota = () => ({ data: null, error: { message: "down" } }); now = await full();
  check("how many can't be read: what is true in any case", now === same.replace(FULL, LESS), now); says.task_quota = () => ({ data: structuredClone(QUOTA), error: null });
  { // the code says why, and the sentence nothing
    const before = hubSays; hubSays = () => ({ error: "boom", reason: "task_limit", limit: 2, plan: "Free" }); now = await full();
    check("only the code says that it is full: the same words", now === same.replace(FULL, LESS), now);
    hubSays = () => ({ error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", reason: "nobody_knows" }); now = await full();
    check("a code that the page doesn't know: the sentence decides", now === same.replace(FULL, LESS), now);
    hubSays = () => ({ error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", reason: "message_gone" }); now = await full();
    check("another code that the page knows: not that the list is full", now === same.replace(FULL, "沒有加入：找不到，可能剛被移除或收回了。請重新整理頁面"), now); hubSays = before;
  }
  // The answer about how many never comes: only so long is it waited for.
  const stuck = async (f) => {
    const { setTimeout: set } = globalThis, ends = [], held = []; says.task_quota = () => new Promise((ok) => held.push(ok));
    globalThis.setTimeout = (g, ms, ...rest) => ms === 5000 ? ends.push(g) : set(g, ms, ...rest);
    try { await f(); await until(() => ends.length); const shut = $("task-add-go").disabled; ends.forEach((g) => g()); await until(() => tidy($("task-add-msg"))); await wait(30); return [ends.length, shut, tidy($("task-add-msg")), $("task-add-go").disabled].join("|"); }
    finally { globalThis.setTimeout = set; says.task_quota = () => ({ data: structuredClone(QUOTA), error: null }); held.forEach((ok) => ok(says.task_quota())); await wait(60); }
  };
  await quietly(async () => { now = await stuck(() => { set("task-add-title", "我打的標題"); submit("task-add-form"); }); });
  check("refused, and how many is never answered: after five seconds what is true in any case, and it can be pressed again", now === `1|true|${LESS}|false`, now);
  $("task-add-sheet").close(); QUOTA.used = 2; await show([]); await show(two); menuOf("plain").click(); item().click(); set("task-add-goal", "new", "change"); set("task-add-goal-name", "新的"); hub.length = 0;
  await quietly(async () => { now = await stuck(() => { set("task-add-title", "我打的標題"); submit("task-add-form"); }); });
  check("nor does it wait longer before a goal is made; none is", now === `1|true|${LESS}|false` && !hub.length, [now, hub]);
  $("task-add-sheet").close();
  // The window is open while the list is read.
  QUOTA.used = 1; await show([two[1]]); menuOf("plain").click(); item().click(); const before = $("task-add-full").hidden; QUOTA.used = 2; await show(two);
  check("the last place goes while the window is open: it says so by itself", before && tidy($("task-add-full")) === FULL && !$("task-add-full").hidden, [before, tidy($("task-add-full"))]);
  $("task-add-sheet").close();
  says.task_quota = () => ({ data: null, error: { message: "down" } }); await show([two[1], task("q5", "doing")]);
  check("the number can't be read this time: the last one stays, beside the list of now", quota().includes("2 / 2") && note() === FULL && !!li("q5"), [quota(), note()]);
  says.task_quota = () => ({ data: structuredClone(QUOTA), error: null });

  // ---- whoever is not the owner sees only whether it is full
  const OTHERS = "任務已滿，有任務完成後才能再加", bare = () => $("work-quota").hidden && !tidy($("work-quota")) && !rest();
  S.workspace.owner_id = "u2"; hubSays = () => ({ error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" });
  QUOTA = { full: false }; await show(two);
  check("not the owner, and there is room: nothing of it", bare() && $("work-full").hidden && !note(), [tidy($("work-quota")), note()]);
  QUOTA = { full: true }; await show(two);
  check("full: one sentence without a number", bare() && !$("work-full").hidden && note() === OTHERS, [tidy($("work-quota")), note(), rest()]);
  now = await late(async () => { answers(task("q1", "done")); press("q1", "done"); await wait(60); });
  check("one of them is done: it stays as it is until the list is read again", now === `,${OTHERS}`, now);
  QUOTA = { full: false }; await show([two[1]]); check("read again: gone", $("work-full").hidden && !note(), note());
  QUOTA = { full: true }; await show([]);
  check("full with nothing listed: that, and no word of adding one", bare() && note() === OTHERS && tidy($("work-none")) === "這裡沒有任務回到 #general", [note(), tidy($("work-none"))]);
  await show(two); hubSays = () => ({ error: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" });
  menuOf("plain").click(); item().click(); const told = tidy($("task-add-full")), asks = asked.task_quota.length; now = await full();
  check("the window says the same, before and after it is refused", told === OTHERS && now === same.replace(FULL, OTHERS), [told, now]);
  hubSays = () => ({ error: "task_limit" }); now = await full(); check("also where the refusal has no number", now === same.replace(FULL, OTHERS), now);
  hubSays = () => ({ error: "boom", reason: "task_limit" }); now = await full(); check("and where only the code says it", now === same.replace(FULL, OTHERS), now);
  $("task-add-sheet").close(); setLang("en"); await wait(60);
  check("in English too", note() === "The task list is full. You can add another once tasks are finished", note()); setLang("zh-Hant");
  QUOTA = { used: 2, limit: 2, plan: "Free" }; await show([]); await show(two); check("a database that answers as before: the same", bare() && note() === OTHERS, [tidy($("work-quota")), note()]);
  QUOTA.used = 1; await show(two); check("and with room nothing", bare() && $("work-full").hidden, tidy($("work-quota")));
  QUOTA = { full: true }; S.workspace.owner_id = U; await show(two); check("the owner, to whom it answers without numbers: no broken ones", bare() && note() === OTHERS, [tidy($("work-quota")), note()]);
  QUOTA = { used: 2, limit: 2, plan: "Free" }; await show([]); await show(two);
  setLang("en"); await wait(60);
  check("in English", note() === "The Free plan has room for 2 tasks at a time. Finish one to add another" && spoken() === "2 unfinished tasks, up to 2 allowed", [note(), spoken()]);
  QUOTA = { used: 1, limit: 1, plan: "Free" }; await show([two[1]]);
  check("and of a single one", note() === "The Free plan has room for 1 task at a time. Finish it to add another" && spoken() === "1 unfinished task, up to 1 allowed", [note(), spoken()]); setLang("zh-Hant"); await wait(30);
  QUOTA = null; await show(two); check("the limits are switched off: it is gone", $("work-quota").hidden && $("work-full").hidden && !tidy($("work-quota")));
  says.task_quota = () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.task_quota" } });
  const warned = [], { warn } = console; console.warn = (...x) => warned.push(x.join(" ")); await show(two); const n = asked.task_quota.length; await show(two); console.warn = warn;
  check("a database without it: nothing of it, no word, and it is not asked for again", $("work-quota").hidden && !warned.length && $("stale-note").hidden && asked.task_quota.length === n && !!li("q1"), { warned, asked: asked.task_quota.length - n });

  // ---- a hand-off that is not in the list, because it was full
  const sent = (id, x) => msg(id, "ch1", 1, "@orca 訂車票", { type: "task_request", mentioned_agent_ids: ["a1"], ...x }), LOST = "送出時任務已滿，沒有進任務清單。派工照常。";
  T.messages.push(sent("h-both", { task_listed: false, body: "@orca 訂車票，訂好跟 @阿明 說", mentioned_people: [{ id: "u2", at: 14, len: 3 }] }), sent("h-out", { task_listed: false }), sent("h-in", { task_listed: true }), sent("h-none", { task_listed: false, body: "訂車票", mentioned_agent_ids: [] }), sent("h-old", { task_listed: null }));
  await show(two); click("general"); S.refreshedAt = 0; tick(); const card = (id) => tidy($("messages").querySelector(`[data-id="${id}"] .card`));
  await until(() => card("h-old"));
  check("its card says that it is not in the list, why, and that the bot has it all the same; the others say nothing", card("h-out").includes(LOST) && !card("h-in").includes("清單") && !card("h-old").includes("清單"), [card("h-out"), card("h-in")]);
  check("one that names no bot: that it is not in the list, and not that a bot has it", card("h-none").includes("沒有指定 bot") && card("h-none").includes("送出時任務已滿，沒有進任務清單。") && !card("h-none").includes("照常"), card("h-none"));
  check("one that calls a person too: whom, and that it is not in the list", card("h-both").includes("訂好跟 @阿明 說") && tidy($("messages").querySelector('[data-id="h-both"] .card .at-person')) === "@阿明" && card("h-both").includes(LOST), card("h-both"));
  check("that is no failure", !$("messages").querySelector('[data-id="h-out"] .card .bad') && !/失敗/.test(card("h-out")), card("h-out"));
  await show([task("later", "open", { source_message_id: "h-out" })]); await until(() => !card("h-out").includes(LOST));
  check("added later: it is in the list, and the card says no more of it", !card("h-out").includes("清單"), card("h-out"));
  columnless = true; click("dev"); await until(() => $("messages").querySelector('[data-id="there"]')); await wait(60);
  const first = refused; click("general"); await until(() => $("messages").querySelector('[data-id="plain"]')); await wait(60);
  check("a database without that column: the first read finds out, the messages are there all the same", first > 0 && refused === first && !!$("messages").querySelector('[data-id="h-old"]') && $("stale-note").hidden, [first, refused]);
  $("work-open").click(); await show(two); S.workspace.owner_id = "u2";
}

// --- live, failures
check("a sign that comes while the tab is hidden reads nothing", await (async () => { const was = asked.task_list.length; hidden = true; heard(); await wait(1200); hidden = false; return asked.task_list.length === was; })());
check("many signs are one read", await (async () => { const was = asked.task_list.length; for (let i = 0; i < 20; i++) heard(); await until(() => asked.task_list.length > was); await wait(1200); return asked.task_list.length === was + 1; })());
check("a message that fails anywhere is a sign too", live().filters.message_state_log === "state=in.(failed,timeout)" && await (async () => { const was = asked.task_list.length; live().heard.message_state_log({ new: { workspace_id: WS } }); return until(() => asked.task_list.length > was); })());
check("so is a note of the owner's in the log, which is how a deleted task is told", live().filters.owner === "component=eq.owner" && await (async () => { const was = asked.task_list.length; live().heard.owner({ new: { workspace_id: "other" } }); await wait(1200); const other = asked.task_list.length; live().heard.owner({ new: { workspace_id: WS } }); return other === was && await until(() => asked.task_list.length > was); })());
check("no clock of its own: the one of the page is all there is", timers.join() === "5000", timers);
await quietly(async () => {
  const was = live(); was.status("CHANNEL_ERROR"); await wait(30);
  check("the connection goes down: it is let go, and the first one stays", gone.includes(was) && !gone.includes(main()));
  S.refreshedAt = 0; tick(); await until(() => live() !== was);
  check("the next read of everything starts another", live() !== was);
  TASKS = [task("kept", "doing")]; heard(); await until(() => li("kept"));
  says.task_list = async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }); const n = asked.task_list.length; heard(); await until(() => asked.task_list.length > n); await wait(60);
  check("a read that fails keeps what was there", !!li("kept") && listed());
  says.task_list = real;
});

// --- English
setLang("en"); await wait(30); await show([task("e1", "review", { handed_in: "reply" }), task("e2", "blocked", { waiting_user_id: U, reason: "no account" }), task("e3", "done")]);
check("in English", heads() === "Waiting on you,No goal" && reads("e1").includes("For you to check") && reads("e1").includes("It replied. See whether it is done") && reads("e2").includes("waiting for you") && acts("e1") === "Mark done,Send back" && $("channel-title").textContent === "Tasks" && !/[\u4e00-\u9fff]/.test(tidy($("work")).replace(/做/g, "")), tidy($("work")));
setLang("zh-Hant");

// --- signed out, nothing stays; and a database from before
click("general"); await until(() => menuOf("plain"));
says.waiting_on_me = () => ({ data: null, error: { code: "PGRST202", message: "no function" } }); await show([task("only", "review")]);
check("only the second function is missing: the tasks are there all the same", count() === "1", count());
says.task_list = () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.task_list" } });
asked.channel_threads = []; says.channel_threads = () => ({ data: null, error: { code: "PGRST202", message: "no function" } }); // such a one has no threads either
S.threadsOn = undefined;
await quietly(async () => { again(); await until(() => $("work-open").hidden); });
check("a database without it: no way to it, no number, no menu at a message, and the rest as it was", $("work-open").hidden && count() === "" && !$("menu").classList.contains("waits") && !$("messages").querySelector(".more-btn") && !!$("messages").querySelector(".reply-btn") && $("messages").textContent.includes("修好登入"));
const last = asked.task_list.length; S.refreshedAt = 0; tick(); await wait(300);
check("and it is not asked for again", asked.task_list.length === last);
const { warn } = console; console.warn = () => {}; db.auth.tell("SIGNED_OUT", null); await wait(60); console.warn = warn;
check("signed out: nothing of it is left", S.work === null && !$("work-groups").children.length && !listed() && gone.includes(live()));

done();
