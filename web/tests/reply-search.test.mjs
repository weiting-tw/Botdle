// Replying to a message, searching or jumping, and @all: web/app.js with a mocked Supabase
// client that filters, sorts and limits like the real one.
//   cd web/tests && npm install jsdom@25 && node reply-search.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { signsOut } from "./signs-out.mjs";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-reply-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } }); // Ctrl-K, on whatever computer this runs
w.HTMLFormElement.prototype.requestSubmit = function () { this.dispatchEvent(new w.Event("submit", { cancelable: true })); };
const scrolledTo = [];
w.HTMLElement.prototype.scrollIntoView = function () { scrolledTo.push(this.dataset.id); };
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
// A send without an answer is only said to have failed after 3 seconds (MAY_GO in app.js); up to 6, for a slow machine.
const until = async (ok) => { for (const end = Date.now() + 6000; Date.now() < end; await wait(20)) if (ok()) return true; return false; };

const WS = "ws1", U = "u1";
const human = (id, body, ago, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, created_at: iso(ago), hop: 0, reply_to_id: null, attachments: [], meta: {}, ...x });
const bot = (id, agent, body, ago, x = {}) => human(id, body, ago, { sender_kind: "agent", sender_user_id: null, sender_agent_id: agent, hop: 1, ...x });
const EVIL = `<img src=x onerror="boom()">`;
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: U }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [["a1", "orca", "Orca"], ["a2", "muse", "Muse"], ["a3", "boss", "Boss", { human_only: true }], ["a4", "away", "Away"], ["a5", "old", "Olga", { archived_at: iso(50) }]].map(([id, handle, display_name, x]) => ({ id, handle, display_name, workspace_id: WS, ...x })),
  connectors: [],
  workspace_members: [], channel_members: ["a1", "a2", "a3"].map((a, i) => ({ id: `m${i}`, kind: "agent", agent_id: a, channel_id: "ch1" })),
  messages: [
    human("old-plan", "部署計畫：週五上線 100% 完成", 90000),
    human("dev-1", "dev 這邊也要部署", 80000, { channel_id: "ch2" }),
    ...Array.from({ length: 150 }, (_, i) => human(`fill-${i}`, `filler ${i}`, 70000 - i * 10)),
    human("q1", "@orca 什麼時候上線？", 500),
    bot("r1", "a1", "週五", 490, { reply_to_id: "q1" }),
    bot("r2", "a2", "我也覺得是週五", 480, { reply_to_id: "q1" }),
    human("q2", "照這個計畫", 470, { reply_to_id: "old-plan" }),
    bot("evil", "a1", EVIL, 460),
    human("q3", "這是什麼", 450, { reply_to_id: "evil" }),
    bot("from-away", "a4", "I was here before", 440),
    human("everyone", "@all 早安", 430),
    bot("bot-all", "a1", "@all look", 420),
    bot("marks", "a2", "結論：**先改登入頁**", 415),
    { ...human("sys", "Orca joined 部署", 410), sender_kind: "system", sender_user_id: null, type: "system", meta: { event: "bot_joined", agent_id: "a1", handle: "orca", display_name: "Orca" } },
  ],
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
};
const inserts = [], searches = [], selected = [], askedFor = []; // askedFor: ids of messages that were read one by one
let refuse = null, delays = [], signedOut = 0;
let reads = null, answersOnly = false; // what the next reads of messages wait for, or fail with; only of those that others answer
function from(t) {
  let test = [], sort = [], max = Infinity;
  const q = { then: async (ok, no) => {
    if (t === "messages" && reads && (q.asked || !answersOnly)) try { await reads; } catch (error) { return Promise.resolve({ data: null, error }).then(ok, no); }
    let rows = structuredClone(T[t]).filter((r) => test.every((f) => f(r)));
    rows.sort((a, b) => sort.reduce((so, [k, up]) => so || (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (up ? 1 : -1), 0));
    return Promise.resolve({ data: rows.slice(0, max), error: null }).then(ok, no);
  } };
  const has = (k, f) => (r) => !(k in r) || f(r[k]);
  q.select = (columns) => { if (t === "messages") selected.push(columns); return q; };
  q.eq = (k, v) => { test.push(has(k, (x) => x === v)); return q; };
  q.is = (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; };
  q.neq = (k, v) => { test.push(has(k, (x) => x !== v)); return q; };
  q.in = (k, v) => { if (t === "messages") { askedFor.push(...v); q.asked = true; } test.push(has(k, (x) => v.includes(x))); return q; };
  q.gte = (k, v) => { test.push(has(k, (x) => x >= v)); return q; };
  q.gt = (k, v) => { test.push(has(k, (x) => x > v)); return q; };
  q.lte = (k, v) => { test.push(has(k, (x) => x <= v)); return q; };
  q.order = (k, { ascending = true } = {}) => { sort.push([k, ascending]); return q; };
  q.limit = (n) => { max = n; return q; };
  q.insert = (row) => { q.then = async (ok, no) => { const no_ = refuse; await wait(30); if (no_) return Promise.resolve({ data: null, error: new Error(no_) }).then(ok, no); inserts.push(row); return Promise.resolve({ data: null, error: null }).then(ok, no); }; return q; };
  return q;
}
// public.search_messages: every word in the text, any case, newest first.
async function rpc(name, { p_workspace_id, p_words, p_channel_id, p_limit }) {
  if (["task_list", "waiting_on_me", "task_quota"].includes(name)) return { data: null, error: { code: "PGRST202" } };
  if (name !== "search_messages") throw new Error(name);
  const late = delays.shift();
  searches.push(p_words);
  if (late) await wait(late);
  if (refuse) return { data: null, error: new Error(refuse) };
  const rows = T.messages.filter((m) => m.workspace_id === p_workspace_id && m.sender_kind !== "system" && (!p_channel_id || m.channel_id === p_channel_id)
    && p_words.every((word) => m.body.toLowerCase().includes(word.toLowerCase())));
  return { data: structuredClone(rows).map(({ meta, ...m }) => m).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, p_limit), error: null };
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, rpc,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, ...signsOut(async () => { signedOut++; }) },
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
fs.writeFileSync(path.join(tmp, "app.mjs"), `${src}\nexport { S, renderAll, loadChannel };\n`);
const app = await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const reply = (id) => li(id).querySelector(".reply-btn").click();
const submit = async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(90); };
const type = (box, text) => { $(box).value = text; $(box).dispatchEvent(new w.Event("input", { bubbles: true })); };

