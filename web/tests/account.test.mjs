// "帳號與設定": the one row at the foot of the left side, and the window it opens with your name,
// the language and signing out. web/app.js with a mocked Supabase client and hub API, and
// web/sound.js for the loudspeaker's words (arrive.test.mjs has its sound). jsdom has no real dialog: Esc and where the focus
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

// A page: a new window from index.html, and its own copy of the files next to it.
function page(name) {
  const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
  for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  globalThis.window = w;
  const at = path.join(tmp, name);
  fs.mkdirSync(at);
  fs.writeFileSync(path.join(at, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "sound.js", "faces.js"]) fs.cpSync(dir + f, path.join(at, f));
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
let authCb, signedOut = 0, signOutWith, signOutAnswer = async () => ({ error: null });
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async (options) => { signedOut++; signOutWith = options; return signOutAnswer(); } },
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
check("no language picker or sign out in the left side", !d.querySelector("#sidebar select, #sidebar #signout"));
check("one sound switch on the page, at the top of the left side", d.querySelectorAll("#sound").length === 1 && $("side-head").contains($("sound")) && $("sound").localName === "button", [...d.querySelectorAll("#sound")].map((n) => n.outerHTML).join());
check("its foot holds only the account row", [...$("side-foot").children].map((n) => n.id).join() === "me", $("side-foot").innerHTML);
check("the row shows the letter and the name", $("me").contains($("me-face")) && $("me-face").textContent === "W" && $("me").contains($("me-name")) && $("me-name").textContent === "weiting", $("me").textContent);
check("the address is not in the row, its title or its label", ![$("me").textContent, $("me").title, $("me").getAttribute("aria-label") ?? "", $("side-foot").innerHTML].some((s) => s.includes("me@example.com")), $("side-foot").innerHTML);
check("it is in the account window, with what it is", $("me-sheet").contains($("me-mail")) && $("me-mail").textContent === "me@example.com" && $("me-account").textContent.startsWith("登入用的電子郵件"), $("me-account").textContent);

// --- the window
d.activeElement?.blur(); focused.length = 0;
$("me").click(); // as in Safari, a press does not focus the button by itself
check("pressing the row opens the window", $("me-sheet").open && $("me-title").textContent === "帳號與設定", $("me-title").textContent);
check("the row has the focus before the window is opened, so that it is given back", focused.join() === "me-sheet,me", JSON.stringify(focused));
const body = $("me-sheet").querySelector(".sheet-body");
const zones = [...body.children].map((n) => `${n.localName}#${n.id}`).join();
check("in this order: your name, the workspace's (for its owner only, hidden otherwise), preferences, sign out", zones === "form#me-form,div#me-ws,section#me-prefs,div#me-out", zones);
check("the last zone holds sign out, and says that it is for this device only", [...$("me-out").children].map((n) => `${n.localName}#${n.id}`).join() === "p#me-account,button#signout,p#signout-help" && $("signout").getAttribute("aria-describedby") === "signout-help" && $("signout-help").textContent === "只登出這台裝置，其他裝置會維持登入。", $("me-out").innerHTML);
const help = () => $("me-form").querySelector(".help")?.textContent;
check("under your name, who sees it", help() === "其他人與 bot 會看到（舊訊息也會更新）。留空則顯示「成員」。", help());
check("only the name is in the form", [...$("me-form").querySelectorAll("input, select, textarea")].map((n) => n.id).join() === "me-input" && [...$("me-form").querySelectorAll("button")].map((n) => n.id).join() === "me-save" && $("me-input").value === "weiting", $("me-form").innerHTML);
const pick = () => $("me-prefs").querySelector("select[data-lang]");
check("the window has no sound switch", !$("me-sheet").querySelector('#sound, input[type="checkbox"], [role="switch"]'), $("me-sheet").innerHTML);
const controls = [...$("me-prefs").querySelectorAll("input, select, textarea, button, a[href], [tabindex]")];
check("the only control in preferences is the language select", controls.length === 1 && controls[0] === pick() && $("me-prefs").getAttribute("aria-labelledby") === "me-prefs-title" && $("me-prefs-title").textContent.includes("偏好設定"), $("me-prefs").innerHTML);
check("with its own words", pick().closest("label")?.textContent.includes("語言"), $("me-prefs").textContent);
$("me-sheet").querySelector(".sheet-close").click();
check("the close button closes it", !$("me-sheet").open);

