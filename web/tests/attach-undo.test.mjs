// Taking a file out with × and putting it back: web/app.js with a mocked Supabase client.
// jsdom has no layout and no popovers: how it looks, its size and its contrast are in browser.mjs.
// What this can't prove: that a screen reader really says it.
//   cd web/tests && npm install jsdom@25 && node attach-undo.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-undo-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
const urls = new Map(); // address -> file, for as long as it works
URL.createObjectURL = (f) => { const u = `blob:${crypto.randomUUID()}`; urls.set(u, f); return u; };
URL.revokeObjectURL = (u) => { urls.delete(u); };

// Timers of a second or more only run when pass() says that so much time went by.
const soon = globalThis.setTimeout, notSoon = globalThis.clearTimeout, late = new Map();
let now = 0;
const clock = Date.now; Date.now = () => clock() + now;
globalThis.setTimeout = (f, ms = 0, ...a) => { if (ms < 1000) return soon(f, ms, ...a); const id = Symbol(); late.set(id, { at: now + ms, run: () => f(...a) }); return id; };
globalThis.clearTimeout = (id) => { if (!late.delete(id) && typeof id !== "symbol") notSoon(id); };
const pass = (ms) => { now += ms; for (const [id, x] of [...late].sort((a, b) => a[1].at - b[1].at)) if (x.at <= now && late.delete(id)) x.run(); };
const wait = (ms = 60) => new Promise((r) => soon(r, ms));

const WS = "ws1", U = "u1", at = new Date().toISOString();
const T = {
  channels: ["general", "dev", "ops", "old"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }], connectors: [], channel_members: [],
  workspace_members: [U, "u2"].map((user_id) => ({ user_id, workspace_id: WS, role: "member", display_name: user_id })),
  messages: [{ id: "g1", workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "general says hi", created_at: at, hop: 1, attachments: [], meta: {} }],
};
const inserts = [], slots = [];
let sent = async () => null;
function from(t) {
  const test = [];
  const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))), error: null }).then(ok, no) };
  for (const m of ["select", "gte", "is", "gt", "lte", "in", "order", "limit"]) q[m] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.insert = (row) => { q.then = async (ok, no) => { inserts.push(row); const error = await sent(); return Promise.resolve({ data: null, error }).then(ok, no); }; return q; };
  return q;
}
let authCb; const heard = {};
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {}, realtime: { setAuth: async () => {} },
}) };
globalThis.fetch = async (url, o) => {
  if (!String(url).endsWith("/owner/attachments")) return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: "someone" } }) };
  const { name, mime, size } = JSON.parse(o.body); slots.push(name);
  return { ok: true, json: async () => ({ path: "p", token: "t", attachment: { name, mime, size, path: `p/${name}` } }) };
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})("));
localStorage.setItem("botdle.lang", "zh-Hant");
await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const d = w.document, $ = (id) => d.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); };
const go = async (name) => { [...d.querySelectorAll("#channels button")].find((n) => n.textContent.includes(name)).click(); await wait(); };
const type = (text) => { $("body").value = text; $("body").dispatchEvent(new Event("input", { bubbles: true })); };
const submit = async () => { $("composer").dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
const file = (name) => new File([name.startsWith("empty") ? "" : "abc"], name, { type: name.endsWith("png") ? "image/png" : "application/pdf" });
const pick = (...names) => { Object.defineProperty($("attach-input"), "files", { configurable: true, value: names.map(file) }); $("attach-input").dispatchEvent(new Event("change")); };
const files = () => [...d.querySelectorAll("#attach-list .tile")].map((n) => n.title).join();
const cross = (name) => [...d.querySelectorAll("#attach-list .tile")].find((n) => n.title === name)?.querySelector(".x");
// detail: how many clicks a mouse or a finger made; a key makes none.
const press = (n, detail = 1) => n?.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true, detail }));
const out = (...names) => { for (const n of names) press(cross(n)); };
const offer = () => $("undo") && !$("undo").hidden ? $("undo-said").textContent : "";
const undo = (detail) => press(offer() ? $("undo-btn") : null, detail);
const toast = () => $("toast").hidden ? "" : $("toast").textContent;
const focus = () => d.activeElement === d.body ? "nothing" : d.activeElement.id;
const empty = async () => { pass(10000); while (d.querySelector("#attach-list .x")) press(d.querySelector("#attach-list .x")); type(""); pass(10000); await wait(5); };
const reloads = (asked = false) => d.dispatchEvent(Object.assign(new Event("botdle:reload", { cancelable: true }), { asked }));
const works = (name) => { const src = [...d.querySelectorAll("#attach-list .tile")].find((n) => n.title === name)?.querySelector("img")?.src; return urls.get(src)?.name === name; };

