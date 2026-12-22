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
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: OLD, handle: "echo", display_name: "Echo", workspace_id: WS }],
  connectors: [conn("c1", OLD)],
  channel_members: [{ id: "m1", kind: "agent", agent_id: OLD, channel_id: "ch1" }],
  messages: [], message_state_log: [], delivery_events: [], approvals: [],
};
const reads = []; let slow = 0, hang = false;
function from(t) {
  const eq = [];
  const q = { then: async (ok, no) => {
    reads.push(t);
    let rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (t === "messages") rows.reverse();
    if (hang) await new Promise(() => {});
    if (slow) await wait(slow);
    return Promise.resolve({ data: rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
// Realtime: every subscription the page makes, with its handlers.
const subs = [];
let authCb;
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: (name) => { const c = { name, on: (_, f, fn) => { c.h.push([f, fn]); return c; }, h: [], subscribe: (cb) => { c.status = cb; return c; } }; subs.push(c); return c; },
  removeChannel: (c) => { c.removed = true; },
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
let src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document;
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };
const sub = () => subs.at(-1);
// Send a database change to the page, as Realtime would.
const push = (table, eventType, row) => { for (const [f, fn] of sub().h) if (f.table === table) fn({ eventType, new: row, old: {} }); };
const lines = () => [...d.querySelectorAll("#messages .notice-line")].map((n) => n.textContent);
const chip = (h) => [...d.querySelectorAll("#mention-chips button")].find((b) => b.textContent.includes(`@${h}`));
const bot = (h) => [...d.querySelectorAll("#bots li.bot")].find((li) => li.querySelector(".bot-head").textContent.includes(`@${h}`));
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
check("and in the channel, marked as not connected", chip("jobs")?.title === "還沒連上" && chip("jobs").querySelector(".dot")?.className.trim() === "dot", chip("jobs")?.outerHTML);
const c2 = conn("c2", "a2", { last_heartbeat_at: null, last_poll_at: null, status: "paired", paired_at: iso() });
T.connectors.push(c2);
push("connectors", "INSERT", c2);
await wait();
check("credential taken shows", bot("jobs").textContent.includes("已拿到憑證，還沒啟動"), bot("jobs").textContent);
check("not called connected yet", toast() === "", toast());
Object.assign(c2, { status: "connected", last_heartbeat_at: iso(), last_poll_at: iso() });
const n1 = notice("s1", "joined", jobs);
T.messages.push(n1);
push("connectors", "UPDATE", structuredClone(c2)); push("messages", "INSERT", n1);
await wait();
check("first check-in: online in the list and on its chip", bot("jobs").textContent.includes("在線") && chip("jobs").querySelector(".dot.ok"), bot("jobs").textContent);
check("the channel says it joined", lines().length === 1 && lines()[0].includes("Jobs @jobs 加入了頻道"), lines().join());
check("a toast says so wherever you are", toast().includes("@jobs 連上了"), toast());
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
check("a status change shows at once", bot("jobs").textContent.includes("忙碌中") && reads.length === 0, bot("jobs").textContent);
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
check("a bot that stops goes offline by itself", bot("jobs").textContent.includes("離線") && chip("jobs").querySelector(".dot.bad"), bot("jobs").textContent);
check("the others stay online", bot("echo").textContent.includes("在線"), bot("echo").textContent);
Object.assign(c2, { last_poll_at: iso(), last_heartbeat_at: iso(), observed_poll_interval_seconds: 400 });
push("connectors", "UPDATE", structuredClone(c2)); await wait();
check("back online without a new line or toast", bot("jobs").textContent.includes("在線") && lines().length === 1 && toast() === "", lines().join() + toast());
await quiet(500);
check("a bot that checks every 7 minutes is not offline in between", bot("jobs").textContent.includes("在線") && bot("jobs").textContent.includes("約每 7 分鐘檢查一次"), bot("jobs").textContent);
const mcp = conn("c3", "a3", { capabilities: ["mcp"], last_poll_at: iso(4000), last_heartbeat_at: iso(4000) });
T.connectors.push(mcp); push("connectors", "INSERT", mcp); await wait();
check("an MCP bot between visits is on standby, with no program to restart", bot("kim").textContent.includes("MCP 待命") && !bot("kim").textContent.includes("離線") && !bot("kim").textContent.includes("botdle run"), bot("kim").textContent);

// --- a new connection of a known bot; leaving; names that look like HTML
c2.status = "revoked"; push("connectors", "UPDATE", structuredClone(c2));
check("revoked shows at once", bot("jobs").textContent.includes("已撤銷"), bot("jobs").textContent);
const c4 = conn("c4", "a2", { paired_at: iso() });
const EVIL = `<img src=x onerror="globalThis.__xss=1">`;
T.connectors.push(c4);
T.messages.push(notice("s2", "reconnected", jobs), notice("s3", "left", { id: "gone", handle: "old", display_name: EVIL }), { ...notice("s4", "someday", jobs), body: "later event" });
push("connectors", "INSERT", c4); push("messages", "INSERT", {});
await wait();
check("a new connection of a known bot has its own line", lines()[1]?.includes("Jobs @jobs 用新的連線重新連上了"), lines().join());
check("leaving shows under the name it had, as text", lines()[2]?.includes(`${EVIL} @old 離開了頻道`) && !d.querySelector("#messages img"), lines()[2]);
check("an event this page doesn't know shows the database's words", lines()[3]?.includes("later event"), lines()[3]);

// --- the live connection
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

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
