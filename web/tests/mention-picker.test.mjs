// The list that opens on typing @ in the message box: web/app.js with a mocked
// Supabase client.
//   cd web/tests && npm install jsdom@25 && node mention-picker.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-mention-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
w.HTMLFormElement.prototype.requestSubmit = function () { this.dispatchEvent(new w.Event("submit", { cancelable: true })); };
w.HTMLElement.prototype.scrollIntoView = () => {};
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const EVIL = `<img src=x onerror="boom()">`;
const online = (agent_id) => ({ id: `k-${agent_id}`, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.5.0", paired_at: iso(9000), last_heartbeat_at: iso(1), last_poll_at: iso(1), observed_poll_interval_seconds: 10 });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "solo", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "empty", workspace_id: WS, hop_limit: 10 }],
  // muse is offline and boss listens to people only; away is in no channel.
  agents: [["a1", "muse", "Muse"], ["a2", "orca", "小虎鯨"], ["a3", "boss", "Boss", { human_only: true }], ["a4", "away", "Away"], ["a5", "or-2", EVIL]]
    .map(([id, handle, display_name, x]) => ({ id, handle, display_name, workspace_id: WS, ...x })),
  connectors: ["a2", "a3", "a5"].map(online),
  channel_members: [["a1", "ch1"], ["a2", "ch1"], ["a3", "ch1"], ["a5", "ch1"], ["a2", "ch2"]].map(([agent_id, channel_id], i) => ({ id: `m${i}`, kind: "agent", agent_id, channel_id })),
  messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [],
};
const inserts = [];
function from(t) {
  const test = [], q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t]).filter((r) => test.every((f) => f(r))), error: null }).then(ok, no) };
  for (const k of ["select", "neq", "gte", "gt", "lte", "order", "limit"]) q[k] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  q.insert = (row) => { inserts.push(row); q.then = (ok, no) => Promise.resolve({ data: null, error: null }).then(ok, no); return q; };
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: () => {},
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const box = $("body"), list = $("mention-list");
if (!list) { console.log("FAIL there is a list to pick from"); process.exit(1); }
// "|" is where the caret is.
const type = (text, init = {}) => {
  const at = text.includes("|") ? text.indexOf("|") : text.length;
  box.focus(); box.value = text.replace("|", ""); box.setSelectionRange(at, at);
  box.dispatchEvent(Object.assign(new w.Event("input", { bubbles: true }), init));
};
const now = () => `${box.value.slice(0, box.selectionStart)}|${box.value.slice(box.selectionStart)}`;
const options = () => (list.hidden ? [] : [...list.querySelectorAll("[role=option]")]);
const shown = () => options().map((o) => o.dataset.handle).join();
const picked = () => options().filter((o) => o.getAttribute("aria-selected") === "true").map((o) => o.dataset.handle).join();
const key = (k, init = {}) => {
  const e = Object.assign(new w.Event("keydown", { bubbles: true, cancelable: true }), { key: k, ...init });
  box.dispatchEvent(e);
  box.dispatchEvent(Object.assign(new w.Event("keyup", { bubbles: true }), { key: k }));
  return e.defaultPrevented;
};
const click = (handle) => options().find((o) => o.dataset.handle === handle).click();
const chip = (handle) => [...$("mention-chips").querySelectorAll("button")].find((b) => b.textContent.includes(`@${handle}`)).click();
const go = async (name) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await wait(400); };

