// The list of work: what this person asked of bots in all channels, as my_work() gives it. web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node work.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = process.env.WEB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/"; // WEB: another copy of web/, to see the checks fail there
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-work-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
let hidden = false; Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
const into = []; w.HTMLElement.prototype.scrollIntoView = function () { into.push(this.dataset.id); };
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(30); return f(); };

const WS = "ws1", U = "u1", start = Date.now(), iso = (ago = 0) => new Date(start - ago * 1000).toISOString();
const msg = (id, channel_id, ago, body, x = {}) => ({ id, workspace_id: WS, channel_id, reply_to_id: null, sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 0, created_at: iso(ago), ...x });
const HANDLES = ["orca", "muse", "scout", "coder", "jobs", "away", "caller", "cron", "poll", "noauth"];
const conn = (i, x = {}) => ({ id: `k${i}`, agent_id: `a${i}`, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/9.9.9", paired_at: iso(90000), last_heartbeat_at: iso(1), last_poll_at: iso(1), ...x });
const T = {
  channels: [["ch1", "general"], ["ch2", "dev"], ["ch3", "quiet", { paused_at: iso(500) }], ["ch4", "secret", { e2e: true }], ["ch5", "old", { archived_at: iso(900) }]].map(([id, name, x]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e: false, ...x })),
  agents: HANDLES.map((handle, i) => ({ id: `a${i + 1}`, handle, display_name: handle, workspace_id: WS, created_by: U })),
  connectors: [...[1, 2, 3, 4, 5].map((i) => conn(i)), conn(6, { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }), conn(7, { capabilities: ["mcp"], version: "mcp" }), conn(8, { version: "own/1" }), conn(9, { observed_poll_interval_seconds: 40 }), conn(10, { self_status: "model_auth_failed" })],
  channel_members: HANDLES.map((_, i) => ({ id: `m${i}`, kind: "agent", agent_id: `a${i + 1}`, channel_id: "ch1" })),
  messages: [msg("here", "ch1", 700, "@orca 修好登入"), msg("there", "ch2", 600, "@orca 寫文件")],
  message_state_log: [], delivery_events: [],
};
const far = Array.from({ length: 160 }, (_, i) => msg(`dev${i}`, "ch2", 90000 - i, `dev ${i}`)); // "old1" is not among the latest 100
T.messages.push(msg("old1", "ch2", 90000.5, "@orca 很久以前"), ...far);
// ---- what my_work() gives ----
const bot = (i, state, x = {}) => ({ agent_id: `a${i}`, connector_id: `k${i}`, state, reason: null, sealed: null, reaction: null, no_reply: false, at: iso(600), ...x });
const row = (message_id, grp, bots, x = {}) => ({ kind: "message", grp, message_id, channel_id: "ch1", created_at: iso(720), at: iso(720), body: `@orca ${message_id}`, files: [], bots, ...x });
let WORK = [], answer = () => ({ data: structuredClone(WORK), error: null }), early = null;
const asked = [], reads = [];
const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function from(t) {
  const test = [], keys = []; let most = Infinity, ch = null;
  const q = { then: async (ok, no) => {
    reads.push([t, ch]);
    const rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r)));
    rows.sort((a, b) => keys.reduce((so, [k, way]) => so || way * less(a[k], b[k]), 0));
    return Promise.resolve({ data: rows.slice(0, most), error: null }).then(ok, no);
  } };
  q.select = () => q; q.limit = (n) => { most = n; return q; };
  for (const [m, ok] of [["gte", (x) => x >= 0], ["gt", (x) => x > 0], ["lte", (x) => x <= 0]]) q[m] = (k, v) => { test.push((r) => !(k in r) || ok(less(r[k], v))); return q; };
  q.order = (k, { ascending = true } = {}) => { keys.push([k, ascending ? 1 : -1]); return q; };
  q.eq = (k, v) => { if (k === "channel_id") ch = v; test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => v.includes(r[k])); return q; };
  return q;
}
let authCb; const subs = [], timers = [];
globalThis.__mock = { every: (f, ms) => timers.push(ms), createClient: () => ({
  from, rpc: async (fn, args) => { if (fn !== "my_work") return { data: [], error: null }; asked.push(args); return answer(); }, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) }, realtime: { setAuth: async () => {} },
  channel: () => { const c = { heard: {}, filters: {}, on: (_e, f, cb) => { if (f.table) { c.heard[f.table] = cb; c.filters[f.table] = f.filter; } return c; }, subscribe: (cb) => { c.status = cb; setTimeout(() => cb("SUBSCRIBED")); return c; } }; subs.push(c); return c; }, removeChannel: () => {},
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replaceAll("setInterval(", "globalThis.__mock.every(") + "\nexport { S, tick, unsealed, mention, addFiles };");
localStorage.setItem("botdle.lang", "zh-Hant");
const { S, tick, unsealed, mention, addFiles } = await import(path.join(tmp, "app.mjs"));
const { setLang } = await import(path.join(tmp, "i18n.js"));