// ---- replying ----
check("every message can be replied to, a notice can't", ["q1", "r1", "q3"].every((id) => li(id)?.querySelector(".reply-btn")) && $("messages").querySelector(".notice-line") && !$("messages").querySelector(".notice-line .reply-btn"));
check("its button says what it does also where only the picture shows", [...$("messages").querySelectorAll(".reply-btn")].every((b) => b.getAttribute("aria-label").length > 2 && b.title === "回覆" && b.querySelector(".word").textContent === "回覆"));
reply("r2");
check("replying shows whom and what above the box", !$("reply-to").hidden && $("reply-to").textContent.includes("@muse") && $("reply-to").textContent.includes("我也覺得是週五"), $("reply-to").textContent);
check("a reply to a bot starts with its @, so it is woken", $("body").value === "@muse ", $("body").value);
reply("r1");
check("picking another message moves the @ too", $("body").value === "@orca " && $("reply-to").textContent.includes("@orca"), $("body").value);
type("body", "@orca 為什麼");
await submit();
check("sending names the message it answers", inserts.at(-1)?.reply_to_id === "r1" && inserts.at(-1).body === "@orca 為什麼" && inserts.at(-1).sender_kind === "human", JSON.stringify(inserts.at(-1)));
check("then the box is for a new message again", $("reply-to").hidden && $("body").value === "");
type("body", "plain"); await submit();
check("an ordinary message answers nothing", !("reply_to_id" in inserts.at(-1)), JSON.stringify(inserts.at(-1)));
reply("r1"); $("reply-to").querySelector("button").click();
check("cancelling takes the @ out again", $("reply-to").hidden && $("body").value === "", $("body").value);
type("body", "寫到一半"); reply("r1");
check("what was typed stays, after the @", $("body").value === "@orca 寫到一半", $("body").value);
$("reply-to").querySelector("button").click();
check("and stays when cancelling", $("body").value === "寫到一半", $("body").value);
type("body", "@orca 早"); reply("r1");
check("a bot that is named already is not named twice", $("body").value === "@orca 早", $("body").value);
$("reply-to").querySelector("button").click();
check("and a name the person typed is not taken out", $("body").value === "@orca 早", $("body").value);
type("body", ""); reply("q1");
check("a reply to a person wakes nobody by itself", $("body").value === "" && $("reply-to").textContent.includes("你"), $("body").value);
reply("from-away");
check("nor does one to a bot that is not in this channel", $("body").value === "", $("body").value);
refuse = "nope"; type("body", "try"); await submit(); refuse = null;
const takeBack = async () => { await until(() => $("messages").querySelector(".out-failed")); [...$("messages").querySelectorAll(".out-failed button")].at(-1).click(); await wait(200); };
await takeBack();
check("if sending fails, the text and the reply come back", $("body").value === "try" && !$("reply-to").hidden && $("reply-to").textContent.includes("I was here"));
const go = async (name) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await wait(400); };
reply("r1"); refuse = "nope"; type("body", "@orca try"); submit(); await go("dev"); refuse = null;
check("it does not come back in a channel opened meanwhile, and neither does the text", $("reply-to").hidden && $("body").value === "", $("body").value);
await go("general"); await takeBack();
check("both come back in the channel they were for", !$("reply-to").hidden && $("body").value === "@orca try", $("body").value);
$("reply-to").querySelector("button").click(); type("body", "");
reply("evil");
check("quoted text is only ever text", $("reply-to").textContent.includes(EVIL) && !$("reply-to").querySelector("img"));

check("messages are read by the column that gives the text in the clear, never the stored one", selected.length > 0 && selected.filter((c) => c !== "idempotency_key").every((c) => /(^|,)body:body_text(,|$)/.test(c) && !/\*|(^|,)body(_enc)?(,|$)/.test(c)), selected[0]);

