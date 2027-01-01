// The keys for 🔒 channels: web/secret.js and web/e2e/vault.js, with the real encryption, a mocked
// Supabase client and a store in memory (tests/e2e/browser_proof.py has the real IndexedDB).
//   cd web/tests && npm install jsdom@25 && node e2e-keys.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { signsOut } from "./signs-out.mjs";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-keys-"));
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 80; i++) { const v = f(); if (v) return v; await wait(25); } return null; };
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };

// --- a page, with the files as they are except the store
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "secret.js", "secret-rooms.js", "secret-share.js", "devices.js", "passkeys.js", "config.js", "locales", "e2e", "vendor/hpke-1.1.10"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "supabase.js"), "export const createClient = () => ({ auth: {} });");
globalThis.PublicKeyCredential = w.PublicKeyCredential = { isConditionalMediationAvailable: async () => false };
const kept = globalThis.__kept = { keys: new Map(), left: new Map(), fails: false };
fs.writeFileSync(path.join(tmp, "e2e/store.js"), `const k = globalThis.__kept;
export const loadIdentity = async (u) => k.keys.get(u) ?? null;
export const saveIdentity = async (i) => { k.keys.set(i.contact.id, i); };
export class StaleError extends Error {}
export const loadChannels = async () => new Map();
export const loadRemembered = async () => null;
export const identityOwners = async () => [...k.keys.keys()];
export const signOut = async (u, what) => { if (k.fails) throw new Error("the disk is full"); k.left.set(u, what); k.keys.delete(u); };`);

