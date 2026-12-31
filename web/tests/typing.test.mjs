// The three moving dots at the bottom left while a bot works on an answer:
// web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node typing.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-typing-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1";
const conn = (id, agent_id, x = {}) => ({ id, agent_id, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.6.2", paired_at: iso(90000),
  last_poll_at: iso(5), last_heartbeat_at: iso(5), observed_poll_interval_seconds: 10, ...x });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: ["coder", "scout", "keeper", "editor"].map((h, i) => ({ id: `a${i + 1}`, handle: h, display_name: h[0].toUpperCase() + h.slice(1), workspace_id: WS })),
  connectors: [conn("k1", "a1"), conn("k2", "a2", { capabilities: ["mcp"], version: "botdle-mcp/1" }), conn("k3", "a3"), conn("k4", "a4")],
  channel_members: [1, 2, 3, 4].map((n) => ({ id: `cm${n}`, kind: "agent", agent_id: `a${n}`, channel_id: "ch1" })),
  messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [],
};
let queries = 0;
function from(t) {
  queries++;
  const eq = [];
  const q = { then: (ok, no) => {
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: ["messages", "message_state_log"].includes(t) ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "gt", "lte", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { h: [], on: (_, f, fn) => { sub.h.push([f, fn]); return sub; }, subscribe: () => sub }),
  removeChannel: () => {},
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: ME } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document, ol = d.getElementById("messages");
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info ?? ol.textContent.slice(-160)}`)); };
const row = () => d.querySelector("#messages .typing"), who = () => row()?.querySelector(".typing-who").textContent;
let n = 0;
const push = async (table) => { for (const [f, fn] of sub.h) if (f.table === table) fn({ eventType: "INSERT", new: {}, old: {} }); await wait(); };
const ask = async (body) => { const id = `m${++n}`; T.messages.push({ id, channel_id: "ch1", sender_kind: "human", sender_user_id: ME, type: "text", body, hop: 0, created_at: iso() }); await push("messages"); return id; };
const answer = async (agent, body, reply_to_id) => { T.messages.push({ id: `m${++n}`, channel_id: "ch1", sender_kind: "agent", sender_agent_id: agent, type: "text", body, reply_to_id, hop: 1, created_at: iso() }); };
const goes = async (message_id, bot, state, x = {}) => { T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: "ch1", connector_id: `k${bot}`, state, detail: { agent_id: `a${bot}` }, at: iso(), ...x }); await push("message_state_log"); };
const heard = (bot, ago, x = {}) => Object.assign(T.connectors.find((c) => c.id === `k${bot}`), { last_poll_at: iso(ago), last_heartbeat_at: iso(ago), ...x });
const readAll = async () => { w.dispatchEvent(new w.Event("focus")); await wait(); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait();
check("nothing asked: no dots", !row());

// --- one bot, from the question to the answer
let q = await ask("@coder 做一張表");
await goes(q, 1, "dispatched");
check("not picked up yet: no dots", !row());
await goes(q, 1, "delivered");
check("picked up: the dots come", row()?.querySelectorAll(".dots i").length === 3);
check("last in the conversation", ol.lastElementChild === row());
check("with the bot's face and name", row().querySelectorAll(".face").length === 1 && who() === "Coder 正在處理", who());
check("the dots are not read out, the words are", row().querySelector(".dots").getAttribute("aria-hidden") === "true");
const same = row(), dots = row().querySelector(".dots");
await goes(q, 1, "accepted"); await goes(q, 1, "processing");
check("they don't start over at each step", row() === same && row().querySelector(".dots") === dots);
await ask("還有一件事");
check("a newer message goes above them", row() === same && ol.lastElementChild === same);
await readAll();
const before = queries;
globalThis.__tick(); await wait();
check("they ask the database for nothing", queries === before, `${queries - before} reads`);
await answer("a1", "做好了", q); await goes(q, 1, "replied");
check("the answer is there: the dots are gone", !row() && ol.lastElementChild.textContent.includes("做好了"));

// --- how else it can end
q = await ask("@coder 知道就好"); await goes(q, 1, "processing");
check("dots again for the next one", !!row());
await goes(q, 1, "replied", { detail: { agent_id: "a1", no_reply: true } });
check("read, nothing to add: gone", !row());
q = await ask("@coder 壞掉"); await goes(q, 1, "processing"); await goes(q, 1, "failed", { reason_code: "model_auth_failed" });
check("failed: gone", !row());
q = await ask("@coder 太久"); await goes(q, 1, "processing"); await goes(q, 1, "timeout", { reason_code: "processing_timeout" });
check("too late: gone", !row());
q = await ask("@coder 進不去"); await goes(q, 1, "failed", { reason_code: "hop_limit" });
check("never got it: none", !row());

// --- several at once
q = await ask("@coder @scout 一起"); await goes(q, 2, "accepted"); await goes(q, 1, "processing");
check("two bots share one row, the first one first", d.querySelectorAll("#messages .typing").length === 1 && row().querySelectorAll(".face").length === 2 && who() === "Scout、Coder 正在處理", who());
await goes(q, 3, "accepted"); await goes(q, 4, "accepted");
check("more than three: three faces and how many more", row().querySelectorAll(".face").length === 3 && who() === "Scout、Coder、Keeper 和另外 1 個 bot 正在處理", who());
for (const b of [2, 3, 4]) await goes(q, b, "replied");
check("one is left", row().querySelectorAll(".face").length === 1 && who() === "Coder 正在處理", who());
const q2 = await ask("@coder 再一個"); await goes(q2, 1, "accepted");
check("a bot with two messages is named once", who() === "Coder 正在處理", who());
await goes(q, 1, "replied");
check("and stays until both have ended", who() === "Coder 正在處理", who());
await goes(q2, 1, "replied");
check("then it goes", !row());

// --- a bot that stopped without a word
q = await ask("@coder 當掉"); await goes(q, 1, "processing");
T.message_state_log.at(-1).at = iso(400); heard(1, 100); await readAll();
check("a long job, and it still checks in: dots", !!row());
heard(1, 200); await readAll();
check("not heard from for three minutes: no dots, its status stays", !row() && ol.textContent.includes("處理中"));
heard(1, 5); await readAll();
check("back again: dots", !!row());
heard(1, 5, { status: "revoked" }); await readAll();
check("its connection was taken away: none", !row());
heard(1, 5, { status: "connected" }); await readAll();
check("connected again: dots", !!row());
T.agents[0].plan_pause = "quota"; await readAll();
check("paused by the plan with a message in hand: the hub lets that answer through, so the dots stay and no line says it won't", !!row() && !ol.textContent.includes("暫停"));
T.agents[0].plan_pause = null; await readAll();
check("no longer paused: dots", !!row());
const seat = T.channel_members.splice(T.channel_members.findIndex((m) => m.agent_id === "a1"), 1); await readAll();
check("taken out of the channel: none", !row());
T.channel_members.push(...seat); await readAll();
await goes(q, 1, "replied");
q = await ask("@scout MCP"); await goes(q, 2, "accepted");
check("an MCP bot that took the message: dots", who() === "Scout 正在處理", who());
T.message_state_log.at(-1).at = iso(200); heard(2, 200); await readAll();
check("and left without answering: none", !row());
heard(2, 5); await readAll();
T.agents[1].archived_at = iso(); await readAll();
check("a deleted bot: none", !row());

// --- the look
const css = fs.readFileSync(dir + "style.css", "utf8");
check("the dots move", /\.typing \.dots i \{[^}]*animation: typing/.test(css) && css.includes("@keyframes typing"));
check("and stand still for who asked for less motion", /prefers-reduced-motion: reduce\) \{ \*, ::before, ::after \{ animation: none !important/.test(css));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