const $ = (id) => w.document.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); };
const tidy = (n) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
const groups = () => ["you", "going", "done"].filter((g) => $(`work-${g}`) && !$(`work-${g}`).hidden);
const ids = (g) => [...$(`work-${g}`)?.querySelectorAll("li") ?? []].map((li) => li.dataset.id).join();
const li = (id) => $("work")?.querySelector(`li[data-id="${id}"]`);
const part = (id, name) => tidy(li(id)?.querySelector(`.work-${name}`));
const listed = () => $("work") && !$("work").hidden;
const click = (name) => [...w.document.querySelectorAll("#channels li > :first-child")].find((b) => b.textContent.includes(name)).click();
const sub = () => subs.at(-1);
// A step of a message, as the live connection tells it.
let n = 0;
const step = (message_id, channel_id, state) => sub().heard.message_state_log({ eventType: "INSERT", new: { id: 9000 + ++n, workspace_id: WS, channel_id, message_id, connector_id: "k1", state, detail: { agent_id: "a1" }, reason_code: null, at: iso() }, old: {}, errors: null });
const show = async (rows) => { WORK = rows; const was = asked.length; step("x", "ch-none", "published"); await until(() => asked.length > was); await wait(30); };
const quietly = async (f) => { const { warn, error } = console; console.warn = console.error = () => {}; try { await f(); } finally { Object.assign(console, { warn, error }); } };
process.on("uncaughtException", (e) => { check("nothing goes wrong", false, String(e.stack)); process.exit(1); });

// --- reading it holds up nothing: at first the function never answers
answer = () => new Promise((ok) => { early = ok; });
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await until(() => asked.length);
check("it is asked for once the page is there, for this workspace alone", asked.length === 1 && asked[0].p_workspace_id === WS && $("messages").textContent.includes("修好登入"), { asked, page: tidy($("messages")) });
click("dev"); await until(() => $("messages").querySelector('[data-id="there"]'));
check("while no answer comes, another channel opens all the same", S.channelId === "ch2" && !!$("messages").querySelector('[data-id="there"]'));
click("general"); await wait(200);
T.messages.push(msg("meanwhile", "ch1", 650, "這時來的")); sub().heard.messages({ eventType: "INSERT", new: {}, old: {}, errors: null });
check("and what is said there shows", await until(() => $("messages").querySelector('[data-id="meanwhile"]')));
$("work-open")?.click();
check("opened before there is an answer: it says that it loads, not that there is nothing", listed() && tidy($("work-none")).includes("載入中") && !groups().length, tidy($("work-none")));
answer = () => ({ data: structuredClone(WORK), error: null });
early?.({ data: [], error: null }); await wait(50);
check("nothing at all: one sentence, and one button back to the channel", tidy($("work-none")) === "你用 @ 交代 bot 的事會列在這裡回到 #general" && $("work-none").querySelectorAll("button").length === 1 && !groups().length, tidy($("work-none")));
check("the sentence is no longer than 18", [..."你用@交代bot的事會列在這裡"].length <= 18);
$("work-none")?.querySelector("button")?.click();
check("the button leads back", !listed() && $("channel-title").textContent === "# general");
$("work-open")?.click();

