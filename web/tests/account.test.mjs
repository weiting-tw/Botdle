// The foot of the left side, and the settings that the button there opens: your name,
// the language and signing out. The menu beside it is in account-menu.test.mjs. web/app.js with a mocked Supabase client and hub API, and
// web/sound.js for the loudspeaker's words (arrive.test.mjs has its sound). jsdom has no real dialog: Esc and where the focus
// goes back to are checked in a browser.
//   cd web/tests && npm install jsdom@25 && node account.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { signsOut } from "./signs-out.mjs";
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
  for (const m of ["select", "order", "limit", "gte", "is", "gt", "lte", "in", "eq"]) q[m] = () => q;
  return q;
}
let authCb, signedOut = 0, signOutWith, signOutAnswer = async () => ({ error: null });
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : ({ data: [], error: null }), removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, ...signsOut(async (options) => { signedOut++; signOutWith = options; return signOutAnswer(); }) },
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
check("no language picker or sign out in the left side itself", !d.querySelector("#sidebar select, #sidebar #signout"));
check("one sound switch on the page, in the settings, not in the left side", d.querySelectorAll("#sound").length === 1 && $("set-look").contains($("sound")) && $("sound").getAttribute("role") === "switch" && $("sound").closest("label").textContent.includes("新訊息音效"), $("sound").outerHTML);
check("nothing about settings is left in the left side but the workspace's name, the work, the account and the settings", [...d.querySelectorAll("#sidebar button")].filter((b) => !b.closest("#side-scroll")).map((b) => b.id).join() === "ws-name,menu-close,work-open,me,set-open" && !$("me").textContent.includes("設定"), [...d.querySelectorAll("#sidebar button")].map((b) => b.id).join());
check("its foot holds only those two", [...$("side-foot").children].map((n) => n.id).join() === "me,set-open", $("side-foot").innerHTML);
check("the row shows the letter and the name", $("me").contains($("me-face")) && $("me-face").textContent === "W" && $("me").contains($("me-name")) && $("me-name").textContent === "weiting", $("me").textContent);
check("the address is under the name, and not in what the row is called", $("me").contains($("me-line")) && $("me-line").textContent === "me@example.com" && ![$("me").title, $("me").getAttribute("aria-label") ?? ""].some((s) => s.includes("me@example.com")), $("side-foot").innerHTML);
check("and in the settings, with what it is", $("settings-sheet").contains($("me-mail")) && $("me-mail").textContent === "me@example.com" && $("me-account").textContent.startsWith("登入信箱"), $("me-account").textContent);

// --- the window
d.activeElement?.blur(); focused.length = 0;
$("set-open").click(); // as in Safari, a press does not focus the button by itself
check("pressing the settings button opens the window", $("settings-sheet").open && $("settings-title").textContent === "設定" && $("set-heading").textContent === "帳號" && !$("set-me").hidden, $("set-heading").textContent);
check("the button has the focus before the window is opened, so that it is given back", focused.join() === "settings-sheet,set-open", JSON.stringify(focused));
const zones = [...$("set-me").children].map((n) => `${n.localName}#${n.id}`).join();
check("in this order: your name, your address, where you are signed in, passkeys, the assistants", zones === "form#me-form,div#me-account,h3#,div#devices,div#passkeys,div#assistants", zones);
check("neither the language nor signing out of this device is in the settings: only the account menu has them", !$("settings-sheet").querySelector("[data-lang], #signout") && $("account-menu").contains($("signout")) && !!$("account-menu").querySelector("[data-lang]"));
const help = () => $("me-form").querySelector("small")?.textContent;
check("under your name, who sees it", help() === "這個工作區的人和 bot 會看到，舊訊息也會更新。留空就顯示「成員」。", help());
check("only the name is in the form", [...$("me-form").querySelectorAll("input, select, textarea")].map((n) => n.id).join() === "me-input" && [...$("me-form").querySelectorAll("button")].map((n) => n.id).join() === "me-save" && $("me-input").value === "weiting", $("me-form").innerHTML);
const pick = () => $("account-menu").querySelector("select[data-lang]");
// --- the kinds of settings
const kinds = () => [...$("set-nav").querySelectorAll("button")].filter((b) => !b.hidden);
const shows = () => [...$("set-body").children].filter((n) => !n.hidden).map((n) => n.id).join(), marked = () => [...$("set-nav").querySelectorAll("[aria-current]")].map((b) => b.id).join();
check("each kind has an icon and a short name, in three groups", kinds().every((b) => b.querySelector(".i") && b.textContent.replace(/[\d\s]+人?/g, "").length <= 5) && $("set-nav").children.length === 3, kinds().map((b) => b.textContent));
check("only the picked kind shows, and it is marked", shows() === "set-me" && marked() === "me-open", `${shows()} ${marked()}`);
const groups = () => [...$("set-nav").children].map((g) => [g.getAttribute("role"), $(g.getAttribute("aria-labelledby"))?.textContent, [...g.querySelectorAll("button")].map((b) => b.dataset.set).join()].join("|"));
const GROUPS = ["group|個人與這台裝置|me,look,push,plan,friends", "group|這個工作區|ws,people,archived,audit", "group|說明|help"];
check("the three groups have their titles, shown, and these kinds", groups().join(" / ") === GROUPS.join(" / ") && [...$("set-nav").children].every((g) => g.querySelector("h3").id === g.getAttribute("aria-labelledby") && !g.querySelector("h3").hidden), groups().join(" / "));
for (const b of kinds()) { b.click(); check(`${b.id}: opens its own page with its name on top`, shows() === `set-${b.dataset.set}` && marked() === b.id && b.textContent.startsWith($("set-heading").textContent), `${shows()} ${marked()} ${$("set-heading").textContent}`); }
$("look-open").click();
check("the look and the sound are on one page, pressed right there", $("set-heading").textContent === "一般與外觀" && $("set-look").querySelectorAll("input[name=mode]").length === 3 && $("set-look").querySelectorAll("input[name=theme]").length === 5 && $("set-look").contains($("sound")), $("set-look").textContent);
check("the three modes have an icon and a word", [...$("set-look").querySelectorAll(".seg label")].map((l) => l.textContent).join() === "系統,淺色,深色" && [...$("set-look").querySelectorAll(".seg label")].every((l) => l.querySelector(".i") && !l.querySelector(".sr")), $("set-look").querySelector(".seg")?.textContent);
check("the five colours have their names, for a mouse and a screen reader", [...$("set-look").querySelectorAll(".hues label")].map((l) => l.title === l.textContent && l.title).join() === "藍,綠,粉,紫,暖橘", $("set-look").querySelector(".hues")?.outerHTML);
check("and it says where the language is", $("set-look").textContent.includes("語言在帳號選單裡。") && $("set-look").querySelector("button.to-account")?.textContent === "打開帳號選單", $("set-look").textContent);
$("settings-sheet").querySelector(".sheet-close").click();
check("the close button closes it", !$("settings-sheet").open);

