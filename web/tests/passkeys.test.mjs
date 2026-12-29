// Passkeys at the sign-in page and in the account settings: web/passkeys.js in the real index.html, with a mocked
// Supabase. Every answer a browser or Auth can give that is hard to bring about for real is here.
//   cd web/tests && npm install jsdom@25 && node passkeys.test.mjs
// The real thing, with Auth, its mails and a virtual authenticator: ONLY=passkeys in flows.mjs. Where the browser or
// the server has none: ONLY=passkey in browser.mjs. What a passkey gives for 🔒 channels: prf.test.mjs.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-passkeys-"));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`)); };
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

const w = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/?lang=zh-Hant", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "localStorage", "Node", "AbortController"]) globalThis[k] = w[k];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { languages: ["zh-TW"], userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" } });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "devices.js", "passkeys.js", "human.js", "config.js", "locales", "e2e"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "supabase.js"), "export const createClient = (...x) => globalThis.beside(...x);");
let settings = { passkeys_enabled: true }, fetched = [];
globalThis.fetch = async (url, o) => { fetched.push([String(url), o]); if (settings instanceof Error) throw settings; return new Response(JSON.stringify(settings), { status: String(url).includes("/logout") ? 200 : settings.status ?? 200 }); };
let suggests = true;
for (const k of ["getComputedStyle", "addEventListener", "removeEventListener"]) globalThis[k] = w[k].bind(w);
globalThis.PublicKeyCredential = { isConditionalMediationAvailable: async () => suggests };
const { offered, openLogin, openPasskeys } = await import(path.join(tmp, "passkeys.js"));
const { setLang, onLang } = await import(path.join(tmp, "i18n.js"));
const $ = (id) => document.getElementById(id);
const fail = (code, more = {}) => Object.assign(new Error(more.message ?? code), { code, status: 400, ...more });
// What the browser itself says, by the name of its error; everything else is what Auth says.
const browser = (name) => new DOMException("from the browser", name), denied = () => browser("NotAllowedError"), fromBrowser = (e) => e instanceof DOMException;
const atStart = (e) => !!e && !fromBrowser(e) && (e.status === 0 || e.code === "passkey_disabled"); // before the device is asked
const bytes = new Uint8Array(4).buffer, credential = { id: "AAAAAA", rawId: bytes, type: "public-key", response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, attestationObject: null }, getClientExtensionResults: () => ({}) };
const options = { challenge: "AAAA", rpId: "localhost", rp: { id: "localhost", name: "Botdle" }, user: { id: "AAAA", name: "me", displayName: "me" }, pubKeyCredParams: [] };
const friendly = (e) => `(${e.message})`;

// ---- whether there are any at all ----
check("on: the server says so", await offered() === true && fetched.length === 1 && /\/auth\/v1\/settings$/.test(fetched[0][0]), fetched);
for (const [name, s] of [["off", { passkeys_enabled: false }], ["a server that knows none", {}], ["something else than yes", { passkeys_enabled: "true" }]]) { settings = s; check(`${name}: not offered`, await offered() === false); }
for (const [name, s] of [["no network", new TypeError("Failed to fetch")], ["the server is ill", { status: 503 }]]) { settings = s; check(`${name}: not taken for an answer`, await offered().then(() => false, () => true)); }
settings = {};