// ---- the row of chips (jsdom has no layout: the row's width is given here) ----
const row = $("mention-chips"), first = row.querySelector("button");
let at = 0;
Object.defineProperty(row, "scrollLeft", { configurable: true, get: () => at, set: (v) => (at = Math.max(0, Math.min(100, v))) });
const wheel = (init) => { const e = new w.WheelEvent("wheel", { cancelable: true, ...init }); row.dispatchEvent(e); return e.defaultPrevented; };
check("a wheel that goes down moves the row", wheel({ deltaY: 60 }) && at === 60, at);
check("one that counts lines too", wheel({ deltaY: -1, deltaMode: 1 }) && at === 20, at);
check("sideways and zooming are the browser's", !wheel({ deltaX: 30, deltaY: 5 }) && !wheel({ deltaY: 30, ctrlKey: true }) && at === 20, at);
check("at the end it is left alone", wheel({ deltaY: 500 }) && !wheel({ deltaY: 60 }) && at === 100, at);
const edge = (v) => { at = v; row.dispatchEvent(new w.Event("scroll")); return row.classList.contains("before"); };
check("the left edge says there is more there, but not at the start", edge(100) && !edge(0));
let seen = 0, keyboard = false;
first.scrollIntoView = () => seen++; first.matches = () => keyboard;
const focusIn = () => first.dispatchEvent(new w.Event("focusin", { bubbles: true }));
focusIn();
check("a press does not move the chip", seen === 0);
keyboard = true; focusIn();
check("the keyboard brings it into view", seen === 1);

// ---- opening ----
check("closed at first", list.hidden);
type("@");
check("@ lists all, then this channel's bots, the ones that answer now first", shown() === "all,orca,boss,or-2,muse", shown());
check("the first one is chosen", picked() === "all" && box.getAttribute("aria-activedescendant") === options()[0].id && options()[0].id, picked());
const text = (handle) => options().find((o) => o.dataset.handle === handle).textContent;
check("all says how many it wakes", text("all").includes("@all") && text("all").includes("3"), text("all"));
check("a bot shows its name, its handle and how it is", text("orca").includes("小虎鯨") && text("orca").includes("@orca") && text("muse").includes("還沒連上"), text("orca") + " / " + text("muse"));
check("a bot that only listens to people says so", text("boss").includes("只聽真人"), text("boss"));
check("a name is only ever text", text("or-2").includes(EVIL) && !list.querySelector("img"));
for (const [t, open] of [["早安 @|", 1], ["請@|", 1], ["第一行\n@|", 1], ["(@|", 1], ["me@|", 0], ["a.@|", 0], ["@@|", 1], ["@orca |", 0], ["@orca 早|", 0], ["沒有", 0], ["", 0], ["@| 早", 1], ["＠|", 1]]) {
  type(t);
  check(`${JSON.stringify(t)} ${open ? "opens" : "doesn't open"} it`, !!options().length === !!open, shown());
}

// ---- narrowing down ----
const narrowed = (t, want) => { type(t); check(`${t} leaves ${want || "nothing"}`, shown() === want, shown()); };
narrowed("@or", "orca,or-2");
narrowed("@OR", "orca,or-2");
narrowed("＠ｏｒ", "orca,or-2");
narrowed("@al", "all");
narrowed("@小虎", "orca");
narrowed("@mu", "muse");
narrowed("@away", "");
narrowed("@zzz", "");
check("with nothing left it is closed", list.hidden && !box.hasAttribute("aria-activedescendant"));

// ---- choosing by tap ----
type("@or|"); click("orca");
check("a tap puts the name in, with a space, and goes on typing", now() === "@orca |" && list.hidden && w.document.activeElement === box, now());
type("請 @m|幫忙看"); click("muse");
check("in the middle of a text, where the caret is", now() === "請 @muse |幫忙看", now());
type("@| 早"); click("all");
check("without a second space", now() === "@all |早" || now() === "@all| 早", now());
type("@or|ca 早"); click("orca");
check("inside a name it replaces the whole name", now().replace("|", "") === "@orca 早", now());
type("@|hello"); click("orca");
check("but not a word that follows", now() === "@orca |hello", now());
type("請＠|"); click("orca");
check("a full-width ＠ becomes one the hub reads", now() === "請@orca |", now());
type("@a|"); click("all");
check("choosing all says who is woken", !$("all-note").hidden && $("all-note").textContent.includes("3"));
type("@");
const down = new w.Event("mousedown", { bubbles: true, cancelable: true });
options()[1].dispatchEvent(down);
check("a tap leaves the box in focus, so the phone's keyboard stays", down.defaultPrevented);