// --- the server
const ME = "11111111-1111-4111-8111-111111111111", session = { access_token: "jwt", user: { id: ME, email: "me@example.com" } };
const db = { allowed: true, asks: 0, access: null, identities: [], backups: [], sent: [], lose: false, passkeys: [], copies: [] };
const T = { channels: [{ id: "ch1", name: "general", workspace_id: "ws1", hop_limit: 10, e2e: null }], workspace_members: [{ workspace_id: "ws1", user_id: ME, role: "owner", display_name: "weiting" }] };
function from(t) {
  let rows = t === "e2e_identities" ? db.identities.filter((i) => !i.retired_at) : t === "e2e_backups" ? db.backups.toReversed() : t === "e2e_passkey_backups" ? db.copies : T[t] ?? [];
  const q = { then: (ok, no) => t === "e2e_states" && db.down ? Promise.resolve({ data: null, error: { message: "Failed to fetch" } }).then(ok, no) : t === "e2e_identities" && db.reading ? db.reading.then(() => ({ data: structuredClone(rows), error: null })).then(ok, no) : t === "messages" && db.failing ? db.failing.then(ok, no) : Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no) };
  for (const m of ["select", "order", "limit", "gte", "gt", "lte", "in", "is"]) q[m] = () => q;
  q.eq = (k, v) => { if (k === "identity_id") rows = rows.filter((r) => r.identity_id === v); return q; };
  return q;
}
async function rpc(name, a) {
  if (name === "e2e_access") { db.asks++; if (db.mute) return { data: null, error: { message: "Failed to fetch" } }; const data = db.access ?? { open: db.allowed, keys: db.allowed, plan: "Pro" }; await db.asking; return { data, error: null }; }
  if (name === "my_sign_ins") return { data: { devices: [{ id: "s2", user_agent: null, signed_in_at: new Date().toISOString(), last_used_at: new Date().toISOString(), current: false }], assistants: [] }, error: null };
  if (name === "sign_out_device") db.ended = true;
  if (name !== "e2e_set_identity") return { data: [], error: null };
  db.sent.push(a); await db.saving;
  if (db.full) return { data: null, error: { message: "Failed to fetch" } };
  const now = db.identities.find((i) => !i.retired_at);
  if ((now?.id ?? null) !== a.p_replaces) return { data: null, error: { message: "e2e_identity_changed: other keys" } };
  if (now) { now.retired_at = "now"; db.copies = []; }
  const id = `i${db.identities.length + 1}`;
  db.identities.push({ id, enc: a.p_enc, sig: a.p_sig, created_at: new Date().toISOString() });
  db.backups.push({ identity_id: id, backup: a.p_backup });
  return db.lose ? { data: null, error: { message: "Failed to fetch" } } : { data: id, error: null };
}
let authCb, signOuts = 0, leaving;
globalThis.indexedDB = { databases: async () => [{ name: "botdle-e2e" }] };
const passkey = { list: async () => (await db.listing, db.passkeys) ? { data: structuredClone(db.passkeys), error: null } : { data: null, error: { message: "Failed to fetch" } } };
globalThis.__mock = { createClient: () => ({ from, rpc, removeChannel: () => {}, realtime: { setAuth: async () => {} },
  auth: { passkey, onAuthStateChange: (cb) => { authCb = cb; }, ...signsOut(async () => { signOuts++; await leaving; if (db.stays) return { error: { message: "Failed to fetch", status: 500 } }; authCb("SIGNED_OUT", null); return { error: null }; }) },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; } }) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ passkeys_enabled: true, workspace: { id: "ws1", name: "W", owner_id: ME } }) });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})("));
await import(path.join(tmp, "app.mjs"));
const d = w.document, $ = (id) => d.getElementById(id);
const press = (text, box = $("e2e-body")) => { const b = [...box.querySelectorAll("button")].find((x) => x.textContent.includes(text)); b?.click(); return !!b; };
const ready = () => until(() => !$("e2e-body").querySelector(".wide:disabled")); // the last page's buttons can be pressed after a moment
const enter = async (text) => { const f = $("e2e-body").querySelector("form"); f.querySelector("input").value = text; f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await until(() => !$("e2e-body").querySelector("form button[disabled]")); await wait(); };
const said = () => $("e2e-body").querySelector(".error")?.textContent ?? "";
const signIn = async () => { authCb("SIGNED_IN", session); authCb("INITIAL_SESSION", structuredClone(session)); // as supabase-js does
  await until(() => !$("app").hidden); await wait(150); };

// The question before a device is signed out has a line about new keys, where the account has some.
const asksKeys = async () => {
  $("set-open").click(); const b = await until(() => $("devices").querySelector("li button[aria-label]")); b?.click(); await wait();
  const line = $("ask-text").querySelector("button"); if (!line) $("ask-no").click();
  await wait(); return !b ? "no list" : line;
};

// --- nobody else sees any of it
db.allowed = false;
authCb("INITIAL_SESSION", null); await signIn();
check("an account that may have no keys gets nothing of them", !$("me-e2e") && !$("e2e-sheet"));
authCb("SIGNED_OUT", null); await wait();
db.allowed = true;
// The first messages can't be read, and by then the keys are there already.
let fail; db.failing = new Promise((ok) => { fail = () => ok({ data: null, error: { message: "Failed to fetch" } }); });
authCb("SIGNED_IN", session); authCb("INITIAL_SESSION", structuredClone(session));
await until(() => $("me-e2e")); const early = !!$("me-e2e"); fail();
const retry = await until(() => $("loading").querySelector("button")); db.failing = null; retry?.click();
await until(() => !$("app").hidden && $("loading").hidden); await wait(300);
check("loading again after an error leaves one place for the keys, not two", early && retry && d.querySelectorAll("#me-e2e").length === 1 && d.querySelectorAll("#e2e-sheet").length === 1, `${early} ${!!retry} ${d.querySelectorAll("#me-e2e").length} ${d.querySelectorAll("#e2e-sheet").length}`);
check("one that is finds it in the account window, before signing out", $("me-e2e")?.previousElementSibling?.id === "me-account" && $("me-e2e").textContent.includes("還沒有鑰匙"), $("me-e2e")?.textContent);
check("signing out a device: nothing about keys for who has made none", await asksKeys() === null);

// --- setting up
press("開始設定", $("me-e2e"));
const first = $("e2e-body").textContent;
check("first it says what 🔒 protects and what it doesn't", $("e2e-sheet").open && ["保護什麼", "保護不了什麼", "頻道名稱", "換掉這個網頁", "AI 公司"].every((x) => first.includes(x)), first);
const away = $("e2e-body").querySelector("details");
check("... the lists are put away; that a bot passes on what it reads, and that no expert has looked, is in sight, once", !away.open && away.querySelectorAll("li").length === 6 && ["AI 公司", "加密方式還沒請外部專家審查。"].every((x) => first.split(x).length === 2 && !away.textContent.includes(x)), first);
press("產生我的救援碼"); await until(() => $("e2e-body").querySelector(".e2e-code"));
const code = $("e2e-body").querySelector(".e2e-code code").textContent;
check("the code is shown in groups of four, with what happens when it is lost", /^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/.test(code) && $("e2e-body").textContent.includes("沒有人能幫你找回來") && $("e2e-body").textContent.includes("不會傳訊息或寄信"), code);
check("nothing is sent or stored before it was typed again", !db.sent.length && !kept.keys.size);
await enter("ABCD");
check("a code that is too short says so", said().includes("32 個"), said());
await enter("AAAA-".repeat(8));
check("another code doesn't pass, and the box is not emptied of a typing mistake", said().includes("打不開") && !db.sent.length && $("e2e-body").querySelector("input").value !== "", said());
await enter(code.toLowerCase().replaceAll("-", " "));
check("the right one does, also in small letters with spaces", db.sent.length === 1 && kept.keys.size === 1 && $("me-e2e").textContent.includes("可以讀"), `${said()} ${$("me-e2e").textContent}`);
const bare = code.replaceAll("-", ""), sent = JSON.stringify(db.sent);
check("neither the code nor a private key went to the server", !sent.includes(bare) && !sent.includes(code) && !/"d":/.test(sent));
check("the code is nowhere on the page any more", !d.documentElement.outerHTML.includes(bare) && !d.documentElement.outerHTML.includes(code.slice(0, 14)));
check("no private key can be read out of what is kept", !kept.keys.get(ME).encPrivate.extractable && !kept.keys.get(ME).sigPrivate.extractable);
check("done: the window is closed, and it says so", !$("e2e-sheet").open && !$("e2e-body").childElementCount && $("toast").textContent.includes("鑰匙做好了"), $("e2e-body").textContent);
press("查看鑰匙", $("me-e2e"));
await until(() => /^\d{5}( \d{5}){5}$/.test($("e2e-body").querySelector(".e2e-number")?.textContent));
const number = $("e2e-body").querySelector(".e2e-number").textContent;
check("the safety number to compare is there", /^\d{5}( \d{5}){5}$/.test(number), number);
const folds = [...$("e2e-body").querySelectorAll("details")], [aNumber, facts] = folds;
check("the page of the keys: first that nothing is left to do", $("e2e-body").firstElementChild.textContent === "這台裝置可以讀 🔒 頻道，不用再做什麼。");
check("the number is put away, with when it is needed", folds.length === 2 && !aNumber.open && !!aNumber.querySelector(".e2e-number") && aNumber.querySelector("summary").textContent.includes("平常不用管") && !aNumber.querySelector("summary .e2e-number"));
check("what 🔒 protects is put away too, all of it", !facts.open && facts.querySelectorAll("li").length === 7 && !$("e2e-body").querySelector(".e2e-facts"));
check("... with what nobody outside has reviewed, once", facts.textContent.split("加密方式還沒請外部專家審查。").length === 2 && $("e2e-body").textContent.split("外部專家").length === 2, facts.textContent);
const [checkIt, renewIt] = ["確認救援碼對不對", "換一組新的鑰匙"].map((x) => [...$("e2e-body").querySelectorAll("button")].find((b) => b.textContent === x));
check("new keys: last, apart from the check of the code, and no button like it", checkIt.className === "small-btn" && renewIt.className === "link-btn" && checkIt.parentElement !== renewIt.parentElement && $("e2e-body").lastElementChild.contains(renewIt) && $("e2e-body").lastElementChild.textContent.includes("救援碼不見或裝置遺失時才需要"));

// --- is what I saved the right one?
press("確認救援碼對不對"); await enter("B".repeat(32));
check("trying a wrong code", said().includes("打不開"), said());
await enter(code);
check("and the right one: nothing changes", $("toast").textContent.includes("可以用") && db.sent.length === 1 && db.backups.length === 1, $("toast").textContent);

const line = await asksKeys(); line?.click?.(); await wait();
check("signing out a device: with keys a line that opens the page for new ones, and signs nothing out", line?.textContent === "裝置弄丟了？也換一組 🔒 鑰匙" && !$("ask").open && $("e2e-sheet").open && $("e2e-body").textContent.includes("永遠讀不到") && !db.ended && db.sent.length === 1, $("e2e-body").textContent);
$("e2e-sheet").querySelector(".sheet-close").click(); $("settings-sheet").close();

// --- signing out takes the keys away first
$("signout").click(); await wait();
check("signing out asks, with what is needed next time", $("ask").open && $("ask-text").textContent.includes("救援碼"));
$("ask-no").click(); await wait();
check("no: still signed in, keys still here", !signOuts && kept.keys.size === 1 && !$("app").hidden);
$("me").click(); $("signout").click(); await wait();
check("signing out from the account menu asks the same, with the menu closed", $("ask").open && $("ask-text").textContent.includes("救援碼") && $("account-menu")?.hidden, $("ask-text").textContent);
$("ask-no").click(); await wait();
check("and no there: still signed in, keys still here", !signOuts && kept.keys.size === 1 && !$("app").hidden && !$("signout").disabled);
kept.fails = true; $("signout").click(); await wait(); $("ask-yes").click(); await wait(150);
check("when the keys can't be deleted it says so, and doesn't sign out", !signOuts && $("toast").textContent.includes("還沒登出"), $("toast").textContent);
kept.fails = false; let go; leaving = new Promise((r) => { go = r; });
$("me").click(); $("signout").click(); await wait(); $("ask-yes").click(); await until(() => signOuts);
check("from the account menu, which made room for the question: it still says that it is signing out", !$("toast").hidden && $("toast").textContent === "登出中…", $("toast").textContent);
go(); await until(() => $("app").hidden);
check("and no longer once it has", $("toast").hidden, $("toast").textContent);
check("yes: the keys go, the record of the channels stays, then signed out", signOuts === 1 && !kept.keys.size && Array.isArray(kept.left.get(ME)?.channels) && !!kept.left.get(ME).state?.s && !$("me-e2e") && !$("e2e-sheet"));

// --- another device: only the code opens them
await signIn(); await until(() => $("me-e2e"));
check("signed in without the keys", $("me-e2e").textContent.includes("你設定過 🔒 頻道了") && !$("me-e2e").querySelector("small").textContent.includes("鑰匙"), $("me-e2e").textContent);
(await asksKeys())?.click?.(); await wait();
check("signing out a device: the line is there too, the account has keys", $("e2e-body").textContent.includes("永遠讀不到"));
$("e2e-sheet").querySelector(".sheet-close").click();
press("輸入救援碼", $("me-e2e")); await enter("C".repeat(32));
check("a wrong code opens nothing", said().includes("打不開") && !kept.keys.size, said());
const real = db.backups[0].backup; db.backups.push({ identity_id: "i1", backup: { ...real, ct: `${real.ct.slice(0, -4)}AAAA` } });
await enter(code);
check("the right one does, also when a newer backup is broken", kept.keys.size === 1 && $("me-e2e").textContent.includes("可以讀"), said());
check("opened: the window is closed, and it says so", !$("e2e-sheet").open && $("toast").textContent === "打開了，這台裝置可以讀 🔒 頻道", $("toast").textContent);
press("查看鑰匙", $("me-e2e")); await until(() => $("e2e-body").querySelector(".e2e-number")?.textContent.length > 20);
check("the same person as before: the same safety number", $("e2e-body").querySelector(".e2e-number").textContent === number);

// --- new keys, and an answer that got lost
press("換一組新的鑰匙");
check("new keys: it says what is lost first", $("e2e-body").textContent.includes("永遠讀不到") && db.sent.length === 1);
press("我知道"); await until(() => $("e2e-body").querySelector(".e2e-code"));
const code2 = $("e2e-body").querySelector(".e2e-code code").textContent;
$("e2e-sheet").querySelector(".sheet-close").click(); press("查看鑰匙", $("me-e2e")); press("換一組新的鑰匙"); press("我知道"); await until(() => $("e2e-body").querySelector(".e2e-code"));
const code3 = $("e2e-body").querySelector(".e2e-code code").textContent;
check("closing half way throws that code away", code2 !== code3 && !$("e2e-body").textContent.includes(code2) && db.sent.length === 1);
db.lose = true; await enter(code3); db.lose = false;
check("made although the answer was lost", db.identities.length === 2 && db.sent[1].p_replaces === "i1" && kept.keys.get(ME).contact.enc === db.identities[1].enc, said());

// --- changed elsewhere, perhaps by someone else
db.identities[1].retired_at = "now"; db.identities.push({ id: "i3", enc: "x", sig: "y" });
authCb("SIGNED_OUT", null); await wait(150);
check("signed out by the server: the keys stay, and the login page offers to delete them", kept.keys.size === 1 && !!$("left-keys"), $("login-card").textContent.slice(-80));
await signIn(); await until(() => $("me-e2e"));
(await asksKeys())?.click?.(); await wait();
check("signing out a device: and when they were changed elsewhere", $("e2e-body").textContent.includes("永遠讀不到"));
$("e2e-sheet").querySelector(".sheet-close").click();
press("查看怎麼處理", $("me-e2e"));
check("keys that were changed elsewhere: it warns, and keeps the old ones", $("e2e-body").textContent.includes("有人登入過你的帳號") && kept.keys.size === 1, $("me-e2e").textContent);
authCb("SIGNED_OUT", null); await until(() => $("left-keys"));
press("刪掉鑰匙", $("left-keys")); await wait(); $("ask-yes").click(); await wait(150);
check("deleting them from the login page", !kept.keys.size && !$("left-keys"));

// --- someone else signs in, who may have none: nothing of the last person's keys may be there for them
const NEXT = { access_token: "jwt2", user: { id: "22222222-2222-4222-8222-222222222222", email: "next@example.com" } };
T.workspace_members.push({ workspace_id: "ws1", user_id: NEXT.user.id, role: "member", display_name: "next" });
const next = async () => {
  authCb("SIGNED_OUT", null); await wait(); db.allowed = false;
  authCb("SIGNED_IN", NEXT); authCb("INITIAL_SESSION", structuredClone(NEXT));
  await until(() => !$("app").hidden); await wait(150);
};
const theirs = () => [...d.querySelectorAll("#me-e2e, #e2e-sheet")].map((n) => n.id).join(" ");
db.allowed = true; await signIn(); await until(() => $("me-e2e"));
const had = theirs(); await next();
check("the next person finds nothing of the last one's keys", had === "me-e2e e2e-sheet" && !theirs(), `${had} / ${theirs()}`);
// The last person left while their keys were still loading, and that ends only now.
for (const [what, at] of [["the server's yes", "asking"], ["their keys", "reading"]]) {
  authCb("SIGNED_OUT", null); await wait();
  let go; db[at] = new Promise((ok) => { go = ok; }); db.allowed = true;
  authCb("SIGNED_IN", session); authCb("INITIAL_SESSION", structuredClone(session));
  await until(() => !$("app").hidden); await wait(150);
  const held = db[at]; db[at] = null; await next(); go(); await held; await wait(150);
  check(`... nor when ${what} came only after they had left`, $("me-mail").textContent.includes(NEXT.user.email) && !theirs(), `${$("me-mail").textContent} ${theirs()}`);
}

// --- from "new channel": back there when the keys are done, with what was typed
const someone = async (keys = false) => { // signed in, nothing on this device; `keys`: the account has some
  authCb("SIGNED_OUT", null); await wait(); kept.keys.clear(); db.allowed = true;
  if (!keys) db.identities = [], db.backups = [];
  db.sent = []; await signIn(); await until(() => $("me-e2e"));
};
const newOne = (name) => { $("new-open").click(); $("new-channel-name").value = name; $("new-kind-locked").click(); };
const shown = () => $("e2e-body").querySelector(".e2e-code code")?.textContent ?? "";
const makeCode = async () => { press("產生我的救援碼"); await until(shown); return shown(); };
const goBack = () => { const b = $("e2e-body").querySelector("button"); if (b?.textContent === "返回") b.click(); };
const traces = (c) => { const all = { page: d.documentElement.outerHTML, boxes: [...d.querySelectorAll("input, textarea")].map((x) => x.value).join("\n"), local: JSON.stringify({ ...w.localStorage }), session: JSON.stringify({ ...w.sessionStorage }), url: w.location.href, history: JSON.stringify(w.history.state) };
  const bare = (x) => String(x).replace(/<[^>]*>/g, "").replaceAll("-", ""); return !c ? "no code was shown" : Object.keys(all).filter((k) => bare(all[k]).includes(c.replaceAll("-", "").slice(0, 12))).join(" "); };
const at = () => `new:${$("new-sheet").open} keys:${!!$("e2e-sheet")?.open} name:${$("new-channel-name").value} locked:${$("new-kind-locked").checked}`;
const closeAll = () => { for (const id of ["e2e-sheet", "new-sheet"]) $(id)?.querySelector(".sheet-close").click(); };
const PICKED = (name) => `new:true keys:false name:${name} locked:true`, ASIS = (name) => `new:true keys:false name:${name} locked:false`;

await someone(); newOne("plans");
check("without keys the switch stays off, and the way to them opens over the new channel", at() === "new:true keys:true name:plans locked:false", at());
goBack();
check("back from the first page: the new channel as it was", at() === ASIS("plans") && !db.sent.length, at());
closeAll(); newOne("plans"); const c1 = await makeCode();
check("(the search finds a code that is on the page)", traces(c1) === "page", traces(c1));
goBack();
check("back from the code: the new channel as it was, nothing sent, the code gone", at() === ASIS("plans") && !db.sent.length && !kept.keys.size && !traces(c1), `${at()} ${traces(c1)}`);
closeAll(); newOne("plans"); press("產生我的救援碼"); $("e2e-sheet").querySelector(".sheet-close").click(); await wait(300);
check("closed before the code was there: it isn't drawn afterwards", !shown() && at() === ASIS("plans"), at());
$("new-kind-locked").click(); const c2 = await makeCode(); await enter("A".repeat(32));
check("a wrong code stays on its page", $("e2e-sheet").open && said().includes("打不開") && !db.sent.length, said());
await enter(c2); await until(() => !$("e2e-sheet").open);
check("done: back in the new channel, 🔒 picked, the name still there", at() === PICKED("plans") && db.sent.length === 1 && $("new-channel-pick").hidden && d.activeElement === $("new-kind-locked"), at());
check("... and the code is nowhere", c1 !== c2 && !traces(c2), traces(c2));

await someone(true); newOne("later");
goBack();
check("a device without the keys: back", at() === ASIS("later") && !kept.keys.size, at());
closeAll(); newOne("later"); await enter(c2); await until(() => !$("e2e-sheet").open);
check("... and the recovery code leads to the new channel too", at() === PICKED("later") && kept.keys.size === 1 && !traces(c2), `${at()} ${traces(c2)}`);

db.identities.at(-1).retired_at = "now"; db.identities.push({ id: "other", enc: "x", sig: "y" });
authCb("SIGNED_OUT", null); await wait(); await signIn(); await until(() => $("me-e2e")); newOne("third");
const warned = $("e2e-body").textContent.includes("有人登入過你的帳號"); goBack();
check("keys that were changed elsewhere: the warning, and back", warned && at() === ASIS("third"), at());

// Gone back while the keys are being saved: they come anyway, and nothing is picked for the person.
const slowly = async (name) => {
  await someone(); newOne(name); const c = await makeCode();
  let go; db.saving = new Promise((ok) => { go = ok; });
  const f = $("e2e-body").querySelector("form"); f.querySelector("input").value = c; f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => db.sent.length);
  return { c, fail: go, go: async () => { db.saving = null; go(); await until(() => kept.keys.size); await wait(200); } };
};
let slow = await slowly("slow"); goBack(); const before = at(); await slow.go();
const unpicked = at(); $("new-kind-locked").click();
check("back while saving: it isn't turned on by itself, and can be once the keys are there", before === ASIS("slow") && unpicked === ASIS("slow") && at() === PICKED("slow") && !traces(slow.c), `${before} / ${unpicked} / ${at()}`);
slow = await slowly("slow"); closeAll(); press("開始設定", $("me-e2e")); await slow.go();
check("... opened from the account window meanwhile: closed there, and no new channel", !$("e2e-sheet").open && !$("new-sheet").open && !traces(slow.c), at());
slow = await slowly("slow"); authCb("SIGNED_OUT", null); await wait(); await slow.go();
check("... signed out meanwhile: nothing opens", !$("new-sheet").open && !$("e2e-sheet") && !traces(slow.c), traces(slow.c));