// ---- quotes ----
const quote = (id) => li(id).querySelector(".quote");
check("a person's reply shows what it answers", quote("q3")?.textContent.includes("@orca") && quote("q3").textContent.includes(EVIL) && !quote("q3").querySelector("img"), li("q3").textContent);
check("a bot's answer right under the question shows no quote", !quote("r1"));
check("one further down does", quote("r2")?.textContent.includes("什麼時候上線"), li("r2").textContent);
check("a message that is no longer loaded is quoted too", quote("q2")?.textContent.includes("部署計畫"), li("q2").textContent);
const fold = (id) => quote(id).querySelector(".quote-fold");
const jump = (id) => { if (!quote(id).querySelector(".quote-go")) fold(id).click(); quote(id).querySelector(".quote-go").click(); };
const reread = async () => { w.dispatchEvent(new w.Event("online")); await wait(500); };
const LONG = `第一行 **粗體** ${"很長的內容 ".repeat(100)}\n第二行 ${EVIL} 結尾`;
const fixed = structuredClone(T.messages);
T.messages.push(bot("long", "a2", LONG, 1), human("files", "", 1, { attachments: [{ path: "ws1/x.zip", name: "x.zip", mime: "application/octet-stream", size: 9 }] }),
  human("mine", "看這段", 0, { reply_to_id: "long" }), human("to-files", "收到", 0, { reply_to_id: "files" }), human("to-lost", "那個呢", 0, { reply_to_id: "lost" }));
await reread();
const when = (id) => quote(id).querySelector(".when").textContent;
check("a quote says who and when: only the time of today, the day too of another day", quote("mine").textContent.includes("@muse") && when("mine") === li("long").querySelector(".msg-head .when").textContent && /^\d+\/\d+ .*\d:\d\d$/.test(when("q2")), `${when("mine")} | ${when("q2")}`);
check("folded: words without marks, the page cuts them after two lines, and nothing to go to yet", quote("mine").querySelector(".quote-gist").textContent.startsWith("第一行 粗體 很長") && !quote("mine").querySelector(".quote-all, .quote-go") && fold("mine").getAttribute("aria-expanded") === "false", quote("mine").textContent);
check("a message without words is quoted by its files", quote("to-files").querySelector(".quote-gist").textContent === "x.zip", quote("to-files").textContent);
scrolledTo.length = 0;
fold("mine").focus(); fold("mine").click();
const all = () => quote("mine").querySelector(".quote-all");
check("a tap opens all of it in place, and goes nowhere", fold("mine").getAttribute("aria-expanded") === "true" && all().textContent.endsWith("結尾") && all().textContent.includes("\n第二行") && !scrolledTo.length && !quote("mine").querySelector(".quote-gist"), quote("mine").textContent.slice(-80));
check("only ever text, also when open", all().textContent.includes(EVIL) && !all().children.length);
check("by keyboard: buttons, none in another, the focus stays, and the long text can be scrolled", w.document.activeElement === fold("mine") && !quote("mine").querySelector("button button") && [...quote("mine").querySelectorAll("button")].length === 2 && all().tabIndex === 0 && !all().closest("button"));
fold("r2").click();
check("a short one opens too, with the way to the original", quote("r2").querySelector(".quote-go")?.textContent === "跳到原訊息");
all().scrollTop = 90;
const row = li("mine");
await reread();
check("open stays open when the page is read again, the row untouched", li("mine") === row && fold("mine").getAttribute("aria-expanded") === "true");
T.messages.find((m) => m.id === "mine").body = "看這段，改過"; T.messages.push(human("later", "新的", 0));
await reread();
check("and in a row that is drawn anew, at the line that was read", li("later") && li("mine") !== row && all()?.scrollTop === 90, all()?.scrollTop);
fold("mine").click();
check("a second tap folds it, the focus stays", !all() && fold("mine").getAttribute("aria-expanded") === "false" && w.document.activeElement === fold("mine"));
fold("mine").click(); all().click();
check("a tap on the text folds it as well", !all());
fold("mine").click(); await go("dev"); await go("general");
check("another channel, and back: folded again", !all() && !quote("r2").querySelector(".quote-go"));

check("an original that is not there: said so, nothing to press", quote("to-lost")?.textContent === "原訊息已刪除或看不到了" && !quote("to-lost").querySelector("button") && li("to-lost").classList.contains("quoted"), quote("to-lost")?.textContent);
askedFor.length = 0;
await reread(); await reread();
check("and not asked for again at every read", !askedFor.includes("lost"), askedFor.join());
const known = app.S.quoted;
app.S.quoted = new Map(); app.renderAll();
check("not read yet is not called deleted", !quote("to-lost") && !quote("q2"));
app.S.quoted = known; app.renderAll();
{
  T.messages.push(human("to-lost-2", "還有這個", 0, { reply_to_id: "lost-2" }));
  let release; const gate = new Promise((r) => { release = r; });
  reads = gate; answersOnly = true; // the messages come, those they answer are on the way
  const pending = app.loadChannel(); await wait(20); app.S.quoted = new Map(); // another read was faster
  reads = null; answersOnly = false; release(); await pending; app.renderAll();
  check("nor is one that was known when another read comes in between", askedFor.includes("lost-2") && quote("to-lost-2")?.classList.contains("gone") && quote("q2")?.textContent.includes("部署計畫"), quote("q2")?.textContent);
}

