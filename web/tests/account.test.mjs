// "帳號與設定": the one row at the foot of the left side, and the window it opens with your name,
// the language, the sound and signing out. web/app.js with a mocked Supabase client and hub API,
// and web/sound.js with a pretend sound card. jsdom has no real dialog: Esc and where the focus
// goes back to are checked in a browser.
//   cd web/tests && npm install jsdom@25 && node account.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-account-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };

// --- a pretend sound card, and a clock that can be moved on
let started = 0, later = 0;
const clock = performance.now.bind(performance); performance.now = () => clock() + later;
globalThis.AudioContext = class {
  sampleRate = 48000; destination = {}; state = "running";
  resume() { return Promise.resolve(); }
  createBuffer(c, length) { const x = new Float32Array(length); return { length, getChannelData: () => x }; }
  createBufferSource() { return { connect() {}, start() { started++; } }; }
};
// A page: a new window from index.html, and its own copy of the files next to it.
function page(name) {
  const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
  for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  globalThis.window = w;
  w.AudioContext = globalThis.AudioContext;
  const at = path.join(tmp, name);
  fs.mkdirSync(at);
  fs.writeFileSync(path.join(at, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "sound.js"]) fs.cpSync(dir + f, path.join(at, f));
  fs.cpSync(dir + "locales", path.join(at, "locales"), { recursive: true });
  return { w, at };
}
const { w, at } = page("one");
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
// jsdom has no dialog: opening and closing, and what had the focus when it was opened as a modal.
const focused = [];
w.HTMLDialogElement.prototype.showModal = function () { focused.push([this.id, w.document.activeElement?.id]); this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };

// --- the backend
const WS = "ws1", ME = "u1";
const session = { access_token: "jwt", user: { id: ME, email: "me@example.com" } };
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: "weiting" }],
  agents: [], connectors: [], channel_members: [], messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [],
};
function from(t) {
  const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []), error: null }).then(ok, no) };
  for (const m of ["select", "order", "limit", "gte", "gt", "lte", "in", "eq"]) q[m] = () => q;
  return q;
}
let authCb, signedOut = 0;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => { signedOut++; return { error: null }; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
}) };
globalThis.fetch = async (url) => (url.endsWith("/owner/me/name")
  ? { ok: false, status: 409, json: async () => ({ message: "this name is taken in the workspace" }) }
  : { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: ME } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(at, "app.mjs"), src);
