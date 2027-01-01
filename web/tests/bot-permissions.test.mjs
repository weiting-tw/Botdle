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
  message_state_log: [{ id: 1, message_id: "t1", state: "failed", reason_code: "bot_permission", detail: { agent_id: "a2", not_woken: true, denied_by: "workspace" }, at: iso(4) }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }, { workspace_id: WS, user_id: BOSS, role: "owner" }],
  bot_permission_blocks: [{ agent_id: "a1", layer: "workspace", action: "wake_bots", channel_id: null }],
  messages: [{ id: "t1", channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "@jobs 幫忙", mentioned_agent_ids: ["a2"], created_at: iso(5), hop: 0 }],
};
const hubCalls = [], reads = []; let hubError = null, owner = BOSS, home = WS, held = null; // held: what lets go of each answer about the permissions, while they are kept back
function from(t) {
  reads.push(t);
  const eq = [];
  const answer = async () => {
    const data = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (held && t === "bot_permission_blocks") await new Promise((go) => held.push(go));
    return { data, error: null };
  };
  const q = { then: (ok, no) => answer().then(ok, no) };
  for (const m of ["order", "limit", "gte", "is", "in", "select"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: (name) => { // sub: the live connection of the open channel, not the one of the work list
    const it = { on: () => it, subscribe: (status) => { if (!name.startsWith("botdle-work-")) sub = { status }; return it; } };
    return it;
  },
  removeChannel: () => {}, realtime: { setAuth: async () => {} },
}) };
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: home, name: "W", owner_id: owner } }) };
  const b = JSON.parse(opts.body);
  hubCalls.push([p, b]);
  if (hubError) return { ok: false, status: 403, json: async () => ({ message: hubError }) };
  if (b.mode) { // of create_channels: no row is "ask"
    const agent_id = p.split("/")[3];
    T.bot_permission_blocks = T.bot_permission_blocks.filter((x) => !(x.agent_id === agent_id && x.layer === b.layer && x.action === b.action))
      .concat(b.mode === "ask" ? [] : [{ agent_id, layer: b.layer, action: b.action, channel_id: null, mode: b.mode, set_by: ME }]);
    return { ok: true, json: async () => ({}) };
  }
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
const asks = () => reads.filter((t) => t === "bot_permission_blocks").length, under = () => $("messages").textContent;
check("it says who turned it off, and whom to ask", under().includes("是工作區管理者關掉的") && under().includes("請工作區管理者在發訊息那個 bot 的頁面打開") && !under().includes("這個頻道的權限"), under());
T.message_state_log = [{ ...T.message_state_log[0], id: T.message_state_log[0].id + 1 }]; // a new note, so it is drawn again
w.dispatchEvent(new w.Event("focus")); await wait(400);
check("to tell one channel from all, what is set is read once", asks() === 1, asks());
T.bot_permission_blocks = [{ agent_id: "a1", layer: "workspace", channel_id: "ch1", action: "wake_bots" }];
T.message_state_log = [{ ...T.message_state_log[0], id: T.message_state_log[0].id + 1, at: iso(-3600) }]; // the hub's clock is ahead
w.dispatchEvent(new w.Event("focus")); await wait(400);
check("a message that failed since: read again, once, and says what is set now", asks() === 2 && under().includes("請工作區管理者在發訊息那個 bot 的頁面，打開這個頻道的權限"), [asks(), under()]);
T.bot_permission_blocks = []; T.message_state_log = [{ ...T.message_state_log[0], id: T.message_state_log[0].id + 1, at: iso(4) }];