// ---- the sign-in page ----
let logins = [], answers = [], suggested = [], told = [], pick = null;
const tokens = []; // of the check for robots, as Auth got them
let verdict = null; // what Auth says of the one that comes
navigator.credentials = { get: (o) => new Promise((done, no) => {
  Object.assign(logins.at(-1), o);
  o.signal.addEventListener("abort", () => no(browser("AbortError")));
  const say = (error) => { if (fromBrowser(error)) no(error); else { verdict = error; done(credential); } };
  if (o.mediation) pick = say; // one that is suggested waits until it is picked
  if (!o.mediation || logins.at(-1).error) say(logins.at(-1).error);
}) };
const auth = { passkey: {
  startAuthentication: async (x) => { tokens.push(x?.options?.captchaToken); const quiet = !answers.length, error = (quiet ? suggested : answers).shift() ?? null; logins.push({ error }); return atStart(error) ? { data: null, error } : { data: { challenge_id: "ch", options }, error: null }; },
  verifyAuthentication: async () => ({ data: null, error: verdict }),
} };
$("login").hidden = false;
const login = openLogin({ sb: { auth }, friendly, tell: (words, bad) => told.push([words(), !!bad]) });
check("the button is not there until it is known that it works", $("login-passkey").hidden && !logins.length);
login.show(); await wait();
check("then it is, and the browser may suggest one for the address", !$("login-passkey").hidden && logins.length === 1 && logins[0].mediation === "conditional" && $("email").getAttribute("autocomplete") === "email webauthn", logins);
check("sending the mail comes first", $("login-send").compareDocumentPosition($("login-passkey")) & 4 && $("login-send").classList.contains("primary") && !$("login-passkey").classList.contains("primary"));
const press = async (error) => { answers.push(error); told = []; logins = []; $("login-passkey").click(); await wait(); return told.at(-1); };
for (const [name, error, text] of [
  ["cancelled, too late, or none here", denied(), /沒有用 passkey 登入.*再試一次，或用信登入.*還沒加過.*登入後到「設定 › 帳號」新增/], ["deleted", fail("webauthn_verification_failed"), /可能已經刪除。請用信登入/], ["deleted, as Auth may say it one day", fail("webauthn_credential_not_found"), /可能已經刪除/],
  ["took over 5 minutes", fail("webauthn_challenge_expired"), /等太久了/], ["asked twice", fail("webauthn_challenge_not_found"), /等太久了/], ["switched off meanwhile", fail("passkey_disabled", { status: 404 }), /現在不能用 passkey，請用信登入/],
  ["an address the passkeys are not for", browser("SecurityError"), /現在不能用 passkey/], ["no network", fail(undefined, { message: "Failed to fetch", status: 0 }), /^\(Failed to fetch\)$/],
]) { const got = await press(error); check(`${name}: said, in words of its own`, got?.[1] && text.test(got[0]) && !$("login-passkey").disabled && document.activeElement === $("login-passkey"), got); }
check("one ceremony at a time: the waiting one is let go before, and waits again after", logins.length === 2 && !logins[0].mediation && logins[1].mediation === "conditional" && !logins[1].signal.aborted, logins);
await press(null);
check("signed in: nothing more is said or asked", told.length === 1 && told[0][0] === "" && logins.length === 1, [told, logins]);
login.show(); await wait(); const last = logins.at(-1).signal; login.stop(); await wait();
check("signed in another way: nothing waits any more, nothing is said", last.aborted && told.length === 1, told);
for (const [name, error] of [["a browser that won't even wait", denied()], ["switched off since the page was opened", fail("passkey_disabled", { status: 404 })], ["no network by then, and none was picked", fail(undefined, { status: 0 })]]) {
  suggested = [error, error]; told = []; logins = []; login.show(); await wait();
  check(`${name}: no message, and not asked again and again`, !told.length && logins.length === 1, [told, logins.length]);
}
suggested = []; told = []; logins = []; login.show(); await wait(); login.picked(); pick(fail("webauthn_verification_failed")); await wait();
check("one that was suggested and picked, and is deleted: said, and the browser may suggest again", told.length === 1 && told[0][1] && /可能已經刪除/.test(told[0][0]) && logins.length === 2, told);
for (const [name, error, text] of [["the network is gone", fail(undefined, { message: "Failed to fetch", status: 0 }), /^\(Failed to fetch\)$/], ["the server is ill", fail("unexpected_failure", { status: 500, message: "ill" }), /^\(ill\)$/]]) {
  login.stop(); told = []; logins = []; login.show(); await wait();
  login.picked(); pick(error); await wait();
  check(`one that was suggested and picked, and then ${name}: said, and the browser may suggest again`, told.length === 1 && told[0][1] && text.test(told[0][0]) && logins.length === 2 && !logins[1].signal.aborted, [told, logins.length]);
}
login.stop(); told = []; logins = []; login.show(); await wait(); login.picked(); login.show(); await wait(); pick(fail("webauthn_verification_failed")); await wait();
check("the page asks again while one is on its way: its answer is still told", told.length === 1 && logins.length === 2, [told, logins.length]);
const lost = fail(undefined, { status: 0 });
for (const [name, back] of [["the address is pressed", () => $("email").dispatchEvent(new w.Event("focus"))], ["the network is back", () => w.dispatchEvent(new w.Event("online"))]]) {
  suggested = [lost]; told = []; logins = []; login.show(); await wait(); back(); await wait();
  check(`it could not wait there without a network: it does once ${name}`, logins.length === 2 && !told.length && !logins[1].signal.aborted, [logins.length, told]);
}
login.stop(); logins = []; suggests = false; login.show(); await wait();
check("a browser that suggests nothing: the button alone, no request", !$("login-passkey").hidden && !logins.length, logins);
suggests = true; login.show(); await wait(); logins = [];
const real = Date.now; Date.now = () => real() + 241000;
document.dispatchEvent(new w.Event("visibilitychange")); await wait();
check("back at the page after 4 minutes: a fresh one, before the old one ends", logins.length === 1, logins);
document.dispatchEvent(new w.Event("visibilitychange")); await wait();
check("and only one", logins.length === 1); Date.now = real;
login.stop();
// With the check for robots (human.js), as app.js gives it: what it has goes to Auth, from the button and for the suggestion.
{ const checked = openLogin({ sb: { auth }, friendly, tell: () => {}, asPerson: (run) => run("of the button"), unseen: (signal) => { waited = signal; return new Promise((ok) => { give = ok; }); } });
  let waited = null, give = null; const robots = () => fail("captcha_failed", { status: 400 });
  tokens.length = 0; logins = []; checked.show(); await wait();
  check("a check that never ends: the browser may suggest one at once all the same", tokens.length === 1 && tokens[0] === undefined && logins[0].mediation === "conditional" && !waited, [tokens, logins]);
  checked.stop(); suggested = [robots()]; tokens.length = 0; logins = []; checked.show(); await wait();
  const before = tokens.length; give?.("of the suggestion"); await wait();
  check("Auth wants the check: it waits for that, and then goes again with its token", before === 1 && tokens.length === 2 && tokens[0] === undefined && tokens[1] === "of the suggestion" && logins[1].mediation === "conditional", tokens);
  checked.stop(); suggested = [robots()]; waited = null; tokens.length = 0; checked.show(); await wait(); checked.stop();
  check("let go while it waits: it takes no token from what comes next", waited?.aborted && tokens.length === 1, tokens);
  give?.(""); await wait();
  tokens.length = 0; checked.stop(); suggests = false; answers.push(denied()); $("login-passkey").click(); await wait();
  check("so does the button", tokens.includes("of the button"), tokens);
  suggests = true; checked.stop(); }