reply("long"); type("body", "@muse 送出中"); await submit();
const sent = inserts.at(-1), out = `out-${sent.idempotency_key}`;
check("a message on its way has the same card", quote(out)?.querySelector(".quote-gist")?.textContent.startsWith("第一行") && fold(out).getAttribute("aria-expanded") === "false", li(out)?.textContent);
fold(out).click();
check("which opens", quote(out).querySelector(".quote-all").textContent.endsWith("結尾") && !!quote(out).querySelector(".quote-go"));
T.messages.push(human("sent", sent.body, 0, { reply_to_id: "long", idempotency_key: sent.idempotency_key }));
await reread();
check("and stays open once it is there", !li(out) && fold("sent").getAttribute("aria-expanded") === "true");

// ---- the mark ----
const clock = Date.now; let ahead = 0; Date.now = () => clock() + ahead;
const act = (kind, on = $("messages")) => on.dispatchEvent(new w.Event(kind, { bubbles: true }));
const lit = () => [...$("messages").querySelectorAll(".found")].map((x) => x.dataset.id).join();
jump("r2"); await wait(50);
act("wheel"); act("pointerdown"); act("keydown");
check("the mark stays for some seconds, whatever is done", lit() === "q1", lit());
ahead += 60000; act("scroll"); app.renderAll(); await reread();
check("then until the person does something: the page's own scrolling and drawing don't count", lit() === "q1", lit());
act("pointerdown", li("q1").querySelector(".text"));
check("nor does pressing the message itself", lit() === "q1", lit());
w.document.dispatchEvent(new w.Event("visibilitychange")); act("wheel");
check("back from another tab it is seen for some seconds first", lit() === "q1", lit());
for (const [kind, on] of [["wheel"], ["touchmove", li("q1").querySelector(".text")], ["pointerdown"], ["keydown", $("body")]]) {
  jump("r2"); await wait(20); ahead += 3100;
  const marked = li("q1"), before = lit(); act(kind, on?.isConnected === false ? marked.querySelector(".text") : on);
  const after = lit(); app.renderAll();
  check(`${kind} ends it, on the very row, and drawing again doesn't bring it back`, before === "q1" && after === "" && lit() === "" && li("q1") === marked, `${before} | ${after} | ${lit()}`);
}
jump("r2"); jump("mine"); await wait(50);
check("two in a row: only the last is marked", lit() === "long", lit());
{
  ahead += 3100;
  let release; reads = new Promise((r) => { release = r; }); jump("q2"); await wait(20);
  act("wheel"); reads = null; release(); await wait(300);
  check("what is done while it is being read doesn't end it", lit() === "old-plan", lit());
  $("old-latest").click(); await wait(400);
  reads = new Promise((r) => { release = r; }); $("toast").hidden = true; jump("q2"); await wait(20);
  $("to-latest").click(); reads = null; release(); await wait(400);
  check("going to the latest meanwhile wins, without a word", li("q1") && !li("old-plan") && $("toast").hidden && lit() === "", `${lit()} ${$("toast").textContent}`);
}
reads = Promise.reject(new Error("Failed to fetch")); reads.catch(() => {}); jump("q2"); await wait(100); reads = null;
check("a jump that fails says so", !$("toast").hidden && $("toast").textContent.includes("連不到") && lit() === "", $("toast").textContent);
await reread();
check("and the next read stays where the person is", li("q1") && !li("old-plan") && $("old-note").hidden);
const plan = T.messages.splice(T.messages.findIndex((m) => m.id === "old-plan"), 1)[0]; $("toast").hidden = true;
jump("q2"); await wait(400);
check("a message that is gone by now: that is said too", !$("toast").hidden && $("toast").textContent === "原訊息已刪除或看不到了" && lit() === "", $("toast").textContent);
Date.now = clock; T.messages = fixed; await go("dev"); await go("general");

// Heights and colours need a browser; the rules they come from are here.
const css = fs.readFileSync(dir + "style.css", "utf8"), rule = (s) => css.split("\n").find((l) => l.startsWith(`${s} {`)) ?? "";
const colour = (s, name) => { const v = new RegExp(`[; {]${name}: ([^;]+);`).exec(s)?.[1] ?? ""; return /^var\((--[\w-]+)\)$/.test(v) ? new RegExp(`${v.slice(4, -1)}: (#\\w+)`).exec(css)[1] : v; };
const light = (hex) => { const h = hex.length === 4 ? hex.replace(/\w/g, "$&$&") : hex; return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((n, c, i) => n + c * [.2126, .7152, .0722][i], 0); };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
const card = colour(rule(".quote"), "background");
check("the card has a colour of its own, and its words 4.5:1 on it", ![colour(rule("body"), "background"), colour(rule(".msg.me > .text"), "background"), colour(rule(".msg:not(.me) > .text"), "background")].includes(card)
  && [colour(rule(".quote"), "color"), colour(rule(".quote-all"), "color"), colour(rule(".quote .quote-go"), "color")].every((c) => contrast(c, card) >= 4.5), card);
check("folded it is two lines, open it is only so high and scrolls", /-webkit-line-clamp: 2;/.test(rule(".quote-gist")) && /max-height: /.test(rule(".quote-all")) && /overflow-y: auto/.test(rule(".quote-all")));
check("the mark fades", /transition: outline-color/.test(rule(".msg > :is(.text, .card, .attachments)")));

