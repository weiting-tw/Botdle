// Another channel is there at once, at the first message that was not read yet, else at its newest one, and the last one
// picked counts: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node switch.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-switch-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const msg = (id, channel_id, ago, x = {}) => ({ id, workspace_id: WS, channel_id, reply_to_id: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: `text of ${id}`, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 1, created_at: iso(ago), idempotency_key: null, ...x });
const T = {
  channels: ["general", "dev", "ops"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }],
  channel_members: [1, 2, 3].map((i) => ({ id: `m${i}`, kind: "agent", agent_id: "a1", channel_id: `ch${i}` })),
  messages: [msg("g1", "ch1", 90), msg("g2", "ch1", 80), msg("d1", "ch2", 70), msg("task", "ch2", 60, { type: "task_request", sender_kind: "human", sender_user_id: U, sender_agent_id: null, mentioned_agent_ids: ["a1"] }),
    msg("ap", "ch2", 50, { type: "approval_request" }), msg("o1", "ch3", 40)],
  message_state_log: [{ id: 1, channel_id: "ch2", message_id: "task", connector_id: null, state: "processing", attempt: 1, detail: { agent_id: "a1" }, at: iso(50) }],
  approvals: [{ id: "x", request_message_id: "ap", action_summary: "s", payload: {}, status: "approved", decided_by: U, decided_at: iso(20), approver_ids: [] }],
};
// slow(table, channel): how long this read takes.
let slow = () => 0, failing = false, asked = 0; // asked: how many reads there were
function from(t) {
  const test = []; let down = false, ch = null, most = Infinity;
  const q = { then: async (ok, no) => {
    asked++;
    const rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))), fail = typeof failing === "function" ? failing(t) : failing;
    const ms = slow(t, ch); if (ms) await wait(ms);
    return Promise.resolve(fail ? { data: null, error: new Error("Failed to fetch") } : { data: (down ? rows.reverse() : rows).slice(0, most), error: null }).then(ok, no);
  } };
  q.insert = async (row) => { T[t].push(msg(`sent${T[t].length}`, row.channel_id, -1, { sender_kind: "human", sender_user_id: U, sender_agent_id: null, ...row })); return { data: null, error: null }; };
  q.select = () => q; q.limit = (n) => { most = n; return q; };
  for (const [m, ok] of [["gte", (a, b) => a >= b], ["gt", (a, b) => a > b], ["lte", (a, b) => a <= b]]) q[m] = (k, v) => { test.push((r) => ok(r[k], v)); return q; };
  q.order = (_k, { ascending = true } = {}) => { down = !ascending; return q; };
  q.is = (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; };
  q.eq = (k, v) => { if (k === "channel_id") ch = v; test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => v.includes(r[k])); return q; };
  return q;
}
// The test DOM has no layout: #messages is 500 px high, with 4000 px of room and then rows of 100 px each. The last one is
// higher once its pictures are here.
const box = w.document.getElementById("messages"), VIEW = 500, ROOM = 4000, ROW = 100; let top = 0, late = 0;
const newest = () => ROOM + box.children.length * ROW + late - VIEW; // scrolled down to the newest message
Object.defineProperties(box, { scrollHeight: { get: () => newest() + VIEW }, clientHeight: { get: () => VIEW }, scrollTop: { get: () => top, set: (v) => { top = Math.max(0, Math.min(v, newest())); } } });
let authCb, still = false; const subs = [], moves = [], grown = [], sized = [];
w.Element.prototype.animate = function (frames, options) { moves.push({ node: this, frames, options }); return { cancel() {} }; };
w.matchMedia = globalThis.matchMedia = (q) => ({ matches: still && q.includes("reduce"), addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver = w.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe(node, o) { if (!o) grown.push([node, this.cb]); else if (node === box) sized.push(this.cb); } unobserve() {} disconnect() {} };
const rect = (top, height) => ({ top, height, bottom: top + height, left: 0, width: 0 });
w.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this === box) return rect(0, VIEW);
  if (this.parentNode === box) { const i = [...box.children].indexOf(this); return rect(ROOM + i * ROW - box.scrollTop, ROW + (this === box.lastElementChild ? late : 0)); }
  const i = [...w.document.querySelectorAll("#channels li > :first-child")].indexOf(this); return i < 0 ? rect(0, 0) : rect(100 + i * 44, 44);
};
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) }, realtime: { setAuth: async () => {} },
  channel: (name) => { const c = { name, heard: {}, on: (_e, f, cb) => { if (f.table) c.heard[f.table] = cb; return c; }, subscribe: (cb) => { c.status = cb; return c; } }; if (!name.startsWith("botdle-work-")) subs.push(c); return c; }, removeChannel: (c) => { c.removed = true; },
}) };
globalThis.fetch = async (url) => ({ ok: true, json: async () => url.endsWith("/urls") ? { urls: { "p/pic.png": "https://x.supabase.co/storage/v1/object/sign/p/pic.png?token=t" }, expires_in: 3600 } : { workspace: { id: WS, name: "W", owner_id: U } } });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { S, tick, signedOut, kept, goTo };\nexport const seen = () => typeof seenTo === 'undefined' ? null : seenTo.size;");
localStorage.setItem("botdle.lang", "zh-Hant");
const { S, tick, signedOut, kept, goTo, seen } = await import(path.join(tmp, "app.mjs"));
sized.forEach((f) => f()); // a browser tells of the size at the start
const $ = (id) => w.document.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const click = (name) => [...w.document.querySelectorAll("#channels button")].find((b) => b.textContent.includes(name)).click();
const on = () => [...$("messages").querySelectorAll("li[data-id]")].map((x) => x.dataset.id).join();
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const scroll = (v) => { box.dispatchEvent(new Event("wheel")); box.scrollTop = v; box.dispatchEvent(new Event("scroll")); }; // as a person does
const line = () => box.querySelector(".unread"), y = (n) => n?.getBoundingClientRect().top;
const turns = () => moves.filter((m) => m.node === box), marks = () => moves.filter((m) => m.options.pseudoElement === "::before");

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(300); subs.at(-1).status("SUBSCRIBED"); await wait(400);
check("it listens once from the start", subs.length === 1, subs.length);
check("the page starts without the movement of a change of channel", on() === "g1,g2" && !turns().length, on());