$("login").hidden = true;

// ---- the settings ----
const DAY = 86400000, iso = (ms) => new Date(Date.now() - ms).toISOString();
let list = [], calls = [], toasts = [], asked = [], yes = true, must = false, registered = [], still = 0, updates = null;
let prf; // what the browser says of 🔒 when one is added
let refused = null; // why the next one is not added
navigator.credentials.create = async () => { if (fromBrowser(refused)) throw refused; return { ...credential, response: { clientDataJSON: bytes, attestationObject: bytes }, getClientExtensionResults: () => prf === undefined ? {} : { prf } }; };
const passkey = {
  list: async () => list instanceof Error ? { data: null, error: list } : { data: structuredClone(list), error: null },
  update: async (x) => { calls.push(["update", x]); if (updates) return { data: null, error: updates }; list.find((y) => y.id === x.passkeyId).friendly_name = x.friendlyName; return { data: {}, error: null }; },
  startRegistration: async () => { calls.push(["register"]); refused = registered.shift() ?? null; return atStart(refused) ? { data: null, error: refused } : { data: { challenge_id: "ch", options }, error: null }; },
  verifyRegistration: async () => { if (refused) return { data: null, error: refused }; const made = { id: `new${calls.length}`, friendly_name: "Passkey", created_at: iso(0) }; list.push(made); return { data: made, error: null }; },
  delete: async (x) => { calls.push(["delete", x]); if (updates) return { data: null, error: updates }; list = list.filter((y) => y.id !== x.passkeyId); return { data: null, error: null }; },
};
const sb = { rpc: async (name, args) => { calls.push([name, args]); return must instanceof Error ? { data: null, error: must } : { data: typeof must === "function" ? must() : must, error: null }; },
  auth: { passkey,
    signInWithOtp: async (x) => { calls.push(["mail", x]); await slow; return { error: typeof mailing === "function" ? mailing(x) : mailing }; } } };