slow = await slowly("slow"); goBack(); $("toast").textContent = ""; db.full = true; db.saving = null; slow.fail();
check("... and not saved after all: it says so where they are, and the switch is off", await until(() => $("toast").textContent.includes("沒存成功")) && at() === ASIS("slow") && !traces(slow.c), `${$("toast").textContent} / ${at()}`);
db.full = false;

// --- from the account window: back there
await someone(); press("開始設定", $("me-e2e"));
const noBack = !$("e2e-body").textContent.includes("返回"); await enter(await makeCode());
check("from the account window: done, no page of the keys and no new channel", noBack && !$("e2e-sheet").open && !$("new-sheet").open, at());
$("new-open").click();
check("... and the next new channel starts as a normal one", !$("new-kind-locked").checked);

// --- the code was right, and only what comes after it couldn't be read
await someone(); press("開始設定", $("me-e2e")); const c9 = await makeCode(); await enter(c9);
await someone(true); press("輸入救援碼", $("me-e2e")); db.down = true; await enter(c9);
const half = $("toast").textContent;
check("opened, and the channels can't be read: it says that, not that nothing was saved", !$("e2e-sheet").open && kept.keys.size === 1 && half.includes("已經存在這台裝置") && !half.includes("沒存成功") && !said(), `${half} / ${said()}`);
check("... and nothing says that all is well", $("me-e2e").textContent.includes("讀不到") && $("me-e2e").textContent.includes("再試一次") && !$("me-e2e").textContent.includes("可以讀"), $("me-e2e").textContent);
$("toast").replaceChildren(); $("me-e2e").querySelector("button").focus(); press("再試一次", $("me-e2e")); await until(() => $("toast").textContent);
check("... tried again and still not: it says so, and the keyboard is on the button that is there now", $("toast").textContent.includes("還是讀不到") && d.activeElement === $("me-e2e").querySelector("button") && $("me-e2e").textContent.includes("再試一次"), `${$("toast").textContent} ${d.activeElement.outerHTML.slice(0, 120)}`);
db.down = false; press("再試一次", $("me-e2e")); await until(() => $("me-e2e").textContent.includes("可以讀"));
check("... tried again, it is there, without the code", $("me-e2e").textContent.includes("這台裝置可以讀"), $("me-e2e").textContent);

