// The main point of a long message, asked for with a button: web/app.js with a
// mocked Supabase client and hub.
//   cd web/tests && npm install jsdom@25 && node summary.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-summary-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = function () {};
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
let ago = 2000;
const human = (id, body, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, created_at: iso(ago--), hop: 0, reply_to_id: null, attachments: [], meta: {}, ...x });
const bot = (id, body, x = {}) => human(id, body, { sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", hop: 1, ...x });
const LONG = "這一段說明部署的經過。\n".repeat(40) + "\n結尾。"; // folded by itself
const T = {
  channels: [{ id: "ch1", name: "general" }, { id: "ch2", name: "secret", e2e: true }, { id: "ch3", name: "quiet" }].map((c) => ({ workspace_id: WS, hop_limit: 10, ...c })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }],
  connectors: [], workspace_members: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [],
  channel_members: [1, 2, 3].map((i) => ({ id: `m${i}`, kind: "agent", agent_id: "a1", channel_id: `ch${i}` })),
  approvals: [{ id: "ap1", workspace_id: WS, channel_id: "ch1", request_message_id: "ap", action_summary: null, payload: {}, status: "pending", created_at: iso(10) },
    { id: "ap2", workspace_id: WS, channel_id: "ch1", request_message_id: "same", action_summary: LONG, payload: {}, status: "pending", created_at: iso(10) }, // the same words, shown once
    { id: "ap3", workspace_id: WS, channel_id: "ch1", request_message_id: "asks", action: "create_channel", action_args: { name: "trip", agent_ids: ["a1"] }, action_summary: null, payload: {}, status: "pending", created_at: iso(10) }],
  messages: [
    ...["long", "fails", "person", "workspace", "all", "edited", "late", "double"].map((id) => bot(id, LONG)),
    human("mine", LONG), human("theirs", LONG, { sender_user_id: "u2" }),
    bot("card", LONG, { type: "task_result", meta: { status: "ok" } }), bot("ap", LONG, { type: "approval_request" }), bot("same", LONG, { type: "approval_request" }), bot("asks", LONG, { type: "approval_request" }),
    bot("full", LONG, { attachments: [{ path: "ws1/c/a.pdf", name: "a.pdf", mime: "application/pdf", size: 99 }] }), human("quoting", LONG, { reply_to_id: "zh299" }),
    bot("zh299", "字".repeat(299)), bot("zh300", "字".repeat(300)), bot("en1499", "word\n".repeat(374) + "abc"), bot("en1500", "word\n".repeat(375)),
    { ...human("sys", LONG), sender_kind: "system", sender_user_id: null, type: "system", meta: {} },
    bot("hidden", LONG, { channel_id: "ch2" }), bot("short", "短的", { channel_id: "ch3" }),
  ],
};
function from(t) {
  let test = [], sort = null, max = Infinity;
  const q = { then: async (ok, no) => {
    let rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r)));
    if (sort) rows.sort((a, b) => (a[sort[0]] < b[sort[0]] ? -1 : a[sort[0]] > b[sort[0]] ? 1 : 0) * (sort[1] ? 1 : -1));
    return Promise.resolve({ data: rows.slice(0, max), error: null }).then(ok, no);
  } };
  const has = (k, f) => (r) => !(k in r) || f(r[k]);
  q.select = () => q;
  q.is = (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; };
  for (const [op, f] of [["eq", (x, v) => x === v], ["neq", (x, v) => x !== v], ["in", (x, v) => v.includes(x)], ["gte", (x, v) => x >= v], ["gt", (x, v) => x > v], ["lte", (x, v) => x <= v]]) q[op] = (k, v) => { test.push(has(k, (x) => f(x, v))); return q; };
  q.order = (k, { ascending = true } = {}) => { sort = [k, ascending]; return q; };
  q.limit = (n) => { max = n; return q; };
  return q;
}
let authCb;
const subs = [];
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: (_, f, fn) => { subs.push([f, fn]); return c; }, subscribe: () => c }; return c; },
  removeChannel: () => {}, realtime: { setAuth: async () => {} },
}) };
// The hub. on: what it says to "is there such a thing here"; reply: what a press gets.
const asked = [], reply = {};
let probes = 0, on = () => [200, { enabled: true }];
globalThis.fetch = async (url, init) => {
  const path = new URL(url).pathname.replace("/functions/v1/api", ""), id = /^\/owner\/messages\/(.+)\/summary$/.exec(path)?.[1];
  let got = [200, { workspace: { id: WS, name: "W", owner_id: U } }];
  if (path === "/owner/summary") { probes++; got = on(); }
  if (id) { asked.push({ id, ...JSON.parse(init.body) }); got = await reply[id](); }
  return { ok: got[0] === 200, status: got[0], json: async () => got[1] };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { S, isLong, signedOut };";
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
const app = await import(path.join(tmp, "app.mjs"));
const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`), point = (id) => li(id).querySelector(".point"), btn = (id) => li(id).querySelector(".point-btn, .point button");
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(20); return f(); };
const press = async (id) => { btn(id).focus(); btn(id).click(); await wait(30); };
const held = () => { let give; const later = new Promise((r) => { give = r; }); return [() => later, give]; }; // an answer that waits for give()
const signIn = async () => { authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await until(() => li("en1500")); await wait(100); };
const signOut = () => app.signedOut(); // without loading the page again, which jsdom can't
const goto = async (name, id) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await until(() => li(id)); await wait(50); };
const changed = async (id) => { subs.filter(([f]) => f.table === "messages").at(-1)[1]({ eventType: "UPDATE", new: { id } }); await wait(400); };
const speak = (code) => { const s = w.document.querySelector("[data-lang]"); s.value = code; s.dispatchEvent(new w.Event("change")); };
const any = () => $("messages").querySelectorAll(".point, .point-btn").length, heard = () => $("arrived").textContent;
const acts = (id) => [...li(id).querySelectorAll(".text > .text-acts > button")].map((n) => n.textContent).join();
const original = (id) => { const text = li(id).querySelector(".text").cloneNode(true); text.querySelector(".text-acts")?.remove(); return text.textContent; }; // folded or not: the same in every state

// ---- where there is no such thing ----
for (const [name, answer] of [["not set up", () => [200, { enabled: false }]], ["an older hub", () => [404, { message: "not found" }]]]) {
  probes = 0; on = answer;
  await signIn();
  check(`${name}: no button`, li("long") && !any());
  await changed("long"); speak("en"); speak("zh-Hant");
  check(`${name}: asked once`, probes === 1, probes);
  signOut();
}
probes = 0; on = () => { throw new TypeError("Failed to fetch"); };
await signIn();
speak("en"); speak("zh-Hant"); speak("en"); speak("zh-Hant");
check("no connection: no button, and drawing again doesn't ask again at once", !any() && probes === 1, probes);
on = () => [200, { enabled: true }];
const now = Date.now; Date.now = () => now() + 301000;
speak("en"); speak("zh-Hant"); await wait(50);
Date.now = now;
check("but some minutes later it does", probes === 2 && btn("long"), probes);
signOut();

// ---- where there is ----
probes = 0;
await signIn();
const text = original("long");
check("asked once more after signing in again", probes === 1, probes);
check("a long message has the button, whoever wrote it, cards too", ["long", "mine", "theirs", "card", "ap", "same"].every((id) => btn(id)?.textContent === "看重點"));
check("it ends the text, in one row with the button that shows all, which comes first", acts("long") === "展開全文,看重點" && ["long", "mine", "theirs", "card", "ap", "same"].every((id) => btn(id).parentNode === btn(id).closest(".text").lastElementChild), acts("long"));
check("where nothing is folded it is alone there", ["mine", "theirs", "card", "ap", "same", "zh300"].every((id) => acts(id) === "看重點"), acts("mine"));
check("a request for a new channel has it after what the channel is for", li("asks").querySelectorAll(".point-btn").length === 1 && li("asks").querySelector(".card-facts").nextElementSibling === btn("asks").parentNode);
check("no result yet, and a short text has no such row", !$("messages").querySelector(".point") && li("zh299") && !li("zh299").querySelector(".text-acts"));
check("300 Chinese characters are long, 299 are not", !btn("zh299") && btn("zh300"));
check("1,500 letters are, 1,499 are not, blanks and line breaks aside", !btn("en1499") && btn("en1500"));
check("a letter of two code units counts once", !app.isLong("😀".repeat(1499)) && app.isLong("😀".repeat(1500)) && app.isLong("\u3400\u9fff\uf900\ufaff".repeat(75)) && !app.isLong("\u3000".repeat(300)));
check("a notice has none", $("messages").querySelector(".notice-line") && !$("messages").querySelector(".notice-line .point-btn"));
check("nothing is asked for before a press", asked.length === 0);

// ---- a press ----
let [answer, give] = held();
reply.long = answer;
const first = btn("long");
first.focus(); first.click(); first.click(); await wait(30);
check("a press asks for that message, in the language of the page", asked.length === 1 && asked[0].id === "long" && asked[0].lang === "zh-Hant", JSON.stringify(asked));
check("while it waits: one line, and nothing to press", point("long").textContent === "正在整理重點…" && !btn("long"), point("long").textContent);
check("the original is there as before", original("long") === text);
check("the line is right under the text, and the button that shows all stays where it was", li("long").querySelector(".text").nextElementSibling === point("long") && acts("long") === "展開全文", acts("long"));
check("the keyboard stays there", w.document.activeElement === point("long"), w.document.activeElement.className);
first.click(); await wait(30);
check("pressing twice asks once", asked.length === 1, asked.length);
T.message_reactions.push({ message_id: "long", channel_id: "ch1", emoji: "👌", user_id: null, agent_id: "a1", created_at: iso() });
await changed("long");
check("also when its row is drawn again meanwhile", li("long").querySelector(".reaction") && w.document.activeElement === point("long"));
const EVIL = `<img src=x onerror="boom()"> **部署**失敗了，見 https://example.com/a`;
give([200, { summary: EVIL }]); await wait(50);
check("then the main point, with who made it", point("long").querySelector("b").textContent === "AI 整理的重點" && point("long").querySelector("p").textContent === EVIL, point("long").textContent);
check("as text only: no HTML, bold or link", point("long").querySelectorAll("*").length === 2 && !btn("long"), point("long").innerHTML);
check("the original is still there as before", original("long") === text);
check("the keyboard is at it", w.document.activeElement === point("long"));
check("a screen reader hears it", heard() === `AI 整理的重點：${EVIL}`, heard());

const fold = () => li("long").querySelector(".fold-btn");
fold().focus(); fold().click(); await wait(30);
check("shown whole, the main point is still there, and the keyboard stays", acts("long") === "收合" && point("long").textContent.includes(EVIL) && w.document.activeElement === fold());
T.message_reactions.push({ message_id: "long", channel_id: "ch1", emoji: "🎉", user_id: null, agent_id: "a1", created_at: iso() });
await changed("long");
check("also when the row is drawn again", w.document.activeElement === fold() && li("long").querySelectorAll(".reaction").length === 2, w.document.activeElement.className);
fold().click(); await wait(30);
check("and folded again", acts("long") === "展開全文" && point("long").textContent.includes(EVIL));
for (const id of ["full", "quoting", "mine", "theirs", "card", "same", "asks"]) {
  reply[id] = async () => [200, { summary: "重點" }];
  await press(id);
  const row = li(id), at = (s) => [...row.children].indexOf(row.querySelector(`:scope > ${s}`)), now = at(".point");
  check(`${id}: under the text or the card, before files and emoji, with the button gone and the keyboard there`, now === Math.max(at(".text"), at(".card")) + 1 && [".attachments", "div.acts"].every((s) => at(s) < 0 || at(s) > now) && !btn(id) && !row.querySelector(".text-acts:empty, .text-acts .point-btn") && w.document.activeElement === point(id), [[...row.children].map((n) => n.className), w.document.activeElement.outerHTML]);
}

// ---- going wrong ----
reply.fails = async () => [502, { message: "summary_refused: the AI service refused" }];
await press("fails");
check("it says that it didn't work", point("fails").querySelector("p").textContent === "這次沒整理出來，原文不受影響。" && original("fails") === text && heard().includes("沒整理出來"), point("fails").textContent);
check("with a button to try again, where the keyboard is", btn("fails").textContent === "再試一次" && w.document.activeElement === btn("fails"));
reply.fails = async () => { throw new TypeError("Failed to fetch"); };
await press("fails");
check("no connection is the same", btn("fails")?.textContent === "再試一次");
reply.fails = async () => [200, { summary: "" }];
await press("fails");
check("so is an empty answer", btn("fails")?.textContent === "再試一次");
reply.fails = async () => [200, { summary: "部署完成了。" }];
await press("fails");
check("trying again can work", point("fails").querySelector("p").textContent === "部署完成了。" && asked.filter((x) => x.id === "fails").length === 4);
const { time } = await import(path.join(tmp, "i18n.js")), next = new Date().setUTCHours(24, 0, 0, 0);
for (const [id, message] of [["person", "summary_person_limit: 20 a day"], ["workspace", "summary_workspace_limit: 100 a day"], ["all", "summary_used_up: the hub's AI service is used up for today"]]) {
  reply[id] = async () => [429, { message }];
  await press(id);
  const says = point(id).textContent;
  check(`${message.split(":")[0]}: used up, and from when it works again`, says.startsWith("今天的次數用完了，") && says.includes(`${time(next)} 起可以再用`) && !btn(id) && original(id) === text, says);
}
Date.now = () => next + 1000;
speak("en"); speak("zh-Hant");
Date.now = now;
check("then the button is back", btn("person")?.textContent === "看重點" && btn("all"));

// ---- another language ----
speak("en");
check("another language has a button of its own", btn("long")?.textContent === "Main point", li("long").textContent);
reply.long = async () => [200, { summary: "The deployment is done." }];
await press("long");
check("and a main point of its own", asked.at(-1).lang === "en" && point("long").textContent === "Main point, by AIThe deployment is done.", point("long").textContent);
speak("zh-Hant");
check("back again, the first one is still there", point("long").querySelector("p").textContent === EVIL);

// ---- the text changes ----
const rewrite = async (id, body) => { T.messages.find((m) => m.id === id).body = body; await changed(id); };
reply.edited = async () => [200, { summary: "舊的重點" }];
await press("edited");
check("before a change", point("edited").textContent.includes("舊的重點"));
await rewrite("edited", LONG + "改過了");
check("a changed text drops it, and the button is back", btn("edited")?.textContent === "看重點" && !point("edited"));
await rewrite("edited", LONG);
check("for good", btn("edited")?.textContent === "看重點");
[answer, give] = held(); reply.late = answer;
await press("late");
await rewrite("late", LONG + "改過了");
give([200, { summary: "晚到的重點" }]); await wait(50);
check("an answer for the text as it was is dropped", btn("late")?.textContent === "看重點" && !heard().includes("晚到"), li("late").textContent);
reply.late = async () => [200, { summary: "新的重點" }];
await press("late");
check("the button asks for the new one", point("late").textContent.includes("新的重點"));
// Only what is folded away changed: the row looks the same and stays, and its button has to know.
const row = li("double"), body = LONG.split("\n");
await rewrite("double", body.with(20, "這一段說明部署的結果。").join("\n"));
const stayed = row === li("double");
reply.double = async () => [200, { summary: "改過後的重點" }];
await press("double");
check("also in a row that didn't have to be drawn again", stayed && point("double").textContent.includes("改過後的重點"), `${stayed} ${point("double").textContent}`);

// ---- where it never is ----
const before = [asked.length, probes];
$("body").value = LONG; $("body").dispatchEvent(new w.Event("input", { bubbles: true }));
app.S.outbox.push({ key: "k1", channel_id: "ch1", me: U, body: LONG, at: iso(), state: "sending", files: [] });
speak("en"); speak("zh-Hant");
check("a message on its way out has none", li("out-k1") && !btn("out-k1"));
app.S.outbox = [];
await goto("secret", "hidden");
check("nor one in a 🔒 channel", li("hidden") && !any());
Object.assign(app.S.messages.find((m) => m.id === "hidden"), { body: LONG, closed: undefined }); // as opened on this device
speak("en"); speak("zh-Hant");
check("also once it is opened here", li("hidden").querySelector(".text")?.textContent.includes("部署") && !any());
await goto("quiet", "short");
check("nor a short one", li("short") && !any());
check("none of this asked the hub for anything", String([asked.length, probes]) === String(before));
await goto("general", "long");
check("back in the channel, what was made is still there", point("long").querySelector("p").textContent === EVIL);

// ---- signing out ----
[answer, give] = held(); reply.zh300 = answer;
await press("zh300");
const mark = heard();
signOut();
check("signing out leaves nothing of it", mark && !any() && !heard() && app.S.points.of.size === 0 && app.S.points.on === null);
give([200, { summary: "給前一個人的" }]); await wait(50);
check("an answer after that is dropped", !heard() && app.S.points.of.size === 0);
await signIn();
check("and the next one signed in starts with the button", btn("long")?.textContent === "看重點" && btn("zh300")?.textContent === "看重點" && btn("mine"));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