// --- opened for the first time
slow = (t) => ({ messages: 60, channel_members: 0 })[t] ?? 150;
click("dev"); await wait(10);
check("nothing of the channel before is left while it is read", !on() && $("channel-title").textContent === "# dev" && $("messages").textContent.includes("載入中"), $("messages").textContent);
check("nor is it called empty, or said to have no bots", !$("messages").querySelector(".empty") && !$("channel-sub").textContent.trim(), $("channel-sub").textContent);
await wait(100);
check("the messages are there before how far they are", on() === "d1,task,ap" && S.filling, on());
check("what is not known yet is not told wrong", !/狀態不明|沒有指定/.test($("messages").textContent) && !li("task").querySelector(".chain, .eyes") && !li("task").querySelector(".pill"), $("messages").textContent);
await wait(250);
check("then the rest", !S.filling && li("task").querySelector(".eyes") && li("ap").textContent.includes("已核准") && $("channel-sub").textContent.includes("1 個 bot"), $("messages").textContent);
subs.at(-1).status("SUBSCRIBED"); await wait(700);

// --- opened before
scroll(1000); slow = () => 200; moves.length = 0; T.messages.push(msg("g3", "ch1", 1));
const node = [...w.document.querySelectorAll("#channels li")].find((x) => x.textContent.includes("ops"));
click("general");
check("one that was open before is there at once", on() === "g1,g2" && !$("messages").textContent.includes("載入中"), on());
check("at its newest message", top === newest(), top);
check("it comes in within 180 to 260 ms, and can be read from the start", turns().length === 1 && turns()[0].options.duration >= 180 && turns()[0].options.duration <= 260 && turns()[0].frames[0].opacity > 0, JSON.stringify(turns()[0]?.options));
check("the mark in the list goes there from the one before", marks().length === 1 && marks()[0].frames[0].transform === "translateY(44px)" && marks()[0].options.duration === turns()[0].options.duration, JSON.stringify(marks()[0]?.frames));
const mark = marks()[0].node;
await wait(450);
check("what was written meanwhile is read, still at the newest", on() === "g1,g2,g3" && top === newest(), on());
check("the list keeps its elements, so the mark isn't cut short", mark.isConnected && node.isConnected && turns().length === 1);
subs.at(-1).status("SUBSCRIBED"); await wait(900);
scroll(1000); click("dev"); await wait(700); click("general");
check("left further up, it is at the newest again", top === newest(), top);
await wait(20); scroll(2000); await wait(500);
check("who scrolls up while it is read again stays there", top === 2000, top);