// ---- one file ----
pick("a.pdf", "b.png", "c.pdf"); type("  文字\n第二行 ");
const old = d.querySelector("#attach-list img").src;
check("× says what it does, in its label and its title", cross("b.png").title === "移除附件 b.png" && cross("b.png").getAttribute("aria-label") === "移除附件 b.png" && cross("b.png").textContent === "×", cross("b.png").outerHTML);
out("b.png");
check("× takes it out at once, and says which, with a way back", files() === "a.pdf,c.pdf" && offer() === "已移除 b.png" && $("undo-btn").textContent === "復原", [files(), offer()]);
check("a screen reader is told", $("undo")?.getAttribute("role") === "status" && $("undo-btn").getAttribute("aria-describedby") === "undo-said", $("undo")?.outerHTML);
undo();
check("undo: it is back in its place, the rest and the text as they were, and the offer is gone", files() === "a.pdf,b.png,c.pdf" && $("body").value === "  文字\n第二行 " && $("undo")?.hidden, [files(), $("body").value, offer()]);
check("and that is said", $("attach-said").textContent === "已附加 b.png，共 3 個附件待送出", $("attach-said").textContent);
check("its picture shows again: at a new address, the old one was let go", works("b.png") && !urls.has(old), [...urls.keys()]);
out("a.pdf"); pass(4900);
const still = offer(); pass(200);
check("after five seconds it is gone for good", still === "已移除 a.pdf" && $("undo")?.hidden && !$("undo-said").textContent, [still, offer()]);
press($("undo-btn"));
check("a late press brings nothing back", files() === "b.png,c.pdf" && !!$("undo"), files());
await empty();

// ---- several ----
pick("a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf");
out("b.pdf"); pass(4000); out("c.pdf");
check("two within five seconds: one offer for both", offer() === "已移除 2 個附件", offer());
pass(4000);
check("counted anew from the last one", offer() === "已移除 2 個附件", offer());
out("a.pdf"); undo();
check("all back, in their order", files() === "a.pdf,b.pdf,c.pdf,d.pdf,e.pdf", files());
out("e.pdf", "c.pdf", "d.pdf", "a.pdf"); pick("x.pdf"); undo();
check("in whichever order they went, and with one added since", files().replace(",x.pdf", "") === "a.pdf,b.pdf,c.pdf,d.pdf,e.pdf" && files().includes("x.pdf"), files());
await empty();

// ---- another channel ----
pick("a.pdf", "b.pdf"); type("給 general"); out("a.pdf");
await go("dev"); type("給 dev"); pick("dev.pdf"); undo();
check("undone in another channel: nothing comes into the open one", files() === "dev.pdf" && $("body").value === "給 dev" && $("undo")?.hidden, [files(), $("body").value]);
await go("general");
check("it waits where it was, with the draft there", files() === "a.pdf,b.pdf" && $("body").value === "給 general", [files(), $("body").value]);
await empty(); pick("only.png"); out("only.png"); await go("dev"); undo(); await go("general");
check("also where there was no draft left", files() === "only.png" && works("only.png") && $("body").value === "", files());
out("only.png"); await go("dev"); out("dev.pdf");
check("one from each of two channels: still one offer", offer() === "已移除 2 個附件", offer());
undo(); const inDev = files(); await go("general");
check("each goes back to its own", inDev === "dev.pdf" && files() === "only.png", [inDev, files()]);
await empty(); await go("dev"); await empty(); await go("general");

