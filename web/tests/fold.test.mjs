// Long answers folded, and the status of several bots in one line: web/app.js
// with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node fold.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-fold-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = function () {};
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
let ago = 1000;
const human = (id, body, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, created_at: iso(ago--), hop: 0, reply_to_id: null, attachments: [], meta: {}, ...x });
const bot = (id, body, x = {}) => human(id, body, { sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", hop: 1, ...x });
const para = (n, name = "第") => Array.from({ length: n }, (_, i) => `${name} ${i + 1} 行`).join("\n");
const msg = (...p) => p.join("\n\n");
const INTRO = "開頭說明。", LONG = para(8, "細節");
const TABLE = "| 項目 | 值 |\n|---|---|\n" + Array.from({ length: 7 }, (_, i) => `| 列${i} | ${i} |`).join("\n");
const CODE = "```js\nconst a = 1;\n\n" + para(7, "code") + "\n```";
// What a person has to decide or know, in words that were hidden once.
const DECIDE = ["要等你同意才會合併上線", "刪除會連同訊息一起消失，救不回來。", "**要修再合併**", "這兩個還在等你決定", "要你本人在頻道確認", "目前的卡點是憑證", "這個版本不能直接升級", "刪掉後無法復原", "風險是舊連線會中斷", "It can't be undone.", "Waiting for you to pick one."];
const REPORT = msg("進度回報：四個改善都做完了。", "- 草稿會跟著頻道走\n- 送出的訊息馬上出現\n- 長訊息會摺疊\n- 小修一批", "測試都通過，桌面和手機都看過。\n截圖附在各自的 PR。\n版本依序往上排。", "**卡點**", "- 合併順序還在等你決定\n- 清除舊資料要你本人在頻道確認", para(4, "細節"), "下一步：等順序定了就往下做。");
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: ["orca", "muse", "boss", "away"].map((handle, i) => ({ id: `a${i + 1}`, handle, display_name: handle, workspace_id: WS })),
  connectors: [], workspace_members: [], channel_members: [1, 2, 3, 4].map((i) => ({ id: `m${i}`, kind: "agent", agent_id: `a${i}`, channel_id: "ch1" })),
  messages: [
    bot("five", para(5)),
    bot("eight", para(8)),
    bot("counts", msg(INTRO, "- 寄出 1,284 封，失敗 37 封\n- 失敗集中在同一個網域\n- 有重試", "| 時段 | 失敗 |\n|---|---|\n| 22:00 | 4 |\n| 22:20 | 29 |", para(4, "其他"), "推測是對方限流，\n不是我們的服務故障。", para(4, "末"), "**Error:** disk full")),
    bot("one-line", "很長".repeat(200) + "完"),
    bot("choices", msg(INTRO, LONG, "- 甲案\n- 乙案", "選哪個？")),
    bot("asks-whole", para(8) + "\n需要你決定用哪個"),
    bot("six", msg(INTRO, para(2, "短"), para(2, "尾"))),
    bot("two-more", msg(para(4), para(2, "尾"))),
    bot("long", msg(INTRO, para(3, "前"), LONG)),
    human("mine", msg(INTRO, LONG)),
    bot("wide", msg("甲".repeat(31), "乙".repeat(31), "丙".repeat(31), "丁".repeat(31), "戊".repeat(31))),
    bot("ascii", msg("a".repeat(31), "b".repeat(31), "c".repeat(31), "d".repeat(31), "e".repeat(31))),
    bot("why", msg(INTRO, LONG, "部署失敗，原因是磁碟滿了。", para(4, "其他"), "the build raised an exception")),
    bot("label", msg(INTRO, LONG, "需要你決定：\n- 甲案\n- 乙案", para(4, "其他"))),
    bot("label2", msg(INTRO, LONG, "請你決定", "甲案或乙案。", para(4, "其他"), "Your call:", "plan B", para(4, "末"))),
    bot("loose", msg(INTRO, LONG, "請確認下面幾點", "- 一", "- 二", para(4, "其他"))),
    bot("section", msg(INTRO, LONG, "## 錯誤", "連線中斷。", "重試三次。", "## 後記", para(4, "其他"))),
    bot("ask", msg(INTRO, LONG, "要我繼續嗎？", para(4, "其他"), "Shall I go on?", para(4, "末"), "see https://x.example/a?b=1 " + para(4, "網"))),
    bot("table", msg(INTRO, TABLE)),
    bot("table-first", msg(TABLE, LONG)),
    bot("code", msg(INTRO, CODE, "結尾。")),
    bot("list", "清單如下\n" + Array.from({ length: 9 }, (_, i) => `- 項 ${i}`).join("\n")),
    bot("card", msg(INTRO, LONG), { type: "task_result", meta: { status: "ok" } }),
    bot("ap", msg(INTRO, LONG), { type: "approval_request", meta: { approval_id: "ap1" } }),
    ...DECIDE.map((s, i) => bot(`decide${i}`, msg(INTRO, LONG, s, para(4, "其他"), "結尾。"))),
    bot("report", REPORT),
    bot("bold", msg(INTRO, LONG, "這裡有一個**重點**要看", para(4, "其他"), "## **粗體標題**", para(4, "底下"), "結尾。")),
    bot("bold-code", msg(INTRO, "```\na = 2**3**4\n" + para(6, "code") + "\n```", "結尾。")),
    bot("last", msg(INTRO, LONG, "先上線，其他之後再談。")),
    bot("last-long", msg(INTRO, LONG, para(7, "末段"))),
    human("quoting", "這個", { reply_to_id: "long" }),
    human("two", "@orca @muse 查"), human("all-bad", "@orca @muse 再查"), human("mixed", "@orca @muse @boss @away 查"), human("three", "@orca @muse @boss 查"), human("one", "@orca 查"),
  ],
  message_state_log: [], delivery_events: [], task_assignments: [],
  approvals: [{ id: "ap1", workspace_id: WS, channel_id: "ch1", agent_id: "a1", message_id: "ap", action: "deploy", summary: msg(INTRO, LONG), payload: {}, status: "pending", created_at: iso(10) }],
};
// These end with a line of their own, since the last paragraph always shows.
for (const id of ["eight", "long", "label", "label2", "loose", "section", "ask", "list", "table-first"]) T.messages.find((m) => m.id === id).body += "\n\n結尾。";
let logId = 0;
const chain = (message_id, agent, ...states) => states.map((state) => ({ id: ++logId, workspace_id: WS, channel_id: "ch1", message_id, connector_id: null, state, at: iso(100), detail: { agent_id: agent }, reason_code: state === "failed" ? "revoked" : null }));
T.message_state_log = [
  ...chain("one", "a1", "dispatched", "replied"),
  ...chain("two", "a1", "dispatched", "replied"), ...chain("two", "a2", "dispatched", "failed"),
  ...chain("all-bad", "a1", "failed"), ...chain("all-bad", "a2", "failed"),
  ...chain("mixed", "a1", "dispatched", "replied"), ...chain("mixed", "a2", "dispatched", "replied"), ...chain("mixed", "a3", "dispatched", "failed"), ...chain("mixed", "a4", "dispatched", "timeout"),
  ...chain("three", "a1", "dispatched", "replied"), ...chain("three", "a2", "dispatched", "replied"), ...chain("three", "a3", "dispatched", "processing"),
];
const asked = {}, inserts = []; // an insert gets no answer until the test gives one
function from(t) {
  let test = [], sort = null, max = Infinity;
  const q = { then: async (ok, no) => {
    let rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r)));
    if (sort) rows.sort((a, b) => (a[sort[0]] < b[sort[0]] ? -1 : a[sort[0]] > b[sort[0]] ? 1 : 0) * (sort[1] ? 1 : -1));
    return Promise.resolve({ data: rows.slice(0, max), error: null }).then(ok, no);
  } };
  const has = (k, f) => (r) => !(k in r) || f(r[k]);
  q.select = (cols) => { asked[t] = cols; return q; };
  q.is = (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; };
  for (const [op, f] of [["eq", (x, v) => x === v], ["neq", (x, v) => x !== v], ["in", (x, v) => v.includes(x)], ["gte", (x, v) => x >= v], ["gt", (x, v) => x > v], ["lte", (x, v) => x <= v]]) q[op] = (k, v) => { test.push(has(k, (x) => f(x, v))); return q; };
  q.order = (k, { ascending = true } = {}) => { sort = [k, ascending]; return q; };
  q.limit = (n) => { max = n; return q; };
  q.insert = (row) => new Promise((ok) => inserts.push({ row, ok }));
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: () => {},
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { S, redraw, renderAll, signedOut, goTo, loadChannel };";
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
const app = await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const text = (id) => li(id).querySelector(".text").textContent;
const btn = (id) => li(id).querySelector(".fold-btn");
const has = (id, ...words) => words.every((x) => text(id).includes(x));
const gaps = (id) => li(id).querySelectorAll(".gap").length;

