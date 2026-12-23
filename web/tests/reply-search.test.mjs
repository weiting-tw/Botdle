// Replying to a message, searching, and @all: web/app.js with a mocked Supabase
// client that filters, sorts and limits like the real one.
//   cd web/tests && npm install jsdom@25 && node reply-search.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-reply-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
w.HTMLFormElement.prototype.requestSubmit = function () { this.dispatchEvent(new w.Event("submit", { cancelable: true })); };
const scrolledTo = [];
w.HTMLElement.prototype.scrollIntoView = function () { scrolledTo.push(this.dataset.id); };
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const human = (id, body, ago, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, created_at: iso(ago), hop: 0, reply_to_id: null, attachments: [], meta: {}, ...x });
const bot = (id, agent, body, ago, x = {}) => human(id, body, ago, { sender_kind: "agent", sender_user_id: null, sender_agent_id: agent, hop: 1, ...x });
const EVIL = `<img src=x onerror="boom()">`;
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [["a1", "orca", "Orca"], ["a2", "muse", "Muse"], ["a3", "boss", "Boss", { human_only: true }], ["a4", "away", "Away"]].map(([id, handle, display_name, x]) => ({ id, handle, display_name, workspace_id: WS, ...x })),
  connectors: [],
  channel_members: ["a1", "a2", "a3"].map((a, i) => ({ id: `m${i}`, kind: "agent", agent_id: a, channel_id: "ch1" })),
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
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [],
};
const inserts = [], searches = [], selected = [];
let refuse = null, delays = [];
function from(t) {
  let test = [], sort = null, max = Infinity;
  const q = { then: async (ok, no) => {
    let rows = structuredClone(T[t]).filter((r) => test.every((f) => f(r)));
    if (sort) rows.sort((a, b) => (a[sort[0]] < b[sort[0]] ? -1 : a[sort[0]] > b[sort[0]] ? 1 : 0) * (sort[1] ? 1 : -1));
    return Promise.resolve({ data: rows.slice(0, max), error: null }).then(ok, no);
  } };
  const has = (k, f) => (r) => !(k in r) || f(r[k]);
  q.select = (columns) => { if (t === "messages") selected.push(columns); return q; };
  q.eq = (k, v) => { test.push(has(k, (x) => x === v)); return q; };
  q.neq = (k, v) => { test.push(has(k, (x) => x !== v)); return q; };
  q.in = (k, v) => { test.push(has(k, (x) => v.includes(x))); return q; };
  q.gte = (k, v) => { test.push(has(k, (x) => x >= v)); return q; };
  q.gt = (k, v) => { test.push(has(k, (x) => x > v)); return q; };
  q.lte = (k, v) => { test.push(has(k, (x) => x <= v)); return q; };
  q.order = (k, { ascending = true } = {}) => { sort = [k, ascending]; return q; };
  q.limit = (n) => { max = n; return q; };
  q.insert = (row) => { q.then = async (ok, no) => { const no_ = refuse; await wait(30); if (no_) return Promise.resolve({ data: null, error: new Error(no_) }).then(ok, no); inserts.push(row); return Promise.resolve({ data: null, error: null }).then(ok, no); }; return q; };
  return q;
}
// public.search_messages: every word in the text, any case, newest first.
async function rpc(name, { p_workspace_id, p_words, p_channel_id, p_limit }) {
  if (name !== "search_messages") throw new Error(name);
  const late = delays.shift();
  searches.push(p_words);
  if (late) await wait(late);
  if (refuse) return { data: null, error: new Error(refuse) };
  const rows = T.messages.filter((m) => m.workspace_id === p_workspace_id && m.sender_kind !== "system" && (!p_channel_id || m.channel_id === p_channel_id)
    && p_words.every((word) => m.body.toLowerCase().includes(word.toLowerCase())));
  return { data: structuredClone(rows).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, p_limit), error: null };
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, rpc,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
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
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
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
check("if sending fails, the text and the reply come back", $("body").value === "try" && !$("reply-to").hidden && $("reply-to").textContent.includes("I was here"));
const go = async (name) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await wait(400); };
reply("r1"); refuse = "nope"; type("body", "@orca try"); submit(); await go("dev"); refuse = null;
check("it does not come back in a channel opened meanwhile", $("reply-to").hidden && $("body").value === "@orca try", $("body").value);
await go("general"); type("body", "");
reply("evil");
check("quoted text is only ever text", $("reply-to").textContent.includes(EVIL) && !$("reply-to").querySelector("img"));