// --- less motion
still = true; moves.length = 0; click("dev"); await wait(600); click("general"); await wait(600);
check("with less motion nothing moves", !turns().length && !marks().length, moves.length); still = false;

// --- quickly one after the other, the answers in another order
subs.length = 0; slow = (_t, ch) => ({ ch1: 300, ch2: 40, ch3: 120 })[ch] ?? 40; moves.length = 0;
for (const x of ["dev", "general", "ops", "dev", "general", "ops"]) { click(x); await wait(15); }
await wait(900);
check("the last one counts", on() === "o1" && $("channel-title").textContent === "# ops" && $("channels").querySelector(".active").textContent.includes("ops"), on());
check("only it is listened to", subs.filter((c) => !c.removed).length === 1 && subs.length === 1 && subs[0].name.startsWith("botdle-ch3-"), subs.map((c) => c.name.slice(0, 11)).join());
slow = () => 0;

// --- a picture gets its height once it is here
T.messages.push(msg("pic", "ch3", 0, { attachments: [{ path: "p/pic.png", name: "pic.png", mime: "image/png", size: 9 }] }));
click("general"); await wait(300); click("ops"); await wait(400);
const pic = grown.find(([n]) => n.dataset.file === "p/pic.png");
check("a picture is watched", !!pic);
late = 600; pic?.[1](); check("it came while another channel was open, and gets its height: the line over it goes to the top", line()?.nextElementSibling === li("pic") && y(line()) === 8, `${y(line())}`);
late = 0; click("general"); await wait(300); click("ops"); await wait(400); const shown = grown.findLast(([n]) => n.dataset.file === "p/pic.png");
check("it was seen: no line the next time, and the page is at the newest", !line() && top === newest(), top);
late = 600; shown?.[1](); check("it gets its height: still at the newest", top === newest(), top);
late = 1000; box.dispatchEvent(new Event("scroll")); shown?.[1](); check("also when the browser tells of an older scroll first", top === newest(), top);
scroll(3000); late = 1400; shown?.[1](); check("who reads further up is not taken down", top === 3000, top);
late = 0; scroll(newest());

// --- it can't be read
T.channels.push({ id: "ch4", name: "new", workspace_id: WS, hop_limit: 10 }); T.messages.push(msg("n1", "ch4", 5)); S.refreshedAt = 0; tick(); await wait(500);
failing = true; click("new"); await wait(200);
check("a channel that can't be read says so", !$("toast").hidden && $("toast").textContent.includes("連不到伺服器") && !on(), $("toast").textContent);
failing = false; subs.at(-1).status("SUBSCRIBED"); await wait(500);
check("and is there once it can", on() === "n1", on());

