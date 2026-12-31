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
// A phone 390 wide: it has the @ button.
globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("hover: none") || across >= Number(/min-width: (\d+)px/.exec(q)?.[1]), addEventListener() {} });
let across = 390;
const wide = (px) => { across = px; w.dispatchEvent(new w.Event("resize")); };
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
  for (const k of ["select", "neq", "gte", "is", "gt", "lte", "order", "limit"]) q[k] = () => q;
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
const shown = () => options().map((o) => o.dataset.id).join();
const picked = () => options().filter((o) => o.getAttribute("aria-selected") === "true").map((o) => o.dataset.id).join();
const key = (k, init = {}) => {
  const e = Object.assign(new w.Event("keydown", { bubbles: true, cancelable: true }), { key: k, ...init });
  box.dispatchEvent(e);
  box.dispatchEvent(Object.assign(new w.Event("keyup", { bubbles: true }), { key: k }));
  return e.defaultPrevented;
};
const click = (handle) => options().find((o) => o.dataset.id === handle).click();
const go = async (name) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await wait(400); };

// ---- opening ----
check("closed at first", list.hidden);
type("@");
check("@ lists all, then this channel's bots, the ones that answer now first", shown() === "all,orca,boss,or-2,muse", shown());
check("the first one is chosen", picked() === "all" && box.getAttribute("aria-activedescendant") === options()[0].id && options()[0].id, picked());
const text = (handle) => options().find((o) => o.dataset.id === handle).textContent;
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

// ---- drawn again while it is open ----
type("@"); key("ArrowDown");
const row = options()[1], stood = options().map((o) => o); let moved = 0;
for (const o of stood) o.scrollIntoView = () => moved++;
T.agents[0].display_name = "Muse 2"; w.dispatchEvent(new w.Event("online")); await wait(600);
check("a bot renamed meanwhile is drawn anew, the others stay the rows they were", text("muse").includes("Muse 2") && options()[1] === row && options()[0] === stood[0] && picked() === "orca", shown() + picked());
check("and a list someone scrolled stays where it is", moved === 0, moved);
T.agents[0].display_name = "Muse";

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
for (const [typed, who, want] of [["@o|rc", "orca", "@orca |"], ["@o|rc 早", "orca", "@orca |早"], ["@o|rc，早", "orca", "@orca |，早"], ["＠Ｏ|ｒｃ", "orca", "@orca |"], ["@小|虎", "orca", "@orca |"], ["@小|虎鯨", "orca", "@orca |"], ["@虎|鯨", "orca", "@orca |"], ["@a|l", "all", "@all |"]]) {
  type(typed); click(who);
  check(`${typed}: inside a half-typed name the rest of it goes too`, now() === want, now());
}
type("@o|rc"); key("Enter");
check("with the keyboard as well", now() === "@orca |", now());
for (const [typed, who, want] of [["@o|k", "orca", "@orca |k"], ["@o|a", "orca", "@orca |a"], ["@o|range", "orca", "@orca |range"], ["@a|llow", "all", "@all |llow"], ["@小|虎來了", "orca", "@orca |虎來了"], ["@|orc", "orca", "@orca |orc"], ["@o| rc", "orca", "@orca |rc"]]) {
  type(typed); click(who);
  check(`${typed}: what is no part of the picked name stays`, now() === want, now());
}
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

