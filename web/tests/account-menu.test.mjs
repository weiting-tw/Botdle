// The two buttons at the foot of the left side: the account menu (name, address, language,
// signing out of this device) and the settings beside it. web/app.js with a mocked Supabase client.
// Sizes, places and what the browser itself does with Tab are checked in browser.mjs; the 🔒 keys
// when signing out from here in e2e-keys.test.mjs, what is left for the next person in signout.test.mjs.
//   cd web/tests && npm install jsdom@25 && node account-menu.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { signsOut } from "./signs-out.mjs";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-account-menu-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await wait(); };
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };

const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
let width = 1400;
const queries = new Map();
w.matchMedia = globalThis.matchMedia = (q) => {
  const [, side, px] = q.match(/(min|max)-width: (\d+)px/) ?? [];
  if (!queries.has(q)) queries.set(q, { on: [], get matches() { return side === "min" ? width >= px : side === "max" ? width <= px : false; }, addEventListener: (_, f) => queries.get(q).on.push(f) });
  return queries.get(q);
};
const resize = async (to) => { width = to; for (const m of queries.values()) for (const f of m.on) f({ matches: m.matches }); w.dispatchEvent(new w.Event("resize")); await wait(); };
// As browsers do it: a modal remembers what had the focus, and gives it back.
const before = new WeakMap();
w.HTMLDialogElement.prototype.showModal = function () { before.set(this, w.document.activeElement); this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; before.get(this)?.focus(); this.dispatchEvent(new w.Event("close")); } };

// --- the backend
const WS = "ws1", ME = "u1", MAIL = "me@example.com";
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: null }],
};
function from(t) {
  const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []), error: null }).then(ok, no) };
  for (const m of ["select", "order", "limit", "gte", "is", "gt", "lte", "in", "eq"]) q[m] = () => q;
  return q;
}
let authCb, signOutAnswer = async () => ({ error: null });
const outs = []; // what each signing out was asked with
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, ...signsOut(async (options) => { outs.push(options); return signOutAnswer(); }) },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
}) };
globalThis.fetch = async (url, { body } = {}) => ({ ok: true, json: async () => (String(url).endsWith("/owner/me/name")
  ? { display_name: T.workspace_members[0].display_name = JSON.parse(body).name }
  : { workspace: { id: WS, name: "W", owner_id: ME } }) });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js"]) fs.cpSync(dir + f, path.join(tmp, f));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})("));
await import(path.join(tmp, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id);
const attr = (id, name) => $(id)?.getAttribute(name);
const press = (id) => $(id)?.click(); // as in Safari, a press does not focus the button by itself
const isOpen = () => !!$("account-menu") && !$("account-menu").hidden && attr("me", "aria-expanded") === "true";
const isShut = () => !!$("account-menu")?.hidden && attr("me", "aria-expanded") === "false";
const at = () => d.activeElement?.id || d.activeElement?.localName;
const seen = (n) => { for (; n && n !== d.body; n = n.parentElement) if (n.hidden) return false; return !!n; };
const inside = (what) => [...($("account-menu")?.querySelectorAll(what) ?? [])].filter(seen).map((n) => n.id).join();
const key = (k, more = {}) => { const e = new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }); d.activeElement.dispatchEvent(e); return e; };
const pointer = (n) => n.dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
const change = (n, value) => { if (!n) return; n.value = value; n.dispatchEvent(new w.Event("change", { bubbles: true })); };
const again = () => { if (!isOpen()) press("me"); };
const state = () => `menu ${$("account-menu") ? ($("account-menu").hidden ? "shut" : "open") : "missing"}, expanded ${attr("me", "aria-expanded")}, focus ${at()}`;
const closeSettings = () => $("settings-sheet").querySelector(".sheet-close").click();

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: MAIL } }); await wait(600);

// --- two buttons
check("the foot has two buttons, the account and then the settings", [...$("side-foot").querySelectorAll("button")].map((b) => b.id).join() === "me,set-open", $("side-foot").innerHTML);
check("the account button says what it is and what it opens", $("me").textContent.includes("帳號選單") && attr("me", "aria-haspopup") === "dialog" && attr("me", "aria-controls") === "account-menu" && attr("me", "aria-expanded") === "false", $("me").outerHTML);
check("its second line is the address", $("me").contains($("me-line")) && $("me-line").textContent === MAIL, $("me").textContent);
check("the other is an icon named 設定", attr("set-open", "aria-label") === "設定" && attr("set-open", "title") === "設定" && !!$("set-open").querySelector(".i") && !$("set-open").textContent.trim(), $("set-open")?.outerHTML);
check("the menu starts closed, and is named for a screen reader", isShut() && attr("account-menu", "role") === "dialog" && attr("account-menu", "aria-label") === "帳號選單", state());
press("set-open");
check("the settings button opens the settings on the account page, not the menu", $("settings-sheet").open && !$("set-me").hidden && isShut(), state());
closeSettings();
check("and gets the focus back", at() === "set-open", at());