// --- new keys where passkeys opened the old ones: a last page says which to replace, and why
const PK = [["k1", "Weiting 的 iPhone"], ["k2", "公司的電腦"], ["k3", undefined]].map(([id, friendly_name]) => ({ id, friendly_name, created_at: "2026-12-01T00:00:00Z" }));
const opened = (...ids) => { const { id } = db.identities.find((i) => !i.retired_at); db.copies = ids.map((passkey_id, n) => ({ id: `c${n}`, identity_id: id, passkey_id, backup: { passkey: `credential-${passkey_id}` }, created_at: `2026-12-0${n + 1}T00:00:00Z` })); };
const heading = () => $("e2e-title").textContent, body = () => $("e2e-body").textContent, offers = () => /passkey/i.test([...$("e2e-body").querySelectorAll("button, label.check")].map((n) => n.textContent).join());
const reloaded = async () => { authCb("SIGNED_OUT", null); await wait(); await signIn(); await until(() => $("me-e2e")); };
const toCode = async () => { press("查看鑰匙", $("me-e2e")); press("換一組新的鑰匙"); press("我知道"); await until(shown); await wait(); return shown(); };
const shut = () => $("e2e-sheet").querySelector(".sheet-close").click();
db.passkeys = PK; await someone(); press("開始設定", $("me-e2e")); let c = await makeCode();
check("the first keys: a passkey is offered on the page of the code", await until(offers));
await enter(c);
check("... and there is no page about old passkeys", !$("e2e-sheet").open && $("toast").textContent === "鑰匙做好了", heading());
c = await toCode();
check("new keys, and no passkey opened the old ones: offered as for the first ones", await until(offers));
await enter(c);
check("... and there is no page about old passkeys either", !$("e2e-sheet").open && $("toast").textContent === "鑰匙做好了", heading());