check("messages are read by the column that gives the text in the clear, never the stored one", selected.length > 0 && selected.every((c) => /(^|,)body:body_text(,|$)/.test(c) && !/\*|(^|,)body(_enc)?(,|$)/.test(c)), selected[0]);

// ---- quotes ----
const quote = (id) => li(id).querySelector(".quote");
check("a person's reply shows what it answers", quote("q3")?.textContent.includes("@orca") && quote("q3").textContent.includes(EVIL) && !quote("q3").querySelector("img"), li("q3").textContent);
check("a bot's answer right under the question shows no quote", !quote("r1"));
check("one further down does", quote("r2")?.textContent.includes("什麼時候上線"), li("r2").textContent);
check("a message that is no longer loaded is quoted too", quote("q2")?.textContent.includes("部署計畫"), li("q2").textContent);
scrolledTo.length = 0;
quote("r2").click(); await wait(50);
check("tapping a quote goes to that message and marks it", scrolledTo.at(-1) === "q1" && li("q1").classList.contains("found") && $("old-note").hidden, scrolledTo.join());
check("before: the old message is not on the page", !li("old-plan"));
quote("q2").click(); await wait(400);
check("tapping the quote of an old message loads it with what followed", li("old-plan")?.classList.contains("found") && li("fill-0") && !li("q1") && scrolledTo.at(-1) === "old-plan", scrolledTo.join());
check("and says that these are older messages", !$("old-note").hidden && !$("to-latest").hidden);
$("old-latest").click(); await wait(400);
check("back to the latest", li("q1") && !li("old-plan") && $("old-note").hidden);

// ---- searching ----
$("search-open").click();
check("search opens", $("search-sheet").open);
const find = async (text) => { type("search-text", text); await wait(450); };
const found = () => [...$("search-results").querySelectorAll("li button")];
await find("部署");
check("finds words inside Chinese text, newest first, in every channel, no notices", found().length === 2 && found()[0].textContent.includes("#dev") && found()[1].textContent.includes("#general"), $("search-results").textContent);
check("marks the words", found().every((b) => b.querySelector("mark")?.textContent === "部署"));
$("search-here").click(); await wait(450);
check("can look in this channel only", found().length === 1 && found()[0].textContent.includes("部署計畫"), $("search-results").textContent);
$("search-here").click(); await wait(450);
await find("計畫 上線");
check("several words must all be there, in any order", found().length === 1 && found()[0].querySelectorAll("mark").length === 2, $("search-results").textContent);
await find("100%");
check("signs are looked for as they are", found().length === 1 && searches.at(-1)[0] === "100%", JSON.stringify(searches.at(-1)));
await find(".*(");
check("also those that mean something in a pattern", found().length === 0 && $("search-note").textContent.includes("找不到"), $("search-note").textContent);
await find("FILLER 14");
check("capital or small letters are the same", found().length > 0 && found()[0].textContent.includes("filler 14"));
await find("filler");
check("many hits: the newest 50, and it says so", found().length === 50 && $("search-note").textContent.includes("50"), `${found().length} ${$("search-note").textContent}`);
const asked = searches.length;
await find("   ");
check("nothing typed: nothing asked, nothing shown", searches.length === asked && !found().length && $("search-note").textContent !== "");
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
check("a reply begun in the other channel is dropped, its @ too", $("reply-to").hidden && !$("body").value.includes("@orca"), $("body").value);

// ---- @all ----
check("no @all where there are not two bots to wake", ![...$("mention-chips").children].some((b) => b.textContent.includes("@all")));
await go("general");
const chip = [...$("mention-chips").children].find((b) => b.textContent.includes("@all"));
check("@all is offered first, with how many it wakes", chip && chip === $("mention-chips").firstElementChild && chip.textContent.includes("2"), $("mention-chips").textContent);
type("body", ""); chip.click();
check("tapping it writes it", $("body").value === "@all ", $("body").value);
check("before sending: how many it wakes and who has to be named", !$("all-note").hidden && $("all-note").textContent.includes("2") && $("all-note").textContent.includes("@boss"), $("all-note").textContent);
type("body", "@allies hi");
check("only for @all itself", $("all-note").hidden);
check("@all stands out in a person's message, not in a bot's, where it wakes nobody", li("everyone").querySelector(".at-bot")?.textContent === "@all" && !li("bot-all").querySelector(".at-bot"));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