let opening = null, changed = 0, keys = false, olds = null, there = null;
let slow = null, who = "ann", mailing = null, codes = [], made = [];
globalThis.beside = (url, key, o) => { made.push(o); return { auth: { verifyOtp: async (x) => { calls.push(["verify", x]); const e = codes.shift(); return e ? { data: {}, error: e } : { data: { session: { access_token: "aside", user: { id: who } } }, error: null }; } } }; };
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v === true ? "" : v);
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof w.Node ? k : String(k));
  return n;
};
const openSheet = (id) => { $(id).open = true; }, closeSheet = (id) => { $(id).open = false; $(id).dispatchEvent(new w.Event("close")); };
let mine = "ann@example.test";
const box = $("passkeys"), sheet = $("confirm-sheet"), rows = () => [...box.querySelectorAll("li")], names = () => calls.map(([n]) => n).join(" ");
$("settings-sheet").open = true; $("set-me").hidden = false;
let added = 0;
const part = openPasskeys({ sb, el, ago: (at) => `${Math.round((Date.now() - new Date(at)) / 3600e3)}h`, friendly, toast: (x) => toasts.push(x), openSheet, closeSheet, linkToken: (x) => x.startsWith("http") ? "hash" : "", email: () => mine, me: () => "ann", stillIn: () => still++, added: () => added++, opens: () => opening, changed: () => { changed++; }, hasKeys: () => keys, old: () => olds, left: (ids) => { there = ids; },
  ask: async (title, text, go) => { asked.push([title, [text].flat().join("|"), go]); return yes; } });
onLang(() => part.draw());
const go = async (f) => { calls = []; toasts = []; asked = []; fetched = []; f(); await wait(); };
const add = () => go(() => $("passkeys-add").click());
await part.load();
check("none: what it is good for, and one button", /Face ID.*不用等信/.test(box.textContent) && box.querySelectorAll("button").length === 1 && !part.any(), box.textContent);
await add();
check("added without a code when the database wants none", names() === "must_confirm register update" && calls[0][1].p_action === "passkey" && !sheet.open && rows().length === 1 && toasts.length === 1, [names(), box.textContent]);
check("one that Auth has no name for is called after this device", calls[2][1].friendlyName === "Windows · Chrome" && rows()[0].textContent.startsWith("Windows · Chrome"), calls[2]);
check("the button has the focus back", document.activeElement === $("passkeys-add") && part.any());

list = [{ id: "a", friendly_name: "iCloud Keychain", created_at: iso(40 * DAY), last_used_at: iso(7200e3) }, { id: "b", friendly_name: "<b>x</b>", created_at: iso(DAY) }, { id: "c", created_at: iso(500 * DAY), last_used_at: iso(DAY) }];
await part.load();
check("the newest first", rows().map((r) => r.dataset.id).join("") === "bac", rows().map((r) => r.dataset.id));
check("a new one is marked, with the time of day", /新加入/.test(rows()[0].textContent) && /\d+月\d+日 .*\d+:\d\d加入 · 還沒用過/.test(rows()[0].textContent), rows()[0].textContent);
check("an older one: the day, and when it was used", !/新加入|:\d\d加入/.test(rows()[1].textContent) && /\d+月\d+日加入 · 最近使用：2h/.test(rows()[1].textContent), rows()[1].textContent);
check("one of another year names it", new RegExp(`${new Date(Date.now() - 500 * DAY).getFullYear()}年`).test(rows()[2].textContent) && rows()[2].textContent.startsWith("Passkey"), rows()[2].textContent);
check("a name is text", !box.querySelector("li b") && rows()[0].textContent.startsWith("<b>x</b>"));
check("it is written there that signing out leaves them, and what to do when a device is lost", /登出裝置不會刪掉 passkey。裝置弄丟了.*刪掉/.test(box.textContent), box.textContent);
check("each button says for which", rows()[1].querySelector(".danger").getAttribute("aria-label") === "刪除 iCloud Keychain" && rows()[1].querySelector(".rename").getAttribute("aria-label") === "改名 iCloud Keychain");

