// What the page does when bots join, connect, go quiet and leave, and when the
// live connection drops: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node live.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-live-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const realNow = Date.now;
let shift = 0; // seconds the clock was moved forward
Date.now = () => realNow() + shift * 1000;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1", OLD = "a1";
const conn = (id, agent_id, x = {}) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], paired_at: iso(9000),
  last_heartbeat_at: iso(5), last_poll_at: iso(5), observed_poll_interval_seconds: 25, ...x });
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: U }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: OLD, handle: "echo", display_name: "Echo", workspace_id: WS }],
  connectors: [conn("c1", OLD)],
  workspace_members: [], channel_members: [{ id: "m1", kind: "agent", agent_id: OLD, channel_id: "ch1" }],
  messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [], channel_briefs: [],
};
const reads = []; let slow = 0, hang = false, broken = false;
function from(t) {
  const eq = [];
  const q = { then: async (ok, no) => {
    reads.push(t);
    let rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (t === "messages") rows.reverse();
    if (hang) await new Promise(() => {});
    if (broken) return Promise.resolve({ data: null, error: { message: "offline" } }).then(ok, no);
    if (slow) await wait(slow);
    return Promise.resolve({ data: rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
// Realtime: every subscription the page makes, with its handlers.
const subs = [];
let authCb;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : { data: [], error: null },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: (name) => { const c = { name, on: (_, f, fn) => { c.h.push([f, fn]); return c; }, h: [], subscribe: (cb) => { c.status = cb; return c; } }; subs.push(c); return c; },
  removeChannel: (c) => { c.removed = true; },
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
let src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
// The words come from the real language files, in Chinese whatever this computer speaks.
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document;
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };
const sub = () => subs.at(-1);
// Send a database change to the page, as Realtime would.
const push = (table, eventType, row) => { for (const [f, fn] of sub().h) if (f.table === table) fn({ eventType, new: row, old: {} }); };
const lines = () => [...d.querySelectorAll("#messages .notice-line")].map((n) => n.textContent);
// Its line in the list that opens on typing @.
const pick = (h) => {
  const box = d.getElementById("body"), write = (text) => { box.focus(); box.value = text; box.dispatchEvent(new w.Event("input", { bubbles: true })); };
  write("@"); const line = d.querySelector(`#mention-list [data-id="${h}"]`)?.cloneNode(true); write("");
  return line;
};
const row = (h) => [...d.querySelectorAll("#bots li.bot")].find((li) => li.textContent.includes(`@${h}`));
// A bot's line in the list together with its sheet, which opens on a tap.
const bot = (h) => { if (!row(h)) return undefined; row(h).click(); return { textContent: row(h).textContent + d.getElementById("bot-body").textContent }; };
const toast = () => d.getElementById("toast").hidden ? "" : d.getElementById("toast").textContent;
const note = () => !d.getElementById("live-note").hidden;
const notice = (id, event, a, channel_id = "ch1") => ({ id, channel_id, sender_kind: "system", type: "status", body: `${a.display_name}（${a.handle}）…`, hop: 0, created_at: iso(), attachments: [],
  meta: { event: `bot_${event}`, agent_id: a.id, handle: a.handle, display_name: a.display_name } });

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait();
sub().status("SUBSCRIBED");
await wait();
check("listens for new bots of this workspace", sub().h.some(([f]) => f.table === "agents" && f.filter === `workspace_id=eq.${WS}`));
check("nothing is announced on opening the page", toast() === "" && !lines().length, toast());

// --- a new bot, from the first row to its first check-in
const jobs = { id: "a2", handle: "jobs", display_name: "Jobs", workspace_id: WS };
T.agents.push(jobs); T.channel_members.push({ id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1" });
push("agents", "INSERT", jobs);
await wait();
check("a bot made elsewhere shows up without a reload", bot("jobs")?.textContent.includes("還沒連上"), d.getElementById("bots").textContent);
check("and in the channel, marked as not connected", pick("jobs")?.textContent.includes("還沒連上") && pick("jobs").querySelector(".dot")?.className.trim() === "dot", pick("jobs")?.outerHTML);
const c2 = conn("c2", "a2", { last_heartbeat_at: null, last_poll_at: null, status: "paired", paired_at: iso() });
T.connectors.push(c2);
push("connectors", "INSERT", c2);
await wait();
check("credential taken shows", bot("jobs").textContent.includes("還沒啟動"), bot("jobs").textContent);
check("not called connected yet", toast() === "", toast());
Object.assign(c2, { status: "connected", last_heartbeat_at: iso(), last_poll_at: iso() });
const n1 = notice("s1", "joined", jobs);
T.messages.push(n1);
push("connectors", "UPDATE", structuredClone(c2)); push("messages", "INSERT", n1);
await wait();
check("first check-in: online in the list and where it is picked", bot("jobs").textContent.includes("在線") && pick("jobs").querySelector(".dot.ok"), bot("jobs").textContent);
check("the channel says it joined", lines().length === 1 && lines()[0].includes("Jobs @jobs 加入了頻道"), lines().join());
check("a toast says so wherever you are", toast().includes("@jobs 連上了"), toast());
check("the bot's open sheet follows it", (() => { row("jobs").click(); return d.getElementById("bot-state").querySelector(".pill")?.textContent === "在線" && d.getElementById("bot-title").textContent === "Jobs"; })(), d.getElementById("bot-body").textContent);
check("a channel with only such lines still says how to start", d.querySelector("#messages .empty")?.textContent.includes("你好"), d.getElementById("messages").textContent);
check("the line is not a message from 「bot」", !d.querySelector("#messages .msg"));

// --- check-ins are cheap and quiet
d.getElementById("toast").hidden = true;
reads.length = 0;
const before = d.querySelector("#bots li.bot");
for (let i = 0; i < 5; i++) { c2.last_poll_at = c2.last_heartbeat_at = iso(); push("connectors", "UPDATE", structuredClone(c2)); }
await wait();
check("check-ins read nothing and redraw nothing", reads.length === 0 && d.querySelector("#bots li.bot") === before && toast() === "", reads.join());
c2.self_status = "busy"; push("connectors", "UPDATE", structuredClone(c2));
const changeRead = reads.length; // opening the sheet reads what the bot may do
check("a status change shows at once", bot("jobs").textContent.includes("忙碌中") && changeRead === 0, bot("jobs").textContent);
c2.self_status = "idle"; push("connectors", "UPDATE", structuredClone(c2));

// --- changes that come together, and changes during a read
const kim = { id: "a3", handle: "kim", display_name: "Kim", workspace_id: WS };
T.agents.push(kim);
push("agents", "INSERT", kim); push("messages", "INSERT", {}); push("message_state_log", "INSERT", {});
await wait();
check("a new bot is not lost when a message comes right after it", !!bot("kim"), d.getElementById("bots").textContent);
slow = 100;
push("messages", "INSERT", {});
await wait(200); // the read is running now and has its rows
const lee = { id: "a4", handle: "lee", display_name: "Lee", workspace_id: WS };
T.agents.push(lee); push("agents", "INSERT", lee);
await wait(900);
slow = 0;
check("nor when it comes during a read", !!bot("lee"), d.getElementById("bots").textContent);

hang = true; push("messages", "INSERT", {}); await wait(); hang = false;
const pat = { id: "a6", handle: "pat", display_name: "Pat", workspace_id: WS };
T.agents.push(pat); push("agents", "INSERT", pat); await wait();
check("a read that hangs holds the next one", !bot("pat"));
shift += 21; T.connectors[0].last_poll_at = iso(1); globalThis.__tick(); await wait();
check("but not for ever", !!bot("pat"), d.getElementById("bots").textContent);

// --- going quiet: no event comes, the page has to notice
const quiet = async (secs) => { shift += secs; T.connectors[0].last_heartbeat_at = T.connectors[0].last_poll_at = iso(1); globalThis.__tick(); await wait(); };
await quiet(400);
check("a bot that stops goes offline by itself", bot("jobs").textContent.includes("離線") && pick("jobs").querySelector(".asleep .dot.off"), bot("jobs").textContent);
check("the others stay online", bot("echo").textContent.includes("在線"), bot("echo").textContent);
Object.assign(c2, { last_poll_at: iso(), last_heartbeat_at: iso(), observed_poll_interval_seconds: 400 });
push("connectors", "UPDATE", structuredClone(c2)); await wait();
check("back online without a new line or toast", bot("jobs").textContent.includes("在線") && lines().length === 1 && toast() === "", lines().join() + toast());
await quiet(500);
check("a bot that checks every 7 minutes is not offline in between", bot("jobs").textContent.includes("在線") && bot("jobs").textContent.includes("約每 7 分鐘檢查一次"), bot("jobs").textContent);
const mcp = conn("c3", "a3", { capabilities: ["mcp"], last_poll_at: iso(4000), last_heartbeat_at: iso(4000) });
T.connectors.push(mcp); push("connectors", "INSERT", mcp); await wait();
check("an MCP bot between visits is on standby, with no program to restart", bot("kim").textContent.includes("不定時來收") && !bot("kim").textContent.includes("離線") && !bot("kim").textContent.includes("botdle run"), bot("kim").textContent);

// --- a new connection of a known bot; leaving; names that look like HTML
c2.status = "revoked"; push("connectors", "UPDATE", structuredClone(c2));
check("revoked shows at once", bot("jobs").textContent.includes("已中斷連線"), bot("jobs").textContent);
const c4 = conn("c4", "a2", { paired_at: iso() });
const EVIL = `<img src=x onerror="globalThis.__xss=1">`;
T.connectors.push(c4);
T.messages.push(notice("s2", "reconnected", jobs), notice("s3", "left", { id: "gone", handle: "old", display_name: EVIL }), { ...notice("s4", "someday", jobs), body: "later event" });
push("connectors", "INSERT", c4); push("messages", "INSERT", {});
await wait();
check("a new connection of a known bot has its own line", lines()[1]?.includes("Jobs @jobs 用新的連線重新連上了"), lines().join());
check("leaving shows under the name it had, as text", lines()[2]?.includes(`${EVIL} @old 離開了頻道`) && !d.querySelector("#messages img"), lines()[2]);
check("an event this page doesn't know shows the database's words", lines()[3]?.includes("later event"), lines()[3]);

// --- a message that waits: what to do depends on how the bot is connected
const card = (h) => bot(h).textContent;
const hint = () => [...d.querySelectorAll("#messages .chain .hint")].at(-1)?.textContent ?? "";
const now = () => [...d.querySelectorAll("#messages .chain .target")].at(-1)?.querySelector("summary").textContent ?? "";
const waiting = async (x, seenAgo) => {
  Object.assign(T.connectors[0], { last_poll_at: iso(seenAgo), last_heartbeat_at: iso(seenAgo), ...x });
  push("connectors", "UPDATE", structuredClone(T.connectors[0])); await wait();
};
T.messages.push({ id: "w1", channel_id: "ch1", sender_kind: "human", sender_user_id: U, body: "@echo ping", created_at: iso(), hop: 0 });
T.message_state_log.push({ id: 1, message_id: "w1", channel_id: "ch1", connector_id: "c1", state: "dispatched", at: iso(), detail: { agent_id: OLD } });
T.delivery_events.push({ id: 1, message_id: "w1", connector_id: "c1", state: "dispatched" });
push("messages", "INSERT", {}); await wait();
await waiting({ version: "botdle-py/0.3.0", observed_poll_interval_seconds: 25 }, 900);
check("connector on a computer: says to restart it, with the command", hint().includes("sh ~/.botdle/run-echo.sh") && card("echo").includes("離線"), hint());
check("the line itself says it is not online and gets this later", now() === "@echo 沒在線上，上線後會自動收到", now());
check("the command stands alone, with a button to copy it", [...d.querySelectorAll("#messages .chain .hint")].at(-1).querySelector("code")?.textContent === "sh ~/.botdle/run-echo.sh"
  && [...d.querySelectorAll("#messages .chain .hint")].at(-1).querySelector("button")?.textContent === "複製");
check("the faces on top close their eyes too", [...d.querySelectorAll("#channel-faces .face")].some((f) => f.className.includes("asleep")));
d.getElementById("new-open").click();
check("and those in 新增頻道", [...d.querySelectorAll("#new-channel-bots label")].find((l) => l.textContent.includes("Echo"))?.querySelector(".face").className.includes("asleep"));
d.getElementById("new-sheet").open = false;
await waiting({ version: "someones-cron/1", observed_poll_interval_seconds: 3600 }, 2160);
check("a bot that comes on a schedule: when it last came, no computer, no command",
  hint().includes("定時來收訊息，下次來就會收到這則") && hint().includes("上次來收：36 分鐘前") && hint().includes("隔了 60 分鐘") && !hint().includes("botdle run") && !hint().includes("電腦"), hint());
check("the line says that it comes by itself", now() === "@echo 等它定時來收，下次來就會收到", now());
check("and it is not called offline", card("echo").includes("定時來收") && !card("echo").includes("離線") && !card("echo").includes("botdle run") && card("echo").includes("上次來收 36 分鐘前"), card("echo"));
check("and it says nothing about updating a program", !card("echo").includes("只是要更新的話") && !card("echo").includes("有新版"), card("echo"));
await waiting({ observed_poll_interval_seconds: 20 }, 3500);
check("two looks close together don't make an hourly bot late", card("echo").includes("定時來收"), card("echo"));
await waiting({}, 4 * 3600);
check("one that stayed away for hours is late, and its own platform is the place to look",
  card("echo").includes("很久沒來收") && hint().includes("上次來收訊息：4 小時前") && hint().includes("自己的平台") && !hint().includes("botdle run") && !hint().includes("。。"), hint());
check("the line says that it is late", now() === "@echo 很久沒來收，下次來就會收到", now());
await waiting({ observed_poll_interval_seconds: 86400 }, 30 * 3600);
check("a daily one is not late after 30 hours", card("echo").includes("定時來收"), card("echo"));
await waiting({}, 10);
check("right after a visit it is online", card("echo").includes("在線"), card("echo"));
await waiting({ version: "botdle-mcp/1", capabilities: ["mcp"] }, 7200);
check("MCP: it has to come by itself", hint().includes("等自己來看訊息時") && hint().includes("2 小時前") && !hint().includes("botdle run"), hint());
check("MCP: the line says so", now() === "@echo 等它自己來讀訊息，到時就會收到", now());
await waiting({ version: "hosted-echo/1", capabilities: ["echo", "hosted"] }, 7200);
check("built in: nothing to do on a computer", hint().includes("內建的 bot 暫時沒有回應") && !hint().includes("botdle run"), hint());
check("built in: the line says it doesn't respond", now() === "@echo 暫時沒有回應，恢復後會自動收到", now());
await waiting({ version: "botdle-py/0.3.0", capabilities: [], observed_poll_interval_seconds: 25, self_status: "model_auth_failed" }, 1);
check("its model key no longer works: the line says so", now() === "@echo 登入不了它用的 AI，修好前沒辦法回覆" && hint().includes("重新登入那個 AI，或換新的 API key"), now());
await waiting({ self_status: null, last_heartbeat_at: null, last_poll_at: null }, 1); Object.assign(T.connectors[0], { last_poll_at: null, last_heartbeat_at: null }); push("connectors", "UPDATE", structuredClone(T.connectors[0])); await wait();
check("never started: the line says so", now() === "@echo 還沒啟動，啟動後會自動收到", now());
await waiting({}, 1);
T.messages.pop(); T.message_state_log.pop(); T.delivery_events.pop();
push("messages", "INSERT", {}); await wait();

// --- the live connection
// All read just now: 15 s after the last time the page would read again before it says anything, and on a busy computer
// what came before takes seconds of the 5 that the steps here leave.
await quiet(60);
check("no warning while it is up", !note());
const first = sub();
first.status("CHANNEL_ERROR"); globalThis.__tick();
check("a short drop shows nothing", !note());
shift += 10; globalThis.__tick();
check("a longer one says so", note());
const max = { id: "a5", handle: "max", display_name: "Max", workspace_id: WS };
T.agents.push(max); // its event never arrives
first.status("SUBSCRIBED"); await wait();
check("coming back reads what was missed and clears the warning", !!bot("max") && !note(), d.getElementById("bots").textContent);
first.status("CLOSED"); shift += 31; globalThis.__tick(); await wait();
check("staying down starts a new one under a new name and drops the old one", sub() !== first && sub().name !== first.name && first.removed, subs.length);
check("the warning stays until the new one is up", note());
const n = subs.length;
globalThis.__tick();
check("not again on the next tick", subs.length === n);
first.status("SUBSCRIBED");
check("a late word from the old one is ignored", note());
sub().status("SUBSCRIBED"); await wait();
check("up again", !note());
d.querySelectorAll("#channels li")[1].click(); await wait();
check("another channel gets its own subscription", sub().h.some(([f]) => f.filter === "channel_id=eq.ch2") && d.getElementById("channel-title").textContent === "# dev" && !lines().length);

// --- how often everything is read again
const fullReads = () => reads.filter((r) => r === "channels").length;
const after = async (secs) => { reads.length = 0; shift += secs; globalThis.__tick(); await wait(); };
sub().status("SUBSCRIBED"); await wait();
await after(16);
check("live: nothing is read again after 16 seconds", reads.length === 0, reads.join());
await after(45);
check("live: everything is read again after a minute", fullReads() === 1, reads.join());
broken = true; await after(61); broken = false;
await after(16);
check("live: a read that failed is tried again after 15 seconds", fullReads() === 1, reads.join());
sub().status("CHANNEL_ERROR");
await after(16);
check("down: everything is read again after 16 seconds", fullReads() === 1, reads.join());
sub().status("SUBSCRIBED"); await wait();
let hidden = false;
Object.defineProperty(d, "hidden", { configurable: true, get: () => hidden });
hidden = true; d.dispatchEvent(new w.Event("visibilitychange"));
await after(3600);
check("hidden: nothing is read however long it stays", reads.length === 0, reads.join());
reads.length = 0;
hidden = false; d.dispatchEvent(new w.Event("visibilitychange"));
await wait();
const onReturn = fullReads();
globalThis.__tick(); await wait(); // the next tick adds nothing
check("back to the tab: everything is read at once, and only once", onReturn === 1 && fullReads() === 1, `${onReturn} then ${fullReads()}`);
sub().status("SUBSCRIBED"); await wait();
const ops = { id: "ch3", name: "ops", workspace_id: WS, hop_limit: 10 };
T.channels.push(ops);
push("channels", "INSERT", ops); await wait();
check("a channel made elsewhere shows without waiting", sub().h.some(([f]) => f.table === "channels" && f.filter === `workspace_id=eq.${WS}`)
  && [...d.querySelectorAll("#channels li")].some((li) => li.textContent.includes("ops")), d.getElementById("channels").textContent);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