check("5 lines are not folded", !btn("five") && has("five", "第 5 行"));
check("one paragraph of many lines shows its first five", btn("eight") && has("eight", "第 5 行") && !has("eight", "第 6 行") && gaps("eight") === 1, text("eight"));
check("a count of failures is no reason for one, so the table goes; what caused it stays", btn("counts") && !li("counts").querySelector("table") && has("counts", "失敗 37 封", "推測是對方限流", "服務故障", "disk full") && !has("counts", "其他 1 行") && !has("counts", "末 1 行"), text("counts"));
check("a single line, however long, is never cut", !btn("one-line") && has("one-line", "完"));
check("choices that come before the question stay too", has("choices", "甲案", "乙案", "選哪個") && !has("choices", "細節 8 行"), text("choices"));
check("a decision inside one block of lines keeps all of it", !btn("asks-whole") && has("asks-whole", "第 8 行"));
check("a short message of several paragraphs stays", !btn("six"));
check("nor is it folded to hide two lines", !btn("two-more") && has("two-more", "尾 2 行"));
check("a long one shows its start, about 5 lines", btn("long")?.textContent === "展開全文" && has("long", INTRO, "前 3 行") && !text("long").includes("細節") && gaps("long") === 1, text("long"));
check("its button says it is closed", btn("long").getAttribute("aria-expanded") === "false" && btn("long").type === "button");
check("what people write is not folded", !btn("mine") && has("mine", "細節 8 行"));
check("a CJK letter counts double", !!btn("wide") && !btn("ascii"), `${!!btn("wide")} ${!!btn("ascii")}`);
check("errors and their reasons stay, in order, with the gaps seen", has("why", "原因是磁碟滿了", "exception") && !has("why", "細節 5 行") && !text("why").includes("其他") && gaps("why") === 2, text("why"));
check("a decision asked for stays, with its list", has("label", "需要你決定", "甲案", "乙案") && !text("label").includes("其他"), text("label"));
check("and with the paragraph after its heading", has("label2", "甲案或乙案", "plan B") && !text("label2").includes("其他") && !text("label2").includes("末 1"), text("label2"));
check("a list with empty lines in it stays whole", has("loose", "請確認", "一", "二") && !text("loose").includes("其他"), text("loose"));
check("all under a heading about an error stays, up to the next", has("section", "連線中斷", "重試三次") && !text("section").includes("後記") && !text("section").includes("其他"), text("section"));
check("questions stay; a ? in an address is none", has("ask", "要我繼續嗎", "Shall I go on?") && !text("ask").includes("其他") && !text("ask").includes("網 1"), text("ask"));
check("a table is hidden whole", btn("table") && !li("table").querySelector("table"));
check("or shown whole", li("table-first").querySelectorAll("tbody tr").length === 7 && !text("table-first").includes("細節"));
check("code with an empty line in it is one block", btn("code") && !li("code").querySelector("pre") && !text("code").includes("code") && !text("code").includes("const a"), text("code"));
check("a long list shows its first items, none of them cut", btn("list") && has("list", "清單如下", "項 3") && !has("list", "項 4"), text("list"));
check("cards are never folded", ["card", "ap"].every((id) => li(id).querySelector(".card") && !btn(id) && li(id).textContent.includes("細節 8 行")), li("ap").textContent);

// ---- never hidden: what is to be decided, what is in bold, and the end ----
DECIDE.forEach((s, i) => check(`stays: ${s}`, btn(`decide${i}`) && has(`decide${i}`, s.replaceAll("**", "")) && !text(`decide${i}`).includes("細節 8 行"), text(`decide${i}`)));
check("a report keeps what it is stuck on, and its end", btn("report") && has("report", "卡點", "還在等你決定", "要你本人在頻道確認", "下一步") && !has("report", "細節 1 行"), text("report"));
check("a paragraph with something in bold stays; under a bold heading only what belongs to it", has("bold", "重點", "粗體標題") && !text("bold").includes("其他"), text("bold"));
check("stars in code are no bold", btn("bold-code") && !text("bold-code").includes("code 1"), text("bold-code"));
check("the last paragraph stays, whatever it says", btn("last") && has("last", "先上線，其他之後再談。") && !text("last").includes("細節 8 行"), text("last"));
check("all of it, also a long one", has("last-long", "末段 1 行", "末段 7 行") && !text("last-long").includes("細節 8 行"), text("last-long"));
{
  // Each text is worked out once. Many code blocks took longest.
  const worst = msg(INTRO, "```\nx\n```\n".repeat(3500), "結尾。");
  app.S.messages = [...app.S.messages, { ...app.S.messages.find((m) => m.id === "last"), id: "worst", body: worst }];
  app.renderAll();
  const split = String.prototype.split; let worked = 0;
  String.prototype.split = function (...x) { if (String(this) === worst && x[0] === "\n") worked++; return split.apply(this, x); };
  app.renderAll(); app.renderAll();
  String.prototype.split = split;
  check("a text drawn again is not worked out again", worked === 0, worked);
  app.S.messages = app.S.messages.filter((m) => m.id !== "worst"); app.renderAll();
}

// ---- opening ----
const row = li("eight");
btn("long").focus(); btn("long").click();
check("opening shows all of it at once, gaps gone", has("long", "細節 8 行") && !gaps("long") && btn("long").textContent === "收合" && btn("long").getAttribute("aria-expanded") === "true", text("long"));
check("the focus stays on the button", w.document.activeElement === btn("long"));
check("rows that did not change are the same elements", li("eight") === row);
app.renderAll();
check("open stays open over a render", has("long", "細節 8 行"));
btn("long").click();
check("and folds again", !text("long").includes("細節") && w.document.activeElement === btn("long") && btn("long").getAttribute("aria-expanded") === "false");
for (const part of ["fold", "go"]) li("quoting").querySelector(`.quote-${part}`).click();
await wait(50);
check("going to it from a quote opens it", has("long", "細節 8 行"));
await app.goTo(T.messages.find((m) => m.id === "why"));
check("and from a search hit", has("why", "其他 4 行"));

// Heights made up, as jsdom has none: folding takes 700 px above the button away.
const box = $("messages"), rect = w.HTMLElement.prototype.getBoundingClientRect;
for (const [k, v] of [["scrollHeight", 5000], ["clientHeight", 500]]) Object.defineProperty(box, k, { configurable: true, value: v });
Object.defineProperty(box, "scrollTop", { configurable: true, writable: true, value: 1000 });
w.HTMLElement.prototype.getBoundingClientRect = function () { return { top: this.className === "fold-btn" ? (this.getAttribute("aria-expanded") === "true" ? 900 : 200) : 50 }; };
btn("table").click();
check("opening leaves the start of the message where it was", box.scrollTop === 1000, box.scrollTop);
btn("table").click();
check("folding leaves the button where it was", box.scrollTop === 300, box.scrollTop);
w.HTMLElement.prototype.getBoundingClientRect = rect;
for (const k of ["scrollHeight", "clientHeight", "scrollTop"]) delete box[k];

// ---- several bots ----
const boxOf = (id) => li(id).querySelector(":scope > .chain > details.box"), sum = (id) => boxOf(id)?.querySelector(":scope > summary");
const out = (id) => [...li(id).querySelectorAll(":scope > .chain > .target")];
const rows = (id) => [...boxOf(id)?.querySelectorAll(".target") ?? []], row1 = (x) => x.querySelector("summary").textContent;
// What it opens: each group by its heading, with the bots in it.
const groupsOf = (id) => [...boxOf(id).querySelectorAll(".group")].map((g) => `${g.querySelector(".group-head")?.textContent ?? ""}: ${[...g.querySelectorAll(".target")].map((x) => x.querySelector("b").textContent).join()}`).join(" | ");
// The counts in the line, those in the headings and the rows are the same number of bots.
const adds = (id) => {
  const says = sum(id).textContent, all = Number(says.match(/\d+/)[0]), parts = says.includes("：") ? [...says.split("：")[1].matchAll(/\d+/g)].map(Number) : [all];
  const heads = [...boxOf(id).querySelectorAll(".group-head")].map((x) => Number(x.textContent.match(/（(\d+)）$/)[1])), plus = (x) => x.reduce((n, y) => n + y, 0);
  return all === plus(parts) && all === rows(id).length && (!heads.length || all === plus(heads)) && new Set(rows(id).map((x) => x.querySelector("b").textContent)).size === all;
};
check("one bot: its line as before", !sum("one") && out("one").length === 1 && says(out("one")[0]).startsWith("✓@orca 已回覆"));
check("three bots: one line for all of them, closed, and no 👀 beside it", sum("three")?.textContent === "3 個 bot：1 個處理中 · 2 個看過或結束" && !boxOf("three").open && !out("three").length && !li("three").querySelector(".eyes, [data-emoji]"), li("three").querySelector(".chain").textContent);
check("inside, a group for each state with its number", groupsOf("three") === "處理中（1）: @boss | 看過或結束（2）: @orca,@muse", groupsOf("three"));
check("each has its steps", rows("three").length === 3 && rows("three").every((x) => x.querySelectorAll(".body .step").length >= 2) && adds("three"));
check("one failed, one fine: the failed one is counted first, and marked", sum("two")?.textContent === "2 個 bot：1 個失敗 · 1 個看過或結束" && sum("two").querySelector("b.fail").textContent === "1 個失敗" && sum("two").querySelector(".icon.fail[aria-hidden=true]") && !out("two").length, sum("two")?.textContent);
check("the reason is inside, without saying again that it failed", groupsOf("two").startsWith("失敗（1）: @muse | ") && row1(rows("two")[0]) === "@muse 這個 bot 的連線已經中斷" && !!rows("two")[0].querySelector(".body .hint"), groupsOf("two"));
check("a failed one and one that timed out are both failed", groupsOf("mixed") === "失敗（2）: @boss,@away | 看過或結束（2）: @orca,@muse" && adds("mixed") && rows("mixed").find((x) => x.textContent.includes("@away")).querySelector(".step.fail"), groupsOf("mixed"));
check("all failed: the line says it, and no heading says it again", sum("all-bad").textContent === "2 個 bot 失敗" && groupsOf("all-bad") === ": @orca,@muse" && adds("all-bad"), `${sum("all-bad").textContent} ${groupsOf("all-bad")}`);
boxOf("three").open = true; await wait(20);
T.message_state_log.push(...chain("three", "a3", "replied"));
app.S.log = structuredClone(T.message_state_log); app.redraw();
check("open stays open when the status changes, and the line follows", boxOf("three").open && sum("three").textContent === "3 個 bot 看過或結束", sum("three").textContent);