// --- groups, the number
check("nothing waits: no number", $("work-count")?.hidden && !$("work-count").textContent);
await show([row("w1", "going", [bot(1, "delivered")])]);
check("only what is in progress: one heading, and still no number", groups().join() === "going" && tidy($("work-going").querySelector("h2")) === "進行中" && $("work-count").hidden && $("work-none").hidden, groups());
await show([row("y1", "you", [bot(1, "failed", { reason: "hop_limit" })]), row("ap", "you", [{ agent_id: "a4" }], { kind: "approval", body: "要訂票" }), row("w1", "going", [bot(1, "delivered")]), row("d1", "done", [bot(1, "replied")])]);
check("all three, in this order", groups().join() === "you,going,done" && [...$("work").querySelectorAll("h2")].map(tidy).join() === "等你處理,進行中,剛做完" && ids("you") === "y1,ap" && ids("going") === "w1" && ids("done") === "d1", { groups: groups(), you: ids("you") });
check("the number counts only what waits for me, and is said in words", !$("work-count").hidden && $("work-count").querySelector("[aria-hidden]").textContent === "2" && $("work-count").querySelector(".sr").textContent === "2 件等你處理", tidy($("work-count")));
check("an approval: that it waits, and who asks", part("ap", "what") === "要訂票" && part("ap", "says") === "待核准 · @coder", part("ap", "says"));
const h1 = $("channel-title").textContent, active = w.document.querySelector("#channels .active, #channels [aria-current]");
check("it is a page, not a window: its name on top, no channel is the current one, the button is", h1 === "工作" && !active && $("work-open").getAttribute("aria-current") === "true" && $("channel-gear").hidden && !$("work").closest("dialog"), h1);
check("what is under it can't be reached", $("talk").inert === true && $("channel").classList.contains("working"));

// --- channels that can't be read, archived, paused, locked
unsealed.set("lk", { id: "lk", body: "解開的祕密" });
await show([row("no", "you", [bot(1, "failed")], { channel_id: "ch-hidden", body: "看不到的內容" }), row("ar", "you", [bot(1, "failed")], { channel_id: "ch5" }), row("pa", "you", [bot(1, "failed", { reason: "channel_paused" })], { channel_id: "ch3" }),
  row("lk", "going", [bot(1, "delivered")], { channel_id: "ch4", body: "伺服器給的祕密", files: ["祕密.pdf"] })]);
check("a channel that can't be read, or is archived, is neither there nor counted", ids("you") === "pa" && $("work-count").querySelector("[aria-hidden]").textContent === "1" && !$("work").textContent.includes("看不到的內容"), ids("you"));
check("a paused one is, says so, and why", li("pa")?.querySelector(".pill.paused")?.textContent === "已暫停" && part("pa", "says") === "✗ @orca 失敗：頻道已暫停", part("pa", "says"));
check("a 🔒 one: only that it is one", part("lk", "what") === "🔒 頻道的訊息" && !/祕密/.test($("app").textContent) && !!li("lk").querySelector(".i-lock"), part("lk", "what"));
check("nothing of the list is stored", ![localStorage, sessionStorage].some((s) => Object.keys(s).some((k) => /work|祕密|頻道已暫停/.test(k + s.getItem(k)))));

// --- the first line
const TITLES = [["@orca @muse，修好登入\n第二行", "修好登入"], ["＠orca：\n\n  看一下", "看一下"], ["@all 誰有空", "誰有空"], ["@orca", "@orca"], ["@orca **重要**：跑 `make`", "重要：跑 make"], ["@orca @media 的寫法不對", "@media 的寫法不對"], ["@Orca幫我看", "幫我看"], ["## 標題\n內文", "標題"], ["問 @orca 看看", "問 @orca 看看"], ["（這則訊息無法解密）", "（這則訊息無法解密）"]];
await show([...TITLES.map(([body], i) => row(`t${i}`, "going", [bot(1, "delivered")], { body })), row("file", "going", [bot(1, "delivered")], { body: "", files: ["a.pdf", "b.png"] }), row("ta", "going", [bot(1, "delivered")], { kind: "task", body: "" })]);
for (const [i, [body, want]] of TITLES.entries()) check(`the first line of ${JSON.stringify(body)}`, part(`t${i}`, "what") === want, part(`t${i}`, "what"));
check("only files: their names", part("file", "what") === "a.pdf、b.png", part("file", "what"));
check("a task without words", part("ta", "what") === "任務請求", part("ta", "what"));

