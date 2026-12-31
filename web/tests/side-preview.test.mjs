// Putting the left side away, and a file beside the conversation: what is a
// column, what is a drawer and what lies over everything as the window changes,
// where the focus goes, and what Esc and the back button do. web/app.js with a
// mocked Supabase client. Sizes and places are not checked: jsdom has no layout.
//   cd web/tests && npm install jsdom@25 && node side-preview.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-side-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } }); // Ctrl-K, on whatever computer this runs
const $ = (id) => document.getElementById(id);
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail ?? ""); };

// A window that can be resized.
let width = 1400;
const queries = new Map();
w.matchMedia = globalThis.matchMedia = (q) => {
  if (!queries.has(q)) {
    const [, side, px] = q.match(/(min|max)-width: (\d+)px/) ?? [];
    const m = { on: [], get matches() { return side === "min" ? width >= px : side === "max" ? width <= px : false; }, addEventListener: (_, f) => m.on.push(f) };
    queries.set(q, m);
  }
  return queries.get(q);
};
const resize = async (to) => {
  const was = [...queries.values()].map((m) => m.matches);
  width = to;
  [...queries.values()].forEach((m, i) => { if (m.matches !== was[i]) for (const f of m.on) f({ matches: m.matches }); });
  await wait();
};
// Dialogs as browsers do them: the close event comes later, and the focus goes in and back.
const D = w.HTMLDialogElement.prototype, before = new WeakMap(), modal = new Set();
const open = (d, over) => {
  if (d.open) throw new Error("already open");
  before.set(d, document.activeElement); d.setAttribute("open", ""); if (over) modal.add(d);
  d.querySelector("button, input")?.focus();
};
D.show = function () { open(this, false); };
D.showModal = function () { open(this, true); };
D.close = function () {
  if (!this.open) return;
  const back = before.get(this), inside = this.contains(document.activeElement);
  this.removeAttribute("open");
  if (inside) document.activeElement.blur();
  if ((inside || modal.has(this)) && back?.isConnected) back.focus();
  modal.delete(this);
  setTimeout(() => this.dispatchEvent(new w.Event("close")));
};