// --- another language, while the window is open
$("set-open").click();
typeIn($("me-input"), "Boss");
$("me-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait();
const inChinese = $("me-msg").textContent;
change(pick(), "en"); await wait(50);
check("picking a language changes the page at once", $("settings-title").textContent === "Settings" && d.documentElement.lang === "en", `${$("settings-title").textContent} ${d.documentElement.lang}`);
check("and so is the name of the open page", $("set-heading").textContent === "Account", $("set-heading").textContent);
check("and so is who sees your name", help() === "People and bots in this workspace see it, on old messages too. Leave it empty to show “Member”.", help());
check("and it is kept on this device", stored("botdle.lang") === "en" && pick().value === "en");
check("the window stays open, with what was typed", $("settings-sheet").open && $("me-input").value === "Boss", $("me-input").value);
check("an error that is shown changes language too", /[\u3000-\u9fff]/.test(inChinese) && $("me-msg").textContent && !/[\u3000-\u9fff]/.test($("me-msg").textContent), `${inChinese} -> ${$("me-msg").textContent}`);

change(pick(), "zh-Hant");
check("and back again", $("set-heading").textContent === "帳號", $("set-heading").textContent);

// --- signing out, and the search panel
$("settings-sheet").querySelector(".sheet-close").click(); $("me").click();
$("signout").click(); await wait(50);
check("sign out in the account menu signs out", signedOut === 1, signedOut);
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
  check(`signing out ${how}: still signed in, and it can be pressed again`, !$("app").hidden && $("login").hidden && !$("account-menu").hidden && !$("signout").hidden && !$("signout").disabled && $("signout").textContent === "登出這台裝置", $("signout").textContent);
}
signOutAnswer = async () => ({ error: null }); signedOut = 1; $("toast").hidden = true;
$("me").click();
const find = async (words) => { $("search-open").click(); typeIn($("search-text"), words); await wait(450); };
for (const words of ["登出", "sign out"]) { await find(words); check(`the search panel still finds it: ${words}`, !!$("hit-f-signout"), $("search-list").textContent); $("search-sheet").close(); }
await find("sign out");
check("the search panel still finds sign out", !!$("hit-f-signout"), $("search-list").textContent);
check("and says there that it is for this device", $("hit-f-signout")?.textContent.trim() === "登出這台裝置", $("hit-f-signout")?.textContent);
$("hit-f-signout")?.click(); await wait(50);
check("and runs it", signedOut === 2 && !$("search-sheet").open, signedOut);
await find("語言");
check("it still finds the language in Chinese", !!$("hit-f-lang-en"), $("search-list").textContent);
$("search-sheet").close(); await find("switch language");
check("it still finds switch language", !!$("hit-f-lang-en"), $("search-list").textContent);
$("hit-f-lang-en")?.click(); await wait(50);
check("and runs it", d.documentElement.lang === "en" && stored("botdle.lang") === "en" && !$("search-sheet").open, d.documentElement.lang);

// --- signed out: nothing of the row is left
// supabase-js does this when the session was already refused: it ends it, and still answers with an error.
$("set-open").click(); $("toast").hidden = true;
signOutAnswer = async () => { authCb("SIGNED_OUT", null); return { error: new Error("Invalid Refresh Token") }; };
$("signout").click(); await wait(50);
check("an error after the session has ended is not called a failure", $("toast").hidden, $("toast").textContent);
check("signed out: the window closes and the row is emptied", !$("settings-sheet").open && !$("login").hidden && !$("me-face").textContent && !$("me-name").textContent && !$("me-line").textContent && !$("me-mail").textContent, $("me").textContent);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
