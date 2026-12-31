// A table that is a day's plan, drawn as a timeline: which tables are one, what is
// in it, and that it stays the same words. web/app.js with a mocked Supabase
// client. How it looks is not checked here: jsdom has no layout.
//   cd web/tests && npm install jsdom@25 && node itinerary.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-itinerary-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
globalThis.getSelection = () => w.getSelection();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = function () {};
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const WS = "ws1", U = "u1";

const md = (...rows) => [rows[0], rows[0].map(() => "---"), ...rows.slice(1)].map((r) => `| ${r.join(" | ")} |`).join("\n");
const HEAD = ["時間", "地點", "交通", "備註"], ROW = ["14:00", "國美館", "公車", "免費"];
const plan = (n, rows = 2, head = HEAD) => md(head.slice(0, n), ...Array.from({ length: rows }, () => ROW.slice(0, n)));
const at = (time, place = "科博館") => md(["時間", "地點"], [time, place], ["16:00", "歌劇院"]);
const row = (...cells) => md(HEAD, cells, ROW);

// One. Each is also sent with another word for its heading: an ordinary table to compare it with.
const yes = {
  "headed 時間": plan(2), "headed Time": plan(2, 2, ["Time", "Place"]),
  ...Object.fromEntries(["10:00", "9:30", "09:30", "00:00", "23:59", "24:00", "10:00–12:00", "10:00-12:00", "10:00—12:00", "10:00~12:00", "10:00～12:00", "10:00 – 12:00", "10:00 - 12:00",
    "10:00 AM", "9:30pm", "12:15 p.m.", "01:30 PM", "10:00 AM – 1:30 PM", "9:30am-11:00am", "10:00–11:30 AM"].map((t) => [`a time like ${t}`, at(t)])),
  ...Object.fromEntries(["地點", "景點", "地方", "行程", "活動", "Place", "Location", "Stop", "Activity"].map((h) => [`its places under ${h}`, plan(3, 2, ["時間", h, "備註"])])),
  "3 columns": plan(3), "4 columns": plan(4), "20 rows": plan(2, 20),
  "lined up with spaces": "時間      地點      備註\n09:30     看展      票已訂\n12:00     野餐      帶水",
  "in a ``` block": "```\n" + plan(3) + "\n```",
  "rows shorter than the heading": md(HEAD, ["10:00", "科博館"], ["14:00", "國美館", "公車"]),
};
// Not one: each is a single step away from it.
const no = {
  ...Object.fromEntries(["日期", "時間點", "開始時間", "Times", "time", "**時間**", ""].map((h) => [`headed "${h}"`, plan(2, 2, [h, "地點"])])),
  ...Object.fromEntries(["10:00:01", "24:01", "25:00", "10:60", "10:5", "100:00", "13:00 PM", "0:30 AM", "12:60 PM", "15:00 之後", "約 15:00", "", "2026-12-24 10:00", "10", "10 AM", "10.00", "10：00", "10:00–", "–10:00", "10:00–12", "10:00–12:00–14:00", "10:00–25:00", "10:00 12:00", "10:00<br>12:00", "**10:00**", "早上"]
    .map((t) => [`a cell "${t}"`, at(t)])),
  // A timeline does not show the second heading, and these say nothing without it.
  ...Object.fromEntries([["週一", "週二", "週三"], ["氣溫（°C）", "降雨機率"], ["事件"], ["地點數"], ["**地點**"], [""], ["place"]].map((h) => [`headed 時間 and "${h.join(", ")}"`, plan(1 + h.length, 2, ["時間", ...h])])),
  "headed Time, Errors, p95": plan(3, 2, ["Time", "Errors", "p95"]),
  "the last cell no time": md(["時間", "地點"], ["10:00", "科博館"], ["14:00", "國美館"], ["晚上", "回家"]),
  "5 columns": plan(5, 2, [...HEAD, "費用"]), "1 row": plan(2, 1), "21 rows": plan(2, 21),
  "a row longer than the heading": md(["時間", "地點"], ["10:00", "科博館", "公車"], ["14:00", "國美館"]),
  "a row without a place": at("10:00", ""), "a row that is only a time": "| 時間 | 地點 |\n|---|---|\n| 10:00 |\n| 14:00 | 國美館 |",
  "time in the second column": md(["地點", "時間"], ["科博館", "10:00"], ["國美館", "14:00"]),
};
const FAMILY = "👨\u200d👩\u200d👧\u200d👦", LONG = "🦕" + "\u0301".repeat(40);
// The cell for the place, and the emoji that goes to its right.
const lifted = { "🦕 科博館": "🦕", "🦕科博館": "🦕", [`${FAMILY} 樂園`]: FAMILY, "🇹🇼 總統府": "🇹🇼", "👋🏽 集合": "👋🏽", "🖼\ufe0f 國美館": "🖼\ufe0f", "🖼 國美館": "🖼", "☕ 咖啡": "☕", "☀\ufe0f 海邊": "☀\ufe0f", "1\ufe0f\u20e3 第一站": "1\ufe0f\u20e3",
  "**🦕 科博館**": "🦕", "🦕 **科博館** 二樓": "🦕", "🦕 科博館 🎭": "🦕", "🦕 科博館<br>二樓": "🦕", "🦕 @scout": "🦕", "🦕 `A1`": "🦕" };
