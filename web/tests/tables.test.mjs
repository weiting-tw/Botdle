// Tables in a message: Markdown ones, ones a bot lined up with spaces or tabs,
// and the text that must not become one. web/app.js with a mocked Supabase
// client. How it looks is not checked here: jsdom has no layout.
//   cd web/tests && npm install jsdom@25 && node tables.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-tables-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const WS = "ws1", U = "u1";

const MD = "週六行程：\n\n| 時間 | 活動 | 備註 |\n|---|:---:|--:|\n| 09:30 | **看展** | 票 `已訂` |\n| 12:00 | 午餐 | 訂位<br>四人 |\n\n雨天就改室內。";
const pad = (cells, widths, size = (c) => [...c].reduce((n, x) => n + (x > "\u2e80" ? 2 : 1), 0)) => cells.map((c, i) => c + " ".repeat(Math.max(0, (widths[i] ?? 0) - size(c)))).join("").trimEnd();
const DAY = [["時間", "活動", "備註"], ["09:30–11:00", "看展", "票已訂"], ["12:00", "河邊 / 野餐", "帶水，不趕路"], ["15:00 之後", "回家", "休息"]];
const lined = (rows, widths, size) => rows.map((r) => pad(r, widths, size)).join("\n");
const bodies = {
  md: MD,
  spaces: `草案\n\n${lined(DAY, [19, 30])}\n\n就這樣。`,
  letters: lined([["時間", "活動"], ["09:30", "看展"], ["12:00", "午餐"]], [14], (c) => c.length),
  gap: lined([["時間", "活動", "備註"], ["09:30", "看展", ""], ["12:00", "", "帶水"], ["15:00", "回家", "休息"]], [12, 14]),
  ruled: "名稱    狀態    誰\n----    ----    ----\n首頁    好了    小明\n登入    進行    小華",
  tabs: "項目\t數量\t單價\n蘋果\t3\t\n香蕉\t12\t8",
  plainrows: "09:30    看展    票\n12:00    午餐    訂位\n15:00    回家    休息",
  log: "2026-12-24 10:00:01  INFO   server started\n2026-12-24 10:00:02  WARN   slow query\n2026-12-24 10:00:03  ERROR  connection reset",
  ls: "-rw-r--r--  1 ann  staff   1024 Dec 24 02:54 README.md\n-rw-r--r--  1 ann  staff     88 Dec 24 02:54 a.txt\ndrwxr-xr-x  3 ann  staff     96 Dec 24 02:54 src",
  english: "We went  to the  market today\nShe bought  some  apples there\nThen we  came back  home",
  fence: "```\n" + lined(DAY, [19, 30]) + "\n```",
  fencemd: "```markdown\n| a | b |\n|---|---|\n| 1 | 2 |\n```",
  code: "```js\n| a | b |\n|---|---|\n| 1 | 2 |\n```",
  codetext: "```\nif (a) {\n  run();\n}\n```",
  comments: "```\n    a = b      # one\n    bb = 22    # two\n    ccc = 333  # three\n```",
  output: "```\nNAME      READY   AGE\nweb-1     1/1     3d\napi-2     0/1     4h\n```",
  extra: "| a | b |\n|---|---|\n| 1 | 2 | 3 |\n| 只有一格 |",
  escaped: "| 指令 | 說明 |\n|---|---|\n| `a \\| b` | 接起來 |",
  evil: "| <img src=x onerror=alert(1)> | b |\n|---|---|\n| <script>x</script> | [y](javascript:alert(1)) |",
  mention: "| 誰 | 做什麼 |\n|---|---|\n| @scout | 看 https://example.com/a |",
  notpipe: "a | b\nc | d\n用 | 分開就好",
  prose: "One sentence.  Another one.  Third.\nOne more line.  And again.  Yes.\nLast of them.  Really.  Done.",
  two: "左邊    右邊\n這一行沒有對齊到任何地方    東西\n短    長長長",
  list: "- 蘋果    三個    紅\n- 香蕉    兩把    黃\n- 芭樂    一袋    綠",
  text: "第一行\n\n  第二行  有兩個空白\n最後一行",
  wide: "|" + "a|".repeat(30) + "\n|" + "-|".repeat(30) + "\n|" + "b|".repeat(30),
};
const huge = { h1: "a  b.\n".repeat(6000), h2: "a  ".repeat(12000), h3: "a  b\n".repeat(8000), h4: `|a|b|\n|-|-|\n${"|1|2|\n".repeat(200)}${"|x".repeat(9000)}`,
  h5: `|${"a|".repeat(20)}\n|${"-|".repeat(20)}\n${"|\n".repeat(15900)}`, h6: "a  b\n".repeat(6400) };
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }],
  connectors: [], channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }],
  messages: [...Object.entries({ ...bodies, ...huge }).map(([id, body], i) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body, hop: 1, attachments: [], meta: {}, created_at: new Date(Date.now() - 900000 + i * 1000).toISOString() })),
    { id: "mine", workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, type: "text", body: "@scout 好", reply_to_id: "md", hop: 0, attachments: [], meta: {}, created_at: new Date().toISOString() }],
  message_state_log: [], delivery_events: [], task_assignments: [], approvals: [], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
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
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
// CPU time, not the clock: on a busy computer that also counts the time others had. And not so many ms, but so many times
// what this computer needs for a known piece of the same work, 40,000 rows of a table, just before and just after.
// It is about 4 times; 13 with 20 cells in each short row.
const cpu = (since) => { const { user, system } = process.threadCpuUsage(since); return Math.round((user + system) / 1000); };
const piece = () => {
  const since = process.threadCpuUsage(), table = w.document.createElement("table");
  for (let i = 0; i < 40000; i++) { const r = w.document.createElement("tr"), c = w.document.createElement("td"); c.append("a"); r.append(c); table.append(r); }
  return cpu(since);
};
const before = piece();
const began = process.threadCpuUsage();
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(600);
const took = cpu(began), unit = (before + piece()) / 2;

