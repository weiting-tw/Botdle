// Render test for web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node render.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-web-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const dom = new JSDOM(html, { url: "http://localhost:3000/?pair=BCDF-GHJK", pretendToBeVisual: true });
const w = dom.window;
for (const k of ["window", "document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = k === "window" ? w : w[k];
w.HTMLFormElement.prototype.requestSubmit = function () { this.dispatchEvent(new w.Event("submit", { cancelable: true })); };
globalThis.confirm = () => true;
const now = Date.now(), iso = (s) => new Date(now - s * 1000).toISOString();
const U = "u1", WS = "ws1", CH = "ch1", A = "a1", C1 = "c1", C2 = "c2";
const tables = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: A, handle: "echo", display_name: "Echo Bot", workspace_id: WS }, { id: "a2", handle: "echo2", display_name: "Echo Bot（內建）", workspace_id: WS }, { id: "a3", handle: "muse", display_name: "Muse", workspace_id: WS }, { id: "a4", handle: "orca", display_name: "Orca", workspace_id: WS }],
  connectors: [
    { id: C1, agent_id: A, mode: "polling", status: "connected", last_poll_at: iso(5), observed_poll_interval_seconds: 25, can_wake_session: false },
    { id: C2, agent_id: A, mode: "polling", status: "revoked", last_poll_at: iso(900) },
    { id: "c3", agent_id: "a2", mode: "polling", status: "connected", last_heartbeat_at: iso(10), capabilities: ["echo", "hosted"] },
    { id: "c4", agent_id: "a3", mode: "polling", status: "connected", last_poll_at: iso(40), capabilities: ["mcp"] },
    { id: "c5", agent_id: "a4", mode: "polling", status: "connected", capabilities: [] }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: A, channel_id: CH }],
  messages: [
    { id: "msg1", sender_kind: "human", sender_user_id: U, body: "@echo hi", created_at: iso(60), hop: 0 },
    { id: "msg2", sender_kind: "agent", sender_agent_id: A, body: "echo: hi", created_at: iso(55), hop: 1 },
    { id: "msg3", sender_kind: "human", sender_user_id: U, body: "@echo still there?", created_at: iso(30), hop: 0 },
    { id: "msg4", sender_kind: "human", sender_user_id: U, body: "@echo revoked", created_at: iso(20), hop: 0 }],
  message_state_log: [
    { id: 1, message_id: "msg1", state: "published", at: iso(60) },
    { id: 2, message_id: "msg1", connector_id: C1, state: "dispatched", at: iso(60), detail: { agent_id: A } },
    { id: 3, message_id: "msg1", connector_id: C1, state: "delivered", at: iso(58) },
    { id: 4, message_id: "msg1", connector_id: C1, state: "accepted", at: iso(58) },
    { id: 5, message_id: "msg1", connector_id: C1, state: "processing", at: iso(57) },
    { id: 6, message_id: "msg1", connector_id: C1, state: "replied", at: iso(55) },
    { id: 7, message_id: "msg2", state: "published", at: iso(55) },
    { id: 8, message_id: "msg3", state: "published", at: iso(30) },
    { id: 9, message_id: "msg3", connector_id: C1, state: "dispatched", at: iso(30), detail: { agent_id: A } },
    { id: 10, message_id: "msg4", state: "published", at: iso(20) },
    { id: 11, message_id: "msg4", connector_id: C2, state: "dispatched", at: iso(20) },
    { id: 12, message_id: "msg4", connector_id: C2, state: "failed", reason_code: "revoked", at: iso(19) }],
  delivery_events: [{ id: 9, message_id: "msg3", connector_id: C1, state: "dispatched" }],
};
const inserts = [], updates = [];
function builder(t) {
  const rows = () => { const r = structuredClone(tables[t] ?? []); return t === "messages" ? r.reverse() : r; };
  const q = { then: (res, rej) => Promise.resolve({ data: rows(), error: null }).then(res, rej) };
  for (const m of ["select", "eq", "is", "order", "limit", "gte", "delete"]) q[m] = () => q;
  q.insert = (row) => { inserts.push([t, row]); return q; };
  q.update = (row) => { updates.push([t, row]); q.then = (res, rej) => Promise.resolve({ data: [{ id: CH, ...row }], error: null }).then(res, rej); return q; };
  return q;
}
let authCb;
globalThis.__mock = {
  createClient: () => ({
    from: builder,
    auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => authCb("SIGNED_OUT", null), signInWithOtp: async () => ({}) },
    channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel: () => {},
  }),
};
const hubCalls = [];
globalThis.fetch = async (url, opts) => {
  hubCalls.push([url, JSON.parse(opts.body || "{}")]);
  const path = url.split("/functions/v1/api")[1];
  const body = path === "/owner/bootstrap" ? { workspace: { id: WS, name: "My Botdle" } }
    : path === "/owner/pair/lookup" ? { requested_name: "Echo Bot", requested_mode: "polling", capabilities: ["echo"], connector_version: "py", expires_at: iso(-200) }
    : path === "/owner/pair/approve" ? { agent: { handle: "echo-bot" } }
    : path === "/owner/hosted-echo" ? { created: false }
    : path === "/owner/connect" ? { connect_code: `bdd_code${hubCalls.length}`, agent: { handle: JSON.parse(opts.body).handle, display_name: "Jobs" }, expires_at: iso(-1800), joins_existing: JSON.parse(opts.body).handle === "echo" } : {};
  return { ok: true, json: async () => body };
};
let src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";');
src = src.replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await new Promise((r) => setTimeout(r, 300));
const d = w.document;
const results = [];
const check = (n, ok, info) => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };
check("app visible after sign-in", !d.getElementById("app").hidden && d.getElementById("login").hidden);
check("workspace name shown", d.getElementById("ws-name").textContent === "My Botdle");
check("channel list", d.getElementById("channels").textContent.includes("# general"));
const bots = d.getElementById("bots").textContent;
check("bot listed online, revoked history folded into 管理", bots.includes("Echo Bot") && bots.includes("在線") && bots.includes("以前撤銷過 1 個連線"), bots);
check("poll interval disclosed", bots.includes("約每 25 秒檢查一次"), bots);
check("pending count shown", bots.includes("有 1 則等它來取"), bots);
const msgs = [...d.querySelectorAll("#messages .msg")];
check("4 messages rendered", msgs.length === 4, msgs.length);
const t = msgs.map((m) => m.textContent);
check("full chain shown for replied message", t[0].includes("已派送") && t[0].includes("已送達") && t[0].includes("已接受") && t[0].includes("處理中") && t[0].includes("已回覆"), t[0]);
check("waiting message says it waits for the bot", t[2].includes("等待已送達") && t[2].includes("等 bot 來取（它約每 25 秒"), t[2]);
check("revoked message explains cause and fix in Chinese", t[3].includes("失敗：這個 bot 的連線已被撤銷") && t[3].includes("產生新連線碼"), t[3]);
check("replied message is one short line, steps folded", /✓ @echo 已回覆（\d+ 秒）/.test(t[0]) && msgs[0].querySelector(".chain details.more:not([open])"), t[0]);
check("message time is hours:minutes only", !/\d+:\d+:\d+/.test(msgs[1].querySelector(".when").textContent), msgs[1].querySelector(".when").textContent);
check("agent reply attributed", t[1].includes("Echo Bot @echo"), t[1]);
check("mention chip for channel bot", d.getElementById("mention-chips").textContent.includes("@echo"));
check("pair code from URL looked up", hubCalls.some(([u, b]) => u.endsWith("/owner/pair/lookup") && b.user_code === "BCDF-GHJK"));
check("pair review shown with handle", !d.getElementById("pair-review").hidden && d.getElementById("pair-handle").value === "echo-bot", d.getElementById("pair-handle").value);
d.getElementById("pair-approve").click();
await new Promise((r) => setTimeout(r, 50));
const ap = hubCalls.find(([u]) => u.endsWith("/owner/pair/approve"));
check("approve sends workspace, handle and current channel", ap && ap[1].workspace_id === WS && ap[1].handle === "echo-bot" && ap[1].channel_ids[0] === CH, JSON.stringify(ap));
d.getElementById("body").value = "@echo hello";
d.getElementById("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
const ins = inserts.find(([tb]) => tb === "messages");
check("send inserts a human message with idempotency key", ins && ins[1].body === "@echo hello" && ins[1].sender_user_id === U && ins[1].idempotency_key, JSON.stringify(ins));
d.querySelector("#bots button.danger").click();
await new Promise((r) => setTimeout(r, 50));
check("revoke calls the owner endpoint", hubCalls.some(([u]) => u.endsWith(`/owner/connectors/${C1}/revoke`)));
check("hosted bot labelled as running in the cloud", d.getElementById("bots").textContent.includes("內建，跑在雲端"));
check("add-hosted button offered when it is not in the channel", !d.getElementById("add-hosted-echo").hidden);
d.getElementById("add-hosted-echo").click();
await new Promise((r) => setTimeout(r, 50));
check("add-hosted calls the owner endpoint with the channel", hubCalls.some(([u, b]) => u.endsWith("/owner/hosted-echo") && b.channel_ids[0] === CH));
const hop = d.querySelector("#channel-settings input.hop-limit");
check("hop limit setting shows the channel's value", hop && hop.value === "10", hop && hop.value);
hop.value = "12"; hop.dispatchEvent(new w.Event("change"));
await new Promise((r) => setTimeout(r, 50));
check("changing it updates the channel", updates.some(([t, r]) => t === "channels" && r.hop_limit === 12), JSON.stringify(updates));
hop.value = "30"; hop.dispatchEvent(new w.Event("change"));
await new Promise((r) => setTimeout(r, 50));
check("out-of-range value is refused and reset", updates.length === 1 && hop.value === "12", hop.value);
check("MCP bot labelled as not woken on @", d.getElementById("bots").textContent.includes("@ 不會叫醒它"), d.getElementById("bots").textContent);
check("a bot that took its credential but never ran says so", d.getElementById("bots").textContent.includes("已拿到憑證，還沒啟動") && d.getElementById("bots").textContent.includes("botdle run --profile orca"), d.getElementById("bots").textContent);
check("revoke sits behind 管理, not on the bot line", [...d.querySelectorAll("#bots button.danger")].every((b) => b.closest("details.manage")));
check("channel settings are folded until ⚙ is pressed", d.getElementById("channel-panel").hidden);
d.getElementById("channel-gear").click();
check("⚙ opens hop limit and bot list", !d.getElementById("channel-panel").hidden && d.getElementById("channel-gear").textContent.includes("收起"));
check("MCP address shown", d.getElementById("mcp-url").textContent === "https://x.supabase.co/functions/v1/mcp");
check("connect form pre-checks the current channel", d.querySelector("#connect-channels input:checked")?.value === CH);
d.getElementById("connect-name").value = "Jobs Bot"; d.getElementById("connect-name").dispatchEvent(new w.Event("input"));
check("handle follows the name", d.getElementById("connect-handle").value === "jobs-bot", d.getElementById("connect-handle").value);
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
const cc = hubCalls.filter(([u]) => u.endsWith("/owner/connect"));
check("connect sends workspace, handle, name and channels",
  cc.length === 1 && cc[0][1].workspace_id === WS && cc[0][1].handle === "jobs-bot" && cc[0][1].display_name === "Jobs Bot" && cc[0][1].channel_ids[0] === CH, JSON.stringify(cc));
const cmd = d.getElementById("connect-cmd").textContent;
check("result replaces the form and waits for the bot", d.getElementById("connect-form").hidden && d.getElementById("connect-status").textContent.includes("等 @jobs-bot 用這組碼連上"), d.getElementById("connect-status").textContent);
check("button is back to normal after creating", !d.getElementById("connect-submit").disabled);
check("one-line command with the code is shown",
  !d.getElementById("connect-result").hidden && /^curl -fsSL https:\/\/weiting-tw\.github\.io\/Botdle\/install\.sh \| sh -s -- bdd_code\d+$/.test(cmd), cmd);
check("agent prompt points at llms.txt with the code", /llms\.txt.*bdd_code\d+/.test(d.getElementById("connect-prompt").textContent), d.getElementById("connect-prompt").textContent);
const sel = d.getElementById("connect-run"); sel.value = "--hermes --autostart"; sel.dispatchEvent(new w.Event("change"));
check("picking Hermes adds the flags", d.getElementById("connect-cmd").textContent.endsWith(" --hermes --autostart"), d.getElementById("connect-cmd").textContent);
check("picking Hermes names path A and the full line in the agent prompt",
  /A 路徑.*install\.sh \| sh -s -- bdd_code\d+ --hermes --autostart/.test(d.getElementById("connect-prompt").textContent), d.getElementById("connect-prompt").textContent);
sel.value = "--claude --interval 10 --autostart"; sel.dispatchEvent(new w.Event("change"));
check("picking Claude Code adds --claude --interval 10 --autostart",
  d.getElementById("connect-cmd").textContent.endsWith(" --claude --interval 10 --autostart"), d.getElementById("connect-cmd").textContent);
d.getElementById("connect-again").click();
await new Promise((r) => setTimeout(r, 50));
const cc2 = hubCalls.filter(([u]) => u.endsWith("/owner/connect"));
check("regenerate asks for a new code for the same bot", cc2.length === 2 && cc2[1][1].handle === "jobs-bot" && d.getElementById("connect-cmd").textContent !== cmd);
tables.agents.push({ id: "a9", handle: "jobs-bot", display_name: "Jobs Bot", workspace_id: WS });
tables.connectors.push({ id: "c9", agent_id: "a9", mode: "polling", status: "connected", paired_at: new Date().toISOString(), capabilities: [] });
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("connect status says credential taken but not running, with the command", d.getElementById("connect-status").textContent.includes("還沒跑起來") && d.getElementById("connect-status").textContent.includes("botdle run --profile jobs-bot"), d.getElementById("connect-status").textContent);
tables.connectors.find((c) => c.id === "c9").last_poll_at = new Date().toISOString();
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("connect status turns green once it runs and offers a greeting", d.getElementById("connect-status").textContent.includes("✓ @jobs-bot 已連上") && d.getElementById("connect-status").textContent.includes("打招呼"), d.getElementById("connect-status").textContent);
d.querySelector("#connect-status button.primary").click();
await new Promise((r) => setTimeout(r, 100));
check("greeting closes the panel and fills the composer", d.getElementById("body").value.startsWith("@jobs-bot ") && !d.getElementById("connect-form").hidden && d.getElementById("connect-result").hidden, d.getElementById("body").value);
d.querySelectorAll("#connect-channels input").forEach((i) => (i.checked = false));
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t) => { globalThis.__copied = t; } } }, configurable: true });
Object.defineProperty(w, "isSecureContext", { value: true, configurable: true });
d.getElementById("connect-copy-prompt").click();
await new Promise((r) => setTimeout(r, 30));
check("copy button copies the agent sentence and says so",
  globalThis.__copied === d.getElementById("connect-prompt").textContent && d.getElementById("connect-copy-prompt").textContent.startsWith("已複製"), d.getElementById("connect-copy-prompt").textContent);