// ---- a code first ----
must = true; await add();
check("long after the mail: a code first, and nothing is asked of the device or sent yet", sheet.open && names() === "must_confirm" && $("confirm-field").hidden && $("confirm-text").textContent.includes("ann@example.test"), [names(), $("confirm-text").textContent]);
const submit = () => go(() => $("confirm-form").dispatchEvent(new w.Event("submit", { cancelable: true })));
mailing = fail("over_email_send_rate_limit", { message: "rate" }); await submit();
check("the mail did not go: said, and it can be sent again", $("confirm-msg").textContent === "沒寄出去：(rate)" && $("confirm-field").hidden && !$("confirm-go").disabled, $("confirm-msg").textContent);
// Auth wants to know that a person is here (human.js): the check is loaded then, and the mail goes again with its token.
const checkFrame = () => $("confirm-check").querySelector("iframe");
check("nothing of the check for robots is loaded until Auth asks for it", !document.querySelector("iframe"));
mailing = (x) => x.options.captchaToken === "a person" ? null : fail("captcha_failed"); await submit(); await wait(50);
check("Auth asks: it is loaded, and nothing is said yet", names() === "mail" && !calls[0][1].options.captchaToken && !!checkFrame() && $("confirm-field").hidden && !$("confirm-msg").textContent, [names(), $("confirm-msg").textContent]);
calls = []; w.dispatchEvent(new w.MessageEvent("message", { origin: "https://botdle.com", source: checkFrame()?.contentWindow, data: { botdle: "human-check", state: "token", token: "a person" } })); await wait();
check("the mail goes with the token, and the check is gone", names() === "mail" && calls[0][1].options.captchaToken === "a person" && !document.querySelector("iframe"), calls); mailing = null;
check("the mail goes to who is signed in, and makes no account", names() === "mail" && calls[0][1].email === "ann@example.test" && calls[0][1].options.shouldCreateUser === false && !$("confirm-field").hidden && document.activeElement === $("confirm-digits"), calls);
check("another mail only after a minute", $("confirm-again").disabled && /秒後/.test($("confirm-again").textContent), $("confirm-again").textContent);
$("confirm-digits").value = "12"; await submit();
check("not six digits: said here, not asked", !calls.length && /6 位數/.test($("confirm-msg").textContent), $("confirm-msg").textContent);
codes = [fail("otp_expired", { message: "Token has expired or is invalid" })]; $("confirm-digits").value = "111111"; await submit();
check("a wrong one: said, the window stays", /驗證碼不對/.test($("confirm-msg").textContent) && sheet.open && names() === "verify must_confirm" && $("confirm-digits").value === "", [names(), $("confirm-msg").textContent]);
$("confirm-digits").value = "１２３ 456"; await submit();
check("the right one, however it is typed: it goes on by itself", names() === "verify register update" && calls[0][1].token === "123456" && !sheet.open && rows().length === 4, names());
check("its sign-in is kept nowhere", made.at(-1).auth.persistSession === false && made.at(-1).auth.autoRefreshToken === false, made.at(-1));
check("and has ended, that one alone", fetched.length === 1 && /logout\?scope=local$/.test(fetched[0][0]) && fetched[0][1].headers.Authorization === "Bearer aside", fetched);
await add(); await go(() => $("confirm-no").click());
check("closed: nothing is added, nothing is complained about", !names() && !$("passkeys-msg").textContent && !$("passkeys-add").disabled && document.activeElement === $("passkeys-add"), $("passkeys-msg").textContent);
await add(); await submit(); must = () => false; codes = [fail("otp_expired")]; $("confirm-digits").value = "111111"; await submit();
check("the button in the mail was pressed instead: that counts too", /^verify must_confirm register/.test(names()) && !sheet.open, names());
must = true; await add(); await submit(); $("confirm-digits").value = "https://x/#token_hash=hash"; registered = [denied()]; await submit();
check("a link instead of the code", calls[0][1].token_hash === "hash" && !calls[0][1].token, calls[0]);
check("then cancelled at the device: said", /再按一次/.test($("passkeys-msg").textContent) && !fetched.length, [$("passkeys-msg").textContent, fetched]);
await add();
check("again: no second code", names() === "register update" && fetched.length === 1, names());
// The window closed while a code is on its way, or before it was typed.
await go(() => w.dispatchEvent(new w.Event("pagehide"))); must = true;
await add(); await submit(); await go(() => $("confirm-no").click()); await add();
check("closed after the mail, and opened again: the field for that code, no second mail", names() === "must_confirm" && sheet.open && !$("confirm-field").hidden && document.activeElement === $("confirm-digits") && $("confirm-again").disabled, [names(), $("confirm-field").hidden]);
await go(() => $("confirm-no").click()); Date.now = () => real() + 601000; await add();
check("10 minutes later it starts with a mail again", $("confirm-field").hidden && !$("confirm-go").disabled);
Date.now = real; await go(() => $("confirm-no").click()); mine = "ben@example.test"; await add();
check("and for another address too", $("confirm-field").hidden && $("confirm-text").textContent.includes("ben@"));
let sentNow; slow = new Promise((ok) => { sentNow = ok; }); await submit(); await go(() => $("confirm-no").click()); await add();
check("closed while it is being sent, and opened again: it waits for that one", !names().includes("mail") && $("confirm-go").disabled && $("confirm-field").hidden, names());
await go(() => $("confirm-no").click()); await go(sentNow); slow = null;
check("nothing opens or takes the focus when it has gone", !sheet.open && document.activeElement === $("passkeys-add"), document.activeElement?.id);
await add(); check("and the next one has the field", !$("confirm-field").hidden && !names().includes("mail"), names());
who = "somebody else"; $("confirm-digits").value = "https://x/#token_hash=hash"; await submit();
check("a link for another account: said at once, nothing is added", $("confirm-msg").textContent.includes("另一個帳號") && $("confirm-msg").textContent.includes("ben@") && names() === "verify" && sheet.open && !$("confirm-go").disabled, [names(), $("confirm-msg").textContent]);
check("and that sign-in has ended", fetched.length === 1 && /logout\?scope=local$/.test(fetched[0][0]) && fetched[0][1].headers.Authorization === "Bearer aside", fetched);
who = "ann"; $("confirm-digits").value = "123456"; await submit();
check("the right code after that goes on", names() === "verify register update" && !sheet.open, names());
mine = "ann@example.test";
let n = 0; must = () => n++ > 0; registered = [fail("unexpected_failure", { status: 500, message: "Database error creating passkey" })]; await add();
check("the 10 minutes ended at the device: the code is asked for then", names() === "must_confirm register must_confirm" && sheet.open, names());
await submit(); $("confirm-digits").value = "123456"; await submit();
check("and it goes on", names() === "verify register update" && !$("passkeys-msg").textContent, names());
must = new Error("could not find the function"); await add();
check("a database that can't be asked: tried, the trigger decides", names() === "must_confirm register update", names());