// --- a search result in another channel
const settle = async () => { await wait(20); subs.at(-1).status("SUBSCRIBED"); await wait(500); };
T.channels.push({ id: "ch5", name: "few", workspace_id: WS, hop_limit: 10 }, { id: "ch6", name: "many", workspace_id: WS, hop_limit: 10 });
T.messages.push(msg("f1", "ch5", 9), msg("f2", "ch5", 8), ...Array.from({ length: 120 }, (_, i) => msg(`m${i}`, "ch6", 500 - i)));
S.refreshedAt = 0; tick(); await wait(500);
const find = (id) => goTo(T.messages.find((m) => m.id === id));
slow = (x) => x === "messages" ? 0 : 80; await find("f1");
check("one among the latest: all of the channel is read", on() === "f1,f2" && !S.at && !S.filling, `${on()} ${S.at} ${S.filling}`); slow = () => 0; await settle();
slow = (x) => x === "messages" ? 60 : 0; const onWay = find("m5"); await wait(10); click("few"); await onWay; slow = () => 0;
late = 600; grown.findLast(([n]) => n.dataset.file)?.[1]();
check("left before it was there: the next channel is still held at its newest", on() === "f1,f2" && top === newest() && !S.found, `${on()} ${top} ${S.found}`); late = 0; await settle();
await find("m5"); check("an old one is shown among those around it", S.at && li("m5") && !li("m119")); await settle();
slow = () => 100; click("many"); await wait(10); click("few"); slow = () => 0; await wait(300); await settle(); click("many");
check("those old ones are not kept as the latest", !li("m5"), on().slice(0, 40)); await wait(300);
check("the latest are there", li("m119") && !li("m5")); await settle();

// --- from a quote to an older message, with pictures near it that are not here yet
const pic5 = { path: "p/pic.png", name: "pic.png", mime: "image/png", size: 9 };
T.messages.find((m) => m.id === "m4").attachments = [pic5]; T.messages.find((m) => m.id === "m30").attachments = [pic5];
T.messages.push(msg("far", "ch6", 2, { reply_to_id: "m5" }), msg("near", "ch6", 1, { reply_to_id: "m31" }));
w.HTMLElement.prototype.scrollIntoView = function () { if (this.parentNode === box) top = 2000; }; // the browser tells of it later than of a picture's height
const follow = async (id) => { const go = () => li(id).querySelector(".quote-go"); if (!go()) li(id).querySelector(".quote-fold").click(); go().click(); await wait(300); };
const loads = () => { late += 600; const seen = grown.filter(([n]) => n.isConnected && n.dataset.file); seen.at(-1)[1](); return seen.length; };
for (const [from, to, what] of [["near", "m31", "one that is loaded"], ["far", "m5", "one from further back"]]) {
  click("few"); await wait(200); click("many"); await wait(300); await settle();
  const bottom = top === newest(); await follow(from);
  check(`a quote leads to ${what}; once a picture near it has its height, the page is still there`, bottom && li(to)?.classList.contains("found") && loads() && top === 2000, `${bottom} ${!!li(to)} ${top}`); late = 0;
}
click("few"); await wait(200); click("many"); await wait(300); await settle();
await follow("near"); top = 1500; loads();
check("a picture above it doesn't push it away either", top === 2000, top);
w.document.dispatchEvent(new w.Event("wheel")); top = 1500; loads();
check("but who scrolls on is not taken back", top === 1500, top); late = 0;
await follow("near"); click("many");
check("the open channel pressed again: at its newest, nothing marked", top === newest() && !box.querySelector(".found") && !S.found, `${top} ${S.found}`); await wait(300); await settle();
const low = newest();
w.HTMLElement.prototype.scrollIntoView = function () { if (this.parentNode === box) { top = low; setTimeout(() => box.dispatchEvent(new Event("scroll"))); } }; // one of the last: the page is at its end then, and told of it a moment later
await follow("near"); const end = top; loads();
check("a quote leads to one of the last messages: a picture below it doesn't take the page down", end === low && top === low, `${end} ${top}`); late = 0;
w.HTMLElement.prototype.scrollIntoView = () => {};
w.document.dispatchEvent(new w.Event("wheel"));

// --- what waits for a bot counts for all channels
T.delivery_events = [{ id: "e1", message_id: "g1", connector_id: "k1", state: "dispatched", attempt: 1, workspace_id: WS }]; S.refreshedAt = 0; tick(); await wait(400);
slow = () => 100; click("general"); check("a change of channel leaves it as it is", S.deliveries.length === 1); await wait(300); slow = () => 0; await settle();