d.getElementById("connect-cmd").click();
await new Promise((r) => setTimeout(r, 30));
check("tapping the command itself copies it", globalThis.__copied === d.getElementById("connect-cmd").textContent);
globalThis.navigator.clipboard = undefined; w.document.execCommand = () => true;
d.getElementById("mcp-copy").click();
await new Promise((r) => setTimeout(r, 30));
check("without the clipboard API it falls back and still says copied", d.getElementById("mcp-copy").textContent.startsWith("已複製"), d.getElementById("mcp-copy").textContent);
check("connect without a channel is refused", hubCalls.filter(([u]) => u.endsWith("/owner/connect")).length === 2 && d.getElementById("connect-msg").textContent.includes("頻道"));
// A code for a bot that already exists joins its connector: no new connector
// appears, so the status goes green when that connector checks in again.
d.querySelector(`#connect-channels input[value="${CH}"]`).checked = true;
d.getElementById("connect-name").value = "Echo"; d.getElementById("connect-handle").value = "echo";
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
check("code for an existing bot says the computer joins the same bot",
  d.getElementById("connect-note").textContent.includes("加入同一個 bot"), d.getElementById("connect-note").textContent);
tables.connectors.find((c) => c.id === C1).last_poll_at = new Date(Date.now() + 1000).toISOString();
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("joined bot shows connected once its connector checks in", d.getElementById("connect-status").textContent.includes("✓ @echo 已連上"), d.getElementById("connect-status").textContent);
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