// ---- sent meanwhile ----
pick("a.pdf", "b.pdf", "c.pdf", "d.pdf"); type("送出"); out("b.pdf", "c.pdf"); await submit();
undo(); await wait();
check("sent meanwhile: the message went without them, and they are in the box", inserts.at(-1).attachments.map((a) => a.name).join() === "a.pdf,d.pdf" && slots.join() === "a.pdf,d.pdf" && files() === "b.pdf,c.pdf" && $("body").value === "", [inserts.at(-1), files()]);
check("and nothing is sent by that", inserts.length === 1, inserts.length);
await empty();
let fail; sent = () => new Promise((r) => { fail = () => r({ code: "42501", message: "no" }); });
pick("a.pdf", "b.pdf"); type("會失敗"); out("a.pdf"); await submit(); fail(); await wait(100);
[...d.querySelectorAll("#messages .out-failed button")].at(-1).click(); await wait(200); undo();
check("one that failed and was taken back: it finds its place in it", files() === "a.pdf,b.pdf" && $("body").value === "會失敗", [files(), $("body").value, toast()]);
sent = async () => null; await empty();

// ---- no more than ten ----
const ten = Array.from({ length: 10 }, (_, i) => `f${i}.pdf`);
pick(...ten); out("f0.pdf", "f1.pdf"); pick("new.pdf"); undo();
check("over ten: only as many as fit, and how many didn't", files() === `${ten.slice(1).join()},new.pdf` && toast() === "有 1 個沒放回：一則訊息最多 10 個附件" && $("undo")?.hidden, [files(), toast(), offer()]);
await empty();
pick(...ten); out("f3.pdf", "f4.pdf", "f5.pdf"); pick("new.pdf", "newer.pdf"); await go("dev"); undo(); const said = toast(); await go("general");
check("the same for a channel that isn't open", files().split(",").length === 10 && said === "有 2 個沒放回：一則訊息最多 10 個附件", [files(), said]);
await empty();

// ---- other notes, and the new version ----
pick("a.pdf"); out("a.pdf"); pick("empty.pdf");
check("another note doesn't take its place", toast().includes("empty.pdf") && offer() === "已移除 a.pdf", [toast(), offer()]);
pass(3600);
check("nor does it take it along when it goes", !toast() && offer() === "已移除 a.pdf", [toast(), offer()]);
check("the page doesn't load a new version by itself now", !reloads(), "it would");
pass(1500);
check("but does so again once it is over", $("undo")?.hidden && reloads(), "it wouldn't");
sessionStorage.removeItem("botdle.resume");

// ---- where the keyboard is ----
pick("a.pdf", "b.pdf"); cross("a.pdf")?.focus(); press(cross("a.pdf"), 0);
check("× with a key: the focus goes to undo", focus() === "undo-btn", focus());
cross("b.pdf")?.focus(); press(cross("b.pdf"), 0);
check("and again with the second", focus() === "undo-btn" && offer() === "已移除 2 個附件", focus());
undo(0);
check("undo with a key: it goes to the text box", focus() === "body" && files() === "a.pdf,b.pdf", focus());
press(cross("a.pdf"), 0); pass(60000);
check("the focus on undo: it waits", focus() === "undo-btn" && offer() === "已移除 a.pdf", [focus(), offer()]);
$("search-open").focus(); pass(4800); const waits = offer(); pass(300);
check("and goes on once the focus is elsewhere", waits === "已移除 a.pdf" && $("undo")?.hidden && focus() === "search-open", [waits, offer(), focus()]);
$("search-open").focus(); out("b.pdf");
check("with a mouse or a finger the focus stays", focus() === "search-open" && !!offer(), focus());
const down = new w.MouseEvent("mousedown", { bubbles: true, cancelable: true }); $("undo-btn")?.dispatchEvent(down); undo();
check("also on undo: no keyboard comes up", down.defaultPrevented && focus() === "search-open" && files() === "b.pdf", focus());
out("b.pdf"); pass(5100);
check("nor does its end take it", focus() === "search-open" && $("undo")?.hidden, focus());