opened("k1", "k3", "k1"); await reloaded(); $("set-open").click(); press("查看鑰匙", $("me-e2e")); press("換一組新的鑰匙");
check("before new keys: it says that the passkeys that open 🔒 are to be deleted and added anew", body().includes("passkey 要刪掉，再加新的"), body());
check("... in sight before that: it can't be undone, what can't be read any more, and who can add them back", !$("e2e-body").querySelector("details").open && ["不能復原", "新舊訊息你都讀不到", "沒有別人能把你加回去", "舊訊息會永遠讀不到"].every((x) => $("e2e-body").querySelector(":scope > .warn-box").textContent.includes(x)), body());
press("我知道"); c = await until(shown); await wait(200);
check("on the page of the code no passkey is offered: that one is to be replaced", !offers(), body());
$("toast").textContent = ""; await enter(c);
const which = () => [...$("e2e-body").querySelectorAll("ul li")].map((n) => n.textContent).join();
check("done: the window stays, and says that the old passkeys open nothing any more", $("e2e-sheet").open && heading() === "鑰匙換好了" && body().includes("舊的 passkey 打不開 🔒 頻道了") && d.activeElement === $("e2e-title"), `${heading()} ${body()}`);
check("... it names those that opened them, and no other", which() === "Weiting 的 iPhone,Passkey", which());
check("... and what to do, step by step, with one main button", $("e2e-body").querySelectorAll("ol li").length === 3 && $("e2e-body").querySelectorAll(".primary").length === 1 && body().includes("新的救援碼打開"));
check("... and that the new recovery code is asked for once more at the end", $("e2e-body").querySelector("ol li:last-child").textContent.includes("再請你輸入一次新的救援碼"), body());
check("... the code is nowhere any more", !traces(c), traces(c));
press("晚點再說"); check("... pressed at once, as by a second press of the button before it, it stays", $("e2e-sheet").open && heading() === "鑰匙換好了", heading());
await ready(); press("晚點再說");
check("later: closed, back in the settings, on the button of the keys", !$("e2e-sheet").open && !$("e2e-body").childElementCount && $("settings-sheet").open && $("me-e2e").contains(d.activeElement), d.activeElement?.outerHTML.slice(0, 80));
$("settings-sheet").close(); press("查看鑰匙", $("me-e2e")); await wait();
check("... and the window is that of the keys again", heading() === "🔒 頻道的鑰匙" && body().includes("這台裝置可以讀"), heading()); shut();