scrolledTo.length = 0;
jump("r2"); await wait(50);
check("the button in a quote goes to that message and marks it", scrolledTo.at(-1) === "q1" && li("q1").classList.contains("found") && $("old-note").hidden, scrolledTo.join());
check("before: the old message is not on the page", !li("old-plan"));
jump("q2"); await wait(400);
check("going there from the quote of an old message loads it with what followed", li("old-plan")?.classList.contains("found") && li("fill-0") && !li("q1") && scrolledTo.at(-1) === "old-plan", scrolledTo.join());
check("and says that these are older messages", !$("old-note").hidden && !$("to-latest").hidden);
$("old-latest").click(); await wait(400);
check("back to the latest", li("q1") && !li("old-plan") && $("old-note").hidden);

// ---- searching ----
$("search-open").click();
check("search opens", $("search-sheet").open);
const find = async (text) => { type("search-text", text); await wait(450); };
const found = () => [...$("search-results").querySelectorAll(".hit")];
await find("部署");
check("finds words inside Chinese text, newest first, in every channel, no notices", found().length === 2 && found()[0].textContent.includes("#dev") && found()[1].textContent.includes("#general"), $("search-results").textContent);
check("marks the words", found().every((b) => b.querySelector("mark")?.textContent === "部署"));
$("search-here").click(); await wait(450);
check("can look in this channel only", found().length === 1 && found()[0].textContent.includes("部署計畫"), $("search-results").textContent);
$("search-all").click(); await wait(450);
await find("計畫 上線");
check("several words must all be there, in any order", found().length === 1 && found()[0].querySelectorAll("mark").length === 2, $("search-results").textContent);
await find("100%");
check("signs are looked for as they are", found().length === 1 && searches.at(-1)[0] === "100%", JSON.stringify(searches.at(-1)));
await find(".*(");
check("also those that mean something in a pattern", found().length === 0 && $("search-note").textContent.includes("找不到"), $("search-note").textContent);
await find("FILLER 14");
check("capital or small letters are the same", found().length > 0 && found()[0].textContent.includes("filler 14"));
await find("filler");
check("many hits: the newest 50, and it says so", found().length === 50 && $("search-results").textContent.includes("最新的 50 則") && $("search-note").textContent.includes("最新的 50 則"), `${found().length} ${$("search-note").textContent}`);
const asked = searches.length;
await find("   ");
check("nothing typed: nothing asked, nothing shown", searches.length === asked && !found().length && $("search-note").textContent === "");
delays = [600, 0];
type("search-text", "早安"); await wait(350); type("search-text", "照這個"); await wait(900);
check("a slow answer to an earlier search is dropped", found().length === 1 && found()[0].textContent.includes("照這個計畫"), $("search-results").textContent);
refuse = "Failed to fetch"; await find("週五"); refuse = null;
check("a search that fails says so", !found().length && $("search-note").textContent.includes("連不到"), $("search-note").textContent);
await find("登入頁");
check("a hit is shown without the marks for bold", found()[0].textContent.includes("結論：先改登入頁"), $("search-results").textContent);
await find("**");
check("unless those are looked for", found().length === 1 && found()[0].querySelector("mark")?.textContent === "**", $("search-results").textContent);
await find("onerror");
check("a hit is only ever text", found().length === 1 && !$("search-results").querySelector("img"));
await find("dev 這邊");
reply("r1");
found()[0].click(); await wait(400);
check("tapping a hit opens its channel at the message", !$("search-sheet").open && $("channel-title").textContent === "# dev" && li("dev-1")?.classList.contains("found"), $("channel-title").textContent);
Date.now = () => clock() + 3100; act("keydown", $("body")); Date.now = clock;
check("and that mark ends the same way", lit() === "", lit());
check("a reply begun in the other channel is dropped, its @ too", $("reply-to").hidden && !$("body").value.includes("@orca"), $("body").value);

// ---- @all ----
const listed = () => { $("body").focus(); type("body", "@"); return [...$("mention-list").children]; };
check("no @all where there are not two bots to wake", !listed().some((b) => b.textContent.includes("@all")));
type("body", "");
await go("general");
const first = listed()[0];
check("@all is offered first, with how many it wakes", first?.textContent === "@@all叫醒 2 個 bot", first?.textContent);
first.click();
check("tapping it writes it", $("body").value === "@all ", $("body").value);
check("before sending: how many it wakes and who has to be named", !$("all-note").hidden && $("all-note").textContent.includes("2") && $("all-note").textContent.includes("@boss"), $("all-note").textContent);
type("body", "@allies hi");
check("only for @all itself", $("all-note").hidden);
check("@all stands out in a person's message, not in a bot's, where it wakes nobody", li("everyone").querySelector(".at-bot")?.textContent === "@all" && !li("bot-all").querySelector(".at-bot"));