// ---- choosing with the keyboard ----
type("@"); key("ArrowDown");
check("arrow down goes to the next", picked() === "orca" && box.getAttribute("aria-activedescendant") === options()[1].id, picked());
key("ArrowUp"); key("ArrowUp");
check("arrow up from the first goes to the last", picked() === "muse", picked());
key("ArrowDown");
check("and down from the last to the first", picked() === "all", picked());
key("ArrowDown"); inserts.length = 0;
check("Enter puts the chosen one in and sends nothing", key("Enter") && now() === "@orca |" && !inserts.length, now());
key("Enter"); await wait(50);
check("the next Enter sends", inserts.length === 1 && inserts[0].body === "@orca", JSON.stringify(inserts));
type("@mu"); check("Tab puts it in too", key("Tab") && now() === "@muse |", now());
type("早"); check("without the list Tab and the arrows are the browser's", !key("Tab") && !key("ArrowUp") && !key("ArrowDown"));
type("@"); check("Shift+Tab as well", !key("Tab", { shiftKey: true }) && now() === "@|", now());
type("@or"); check("Esc closes it", key("Escape") && list.hidden && now() === "@or|");
type("@orc"); check("and it stays closed for this @", list.hidden);
type("@orc @"); check("but not for the next", !list.hidden);
type("@"); key("Escape"); type(""); type("@");
check("nor for one typed anew", !list.hidden);
type("@or"); inserts.length = 0;
check("while an input method composes, Enter is the input method's", !key("Enter", { isComposing: true }) && !key("ArrowDown", { isComposing: true }) && now() === "@or|" && picked() === "orca");
type("你好"); key("Enter", { keyCode: 229 }); await wait(50);
check("also in Safari, which says so differently", !inserts.length && box.value === "你好");
type("@ㄒ"); check("nothing fits yet", list.hidden);
box.value = "@小"; box.setSelectionRange(2, 2); box.dispatchEvent(new w.Event("compositionend", { bubbles: true }));
check("when the word is finished, it is looked up", shown() === "orca", shown());

// ---- when it closes ----
type("@or ca"); box.setSelectionRange(3, 3); key("ArrowLeft");
check("moving the caret back into a name opens it", shown() === "orca,or-2", shown());
box.setSelectionRange(6, 6); box.dispatchEvent(new w.Event("click", { bubbles: true }));
check("moving it away closes it", list.hidden);
type("@"); box.dispatchEvent(new w.Event("blur"));
check("leaving the box closes it", list.hidden);
type("@"); $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(50);
check("sending closes it", list.hidden && box.value === "");

// ---- the buttons above the box ----
type("早安|，看一下"); chip("orca");
check("a button puts the name where the caret is", now() === "早安 @orca |，看一下", now());
chip("orca");
check("once is enough", box.value === "早安 @orca ，看一下", now());
type("@or"); chip("orca");
check("a half-typed name is finished, not doubled", now() === "@orca |", now());
type(""); chip("all"); chip("muse");
check("several in a row", now() === "@all @muse |", now());

// ---- sending what was typed by hand ----
type("＠orca 你好 ＠nobody"); inserts.length = 0; $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(50);
check("a full-width ＠ before a bot's name wakes it, others stay", inserts[0]?.body === "@orca 你好 ＠nobody", inserts[0]?.body);
type("＠all 早 ");
check("the note about all sees it too", !$("all-note").hidden);

// ---- other channels ----
type(""); await go("solo"); type("@");
check("one bot: no need for all", shown() === "orca", shown());
type(""); await go("empty"); type("@");
check("no bot: no list", list.hidden);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