// --- the open channel is deleted
click("few"); await settle(); scroll(1000);
T.channels = T.channels.filter((c) => c.name !== "few"); subs.length = 0; S.refreshedAt = 0; tick(); await wait(500);
check("the first one opens instead, at its newest", $("channel-title").textContent === "# general" && top === newest(), `${$("channel-title").textContent} ${top}`);
check("and is listened to", subs.length === 1 && subs[0].name.startsWith("botdle-ch1-") && S.realtime === subs[0], subs.map((c) => c.name.slice(0, 11)).join()); await settle();

// --- deleted while it is being opened
const gone = (id, name) => { T.channels.push({ id, name, workspace_id: WS, hop_limit: 10 }); S.refreshedAt = 0; tick(); return wait(400); };
await gone("ch8", "brief"); subs.length = 0; slow = (_t, ch) => ch === "ch8" ? 300 : 0;
click("brief"); await wait(20); T.channels = T.channels.filter((c) => c.name !== "brief"); S.refreshedAt = 0; tick(); await wait(700); slow = () => 0;
check("deleted while it is being opened: the other one is listened to, once", $("channel-title").textContent === "# general" && subs.length === 1 && subs[0].name.startsWith("botdle-ch1-"), subs.map((c) => c.name.slice(0, 11)).join()); await settle();
await gone("ch9", "short"); click("short"); await wait(200); await settle();
T.channels = T.channels.filter((c) => c.name !== "short"); failing = (t) => t === "messages"; S.refreshedAt = 0; tick(); await wait(400);
check("the one that opens instead can't be read: that is said as well", $("channel-title").textContent === "# general" && on().startsWith("g1") && !$("stale-note").hidden, on());
failing = false; S.refreshedAt = 0; tick(); await wait(400); check("until it was", $("stale-note").hidden); await settle();

// --- back in one that was open before, and it can't be read again
click("ops"); await wait(200); await settle();
check("nothing is said while reading works", $("stale-note").hidden);
failing = true; click("general"); await wait(100);
check("what is shown may be old: it says so, and stays there", on().startsWith("g1") && !$("stale-note").hidden && $("stale-note").textContent.includes("可能是舊的"), on());
S.refreshedAt = 0; tick(); await wait(400); check("also when the next try fails", !$("stale-note").hidden);
failing = false; S.refreshedAt = 0; tick(); await wait(500); check("until it was read", $("stale-note").hidden); await settle();
failing = true; click("ops"); await wait(100); failing = false; const said = !$("stale-note").hidden; click("general"); await wait(200);
check("it is about the open channel only", said && $("stale-note").hidden); await settle();

// --- I write while a channel is read for the first time
T.channels.push({ id: "ch7", name: "fresh", workspace_id: WS, hop_limit: 10 }); T.messages.push(msg("w1", "ch7", 3, { sender_kind: "human", sender_user_id: U, sender_agent_id: null, idempotency_key: "k9", body: "only once" })); S.refreshedAt = 0; tick(); await wait(400);
slow = (x) => ["messages", "channel_members"].includes(x) ? 30 : 300; click("fresh");
S.outbox.push({ key: "k9", state: "sent", channel_id: "ch7", me: U, body: "only once", files: [], uploaded: [], mentions: [], at: iso(0), sentAt: Date.now() });
await wait(120); check("what I just wrote is there once", S.filling && $("messages").textContent.split("only once").length === 2, $("messages").textContent); slow = () => 0; await wait(300);