const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const text = (id) => w.document.querySelector(`#messages [data-id="${id}"] .text`);
const grid = (id) => [...text(id).querySelectorAll("tr")].map((r) => [...r.children].map((c) => c.textContent));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const none = (id) => !text(id).querySelector("table") && text(id).textContent === bodies[id];

// ---- Markdown ----
check("a Markdown table is a table", same(grid("md"), [["時間", "活動", "備註"], ["09:30", "看展", "票 已訂"], ["12:00", "午餐", "訂位四人"]]), JSON.stringify(grid("md")));
check("its first row is the heading", text("md").querySelectorAll('thead th[scope="col"]').length === 3 && text("md").querySelectorAll("tbody tr").length === 2);
check("bold, code and <br> work inside", text("md").querySelector("td b")?.textContent === "看展" && !!text("md").querySelector("td code") && !!text("md").querySelector("td br"));
check("the columns keep their side", text("md").querySelector("td:nth-child(2)").classList.contains("mid") && text("md").querySelector("td:nth-child(3)").classList.contains("end"));
check("the words around it stay, without the empty lines", text("md").firstChild.textContent === "週六行程：" && text("md").lastChild.textContent === "雨天就改室內。", JSON.stringify([text("md").firstChild.textContent, text("md").lastChild.textContent]));
check("no | or --- is left", !/[|]|---/.test(text("md").textContent));
check("a longer row loses nothing, a shorter one is filled up", same(grid("extra"), [["a", "b"], ["1", "2 | 3"], ["只有一格", ""]]), JSON.stringify(grid("extra")));
check("\\| stays in its cell", same(grid("escaped")[1], ["a | b", "接起來"]), JSON.stringify(grid("escaped")));
check("HTML in a cell is text", !text("evil").querySelector("img, script, a") && grid("evil")[0][0] === "<img src=x onerror=alert(1)>");
check("@names and links work inside", text("mention").querySelector("td .at-bot")?.textContent === "@scout" && text("mention").querySelector("td a")?.href === "https://example.com/a");

// ---- lined up by hand ----
check("columns lined up with spaces become a table", same(grid("spaces"), DAY), JSON.stringify(grid("spaces")));
check("with its heading and the words around it", text("spaces").querySelectorAll("th").length === 3 && text("spaces").firstChild.textContent === "草案" && text("spaces").lastChild.textContent === "就這樣。");
check("two columns, lined up by letters", same(grid("letters"), [["時間", "活動"], ["09:30", "看展"], ["12:00", "午餐"]]), JSON.stringify(grid("letters")));
check("an empty cell stays in its own column", same(grid("gap"), [["時間", "活動", "備註"], ["09:30", "看展", ""], ["12:00", "", "帶水"], ["15:00", "回家", "休息"]]), JSON.stringify(grid("gap")));
check("a line of dashes under the heading is left out", same(grid("ruled")[1], ["首頁", "好了", "小明"]) && text("ruled").querySelectorAll("th").length === 3, JSON.stringify(grid("ruled")));
check("tabs, as pasted from a spreadsheet", same(grid("tabs"), [["項目", "數量", "單價"], ["蘋果", "3", ""], ["香蕉", "12", "8"]]), JSON.stringify(grid("tabs")));
check("a Markdown table in a ``` block without a language", same(grid("fencemd"), [["a", "b"], ["1", "2"]]));

// ---- not a table ----
check("code stays code", !text("code").querySelector("table") && text("code").querySelector("pre").textContent.startsWith("| a | b |") && text("codetext").querySelector("pre").textContent === "if (a) {\n  run();\n}");
for (const [id, what] of [["fence", "lined up with spaces"], ["comments", "code with comments lined up"], ["output", "what a command printed"]]) check(`${what}, in a \`\`\` block: as it was written`, !text(id).querySelector("table") && `\`\`\`\n${text(id).querySelector("pre").textContent}\n\`\`\`` === bodies[id], text(id).innerHTML.slice(0, 200));
for (const [id, what] of [["plainrows", "rows without a heading"], ["log", "lines of a log"], ["ls", "a list of files"], ["english", "sentences with wide spaces"], ["notpipe", "lines with a | in them"], ["prose", "two spaces after a full stop"], ["two", "gaps that line up with nothing"], ["text", "ordinary lines keep their spaces"], ["wide", "more than 20 columns"]]) check(`${what}: text as it was`, none(id), text(id).innerHTML.slice(0, 200));
check("a list stays a list", text("list").querySelectorAll(".item").length === 3 && !text("list").querySelector("table"));

// ---- around it ----
const quote = w.document.querySelector('#messages [data-id="mine"] .quote')?.textContent ?? "";
check("a quote of it reads as words", quote.includes("時間 活動 備註 09:30 看展") && !/[|]|---/.test(quote), quote);
check("very long messages don't hold the page up", took < 9 * unit && !!text("h4"), `${took} ms of CPU time, ${unit} for the known piece`);
check("nor do thousands of rows that are nearly empty", text("h5").querySelectorAll("td").length < 40000, text("h5").querySelectorAll("td").length);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