// ---- jumping: channels, bots and what the page can do ----
const seen = (ago) => ({ workspace_id: WS, status: "active", last_poll_at: iso(ago), last_heartbeat_at: iso(ago), version: "botdle-py/1", capabilities: [], paired_at: iso(9999) });
T.connectors = [{ id: "c1", agent_id: "a1", ...seen(5000) }, { id: "c2", agent_id: "a2", ...seen(5), self_status: "busy" }, { id: "c4", agent_id: "a4", ...seen(5) }];
T.channels.push(...["alpha", "beta", "gamma"].map((name, i) => ({ id: `ch${i + 3}`, name, workspace_id: WS, hop_limit: 10 })));
w.dispatchEvent(new w.Event("online")); await wait(600);
await go("general"); type("body", "");
const press = (key, x = {}, on = $("search-text")) => { const e = new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...x }); on.dispatchEvent(e); return e; };
const titles = () => [...$("search-list").querySelectorAll("[role=group]")].map((g) => w.document.getElementById(g.getAttribute("aria-labelledby")).textContent).join();
const rows = (what = "") => [...$("search-list").querySelectorAll(".hit")].filter((r) => r.id.startsWith(`hit-${what}`));
const texts = (what) => rows(what).map((r) => r.textContent);
const picked = () => { const on = $("search-list").querySelectorAll('[aria-selected="true"]'); return on.length === 1 && on[0].id === $("search-text").getAttribute("aria-activedescendant") ? on[0] : null; };
const open = () => { if (!$("search-sheet").open) press("k", { ctrlKey: true }, w.document.body); };

open();
check("after going to a message, the search that found it is still there", $("search-text").value === "dev 這邊");
press("k", { ctrlKey: true });
$("new-open").click(); press("k", { ctrlKey: true }, w.document.body);
check("not over another sheet", !$("search-sheet").open); $("new-sheet").open = false;
check("Ctrl-K opens the panel, and closes it", press("k", { ctrlKey: true }, w.document.body).defaultPrevented && $("search-sheet").open && (press("k", { ctrlKey: true }), !$("search-sheet").open));
open();
check("before typing: channels, bots, common functions", titles() === "頻道,Bot,常用功能" && $("search-text").value === "", titles());
check("4 channels, this one last and marked", texts("c").length === 4 && texts("c")[3].includes("general") && texts("c")[3].includes("目前頻道") && !texts("c").slice(0, 3).join().includes("目前"), texts("c").join("|"));
check("bots: online, then busy, then offline, with their state in words", rows("b").map((r) => r.id).join() === "hit-b-a4,hit-b-a2,hit-b-a3,hit-b-a1" && ["在線", "忙碌中", "還沒連上", "離線"].every((s, i) => texts("b")[i].includes(s)) && rows("b").every((r) => r.querySelector(".face")), texts("b").join("|"));
const parts = (r) => [...r.children].slice(2).map((x) => x.textContent).join("|");
check("a bot of this channel: what pressing the row does; its page has a button of its own", parts(rows("b")[1]) === "在訊息裡叫它" && rows("b")[1].parentElement.querySelector("button.hit-view")?.textContent === "查看", parts(rows("b")[1]));
check("a bot that is elsewhere: that it is, and apart from it what pressing does", parts(rows("b")[0]) === "不在這個頻道|查看" && !rows("b")[0].closest(".hit-pair"), parts(rows("b")[0]));
const hint = () => [...$("search-keys").children].filter((x) => !x.hidden).map((x) => x.textContent).join(" ");
check("the keys are shown when there is something to choose", hint() === "↑ ↓ 移動　Enter 選擇 Esc 關閉", hint());
check("nothing is marked before typing", !$("search-list").querySelector("mark"));
check("no signing out or language among the common functions", texts("f").length === 3 && !/登出|語言/.test(texts("f").join()), texts("f").join());
$("new-open").hidden = true; await find("");
check("a function whose button this person does not have is not offered", texts("f").length === 2 && !texts("f").join().includes("新增頻道"), texts("f").join()); $("new-open").hidden = false;
type("search-text", "登出");
check("found at once, without waiting for messages", texts("f").join() === "登出這台裝置" && titles() === "功能,訊息", titles());
for (const [q, want] of [["sign out", "登出這台裝置"], ["logout", "登出這台裝置"], ["語言", "切換語言：English"], ["language", "切換語言：English"], ["設定", "頻道設定 #general"], ["settings", "頻道設定 #general"], ["新增 bot", "新增 bot"], ["create channel", "新增頻道"], ["建立頻道", "新增頻道"]]) {
  type("search-text", q); check(`"${q}" finds ${want}`, texts("f").includes(want), texts("f").join());
}
type("search-text", "nguage"); check("not in the middle of an English word", !rows("f").length, texts("f").join());

// The words are marked in the names as they are in messages.
const marks = (r) => [...r.querySelectorAll("mark")].map((x) => x.textContent).join("|");
for (const [q, what, want] of [["ENE", "c", "ene"], ["#gen", "c", "gen"], ["# gen", "c", "gen"], ["orc", "b", "Orc|orc"], ["@orc", "b", "@orc"], ["r a", "b", "r|a|r|a"]]) {
  type("search-text", q); check(`"${q}" is marked`, rows(what).length === 1 && marks(rows(what)[0]) === want, rows(what).map(marks).join(" / "));
}
type("search-text", "#"); check("# alone finds the channels and marks nothing", rows("c").length > 1 && !rows("c").some(marks) && rows("c").some((r) => r.querySelector(".hit-name").textContent === "general"));

