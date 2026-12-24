// The first steps for someone new: say hello to the built-in bot, connect their
// own, get its first answer. web/app.js with a mocked Supabase client and hub.
//   cd web/tests && npm install jsdom@25 && node guide.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));
const WS = "ws1", ME = "u1", iso = (s = 0) => new Date(Date.now() - s * 1000).toISOString();
const store = { local: new Map(), session: new Map() };
const storage = (m) => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");

const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle[0].toUpperCase() + handle.slice(1), workspace_id: WS, created_by: ME, ...x });
const conn = (id, agent_id, x = {}) => ({ id, agent_id, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.10.0", paired_at: iso(5), last_poll_at: iso(), last_heartbeat_at: iso(), observed_poll_interval_seconds: 10, ...x });
const member = (agent_id, channel_id = "ch1") => ({ id: `m-${agent_id}-${channel_id}`, kind: "agent", agent_id, channel_id });
let n = 0;
const msg = (who, body, x = {}) => ({ id: `msg${++n}`, channel_id: "ch1", type: "text", body, hop: 0, attachments: [], mentioned_agent_ids: [], created_at: iso(-n),
  ...(who === ME ? { sender_kind: "human", sender_user_id: ME } : { sender_kind: "agent", sender_agent_id: who }), ...x });
// What a new person has: #general with the built-in bot in it.
const fresh = () => ({ channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "echo")], connectors: [conn("k1", "a1", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })], channel_members: [member("a1")],
  messages: [msg("x", "", { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a1", handle: "echo", display_name: "Echo" } })],
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [] });
let T, d, w, authCb, expires = 1800;

// The page, loaded (again) by `user` with what the browser kept.
async function load(user = ME) {
  w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window; d = w.document;
  for (const k of ["document", "location", "history", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  globalThis.window = w; globalThis.localStorage = storage(store.local); globalThis.sessionStorage = storage(store.session);
  const from = (t) => {
    const eq = []; let made = null;
    const q = { then: (ok, no) => { const rows = made ?? structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
      return Promise.resolve({ data: ["messages", "message_state_log"].includes(t) ? rows.reverse() : rows, error: null }).then(ok, no); } };
    for (const m of ["select", "order", "limit", "gte", "gt", "lte", "in"]) q[m] = () => q;
    q.eq = (k, v) => { eq.push([k, v]); return q; };
    q.insert = (r) => { made = [msg(ME, r.body, r)]; T[t].push(made[0]); return q; };
    return q;
  };
  globalThis.__mock = { createClient: () => ({ from, removeChannel() {}, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }) }) };
  globalThis.fetch = async (url, o) => {
    const b = JSON.parse(o?.body || "{}");
    if (!String(url).endsWith("/owner/connect")) return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: ME } }), text: async () => "" };
    if (!T.agents.some((a) => a.handle === b.handle)) { T.agents.push(agent("a2", b.handle, { display_name: b.display_name })); T.channel_members.push(member("a2")); }
    return { ok: true, json: async () => ({ connect_code: "bdd_code", agent: { handle: b.handle, display_name: b.display_name }, expires_at: iso(-expires) }) };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-guide-"));
  fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
  fs.writeFileSync(path.join(tmp, "app.mjs"), src);
  await import(path.join(tmp, "app.mjs"));
  authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: user, email: "me@example.com" } });
  await wait();
}
const $ = (id) => d.getElementById(id);
const again = async () => { d.dispatchEvent(new w.Event("visibilitychange")); await wait(400); };
const shown = () => !$("guide").hidden, text = () => ($("guide").hidden ? "" : $("guide").textContent);
const press = async (label) => { const b = [...$("guide").querySelectorAll("button")].find((x) => x.textContent === label || x.getAttribute("aria-label") === label); if (!b) throw new Error(`no button ${label} in: ${text()}`); b.click(); await wait(60); };
const send = async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300); };
const page = () => $("channel").classList.contains("welcome");
const reset = () => { store.local.clear(); store.session.clear(); store.local.set("botdle.lang", "zh-Hant"); T = fresh(); };