await bot("mine");
const state = () => $("bot-page-state").textContent, dot = () => !$("bot-rights-dot").hidden;
check("nothing is taken away: the first page says nothing of it, and its tab has no dot", $("bot-sheet").open && !$("bot-page-state").querySelector(".limits") && !dot(), state());
check("a column for the bot's owner and one for the workspace, and each box is named after both", [...d.querySelectorAll("#bot-page-rights thead th")].map((x) => x.textContent).join("|") === "所有頻道|bot 的主人|工作區管理者" && box("a1", "workspace", "attach_files").getAttribute("aria-label") === "傳檔案，工作區管理者的設定");
const text = () => $("bot-body").textContent;
check("by default all six boxes are ticked", d.querySelectorAll("#bot-body input[data-guard]").length === 6 && [...d.querySelectorAll("#bot-body input[data-guard]")].every((b) => b.checked), text());
check("my own bot: I change the owner's side, not the workspace's", box("a1", "bot_owner", "wake_bots")?.disabled === false && box("a1", "workspace", "wake_bots")?.disabled === true);
const more = () => $("bot-page-rights").querySelector(".learn-more");
check("it says in sight what is out of reach, and what Botdle enforces one press further", !more().open && text().includes("Botdle 管不到") && text().includes("花錢") && !more().textContent.includes("管不到")
  && more().textContent.includes("Botdle 會擋") && more().textContent.includes("都不會改變這些權限") && !d.querySelector('[data-guard*="push"]'), text());