// The answer for messages comes late: what is above keeps its place and its nodes.
delays = [300]; type("search-text", "a"); const before = rows(), on = picked(); await wait(900);
check("late messages come below, and nothing above is drawn again", rows("m").length > 0 && before.every((r, i) => rows()[i] === r) && titles().endsWith("訊息") && picked() === on && on, titles());

await find("general");
check("the first row is picked, and said to a screen reader", picked()?.id === "hit-c-ch1" && $("search-text").getAttribute("aria-expanded") === "true" && $("search-note").textContent === `找到 ${rows().length} 項`, $("search-note").textContent);
await find("dev");
press("ArrowDown"); const second = picked(); press("ArrowUp"); press("ArrowUp"); const last = picked();
check("the arrow keys go through every group and around", rows("c").length === 1 && rows("m").length === 1 && second === rows("m")[0] && last === rows("m")[0], last?.id);
press("ArrowDown");
for (const x of [{ isComposing: true }, { keyCode: 229 }]) press("Enter", x);
check("Enter that belongs to the input method chooses nothing", $("search-sheet").open && $("channel-title").textContent === "# general", $("channel-title").textContent);
press("ArrowDown", { isComposing: true });
check("nor do its arrow keys move", picked()?.id === "hit-c-ch2");
press("Enter"); await wait(400);
check("Enter goes to the channel", !$("search-sheet").open && $("channel-title").textContent === "# dev", $("channel-title").textContent);
open();
check("opened again it starts anew", $("search-text").value === "" && titles() === "頻道,Bot,常用功能");
await find("orca"); rows("b")[0].click();
check("a bot that is not in this channel: its page", $("bot-sheet").open && $("bot-title").textContent === "Orca" && !$("body").value.includes("@orca")); $("bot-sheet").open = false;
await go("general"); type("body", "");
open(); await find("orca"); rows("b")[0].click();
check("a bot of this channel: its @ goes into the box", !$("bot-sheet").open && $("body").value === "@orca " && w.document.activeElement === $("body"), $("body").value); type("body", "");
type("body", "早安，看一下"); $("body").focus(); $("body").setSelectionRange(2, 2);
open(); await find("orca"); $("body").setSelectionRange(0, 0); rows("b")[0].click(); // what Chrome does to the caret
check("where the caret was, not at the start", $("body").value.replace(/\s+/g, " ") === "早安 @orca ，看一下", $("body").value); type("body", "");
open(); await find("orca"); const view = rows("b")[0].parentElement.querySelector("button");
press("Enter", {}, view);
check("the keys on its button are for the button", $("search-sheet").open && $("body").value === "");
view.click();
check("and the button opens its page", view.textContent === "查看" && $("bot-sheet").open && $("bot-title").textContent === "Orca" && $("body").value === ""); $("bot-sheet").open = false;
open(); await find("建立"); press("Enter");
check("a function is done", $("new-sheet").open && !$("search-sheet").open); $("new-sheet").open = false;
for (const q of ["登出", "sign out", "語言", "language"]) {
  open(); type("search-text", q); const early = picked(); press("Enter"); await wait(450); press("Enter"); await wait(50);
  check(`"${q}" and Enter only searches`, rows("f").length === 1 && !early && !picked() && $("search-sheet").open && !signedOut && w.document.documentElement.lang === "zh-Hant", picked()?.id);
  rows("f")[0].dispatchEvent(new w.MouseEvent("mousemove", { bubbles: true })); press("Enter");
  check("also with the mouse resting on it", $("search-sheet").open && !signedOut && w.document.documentElement.lang === "zh-Hant");
}
T.messages.push(human("about-out", "怎麼登出？", 100), human("about-lang", "換個語言", 90));
open(); await find("登出");
check("the first message is picked instead", picked()?.id === "hit-m-about-out", picked()?.id);
delays = [300]; type("search-text", "登出"); press("ArrowDown"); const byHand = picked(); await wait(900);
check("one picked with the arrows stays picked when the messages come", byHand?.id === "hit-f-signout" && picked() === byHand && rows("m").length === 1, picked()?.id);
press("Enter"); await wait(50);
check("and then Enter signs out", signedOut === 1 && !$("search-sheet").open);
for (const [q, times] of [["sign out", 2], ["登出", 3]]) { open(); await find(""); type("search-text", q); press("ArrowDown"); press("Enter"); await wait(50); check(`"${q}", down and Enter signs out`, signedOut === times); }
open(); type("search-text", "語言"); press("ArrowDown"); press("Enter");
check("the language too", w.document.documentElement.lang === "en");
open(); type("search-text", "language"); press("ArrowDown"); press("Enter");
check("and back", w.document.documentElement.lang === "zh-Hant");
open(); await find("登出"); rows("f")[0].click(); await wait(50);
check("pressing the row signs out at once", signedOut === 4);
open(); await find("english"); rows("f")[0].click();
check("and switching the language", w.document.documentElement.lang === "en" && $("search-all").textContent === "All channels");
open(); await find("語言"); check("back again, found in either language", texts("f").join() === "Switch language: 繁體中文", texts("f").join()); rows("f")[0].click();