// A bot whose program has stopped holds its line up.
app.S.connectors = [{ id: "c4", agent_id: "a4", mode: "polling", status: "connected", version: "botdle-py/0.9.1", last_poll_at: iso(90000), observed_poll_interval_seconds: 25 }];
app.S.log = [...app.S.log, ...chain("two", "a4", "dispatched").map((l) => ({ ...l, connector_id: "c4", detail: {} }))];
app.redraw();
check("a stuck one comes before one that failed", sum("two").textContent === "3 個 bot：1 個卡住 · 1 個失敗 · 1 個看過或結束" && groupsOf("two") === "卡住（1）: @away | 失敗（1）: @muse | 看過或結束（1）: @orca" && adds("two") && !!sum("two").querySelector(".icon.stuck"), sum("two").textContent);

// ---- what holds a bot up: one line until it is opened ----
function says(x) { return x.querySelector("summary").textContent; }
const lineOf = (id, handle) => rows(id).find((x) => x.querySelector("b").textContent === `@${handle}`);
const shut = (x) => !x.querySelector("details").open && x.children.length === 1 && [...x.querySelector("details").children].every((n) => n.localName === "summary" || n.classList.contains("body"));
const away = () => lineOf("two", "away"), muse = () => lineOf("two", "muse"), focused = () => w.document.activeElement;
const press = async (x) => { const line = x.querySelector("summary"); line.focus(); line.click(); await wait(20); };
await press(boxOf("two"));
check("a stuck bot is one line that says why, and that it gets this later", shut(away()) && says(away()) === "@away 沒在線上，上線後會自動收到", says(away()));
check("why it is stuck, the command, its button and the steps are inside", ["卡在 bot 那邊", "sh ~/.botdle/run-away.sh", "複製", "已送出"].every((x) => away().querySelector("details > .body").textContent.includes(x)) && !says(away()).includes("run-away"), away().textContent);
check("what to do about a failure is inside", shut(muse()) && muse().querySelector("details > .body > .hint").textContent.includes("怎麼辦"), muse().textContent);
await press(away());
check("the line opens it, and only it", away().querySelector("details").open && rows("two").filter((x) => !shut(x)).length === 1);
app.S.log = [...app.S.log, ...chain("two", "a3", "failed")]; app.redraw(); await wait(20);
check("open stays open when the message is drawn anew, and the others stay closed", rows("two").length === 4 && boxOf("two").open && away().querySelector("details").open && rows("two").filter((x) => !shut(x)).length === 1, boxOf("two").innerHTML);
check("and the keyboard stays on that line", focused() === away().querySelector("summary"), focused()?.outerHTML.slice(0, 120));
app.S.messages = [...app.S.messages, { ...app.S.messages.at(-1), id: "newer", body: "再一則", created_at: iso(0) }]; app.redraw(); await wait(20);
check("open stays open when a new message comes", !!li("newer") && away().querySelector("details").open);
const seenAt = app.S.connectors[0].last_poll_at; app.S.connectors[0].last_poll_at = iso(5); app.redraw(); await wait(20);
check("back online it is among those that wait, still open, and the keyboard still on it", groupsOf("two").includes("正常等待，不用處理（1）: @away") && !groupsOf("two").includes("卡住") && says(away()) === "@away 等它來收（約每 25 秒檢查一次）" && away().querySelector("details").open && focused() === away().querySelector("summary") && adds("two"), groupsOf("two"));
app.S.connectors[0].last_poll_at = seenAt; app.redraw(); await wait(20);
await press(away()); app.redraw();
check("closed by hand, it stays closed", shut(away()) && boxOf("two").open);
await press(boxOf("two")); app.S.connectors[0].last_poll_at = iso(5); app.redraw(); await wait(20);
check("the whole closed by hand stays closed too, with the keyboard on its line, which has the new counts", !boxOf("two").open && focused() === sum("two") && sum("two").textContent === "4 個 bot：2 個失敗 · 1 個正常等待 · 1 個看過或結束", sum("two").textContent);
app.S.connectors[0].last_poll_at = seenAt; app.redraw(); await wait(20);

// Bots whose AI assistant now serves another workspace: nothing is broken, but nothing comes until someone switches it back.
{
  const before = { log: app.S.log, messages: app.S.messages, connectors: app.S.connectors };
  const on = (c, ...states) => chain("gone", undefined, ...states).map((l) => ({ ...l, connector_id: c, detail: {} }));
  const moved = (id, agent_id) => ({ id, agent_id, capabilities: ["mcp"], version: null, status: "offline", last_poll_at: iso(900), away_since: iso(600) });
  app.S.messages = [...app.S.messages, { ...app.S.messages.find((m) => m.id === "two"), id: "gone", created_at: iso(0) }];
  app.S.connectors = [moved("g1", "a1"), moved("g2", "a2"), { id: "g3", agent_id: "a3", status: "connected", version: "botdle-py/0.9.1", last_poll_at: iso(90000) }];
  app.S.log = [...before.log, ...on("g1", "dispatched"), ...on("g2", "dispatched", "processing")]; app.redraw(); await wait(20);
  const orca = () => lineOf("gone", "orca"), muse = () => lineOf("gone", "muse"), inAway = () => boxOf("gone").querySelectorAll(".group.away .target").length;
  check("only away bots, one waiting and one that had taken it: counted as used elsewhere, each saying so", sum("gone")?.textContent === "2 個 bot 在別處使用" && inAway() === 2 && groupsOf("gone") === ": @orca,@muse" && says(orca()) === "@orca 已改到別的工作區使用，換回來才會收到" && says(muse()) === "@muse 收到了，但它已改到別的工作區使用", [sum("gone")?.textContent, ...rows("gone").map(says)]);
  app.S.log = [...app.S.log, ...on("g3", "dispatched"), ...chain("gone", "a4", "dispatched", "replied")]; app.redraw(); await wait(20);
  check("with a stuck one and one that is fine: away comes after stuck, neither stuck nor done", sum("gone").textContent === "4 個 bot：1 個卡住 · 2 個在別處 · 1 個看過或結束" && groupsOf("gone") === "卡住（1）: @boss | 在別處使用（2）: @orca,@muse | 看過或結束（1）: @away" && inAway() === 2 && adds("gone"), `${sum("gone").textContent} ${groupsOf("gone")}`);
  await press(boxOf("gone")); await press(muse());
  app.S.connectors = app.S.connectors.map((c) => c.away_since ? { ...c, away_since: null, status: "connected", last_poll_at: iso(5), last_heartbeat_at: iso(5) } : c); app.redraw(); await wait(20);
  check("switched back: at work or waiting again, none left as away, and the opened row still open", sum("gone").textContent === "4 個 bot：1 個卡住 · 3 個不用處理" && groupsOf("gone") === "卡住（1）: @boss | 處理中（1）: @muse | 正常等待，不用處理（1）: @orca | 看過或結束（1）: @away" && !boxOf("gone").querySelector(".group.away, .target.away") && boxOf("gone").open && muse().querySelector("details").open && adds("gone"), `${sum("gone").textContent} ${groupsOf("gone")}`);
  Object.assign(app.S, before); app.redraw(); await wait(20);
}