// ---- the @ button of a phone ----
const at = $("at-btn"), open = () => !list.hidden && at.getAttribute("aria-expanded") === "true", shut = () => list.hidden && at.getAttribute("aria-expanded") === "false";
type("");
check("nothing stands over the box until an @ is typed", list.hidden && [...$("composer").children].filter((n) => !n.hidden).map((n) => n.id).join() === "composer-row", [...$("composer").children].filter((n) => !n.hidden).map((n) => n.id).join());
check("the button is there, named, and says that it opens a list", at && !at.hidden && at.type === "button" && at.title === "選要 @ 的 bot 或人" && at.getAttribute("aria-label") === at.title && at.getAttribute("aria-controls") === list.id && shut(), at?.outerHTML);
check("beside it the box has a short hint", box.placeholder === "輸入訊息", box.placeholder);
const held = new w.Event("mousedown", { bubbles: true, cancelable: true }); at.dispatchEvent(held);
check("a tap on it leaves the box in focus too", held.defaultPrevented);
box.blur(); at.click();
check("it types an @ and lists all, the box in focus", now() === "@|" && open() && shown() === "all,orca,boss,or-2,muse" && w.document.activeElement === box, now() + shown());
at.click();
check("pressed again it closes the list and takes the @ back", now() === "|" && shut(), now());
type("早安|，看一下"); at.click();
check("the @ goes where the caret is, with a space before it", now() === "早安 @|，看一下" && open(), now());
click("orca");
check("and a name is picked as ever", now() === "早安 @orca |，看一下", now());
at.click();
check("after a space there is no second one", now() === "早安 @orca @|，看一下", now());
type("看這段"); box.setSelectionRange(1, 3); at.click();
check("selected words are not lost", now() === "看這段 @|", now());
type("@or"); at.click();
check("a half-typed name stays when it closes the list", now() === "@or|" && shut(), now());
at.click();
check("and pressed once more it opens again, without another @", now() === "@or|" && open() && shown() === "orca,or-2", now());
type("hello"); at.click();
check("after a word it puts a space first", now() === "hello @|" && open(), now());
at.click();
check("and takes that back too: the text is as it was", now() === "hello|" && shut(), now());
type("看 @zzz"); at.click();
check("after a name nobody has, a new @", now() === "看 @zzz @|" && open(), now());
at.click();
check("which goes again, and the name stays", now() === "看 @zzz|" && shut(), now());
type("@|scout"); at.click();
check("an @ someone typed is never taken away", now() === "@|scout" && shut(), now());
at.click();
check("and the list for it opens again", now() === "@|scout" && open(), now());
type("@"); at.click();
check("nor one typed alone", now() === "@|" && shut(), now());
key("Escape"); check("Esc says so on the button", shut());
wide(320); check("on the narrowest phones the box needs the room: no button, and the hint about @", at.hidden && box.placeholder.includes("@"), box.placeholder);
wide(390); check("turned on its side it is there again", !at.hidden && box.placeholder === "輸入訊息");

// ---- sending what was typed by hand ----
type("＠orca 你好 ＠nobody"); inserts.length = 0; $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(50);
check("a full-width ＠ before a bot's name wakes it, others stay", inserts[0]?.body === "@orca 你好 ＠nobody", inserts[0]?.body);
type("＠all 早 ");
check("the note about all sees it too", !$("all-note").hidden);
let told = 0; new w.MutationObserver(() => told++).observe($("all-note"), { childList: true });
type("＠all 早安"); await wait(20);
check("typing on does not have it read out again", !$("all-note").hidden && !told, told);

// ---- other channels ----
type("");
const looks = new Set([`${at.hidden} ${box.placeholder}`]), blink = new w.MutationObserver(() => looks.add(`${at.hidden} ${box.placeholder}`));
blink.observe(at, { attributes: true, attributeFilter: ["hidden"] }); blink.observe(box, { attributes: true, attributeFilter: ["placeholder"] });
await go("solo"); blink.disconnect();
check("while a channel's bots are read the button stays, and the box beside it", !at.hidden && looks.size === 1, [...looks].join(" / "));
type("@");
check("one bot: no need for all", shown() === "orca", shown());
type(""); await go("empty"); type("@");
check("no bot: no list, and no button", list.hidden && at.hidden);

// ---- any handle there can be ----
const odd = ["list", "row", "row-list", "all-note"].map((handle, i) => ({ id: `o${i}`, handle, display_name: `Odd ${i}`, workspace_id: WS }));
T.agents.push(...odd); T.channel_members.push(...odd.map((a) => ({ id: `mo${a.id}`, kind: "agent", agent_id: a.id, channel_id: "ch3" })));
type(""); w.dispatchEvent(new w.Event("online")); await wait(600); type("@");
check("a bot called list, or anything else, is in the list as the others are", shown() === "all,list,row,row-list,all-note" && !list.hidden, shown());
const ids = [...w.document.querySelectorAll("[id]")].map((n) => n.id), twice = ids.filter((x, i) => ids.indexOf(x) !== i);
check("and no two things on the page have the same id", !twice.length, twice.join());
key("ArrowDown");
check("the box points at its row", w.document.getElementById(box.getAttribute("aria-activedescendant")) === options()[1] && picked() === "list", box.getAttribute("aria-activedescendant"));
key("Enter"); check("and it is picked", now() === "@list |", now());

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