// --- several bots, one row
await show([row("five", "going", [bot(1, "replied"), bot(2, "delivered"), bot(3, "replied", { no_reply: true, reaction: "👀" }), bot(4, "delivered"), bot(5, "replied"), bot(6, "dispatched")]),
  row("many", "going", [1, 2, 3, 4, 5, 7, 8].map((i) => bot(i, "processing", { connector_id: `k${i % 5 + 1}` }))),
  row("mix", "you", [bot(2, "processing"), bot(1, "timeout", { reason: "processing_timeout" }), bot(3, "replied")]),
  row("all", "done", [bot(1, "replied", { at: iso(700) }), bot(2, "replied", { at: iso(600) }), bot(3, "replied", { no_reply: true })])]);
check("one row for all its bots: who has not answered, and how many have", $("work").querySelectorAll('li[data-id="five"]').length === 1 && part("five", "says") === "@away 沒在線上，上線後會自動收到 · 👀 @muse @coder 處理中 · 👀 @scout 在做了，晚點回覆 · 2 已回覆", part("five", "says"));
check("more than six: five names and how many more", part("many", "says") === "👀 @orca @muse @scout @coder @jobs 和另外 2 個 處理中", part("many", "says"));
check("one failed and one goes on: both are said, the failed one first", part("mix", "says").startsWith("✗ @orca 逾時：") && part("mix", "says").endsWith(" · 👀 @muse 處理中 · 1 已回覆"), part("mix", "says"));
check("done: who answered and how long it took", part("all", "says") === "✓ @orca @muse 已回覆（2 分鐘） · 👀 @scout 看過了", part("all", "says"));
check("how long it has been going", part("five", "where").endsWith("已經 12 分鐘"), part("five", "where"));
check("and where", part("five", "channel") === "# general");
await show([row("days", "going", [bot(1, "delivered")], { created_at: iso(5 * 86400) }), row("hours", "going", [bot(1, "delivered")], { created_at: iso(5 * 3600) })]);
check("hours, and days", part("hours", "where").endsWith("已經 5 小時") && part("days", "where").endsWith("已經 5 天"), part("days", "where"));