// ---- why not ----
must = false;
for (const [name, error, text] of [["cancelled or too late", denied(), /取消了或等太久.*再按一次/], ["this device has one", browser("InvalidStateError"), /已經加過/], ["as Auth says it", fail("webauthn_credential_exists", { status: 422 }), /已經加過/],
  ["as many as there may be", fail("too_many_passkeys", { status: 422 }), /到上限了。先刪掉/], ["no screen lock", browser("ConstraintError"), /螢幕鎖/], ["over 5 minutes", fail("webauthn_challenge_expired"), /等太久了/],
  ["what came could not be read", fail("webauthn_verification_failed"), /請再試一次/], ["no network", fail(undefined, { message: "Failed to fetch", status: 0 }), /^\(Failed to fetch\)$/], ["the database is ill", fail("unexpected_failure", { status: 500, message: "ill" }), /^\(ill\)$/]]) {
  registered = [error]; const had = rows().length; await add();
  check(`${name}: said`, text.test($("passkeys-msg").textContent) && rows().length === had && !$("passkeys-add").disabled, $("passkeys-msg").textContent);
}
registered = [fail("session_not_found", { status: 403 })]; still = 0; await add();
check("signed out from elsewhere: the page looks", still === 1);
setLang("en"); registered = [denied()]; await add();
check("in English too", /cancelled or took too long/.test($("passkeys-msg").textContent) && /Add a passkey/.test(box.textContent), $("passkeys-msg").textContent);
setLang("zh-Hant");

// ---- the line above the messages, for an account that has none ----
const tip = $("passkey-tip"), offer = async (may = true) => { tip.hidden = true; await part.offer(() => may); return !tip.hidden; }, before = list;
list = []; must = false;
check("no passkey yet, and one press would add it: offered", await offer());
check("not where a code would be asked for first, nor where the database can't be asked, nor when something else came first", (must = true, !await offer()) && (must = new Error("ill"), !await offer()) && (must = false, !await offer(false)));
list = before; check("not to someone who has one", !await offer());
list = new Error("ill"); check("nor when it can't be told", !await offer());
list = []; await offer(); registered = [denied()]; added = 0; await go(() => $("passkey-tip-go").click());
check("cancelled: said there, and it can be pressed again", /再按一次/.test($("passkey-tip-msg").textContent) && !$("passkeys-msg").textContent && !tip.hidden && !$("passkey-tip-go").disabled && !added, $("passkey-tip-msg").textContent);
await go(() => $("passkey-tip-go").click());
check("added: the page is told, once, and the old reason is gone", added === 1 && !$("passkey-tip-msg").textContent && names().startsWith("must_confirm register"), [added, names()]);
list = before; await part.load(); tip.hidden = true;