more().open = true;
check("and that what was sent before still arrives, with what does stop it", ["關掉之前發出的訊息", "中斷", "只聽真人"].every((x) => d.querySelector("#bot-body .guard").textContent.includes(x)), text());
await set(box("a1", "bot_owner", "wake_bots"), false);
check("unticking sends that side, that action", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/agents/a1/permissions", { layer: "bot_owner", action: "wake_bots", allowed: false, channel_id: null }]), JSON.stringify(hubCalls));
check("and shows it, with the reason on the other side", box("a1", "bot_owner", "wake_bots")?.checked === false && box("a1", "workspace", "wake_bots")?.checked === true
  && box("a1", "workspace", "wake_bots").closest("tr").textContent.includes("bot 的主人關掉了"), text());
check("what was unfolded stays open when a box is changed", more().open);
check("tasks need waking: the page says they are stopped too, as the hub does", ["bot_owner", "workspace"].every((l) => box("a1", l, "create_tasks")?.checked && box("a1", l, "create_tasks").closest("tr").textContent.includes("不能叫醒其他 bot，所以現在不行")), text());
check("the first page begins with what it can't do and why", state().includes("有 2 件事現在不能做") && state().includes("叫醒其他 bot：bot 的主人關掉了") && state().includes("交任務給其他 bot：不能叫醒其他 bot") && !!($("bot-page-state").querySelector(".limits").compareDocumentPosition($("bot-page-state").querySelector(".mention-bot")) & 4), state());
check("the tab of permissions has a dot, in words too", dot() && $("bot-tab-rights").textContent.replace(/\s+/g, " ") === "權限 （有事情被關掉）", $("bot-tab-rights").textContent);
$("bot-page-state").querySelector(".limits button").click();
check("and from there one press leads to them", !$("bot-page-rights").hidden && $("bot-page-state").hidden && d.activeElement === $("bot-tab-rights"));
hubError = "only the owner of the bot can change this";
await set(box("a1", "bot_owner", "attach_files"), false);
check("a refusal puts the tick back", box("a1", "bot_owner", "attach_files")?.checked === true && $("toast").textContent.includes("沒存成功"), $("toast").textContent);
hubError = null;
await bot("jobs");
check("someone else's bot, as a plain member: nothing to change", d.querySelectorAll("#bot-body input[data-guard]").length === 6 && [...d.querySelectorAll("#bot-body input[data-guard]")].every((b) => b.disabled));

T.workspace_members[0].role = "admin";
await bot("jobs");
check("as an admin: the workspace's side, not the owner's", box("a2", "workspace", "wake_bots")?.disabled === false && box("a2", "bot_owner", "wake_bots")?.disabled === true);
$("bot-sheet").close(); $("channel-gear").click(); await wait();
const line = (id) => d.querySelector(`#channel-bots button[data-row="${id}"]`), page = $("bot-page-rights"), each = () => page.querySelector('[data-id^="each"]'), row = (id) => each().querySelector(`details[data-row="${id}"]`), idle = (action) => box("a1", "workspace", action, "ch1");
check("channel settings: a line per bot in it, with what it can't do, in words", line("a1")?.querySelector(".pill")?.textContent === "不能：叫醒其他 bot、交任務給其他 bot" && line("a2") && !line("a2").querySelector(".pill.warn") && !line("a3"), $("channel-bots").textContent);
check("the first page counts them", $("room-bots").textContent.includes("1 個 bot 有事情不能做"), $("room-bots").textContent);
{
  const jobs = T.agents.find((a) => a.id === "a2"), said = async () => { w.dispatchEvent(new w.Event("focus")); await wait(400); return $("room-bots").textContent; };
  jobs.plan_pause = "rate"; let now = await said(); check("and one that the plan stopped", now.includes("2 個 bot 有事情不能做"), now);
  jobs.plan_pause = null; now = await said(); check("not any more once it goes on", now.includes("1 個 bot 有事情不能做"), now);
  T.connectors.push({ id: "away", agent_id: "a2", status: "offline", capabilities: ["mcp"], last_poll_at: new Date().toISOString(), away_since: new Date().toISOString() });
  now = await said(); check("and one that is used elsewhere", now.includes("2 個 bot 有事情不能做"), now);
  T.connectors.at(-1).away_since = null; now = await said(); check("and not once it is back", now.includes("1 個 bot 有事情不能做"), now);
}
line("a1").click(); await wait(); $("bot-tab-rights").click();
check("its three switches for a channel are with the others, the open channel's unfolded and marked", $("bot-title").textContent === "MINE" && !d.querySelector("#channel-panel [data-guard]") && row("ch1").open && row("ch1").querySelectorAll("[data-guard]").length === 3 && row("ch1").querySelector("summary").textContent.includes("目前") && each().querySelectorAll("details").length === 1, each().innerHTML);
check("its line says what it can't do there", row("ch1").querySelector("summary").textContent.includes("不能：叫醒其他 bot、交任務給其他 bot"), row("ch1").textContent);
check("one that is set but stopped elsewhere keeps its tick, in grey, and says so in its own name", ["wake_bots", "create_tasks"].every((x) => idle(x).checked && idle(x).matches(".idle") && idle(x).closest("label").textContent.includes("現在沒有作用")) && idle("wake_bots").closest("label").textContent.includes("bot 的主人關掉了") && idle("create_tasks").closest("label").textContent.includes("不能叫醒其他 bot"), each().textContent);
check("one that works says nothing of the kind", idle("attach_files").checked && !idle("attach_files").matches(".idle") && !idle("attach_files").closest("label").textContent.includes("沒有作用"));
check("and that no setting was changed", row("ch1").textContent.includes("沒有被改掉"), row("ch1").textContent);
$("bot-sheet").close(); await wait(); check("closed: back in the list, on its line", $("channel-sheet").open && d.activeElement === line("a1") && !$("channel-bots").hidden, d.activeElement?.outerHTML.slice(0, 120));
T.channel_members.push({ id: "m3", kind: "agent", agent_id: "a2", channel_id: "ch2" });
line("a2").click(); await wait(); $("bot-tab-rights").click(); more().open = true;
check("the other channels it is in are there too, folded", [...each().querySelectorAll("details")].map((x) => `${x.dataset.row} ${x.open}`).join() === "ch1 true,ch2 false", each().innerHTML);
row("ch1").open = false; row("ch2").open = true;
box("a2", "workspace", "attach_files", "ch2").focus();
await set(box("a2", "workspace", "attach_files", "ch2"), false);
check("for this channel only", hubCalls.at(-1)?.[1].channel_id === "ch2" && hubCalls.at(-1)[1].layer === "workspace", JSON.stringify(hubCalls.at(-1)));
check("the keyboard stays on that switch, and what was unfolded or folded stays so", d.activeElement === box("a2", "workspace", "attach_files", "ch2") && more().open && row("ch2").open && !row("ch1").open, d.activeElement?.outerHTML.slice(0, 120));
await set(box("a2", "workspace", "attach_files", "ch2"), true); await set(box("a2", "workspace", "attach_files", "ch1"), false);
check("the switch is off and not called without effect, and its lines say it", !box("a2", "workspace", "attach_files", "ch1").checked && !box("a2", "workspace", "attach_files", "ch1").matches(".idle") && row("ch1").querySelector("summary").textContent.includes("不能：傳檔案") && !row("ch2").querySelector("summary").textContent.includes("不能") && line("a2").textContent.includes("不能：傳檔案") && $("room-bots").textContent.includes("2 個 bot"), line("a2")?.textContent);
const off = (action) => box("a2", "workspace", action, "ch1").closest("label").textContent;
check("and it says who turned it off here", off("attach_files").includes("工作區管理者在這個頻道關掉了") && !off("wake_bots").includes("關掉"), row("ch1").textContent);
const only = T.bot_permission_blocks, reopen = async (more) => { T.bot_permission_blocks = [...only, ...more]; $("bot-sheet").close(); $("channel-sheet").close(); $("channel-gear").click(); await wait(); line("a2").click(); await wait(); $("bot-tab-rights").click(); };
await reopen([{ agent_id: "a2", layer: "bot_owner", channel_id: null, action: "attach_files" }]);
check("and when its owner did as well: both", off("attach_files").includes("bot 的主人和工作區管理者都關掉了"), off("attach_files"));
await reopen([{ agent_id: "a2", layer: "bot_owner", channel_id: null, action: "wake_bots" }, { agent_id: "a2", layer: "workspace", channel_id: null, action: "wake_bots" }]);
check("both sides in every channel: both too", off("wake_bots").includes("都關掉了"), off("wake_bots"));
T.bot_permission_blocks = only;
$("bot-sheet").close();
$("channel-sheet").close(); await bot("jobs");
check("off in one channel only: on the first page and with a dot as well", dot() && state().includes("工作區管理者在 #general 另外關掉了：傳檔案") && !state().includes("件事現在不能做"), state());
check("the page of permissions names the channel; the boxes for all channels stay ticked", row("ch1").querySelector("summary").textContent.includes("不能：傳檔案") && box("a2", "workspace", "attach_files")?.checked === true
  && !box("a2", "workspace", "attach_files").closest("tr").textContent.includes("已關掉"), text());

T.workspace_members[0].role = "member"; w.dispatchEvent(new w.Event("focus")); await wait(400); await bot("jobs");
check("a plain member reads what is off in one channel, without its switches", $("bot-page-rights").textContent.includes("在 #general 另外關掉了：傳檔案") && !each() && !box("a2", "workspace", "attach_files", "ch1"), $("bot-page-rights").textContent);

// A failed message, after what is set and what was written down are changed.
T.workspace_members[0].role = "admin";
const failed = async (denied_by, blocks, sender = "a1", more = {}) => {
  $("bot-sheet").close(); T.bot_permission_blocks = blocks;
  T.message_state_log = [{ ...T.message_state_log[0], id: T.message_state_log[0].id + 1, detail: { agent_id: "a2", not_woken: true, ...denied_by && { denied_by } }, ...more }]; T.messages[0].sender_agent_id = sender; // a new note, so it is drawn again
  await bot(sender === "a1" ? "mine" : "jobs"); $("bot-sheet").close(); // reads what is set again
  w.dispatchEvent(new w.Event("focus")); await wait(400); return $("messages").textContent;
};
const block = (agent_id, layer, channel_id = null) => ({ agent_id, layer, action: "wake_bots", channel_id }); // as the hub above keeps them
let said = await failed("workspace", [block("a1", "workspace", "ch1")]);
check("turned off for this channel only: says where to turn it on", said.includes("是工作區管理者關掉的") && said.includes("到發訊息那個 bot 的頁面，打開這個頻道的權限"), said);
said = await failed("workspace", [block("a1", "workspace", "ch1"), block("a1", "workspace")]);
check("off in every channel too: not called this channel's, nor sent to its settings", said.includes("是工作區管理者關掉的") && said.includes("到發訊息那個 bot 的頁面打開") && !said.includes("這個頻道的權限"), said);
said = await failed("workspace", [block("a1", "workspace", "ch2")]);
check("off in another channel only: here it is allowed now", said.includes("是工作區管理者關掉的") && said.includes("現在已經打開了"), said);
said = await failed("bot_owner", [block("a1", "bot_owner")]);
check("the owner of the sending bot, to that owner: you can turn it on", said.includes("是它的主人關掉的") && said.includes("到發訊息那個 bot 的頁面打開") && !said.includes("請"), said);
said = await failed("bot_owner", [block("a2", "bot_owner")], "a2");
check("and to someone else: whom to ask", said.includes("是它的主人關掉的") && /請 .+ 在發訊息那個 bot 的頁面打開/.test(said), said);
for (const [where, channel_id, both] of [["every channel", null, true], ["this channel", "ch1", true], ["another channel", "ch2", false]]) {
  said = await failed("bot_owner", [block("a1", "bot_owner"), block("a1", "workspace", channel_id)]);
  check(`the owner, and the workspace in ${where}: ${both ? "wait for both, as one alone can't undo it" : "only the owner"}`, said.includes("是它的主人關掉的") && said.includes(both ? "等兩邊都打開" : "到發訊息那個 bot 的頁面打開"), said);
}
said = await failed("bot_owner", [block("a1", "workspace")]);
check("the owner's then, who has allowed it since, and now the workspace's: the owner then, an admin now", said.includes("是它的主人關掉的") && said.includes("到發訊息那個 bot 的頁面打開") && !said.includes("兩邊") && !said.includes("都關掉"), said);
said = await failed("bot_owner", [block("a2", "workspace")], "a2");
check("and it is an admin who is told where, not that bot's owner who is asked", said.includes("是它的主人關掉的") && said.includes("到發訊息那個 bot 的頁面打開") && !said.includes("請"), said);
said = await failed("workspace", [block("a2", "bot_owner")], "a2");
check("the workspace's then, and now only its owner's: an admin then, the owner now", said.includes("是工作區管理者關掉的") && /請 .+ 在發訊息那個 bot 的頁面打開/.test(said) && !said.includes("請工作區管理者"), said);
said = await failed("workspace", []);
check("allowed by all since: says so", said.includes("是工作區管理者關掉的") && said.includes("現在已經打開了"), said);
said = await failed("bot_owner", [block("a1", "bot_owner")]);
await bot("mine"); await set(box("a1", "bot_owner", "wake_bots"), true); $("bot-sheet").close();
check("allowed on the bot's page: the message says so at once", said.includes("到發訊息那個 bot 的頁面打開") && under().includes("現在已經打開了"), under());
said = await failed(null, []);
check("an old record that does not say who: the words it had", said.includes("沒有叫醒其他 bot 的權限") && !said.includes("關掉的"), said);
said = await failed(null, [], "a1", { reason_code: "human_only" });
check("people only: says who set it", said.includes("工作區擁有者把這個 bot 設成只聽真人的指令"), said);
said = await failed(null, [], "a1", { reason_code: "channel_paused" });
check("a paused channel: says who can resume it", said.includes("由工作區的擁有者或管理員恢復頻道後再試"), said);

owner = ME; T.workspace_members = [{ workspace_id: WS, user_id: ME, role: "owner" }];
T.message_state_log = [{ ...T.message_state_log[0], reason_code: "bot_permission", detail: { agent_id: "a2", not_woken: true, denied_by: "workspace" } }];
const readBefore = asks();
authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600);
check("what was read is gone with the person who signed out: the next one reads it again", asks() === readBefore + 1, [readBefore, asks()]);
await bot("orphan");
check("a bot whose person has left is the workspace owner's", box("a3", "bot_owner", "wake_bots")?.disabled === false);

