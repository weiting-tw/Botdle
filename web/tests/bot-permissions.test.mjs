// What a bot may do in Botdle, on the page: both layers, who can change which,
// what Botdle enforces and what is only stated. web/app.js with a mocked
// Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node bot-permissions.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-may-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
// jsdom has no dialogs that open.
w.HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
w.HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); this.dispatchEvent(new w.Event("close")); };
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9";
const agent = (id, handle, created_by) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by });
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: BOSS }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "mine", ME), agent("a2", "jobs", BOSS), agent("a3", "orphan", "gone")],
  connectors: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
  message_state_log: [{ id: 1, message_id: "t1", state: "failed", reason_code: "bot_permission", detail: { agent_id: "a2", not_woken: true, denied_by: "workspace" }, created_at: iso(4) }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }, { workspace_id: WS, user_id: BOSS, role: "owner" }],
  bot_permission_blocks: [],
  messages: [{ id: "t1", channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "@jobs 幫忙", mentioned_agent_ids: ["a2"], created_at: iso(5), hop: 0 }],
};
const hubCalls = [], reads = []; let hubError = null, owner = BOSS;
function from(t) {
  reads.push(t);
  const eq = [];
  const q = { then: async (ok, no) => Promise.resolve({ data: structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v)), error: null }).then(ok, no) };
  for (const m of ["order", "limit", "gte", "in", "select"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: owner } }) };
  const b = JSON.parse(opts.body);
  hubCalls.push([p, b]);
  if (hubError) return { ok: false, status: 403, json: async () => ({ message: hubError }) };
  const row = { agent_id: p.split("/")[3], layer: b.layer, action: b.action, channel_id: b.channel_id ?? null };
  T.bot_permission_blocks = T.bot_permission_blocks.filter((x) => JSON.stringify(x) !== JSON.stringify(row)).concat(b.allowed ? [] : [row]);
  return { ok: true, json: async () => ({}) };
};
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

const d = w.document, $ = (id) => d.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + (info ?? ""))); };
const box = (agent, layer, action, channel = "") => d.querySelector(`[data-guard="${agent} ${layer} ${channel} ${action}"]`);
const set = async (b, on) => { if (!b) return; b.checked = on; b.dispatchEvent(new w.Event("change")); await wait(); };
const bot = async (name) => { $("bot-sheet").close(); [...d.querySelectorAll("#bots button")].find((b) => b.textContent.includes("@" + name))?.click(); await wait(); };

authCb("SIGNED_IN", { user: { id: ME, email: "me@example.test" }, access_token: "t" });
await wait(600);
check("a mention that was not allowed says so", $("messages").textContent.includes("沒有叫醒其他 bot 的權限"), $("messages").textContent.slice(0, 300));
check("nothing is read before a sheet is open", !reads.includes("bot_permission_blocks"));

await bot("mine");
const text = () => $("bot-body").textContent;
check("by default all six boxes are ticked", d.querySelectorAll("#bot-body [data-guard]").length === 6 && [...d.querySelectorAll("#bot-body [data-guard]")].every((b) => b.checked), text());
check("my own bot: I change the owner's side, not the workspace's", box("a1", "bot_owner", "wake_bots")?.disabled === false && box("a1", "workspace", "wake_bots")?.disabled === true);
check("it says what Botdle enforces, what is only stated, and what is out of reach",
  text().includes("平台保證") && text().includes("外部宣告，僅供參考") && text().includes("git push") && !d.querySelector('[data-guard*="push"]'), text());