// --- the menu, before the person has a name
press("me");
check("the account button opens the menu, not the settings", isOpen() && !$("settings-sheet").open, state());
check("without a name the row still offers to set one, and so does the menu", $("me-name").textContent === "設定你的名字" && seen($("account-set-name")) && $("account-set-name").textContent === "設定你的名字" && !seen($("account-name")), $("account-menu")?.textContent);
check("the focus is on the menu itself, so that no list opens by itself on a phone", at() === "account-menu" && attr("account-menu", "tabindex") === "-1", at());
key("ArrowDown");
check("and the down arrow goes to the first thing in it", at() === "account-set-name", at());
T.workspace_members[0].display_name = "Ann"; w.dispatchEvent(new w.Event("online")); await until(() => !$("account-name").hidden);
check("a name set elsewhere meanwhile takes that line away, and the focus stays in the menu", $("account-set-name").hidden && isOpen() && at() === "account-menu", state());
T.workspace_members[0].display_name = null; w.dispatchEvent(new w.Event("online")); await until(() => $("account-name").hidden);
press("account-set-name");
check("which leads to the name in the settings, with the menu closed", isShut() && $("settings-sheet").open && !$("set-me").hidden && at() === "me-input", state());
$("me-input").value = "weiting"; $("me-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait(300);
closeSettings();
check("closing them gives the focus back to the account", at() === "me", at());

// --- what is in it
press("me");
check("with a name: the name, the address, the language, signing out", inside("#account-name, #account-set-name, #account-mail, #account-lang, #signout") === "account-name,account-mail,account-lang,signout" && $("account-name").textContent === "weiting" && $("account-mail").textContent === MAIL, inside("[id]"));
check("and nothing else to press", inside("a, button, input, select, textarea, summary, [tabindex]") === "account-lang,signout", inside("*"));
check("the language has its word and shows the choice", $("account-lang")?.closest("label")?.textContent.includes("語言") && $("account-lang").matches("select[data-lang]") && [...$("account-lang").options].map((o) => o.value).join() === ",zh-Hant,en" && $("account-lang").value === "", $("account-lang")?.outerHTML);
check("signing out says that it is this device", $("signout")?.textContent.trim() === "登出這台裝置", $("signout")?.textContent);

// --- the language
$("account-lang")?.focus(); change($("account-lang"), "en"); await wait();
check("another language: the page changes at once and the menu stays", d.documentElement.lang === "en" && isOpen() && $("signout").textContent.trim() === "Sign out on this device" && at() === "account-lang", `${d.documentElement.lang} ${state()}`);
check("also the names of both buttons and of the menu", $("me").textContent.includes("Account menu") && attr("set-open", "aria-label") === "Settings" && attr("account-menu", "aria-label") === "Account menu", $("side-foot").innerHTML);
check("it is kept on this device", w.localStorage.getItem("botdle.lang") === "en");
change($("account-lang"), "zh-Hant"); await wait();
check("and back again", $("account-lang")?.value === "zh-Hant" && $("signout").textContent.trim() === "登出這台裝置", $("account-lang")?.value);

// --- the keyboard
press("me"); again(); key("ArrowDown");
const down = at(); press("me"); again(); key("ArrowUp");
check("just opened, the down arrow goes to the language and the up arrow to signing out", down === "account-lang" && at() === "signout", `${down} ${at()}`);
$("signout")?.focus(); key("Home");
const first = at(); $("signout")?.focus(); key("ArrowUp");
check("Home and the up arrow go from signing out to the language", first === "account-lang" && at() === "account-lang", `${first} ${at()}`);
key("End");
check("End goes to signing out, and picks no language", at() === "signout" && $("account-lang")?.value === "zh-Hant", at());
key("Tab");
check("Tab past the last one closes it and goes on from the account button", isShut() && at() === "me", state());
again(); $("account-lang")?.focus(); key("Tab", { shiftKey: true });
check("so does Shift+Tab before the first", isShut() && at() === "me", state());

// --- closing it
again(); const esc = key("Escape");
check("Esc closes it, is used up, and gives the focus back", isShut() && at() === "me" && esc.defaultPrevented, state());
again(); pointer($("messages"));
check("so does pressing elsewhere", isShut() && at() === "me", state());
again(); pointer($("messages")); d.activeElement.blur(); $("messages").dispatchEvent(new w.Event("mouseup", { bubbles: true })); await wait();
check("also when the press itself then took the focus to the page", at() === "me", at());
again(); pointer($("search-open")); $("search-open").focus(); await wait();
check("but not when another button was pressed, which keeps the focus", isShut() && at() === "search-open", state());
again(); pointer($("me")); press("me");
check("pressing the account button again closes it", isShut() && at() === "me", state());
again(); pointer($("account-mail") ?? $("me"));
check("pressing inside doesn't", isOpen(), state());
await resize(1300);
check("nor does another size of the window", isOpen(), state());
press("search-open");
check("another window closes it", isShut() && $("search-sheet").open, state());
$("search-sheet").close();
check("and the focus comes back to the account when that closes", at() === "me", at());

// --- on a phone the left side is a drawer
await resize(390); $("menu").click(); await wait();
const drawer = () => d.body.classList.contains("menu-open");
check("on a phone the drawer is open", drawer());
press("me"); key("Escape");
check("the first Esc closes only the menu", drawer() && isShut() && at() === "me", `drawer ${drawer()}, ${state()}`);
again(); pointer($("scrim")); $("scrim").click();
check("so does the first press beside the drawer", drawer() && isShut() && at() === "me", `drawer ${drawer()}, ${state()}`);
pointer($("scrim")); $("scrim").click();
check("the second one closes the drawer", !drawer(), state());
$("menu").click(); await wait(); again(); $("menu-close").click();
check("closing the drawer takes the menu along", !drawer() && isShut(), `drawer ${drawer()}, ${state()}`);
$("menu").click(); await wait(); again(); key("Escape"); key("Escape");
check("and a second Esc closes the drawer too", !drawer() && isShut(), `drawer ${drawer()}, ${state()}`);
await resize(1400);

// --- from the settings, where people may look for the language and for signing out
const fromSettings = async (what) => {
  $("look-open").click(); // as the search does it: the side may be put away
  const go = $("set-look").querySelector(".to-account");
  check(`${what}: the settings are open, the menu is not`, $("settings-sheet").open && isShut(), state());
  go?.focus(); go?.click(); await wait();
  check(`${what}: the line there closes the settings and opens the menu, with the focus in it`, !$("settings-sheet").open && isOpen() && at() === "account-menu", state());
};
await fromSettings("from the settings");
key("Escape");
$("menu-close").click(); await wait();
check("the side is put away", d.body.classList.contains("side-off"), d.body.className);
await fromSettings("with the side put away");
check("with the side put away: it is back", !d.body.classList.contains("side-off"), d.body.className);
key("Escape"); await resize(390);
check("on a phone the drawer is shut", !drawer());
await fromSettings("on a phone");
check("on a phone: the drawer is open", drawer(), d.body.className);
key("Escape"); $("menu-close").click(); await resize(1400);

// --- signing out
let go;
again(); $("toast").hidden = true;
signOutAnswer = () => new Promise((r) => { go = () => r({ error: new Error("Failed to fetch") }); });
$("signout").focus(); press("signout"); press("signout"); await wait();
check("signs out once, of this device only", outs.length === 1 && outs[0]?.scope === "local", JSON.stringify(outs));
check("meanwhile it can't be pressed, and says why", $("signout").disabled && $("signout").textContent.trim() === "登出中…", $("signout").outerHTML);
check("the menu stays meanwhile", isOpen(), state());
$("signout").blur(); go(); await wait(); // a browser takes the focus from a disabled button, jsdom doesn't
check("when it fails it says so, and it can be pressed again", !$("toast").hidden && $("toast").textContent === "登出失敗：連不到伺服器，檢查網路後再試一次" && !$("signout").disabled && $("signout").textContent.trim() === "登出這台裝置", `${$("toast").textContent} ${$("signout").textContent}`);
check("the focus is back on it", at() === "signout" && !$("app").hidden, state());
again();
signOutAnswer = async () => { authCb("SIGNED_OUT", null); return { error: null }; };
press("signout"); await wait();
check("signed out: the menu is closed and the login page is there", isShut() && !$("login").hidden && $("app").hidden, state());
check("and the address and the name are nowhere on the page", ["me-line", "me-name", "me-face", "account-name", "account-mail", "me-mail"].every((id) => $(id)?.textContent === "") && !d.body.textContent.includes(MAIL), [...d.querySelectorAll("body *")].filter((n) => !n.children.length && n.textContent.includes(MAIL)).map((n) => n.id).join());

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
