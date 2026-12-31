// Who is in a channel: the number under its name, the list behind it, a long list
// that shows its first rows, and the notice of a paused one. web/app.js with a
// mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node channel-members.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-members-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
let phone = false;
globalThis.matchMedia = (q) => ({ get matches() { return q.includes("max-width: 760px") && phone; }, addEventListener() {} });
// As in a browser, a dialog tells when it closes.
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9", PAL = "u2", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const chan = (id, name, more = {}) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null, created_by: BOSS, archived_at: null, archived_by: null, is_default: false, ...more });
const said = (id, ch, more = {}) => ({ id, workspace_id: WS, channel_id: ch, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: `${id} 說的話`, created_at: iso(600), hop: 1, reply_to_id: null, attachments: [], meta: {}, ...more });
const start = () => ({
  // The default channel has another name now, so "general" is not what makes it one.
  channels: [chan("c-dev", "dev"), chan("c-home", "lobby", { is_default: true }), chan("c-mine", "mine", { created_by: ME }), chan("c-trip", "trip")],
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS, created_by: ME }, { id: "a2", handle: "finch", display_name: "Finch", workspace_id: WS, created_by: ME }],
  connectors: [{ id: "k1", agent_id: "a1", status: "connected", capabilities: [], version: "botdle-py/0.12.0", paired_at: iso(9000), last_heartbeat_at: iso(), last_poll_at: iso() }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member", display_name: "小安" }, { workspace_id: WS, user_id: PAL, role: "admin", display_name: "阿哲" }],
  channel_members: ["c-dev", "c-home", "c-trip"].map((c) => ({ id: `m-${c}`, kind: "agent", agent_id: "a1", channel_id: c, permission: "post" }))
    .concat({ id: "m-me", workspace_id: WS, kind: "human", user_id: ME, channel_id: "c-mine", permission: "admin" }, { id: "m-boss", workspace_id: WS, kind: "human", user_id: BOSS, channel_id: "c-dev", permission: "admin" }),
  channel_briefs: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], audit_log: [], bot_permission_blocks: [],
  approvals: [],
  messages: [said("d1", "c-dev"), said("h1", "c-home")],
});
let T = start();
const writes = [];
function from(t) {
  const eq = []; let change = null;
  const q = { then: async (ok, no) => {
    const rows = (T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (change) { writes.push([t, change]); for (const r of rows) Object.assign(r, change); }
    return Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no);
  } };
  for (const m of ["select", "gte", "is", "gt", "lte", "lt", "in", "order", "limit", "or", "not"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.update = (c) => { change = c; return q; };
  q.insert = (row) => { const r = { then: (ok, no) => { writes.push([t, "insert", row]); return Promise.resolve({ data: null, error: null }).then(ok, no); }, select: () => r }; return r; };
  q.delete = () => { writes.push([t, "delete"]); return q; };
  return q;
}
let authCb; const heard = {};
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => ({ data: fn === "channel_usage" ? { bot_messages_today: 1 } : [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
globalThis.fetch = async (url) => {
  const p = String(url).replace("/api", "");
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
  return { ok: false, status: 404, json: async () => ({}) };
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})("));
localStorage.setItem("botdle.lang", "zh-Hant");
await import(path.join(tmp, "app.mjs"));
const { setLang } = await import(path.join(tmp, "i18n.js"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(400);

const d = w.document, $ = (id) => d.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info) ?? ""}`}`); };
const reread = async () => { heard.channels({}); await wait(300); }; // the live connection says that something changed
// Starts over: this data, me in this role, this channel open.
const again = async (role = "member", open = "c-home", change = () => {}) => {
  for (const x of d.querySelectorAll("dialog[open]")) x.close();
  T = start(); T.workspace_members[0].role = role; change(T);
  await reread(); await go(open); writes.length = 0;
};
const go = async (id) => { [...$("channels").children].find((x) => x.dataset.id === id).firstChild.click(); await wait(); };
const under = () => $("channel-sub").textContent, list = () => $("channel-bots");
const rows = (what) => [...list().querySelectorAll(`.rows[data-row="${what}"] > *`)], names = (what) => rows(what).filter((x) => x.querySelector("b")).map((x) => x.querySelector("b").textContent);
const settings = async (id = "channel-sub") => { $(id).click(); await wait(150); };
// Members of the workspace, some of them in this channel; and bots in it, connected or not.
const crowd = (t, n, channel) => { for (let i = 1; i <= n; i++) { const id = `p${i}`; t.workspace_members.push({ workspace_id: WS, user_id: id, role: "member", display_name: `Guest ${String(i).padStart(2, "0")}` }); t.channel_members.push({ id: `mp${i}`, workspace_id: WS, kind: "human", user_id: id, channel_id: channel, permission: "post" }); } };
const fleet = (t, n, channel, off = []) => { t.agents = []; t.connectors = []; t.channel_members = t.channel_members.filter((m) => m.kind !== "agent"); for (let i = 1; i <= n; i++) { const id = `b${String(i).padStart(2, "0")}`;
  t.agents.push({ id, handle: id, display_name: `Bot ${id}`, workspace_id: WS, created_by: ME }); t.channel_members.push({ id: `m${id}`, kind: "agent", agent_id: id, channel_id: channel, permission: "post" });
  t.connectors.push({ id: `k${id}`, agent_id: id, status: "connected", capabilities: [], version: "botdle-py/0.12.0", paired_at: iso(9000), last_heartbeat_at: iso(off.includes(i) ? 9000 : 0), last_poll_at: iso(off.includes(i) ? 9000 : 0) }); } };

// ---- the number under the name ----
const boss = (t) => t.workspace_members.push({ workspace_id: WS, user_id: BOSS, role: "owner", display_name: "老闆" });
await again("member", "c-dev", (t) => { boss(t); t.workspace_members.push({ workspace_id: WS, user_id: "u7", role: "member", display_name: "路人" }); });
check("who can read it is counted once: owner and admins, in it or not, and the members who are in it", under() === "2 人・1 個 bot", under());
await go("c-mine");
check("with the member who is in it, and no bot", under() === "3 人・還沒有 bot", under());
await again("admin", "c-home", (t) => { t.workspace_members = t.workspace_members.slice(0, 1); t.channel_members = t.channel_members.filter((m) => m.channel_id !== "c-home"); });
check("one alone", under() === "1 人・還沒有 bot", under());
setLang("en"); check("in English, one and none", under() === "1 person · no bots yet", under());
T.workspace_members.push({ workspace_id: WS, user_id: PAL, role: "admin", display_name: "Pat" }); fleet(T, 1, "c-home"); await reread();
check("in English, two and one", under() === "2 people · 1 bot", under());
fleet(T, 3, "c-home"); await reread(); check("in English, more bots", under() === "2 people · 3 bots", under());
T.channels.find((c) => c.id === "c-home").paused_at = iso(120); await reread(); check("paused, in English", under() === "Paused · 2 people · 3 bots", under());
setLang("zh-Hant"); check("paused: that first, and who is in it still", under() === "已暫停・2 人・3 個 bot", under());
check("it is a button that opens a window", $("channel-sub").tagName === "BUTTON" && $("channel-sub").getAttribute("aria-haspopup") === "dialog");

// ---- the list ----
await again("admin", "c-dev", boss); await settings();
check("the owner first, then the admins, each with their role, and oneself marked", names("people").join() === "老闆,小安,阿哲,管理成員" && rows("people")[0].textContent.includes("擁有者") && rows("people")[1].textContent.includes("你") && rows("people")[2].textContent.includes("管理員"), names("people").join());
check("people and bots apart, each under its title", [...list().querySelectorAll("h3")].map((x) => x.textContent).join() === "人,Bot" && names("rows")[0] === "Orca", list().textContent);
$("channel-manage-people").click(); await wait(100);
check("managing them is the page of members in the settings", $("settings-sheet").open && !$("set-people").hidden && d.querySelector("#set-nav [aria-current]")?.dataset.set === "people", d.querySelector("#set-nav [aria-current]")?.outerHTML);
$("settings-sheet").close(); await wait();
check("closed: back in the list", $("channel-sheet").open && !!$("channel-manage-people"));
await again("member", "c-mine", boss); await settings("channel-gear");
check("a member sees who is in it, and nothing to manage them with", names("people").join() === "老闆,阿哲,小安", names("people").join());

await again("admin", "c-dev", (t) => { fleet(t, 2, "c-dev"); Object.assign(t.connectors[1], { capabilities: ["mcp"], version: "botdle-mcp/1" }); }); await settings();
check("a bot connected by address says so, and only that one", rows("rows").filter((x) => x.textContent.includes("用網址連")).map((x) => x.dataset.row).join() === "b02", list().textContent);

// ---- a long one ----
const all = (what) => list().querySelector(`[data-row="all ${what}"]`);
await again("admin", "c-dev", (t) => { boss(t); crowd(t, 5, "c-dev"); fleet(t, 8, "c-dev", [8]); }); await settings();
check("up to eight are all there, in their usual order", !all("people") && !all("bots") && rows("people").length === 9 && names("rows").at(0) === "Bot b01" && names("rows").at(7) === "Bot b08", names("rows").join());
await again("admin", "c-dev", (t) => { boss(t); crowd(t, 9, "c-dev"); fleet(t, 12, "c-dev", [11, 12]); }); await settings();
check("more people: the first eight, and how many there are", rows("people").length === 10 && all("people").textContent === "顯示全部 12 個" && all("people").getAttribute("aria-expanded") === "false" && names("people").includes("管理成員"), names("people").join());
check("more bots: those that are not connected come first, so none of them is hidden", names("rows").slice(0, 3).join() === "Bot b11,Bot b12,Bot b01" && all("bots").textContent === "顯示全部 12 個" && names("rows").filter((n) => n.startsWith("Bot")).length === 8, names("rows").join());
all("bots").focus(); all("bots").click();
check("pressed, all of them are there, and the button folds them again with the keyboard on it", names("rows").filter((n) => n.startsWith("Bot")).length === 12 && all("bots").getAttribute("aria-expanded") === "true" && all("bots").textContent === "收起" && d.activeElement === all("bots") && all("people").getAttribute("aria-expanded") === "false", d.activeElement?.outerHTML.slice(0, 200));
T.agents.find((a) => a.id === "b05").display_name = "Bot new"; await reread();
check("news leaves it open, with the keyboard where it was", names("rows").includes("Bot new") && names("rows").filter((n) => n.startsWith("Bot")).length === 12 && d.activeElement === all("bots"), names("rows").join());
all("bots").click(); check("and folded again", names("rows").filter((n) => n.startsWith("Bot")).length === 8 && all("bots").getAttribute("aria-expanded") === "false" && d.activeElement === all("bots"));
T.agents.find((a) => a.id === "b10").plan_pause = "rate"; T.bot_permission_blocks = [{ agent_id: "b09", layer: "workspace", action: "wake_bots", channel_id: "c-dev" }]; $("channel-sheet").close(); await reread(); await settings();
check("one the plan stopped and one that may not do everything come forward too", ["Bot b09", "Bot b10", "Bot b11", "Bot b12"].every((n) => names("rows").slice(0, 4).includes(n)), names("rows").join());
for (const c of T.connectors.slice(0, 10)) Object.assign(c, { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }); T.connectors.slice(10).forEach((c) => Object.assign(c, { last_heartbeat_at: iso(), last_poll_at: iso() })); await reread();
check("ten that need a look are all shown, more than eight or not", names("rows").filter((n) => n.startsWith("Bot")).length === 10 && !names("rows").slice(0, 10).some((n) => /b1[12]/.test(n)) && all("bots").textContent === "顯示全部 12 個", names("rows").join());

// ---- a paused one: said at the top of whichever page is open, with the way out ----
const pausedAt = (t) => { boss(t); t.channels[0].paused_at = iso(7200); };
for (phone of [false, true]) for (const role of ["admin", "member"]) {
  const who = `${phone ? "phone" : "computer"}, ${role}`;
  await again(role, "c-dev", pausedAt); await settings();
  const says = $("channel-state"), head = $("channel-main").querySelector(".sheet-head");
  check(`${who}: it is paused, and since when, right under the title`, says.previousElementSibling === head && says.textContent.includes("已暫停") && says.textContent.includes("2 小時前"), says.textContent);
  check(`${who}: ${role === "admin" ? "with the button to resume" : "with what it means, and no button"}`, !!$("channel-resume") === (role === "admin") && says.textContent.includes("恢復後不會補送") === (role !== "admin"), says.textContent);
  if (role === "admin") { $("channel-resume").focus(); $("channel-resume").click(); await wait(250); if ($("ask").open) { $("ask-yes").click(); await wait(250); }
    check(`${who}: pressed, the channel goes on`, writes.some(([t, c]) => t === "channels" && c.paused_at === null) && !says.children.length && !under().includes("已暫停"), JSON.stringify(writes)); }
}
$("channel-sheet").close(); phone = false;

// ---- closed and opened again at once: closing takes its step out of the history, and a browser does that a moment later ----
// Where it goes was settled when it was closed, so the step that was added meanwhile is one more to go back over.
await again("admin", "c-dev", boss); $("channel-sub").click(); await wait();
{ const { go: goes } = w.history; let out; w.history.go = (n) => { out = () => goes.call(w.history, n - 1); };
  $("channel-sheet").close(); await wait(20); $("channel-sub").click(); w.history.go = goes;
  check("closed and opened again at once: the step of the first is still on its way", !!out && $("channel-sheet").open); out?.(); await wait(100); }
check("when it is out, the list that is open now stays, with a step of its own", $("channel-sheet").open && w.history.state?.room === 1, JSON.stringify([$("channel-sheet").open, w.history.state]));
w.history.back(); await wait(100); check("and Back closes it", !$("channel-sheet").open);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