check("and that what was sent before still arrives, with what does stop it", ["已經派出", "撤銷", "只聽真人"].every((x) => d.querySelector("#bot-body .guard").textContent.includes(x)), text());
await set(box("a1", "bot_owner", "wake_bots"), false);
check("unticking sends that side, that action", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/agents/a1/permissions", { layer: "bot_owner", action: "wake_bots", allowed: false, channel_id: null }]), JSON.stringify(hubCalls));
check("and shows it, with the reason on the other side", box("a1", "bot_owner", "wake_bots")?.checked === false && box("a1", "workspace", "wake_bots")?.checked === true
  && box("a1", "workspace", "wake_bots").closest("label").textContent.includes("bot 擁有者已關掉"), text());
check("tasks need waking: the page says they are stopped too, as the hub does", ["bot_owner", "workspace"].every((l) => box("a1", l, "create_tasks")?.checked && box("a1", l, "create_tasks").closest("label").textContent.includes("不能叫醒其他 bot，所以現在不行")), text());
hubError = "only the owner of the bot can change this";
await set(box("a1", "bot_owner", "attach_files"), false);
check("a refusal puts the tick back", box("a1", "bot_owner", "attach_files")?.checked === true && $("toast").textContent.includes("沒存成功"), $("toast").textContent);
hubError = null;
await bot("jobs");
check("someone else's bot, as a plain member: nothing to change", d.querySelectorAll("#bot-body [data-guard]").length === 6 && [...d.querySelectorAll("#bot-body [data-guard]")].every((b) => b.disabled));

T.workspace_members[0].role = "admin";
await bot("jobs");
check("as an admin: the workspace's side, not the owner's", box("a2", "workspace", "wake_bots")?.disabled === false && box("a2", "bot_owner", "wake_bots")?.disabled === true);
$("bot-sheet").close(); $("channel-gear").click(); await wait();
const line = (id) => d.querySelector(`#channel-bots details[data-row="${id}"]`);
check("channel settings: a line per bot in it, with what it can't do", line("a1")?.querySelector("summary").textContent.includes("不能：叫醒其他 bot、交任務給其他 bot") && line("a2") && !line("a2").querySelector("summary .pill.warn") && !line("a3"), $("channel-guard")?.textContent);
check("what is off is read on the closed row, in words", line("a1")?.open === false && line("a1").querySelector("summary .pill")?.textContent === "不能：叫醒其他 bot、交任務給其他 bot", line("a1")?.outerHTML.slice(0, 300));
check("its three switches are in that row, and nowhere else", line("a2")?.querySelectorAll("[data-guard]").length === 3 && d.querySelectorAll("#channel-panel [data-guard]").length === 6);
line("a2") && (line("a2").open = true);
box("a2", "workspace", "attach_files", "ch1")?.focus();
await set(box("a2", "workspace", "attach_files", "ch1"), false);
check("for this channel only", hubCalls.at(-1)?.[1].channel_id === "ch1" && hubCalls.at(-1)[1].layer === "workspace", JSON.stringify(hubCalls.at(-1)));
check("the keyboard stays on that switch", d.activeElement === box("a2", "workspace", "attach_files", "ch1"), d.activeElement?.outerHTML.slice(0, 120));
check("the line stays open and says so", line("a2")?.open && line("a2").querySelector("summary").textContent.includes("不能：傳檔案"), line("a2")?.textContent);
$("channel-sheet").close(); await bot("jobs");
check("the bot's page names the channel; its own boxes stay ticked", text().includes("在 #general 另外關掉了：傳檔案") && box("a2", "workspace", "attach_files")?.checked === true
  && !box("a2", "workspace", "attach_files").closest("label").textContent.includes("已關掉"), text());

owner = ME; T.workspace_members = [{ workspace_id: WS, user_id: ME, role: "owner" }];
authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600);
await bot("orphan");
check("a bot whose person has left is the workspace owner's", box("a3", "bot_owner", "wake_bots")?.disabled === false);

const kept = T.bot_permission_blocks; T.bot_permission_blocks = null;
await bot("mine");
check("when it can't be read, the page says so where the boxes would be", !d.querySelector("#bot-body [data-guard]") && text().includes("讀不到 bot 能做的事") && d.getElementById("bot-body").lastElementChild.textContent.includes("刪除這個 bot"), text());
T.bot_permission_blocks = kept;

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
