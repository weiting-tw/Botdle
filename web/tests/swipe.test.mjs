// A finger drawn sideways over a message: to the left it answers it, to the right it makes it a task. Each does what the
// button for it does, and only where there is that button. web/app.js with a mocked Supabase client and hub. The test DOM
// has no layout and makes no gestures: what a browser does with them itself is in browser.mjs.
//   cd web/tests && npm install jsdom@25 && node swipe.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = process.env.WEB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/"; // WEB: another copy of web/, to see the checks fail there
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-swipe-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event", "getComputedStyle", "getSelection"]) globalThis[k] = w[k];
globalThis.window = w; globalThis.innerWidth = w.innerWidth = 390;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "iPhone", languages: ["zh-TW"], language: "zh-TW" } });
let still = false; // "reduce motion"
globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? still : q === "(hover: none)", addEventListener() {}, addListener() {} });
globalThis.visualViewport = w.visualViewport = Object.assign(new w.EventTarget(), { scale: 1 });
let cameFrom = null; // where the keyboard was when a window opened: a browser puts it back there
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { cameFrom = w.document.activeElement; this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(30); return f(); };

const WS = "ws1", U = "u1", start = Date.now(), iso = (ago = 0) => new Date(start - ago * 1000).toISOString();
const msg = (id, ago, body, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", reply_to_id: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 0, created_at: iso(ago), ...x });
const mine = { sender_kind: "human", sender_user_id: U, sender_agent_id: null };
const T = {
  channels: [["ch1", "general"], ["ch2", "secret", { e2e: true }]].map(([id, name, x]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e: false, ...x })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS, created_by: U }],
  connectors: [{ id: "k1", agent_id: "a1", workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/9.9.9", paired_at: iso(90000), last_heartbeat_at: iso(1), last_poll_at: iso(1) }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1", permission: "post" }],
  workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "小安" }],
  messages: [msg("bot", 700, "排好了，見 [網站](https://example.com/a)\n\n| 時間 | 地點 |\n| --- | --- |\n| 09:30 | 科博館 |"), msg("mine", 600, "整理旅館", mine), msg("had", 500, "已經是任務"), msg("asks", 400, "可以嗎", { type: "approval_request" }),
    msg("note", 300, "Orca joined", { ...mine, sender_kind: "system", sender_user_id: null, type: "system", meta: { event: "bot_joined", agent_id: "a1", handle: "orca", display_name: "Orca" } }),
    msg("sealed", 200, "祕密的事", { ...mine, channel_id: "ch2" })],
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
};
const TASKS = [{ task_id: "t1", channel_id: "ch1", source_message_id: "had", message_id: null, title: "已經是任務", goal_id: null, goal_name: null, state: "open", agent_id: null, agent_handle: null, claimed_until: null, handed_in: null, reason: null, reason_code: null,
  waiting_user_id: null, waiting_agent_id: null, confirm_user_id: U, added_by_user_id: U, added_by_agent_id: null, created_at: iso(900), state_at: iso(600), also: [] }];