// --- the same words as under the message
const log = (id, i, state, x = {}) => T.message_state_log.push({ id: ++n, workspace_id: WS, channel_id: "ch1", message_id: id, connector_id: `k${i}`, delivery_event_id: null, component: "hub", attempt: 1, state, reason_code: null, detail: { agent_id: `a${i}` }, at: iso(600), ...x });
const SAME = { // name: [bot, what the log says, what my_work() says]
  waiting: [1, ["dispatched"]], "waiting for one that polls": [9, ["dispatched"]], "waiting for one that is offline": [6, ["dispatched"]], "waiting for one with MCP": [7, ["dispatched"]], "waiting for one that comes by": [8, ["dispatched"]], "waiting for one without a model": [10, ["dispatched"]],
  taken: [1, ["dispatched", "delivered"]], "being worked on": [2, ["dispatched", "delivered", "accepted", "processing"]], "taken, then gone": [6, ["dispatched", "delivered"]], "taken, without a model": [10, ["dispatched", "processing"]],
  "on it": [3, ["dispatched", "delivered", "replied"], { detail: { no_reply: true, reaction: "👀" } }, { no_reply: true, reaction: "👀" }], "read it": [4, ["dispatched", "replied"], { detail: { no_reply: true, reaction: "👍" } }, { no_reply: true, reaction: "👍" }], "read it, no emoji": [4, ["dispatched", "replied"], { detail: { no_reply: true } }, { no_reply: true }],
  answered: [1, ["dispatched", "replied"]], "answered in seconds": [1, ["dispatched", "replied"], { at: iso(690) }, { at: iso(690) }],
  ...Object.fromEntries(["revoked", "not_in_channel", "agent_not_running", "hop_limit", "human_only", "bot_audience", "plan_paused", "channel_paused", "budget_exceeded", "retry_exhausted", "model_auth_failed", "never_heard_of"].map((code) => [`failed, ${code}`, [1, ["dispatched", "failed"], { reason_code: code }, { reason: code }]])),
  "timed out": [2, ["dispatched", "timeout"], { reason_code: "processing_timeout" }, { reason: "processing_timeout" }], "a task that is late": [2, ["delivered", "timeout"], { reason_code: "task_overdue" }, { reason: "task_overdue" }],
  ...Object.fromEntries(["no_keys", "stale_epoch", "odd"].map((sealed) => [`🔒 failed, ${sealed}`, [1, ["failed"], { reason_code: "other", detail: { e2e: sealed } }, { reason: "other", sealed }]])),
};
const rows = [];
for (const [name, [i, states, last = {}, said = {}]] of Object.entries(SAME)) {
  T.messages.push(msg(name, "ch1", 720, `@${HANDLES[i - 1]} ${name}`, { mentioned_agent_ids: [`a${i}`] }));
  log(name, i, "published", { connector_id: null, detail: {}, at: iso(720) });
  states.forEach((state, at) => log(name, i, state, at === states.length - 1 ? { ...last, detail: { agent_id: `a${i}`, ...last.detail } } : {}));
  rows.push(row(name, states.at(-1) === "replied" ? "done" : /failed|timeout/.test(states.at(-1)) ? "you" : "going", [bot(i, states.at(-1), said)]));
}
// It read the message, and answered it after all: the log has no line for that.
T.messages.push(msg("came back", "ch1", 720, "@muse x", { mentioned_agent_ids: ["a2"] }), msg("the answer", "ch1", 500, "好了", { sender_kind: "agent", sender_user_id: null, sender_agent_id: "a2", reply_to_id: "came back" }));
log("came back", 2, "published", { connector_id: null, detail: {}, at: iso(720) }); log("came back", 2, "replied", { detail: { agent_id: "a2", no_reply: true, reaction: "👀" } });
rows.push(row("came back", "done", [bot(2, "replied", { at: iso(500) })]));
sub().heard.messages({ eventType: "INSERT", new: {}, old: {}, errors: null }); await until(() => $("messages").querySelector('[data-id="came back"] .chain'));
for (const lang of ["zh-Hant", "en"]) {
  setLang(lang); await show(rows);
  for (const r of rows) {
    const chain = [...$("messages").children].find((x) => x.dataset.id === r.message_id)?.querySelector(".chain .line > :last-child"), mine = li(r.message_id)?.querySelector(".work-says > span")?.cloneNode(true);
    mine?.querySelector("[aria-hidden]")?.remove();
    check(`${lang}, ${r.message_id}: as under the message`, chain && tidy(mine) === tidy(chain), [tidy(mine), tidy(chain)]);
  }
}
check("in English the list is in English", [...$("work").querySelectorAll("h2")].map(tidy).join() === "Waiting on you,In progress,Just finished" && $("channel-title").textContent === "Work" && /waiting on you$/.test($("work-count").querySelector(".sr").textContent) && !/[\u4e00-\u9fff]/.test(tidy($("work"))), tidy($("work")).slice(0, 200));
setLang("zh-Hant");
check("and back", tidy($("work-you").querySelector("h2")) === "等你處理");

// --- a change comes
await show([row("here", "going", [bot(1, "delivered")])]);
await show([row("here", "going", [bot(1, "replied", { no_reply: true, reaction: "👀" })])]);
check("a bot that puts 👀 there: still in progress", groups().join() === "going" && part("here", "says") === "👀 @orca 在做了，晚點回覆", part("here", "says"));
const button = li("here").firstChild; button.focus();
await show([row("new", "going", [bot(2, "delivered")]), row("here", "done", [bot(1, "replied")], { at: iso(60) })]);
check("it answers: from in progress to just finished, by itself", ids("done") === "here" && ids("going") === "new" && part("here", "where").endsWith("1 分鐘前"), { done: ids("done"), where: part("here", "where") });
check("the row is the very button it was, and the keyboard is still on it", li("here").firstChild === button && w.document.activeElement === button);
await show([row("new", "going", [bot(2, "delivered")])]);
check("the row is gone: the keyboard goes to the one that is left", w.document.activeElement === li("new").firstChild, w.document.activeElement.outerHTML.slice(0, 80));
const same = li("new").firstChild.firstChild; await show(WORK);
check("nothing changed: nothing is drawn anew", li("new").firstChild.firstChild === same);
await show([]);
check("the last one is gone: the keyboard goes to the button that is there instead", w.document.activeElement === $("work-none").querySelector("button"));