// ---- 👀: who has the message ----
{
  const app0 = { log: app.S.log, messages: app.S.messages, connectors: app.S.connectors, reactions: app.S.reactions };
  // What stands under a message: 👀 by what its arrow is called, then the lines.
  const text = (id) => [arrow(id)?.getAttribute("aria-label").replace("看細節", "👀"), ...[...li(id).querySelector(":scope > .chain")?.children ?? []].map((x) => x.querySelector("summary").textContent)].filter(Boolean), said = (id) => text(id).join(" | ");
  const mine = app.S.messages.find((m) => m.id === "one"), ask = (id) => ({ ...mine, id, body: `@orca ${id}`, created_at: iso(3) });
  const eye = (id) => li(id).querySelector(".eyes"), arrow = (id) => li(id).querySelector(".eyes-open"), own = (id) => [...li(id).querySelectorAll("[data-emoji]")].filter((x) => x.textContent.startsWith("👀"))[0], chips = (id) => [...li(id).querySelectorAll("[data-emoji]")].map((x) => x.textContent).join(), about = (id) => li(id).querySelector(".eyes-all"), badge = (id) => ["busy", "later"].filter((x) => eye(id).querySelector(`.emoji > .badge.${x}`)).join();
  const line = (id) => sum(id)?.textContent, whoIn = (id) => groupsOf(id);
  const read = (id, agent, reaction) => ({ id: ++logId, workspace_id: WS, channel_id: "ch1", message_id: id, connector_id: null, state: "replied", at: iso(50), detail: { agent_id: agent, no_reply: true, ...(reaction && { reaction }) } });
  const show = async (log, more = {}) => { app.S.messages = [...app0.messages, ask("s1")]; Object.assign(app.S, more); app.S.log = log; app.redraw(); await wait(20); };

  await show(chain("s1", "a1", "dispatched"));
  check("sent and not picked up: words, no 👀", !said("s1").includes("👀") && said("s1").includes("@orca 已送出"), said("s1"));
  for (const state of ["delivered", "accepted", "processing"]) { await show(chain("s1", "a1", "dispatched", state)); check(`${state}: 👀 with its name`, said("s1") === "👀：@orca 處理中" && eye("s1").textContent === "👀@orca" && badge("s1") === "busy" && eye("s1").querySelectorAll(".badge > span").length === 3, said("s1")); }
  await show(chain("s1", "a1", "dispatched", "delivered"));
  check("it stands first among the emoji: one frame, and in it two buttons, one to add yours and one that opens", eye("s1") === li("s1").querySelector(":scope > .acts").firstChild && eye("s1").matches("span.reaction") && [...eye("s1").children].every((x) => x.matches("button")) && eye("s1").children.length === 2 && own("s1").matches("[aria-pressed=false]:not([aria-expanded], :disabled)")
    && arrow("s1").matches("[aria-expanded=false]:not([aria-pressed], :disabled)") && arrow("s1").getAttribute("aria-controls") === about("s1").id && about("s1").hidden, eye("s1").outerHTML);
  check("a screen reader hears which is which", own("s1").getAttribute("aria-label") === "👀：@orca" && own("s1").title === "我也按一個" && arrow("s1").getAttribute("aria-label") === "看細節：@orca 處理中" && arrow("s1").title === "看細節", eye("s1").outerHTML);
  arrow("s1").focus(); arrow("s1").click();
  check("it opens at once: its name, its state and its steps with their time", !about("s1").hidden && arrow("s1").getAttribute("aria-expanded") === "true" && [...about("s1").children].map((x) => x.textContent.replace(/\d\d:\d\d(:\d\d)?/g, "T").replace(/\s+/g, " ")).join(" | ") === "@orca 處理中已送出 Tbot 收到了 T" && !about("s1").querySelector("summary, button"), about("s1").textContent);
  app.S.log = [...app.S.log, ...chain("s1", "a1", "processing")]; app.redraw(); await wait(20);
  check("drawn anew it is still open, and the keyboard still on it", !about("s1").hidden && about("s1").textContent.includes("@orca 處理中") && about("s1").firstChild.querySelectorAll(".step").length === 3 && arrow("s1").getAttribute("aria-expanded") === "true" && w.document.activeElement === arrow("s1"), w.document.activeElement?.outerHTML.slice(0, 80));
  arrow("s1").click(); app.redraw(); await wait(20);
  check("closed by hand, it stays closed", about("s1").hidden && arrow("s1").getAttribute("aria-expanded") === "false");
  await show([...chain("s1", "a1", "dispatched", "accepted"), read("s1", "a2"), read("s1", "a3", "👀"), ...chain("s1", "a4", "dispatched")]);
  check("several: at work, on it, waiting and seen in one line, and no 👀 of theirs", line("s1") === "4 個 bot：2 個處理中 · 1 個正常等待 · 1 個看過或結束" && !eye("s1") && !chips("s1") && adds("s1"), said("s1"));
  check("... told apart inside", whoIn("s1") === "處理中（2）: @orca,@boss | 正常等待，不用處理（1）: @away | 看過或結束（1）: @muse" && says(lineOf("s1", "boss")) === "@boss 在做了，晚點回覆" && says(lineOf("s1", "muse")) === "@muse 看過了", whoIn("s1"));
  check("sent and handed over stay two things, inside", lineOf("s1", "away").querySelector(".steps").textContent.includes("已送出") && !lineOf("s1", "away").querySelector(".steps").textContent.includes("交給 bot 了") && lineOf("s1", "orca").querySelector(".steps").textContent.includes("交給 bot 了"));
  await show([...["a1", "a2"].flatMap((a) => chain("s1", a, "dispatched", "processing")), ...chain("s1", "a3", "dispatched", "failed")]);
  check("one that failed comes before those at work", whoIn("s1") === "失敗（1）: @boss | 處理中（2）: @orca,@muse" && adds("s1"), whoIn("s1"));
  const over = (agent) => { const l = read("s1", agent); l.detail.task_done = true; return l; };
  await show([...chain("s1", "a1", "dispatched"), over("a1")]);
  const ended = li("s1").querySelector(".target.ok");
  check("a person ended the task before the bot got it: it says so, not that the bot read it, and is no failure", said("s1") === "✓@orca 任務已完成"
    && !li("s1").querySelector(".target.fail") && ended.querySelector(".steps").textContent.includes("任務已完成") && !ended.textContent.includes("看過了"), said("s1"));
  await show([...chain("s1", "a1", "dispatched"), over("a1")]);
  app.S.messages = [...app0.messages, ask("s1"), { ...mine, id: "late", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", reply_to_id: "s1", body: "done anyway", created_at: iso(1) }];
  app.redraw(); await wait(20);
  check("it answered all the same: that is what the line says", said("s1").includes("✓@orca 已回覆"), said("s1"));
  const deleted = (agent, state = "replied") => { const l = over(agent); l.state = state; l.detail.task_deleted = true; return l; };
  const note = () => ({ id: ++logId, workspace_id: WS, channel_id: "ch1", message_id: "s1", connector_id: null, state: "published", component: "owner", at: iso(40), detail: { task_deleted: true } });
  await show([...chain("s1", "a1", "dispatched"), deleted("a1"), note()]);
  const dropped = li("s1").querySelector(".target.ok");
  check("a person deleted the task before the bot got it: it says that, and not that it was done", said("s1").includes("✓@orca 任務已刪除") && dropped.querySelector(".steps").textContent.includes("任務已刪除") && !dropped.textContent.includes("任務已完成"), said("s1"));
  await show([...chain("s1", "a1", "dispatched"), over("a1"), deleted("a1", "published"), note()]);
  check("ended first and deleted later: deleted", said("s1").includes("✓@orca 任務已刪除") && !li("s1").textContent.includes("任務已完成"), said("s1"));
  await show([...chain("s1", "a1", "dispatched"), note(), over("a1")]);
  check("a task anew after that, and ended: done", said("s1").includes("✓@orca 任務已完成") && !li("s1").textContent.includes("任務已刪除"), said("s1"));
  // The card, with the rows as the hub writes them: an answer names its connector and message, no agent.
  const task = { ...ask("s1"), type: "task_request", mentioned_agent_ids: ["a4"] }, head = () => li("s1").querySelector(".card-head").textContent;
  const wrote = (state, component, detail, connector_id = "c4") => ({ id: ++logId, workspace_id: WS, channel_id: "ch1", message_id: "s1", delivery_event_id: connector_id && 1, connector_id, state, component, attempt: connector_id && 1, reason_code: null, detail, at: iso(50) });
  const sent = () => [wrote("dispatched", "hub", { agent_id: "a4" })], got = () => [...sent(), wrote("delivered", "connector", {})], atWork = () => [...got(), wrote("accepted", "connector", {}), wrote("processing", "agent", {})];
  const answered = () => wrote("replied", "connector", { reply_message_id: "far" }), byPerson = () => wrote("published", "owner", { agent_id: "a4", task_done: true }, null);
  check("the page reads which message brought the result", /\bresult_message_id\b/.test(asked.task_assignments), asked.task_assignments);
  const card = async (log, result = null, more = {}, messages = []) => {
    await show(log, { assignments: [{ id: 1, message_id: "s1", agent_id: "a4", state: "done", reassigned_to: null, result_message_id: result }], connectors: [{ ...app0.connectors[0], last_poll_at: iso(5) }], ...more });
    app.S.messages = [...app0.messages, task, ...messages]; app.redraw(); await wait(20); return head();
  };
  const ended1 = await card([...sent(), wrote("replied", "owner", { agent_id: "a4", no_reply: true, task_done: true })]);
  check("a card: a person ended the task before the bot got it: done, no result", ended1.includes("已完成") && !ended1.includes("已交回結果"), ended1);
  const binned = await card([...sent(), wrote("replied", "owner", { agent_id: "a4", no_reply: true, task_done: true, task_deleted: true }), wrote("published", "owner", { task_deleted: true }, null)]);
  check("a card: the task was deleted: it says that, not done, in neither the colour of success nor of failure", binned.includes("已刪除") && !binned.includes("已完成") && [...li("s1").querySelectorAll(".card-head .pill")].some((p) => p.textContent.includes("已刪除") && !p.matches(".ok, .bad, .warn")), binned);
  for (const [what, log] of [["the bot has the message", got()], ["the bot is at work", atWork()]]) {
    const x = await card([...log, byPerson()]);
    check(`a card: a person ended the task when ${what}: done, no result`, x.includes("已完成") && !x.includes("已交回結果"), x);
    check(`... and the line does not say that the work is off: ${what}`, said("s1").includes("處理中") && !said("s1").includes("不用做"), said("s1"));
  }
  const reply = { ...mine, id: "far", type: "task_result", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a4", reply_to_id: "s1", body: "here", created_at: iso(1) };
  const status = await card([...atWork(), answered(), byPerson()]);
  check("a card: the bot only sent a status, then a person ended the task: done, no result", status.includes("已完成") && !status.includes("已交回結果"), status);
  for (const [what, ...x] of [["answered", [...atWork(), answered()], "far", {}, [reply]], ["answered, and the answer is not loaded", [...atWork(), answered()], "far"],
    ["answered, looking at old messages", [...atWork(), answered()], "far", { at: "s1" }], ["handed in with the tool, a person has yet to look", atWork()],
    ["handed in with the tool after a status", [...atWork(), answered()]], ["a person ended it, then the answer came", [...atWork(), byPerson(), answered()], "far"]]) {
    const y = await card(...x);
    app.S.at = app0.at;
    check(`a card: ${what}: a result is in`, y.includes("已交回結果") && !y.includes("已完成"), y);
  }
  // Sent back while it was at work: a new message has the task, given to the same bot.
  const ending = (to) => ({ ...wrote("failed", "owner", { agent_id: "a4", to_agent_id: to }), reason_code: "reassigned" });
  const handedOn = (to) => [{ id: 1, message_id: "s1", agent_id: "a4", state: "reassigned", reassigned_to: 2, result_message_id: null }, { id: 2, message_id: "s2", agent_id: to, state: "open", reassigned_to: null, result_message_id: null }];
  const again = await card([...atWork(), ending("a4")], null, { assignments: handedOn("a4") });
  check("sent back to the same bot: it says so, and is no failure", said("s1").includes("@away 已請它再做一次") && !li("s1").querySelector(".target.fail, .step.fail") && !li("s1").textContent.includes("失敗") && !li("s1").textContent.includes("別的 bot"), li("s1").textContent);
  check("... and so does the card", again.includes("已請它再做一次") && !again.includes("已改派"), again);
  const other = await card([...atWork(), ending("a1")], null, { assignments: handedOn("a1") });
  check("given to another bot: as before", said("s1").includes("任務已改派給別的 bot") && !!li("s1").querySelector(".target.fail") && other.includes("已改派給 @orca"), [said("s1"), other]);
  app.S.assignments = [];
  await show(chain("s1", "a1", "dispatched", "processing"));
  arrow("s1").focus();
  await show(chain("s1", "a1", "dispatched", "processing", "replied"));
  check("answered: 👀 is gone, and the keyboard stays under the message", said("s1").startsWith("✓@orca 已回覆") && !eye("s1") && w.document.activeElement === li("s1").querySelector(".chain summary"), [said("s1"), w.document.activeElement?.outerHTML.slice(0, 80)]);

  await show([read("s1", "a3", "👌")], { reactions: [] });
  check("it has only seen it: no badge", said("s1") === "👀：@boss 看過了" && badge("s1") === "" && !eye("s1").querySelector(".badge"), said("s1"));
  check("and the hint is inside", about("s1").lastChild.querySelector(".hint")?.textContent.includes("按了 👌"), about("s1").textContent);

  // One whose line was open, and that has the message now: what was read stays in sight. In the chip it is nowhere else.
  await show(chain("s1", "a1", "dispatched"));
  li("s1").querySelector(".chain summary").focus(); li("s1").querySelector(".chain summary").click(); await wait(20);
  app.S.log = chain("s1", "a1", "dispatched", "processing"); app.redraw(); await wait(20);
  check("an open line that becomes 👀: open too, with the keyboard on it, and no line is left", !about("s1").hidden && w.document.activeElement === arrow("s1") && !li("s1").querySelector(".chain"), li("s1").innerHTML);
  arrow("s1").click(); await wait(20);

  // The 👀 a bot puts there itself: "on it, I answer later".
  const eyes = { message_id: "s1", channel_id: "ch1", emoji: "👀", user_id: null, agent_id: "a1" }, person = { ...eyes, agent_id: null, user_id: U };
  await show([...chain("s1", "a1", "dispatched"), read("s1", "a1", "👀")], { reactions: [eyes, { ...eyes, emoji: "👌", agent_id: "a2" }] });
  check("a bot's own 👀 is in that chip, with a badge of its own, and not a second time", said("s1") === "👀：@orca 在做了，晚點回覆" && badge("s1") === "later" && chips("s1") === "👀@orca,👌@muse", [said("s1"), chips("s1")]);
  app.S.reactions = [person, eyes, { ...person, user_id: "u7" }, { ...eyes, agent_id: "a2" }]; app.redraw(); await wait(20);
  check("people who pressed 👀, the bot that has it and one that only pressed it are in one, each once, in their order", chips("s1") === "👀你、@orca、成員、@muse" && own("s1").getAttribute("aria-pressed") === "true" && eye("s1").classList.contains("mine") && badge("s1") === "later" && said("s1") === "👀：@orca 在做了，晚點回覆", chips("s1"));
  app.S.reactions = [person, eyes]; app.redraw(); await wait(20);
  arrow("s1").click(); await wait(20); arrow("s1").focus();
  const answer = { ...mine, id: "later", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", reply_to_id: "s1", body: "好了", created_at: iso(-600) };
  app.S.messages = [...app.S.messages, answer]; app.redraw(); await wait(20);
  check("the answer has come: 👀 gives way to it, though the log has no line for that", said("s1").startsWith("✓@orca 已回覆（") && li("s1").querySelector(".steps").textContent.includes("已回覆") && !li("s1").querySelector(".steps").textContent.includes("看過了"), [said("s1"), chips("s1")]);
  check("and one's own 👀 stays, an emoji like any other: no arrow, no badge, nothing open, and the keyboard is on it", chips("s1") === "👀你" && !eye("s1") && !arrow("s1") && !about("s1") && own("s1").matches("button.reaction[aria-pressed=true]") && !own("s1").querySelector(".badge") && own("s1") === li("s1").querySelector(":scope > .acts").firstChild && w.document.activeElement === own("s1"), li("s1").innerHTML);
  app.S.reactions = [person, { ...eyes, agent_id: "a2" }]; app.S.log = [...app.S.log, ...chain("s1", "a2", "dispatched", "processing", "replied")]; app.redraw(); await wait(20);
  check("with several, a 👀 a bot pressed itself is not among the emoji either", chips("s1") === "👀你" && line("s1") === "2 個 bot 看過或結束", [chips("s1"), line("s1")]);
  app.S.log = app.S.log.slice(0, -3); app.redraw(); await wait(20);
  app.S.reactions = [{ ...person, emoji: "👌", user_id: "u7" }, person]; app.redraw(); await wait(20);
  check("it is first without a bot too, so it does not move when one comes or goes", chips("s1") === "👀你,👌成員", chips("s1"));
  app.S.reactions = [person]; app.redraw(); await wait(20);
  app.S.reactions = [person, eyes, { ...eyes, agent_id: "a2" }]; app.S.log = [...app.S.log, ...chain("s1", "a2", "dispatched", "processing")]; app.redraw(); await wait(20);
  check("another bot joins: both are in the line, what people pressed stays a plain emoji, and so does the keyboard", chips("s1") === "👀你" && own("s1").matches("button.reaction") && !eye("s1") && line("s1") === "2 個 bot：1 個處理中 · 1 個看過或結束" && w.document.activeElement === own("s1"), [chips("s1"), line("s1")]);
  await show(chain("s1", "a2", "dispatched", "processing"));
  app.S.reactions = null; app.redraw(); await wait(20);
  check("when the emoji can't be read: who has it shows and opens, and nothing can be added", chips("s1") === "👀@muse" && own("s1").disabled && !own("s1").title && !arrow("s1").disabled && (arrow("s1").click(), !about("s1").hidden), eye("s1").outerHTML);
  arrow("s1").click();

  // It has the message, and then its program stops.
  const at = (l) => ({ ...l, connector_id: "c4", detail: {} });
  await show(chain("s1", "a4", "dispatched", "processing").map(at), { reactions: app0.reactions, connectors: [{ ...app0.connectors[0], last_poll_at: iso(90000) }] });
  check("gone since it took it: no 👀, but what happened, and inside what to do", said("s1") === "@away 收到了，但後來沒有回應" && li("s1").querySelector(".stuck .hint").textContent.includes("sh ~/.botdle/run-away.sh"), said("s1"));
  await show([...chain("s1", "a4", "dispatched").map(at)], { connectors: [{ ...app0.connectors[0], version: "x", capabilities: ["mcp"], last_poll_at: iso(5) }] });
  check("an MCP bot that has not come to read: no 👀", said("s1") === "@away 等它自己來讀訊息，到時就會收到", said("s1"));
  app.S.log = chain("s1", "a4", "dispatched", "accepted").map(at); app.redraw(); await wait(20);
  check("and once it has read it, 👀", said("s1") === "👀：@away 處理中", said("s1"));

  // "On it, I answer later", and then it is gone: the line must not go on saying that.
  const bye = (m = "s1") => read(m, "a4", "👀"), c4 = app0.connectors[0], gone = [{ ...c4, last_poll_at: iso(90000) }], back = [{ ...c4, last_poll_at: iso(5) }];
  const promised = [...chain("s1", "a4", "dispatched"), bye()].map((l) => ({ ...l, connector_id: "c4", detail: { ...l.detail, agent_id: undefined } }));
  const promise = "👀：@away 在做了，晚點回覆", hint = () => li("s1").querySelector(".chain > .stuck .hint")?.textContent ?? "";
  const its = [{ ...eyes, agent_id: "a4" }];
  await show(promised, { reactions: its, connectors: back });
  check("it answers later and is online: 👀", said("s1") === promise, said("s1"));
  await show(promised, { connectors: gone });
  check("it said later and went offline: no 👀 anywhere, but what happened, and inside what to do", said("s1") === "@away 收到了，但後來沒有回應" && hint().includes("sh ~/.botdle/run-away.sh") && !li("s1").querySelector(":scope > .acts").textContent.includes("👀"), [said("s1"), chips("s1")]);
  await show([...promised, ...chain("s1", "a1", "dispatched", "processing")]);
  check("and it is not among those that are at work", whoIn("s1") === "卡住（1）: @away | 處理中（1）: @orca" && says(lineOf("s1", "away")) === "@away 收到了，但後來沒有回應" && !chips("s1").includes("👀") && adds("s1"), whoIn("s1"));
  await show(promised, { connectors: back });
  check("back online: it answers later again", said("s1") === promise, said("s1"));
  await show(promised, { connectors: [{ ...c4, last_poll_at: iso(5), status: "revoked" }] });
  check("it said later and was revoked: the line says so, and inside what to do", said("s1") === "@away 收到了，但這個 bot 的連線已經中斷" && hint().includes("點這個 bot，看怎麼重新接上"), said("s1"));
  await show(promised, { connectors: [{ ...c4, status: "revoked" }, { ...c4, id: "c5", last_poll_at: iso(5) }] });
  check("connected anew after that: it answers later again", said("s1") === promise, said("s1"));
  await show(promised, { connectors: [{ ...c4, self_status: "model_auth_failed", last_poll_at: iso(5) }] });
  check("its model refuses it: the line says so", said("s1") === "@away 登入不了它用的 AI，修好前沒辦法回覆", said("s1"));
  for (const [what, x] of [["an MCP bot between two visits", { version: "x", capabilities: ["mcp"] }], ["one that comes by on a schedule", { version: "x", last_poll_at: iso(3600) }]]) {
    await show(promised, { connectors: [{ ...c4, ...x }] }); check(`${what} is not gone`, said("s1") === promise, said("s1"));
  }
  await show(promised, { connectors: [] });
  check("a connection the page can't read: nothing is made up", !said("s1").includes("沒有回應") && !said("s1").includes("中斷"), said("s1"));
  const { members, agents } = app.S;
  await show(promised, { connectors: back, members: members.filter((m) => m.agent_id !== "a4") });
  check("it said later and was taken out of the channel: the line says so", said("s1") === "@away 收到了，但這個 bot 沒有加入此頻道" && !!li("s1").querySelector(".stuck .hint button"), said("s1"));
  await show(promised, { members, agents: agents.map((a) => a.id === "a4" ? { ...a, plan_pause: "quota" } : a) });
  check("it said later and its plan paused it: the line says so", said("s1") === "@away 收到了，但這個 bot 到了上限，已暫停", said("s1"));
  const paused = agents.map((a) => a.id === "a4" ? { ...a, plan_pause: "quota" } : a), working = chain("s1", "a4", "dispatched", "processing").map((l) => ({ ...l, connector_id: "c4", detail: {} }));
  await show(working, { agents: paused });
  check("paused while it answers: that answer still comes, so it is at work", said("s1") === "👀：@away 處理中", said("s1"));
  await show(working, { connectors: gone });
  check("paused, and its program stopped too: the line says that no answer came", said("s1") === "@away 收到了，但後來沒有回應", said("s1"));
  await show(promised.map((l) => l.detail.reaction ? { ...l, detail: { no_reply: true } } : l), { agents, connectors: gone });
  check("one that has seen it and is done owes nothing: gone or not, the same", said("s1") === "👀：@away 看過了", said("s1"));

  // It asks a person for approval: that is no answer, and no "on it" either while it waits.
  const post = (id, reply_to_id, when, x = {}) => ({ ...mine, id, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a4", reply_to_id, body: id, created_at: iso(when), ...x });
  const request = (id, to, when) => post(id, to, when, { type: "approval_request" });
  const decided = (id, to, when) => post(id, to, when, { type: "status", sender_kind: "human", sender_user_id: U, sender_agent_id: null, meta: { event: "approval_decided", status: "approved" } });
  const row = (id, status, x = {}) => ({ id: `ap-${id}`, request_message_id: id, status, payload: {}, approver_ids: [], expires_at: null, ...x });
  const asks = async (posts, approvals, more = {}) => { Object.assign(app.S, { connectors: back, approvals, ...more }); app.S.messages = [...app0.messages, ask("s1"), ...posts]; app.S.log = more.log ?? promised; app.redraw(); await wait(20); };
  const { approvals } = app.S, req = request("r1", "s1", 40), waits = "@away 等核准";
  await asks([req], [row("r1", "pending")]);
  check("it said later and then asks for approval: waiting for that, not answered", said("s1") === waits && !li("s1").querySelector(":scope > .acts").textContent.includes("👀"), [said("s1"), chips("s1")]);
  check("someone may have to act: a line in words with a sign that is no 👀, which opens the steps", !eye("s1") && li("s1").querySelector(":scope > .chain > .asks .icon.i-user") && li("s1").querySelector(".asks .steps").textContent.includes("已送出"), li("s1").innerHTML);
  await asks([request("r1", "s1", 60)], [row("r1", "pending")]);
  check("the same when it asked first and then said later", said("s1") === waits, said("s1"));
  await asks([req], [row("r1", "pending")], { connectors: gone });
  check("waiting for approval, and offline: both are said", said("s1") === "@away 等核准 · 收到了，但後來沒有回應", said("s1"));
  await asks([req, decided("d1", "r1", 30)], [row("r1", "approved")]);
  check("approved: it is on it again", said("s1") === promise, said("s1"));
  await asks([req, decided("d1", "r1", 30), post("done", "d1", 20)], [row("r1", "approved")]);
  check("its answer to the approval is the answer", said("s1").startsWith("✓@away 已回覆"), said("s1"));
  await asks([req, decided("d1", "r1", 30), request("r2", "d1", 20)], [row("r1", "approved"), row("r2", "pending")]);
  check("a second request after the first: waiting again", said("s1") === waits, said("s1"));
  await asks([req, decided("d1", "r1", 30)], [row("r1", "rejected")]);
  check("rejected: the line says so", said("s1") === "@away 核准請求已拒絕", said("s1"));
  await asks([req], [row("r1", "pending", { expires_at: iso(5) })]);
  check("its time is over: the line says so", said("s1") === "@away 核准請求已過期", said("s1"));
  await asks([req], [row("r1", "cancelled")]);
  check("taken back: it is on it, as before", said("s1") === promise, said("s1"));
  await asks([req], []);
  check("a request whose state can't be read: not answered", said("s1") === promise, said("s1"));
  for (const status of ["pending", "approved", "rejected"]) { await asks([req, post("words", "s1", 20)], [row("r1", status)]); check(`${status}, and words after the request: answered`, said("s1").startsWith("✓@away 已回覆"), said("s1")); }
  await asks([post("words", "s1", 45), req], [row("r1", "pending")]);
  check("words first, then a request: waiting for approval", said("s1") === waits, said("s1"));
  await asks([{ ...req, sender_agent_id: "a1" }], [row("r1", "pending")]);
  check("another bot's request is not its own", said("s1") === promise, said("s1"));
  check("while it waits, its steps don't say that it won't answer", !li("s1").querySelector(".steps").textContent.includes("沒有回覆"), li("s1").querySelector(".steps").textContent);

  // Among old messages the answer may be further on than what is here: nothing is made up about a bot that is gone now.
  await asks([], [], { connectors: gone, at: iso(100) });
  check("old messages, it said later and is offline now: only that it has read this", said("s1") === "👀：@away 看過了" && !li("s1").querySelector(".steps").textContent.includes("沒有回覆"), said("s1"));
  await asks([post("words", "s1", 20)], [], { connectors: gone, at: iso(100) });
  check("the same, with its answer here: answered", said("s1").startsWith("✓@away 已回覆"), said("s1"));
  await asks([req], [row("r1", "pending")], { connectors: gone, at: iso(100) });
  check("old messages, a request that still waits: only that", said("s1") === waits, said("s1"));
  app.S.at = null;
  await asks([post("words", "s1", 20)], [], { connectors: gone });
  check("it answered in words and went offline after that: still answered", said("s1").startsWith("✓@away 已回覆"), said("s1"));
  // Someone who isn't a manager can't read a bot that was taken out of the channel, nor its connection.
  await asks([], [], { connectors: [], agents: agents.filter((a) => a.id !== "a4"), members: members.filter((m) => m.agent_id !== "a4"), log: promised.map((l) => ({ ...l, detail: { ...l.detail, agent_id: "a4" } })) });
  check("a bot that can't be read: neither a promise nor a reason is made up", said("s1").startsWith("👀") && said("s1").endsWith("看過了") && !li("s1").querySelector(".steps").textContent.includes("沒有回覆"), said("s1"));
  app.S.log = chain("s1", "a4", "dispatched", "processing"); app.redraw(); await wait(20);
  check("the same while it is at work", said("s1").startsWith("👀") && said("s1").endsWith("處理中"), said("s1"));
  Object.assign(app.S, { approvals, agents, members, connectors: back });

  const crowd = Array.from({ length: 8 }, (_, i) => ({ id: `b${i}`, handle: `bot${i}`, display_name: `bot${i}`, workspace_id: WS })), few = app.S.agents;
  const joined = [...members, ...crowd.map((a) => ({ id: `m-${a.id}`, kind: "agent", agent_id: a.id, channel_id: "ch1" }))];
  await show(crowd.flatMap((a) => chain("s1", a.id, "dispatched", "accepted")), { reactions: [], agents: [...few, ...crowd], members: joined });
  check("many, all at work: one line without a name, and all of them inside", line("s1") === "8 個 bot 處理中" && adds("s1") && !eye("s1"), line("s1"));

  // Every state at once.
  const state = (n, ...log) => log.map((l) => ({ ...l, connector_id: `k${n}`, detail: { agent_id: `b${n}`, ...l.detail } })), k = (n, x) => ({ ...c4, id: `k${n}`, agent_id: `b${n}`, last_poll_at: iso(5), ...x });
  const mix = [...state(0, ...chain("s1", "b0", "dispatched")), ...state(1, ...chain("s1", "b1", "dispatched")), ...state(2, ...chain("s1", "b2", "dispatched", "failed")), ...state(3, ...chain("s1", "b3", "dispatched", "accepted")),
    ...state(4, ...chain("s1", "b4", "dispatched", "accepted", "replied")), ...state(5, read("s1", "b5")), ...state(6, read("s1", "b6")), ...state(7, ...chain("s1", "b7", "dispatched", "accepted"))];
  const live = [k(0), k(1, { last_poll_at: iso(90000) }), k(2), k(3), k(4), k(5), k(6), k(7)], request6 = { ...request("r6", "s1", 40), sender_agent_id: "b6" };
  const all = async (more = {}) => { await show(mix, { connectors: live, agents: [...few, ...crowd], members: joined.filter((m) => m.agent_id !== "b7"), decides: true, approvals: [row("r6", "pending")], ...more }); app.S.messages = [...app0.messages, ask("s1"), request6]; app.redraw(); await wait(20); };
  await all();
  check("every state: those that need someone first, the rest as one number, so that it stays short", line("s1") === "8 個 bot：1 個等你核准 · 2 個卡住 · 1 個失敗 · 4 個不用處理" && adds("s1"), line("s1"));
  check("inside every group on its own, in that order", whoIn("s1") === "等你核准（1）: @bot6 | 卡住（2）: @bot7,@bot1 | 失敗（1）: @bot2 | 處理中（1）: @bot3 | 正常等待，不用處理（1）: @bot0 | 看過或結束（2）: @bot4,@bot5" && !!sum("s1").querySelector(".icon.i-user"), whoIn("s1"));
  check("no bot is both stuck and at work, here or in the row of dots", ["bot1", "bot7"].every((h) => !$("messages").querySelector(".typing")?.textContent.includes(h)), $("messages").querySelector(".typing")?.textContent);
  const addOut = () => li("s1").querySelector(".chain > .box + .adds button"), addIn = () => lineOf("s1", "bot7").querySelector(":scope > .add-it button");
  check("what one press solves is there without opening anything, and in its row once open", addOut()?.textContent === "把 @bot7 加入 #general" && addIn()?.textContent === addOut().textContent && lineOf("s1", "bot7").querySelector(".add-it").textContent.includes("再 @ 一次") && !lineOf("s1", "bot7").querySelector(".body button"), li("s1").querySelector(".chain").outerHTML.slice(-300));
  addOut().focus(); app.S.sig = ""; app.redraw(); await wait(20);
  check("drawn anew, the keyboard stays on that button", w.document.activeElement === addOut());
  app.S.members = joined; app.redraw(); await wait(20);
  check("it is in the channel now: no button, it is at work, and the keyboard is on the line", !addOut() && whoIn("s1").includes("處理中（2）: @bot3,@bot7") && w.document.activeElement === sum("s1") && adds("s1"), whoIn("s1"));
  await all({ decides: false });
  check("someone else decides: it doesn't say you", line("s1").includes("1 個等核准") && whoIn("s1").startsWith("等核准（1）"), line("s1"));
  await all({ members: joined.filter((m) => !["b3", "b5", "b7", "b0"].includes(m.agent_id) || m.agent_id === "b5"), log: mix });
  app.S.log = [...mix.filter((l) => l.connector_id !== "k0"), ...state(0, ...chain("s1", "b0", "dispatched", "accepted"))]; app.redraw(); await wait(20);
  check("more than two to add: the buttons are inside only", !li("s1").querySelector(".adds") && boxOf("s1").querySelectorAll(".add-it button").length === 3 && adds("s1"), whoIn("s1"));

  // A bot on two computers is sent the message on each.
  await show([...state(1, ...chain("s1", "b1", "dispatched")), ...state(0, ...chain("s1", "b0", "dispatched")), ...chain("s1", "b0", "dispatched", "processing").map((l) => ({ ...l, connector_id: "k0b", detail: {} }))], { connectors: [k(0, { last_poll_at: iso(90000) }), k(0, { id: "k0b" }), k(1)], members: joined, approvals });
  check("a bot on two computers, one stopped and one at work: one bot, at work, and inside the other one", line("s1") === "2 個 bot：1 個處理中 · 1 個正常等待" && adds("s1") && lineOf("s1", "bot0").querySelector(".body").textContent.includes("它的另一台電腦：沒在線上") , [line("s1"), lineOf("s1", "bot0").textContent]);
  // A failure the hub wrote down without naming a computer, and then the bot read it all the same.
  await show([...state(1, ...chain("s1", "b1", "dispatched", "failed")), read("s1", "b1")]);
  check("one bot that failed and then has seen it: the 👀, and a line that says why it failed", !sum("s1") && said("s1") === "👀：@bot1 看過了 | ✗@bot1 失敗：這個 bot 的連線已經中斷" && !about("s1").textContent.includes("另一台電腦"), said("s1"));
  // There was one, open, and then there are two.
  await show(state(1, ...chain("s1", "b1", "dispatched")), { connectors: [k(0), k(1)] });
  await press(li("s1").querySelector(".chain"));
  app.S.log = [...app.S.log, ...state(0, ...chain("s1", "b0", "dispatched"))]; app.redraw(); await wait(20);
  check("one bot's line was open and another joins: still open and in sight, the keyboard on it", boxOf("s1").open && lineOf("s1", "bot1").querySelector("details").open && w.document.activeElement === lineOf("s1", "bot1").querySelector("summary"), boxOf("s1").outerHTML.slice(0, 200));
  // Its time ran out: the hub writes that down without naming a computer.
  const hubRow = (n, state, reason_code, detail) => ({ id: ++logId, workspace_id: WS, channel_id: "ch1", message_id: "s1", connector_id: null, state, reason_code, at: iso(30), detail: { agent_id: `b${n}`, ...detail } });
  const overdue = (n) => hubRow(n, "timeout", "task_overdue", { due_at: iso(30) });
  const two = [k(0), k(0, { id: "k0b" }), k(1)], there = { connectors: two, members: joined, approvals };
  const fresh = async (log, more = there) => { app.S.openSteps.clear(); await show(log, more); };
  const atIt = (n) => state(n, ...chain("s1", `b${n}`, "dispatched", "processing")), sentTo = (n) => state(n, ...chain("s1", `b${n}`, "dispatched"));
  const late = "✗@bot0 逾時：到期限時還沒交回結果";
  const timedOut = [["after it got it", () => atIt(0), "👀：@bot0 處理中"],
    ["after only a status", () => [...sentTo(0), ...state(0, read("s1", "b0"))], "👀：@bot0 看過了"],
    ["before it came to get it", () => sentTo(0), null]];
  for (const [when, log, had] of timedOut) {
    await fresh([...log(), overdue(0)]);
    const x = text("s1");
    check(`one bot, time ran out ${when}: what it had, and a line that its time ran out`, x.length === 2 && x[1] === late && (had ? x[0] === had : x[0].startsWith("@bot0 ") && !arrow("s1")), said("s1"));
    await fresh([...log(), overdue(0), ...atIt(1)]);
    check(`several, time ran out ${when}: counted as failed, nowhere else`, line("s1") === "2 個 bot：1 個失敗 · 1 個處理中" && whoIn("s1") === "失敗（1）: @bot0 | 處理中（1）: @bot1" && adds("s1"), [line("s1"), whoIn("s1")]);
  }
  await fresh([...atIt(0), overdue(0), ...state(0, ...chain("s1", "b0", "replied")), ...atIt(1)]);
  check("it answered after its time ran out: not failed", line("s1") === "2 個 bot：1 個處理中 · 1 個看過或結束" && adds("s1"), line("s1"));
  await fresh([...sentTo(0), ...state(0, read("s1", "b0")), overdue(0), ...atIt(1)]);
  app.S.messages = [...app.S.messages, { ...mine, id: "after", sender_kind: "agent", sender_user_id: null, sender_agent_id: "b0", reply_to_id: "s1", body: "done", created_at: iso(10) }]; app.redraw(); await wait(20);
  check("a status, time ran out, then its answer in words, which the log has no line for: not failed", line("s1") === "2 個 bot：1 個處理中 · 1 個看過或結束" && adds("s1"), line("s1"));

  // What came after that the hub has no line for: how the task stands says it, as on the card.
  const stands = (state, x) => ({ ...there, assignments: [{ id: 1, message_id: "s1", agent_id: "b0", state, reassigned_to: null, result_message_id: null, ...x }] });
  const said1 = () => state(0, ...chain("s1", "b0", "dispatched", "processing", "replied")), DONE = "1 個看過或結束", WORKS = "2 個 bot 處理中", FAILED = "1 個失敗 · 1 個處理中";
  for (const [what, log, more, want] of [["a status, time ran out, then the result", () => [...said1(), overdue(0)], stands("done", { result_message_id: "r" }), `2 個 bot：1 個處理中 · ${DONE}`],
    ["time ran out, then it took the task again", () => [...atIt(0), overdue(0)], stands("open"), WORKS],
    ["time ran out, then only a status", () => [...atIt(0), overdue(0), ...state(0, ...chain("s1", "b0", "replied"))], stands("timeout"), `2 個 bot：${FAILED}`]]) {
    await fresh([...log(), ...atIt(1)], more);
    check(`several, ${what}: as the task stands`, line("s1") === want && adds("s1"), line("s1"));
    await fresh(log(), more);
    check(`one bot, ${what}: its time running out keeps its own line`, text("s1").length === 2 && text("s1")[1] === late, said("s1"));
  }
  app.S.assignments = [];

  // One bot, and more than one thing to say of it.
  await fresh([...atIt(0), hubRow(0, "failed", "plan_paused", { plan: "quota" })], { ...there, agents: [...few, ...crowd.map((a) => a.id === "b0" ? { ...a, plan_pause: "quota" } : a)] });
  check("one bot paused by its plan while at work: 👀, and a line that says it is paused", said("s1") === "👀：@bot0 處理中 | ✗@bot0 失敗：這個 bot 到了上限，已暫停", said("s1"));
  app.S.agents = [...few, ...crowd];
  const onB = (...states) => chain("s1", "b0", ...states).map((l) => ({ ...l, connector_id: "k0b", detail: {} }));
  for (const [what, end, says0] of [["failed", () => state(0, ...chain("s1", "b0", "dispatched", "failed")), "✗@bot0 失敗："],
    ["timed out", () => state(0, ...chain("s1", "b0", "dispatched", "timeout")).map((l) => l.state === "timeout" ? { ...l, reason_code: "processing_timeout" } : l), "✗@bot0 逾時："]]) {
    await fresh([...end(), ...onB("dispatched", "processing")]);
    check(`one bot on two computers, one ${what} and one at work: 👀 and a line`, text("s1").length === 2 && text("s1")[0] === "👀：@bot0 處理中" && text("s1")[1].startsWith(says0), said("s1"));
    await fresh([...end(), ...onB("dispatched")]);
    check(`one bot on two computers, one ${what} and one waiting: two lines`, !arrow("s1") && text("s1").length === 2 && text("s1")[0].startsWith("@bot0 ") && text("s1")[1].startsWith(says0), said("s1"));
  }
  await fresh([...atIt(0), ...onB("dispatched", "processing")]);
  check("one bot at work on two computers: one 👀, and inside a part for each", said("s1") === "👀：@bot0 處理中" && about("s1").children.length === 2 && [...about("s1").children].every((x) => x.textContent.startsWith("@bot0 處理中") && x.querySelector(".steps")), about("s1")?.textContent);

  // Approval: over, or turned down.
  const beside = [...promised, ...chain("s1", "a1", "dispatched", "processing")];
  await asks([req], [row("r1", "pending", { expires_at: iso(5) })], { log: beside });
  check("several, its request expired: counted as failed", line("s1") === "2 個 bot：1 個失敗 · 1 個處理中" && whoIn("s1") === "失敗（1）: @away | 處理中（1）: @orca" && adds("s1"), [line("s1"), whoIn("s1")]);
  await asks([req], [row("r1", "rejected")], { log: beside });
  check("several, its request rejected: seen or over, not failed", line("s1") === "2 個 bot：1 個處理中 · 1 個看過或結束" && adds("s1"), line("s1"));
  // "Waiting for you" is about the request under this message, not another one of the same bot.
  for (const [here, elsewhere, words] of [["u9", U, "1 個等核准"], [U, "u9", "1 個等你核准"]]) {
    await asks([req, ask("s2"), request("r2", "s2", 30)], [row("r1", "pending", { approver_ids: [here] }), row("r2", "pending", { approver_ids: [elsewhere] })], { log: beside, decides: false });
    check(`${here === U ? "this request is mine to decide, the one under another message is not" : "this request is someone else's, the one under another message is mine"}: ${words}`, line("s1") === `2 個 bot：${words} · 1 個處理中`, line("s1"));
  }

  // Among several, the computer that counts changes: the bot's row is still the same one.
  await fresh([...atIt(0), ...onB("dispatched"), ...atIt(1)]);
  const bot0 = () => lineOf("s1", "bot0"), row0 = () => bot0().querySelector("details");
  await press(boxOf("s1")); await press(bot0());
  app.S.log = [...app.S.log, ...onB("replied")]; app.redraw(); await wait(20);
  check("its other computer answers: the opened row stays open, with the keyboard on it", says(bot0()).includes("已回覆") && boxOf("s1").open && row0().open && w.document.activeElement === bot0().querySelector("summary"), [says(bot0()), row0().open, w.document.activeElement?.outerHTML.slice(0, 80)]);
  await press(bot0()); app.redraw(); await wait(20);
  check("... closed by hand, it stays closed when drawn anew", !row0().open && boxOf("s1").open, boxOf("s1").outerHTML.slice(0, 200));

  // Alone it has a line for each computer. What was open there is open in its one row.
  await fresh([...state(0, ...chain("s1", "b0", "dispatched")), ...onB("dispatched")]);
  await press(li("s1").querySelectorAll(":scope > .chain > .target")[1]);
  app.S.log = [...app.S.log, ...atIt(1)]; app.redraw(); await wait(20);
  check("the line of its second computer was open and another bot joins: its row is open, and in sight", boxOf("s1").open && row0().open, boxOf("s1").outerHTML.slice(0, 200));

  // Switched to another workspace on one computer: waiting as usual comes before that, and that before stuck.
  const away = k(0, { away_since: iso(60) }), sentTwice = () => [...sentTo(0), ...onB("dispatched"), ...atIt(1)];
  await fresh(sentTwice(), { ...there, connectors: [away, k(0, { id: "k0b" }), k(1)] });
  check("one computer used elsewhere, the other waiting: waiting as usual", line("s1") === "2 個 bot：1 個處理中 · 1 個正常等待" && adds("s1"), line("s1"));
  await fresh(sentTwice(), { ...there, connectors: [away, k(0, { id: "k0b", last_poll_at: iso(90000) }), k(1)] });
  check("one computer used elsewhere, the other not online: used elsewhere", line("s1") === "2 個 bot：1 個在別處 · 1 個處理中" && whoIn("s1") === "在別處使用（1）: @bot0 | 處理中（1）: @bot1" && adds("s1"), [line("s1"), whoIn("s1")]);
  app.S.openSteps.clear();
  Object.assign(app.S, { approvals, decides: true });
  Object.assign(app.S, app0, { agents: few, members }); app.redraw(); await wait(20);
}

// ---- adding a bot from under a message: no answer, and pressed again ----
{
  const members = T.channel_members, log = T.message_state_log, real = setTimeout, long = [];
  globalThis.setTimeout = (f, ms, ...x) => ms >= 10000 ? long.push({ f, ms }) : real(f, ms, ...x); // fired by hand
  const read = async () => { await app.loadChannel(); app.redraw(); await wait(20); };
  const answer = async (error = null) => { for (const i of inserts) i.ok({ error }); await wait(); };
  const add = (who) => [...li("two").querySelectorAll(".adds button")].find((b) => b.textContent.includes(`@${who} `));
  const off = () => ["orca", "muse"].map((who) => add(who)?.getAttribute("aria-disabled")).join();
  const press = async (who) => { add(who)?.click(); await wait(20); }; // detail 0, as from the keyboard
  const sent = () => inserts.map((i) => i.row.agent_id).join();
  const without = members.filter((m) => !["a1", "a2"].includes(m.agent_id));
  T.channel_members = without;
  T.message_state_log = ["a1", "a2"].flatMap((a) => chain("two", a, "dispatched", "failed")).map((l) => ({ ...l, reason_code: l.state === "failed" ? "not_in_channel" : null }));
  await read();

  await press("orca");
  check("adding with no answer yet: both buttons are off", sent() === "a1" && off() === "true,true", [sent(), off()]);
  check("and it is not waited for forever", long.length === 1 && long[0].ms >= 10000 && long[0].ms <= 20000, long.map((x) => x.ms));
  long[0]?.f(); await wait();
  check("time over: it says so, and both can be pressed", $("toast").textContent === "加入失敗：等太久沒有回應" && off() === "false,false", [$("toast").textContent, off()]);
  await press("orca");
  check("pressing again asks again", sent() === "a1,a1", sent());
  await answer({ code: "23505", message: "duplicate key value violates unique constraint" });
  check("the first one had got in after all: added", $("toast").textContent === "已把 @orca 加入 #general", $("toast").textContent);

  await press("orca");
  check("added, and its button still there: the keyboard sends it once only", sent() === "a1,a1" && off() === "true,false", [sent(), off()]);
  await read(); app.S.sig = ""; app.redraw(); await press("orca");
  check("also after a read without it, and drawn anew", sent() === "a1,a1" && off() === "true,false", [sent(), off()]);
  await press("muse");
  check("the other bot can be added by keyboard meanwhile", sent() === "a1,a1,a2" && off() === "true,true", [sent(), off()]);
  await answer({ message: "down" });
  check("refused: that one can be pressed again", off() === "true,false", off());
  T.channel_members = [...without, members.find((m) => m.agent_id === "a1")]; await read();
  check("the read with it takes its button away", !add("orca") && !!add("muse"), li("two").innerHTML.slice(-300));
  T.channel_members = without; await read();
  check("taken out again: it can be added again", off() === "false,false", off());
  const before = inserts.length; await press("orca");
  check("and pressing sends", inserts.length === before + 1, sent());
  await answer({ message: "down" });

  globalThis.setTimeout = real;
  Object.assign(T, { channel_members: members, message_state_log: log }); await read();
}

// ---- English ----
const { setLang } = await import(path.join(tmp, "i18n.js"));
setLang("en"); await wait(50);
check("English: button and gap", btn("table").textContent === "Show all" && li("table").querySelector(".gap").textContent.includes("hidden") && btn("long").textContent === "Show less", btn("table").textContent);
check("English: the line for all bots", sum("three").textContent === "3 bots read or done", sum("three")?.textContent);

const quotes = app.S.quotesOpen.size;
app.signedOut();
check("signing out forgets what was open, quotes too", app.S.unfolded.size === 0 && quotes > 0 && app.S.quotesOpen.size === 0, quotes);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