// --- back in a channel: what others said meanwhile
T.channels.push({ id: "ch10", name: "talk", workspace_id: WS, hop_limit: 10 }); let said10 = 0;
const own = { sender_kind: "human", sender_user_id: U, sender_agent_id: null }, notice = { sender_kind: "system", sender_agent_id: null, meta: { event: "bot_joined", handle: "orca" } };
const says = (n = 1, x = {}) => Array.from({ length: n }, () => { const m = msg(`t${++said10}`, "ch10", 0, { created_at: new Date(Date.now() + said10).toISOString(), ...x }); T.messages.push(m); return m.id; });
const come = async (name = "talk") => { click(name); await wait(20); await settle(); }, away = () => come("ops");
const allRead = async () => { scroll(newest()); await away(); }; // all of it was seen, and they leave
const live = async (n = 1) => { const ids = says(n); for (const m of T.messages.slice(-n)) subs.at(-1).heard.messages({ eventType: "INSERT", new: m, old: {} }); await wait(150); return ids[0]; }; // they come while the channel is open
const during = async (act) => { slow = (x) => x === "messages" ? 150 : 0; click("talk"); await wait(20); await act(); await wait(300); slow = () => 0; }; // while it is still being read
const lowest = () => [...box.children].findLast((n) => n.dataset.id && y(n) < VIEW - 40).dataset.id, after = (ids, id) => ids[ids.indexOf(id) + 1]; // the last one in sight, and the one after it
const middle = () => { w.HTMLElement.prototype.scrollIntoView = function () { if (this.parentNode === box) box.scrollTop += y(this) - 200; }; };
const over = (id) => box.querySelectorAll(".unread").length === 1 && line().nextElementSibling === li(id), stands = () => `line over ${line()?.nextElementSibling?.dataset.id} at ${y(line())}, ${top} of ${newest()}`;
says(10); S.refreshedAt = 0; tick(); await wait(500); await come();
check("opened for the first time: at the newest, no line", li("t10") && !line() && top === newest(), stands()); await allRead();
let [first] = says(8); await come();
check("back with something new: the line is right over the first of it, at the top", over(first) && line().textContent === "未讀" && y(line()) === 8, stands());
check("and that one says who sent it, though the same one spoke last", !li(first).classList.contains("cont") && li("t10").classList.contains("cont") && li(first).querySelector(".who").textContent === "Orca", li(first)?.className); await allRead();
says(2, own); says(1, notice); [first] = says(8); await come();
check("my own and the notices before it are not what is new", over(first) && y(line()) === 8, stands()); await allRead();
says(3, own); says(3, notice); await come();
check("nothing but those: at the newest, no line", !line() && top === newest(), stands()); await allRead(); await come();
check("nothing at all: the same", !line() && top === newest(), stands()); await allRead();

// They turn the wheel a little while it is still being read.
[first] = says(8); let early10; await during(() => { scroll(top - 30); early10 = !line() && top === newest() - 30; });
check("a little scrolling before it is read: the page still goes to the line", early10 && over(first) && y(line()) === 8, `${early10} ${stands()}`); await settle();
check("and is there after the next read", over(first) && y(line()) === 8, stands()); scroll(top + 100); let stood = top; const while1 = await live();
check("who scrolls on from the line is not taken back to it", li(while1) && over(first) && top === stood, `${stood} ${stands()}`); await allRead();
await during(() => { scroll(top - 30); stood = top; }); await settle();
check("the same with nothing new: it stays where they scrolled to", !line() && top === stood && top === newest() - 30, `${stood} ${stands()}`); await allRead();

// It can't be read, and they read on in what is there.
for (const [what, before] of [["after", false], ["before", true]]) {
  [first] = says(8); failing = true; slow = () => 60; click("talk"); await wait(20); if (before) scroll(top - 200); await wait(150); if (!before) scroll(top - 200);
  stood = top; failing = false; slow = () => 0; S.refreshedAt = 0; tick(); await wait(500);
  check(`it can't be read, they scroll ${what} that was clear, then it can: the line is there, the page stays`, over(first) && top === stood, `${stood} ${stands()}`); await settle(); await allRead();
}

// They are there when it comes.
await come(); let now10 = await live();
check("one that comes while they are here has no line, and is followed", li(now10) && !line() && top === newest(), stands());
scroll(newest() - 300); stood = top; now10 = await live(); S.refreshedAt = 0; tick(); await wait(500);
check("nor while they read further up, where they stay", li(now10) && !line() && top === stood, `${stood} ${stands()}`); await allRead();

const [one] = says(); await come(); const at1 = over(one) && top === newest(); now10 = await live(8);
check("one new at the end, then more come and nobody touches anything: they are followed", at1 && li(now10) && top === newest(), `${at1} ${stands()}`); await allRead();
for (const [what, event] of [["scrolled by something else than a wheel, a finger or a key", "scroll"], ["a wheel has just begun to turn, and the page is not told of the scrolling yet", "wheel"]]) {
  [first] = says(8); await come(); box.scrollTop = top + 100; box.dispatchEvent(new Event(event)); stood = top; now10 = await live();
  check(`${what}: the next one does not undo it`, li(now10) && over(first) && top === stood, `${stood} ${stands()}`); await allRead();
}