// --- the whole way
reset(); await load();
check("someone new sees three steps in the empty conversation", shown() && page() && $("guide").querySelectorAll("li").length === 3 && text().includes("歡迎來到 Botdle"), text());
check("the first is to say hello to the built-in bot", $("guide").querySelector("li.now b").textContent === "跟內建的 bot 說句話");
await press("跟 @echo 打招呼");
check("its button writes the words and leaves sending to the person", $("body").value.startsWith("@echo") && T.messages.length === 1);
check("and says how to send them", text().includes("按右下角的 ↑ 送出"), text());
$("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
check("at once, before the message is back, it says so", text().includes("等 @echo 回你"), text());
await wait(300);
check("once sent it waits for the answer, above the messages", text().includes("等 @echo 回你") && !page() && $("guide").querySelector(".wait"), text());
T.messages.push(msg("a1", "echo: hi")); await again();
check("the answer leads to the second step", text().startsWith("2/3接上你自己的 bot"), text());
check("which says beforehand that some bots only look once an hour", text().includes("一小時才收一次訊息"));
const before = $("guide").querySelector("button.primary"); await again();
check("reading again leaves its buttons alone", $("guide").querySelector("button.primary") === before);
await press("接上我的 bot");
check("its button opens 新增 bot", $("add-sheet").open);
$("pick-code").click(); $("connect-name").value = "Orca"; $("connect-name").dispatchEvent(new w.Event("input"));
$("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300);
check("with a code made, it waits for that bot", text().includes("等 @orca 連上"), text());
check("and the code is kept in this tab", store.session.get("botdle.connect")?.includes("bdd_code"));

// --- the phone loads the page again while they are in another app
await load();
check("loaded again, it still waits for that bot", text().includes("等 @orca 連上"), text());
await press("再看一次那段話");
check("and the same code is there to paste", $("add-sheet").open && !$("connect-result").hidden && $("connect-prompt").textContent.includes("bdd_code") && $("connect-form").hidden, $("connect-prompt").textContent);
$("connect-done").click();
T.connectors.push(conn("k2", "a2", { last_poll_at: null, last_heartbeat_at: null })); await again();
check("a bot that has its credential but isn't running: says so, with the way to the command", text().includes("程式還沒跑起來") && text().includes("看要執行什麼"), text());
check("the used code is not kept", !store.session.has("botdle.connect"));
await press("看要執行什麼");
check("that is on the bot's page", $("bot-sheet").open && $("bot-body").textContent.includes("botdle run --profile orca"));
Object.assign(T.connectors[1], { last_poll_at: iso(), last_heartbeat_at: iso() }); await again();
check("once it runs: the third step", text().startsWith("3/3叫它做第一件事"), text());
await load();
check("which goes on when the page is loaded again", text().startsWith("3/3"), text());
await press("請 @orca 介紹自己"); await send();
check("asked, it waits for the answer", text().includes("等 @orca 回你"), text());
T.connectors[1].last_poll_at = T.connectors[1].last_heartbeat_at = iso(4000); await again();
check("a bot that stopped meanwhile: says so instead of waiting", text().includes("現在沒辦法回你"), text());
T.connectors[1].last_poll_at = T.connectors[1].last_heartbeat_at = iso();
T.messages.push(msg("a2", "I am Orca")); await again();
check("its answer is the end", text().includes("@orca 回你了，完成") && $("guide").classList.contains("done"), text());
$("channels").querySelectorAll("li")[1].click(); await wait(300);
check("another channel doesn't undo it", text().includes("完成"), text());
await press("知道了");
check("then it is gone", !shown());
await load();
check("for good", !shown());

// --- finding it again, and putting it away
$("guide-open").click(); await wait(60);
check("新手引導 in the menu brings it back", shown());
await press("關閉"); check("and ✕ puts it away", !shown());
reset(); await load(); await press("先跳過");
check("skipping says where to find it", !shown() && $("toast").textContent.includes("新手引導"), $("toast").textContent);
check("and the empty channel looks as before", !page() && $("messages").querySelector(".empty").textContent.includes("你好"));
await load(); check("skipped stays skipped", !shown());
reset(); await load(); await press("直接接我的 bot");
check("the practice can be left out", $("add-sheet").open);

// --- who doesn't get it
reset(); T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2")); T.channel_members.push(member("a2")); await load();
check("someone who already has a bot isn't bothered", !shown());
reset(); T.connectors.push(conn("k2", "gone", { status: "revoked" })); await load();
check("nor someone who had one before", !shown());

// --- the other ways
reset(); T.agents.push(agent("a2", "orca")); await load();
check("a bot that was named but whose code is gone: goes on with that one", text().includes("@orca 取好名字了"), text());
await press("繼續接 @orca");
check("with its name filled in", $("add-sheet").open && $("connect-handle").value === "orca" && $("connect-name").value === "Orca" && !$("connect-form").hidden);
expires = -5; $("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300);
check("an expired code: says to make a new one", text().includes("過期"), text()); expires = 1800;
for (const [x, what] of [[{ capabilities: ["mcp"], version: "botdle-mcp/1" }, "請它來看 Botdle"], [{ version: "claude-cloud/1", observed_poll_interval_seconds: 3600 }, "隔一段時間才來收訊息"]]) {
  reset(); await load(); T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2", x)); T.channel_members.push(member("a2")); await again();
  check(`a bot that won't answer at once: says so (${what})`, text().includes(what), text());
}
reset(); await load(); T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2")); T.channel_members.push(member("a2", "ch2")); await again();
await press("請 @orca 介紹自己"); await wait(300);
check("a bot in another channel: goes there first", $("channel-title").textContent.includes("dev") && $("body").value.startsWith("@orca"), $("channel-title").textContent);

// --- nothing is left for the next person
reset(); store.session.set("botdle.connect", JSON.stringify({ user: "u2", handle: "theirs", code: "bdd_theirs", expiresAt: iso(-900) })); await load();
check("another person's code is not shown, and not kept", !text().includes("theirs") && !store.session.has("botdle.connect"));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