opened("k2"); await reloaded(); db.passkeys = null; await enter(await toCode());
check("the passkeys can't be read: the same page, without names", $("e2e-sheet").open && heading() === "鑰匙換好了" && body().includes("舊的 passkey 打不開 🔒 頻道了") && !which() && $("e2e-body").querySelector(".e2e-old").hidden, body());
db.passkeys = PK; let into = 0; w.HTMLElement.prototype.scrollIntoView = function () { if (this.id === "passkeys") into++; };
let listed; db.listing = new Promise((ok) => { listed = ok; });
await ready(); press("去換 passkey"); await wait(150); const unread = into; listed(); db.listing = null; await until(() => into);
check("... once the list has been read, not before: what comes above it would push it out of sight", unread === 0 && into === 1, `${unread} ${into}`);
check("the button leads to the list of passkeys in the settings", !$("e2e-sheet").open && $("settings-sheet").open && !$("set-me").hidden && into === 1 && d.activeElement === $("passkeys") && $("passkeys").querySelectorAll("li").length === 3, `${into} ${d.activeElement?.id}`);
$("settings-sheet").close();

// Whoever waited for the keys goes on, whichever way the page is left.
for (const [how, leave, settings] of [["closed", shut, false], ["Esc", () => $("e2e-sheet").close(), false], ["on to the passkeys", async () => { await ready(); press("去換 passkey"); }, true]]) {
  await someone(true); opened("k1"); await reloaded(); newOne("after"); press("救援碼不見了"); press("我知道"); await enter(await until(shown));
  const still = heading() === "鑰匙換好了" && !$("new-kind-locked").checked; await leave(); await wait(150);
  check(`from a new channel, ${how}: it goes on there, 🔒 picked, with the name`, still && at() === PICKED("after") && $("settings-sheet").open === settings, `${still} ${at()}`);
  $("settings-sheet").close(); closeAll();
}
opened("k1"); await reloaded(); c = await toCode();
let on; db.saving = new Promise((ok) => { on = ok; }); const form = $("e2e-body").querySelector("form"); form.querySelector("input").value = c; form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
await wait(); shut(); $("toast").textContent = ""; db.saving = null; on(); await until(() => $("toast").textContent);
check("closed while the keys were being saved: nothing opens, and it is said below", !$("e2e-sheet").open && $("toast").textContent.includes("舊的 passkey 打不開 🔒 頻道了"), $("toast").textContent);
opened("k1"); await reloaded(); c = await toCode(); db.down = true; await enter(c); db.down = false;
check("made, and then they can't be read: it says that, as always", !$("e2e-sheet").open && $("toast").textContent.includes("已經存在這台裝置"), $("toast").textContent);