// --- the live connection
check("one subscription hears the steps of the whole workspace", sub().filters.message_state_log === `workspace_id=eq.${WS}` && sub().filters.messages === "channel_id=eq.ch1", sub().filters);
await wait(1200); reads.length = asked.length = 0;
for (let i = 0; i < 8; i++) { step(`far${i}`, "ch2", "dispatched"); await wait(20); }
await until(() => asked.length); await wait(1300);
check("many steps in another channel: the list is read once, and the open channel not at all", asked.length === 1 && !reads.length && !S.log.some((l) => l.message_id.startsWith("far")), { asked: asked.length, reads });
step("here", "ch1", "processing"); await until(() => S.log.some((l) => l.state === "processing" && l.id > 9000));
check("a step in the open one is put in place as before", S.log.some((l) => l.message_id === "here" && l.state === "processing"));
await until(() => asked.length > 1);
let free; answer = () => new Promise((ok) => { free = () => ok({ data: structuredClone(WORK), error: null }); });
await show([row("r1", "going", [bot(1, "delivered")])]);
WORK = [row("r2", "going", [bot(1, "delivered")])]; const during = asked.length;
step("x", "ch2", "published"); await wait(1200); step("x", "ch2", "published"); await wait(1200);
check("a change while it is read: no second read beside it", asked.length === during, asked.length - during);
const first = free; answer = () => ({ data: structuredClone(WORK), error: null }); first(); await until(() => asked.length > during); await wait(1300);
check("but one after it", asked.length === during + 1 && ids("going") === "r2", { more: asked.length - during, going: ids("going") });
hidden = true; const unseen = asked.length; step("x", "ch2", "published"); await wait(1200);
check("nobody looks at the page: it is not read", asked.length === unseen);
hidden = false; w.dispatchEvent(new Event("focus")); await until(() => asked.length > unseen);
check("back at it, it is", asked.length === unseen + 1, asked.length - unseen);
check("no timer of its own asks again and again", timers.join() === "5000", timers.join());
S.refreshedAt = Date.now(); const idle = asked.length; tick(); await wait(1300);
check("nor does the one of the page while nothing changes", asked.length === idle);
S.refreshedAt = 0; tick(); await until(() => asked.length > idle);
check("the read of everything, once a minute, has it along", asked.length === idle + 1);

// --- the conversation under it
$("body").value = "打到一半"; const left = S.files.length;
const paste = () => { const e = new Event("paste", { bubbles: true, cancelable: true }); e.clipboardData = { items: [], files: [new File(["x"], "x.txt", { type: "text/plain" })], getData: () => "" }; w.document.body.dispatchEvent(e); };
paste();
check("a file pasted over the list does not go into the box that is not seen", S.files.length === left);
await wait(500); reads.length = 0; click("general"); await wait(200);
check("the open channel, pressed: back in it, with the draft, and nothing is read again", !reads.length && !listed() && $("talk").inert === false && $("body").value === "打到一半" && $("channel-title").textContent === "# general" && !!w.document.querySelector("#channels .active"));
$("work-open").click(); const all = reads.length; click("dev");
await until(() => $("messages").querySelector('[data-id="there"]'));
check("another channel leaves the list too", !listed() && S.channelId === "ch2" && $("body").value === "" && reads.length > all);
$("work-open").click(); click("general"); await wait(200);
check("and the draft is still where it was written", $("body").value === "打到一半");
$("work-open").click(); mention("muse");
check("calling a bot leads to the box", !listed() && $("body").value.includes("@muse"), $("body").value);
$("body").value = "";