// ---- the mouse on it ----
const mouse = (type, pointerType = "mouse") => $("undo").dispatchEvent(Object.assign(new w.Event(type), { pointerType }));
pick("a.pdf", "c.pdf"); out("a.pdf"); pass(3000); mouse("pointerenter"); pass(60000);
check("the mouse on the offer: it waits", offer() === "已移除 a.pdf", offer());
mouse("pointerleave"); pass(1800); const left = offer(); pass(300);
check("and has what was left of its time when the mouse goes", left === "已移除 a.pdf" && $("undo").hidden, [left, offer()]);
out("c.pdf"); mouse("pointerenter"); $("undo-btn").focus(); mouse("pointerleave"); pass(60000); const both = offer(); $("search-open").focus(); pass(5100);
check("the mouse gone but the focus still there: it waits for both", both === "已移除 c.pdf" && $("undo").hidden, [both, offer()]);
pick("a.pdf"); out("a.pdf"); mouse("pointerenter"); undo(); out("a.pdf"); pass(5100);
check("the next offer doesn't wait for the last one's mouse", $("undo").hidden, offer());
pick("a.pdf"); out("a.pdf"); mouse("pointerenter", "touch"); pass(5100);
check("a finger leaves nothing resting there", $("undo").hidden, offer());
await empty();

// ---- the channel goes ----
await go("ops"); pick("ops.pdf"); out("ops.pdf"); await go("general");
T.channels[2].archived_at = at; heard.channels({}); await wait(500);
check("archived meanwhile: no way back anymore", $("undo")?.hidden && $("channel-title").textContent === "# general", offer());
await go("old"); pick("old.pdf"); press(cross("old.pdf"), 0);
T.channels = T.channels.filter((c) => c.name !== "old"); heard.channels({}); await wait(500);
check("the open one is deleted: nor then, and nothing lands in the next", $("undo")?.hidden && $("channel-title").textContent === "# general" && !files(), [offer(), files()]);

// ---- in English ----
pick("a.pdf", "b.pdf", "c.pdf"); out("a.pdf");
const lang = d.querySelector("select[data-lang]"); lang.value = "en"; lang.dispatchEvent(new Event("change", { bubbles: true })); await wait();
const one = [offer(), $("undo-btn")?.textContent, cross("b.pdf")?.title]; out("b.pdf");
check("in English, also when it is changed meanwhile", one.join() === "Removed a.pdf,Undo,Remove attachment b.pdf" && offer() === "Removed 2 attachments", [one, offer()]);

await empty(); pick(...ten); out("f0.pdf", "f1.pdf"); pick("x.pdf"); undo(); const single = toast();
await empty(); pick(...ten); out("f0.pdf", "f1.pdf"); pick("x.pdf", "y.pdf"); undo();
check("in English: how many didn't fit", single === "1 attachment wasn't put back: you can attach up to 10 files to a message" && toast() === "2 attachments weren't put back: you can attach up to 10 files to a message", [single, toast()]);
await empty();

// ---- someone else, somewhere else ----
pick("theirs.pdf"); out("theirs.pdf");
const theirs = offer(); authCb("SIGNED_OUT", null);
check("signing out: gone at once, with its words", !!theirs && $("undo")?.hidden && !$("undo-said").textContent, $("undo")?.outerHTML);
await wait(); authCb("SIGNED_IN", { access_token: "jwt2", user: { id: "u2", email: "next@example.com" } }); await wait(400);
press($("undo-btn")); await wait();
check("the next person can't bring it back", !$("app").hidden && !files() && !!$("undo"), files());
pick("mine.pdf"); out("mine.pdf"); const before = offer();
T.workspace_members = T.workspace_members.filter((p) => p.user_id !== "u2"); heard.channels({}); await wait(500);
check("another workspace: gone too", before === "Removed mine.pdf" && $("app").hidden && $("undo")?.hidden, [before, offer(), $("app").hidden]);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