// Making channels: three answers on each side, and the stricter one counts.
await bot("mine");
const rule = (layer) => box("a1", layer, "create_channels"), effect = () => d.querySelector("#bot-body .guard-ask > div").textContent;
const pick = async (layer, mode) => { rule(layer).value = mode; rule(layer).dispatchEvent(new w.Event("change")); await wait(); };
check("making channels: an admin is asked first, on both sides", rule("bot_owner")?.value === "ask" && rule("workspace")?.value === "ask" && effect() === "建立頻道擁有者或管理員同意後才會建立"
  && [...rule("workspace").options].map((o) => o.textContent).join() === "不行,先問管理員,可以直接建" && rule("workspace").getAttribute("aria-label") === "建立頻道，工作區管理者的設定", effect());
T.bot_permission_blocks = []; await pick("bot_owner", "allow");
check("a choice sends that side and the answer", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/agents/a1/permissions", { layer: "bot_owner", action: "create_channels", mode: "allow" }]), JSON.stringify(hubCalls.at(-1)));
check("one side alone still asks, and a row that allows takes nothing away", rule("bot_owner").value === "allow" && effect().includes("同意後才會建立") && !dot() && !state().includes("現在不能做"), `${effect()} ${state()}`);
await pick("workspace", "allow");
check("both: without asking", effect() === "建立頻道可以直接建，不用先問" && !dot(), effect());
const mineRow = T.bot_permission_blocks.find((x) => x.layer === "bot_owner"); mineRow.set_by = "gone"; $("bot-sheet").close(); await bot("mine");
check("what the bot's former owner allowed does not count: asked first again", rule("bot_owner").value === "ask" && effect().includes("同意後才會建立"), effect());
mineRow.set_by = ME;
rule("workspace").focus(); await pick("workspace", "off");
check("one side says no: it can't, and the first page says so", effect().includes("工作區管理者已在所有頻道關掉") && dot() && state().includes("有 1 件事現在不能做") && state().includes("建立頻道：工作區管理者已在所有頻道關掉"), `${effect()} ${state()}`);
check("the keyboard stays on that choice", d.activeElement === rule("workspace"), d.activeElement?.outerHTML.slice(0, 120));
hubError = "workspace owner or admin required"; await pick("workspace", "allow"); hubError = null;
check("a refusal puts the choice back", rule("workspace").value === "off" && $("toast").textContent.includes("沒存成功"), $("toast").textContent);
$("bot-sheet").close(); $("channel-gear").click(); await wait();
check("it is not for one channel: its settings have no such switch", !d.querySelector('#channel-panel [data-guard*="create_channels"]') && !d.querySelector("#channel-panel").textContent.includes("建立頻道"));
$("channel-sheet").close();
T.workspace_members = [{ workspace_id: WS, user_id: ME, role: "member" }, { workspace_id: WS, user_id: BOSS, role: "owner" }]; T.workspaces[0].owner_id = owner = BOSS;
authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600);
await bot("mine");
check("a member with a bot chooses for the bot's side only", rule("bot_owner").disabled === false && rule("workspace").disabled === true);
await bot("jobs");
check("and for someone else's bot nothing", box("a2", "bot_owner", "create_channels").disabled && box("a2", "workspace", "create_channels").disabled);
$("bot-sheet").close(); T.workspace_members = [{ workspace_id: WS, user_id: ME, role: "owner" }]; T.workspaces[0].owner_id = owner = ME;
authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600);