function from(t) {
  const test = []; let sort = null, most = Infinity;
  const q = { then: (ok, no) => {
    const rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r)));
    if (sort) rows.sort((a, b) => (a[sort[0]] < b[sort[0]] ? -1 : a[sort[0]] > b[sort[0]] ? 1 : 0) * sort[1]);
    return Promise.resolve({ data: rows.slice(0, most), error: null }).then(ok, no);
  } };
  const has = (k, f) => { test.push((r) => !(k in r) || f(r[k])); return q; };
  return Object.assign(q, { select: () => q, limit: (n) => { most = n; return q; }, eq: (k, v) => has(k, (x) => x === v), is: (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; }, in: (k, v) => has(k, (x) => v.includes(x)),
    gte: (k, v) => has(k, (x) => x >= v), gt: (k, v) => has(k, (x) => x > v), lte: (k, v) => has(k, (x) => x <= v), order: (k, { ascending = true } = {}) => { sort ??= [k, ascending ? 1 : -1]; return q; } });
}
let authCb; const subs = [], hub = [];
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => ({ data: fn === "task_list" ? structuredClone(TASKS) : [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) }, realtime: { setAuth: async () => {} },
  channel: () => { const c = { on: (_e, f, cb) => { if (f.table) subs.push([f.table, cb]); return c; }, subscribe: (cb) => { setTimeout(() => cb?.("SUBSCRIBED")); return c; } }; return c; }, removeChannel: () => {},
}) };
globalThis.fetch = async (url) => { if (/\/owner\/(tasks|goals)/.test(url)) hub.push(url); return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) }; };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replaceAll("setInterval(", "(() => {})(") + "\nexport { S, renderMessages };");
localStorage.setItem("botdle.lang", "zh-Hant"); localStorage.setItem(`botdle.guide.${U}`, "off");
const { S, renderMessages } = await import(path.join(tmp, "app.mjs"));

const $ = (id) => w.document.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); };
process.on("uncaughtException", (e) => { check("nothing goes wrong", false, String(e.stack)); process.exit(1); });
process.on("unhandledRejection", (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });
w.addEventListener("error", (e) => check("no error in a listener", false, String(e.error?.stack ?? e.message)));