const WS = "ws1", U = "u1", SIGN = "https://x.supabase.co/storage/v1/object/sign/attachments/";
const file = (name, mime) => ({ path: `ws1/ch1/${name}`, name, mime, size: 2048 });
const said = (id, ago, attachments) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: id, created_at: iso(ago), hop: 1, attachments, meta: {} });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "other", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }],
  connectors: [{ id: "k1", agent_id: "a1", workspace_id: WS, status: "offline", last_heartbeat_at: iso(9000), last_poll_at: iso(9000), created_at: iso(99999) }], channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }],
  messages: [said("first", 90, [file("plan.txt", "text/plain"), file("notes.txt", "text/plain")]), said("second", 60, [file("a.png", "image/png"), file("b.png", "image/png")])],
  message_state_log: [], delivery_events: [], task_assignments: [], approvals: [], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
};
function from(t) {
  const test = [], q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t]).filter((r) => test.every((f) => f(r))).sort((a, b) => (t === "messages" ? (a.created_at < b.created_at ? 1 : -1) : 0)), error: null }).then(ok, no) };
  for (const k of ["select", "gte", "is", "gt", "lte", "order", "limit", "insert"]) q[k] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, removeChannel: () => {}, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
}) };
globalThis.fetch = async (url) => {
  if (url.startsWith(SIGN)) return new Response(`inside ${url.slice(SIGN.length).split("?")[0]}`);
  const urls = Object.fromEntries(T.messages.flatMap((m) => m.attachments).map((a) => [a.path, `${SIGN}${a.path}?token=t`]));
  return { ok: true, json: async () => url.endsWith("/urls") ? { urls, expires_in: 3600 } : { workspace: { id: WS, name: "W", owner_id: U } } };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
localStorage.setItem("botdle.folded", "bots"); // from the last visit
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(400);

const viewer = $("viewer"), body = document.body.classList;
const card = (name) => [...document.querySelectorAll("[data-file]")].find((n) => n.dataset.file.endsWith(name));
const press = async (n) => { n.focus(); n.click(); await wait(); };
const key = async (k, at = document.activeElement ?? document.body) => { const e = new w.Event("keydown", { bubbles: true, cancelable: true }); e.key = k; at.dispatchEvent(e); await wait(); return e; };
const text = () => $("viewer-body").textContent;
const place = () => !viewer.open ? "closed" : modal.has(viewer) ? "over" : "beside";
const left = () => body.contains("side-drawer") ? (body.contains("menu-open") ? "drawer, open" : "drawer") : body.contains("side-off") ? "away" : "column";
const focus = () => document.activeElement?.id || document.activeElement?.dataset?.file || document.activeElement?.tagName;

// --- folding the channels and the bots
const fold = (id) => $(`${id}-fold`), isFolded = (id) => fold(id).getAttribute("aria-expanded") === "false";
const names = () => [...document.querySelectorAll("#channels .cname")].map((n) => n.textContent).join();
check("a list folded last time starts folded, the other doesn't", isFolded("bots") && !$("bots").children.length && !isFolded("channels") && names() === "general,other", names());
check("its heading says how many there are and that one isn't working", fold("bots").textContent.replace(/\s+/g, "") === "Bot1·1個有狀況", fold("bots").textContent);
const conn = T.connectors[0], asItWas = { ...conn };
const readAgain = async (change) => { Object.assign(conn, change); document.dispatchEvent(new w.Event("visibilitychange")); await wait(400); };
await readAgain({ status: "connected", version: "other/1", last_heartbeat_at: iso(5 * 3600), last_poll_at: iso(5 * 3600) });
check("so does one that hasn't come by for hours", fold("bots").textContent.replace(/\s+/g, "") === "Bot1·1個有狀況", fold("bots").textContent);
await readAgain({ last_heartbeat_at: iso(), last_poll_at: iso() });
check("but not one that has just been", fold("bots").textContent.replace(/\s+/g, "") === "Bot1", fold("bots").textContent);
await readAgain({ version: undefined, ...asItWas });
await press(fold("bots"));
check("it unfolds, and that is remembered", !isFolded("bots") && $("bots").querySelectorAll(".bot").length === 1 && !fold("bots").querySelector(".fold-note").textContent && localStorage.getItem("botdle.folded") === null);
await press(fold("channels"));
check("folded channels leave the one that is open", isFolded("channels") && names() === "general" && localStorage.getItem("botdle.folded") === "channels", names());
check("the button keeps the focus", focus() === "channels-fold", focus());
await press($("new-open"));
check("a channel can still be added, and that doesn't unfold them", $("new-sheet").open && isFolded("channels")); $("new-sheet").close(); await wait();
const iconOnly = (id, words) => !$(id).textContent.trim() && $(id).getAttribute("aria-label") === words && $(id).title === words && $(id).querySelector(".i-plus").getAttribute("aria-hidden") === "true";
check("add is named, and beside its heading", iconOnly("new-open", "新增頻道") && iconOnly("add-open", "新增 bot") && fold("bots").closest(".side-list") === $("add-open").parentElement, `${$("new-open").outerHTML} ${$("add-open").outerHTML}`);
await press(fold("bots"));
check("both can be folded", localStorage.getItem("botdle.folded") === "channels bots" && !$("bots").children.length);
await press(fold("bots")); await press(fold("channels"));
check("and unfolded", names() === "general,other" && $("bots").children.length === 1 && localStorage.getItem("botdle.folded") === null);

// --- the left side on a computer
check("the left side is there, with no menu button", left() === "column" && $("menu").hidden, left());
await press($("menu-close"));
check("it can be put away, and the button to bring it back gets the focus", left() === "away" && !$("menu").hidden && focus() === "menu", `${left()} ${focus()}`);
check("this device remembers it", localStorage.getItem("botdle.side") === "off");
authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(400);
check("it is still away after signing in again", left() === "away", left());
await press($("menu"));
check("and comes back", left() === "column" && $("menu").hidden && focus() === "menu-close" && localStorage.getItem("botdle.side") === null, `${left()} ${focus()}`);

// --- a file on a wide screen
await press(card("plan.txt"));
check("a file opens beside the conversation, with the left side still there", place() === "beside" && left() === "column" && text().includes("inside ws1/ch1/plan.txt"), `${place()} ${left()} ${text()}`);
check("the conversation can be used meanwhile", !$("channel").inert && !document.querySelector("dialog[open]:not(.beside)"));
check("the focus goes to the file", focus() === "viewer-close", focus());
$("body").focus(); $("body").value = "about this file"; await key("Escape");
check("Esc while writing leaves the file and the text", place() === "beside" && $("body").value === "about this file");
const k = new w.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(k, { key: "k", ctrlKey: true }); document.dispatchEvent(k); await wait();
check("searching still opens over it", $("search-sheet").open && place() === "beside");
await key("Escape"); check("Esc in the search panel is not for the file", place() === "beside");
$("search-sheet").close(); await wait();
await press(card("notes.txt"));
check("another file takes its place", place() === "beside" && text().includes("notes.txt") && $("viewer-name").textContent === "notes.txt" && focus() === "viewer-close", `${text()} ${focus()}`);
await key("Escape");
check("Esc in the file closes it, back to its card", place() === "closed" && $("viewer-body").children.length === 0 && focus() === "ws1/ch1/notes.txt" && !history.state?.viewer, `${place()} ${focus()}`);

// --- over everything
await press(card("plan.txt"));
check("the button for the full screen is offered", !$("viewer-full").hidden && $("viewer-full").getAttribute("aria-label") === "全螢幕", $("viewer-full").outerHTML);
const pre = $("viewer-body").querySelector("pre");
await press($("viewer-full"));
check("the full screen keeps what is shown and one step back", place() === "over" && $("viewer-body").querySelector("pre") === pre && history.state?.viewer && focus() === "viewer-full" && $("viewer-full").getAttribute("aria-label") === "放回右側", `${place()} ${focus()}`);
await press($("viewer-full"));
check("and back to the side", place() === "beside" && $("viewer-body").querySelector("pre") === pre, place());
await press($("viewer-full")); viewer.close(); await wait();
check("closing it there closes it", place() === "closed" && !history.state?.viewer, place());
// The close event comes a moment later, and so does the end of a step back.
let backs = 0; const back = history.back.bind(history); history.back = () => { backs++; back(); };
await press(card("plan.txt")); $("viewer-full").click(); viewer.close(); await wait();
check("closed right after going to the full screen: one step back, not two", place() === "closed" && backs === 1 && !history.state?.viewer, `${place()} ${backs}`);
delete history.back;
for (const over of [false, true]) {
  const where = over ? "over everything" : "beside";
  await press(card("plan.txt")); if (over) await press($("viewer-full"));
  if (over) { // beside the conversation: see the back button below
    $("viewer-close").click(); card("notes.txt").click(); await wait(150);
    check("over everything: another file opened right after closing stays", place() === "beside" && text().includes("notes.txt") && history.state?.viewer, `${place()} ${text()}`);
    await press($("viewer-full"));
    viewer.addEventListener("close", () => card("plan.txt").click(), { once: true }); // while the step is being taken out
    $("viewer-close").click(); await wait(150);
    check("over everything: and one opened a moment later", place() === "beside" && text().includes("plan.txt") && history.state?.viewer, `${place()} ${text()}`);
  }
  await press($("viewer-close")); await wait(150); history.forward(); await wait(150);
  await press(card("plan.txt")); if (over) await press($("viewer-full"));
  await press($("viewer-close")); await wait(150);
  check(`${where}: opened after the forward button, closing leaves no step behind`, place() === "closed" && !history.state?.viewer, `${place()} ${JSON.stringify(history.state)}`);
}
await press(card("plan.txt"));
check("the next file is beside the conversation again", place() === "beside", place());

// --- the window changes
await resize(1100);
check("with less room the left side becomes a drawer, not the file", place() === "beside" && left() === "drawer" && !$("menu").hidden, `${place()} ${left()}`);
await press($("menu"));
check("the drawer opens over both", left() === "drawer, open" && $("channel").inert && viewer.inert && focus() === "menu-close", `${left()} ${focus()}`);
await key("Escape");
check("Esc closes the drawer first", left() === "drawer" && place() === "beside" && !$("channel").inert && focus() === "menu", `${left()} ${place()} ${focus()}`);
check("a drawer is not what the device remembers", localStorage.getItem("botdle.side") === null);
await press($("menu")); await resize(900);
check("too narrow for both: the file lies over everything, the drawer is closed", place() === "over" && left() === "column" && !viewer.inert && $("viewer-full").hidden && text().includes("plan.txt"), `${place()} ${left()} ${viewer.inert}`);
await resize(1100);
check("wide again: the file is back on the right", place() === "beside" && left() === "drawer" && history.state?.viewer, `${place()} ${left()}`);
await press($("viewer-close"));
check("closing the file brings the left side back", place() === "closed" && left() === "column" && $("menu").hidden, `${place()} ${left()}`);

// --- going elsewhere
await press(card("plan.txt")); await press($("menu"));
await press([...document.querySelectorAll("#channels button")].find((n) => n.textContent.includes("other"))); await wait(200);
check("another channel closes the file of this one", place() === "closed" && left() === "column" && $("channel-title").textContent.includes("other"), `${place()} ${left()}`);
document.querySelector("#channels button").click(); await wait(300);
await press(card("plan.txt")); history.back(); await wait(100);
check("the back button closes the file", place() === "closed", place());

// --- images
await press(card("a.png"));
check("an image on the right is not on dark", place() === "beside" && !viewer.classList.contains("dark") && $("viewer-size").textContent.startsWith("1 / 2"), viewer.className);
$("viewer-body").querySelector(".stage").onclick({ target: null, timeStamp: 0 }); await wait();
check("a press beside it doesn't close it there", place() === "beside");
await press($("viewer-full")); check("over everything it is", place() === "over" && viewer.classList.contains("dark"));
$("viewer-body").querySelector(".stage").onclick({ target: null, timeStamp: 0 }); await wait();
check("and there a press beside it closes it", place() === "closed", place());

// --- a file that isn't sent yet
const picked = new File(["# draft"], "draft.md", { type: "text/markdown" });
const pick = new w.Event("change"); Object.defineProperty($("attach-input"), "files", { configurable: true, value: [picked] }); $("attach-input").dispatchEvent(pick); await wait();
await press($("attach-list").querySelector(".open"));
check("a picked file opens there too", place() === "beside" && text() === "# draft", text());
$("attach-list").querySelector(".x").click(); await wait();
check("taking it out closes it", place() === "closed", place());

// --- the back button with a file beside the conversation
history.pushState({ here: true }, ""); // where the page was
await press(card("plan.txt")); await press(card("notes.txt"));
check("two files in a row are one step back", place() === "beside" && text() === "inside ws1/ch1/notes.txt" && history.state?.viewer);
history.back(); await wait(100);
check("back closes the file and stays in the conversation", place() === "closed" && history.state?.here && left() === "column", `${place()} ${JSON.stringify(history.state)}`);
await press(card("plan.txt")); const steps = history.length;
$("viewer-close").click(); card("notes.txt").click(); await wait();
check("a file opened right after closing one is shown", place() === "beside" && text() === "inside ws1/ch1/notes.txt" && history.state?.viewer, `${place()} ${text()}`);
viewer.addEventListener("close", () => card("plan.txt").click(), { once: true });
$("viewer-close").click(); await wait(100);
check("so is one opened while the last one's step is taken out", place() === "beside" && text() === "inside ws1/ch1/plan.txt" && history.state?.viewer, `${place()} ${text()}`);
await press($("viewer-full")); await press($("viewer-full")); $("viewer-close").click(); await wait(100);
check("moving it to the full screen and back adds no step", place() === "closed" && history.state?.here && history.length === steps, `${JSON.stringify(history.state)} ${history.length} ${steps}`);

// --- a phone
await resize(390);
check("a phone has the drawer", left() === "drawer" && !$("menu").hidden, left());
await press(card("plan.txt"));
check("and files over everything", place() === "over" && $("viewer-full").hidden, place());
history.back(); await wait(100);
check("which its back button closes", place() === "closed", place());
await press($("menu")); $("scrim").click(); await wait();
check("a tap beside the drawer closes it", left() === "drawer", left());

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