const kept = T.bot_permission_blocks; T.bot_permission_blocks = null;
await bot("mine");
check("when it can't be read, the page says so where the boxes would be", !d.querySelector("#bot-body [data-guard]") && text().includes("讀不到 bot 能做的事") && $("bot-page-link").lastElementChild.textContent.includes("刪除這個 bot") && $("bot-page-state").textContent.includes("讀不到 bot 能做的事") && $("bot-page-rights").textContent.includes("讀不到 bot 能做的事"), text());
$("bot-sheet").close();
check("nor does a failed message say who can allow it now", under().includes("是工作區管理者關掉的") && under().includes("或在發訊息那個 bot 的頁面打開"), under());
T.bot_permission_blocks = [block("a1", "workspace")]; let before = asks();
sub.status("CHANNEL_ERROR"); sub.status("SUBSCRIBED"); await wait(400);
check("connected again: it is read once more", asks() === before + 1 && under().includes("或到發訊息那個 bot 的頁面打開"), [asks() - before, under()]);
sub.status("CHANNEL_ERROR"); sub.status("SUBSCRIBED"); await wait(400);
check("and not after that, as it was read", asks() === before + 1, asks() - before);

// Answers that come late.
held = []; await bot("mine"); $("bot-sheet").close();
T.bot_permission_blocks = [block("a1", "workspace", "ch1")]; await bot("mine"); $("bot-sheet").close();
const [older, newer] = held; held = null;
newer(); await wait(); older(); await wait();
check("asked twice, the first answer comes last: the later question counts", under().includes("或到發訊息那個 bot 的頁面，打開這個頻道的權限"), under());
// Out, and into another workspace, where this is set, with a question about the one before still on its way.
const moveTo = async (id, blocks, between = () => {}) => {
  held = []; await bot("mine"); $("bot-sheet").close(); const [there] = held; held = null;
  authCb("SIGNED_OUT", null); await wait(); await between(there);
  home = id; for (const rows of Object.values(T)) for (const r of rows) if (r.workspace_id) r.workspace_id = home;
  T.workspaces = [{ id: home, name: "W2", owner_id: ME }]; T.bot_permission_blocks = blocks;
  authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600); return there;
};
const there = await moveTo("ws2", [block("a1", "bot_owner"), block("a1", "workspace")]), here = under();
there(); await wait();
check("in another workspace, an answer about the one before changes nothing", here.includes("等兩邊都打開") && under().includes("等兩邊都打開"), [here, under()]);
await moveTo("ws3", [block("a1", "workspace")], async (late) => { late(); await wait(); held = []; });
check("nor when it comes before anything is known of this one", held.length === 1 && under().includes("或在發訊息那個 bot 的頁面打開"), [held.length, under()]);
await bot("mine");
check("and the bot's page shows no boxes of the one before", $("bot-sheet").open && !d.querySelector("#bot-body [data-guard]"), text());
$("bot-sheet").close(); held.forEach((go) => go()); held = null; await wait();
check("and then it is what is set here", under().includes("或到發訊息那個 bot 的頁面打開"), under());

// Turned off after it was read, and two messages failed since. This computer's clock is ahead of the hub's.
T.bot_permission_blocks = []; await bot("mine"); $("bot-sheet").close(); const open = under();
T.bot_permission_blocks = [block("a1", "workspace")]; held = [];
const [note] = T.message_state_log; T.messages.push({ ...T.messages[0], id: "t2" });
T.message_state_log = [{ ...note, id: note.id + 1, at: iso(1) }, { ...note, id: note.id + 2, message_id: "t2", at: iso(2) }];
w.dispatchEvent(new w.Event("focus")); await wait(400);
check("failed since it was read: not called allowed while that is read again, once for both", open.includes("現在已經打開了") && !under().includes("現在已經打開了") && held.length === 1, [held.length, under()]);
held.splice(0).forEach((go) => go()); await wait();
check("and then both say whom to ask", under().split("或到發訊息那個 bot 的頁面打開").length === 3, under());
await bot("mine"); $("bot-sheet").close(); before = held.length;
sub.status("CHANNEL_ERROR"); sub.status("SUBSCRIBED"); await wait(400);
check("connected again while it is on its way: asked again, as that one may be lost", before === 1 && held.length === 2, [before, held.length]);
held.forEach((go) => go()); held = null; await wait();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