// --- the list of passkeys marks those that opened the keys from before, until they are deleted
{ const KEY = `botdle.old-passkeys.${ME}`, kept_ = () => localStorage.getItem(KEY), refuses = (yes) => { for (const f of ["getItem", "setItem", "removeItem"]) if (yes) w.Storage.prototype[f] = new Proxy(real[f], { apply: (g, me, x) => { if (String(x[0]).startsWith("botdle.old")) throw new Error("blocked"); return Reflect.apply(g, me, x); } }); else w.Storage.prototype[f] = real[f]; };
  const real = Object.fromEntries(["getItem", "setItem", "removeItem"].map((f) => [f, w.Storage.prototype[f]]));
  const list = async () => { $("settings-sheet").close(); $("set-open").click(); await until(() => $("passkeys").querySelectorAll("li").length === db.passkeys.length); await wait(100); const m = [...$("passkeys").querySelectorAll("li")].filter((n) => n.textContent.includes("還帶著舊的鑰匙")).map((n) => n.dataset.id).sort().join(); $("settings-sheet").close(); return m; };
  const shutThere = async () => { if ($("e2e-sheet").open) shut(); $("settings-sheet").close(); await wait(); };
  localStorage.removeItem(KEY); await shutThere(); db.passkeys = structuredClone(PK); opened("k1"); await reloaded(); c = await toCode(); await enter("AAAA-".repeat(8));
  check("a wrong code, no new keys: nothing is marked", !kept_() && await list() === "", kept_()); await shutThere();
  c = await toCode(); await enter(c); await shutThere();
  check("new keys: those that opened the old ones are marked, no other", await list() === "k1", kept_());
  check("... what is kept is their ids and nothing else", kept_() === '["k1"]', kept_());
  await reloaded(); check("... also after the page was loaded again", await list() === "k1");
  opened("k1", "k2"); await reloaded(); check("... set up again: still marked", await list() === "k1");
  opened("k2"); await reloaded();
  c = await toCode(); db.saving = new Promise((ok) => { on = ok; }); { const f = $("e2e-body").querySelector("form"); f.querySelector("input").value = c; f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); }
  await wait(); shut(); db.saving = null; on(); await until(() => kept_()?.includes("k2")); await wait(100);
  check("closed while the next keys were being saved: marked too, beside the one from before", await list() === "k1,k2", kept_());
  db.passkeys = db.passkeys.filter((x) => x.id !== "k1"); check("one was deleted: it is forgotten here too", await list() === "k2" && kept_() === '["k2"]', kept_());
  db.passkeys = db.passkeys.filter((x) => x.id !== "k2"); await list(); check("... and with the last one nothing is left", kept_() === null, kept_());
  db.passkeys = structuredClone(PK); localStorage.setItem(KEY, "{broken"); check("something else is stored there: no mark, and the list is there", await list() === "", kept_()); localStorage.removeItem(KEY);
  opened("k3"); await reloaded(); refuses(true); c = await toCode(); await enter(c); await shutThere();
  check("a browser that refuses to store: marked until the page closes", await list() === "k3" && $("me-e2e").textContent.includes("可以讀"), $("me-e2e").textContent); refuses(false); }