// ---- renaming and deleting ----
const row = (id) => box.querySelector(`[data-id="${id}"]`), type = async (id, name) => { row(id).querySelector(".rename").click(); const i = row(id).querySelector("input"); i.value = name; i.dispatchEvent(new w.Event("input")); return i; };
let field = await type("a", "工作筆電"); setLang("en"); setLang("zh-Hant");
check("what is typed stays when the list is drawn again", row("a").querySelector("input").value === "工作筆電");
await go(() => row("a").querySelector("form").dispatchEvent(new w.Event("submit", { cancelable: true })));
check("renamed", calls[0][1].passkeyId === "a" && calls[0][1].friendlyName === "工作筆電" && row("a").textContent.startsWith("工作筆電") && document.activeElement === row("a").querySelector(".rename"), calls);
field = await type("a", "  "); await go(() => row("a").querySelector("form").dispatchEvent(new w.Event("submit", { cancelable: true })));
check("an empty name changes nothing", !calls.length && row("a").textContent.startsWith("工作筆電"));
yes = false; await go(() => row("a").querySelector(".danger").click());
check("asked before deleting, by its name; no leaves it", asked.length === 1 && asked[0][0] === "刪除「工作筆電」？" && /用信登入照常可以/.test(asked[0][1]) && !calls.length && row("a") && document.activeElement === row("a").querySelector(".danger"), asked);
yes = true; updates = fail(undefined, { message: "Failed to fetch", status: 0 }); await go(() => row("a").querySelector(".danger").click());
check("could not be deleted: said, it stays", toasts[0] === "沒有刪掉：(Failed to fetch)" && row("a"), toasts);
updates = fail("validation_failed", { status: 404 }); list = list.filter((x) => x.id !== "a"); await go(() => row("a").querySelector(".danger").click());
check("gone already, as from another device: said, and the list is right", /已經不在了/.test(toasts[0]) && !row("a"), toasts);
updates = null; await go(() => row("b").querySelector(".danger").click());
check("deleted", names() === "delete" && !row("b") && toasts[0].includes("刪掉了"), names());
// ---- which of them open 🔒 channels ----
list = [{ id: "a", friendly_name: "Mac", created_at: iso(DAY) }, { id: "b", friendly_name: "iPhone", created_at: iso(2 * DAY) }];
await part.load(); changed = 0;
check("an account that has no 🔒: not a word of it", !box.textContent.includes("🔒"), box.textContent);
opening = new Set(["b"]); part.draw();
check("one that opens 🔒 channels too says so, the others don't", /也能打開 🔒 頻道/.test(row("b").textContent) && !row("a").textContent.includes("🔒"), box.textContent);
setLang("en"); check("in English too", /Also opens 🔒 channels/.test(row("b").textContent), row("b").textContent); setLang("zh-Hant");
await go(() => row("a").querySelector(".danger").click());
check("one that doesn't is deleted as before", !asked[0][1].includes("🔒") && !changed && !row("a"), asked);
yes = false; await go(() => row("b").querySelector(".danger").click());
check("before deleting one that does: what goes with it, and that the recovery code stays", /也不能再打開 🔒 頻道。救援碼照常可以用/.test(asked[0][1]) && !changed, asked);
yes = true; updates = fail(undefined, { message: "Failed to fetch", status: 0 }); await go(() => row("b").querySelector(".danger").click());
check("it could not be deleted: nothing has changed", !changed && row("b")); updates = null;
await go(() => row("b").querySelector(".danger").click());
check("deleted: the 🔒 window hears of it", changed === 1 && !row("b"), changed);
opening = null;