const kept = ["科博館", "科博館 🦕", "1 號店", "© 書店", "✈ 松山", "# 標題", "* 星", "🦕", "🦕<br>", "🦕 <br>", "🄰 出口", "**🦕**", "**🦕** 科博館", "**🦕**館", "**🦕 館", "**🦕<br>館**", "🦕<br>科博館", "`🦕` 館", "\u0600🦕 館", "\u0600☀\ufe0f 館", `${LONG} 館`];
const HTML = ['<img src=x onerror=alert(1)>', "<script>alert(1)</script>", '"><svg onload=alert(1)>', "[y](javascript:alert(1))", "javascript:alert(1)", "' onclick='x", "&lt;b&gt;&amp;", "\u202e\u2066abc\u2069\u202c", "a\u0007\u001b[31mb", "__proto__"];
const LINKS = row("10:00", "🦕 **科博館** @scout", "看 https://example.com/a?b=1", "`A1` 櫃台<br>**先訂票**");
const EMPTY = row("10:00", "科博館", "", "🎫 免費");
const INTRO = "週六這樣走：", TRIP = md(["時間", "地點", "備註"], ...Array.from({ length: 9 }, (_, i) => [`${9 + i}:00`, `🎭 第 ${i + 1} 站`, i ? "" : "**先訂票**"]));
const para = (n, name) => Array.from({ length: n }, (_, i) => `${name} ${i + 1} 行`).join("\n");

const messages = [], sent = {};
const say = (body, x = {}) => {
  const id = `m${messages.length}`;
  messages.push({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body, hop: 1, reply_to_id: null, attachments: [], meta: {}, created_at: new Date(Date.now() - 900000 + messages.length * 1000).toISOString(), ...x });
  return id;
};
const ME = { sender_kind: "human", sender_user_id: U, sender_agent_id: null, hop: 0 };
const plainOf = (body) => body.replace("時間", "時刻").replace("Time", "Hour");
const both = (body) => ({ id: say(body), twin: say(plainOf(body)) });
for (const k in yes) sent[k] = both(yes[k]);
for (const k in no) sent[k] = say(no[k]);
for (const c of [...Object.keys(lifted), ...kept]) sent[c] = both(at("10:00", c));
const evil = HTML.map((x) => [x, both(row("10:00", x, x, x)), both(md(["時間", "地點", x, x], ROW, ROW)), say(at(x)), both(row("10:00", `🦕 ${x}`, "", ""))]);
const links = both(LINKS), empty = both(EMPTY), marked = say(md(["時間", "地點", "🦕 **交通**", ""], ROW, ROW));
const CALLS = md(["時間", "地點", "@Bo 帶"], ["10:00", "科博館", "水"], ["14:00", "國美館", "票"]), called = say(CALLS, { mentioned_people: [{ id: U, at: [...CALLS.slice(0, CALLS.indexOf("@Bo"))].length, len: 3 }] });
const ruled = say("| 時間 | 地點 | 備註 |\n|---|:---:|--:|\n| 10:00 | 科博館 | 票 |\n| 14:00 | 國美館 | 票 |");
const headless = say("10:00\t科博館\t票\n14:00\t國美館\t票\n16:00\t歌劇院\t票");
const first = say(`${INTRO}\n\n${TRIP}\n\n${para(8, "細節")}\n\n結尾。`), hidden = say(`${INTRO}\n\n${para(8, "細節")}\n\n${TRIP.replaceAll("**", "")}\n\n${para(8, "其他")}\n\n結尾。`);
const mine = say(TRIP, ME), quoting = say("好", { ...ME, reply_to_id: first });