// --- who may make 🔒 channels and who may have keys are two things; neither needs the page to be loaded again
const access = (open, keys) => { db.access = { open, keys, plan: "Pro" }; };
const out = async () => { closeAll(); $("settings-sheet").close(); authCb("SIGNED_OUT", null); await wait(); };
const enters = async () => { await signIn(); };
const opens = async (name = "") => { $("new-open").click(); $("new-channel-name").value = name; await wait(); };
const press_ = async () => { $("new-kind-locked").click(); await wait(); };
const UNREVIEWED = "加密方式還沒請外部專家審查。", note = () => $("new-kind-note").textContent, isOn = () => $("new-kind-locked").checked, pill = () => $("new-kind-plan");
await out(); kept.keys.clear(); db.identities = []; db.backups = []; access(false, false); await enters();
await opens("plans");
check("free: the switch is there with the plan that has it, off, and nothing is said before it is pressed", !$("new-channel-kind").hidden && !pill().hidden && pill().textContent === "Pro" && !isOn() && !note(), `${at()} ${note()}`);
await press_();
check("free, pressed: it stays off, and says whose it is and that it can't be bought here", !isOn() && ["Pro 方案的功能", "還不能在網頁上換到 Pro"].every((x) => note().includes(x)) && !note().includes("不受影響") && !note().includes(UNREVIEWED) && !$("new-kind-note").querySelector("button"), `${isOn()} ${note()}`);
check("... and a screen reader is told", $("new-kind-locked").getAttribute("aria-describedby") === "new-kind-note" && $("new-kind-note").getAttribute("role") === "status" && $("new-channel-name").value === "plans" && !$("e2e-sheet")?.open);
{ const was = $("new-kind-note").firstChild; await press_(); check("... and it isn't read out again when pressed again", $("new-kind-note").firstChild === was && !isOn()); }
closeAll(); await opens("plans");
check("... the next new channel says nothing of it", !note(), note());
// On the plan meanwhile: keys. Then it is over: they keep them, and open no more channels.
closeAll(); $("set-open").click(); await wait();
check("free: no row for keys in the settings, whatever is in the workspace", !$("me-e2e") || !$("me-e2e").textContent.trim(), $("me-e2e")?.textContent);
$("settings-sheet").close(); access(true, true); $("set-open").click(); await until(() => $("me-e2e"));
check("on the plan since: the settings have the way to them, without loading the page again", !!$("me-e2e")?.textContent.includes("開始設定"));
press("開始設定", $("me-e2e")); await enter(await makeCode()); await until(() => !$("e2e-sheet").open);
check("... and they can set them up", kept.keys.size === 1 && db.identities.length === 1 && $("me-e2e").textContent.includes("可以讀"), $("me-e2e").textContent);
await out(); access(false, true); await enters(); await opens("mine"); await press_();
check("the plan over, with keys: the switch stays off, and what they are in stays", !isOn() && !$("e2e-sheet").open && note().includes("你已經在的 🔒 頻道不受影響"), note());
closeAll(); access(true, true); await opens("mine"); await until(() => pill().hidden); await press_();
check("on the plan since: it goes on, without loading the page again, and Pro isn't written there", isOn() && pill().hidden, `${at()} ${note()}`);
check("on: every limit is said, and that nobody outside has reviewed the encryption; nothing about plans", ["連 Botdle 也讀不到，建好後不能改。", "Botdle 仍看得到頻道名稱、有誰在裡面。", "建好後，用最新連線程式的 bot 可以加入，用網址連的（MCP）不行。只能傳文字。", "兩樣都沒了就救不回來", UNREVIEWED].every((x) => note().includes(x)) && !$("new-kind-note").querySelector(".lock-plan, [role=alert]"), note());
{ const was = $("new-kind-note").firstChild; $("new-kind-locked").dispatchEvent(new w.Event("change", { bubbles: true })); check("... and it isn't read out again when nothing changed", $("new-kind-note").firstChild === was); }
await press_(); check("... turned off: nothing of it for a normal one", !isOn() && !note(), note());
let asks = db.asks; closeAll(); await opens(); $("set-open").click(); await wait();
check("who may do everything isn't asked about again", db.asks === asks, db.asks - asks);
// Allowed while the sheet is open, and no keys yet: the reason goes, and the switch leads to them.
await out(); kept.keys.clear(); db.identities = []; db.backups = []; access(false, false); await enters();
let answers; db.asking = new Promise((ok) => { answers = ok; }); access(true, true); await opens("quick"); await press_();
const firstSaid = note(); answers(); db.asking = null; await until(() => !note());
check("the answer comes after it was pressed: the reason goes, the switch is still off, the name kept", firstSaid.includes("Pro 方案的功能") && at() === ASIS("quick"), `${firstSaid} / ${at()} ${note()}`);
await press_(); await enter(await makeCode()); await until(() => !$("e2e-sheet").open);
check("... and pressed now, it leads to the keys and comes back on", at() === PICKED("quick"), at());
// The keys can't be read: they may be there, so it doesn't say to set them up.
await out(); db.down = true; await enters(); await until(() => $("me-e2e")); await opens("again");
db.down = false; await press_(); await until(() => isOn());
check("keys that couldn't be read: pressed, they are read again, and it is on with the name kept", at() === PICKED("again"), at());
// The keys go while the new channel waits, as after a sign-out that failed: pressed, they are asked for, and then it says that nothing was made.
await out(); closeAll(); await someone(); newOne("later"); const kept2 = await makeCode(); await enter(kept2); await until(() => isOn());
const makes = () => $("new-channel").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })), told = () => $("new-channel-msg").textContent;
db.stays = true; $("signout").click(); await wait(); $("ask-yes").click(); await until(() => $("toast").textContent.includes("登出失敗")); await wait(300); db.stays = false;
if (!$("new-sheet").open) $("new-sheet").open = true;
makes(); await until(() => $("e2e-sheet").open); const quiet = told(); goBack(); if ($("e2e-sheet").open) $("e2e-sheet").querySelector(".sheet-close").click(); await wait();
check("the keys went: they are asked for, and whoever goes back is told nothing yet", !quiet && !told() && !kept.keys.size && at() === PICKED("later"), `${quiet} ${told()} ${at()}`);
makes(); await until(() => $("e2e-sheet").open); await enter(kept2); await until(() => !$("e2e-sheet").open); await wait();
check("... here again: it says that the channel isn't made yet, with the keyboard on the button to press", told() === "頻道還沒建立，請再按一次「新增頻道」。" && d.activeElement === $("new-channel-submit") && at() === PICKED("later"), `${told()} ${at()} ${d.activeElement?.id}`);
closeAll(); await opens("other"); check("... and the next new channel starts without that line", !told()); closeAll();
// Nothing known: nothing offered, and asked again the next time.
await out(); db.mute = true; await enters(); await opens();
check("no answer: a new channel is as it always was", $("new-channel-kind").hidden && !isOn() && !$("me-e2e"));
closeAll(); db.mute = false; await opens(); await until(() => !$("new-channel-kind").hidden);
check("... and asked again the next time it opens", !$("new-channel-kind").hidden && pill().hidden && !!$("me-e2e"));

// Pressed while the keys are still being read: it waits for them, and whoever closed the sheet meanwhile gets nothing.
for (const gone of [false, true]) {
  await out(); kept.keys.clear(); db.identities = []; db.backups = []; access(true, true);
  let readIt; db.reading = new Promise((ok) => { readIt = ok; }); await enters(); await wait(150); await opens("soon"); await press_();
  const early = `${isOn()} ${!!$("e2e-sheet")?.open}`;
  if (gone) closeAll(); readIt(); db.reading = null; await wait(400);
  if (gone) check("... closed before they were read: no window of the keys comes up over the page", early === "false false" && !$("e2e-sheet")?.open && !$("new-sheet").open, `${early} ${at()}`);
  else check("pressed while the keys are being read: off until then, and then the way to them", early === "false false" && !isOn() && !!$("e2e-sheet")?.open, `${early} ${at()}`);
}

// --- the words, in both languages: a code to enter, not keys and a code to keep
for (const [lang, never] of [["zh-Hant", "鑰匙"], ["en", "key"]]) {
  const { text } = (await import(path.join(tmp, "locales", `${lang}.js`))).default;
  const says = ["e2e.state.locked", "e2e.locked.lead", "e2e.bar.locked"].map((k) => text[k]);
  check(`${lang}: set up elsewhere is said the same way in all three places`, says.every((x) => x && !x.includes(never) && x.includes(lang === "en" ? "before. Enter the recovery code you saved then" : "輸入當時存下的救援碼") && !/另一|別台|another/.test(x)) && new Set(says).size === 1, says.join(" / "));
  check(`${lang}: never set up isn't called that`, !/另一|別台|another/.test(text["e2e.bar.nokeys"]) && !text["e2e.bar.nokeys"].includes(never), text["e2e.bar.nokeys"]);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