// ---- whether the one that was added opens them ----
must = false; const about = () => $("passkeys-note")?.textContent ?? "";
const YES = /^還差一步：到「🔒 頻道的鑰匙」選這支 passkey，再輸入一次救援碼。$/, NO = /在這個瀏覽器打不開 🔒 頻道，登入不受影響。再加一支.*Google 密碼管理工具或 Apple 的「密碼」，通常就可以/, UNSURE = /能不能打開 🔒 頻道，到「🔒 頻道的鑰匙」試一次就知道/;
const FEW = [{ id: "a", friendly_name: "Mac", created_at: iso(DAY) }];
for (const [name, says, has, text] of [["no keys for 🔒, whatever the browser says", { enabled: false }, false, null], ["the browser says it can, no keys for 🔒", { enabled: true }, false, null], ["the browser says it can't", { enabled: false }, true, NO], ["the browser says nothing", undefined, true, UNSURE], ["the browser says it can", { enabled: true }, true, YES]]) {
  list = structuredClone(FEW); keys = has; prf = says; await part.load(); await add();
  if (!text) check(`added, ${name}: as always, not a word of it`, rows().length === 2 && toasts.join() === "加好了，下次可以用這支 passkey 登入" && !about() && !box.textContent.includes("🔒"), [toasts, box.textContent]);
  else {
    check(`added, ${name}: the short message says only that it was added`, toasts.join() === "加好了，下次可以用這支 passkey 登入", toasts);
    check(`added, ${name}: it stays under the list, also when that is read again`, (await part.load(), text.test(about())) && $("passkeys-note").previousElementSibling.classList.contains("help") && !/error/.test($("passkeys-note").className), box.textContent);
  }
  if (says === undefined) check("... and never that it can't", !/打不開|不支援/.test(about()), about());
}
prf = { enabled: false }; await add(); const saidNo = NO.test(about()); setLang("en");
check("in English too", saidNo && /can't open 🔒 channels in this browser, but still signs you in.*Google Password Manager or Apple's Passwords/.test(about()), about()); setLang("zh-Hant");
prf = { enabled: true }; await add(); check("the next one can: other words instead", YES.test(about()), about());
prf = undefined; await add(); const newest = list.at(-1).id, unsure = UNSURE.test(about()); opening = new Set([newest]); part.draw();
check("it was let open them: nothing is left to try", unsure && !about(), about()); opening = null; prf = { enabled: true }; await add(); const oneLeft = YES.test(about()); opening = new Set([list.at(-1).id]); part.draw(); check("one that can: the step left is gone once it opens them", oneLeft && !about(), about()); prf = undefined; opening = null; part.draw();
await go(() => row(newest).querySelector(".danger").click()); check("it was deleted: nothing is said of it", !row(newest) && !about(), about());
list = []; await offer(); prf = { enabled: false }; await go(() => $("passkey-tip-go").click());
check("added by the line above the messages: it stands under the list too", toasts.join() === "加好了，下次可以用這支 passkey 登入" && NO.test(about()), toasts); tip.hidden = true; prf = undefined; keys = false;

// ---- adding from elsewhere: it doesn't wait for the list ----
{ list = structuredClone(FEW); const was = passkey.list; let come; passkey.list = () => new Promise((ok) => { come = () => ok({ data: structuredClone(list), error: null }); });
  registered = [denied()]; await go(() => { part.load(); part.add(); });
  check("the list is still on its way: the browser is asked at once", names() === "must_confirm register", names());
  come(); await wait(); check("... cancelled meanwhile: said under the list when it is there", rows().length === 1 && /再按一次/.test($("passkeys-msg").textContent), $("passkeys-msg")?.textContent);
  passkey.list = was; list = new Error("ill"); registered = [denied()]; await go(() => { part.load(); part.add(); });
  check("the list can't be read: said below", /再按一次/.test(toasts[0]), toasts); }

// ---- those that carry the keys from before ----
list = [...structuredClone(FEW), { id: "b", friendly_name: "iPhone", created_at: iso(2 * DAY) }]; olds = new Set(["b", "gone"]); await part.load();
check("one that carries the old keys says so, and what to do; the others don't", /還帶著舊的鑰匙，請刪掉再加一支/.test(row("b").textContent) && !/舊的/.test(row("a").textContent), box.textContent);
check("... and it is told which there still are", there?.join() === "a,b", there);
opening = new Set(["b"]); part.draw(); check("set up again: both are said", /也能打開/.test(row("b").textContent) && /還帶著舊的鑰匙/.test(row("b").textContent), row("b").textContent); opening = null;
setLang("en"); check("in English too", /Still carries your old keys\. Delete it and add a new one/.test(row("b").textContent), row("b").textContent); setLang("zh-Hant");
there = null; list = new Error("ill"); await part.load(); check("a list that can't be read says nothing of which there are", there === null, there); olds = null;

list = new Error("ill"); await part.load();
check("can't be read: said, with a button to try again", /讀不到 passkey：\(ill\)/.test(box.textContent) && box.querySelectorAll("button").length === 1 && !part.any(), box.textContent);
list = []; await go(() => box.querySelector("button").click());
check("which does", $("passkeys-add") && !rows().length);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