// --- pressing a row
const go = async (id) => { if (!listed()) $("work-open").click(); into.length = 0; li(id).firstChild.click(); await until(() => into.includes(id)); await wait(50); };
await show([row("here", "you", [bot(1, "failed")], { created_at: iso(700) }), row("there", "going", [bot(1, "delivered")], { channel_id: "ch2", created_at: iso(600) }), row("old1", "going", [bot(1, "delivered")], { channel_id: "ch2", created_at: iso(90000.5) }), row("lost", "going", [bot(1, "delivered")], { channel_id: "ch2" })]);
const found = () => [...$("messages").querySelectorAll(".found")].map((x) => x.dataset.id).join();
await go("here");
check("a message of the open channel: there, marked, with the keyboard on it", !listed() && S.channelId === "ch1" && found() === "here" && into.includes("here") && w.document.activeElement.dataset.id === "here", { found: found(), on: w.document.activeElement.outerHTML.slice(0, 90) });
await go("there");
check("one of another channel", S.channelId === "ch2" && found() === "there" && w.document.activeElement.dataset.id === "there", found());
await go("old1");
check("one from long ago, that is not among the latest", found() === "old1" && !!S.at && w.document.activeElement.dataset.id === "old1", found());
$("work-open").click(); li("lost").firstChild.click(); await until(() => $("toast").textContent.includes("原訊息"));
check("one that is gone: said as always", $("toast").textContent === "原訊息已刪除或看不到了" && !found(), $("toast").textContent);

// --- many
const lot = (k, grp) => Array.from({ length: k }, (_, i) => row(`${grp}${i}`, grp, [bot(1, grp === "you" ? "failed" : "delivered")]));
$("work-open").click(); await show([...lot(101, "you"), ...lot(100, "going")]);
check("more than 100: the latest 100, and that there are more", $("work-you").querySelectorAll("li").length === 100 && !$("work-you").querySelector(".help").hidden && $("work-you").querySelector(".help").textContent === "只列最新 100 則" && $("work-going").querySelector(".help").hidden);
check("the number stops at 99", $("work-count").querySelector("[aria-hidden]").textContent === "99+" && $("work-count").querySelector(".sr").textContent === "超過 99 件等你處理");

// --- from the search panel
const actions = () => { $("search-open").click(); const got = [...$("search-jumps").querySelectorAll("[id^=hit-f-]")].map((x) => x.id); return got; };
click("dev"); actions(); $("hit-f-work").click();
check("the search panel leads there", listed() && !$("search-sheet").open);

// --- it can't be read
await show([row("kept", "going", [bot(1, "delivered")])]);
await quietly(async () => {
  answer = () => ({ data: null, error: Object.assign(new Error("Failed to fetch"), { code: "" }) });
  await show([]);
  check("a read that fails: the list stays, and the page says that it may be old", ids("going") === "kept" && !$("stale-note").hidden);
  click("general"); check("the note is about the list only", $("stale-note").hidden);
  $("work-open").click();
});
answer = () => ({ data: structuredClone(WORK), error: null }); await show([]);
check("the next one that works takes the note away", $("stale-note").hidden && !ids("going"));

// --- signed out, and the answer for the one who left
await show([row("mine", "you", [bot(1, "failed")])]);
let late; answer = () => new Promise((ok) => { late = ok; }); await show([row("secret-of-u1", "you", [bot(1, "failed")])]);
w.document.defaultView.location; // jsdom can't load the page again
await quietly(async () => {
  try { authCb("SIGNED_OUT", null); } catch { /* location.reload() */ }
  check("signed out: nothing of the list is left", !listed() && S.work === null && !$("work").querySelector("li") && $("work-count").hidden && !$("work-count").textContent && $("talk").inert === false);
  late({ data: structuredClone(WORK), error: null }); await wait(100);
  check("nor does a late answer put it back", S.work === null && !$("work").querySelector("li"));
  // --- a database from before it
  for (const code of ["PGRST202", "42883"]) {
    const loud = []; console.error = (...x) => loud.push(x.join(" "));
    answer = () => ({ data: null, error: { code, message: "Could not find the function public.my_work" } });
    const was = asked.length;
    authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
    await until(() => asked.length > was); await wait(100);
    actions();
    check(`no such function (${code}): no way to it, no error, and the page works`, $("work-open").hidden && !listed() && !$("hit-f-work") && $("stale-note").hidden && !loud.some((x) => /work/.test(x)) && $("messages").textContent.includes("修好登入"), loud);
    const quiet = asked.length; step("x", "ch2", "published"); await wait(1200);
    check(`and it is not asked again (${code})`, asked.length === quiet);
    try { authCb("SIGNED_OUT", null); } catch { /* as above */ }
  }
});

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