// Something else is done while it is still being read.
middle(); [first] = says(8); await during(() => find("t3"));
check("gone to a message: the page stays at that one", over(first) && li("t3").classList.contains("found") && y(li("t3")) === 200, `${y(li("t3"))} ${stands()}`); await settle(); await allRead();
[first] = says(8); await during(() => { $("body").value = "mine now"; $("composer").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); });
check("a message of my own is sent: the page is at that one", over(first) && box.lastElementChild.textContent.includes("mine now") && top === newest(), stands()); await settle(); await allRead();

// From a search to one of the new ones: only what was in sight there is seen.
let some = says(20); await find(some[2]); await settle(); let low1 = lowest(); const there = !S.at && y(li(some[2])) === 200; await away(); await come();
check("gone to a new message from another channel: those under it that were not in sight are new the next time", there && low1 !== some.at(-1) && over(after(some, low1)), `${there} seen to ${low1}, ${stands()}`); await allRead();
w.HTMLElement.prototype.scrollIntoView = () => {};

// More than one read gives.
const last = T.messages.filter((m) => m.channel_id === "ch10").at(-1).id; [first] = says(130); await come();
check("more than 100 new ones: read from the first of them on, the line over it", over(first) && li(last) && y(line()) === 8 && li(`t${said10}`), `${on().slice(0, 30)} ${stands()}`); await allRead();
some = says(150); await come(); scroll(top + 400); low1 = lowest(); await away(); click("talk"); const from1 = [...box.querySelectorAll("li[data-id]")][0].dataset.id; await wait(20); await settle();
check("the next time too, where only the last 100 are kept: over the first one not seen, once it is read", some.indexOf(from1) > some.indexOf(low1) + 1 && over(after(some, low1)) && y(line()) === 8, `seen to ${low1}, kept from ${from1}, ${stands()}`); await allRead();

// Under the list of work it was not seen.
await come(); $("work-open").click(); await wait(20); const opened = !$("work").hidden; first = await live(8);
const under = !line() && li(first), before8 = [asked, subs.length]; click("talk"); await wait(300);
check("what came under the list of work is new on the way back", opened && under && $("work").hidden && over(first) && y(line()) === 8, `${opened} ${!!under} ${stands()}`);
check("and nothing is read or listened to anew for that", before8.join() === [asked, subs.length].join(), `${before8} ${[asked, subs.length]}`); await allRead();

// Seen in part: from there on the next time.
some = says(20); await come(); const over1 = over(some[0]); scroll(top + 400); low1 = lowest(); await away(); await come();
check("read in part: the next time the line is over the first one not seen", over1 && some.indexOf(low1) > 4 && over(after(some, low1)) && y(line()) === 8, `${over1} seen to ${low1}, ${stands()}`); await allRead();

// An old part of it was looked at last, and the way out is taken before the newest are back.
const old10 = T.messages.find((m) => m.channel_id === "ch10"); await find(old10.id); await settle(); const inPast = !!S.at;
slow = () => 100; click("talk"); await wait(10); click("ops"); await wait(300); slow = () => 0; await settle(); await come();
check("left while the way back from an old part is still being read: that part's end is not how far they were", inPast && !line() && top === newest(), `${inPast} ${stands()}`); await allRead();

// Written in one transaction: the same time.
const at10 = new Date(Date.now() + 5000).toISOString(); says(1, { created_at: at10, id: "u-a" }); await come(); await allRead(); T.messages.push(msg("u-b", "ch10", 0, { created_at: at10 })); await come();
check("of two with the same time the second is new when only the first was seen", li("u-a") && over("u-b") && top === newest(), stands()); await allRead();

const seen1 = seen(); signedOut();
check("signing out forgets all of them, and how far they were read", seen1 > 0 && !seen() && !kept.size && !S.messages.length && S.shown === null);
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