const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }], messages, workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
};
function from(t) {
  const rows = structuredClone(T[t] ?? []);
  if (t === "messages") rows.reverse();
  const q = { then: (ok, no) => Promise.resolve({ data: rows, error: null }).then(ok, no) };
  for (const k of ["select", "gte", "is", "gt", "lte", "order", "limit", "eq", "in"]) q[k] = () => q;
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({ from, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {} }) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { S, renderAll, tableAt, tableView, setLang };";
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
const app = await import(path.join(tmp, "app.mjs"));
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(600);

const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const text = (id) => w.document.querySelector(`#messages [data-id="${id}"] .text`);
const card = (id) => text(id).querySelector(".table.itinerary");
const cells = (id) => [...text(id).querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const count = (id, what) => text(id).querySelectorAll(what).length;
const OURS = "[role]:not(.at-bot), [data-label], .hours, .picture";
const ordinary = (id) => !!text(id).querySelector(".table") && !count(id, `.itinerary, ${OURS}`);
// The words, and what they are made of, are those of the ordinary table.
const agree = ({ id, twin }) => !!card(id) && ordinary(twin) && same(cells(id), cells(twin)) && ["b", "a", "code", "br", ".at-bot"].every((x) => count(id, x) === count(twin, x));
const seen = ({ id, twin }) => JSON.stringify([cells(id), cells(twin), text(id).innerHTML.slice(0, 300)]);

// ---- which tables are one ----
for (const k in yes) check(`a timeline: ${k}`, agree(sent[k]) && count(sent[k].id, "td > .hours") === cells(sent[k].id).length, seen(sent[k]));
for (const k in no) check(`stays a table: ${k}`, ordinary(sent[k]), text(sent[k]).innerHTML.slice(0, 200));
check("one column is none, whatever it is", !count(say1("| 時間 |\n|---|\n| 10:00 |\n| 14:00 |"), `.itinerary, ${OURS}`));
check("nor are rows without a heading", ordinary(headless) && !count(headless, "th"));
function say1(body) { const id = say(body); app.S.messages = [...app.S.messages, messages.at(-1)]; app.renderAll(); return id; }

// ---- the emoji ----
const picture = (id) => [...text(id).querySelectorAll("td:nth-child(2) > .picture")].map((x) => x.textContent).join();
for (const [c, sign] of Object.entries(lifted)) check(`${JSON.stringify(c)}: its emoji is the picture`, picture(sent[c].id) === sign && agree(sent[c]), seen(sent[c]));
for (const c of kept) check(`${JSON.stringify(c.slice(0, 20))}: no picture`, !count(sent[c].id, ".picture") && agree(sent[c]), seen(sent[c]));

// ---- what is in it ----
const labels = (id) => [...text(id).querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.getAttribute("data-label")));
check("the third and fourth say what they are", same(labels(sent["4 columns"].id), [[null, null, "交通", "備註"], [null, null, "交通", "備註"]]), JSON.stringify(labels(sent["4 columns"].id)));
check("an empty one does not", agree(empty) && same(labels(empty.id)[0], [null, null, null, "備註"]), JSON.stringify(labels(empty.id)));
check("an emoji in a note stays in the note", !count(empty.id, ".picture") && cells(empty.id)[0][3] === "🎫 免費");
check("nor what a short row lacks", same(labels(sent["rows shorter than the heading"].id), [[null, null, null], [null, null, "交通", null]]), JSON.stringify(labels(sent["rows shorter than the heading"].id)));
check("a label has no marks in it, and an empty heading makes none", same(labels(marked)[0], [null, null, "🦕 交通", null]), JSON.stringify(labels(marked)));
check("the heading is left as it was", !count(marked, "th .picture, th .hours, th[data-label]") && text(marked).querySelector("th:nth-child(3)").textContent === "🦕 交通");
check("a person called in a heading is a name in the label too", labels(called).length === 2 && labels(called).every((r) => r[2] === text(called).querySelector("th:nth-child(3)").textContent && /^@[^\ud800-\udfff]+ 帶$/.test(r[2])), JSON.stringify(labels(called)));
check("links, bold, code, <br> and @names work inside", agree(links) && text(links.id).querySelector("td:nth-child(3) a")?.href === "https://example.com/a?b=1" && count(links.id, "td .at-bot") === 1 && count(links.id, "td:nth-child(2) b") === 1 && count(links.id, "td:nth-child(4) :is(b, code, br)") === 3, text(links.id).innerHTML);
{
  const r = text(links.id).querySelector("tbody tr"), kinds = (s) => [...text(links.id).querySelectorAll(s)].map((n) => n.getAttribute("role"));
  check("read in order: time, place, notes", same([...r.children].map((c) => c.textContent), ["10:00", "🦕 科博館 @scout", "看 https://example.com/a?b=1", "A1 櫃台先訂票"]), r.textContent);
  check("and as a table: every part says what it is", same(["table", "thead, tbody", "tr", "th", "td"].map((s) => [...new Set(kinds(s))].join()), ["table", "rowgroup", "row", "columnheader", "cell"]) && count(links.id, 'th[scope="col"]') === 4 && !count(sent["rows shorter than the heading"].id, "td:not([role=cell])"));
}
check("the columns keep the side the text gives them", !!card(ruled) && count(ruled, "td.mid") === 2 && count(ruled, "td.end") === 2);

// ---- never HTML ----
const ALLOWED = ["class", "role", "scope", "data-label"];
for (const [x, body, head, time, pic] of evil) {
  const ids = [body.id, head.id, time, pic.id], bad = ids.flatMap((id) => [...text(id).querySelectorAll(".table, .table *")].filter((n) => !["DIV", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SPAN"].includes(n.tagName) || [...n.attributes].some((a) => !ALLOWED.includes(a.name))));
  check(`${JSON.stringify(x)} is text, wherever it stands`, !bad.length && agree(body) && agree(head) && ordinary(time) && agree(pic) && picture(pic.id) === "🦕" && cells(body.id)[0][1] === x && text(body.id).querySelector("th:nth-child(3)").textContent === "交通" && labels(head.id)[0][2] === x && cells(time)[0][0] === x, bad[0]?.outerHTML ?? seen(body));
}

// ---- the same each time ----
// With only these in the channel, for the rest is slow to draw over and over.
const few = [first, hidden, mine, quoting, links.id, links.twin, sent["headed 時間"].id, sent["3 columns"].id, sent["5 columns"]];
app.S.messages = app.S.messages.filter((m) => few.includes(m.id)); app.renderAll();
const drawn = card(first).outerHTML;
const button = (id) => w.document.querySelector(`#messages [data-id="${id}"] .fold-btn`);
check("in a folded message it is there whole", !!button(first) && count(first, ".itinerary tbody tr") === 9 && !text(first).textContent.includes("細節 8 行"));
check("or not at all", !!button(hidden) && !count(hidden, ".table") && !text(hidden).textContent.includes("站"), text(hidden).textContent);
button(first).click(); button(hidden).click();
check("opened, it is the same one", text(first).textContent.includes("細節 8 行") && card(first).outerHTML === drawn && count(hidden, ".itinerary tbody tr") === 9);
const old = card(first); button(first).click();
check("and folded again", card(first) !== old && card(first).outerHTML === drawn);
check("a person's is drawn the same", card(mine)?.outerHTML === drawn, text(mine).innerHTML.slice(0, 200));
// (Without what @names say when pointed at: that is translated.)
const every = () => [...w.document.querySelectorAll("#messages .table")].map((x) => x.outerHTML.replace(/ title="[^"]*"/g, "")).join("\n"), was = every();
app.renderAll();
check("drawn again, nothing changes", every() === was);
app.setLang("en"); await wait(50);
check("nor in another language", w.document.documentElement.lang === "en" && every() === was, w.document.documentElement.lang);
app.setLang("zh-Hant"); await wait(50);
const quote = w.document.querySelector(`#messages [data-id="${quoting}"] .quote`)?.textContent ?? "";
check("a quote of it reads as words", quote.includes("時間 地點 備註 9:00 🎭 第 1 站") && !/[|*]|---/.test(quote), quote);

// ---- copied ----
const chosen = w.getSelection();
let whileRead = null; // how many timelines there are when the words are taken
// jsdom takes nearly every node for partly chosen.
w.Selection.prototype.containsNode = function (n, partly) { return partly && !!this.rangeCount && this.getRangeAt(0).intersectsNode(n); };
const asWords = w.Selection.prototype.toString;
w.Selection.prototype.toString = function () { whileRead = w.document.querySelectorAll(".itinerary").length; return asWords.call(this); };
const copy = (on) => {
  const e = new w.Event("copy", { bubbles: true, cancelable: true }), got = {};
  e.clipboardData = { setData: (k, v) => { got[k] = v; } };
  whileRead = null; on.dispatchEvent(e);
  return { got, ours: e.defaultPrevented };
};
const select = (a, b = a) => { chosen.removeAllRanges(); const r = w.document.createRange(); r.setStartBefore(a); r.setEndAfter(b); chosen.addRange(r); };
const cards = () => w.document.querySelectorAll(".itinerary").length, total = cards();
{
  select(text(links.id));
  const { got, ours } = copy(text(links.id)), box = w.document.createElement("div");
  box.innerHTML = got["text/html"];
  check("copied: its words and nothing else", ours && got["text/plain"] === text(links.id).textContent && !got["text/plain"].includes("交通10") && got["text/plain"].split("交通").length === 2, JSON.stringify(got));
  check("taken while it is an ordinary table", whileRead === total - 1, `${whileRead} of ${total}`);
  check("for a document it is a table too", box.querySelectorAll(".table > table tr").length === 3 && !box.querySelector(".itinerary"), got["text/html"]);
  check("and it is a timeline again", !!card(links.id) && cards() === total && text(links.id).querySelector(".table").className === "table itinerary");
  select(text(sent["headed 時間"].id), text(sent["3 columns"].id)); copy(w.document.body);
  check("several at once", whileRead === total - 2 && cards() === total, whileRead);
  select(text(links.id).querySelector("tbody td:nth-child(2)"));
  const part = copy(text(links.id));
  check("only a part of one", part.ours && part.got["text/plain"] === "🦕 科博館 @scout" && whileRead === total - 1 && cards() === total, JSON.stringify(part));
  select(text(links.id));
  const field = w.document.querySelector("textarea");
  check("a copy in a text field is left alone", !!field && !copy(field).ours && whileRead === null);
  select(text(links.twin));
  check("and one with no timeline in it", !copy(text(links.twin)).ours && whileRead === null);
  chosen.removeAllRanges();
  check("and one of nothing", !copy(text(links.id)).ours && cards() === total);
}

// ---- long ones ----
// CPU time against a known piece of the same work, as in tables.test.mjs. All of it is about once that piece.
const cpu = (since) => { const { user, system } = process.threadCpuUsage(since); return (user + system) / 1000; };
const piece = () => {
  const since = process.threadCpuUsage(), table = w.document.createElement("table");
  for (let i = 0; i < 40000; i++) { const r = w.document.createElement("tr"), c = w.document.createElement("td"); c.append("a"); r.append(c); table.append(r); }
  return cpu(since);
};
const N = 30000;
const slow = {
  "digits for a time": at("1".repeat(N)), "a time that goes on": at("10:00" + " ".repeat(N) + "x"), "colons": at("1:".repeat(N / 2)), "dashes": at("10:00" + "-10:00".repeat(N / 6)),
  "a long place": at("10:00", "長".repeat(N)), "stars": at("10:00", "*".repeat(N)), "many emoji": at("10:00", "🦕".repeat(N / 2)), "one endless sign": at("10:00", "🦕" + "\u0301".repeat(N)), "one endless family": at("10:00", "👨\u200d".repeat(N / 3)), "breaks": at("10:00", "🦕" + "<br".repeat(N / 3)),
  "15,000 rows": md(["時間", "地點"], ...Array.from({ length: 15000 }, () => ["10:00", ""])), "a hundred of them": Array.from({ length: 100 }, () => plan(4, 5)).join("\n\n"),
};
const unit = piece();
for (const k in slow) {
  const each = slow[k].split("\n"), since = process.threadCpuUsage();
  for (let i = 0; i < each.length; i++) { const t = app.tableAt(each, i); if (t) { app.tableView(t); i = t.end - 1; } }
  const took = cpu(since);
  check(`doesn't hold the page up: ${k}`, took < 3 * unit, `${Math.round(took)} ms of CPU time, ${Math.round(unit)} for the known piece`);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