await import(path.join(at, "sound.js"));
await import(path.join(at, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id);
const stored = (k) => w.localStorage.getItem(k);
const change = (n, value) => { n.value = value; n.dispatchEvent(new w.Event("change", { bubbles: true })); };
const typeIn = (n, value) => { n.value = value; n.dispatchEvent(new w.Event("input", { bubbles: true })); };

// --- signed out: the login page has its own language picker
authCb("INITIAL_SESSION", null); await wait();
const loginPick = () => d.querySelector("#login [data-lang]");
check("the login page has its own language select", !$("login").hidden && loginPick()?.localName === "select" && loginPick().options.length === 3);
change(loginPick(), "en");
check("and it works while signed out", d.documentElement.lang === "en" && d.querySelector("#login h1").textContent && !/[\u3000-\u9fff]/.test($("login-send").textContent) && stored("botdle.lang") === "en", $("login-send").textContent);
change(loginPick(), "zh-Hant");
authCb("SIGNED_IN", session); await wait(600);

// --- the foot of the left side
check("signed in", !$("app").hidden && !$("signout").hidden);
check("no sound switch, language picker or sign out in the left side", !d.querySelector("#sidebar #sound, #sidebar select, #sidebar #signout"));
check("its foot holds only the account row", [...$("side-foot").children].map((n) => n.id).join() === "me", $("side-foot").innerHTML);
check("the row shows the letter, the name and the e-mail", $("me").contains($("me-face")) && $("me-face").textContent === "W" && $("me").contains($("me-name")) && $("me-name").textContent === "weiting" && $("me").contains($("me-mail")) && $("me-mail").textContent === "me@example.com", $("me").textContent);
check("with sound on, it has no muted mark", $("me-mute").hidden);

// --- the window
d.activeElement?.blur(); focused.length = 0;
$("me").click(); // as in Safari, a press does not focus the button by itself
check("pressing the row opens the window", $("me-sheet").open && $("me-title").textContent === "帳號與設定", $("me-title").textContent);
check("the row has the focus before the window is opened, so that it is given back", focused.join() === "me-sheet,me", JSON.stringify(focused));
const body = $("me-sheet").querySelector(".sheet-body");
const zones = [...body.children].map((n) => `${n.localName}#${n.id}`).join();
check("three zones, in this order: your name, preferences, sign out", zones === "form#me-form,section#me-prefs,div#me-out", zones);
check("the last zone holds only sign out", [...$("me-out").children].map((n) => `${n.localName}#${n.id}`).join() === "button#signout", $("me-out").innerHTML);
const help = () => $("me-form").querySelector(".help")?.textContent;
check("under your name, who sees it", help() === "其他人與 bot 會看到（舊訊息也會更新）。留空則顯示「成員」。", help());
check("only the name is in the form", [...$("me-form").querySelectorAll("input, select, textarea")].map((n) => n.id).join() === "me-input" && [...$("me-form").querySelectorAll("button")].map((n) => n.id).join() === "me-save" && $("me-input").value === "weiting", $("me-form").innerHTML);
const sound = $("sound"), pick = () => $("me-prefs").querySelector("select[data-lang]");
check("preferences has the language and the sound switch", $("me-prefs").contains(sound) && sound.type === "checkbox" && sound.getAttribute("role") === "switch" && !!pick() && $("me-prefs").getAttribute("aria-labelledby") === "me-prefs-title" && $("me-prefs-title").textContent.includes("偏好設定"), $("me-prefs").innerHTML);
check("each with its own words", pick().closest("label")?.textContent.includes("語言") && sound.closest("label")?.textContent.includes("新訊息提示音"), $("me-prefs").textContent);
$("me-sheet").querySelector(".sheet-close").click();
check("the close button closes it", !$("me-sheet").open);

// --- another language, picked in the window
$("me").click();
typeIn($("me-input"), "Boss");
$("me-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait();
const inChinese = $("me-msg").textContent;
change(pick(), "en"); await wait(50);
check("picking a language changes the page at once", $("me-title").textContent === "Account and settings" && d.documentElement.lang === "en", `${$("me-title").textContent} ${d.documentElement.lang}`);
check("and so is who sees your name", help() === "Other people and bots see it (old messages update too). Leave it empty to show “Member”.", help());
check("and it is kept on this device", stored("botdle.lang") === "en" && pick().value === "en");
check("the window stays open, with what was typed", $("me-sheet").open && $("me-input").value === "Boss", $("me-input").value);
check("an error that is shown changes language too", /[\u3000-\u9fff]/.test(inChinese) && $("me-msg").textContent && !/[\u3000-\u9fff]/.test($("me-msg").textContent), `${inChinese} -> ${$("me-msg").textContent}`);

// --- the sound
const muted = () => [$("me-mute").getAttribute("aria-label"), $("me-mute").getAttribute("title")];
const says = (words) => muted().every((x) => x === words);
const ring = async () => { later += 10000; const before = started; w.dispatchEvent(new w.Event("botdle:message")); await wait(5); return started - before; };
check("the switch is on, and a new message makes a sound", sound.checked && (await ring()) === 1);
later += 10000; let before = started;
sound.click(); await wait(5);
check("switched off: stored, without a sound", !sound.checked && stored("botdle.sound") === "off" && started === before, stored("botdle.sound"));
check("the row says that sound is off", !$("me-mute").hidden && says("New message sound is off"), muted().join(" | "));
change(pick(), "zh-Hant");
check("in the language of the page", says("新訊息提示音已關閉"), muted().join(" | "));
check("a new message then makes no sound", (await ring()) === 0);
later += 10000; before = started;
sound.click(); await wait(5);
check("on again: nothing stored, the mark is gone, and you hear it at once", sound.checked && stored("botdle.sound") === null && $("me-mute").hidden && started === before + 1, `${stored("botdle.sound")} ${started - before}`);

// --- signing out, and the search panel
$("signout").click(); await wait(50);
check("sign out in the window signs out", signedOut === 1, signedOut);
$("me-sheet").querySelector(".sheet-close").click();
const find = async (words) => { $("search-open").click(); typeIn($("search-text"), words); await wait(450); };
await find("sign out");
check("the search panel still finds sign out", !!$("hit-f-signout"), $("search-list").textContent);
$("hit-f-signout")?.click(); await wait(50);
check("and runs it", signedOut === 2 && !$("search-sheet").open, signedOut);
await find("switch language");
check("it still finds switch language", !!$("hit-f-lang-en"), $("search-list").textContent);
$("hit-f-lang-en")?.click(); await wait(50);
check("and runs it", d.documentElement.lang === "en" && stored("botdle.lang") === "en" && !$("search-sheet").open, d.documentElement.lang);

// --- signed out: nothing of the row is left
$("me").click();
authCb("SIGNED_OUT", null); await wait(50);
check("signed out: the window closes and the row is emptied", !$("me-sheet").open && !$("login").hidden && !$("me-face").textContent && !$("me-name").textContent && !$("me-mail").textContent, $("me").textContent);

// --- a page opened with the sound switched off
const two = page("two");
two.w.localStorage.setItem("botdle.sound", "off");
two.w.localStorage.setItem("botdle.lang", "en");
await import(path.join(two.at, "i18n.js"));
await import(path.join(two.at, "sound.js"));
const on2 = two.w.document.getElementById("sound"), mark = two.w.document.getElementById("me-mute");
check("loaded with sound off: the switch is off and the mark shows", !on2.checked && !mark.hidden && mark.getAttribute("aria-label") === "New message sound is off" && mark.getAttribute("title") === "New message sound is off", `${on2.checked} ${mark.hidden}`);
on2.click();
check("and the switch turns it on", on2.checked && mark.hidden && two.w.localStorage.getItem("botdle.sound") === null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