// ---- a finger ----
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`), text = (id) => li(id).querySelector(".text");
const fire = (on, type, ...at) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); e.touches = at.map(([clientX, clientY], identifier) => ({ identifier, clientX, clientY, target: on })); e.changedTouches = e.touches; on.dispatchEvent(e); };
const X = 200, Y = 300;
const down = (on, x = X) => fire(on, "touchstart", [x, Y]);
const move = (on, dx, dy = 0, x = X) => fire(on, "touchmove", [x + dx, Y + dy]);
const up = (on, type = "touchend") => fire(on, type);
const swipe = (on, dx, dy = 0, x = X) => { down(on, x); for (const part of [.25, .5, .75, 1]) move(on, dx * part, dy * part, x); }; // still down
const shift = (id) => parseFloat(li(id).style.getPropertyValue("--swipe")) || 0;
const now = (id) => { const act = li(id).querySelector(".swipe-act"); return [act?.dataset.act ?? "-", act?.textContent ?? "-", li(id).classList.contains("swiping"), li(id).classList.contains("ready")].join(); };
const clean = () => !$("messages").querySelector(".swiping, .ready, .swipe-act, li[style]");
const answering = () => S.replyTo?.m.id ?? null, adding = () => $("task-add-sheet").open;
const nothing = () => clean() && !answering() && !adding();
const reset = () => { up(w.document.body, "touchcancel"); if (answering()) $("reply-to").querySelector("button").click(); $("task-add-sheet").close(); $("body").value = ""; w.document.activeElement?.blur(); getSelection().removeAllRanges(); };
const tries = (name, f) => { reset(); f(name); reset(); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await until(() => li("mine") && S.work?.tasks.length);

// ---- the two ways ----
tries("to the left", (n) => {
  const on = text("bot"); swipe(on, -40);
  check(`${n}: the message comes along, with what it will do, and not yet`, shift("bot") === -40 && now("bot") === "reply,回覆,true,false", [shift("bot"), now("bot")]);
  check(`${n}: what is shown is not for a screen reader, which has the button`, li("bot").querySelector(".swipe-act")?.getAttribute("aria-hidden") === "true");
  move(on, -60); check(`${n}: far enough says so`, now("bot") === "reply,回覆,true,true" && shift("bot") < -55 && shift("bot") > -60, [shift("bot"), now("bot")]);
  move(on, -180); check(`${n}: it goes no further than that`, shift("bot") === -72, shift("bot"));
  check(`${n}: nothing is done before the finger is lifted`, !answering());
  up(on); check(`${n}: answers it, with the cursor in the box, and it is all back`, answering() === "bot" && w.document.activeElement === $("body") && clean() && !adding(), [answering(), clean()]);
});
tries("to the right", (n) => {
  $("body").focus();
  const on = text("bot"); swipe(on, 40);
  check(`${n}: the message comes along, with what it will do, and not yet`, shift("bot") === 40 && now("bot") === "task,加入任務,true,false", [shift("bot"), now("bot")]);
  move(on, 60); check(`${n}: far enough says so`, now("bot") === "task,加入任務,true,true"); move(on, 180); check(`${n}: it goes no further than that`, shift("bot") === 72, shift("bot"));
  up(on); check(`${n}: the window to add it is open with its title, nothing is sent, and it is all back`, adding() && $("task-add-title").value.startsWith("排好了") && w.document.activeElement === $("task-add-title") && !hub.length && clean() && !answering(), [adding(), $("task-add-title").value, hub]);
  $("task-add-sheet").close(); check(`${n}: closed again, the keyboard is where the menu leaves it`, cameFrom === li("bot").querySelector(".more-btn") && w.document.activeElement === li("bot").querySelector(".more-btn"), w.document.activeElement.outerHTML.slice(0, 120));
});
tries("my own message", (n) => { swipe(text("mine"), -80); up(text("mine")); const a = answering(); reset(); swipe(text("mine"), 80); up(text("mine")); check(`${n}: both ways too`, a === "mine" && adding(), [a, adding()]); });
for (const dx of [50, -50]) tries(`not far enough, ${dx}`, (n) => { swipe(text("bot"), dx); const on = now("bot"); up(text("bot")); check(`${n}: back, and nothing is done`, on.endsWith("true,false") && nothing(), on); });
for (const dx of [80, -80]) tries(`far enough and back, ${dx}`, (n) => { const on = text("bot"); swipe(on, dx); const was = now("bot"); move(on, dx / 4); const then = now("bot"); up(on); check(`${n}: nothing is done`, was.endsWith("true,true") && then.endsWith("true,false") && nothing(), [was, then]); });
tries("from one side to the other", (n) => { const on = text("bot"); swipe(on, -80); move(on, 80); const then = now("bot"); up(on); check(`${n}: what it is on in the end counts`, then === "task,加入任務,true,true" && adding() && !answering(), then); });
tries("a draft", (n) => {
  $("body").value = "打到一半"; li("mine").querySelector(".reply-btn").click();
  swipe(text("bot"), -80); up(text("bot")); check(`${n}: stays, and answers the other message`, answering() === "bot" && $("body").value.endsWith("打到一半"), [answering(), $("body").value]);
});

// ---- where one of them, or neither, can be done ----
tries("a message that is a task", (n) => { swipe(text("had"), 80); const left = [shift("had"), now("had")].join(); up(text("had")); const none = nothing() && !$("task-sheet").open; swipe(text("had"), -80); up(text("had")); check(`${n}: is not made one again, and can be answered`, left === "0,-,-,false,false" && none && answering() === "had", [left, none]); });
tries("over to a side with nothing to do", (n) => { swipe(text("had"), -80); move(text("had"), 80); const then = [shift("had"), now("had")].join(); up(text("had")); check(`${n}: it stands still, and nothing is done`, then === "0,-,-,false,false" && nothing(), then); });
tries("a request for approval", (n) => { const on = li("asks"); swipe(on, 80); up(on); const none = nothing(); swipe(on, -80); up(on); check(`${n}: no task, but an answer`, none && answering() === "asks", [none, answering()]); });
tries("a notice", (n) => { for (const dx of [80, -80]) { swipe(li("note"), dx); const then = [shift("note"), now("note")].join(); up(li("note")); check(`${n}, ${dx}: does not move`, then === "0,-,-,false,false" && nothing(), then); } });

// ---- what is not a swipe ----
for (const [dx, dy] of [[30, 90], [-30, -90], [60, 60]]) tries(`more down than sideways, ${dx} ${dy}`, (n) => { const on = text("bot"); swipe(on, dx, dy); const then = clean(); move(on, 150, dy); check(`${n}: is left to scrolling, to the end of it`, then && clean()); up(on); check(`${n}: and does nothing`, nothing()); });
for (const [x, dx] of [[10, 100], [380, -100]]) tries(`from the edge at ${x}`, (n) => { swipe(text("bot"), dx, 0, x); const on = clean(); up(text("bot")); check(`${n}: is left to the system`, on && nothing()); });
tries("just inside the edges", (n) => { swipe(text("bot"), 80, 0, 24); up(text("bot")); const a = adding(); reset(); swipe(text("bot"), -80, 0, 366); up(text("bot")); check(`${n}: it counts`, a && answering() === "bot"); });
tries("in a table", (n) => {
  const table = li("bot").querySelector(".table"), cell = table.querySelector("td"); let wide = 500;
  Object.defineProperties(table, { scrollWidth: { configurable: true, get: () => wide }, clientWidth: { configurable: true, get: () => 300 } });
  const css = w.document.head.appendChild(w.document.createElement("style")); css.textContent = ".table { overflow-x: auto; }";
  for (const dx of [80, -80]) { swipe(cell, dx); const on = clean(); up(cell); check(`${n} that goes on sideways, ${dx}: it is the table that moves`, on && nothing()); }
  wide = 300; swipe(cell, -80); up(cell); check(`${n} that fits: it counts`, answering() === "bot"); reset();
  wide = 500; css.textContent = ""; swipe(cell, -80); up(cell); check(`${n} cut off without scrolling: it counts`, answering() === "bot"); css.remove(); delete table.scrollWidth; delete table.clientWidth;
});
for (const tag of ["audio", "video", "input", "textarea", "select"]) tries(`on ${tag}`, (n) => { const on = li("bot").appendChild(w.document.createElement(tag)); swipe(on, -80); const then = clean(); up(on); check(`${n}: is left to it`, then && nothing()); on.remove(); });
tries("a second finger", (n) => {
  const on = text("bot"); swipe(on, -80); fire(on, "touchstart", [X - 80, Y], [50, Y]); const then = clean(); move(on, -90); up(on); check(`${n}: ends it`, then && nothing());
  swipe(on, -80); fire(on, "touchmove", [X - 80, Y], [50, Y]); check(`${n} elsewhere on the page: ends it`, clean()); up(on);
  swipe(on, -80); fire(on, "touchend", [50, Y]); check(`${n} still down when the first is lifted: nothing is done`, nothing());
  fire(on, "touchstart", [X, Y], [50, Y]); move(on, -80); check(`two fingers from the start: nothing moves`, clean());
});
tries("taken over by the browser", (n) => { swipe(text("bot"), -80); up(text("bot"), "touchcancel"); check(`${n}: back, and nothing is done`, nothing()); move(text("bot"), -90); check(`${n}: and it is over`, clean()); });
tries("selecting", (n) => {
  const pick = (id) => { const r = w.document.createRange(); r.selectNodeContents(text(id)); getSelection().removeAllRanges(); getSelection().addRange(r); };
  pick("bot"); swipe(text("bot"), -80); up(text("bot")); check(`${n} text of the message: it is not a swipe`, nothing());
  pick("mine"); swipe(text("bot"), -80); up(text("bot")); check(`${n} elsewhere: it counts`, answering() === "bot"); reset();
  down(text("bot")); pick("bot"); move(text("bot"), -40); move(text("bot"), -80); up(text("bot")); check(`${n} by a long press: neither is what follows`, nothing());
});
tries("zoomed in", (n) => { visualViewport.scale = 2; visualViewport.dispatchEvent(new w.Event("resize")); swipe(text("bot"), -80); up(text("bot")); check(`${n}: a finger moves the page`, nothing() && w.document.body.classList.contains("zoomed")); visualViewport.scale = 1; visualViewport.dispatchEvent(new w.Event("resize")); check(`${n}: and out again, no longer`, !w.document.body.classList.contains("zoomed")); });

// ---- the click that may come of it ----
{
  const link = li("bot").querySelector(".text a"), press = () => { const e = new w.MouseEvent("click", { bubbles: true, cancelable: true }); let got = false; const hear = (x) => { got = true; x.preventDefault(); }; link.addEventListener("click", hear); link.dispatchEvent(e); link.removeEventListener("click", hear); return got; };
  tries("a swipe that starts on a link", (n) => { swipe(link, -80); up(link); check(`${n}: answers, and does not open it`, answering() === "bot" && !press()); });
  tries("a swipe on a link, not far enough", (n) => { swipe(link, -30); up(link); check(`${n}: does not open it either`, !press() && nothing()); });
  tries("a tap on a link", (n) => { down(link); move(link, 3, 2); up(link); check(`${n}: opens it, also right after a swipe`, press() && nothing()); });
}

// ---- the list is drawn anew under the finger ----
const reload = async () => { subs.filter(([t]) => t === "messages").at(-1)[1]({ eventType: "UPDATE", new: {} }); await wait(400); };
reset(); {
  const row = li("bot"), on = text("bot"); swipe(on, -80); renderMessages();
  check("drawn anew as it was: the same row, still under the finger", li("bot") === row && now("bot") === "reply,回覆,true,true", now("bot"));
  T.message_reactions.push({ message_id: "bot", channel_id: "ch1", emoji: "👌", user_id: null, agent_id: "a1", created_at: iso() }); T.messages.push(msg("new", 1, "新的")); await reload();
  check("drawn anew with something new: the new row is where the old one was", li("new") && li("bot") !== row && !row.isConnected && now("bot") === "reply,回覆,true,true" && $("messages").querySelectorAll(".swipe-act").length === 1, now("bot"));
  move(on, -90); check("and goes on with the finger", shift("bot") < -60, shift("bot"));
  up(on); check("and is answered", answering() === "bot" && clean(), answering());
}
const click = (name) => [...w.document.querySelectorAll("#channels li > :first-child")].find((b) => b.textContent.includes(name)).click();
reset(); { const on = text("bot"); swipe(on, -80); click("secret"); await until(() => li("sealed")); const then = clean(); up(on); check("another channel is opened meanwhile: nothing is left of it, and nothing is done", then && nothing()); }
tries("a 🔒 channel", (n) => { swipe(li("sealed"), 80); const left = [shift("sealed"), now("sealed")].join() === "0,-,-,false,false"; up(li("sealed")); const none = nothing(); swipe(li("sealed"), -80); up(li("sealed")); check(`${n}: no task, but an answer`, left && none && answering() === "sealed", [left, none, answering()]); });
click("general"); await until(() => li("bot"));
const putAway = (at) => { S.channels.find((c) => c.id === "ch1").archived_at = at; renderMessages(); };
tries("the channel is put away meanwhile", (n) => { const on = text("bot"); swipe(on, -80); putAway(iso()); const then = [shift("bot"), now("bot")].join(); up(on); check(`${n}: it goes back, and nothing is done`, then === "0,-,-,false,false" && nothing(), then); });
for (const dx of [80, -80]) tries(`a channel put away, ${dx}`, (n) => { swipe(text("bot"), dx); const then = [shift("bot"), now("bot")].join(); up(text("bot")); check(`${n}: does not move`, then === "0,-,-,false,false" && nothing(), then); });
putAway(null);

// ---- without movement ----
still = true;
for (const [dx, act] of [[-80, "reply,回覆"], [80, "task,加入任務"]]) tries(`reduced motion, ${dx}`, (n) => { swipe(text("bot"), dx); const then = [shift("bot"), now("bot")].join(); up(text("bot")); check(`${n}: the message stands still, what it will do shows, and it is done`, then === `0,${act},true,true` && clean() && (dx < 0 ? answering() === "bot" : adding()), then); });
still = false;

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