// ---- only this channel ----
open(); await find("dev"); $("search-here").click(); await wait(100);
check("only this channel: its messages and nothing else", $("search-here").getAttribute("aria-pressed") === "true" && $("search-all").getAttribute("aria-pressed") === "false" && !rows().length && $("search-here").textContent === "只找 #general");
const none = () => $("search-none").hidden ? null : $("search-none").textContent;
check("nothing found: says so, with one way on", none()?.includes("在 #general 找不到「dev」") && $("search-list").hidden && $("search-text").getAttribute("aria-expanded") === "false" && $("search-note").textContent === "在 #general 找不到「dev」" && $("search-none").querySelectorAll("button").length === 1, none());
check("nothing to choose: only how to close", hint() === "Esc 關閉", hint());
await find(""); check("nor before typing", hint() === "Esc 關閉" && none()?.includes("只會找 #general"), hint());
delays = [300]; type("search-text", "filler"); check("while it looks the keys stay", hint().includes("選擇")); await wait(900);
check("and with messages to choose from", rows("m").length > 1 && hint().includes("選擇"), hint());
refuse = "Failed to fetch"; await find("filler"); refuse = null;
check("a search that failed has nothing to choose either", !rows().length && hint() === "Esc 關閉", hint()); await find("dev");
$("search-none").querySelector("button").click(); await wait(100);
check("which looks in all channels", !none() && rows("c").length === 1 && rows("m").length === 1 && $("search-text").value === "dev");
await find("露營");
check("in all channels it clears the text", $("search-note").textContent === "找不到「露營」" && hint() === "Esc 關閉" && none()?.includes("清除文字"), none()); $("search-none").querySelector("button").click();
check("and the suggestions are back", $("search-text").value === "" && titles() === "頻道,Bot,常用功能" && $("search-clear").hidden);
await find(EVIL); check("what was typed is only ever text", !$("search-sheet").querySelector("img"));

// ---- what a hit shows ----
T.messages.push(human("last-year", "去年的部署", 400 * 86400)); await find("部署");
const whens = rows("m").map((r) => r.querySelector(".when").textContent), year = new Date().getFullYear(), sameYear = (ago) => new Date(Date.now() - ago * 1000).getFullYear() === year;
check("times: the day this year, with the year before that", (!sameYear(90000) || /^\d+\/\d+$/.test(whens[1])) && /^\d{4}\/\d+\/\d+$/.test(whens.at(-1)), whens.join());
await find("照這個計畫"); const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
check("today: the time only", Date.now() - midnight < 470000 || /:\d\d$/.test(rows("m")[0].querySelector(".when").textContent), rows("m")[0].textContent);
T.messages.push(bot("table", "a2", "行程如下\n\n| 地點 | 停車費 |\n|:---|---:|\n| 美術館 | 免費 |\n| 科博館 | **50 元** |", 310));
for (const q of ["行程", "停車費", "科博館", "50"]) { await find(q); const hit = rows("m").find((r) => r.id === "hit-m-table")?.querySelector(".hit-text").textContent; check(`a table found by "${q}" shows what is in it, without its lines`, hit === "行程如下 地點 停車費 美術館 免費 科博館 50 元", hit); }
await find("結論"); check("the sender's face and the channel", rows("m")[0].querySelector(".face") && rows("m")[0].querySelector(".pill").textContent === "#general");

const from_ = () => rows("m")[0].querySelector(".hit-head b").textContent;
check("a bot by its name", from_() === "Muse", from_());
T.messages.push(bot("from-gone", "a5", "臨別贈言", 300), bot("from-nobody", "a9", "查無此人", 290));
await find("臨別贈言"); check("also a deleted one, which it says", from_() === "Olga（已刪除的 bot）", from_());
await find("查無此人"); check("one that is not known is a bot", from_() === "bot", from_());
check("elsewhere it keeps its @", li("q3").querySelector(".quote b").textContent === "@orca", li("q3").querySelector(".quote")?.textContent);

// ---- signing out ----
// What the database wrote in Chinese is told in the language of the page; the same words from a person stay.
T.messages.push(human("ok", "已核准\nbudget is fine", 5, { type: "status", meta: { event: "approval_decided", status: "approved" } }), human("typed", "已核准\nbudget typed", 4), human("lost", "（這則訊息無法解密）", 3));
const { setLang } = await import(path.join(tmp, "i18n.js"));
setLang("en"); await app.loadChannel(); app.renderAll();
if ($("search-here").getAttribute("aria-pressed") === "true") $("search-here").click();
await find("budget");
const told = (id) => rows("m").find((r) => r.id === `hit-m-${id}`)?.querySelector(".hit-text").textContent;
check("English: a found decision is in English, what a person typed is as typed", /^Approved/.test(told("ok")) && /^已核准/.test(told("typed")), `${told("ok")} / ${told("typed")}`);
check("English: a message that can't be read says so in English", li("lost").querySelector(".text").textContent === "(This can't be read)", li("lost").textContent);
setLang("zh-Hant");
delays = [300]; $("search-here").click(); await wait(20);
authCb("SIGNED_OUT", null); await wait(500);
check("signing out leaves nothing that was searched or found, also when an answer comes later", $("search-text").value === "" && !$("search-jumps").textContent && !$("search-results").textContent && !$("search-none").textContent && !$("search-note").textContent, $("search-list").textContent);
press("k", { ctrlKey: true }, w.document.body);
check("and the shortcut does nothing then", !$("search-sheet").open);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