// --- another language, picked in the window
$("me").click();
typeIn($("me-input"), "Boss");
$("me-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait();
const inChinese = $("me-msg").textContent;
const speaker = $("sound").title;
change(pick(), "en"); await wait(50);
check("picking a language changes the page at once", $("me-title").textContent === "Account and settings" && d.documentElement.lang === "en", `${$("me-title").textContent} ${d.documentElement.lang}`);
check("and so is the loudspeaker's title", speaker === "新訊息音效：開" && $("sound").title === "New message sound: on", `${speaker} -> ${$("sound").title}`);
check("and so is who sees your name", help() === "Other people and bots see it (old messages update too). Leave it empty to show “Member”.", help());
check("and it is kept on this device", stored("botdle.lang") === "en" && pick().value === "en");
check("the window stays open, with what was typed", $("me-sheet").open && $("me-input").value === "Boss", $("me-input").value);
check("an error that is shown changes language too", /[\u3000-\u9fff]/.test(inChinese) && $("me-msg").textContent && !/[\u3000-\u9fff]/.test($("me-msg").textContent), `${inChinese} -> ${$("me-msg").textContent}`);

change(pick(), "zh-Hant");
check("and back again, the loudspeaker's title too", $("sound").title === "新訊息音效：開", $("sound").title);

// --- signing out, and the search panel
$("signout").click(); await wait(50);
check("sign out in the window signs out", signedOut === 1, signedOut);
check("this device only, not the person's others", signOutWith?.scope === "local", JSON.stringify(signOutWith));
for (const [how, answer] of [["answers with an error", async () => ({ error: new Error("Failed to fetch") })], ["throws", async () => { throw new Error("Failed to fetch"); }]]) {
  let go; const before = signedOut;
  $("toast").hidden = true; $("toast").textContent = "";
  signOutAnswer = () => new Promise((r) => { go = r; }).then(answer);
  $("signout").click(); $("signout").click(); await wait(50);
  check(`signing out ${how}: one press at a time`, $("signout").disabled && signedOut === before + 1, signedOut);
  check(`signing out ${how}: the button says that it is busy`, $("signout").textContent === "登出中…", $("signout").textContent);
  go(); await wait(50);
  check(`signing out ${how}: it says so`, !$("toast").hidden && $("toast").textContent === "登出失敗：連不到伺服器，檢查網路後再試一次", $("toast").textContent);
  check(`signing out ${how}: still signed in, and it can be pressed again`, !$("app").hidden && $("login").hidden && $("me-sheet").open && !$("signout").hidden && !$("signout").disabled && $("signout").textContent === "登出", $("signout").textContent);
}
signOutAnswer = async () => ({ error: null }); signedOut = 1; $("toast").hidden = true;
$("me-sheet").querySelector(".sheet-close").click();
const find = async (words) => { $("search-open").click(); typeIn($("search-text"), words); await wait(450); };
await find("sign out");
check("the search panel still finds sign out", !!$("hit-f-signout"), $("search-list").textContent);
check("and says there that it is for this device", $("hit-f-signout")?.textContent.trim() === "登出這台裝置", $("hit-f-signout")?.textContent);
$("hit-f-signout")?.click(); await wait(50);
check("and runs it", signedOut === 2 && !$("search-sheet").open, signedOut);
await find("switch language");
check("it still finds switch language", !!$("hit-f-lang-en"), $("search-list").textContent);
$("hit-f-lang-en")?.click(); await wait(50);
check("and runs it", d.documentElement.lang === "en" && stored("botdle.lang") === "en" && !$("search-sheet").open, d.documentElement.lang);

// --- signed out: nothing of the row is left
// supabase-js does this when the session was already refused: it ends it, and still answers with an error.
$("me").click(); $("toast").hidden = true;
signOutAnswer = async () => { authCb("SIGNED_OUT", null); return { error: new Error("Invalid Refresh Token") }; };
$("signout").click(); await wait(50);
check("an error after the session has ended is not called a failure", $("toast").hidden, $("toast").textContent);
check("signed out: the window closes and the row is emptied", !$("me-sheet").open && !$("login").hidden && !$("me-face").textContent && !$("me-name").textContent && !$("me-mail").textContent, $("me").textContent);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
