import { FILES } from "./files.js";
// Sample data only: a stand-in for supabase-js and the hub, for looking at the page.
const q = new URLSearchParams(location.search), scene = q.get("scene") || "chat", EN = q.get("lang") === "en", L = (zh, en) => (EN ? en : zh);
export const SUPABASE_URL = new URL("../mock", import.meta.url).href;
export const SUPABASE_PUBLISHABLE_KEY = "pk";
export const HUB_API = SUPABASE_URL + "/functions/v1/api";
const T0 = Date.now(), iso = (s) => new Date(T0 - s * 1000).toISOString();
const U = "u1", WS = "ws1";
const conn = (id, agent_id, x = {}) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.10.0",
  paired_at: iso(172800), last_heartbeat_at: iso(6), last_poll_at: iso(6), observed_poll_interval_seconds: 10, ...x });
const agent = (id, handle, display_name, x = {}) => ({ id, handle, display_name, workspace_id: WS, human_only: false, ...x });
const msg = (id, who, body, ago, x = {}) => ({ id, channel_id: "c-general", type: "text", hop: who === U ? 0 : 1, body, created_at: iso(ago), attachments: [],
  ...(who === U ? { sender_kind: "human", sender_user_id: U } : { sender_kind: "agent", sender_agent_id: who }), ...x });
let logId = 1;
const log = (message_id, c, a, ago, ...states) => states.map((s, i) => ({ id: logId++, message_id, connector_id: c, state: s, at: iso(ago - i * 7), detail: { agent_id: a } }));
const T = {
  channels: [{ id: "c-dev", name: "dev", workspace_id: WS, hop_limit: 10 }, { id: "c-general", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "c-travel", name: "travel-plan", workspace_id: WS, hop_limit: 6 }],
  agents: [agent("a1", "coder", "Coder", { created_by: U, duty: L("寫程式、改網頁", "Writes code and changes the website") }), agent("a2", "scout", "Scout", { created_by: U }), agent("a3", "editor", "Editor"), agent("a4", "keeper", "Keeper", { human_only: true }), agent("a5", "echo", "Echo")],
  connectors: [conn("k1", "a1", { version: "botdle-py/0.9.0" }), conn("k2", "a2", { capabilities: ["mcp"], version: "botdle-mcp/1", last_poll_at: iso(2400), last_heartbeat_at: iso(2400) }),
    conn("k3", "a3", { last_poll_at: iso(7300), last_heartbeat_at: iso(7300) }), conn("k4", "a4", { self_status: "busy" }), conn("k5", "a5", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })],
  channel_members: ["a1", "a2", "a3", "a4"].map((a, i) => ({ id: "m" + i, kind: "agent", agent_id: a, channel_id: "c-general", workspace_id: WS, duty: a === "a2" ? L("找資料：查景點、店家和開放時間，附上來源連結", "Looks things up: places, shops and opening hours, with links to the sources") : null })), channel_briefs: [], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
  messages: [
    msg("s1", "x", "", 90000, { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a2", handle: "scout", display_name: "Scout" } }),
    msg("m1", U, L("@scout 幫我找三個週末可以帶小孩去的室內景點，要在台中", "@scout Find three indoor places in Taichung to take the kids this weekend"), 5400),
    msg("m2", "a2", L("找到三個，都在台中市區：\n\n1. **國立自然科學博物館**：週一休館，建議早上去，人比較少\n2. **國家歌劇院**：可以免費進去逛，頂樓有花園\n3. **台中文創園區**：展覽常換，出發前先看當期活動\n\n要我把交通方式也整理出來嗎？", "Found three, all in the city:\n\n1. **National Museum of Natural Science**: closed Mondays, quieter in the morning\n2. **National Taichung Theater**: free to walk around, garden on the roof\n3. **Cultural Heritage Park**: exhibitions change often, so check what is on first\n\nShould I add how to get there?"), 5360, { reply_to_id: "m1" }),
    msg("m3", U, L("好，順便請 @coder 把這三個做成一張表", "Yes, and @coder please put the three in a table"), 1500),
    msg("m4", "a1", L("表做好了：\n\n- 欄位有名稱、休館日和建議時間\n- 休館日查的是官網，今天的資料", "The table is ready:\n\n- Columns: name, closing day, best time to go\n- Closing days are from the official sites, as of today"), 1440, { reply_to_id: "m3", attachments: [{ path: "ws1/c/1-t.csv", name: L("台中室內景點.csv", "taichung-indoor.csv"), mime: "text/plain", size: 2300 }] }),
    msg("m5", "a1", L("如果之後要自動更新，執行這行就可以：\n```\npython update.py --city taichung\n```", "To update it later, run this:\n```\npython update.py --city taichung\n```"), 1420),
    msg("t1", U, L("@editor 把這張表寫成一段 100 字的介紹，語氣輕鬆一點", "@editor Turn this table into a relaxed 100-word introduction"), 600, { type: "task_request", mentioned_agent_ids: ["a3"] }),
    msg("p1", "a4", L("我想把整理好的介紹放到共用資料夾，可以嗎？", "Can I put the finished introduction in the shared folder?"), 240, { type: "approval_request" }),
    msg("m6", U, L("@coder 再加一欄「停車方便嗎」", "@coder Add a column for parking"), 25),
  ],
  message_state_log: [], delivery_events: [], task_assignments: [],
  approvals: [{ request_message_id: "p1", action_summary: L("把「台中室內景點介紹」放到共用資料夾", "Put “Indoor places in Taichung” in the shared folder"), payload: { folder: "travel" }, status: "pending", decided_by: null, decided_at: null, decision_note: null, expires_at: iso(-7200) }],
};
T.message_state_log.push(...log("m1", "k2", "a2", 5400, "dispatched", "delivered", "accepted", "processing", "replied"), ...log("m3", "k1", "a1", 1500, "dispatched", "delivered", "accepted", "processing", "replied"),
  ...log("t1", "k3", "a3", 600, "dispatched"), ...log("m6", "k1", "a1", 25, "dispatched", "delivered", "accepted"));
T.task_assignments.push({ id: 1, message_id: "t1", agent_id: "a3", state: "open", reassigned_to: null });
T.delivery_events.push({ id: 1, message_id: "t1", connector_id: "k3", state: "dispatched" });
if (["docx", "xlsx", "pptx", "pdf", "files"].includes(scene)) T.messages.push(msg("f1", "a1", L("檔案在這裡", "Here are the files"), 5, { attachments: ["docx", "xlsx", "pptx", "pdf"].map((x) => ({ path: `ws1/c/9-${x}`, name: `sample.${x}`, mime: x === "pdf" ? "application/pdf" : "application/octet-stream", size: 43000 })) }),
  msg("f2", U, "@keeper hi", 4), msg("f3", U, "@echo hi", 3));
if (scene === "files") T.message_state_log.push({ id: 900, message_id: "f2", connector_id: "k4", state: "failed", reason_code: "hop_limit", at: iso(3), detail: { agent_id: "a4" } }, { id: 901, message_id: "f3", connector_id: "k5", state: "failed", reason_code: "not_in_channel", at: iso(2), detail: { agent_id: "a5" } });
const news = /^new(\d)$/.exec(scene)?.[1];
const step = news ? { 0: "0", 1: "0", 2: "2", 3: "3", 4: "2" }[news] : /^typing(\d)$/.exec(scene)?.[1];
if (step) {
  T.messages = T.messages.filter((m) => !["t1", "p1", "m6"].includes(m.id)); T.approvals = []; T.message_state_log = T.message_state_log.filter((l) => !["t1", "m6"].includes(l.message_id)); T.task_assignments = []; T.delivery_events = [];
  Object.assign(T.connectors[1], { capabilities: [], version: "botdle-py/0.9.0", last_poll_at: iso(5), last_heartbeat_at: iso(5) });
  T.messages.push(msg("q", U, L("@coder 再加一欄「停車方便嗎」，@scout 查一下附近的停車場", "@coder Add a column for parking, @scout look up car parks nearby"), 30));
  const to = (c, a, n) => T.message_state_log.push(...log("q", c, a, 30, ...["dispatched", "delivered", "accepted", "processing", "replied"].slice(0, n)));
  to("k1", "a1", { 0: 1, 1: 4, 2: 4, 3: 5, 4: 5 }[step]); to("k2", "a2", { 0: 1, 1: 1, 2: 4, 3: 4, 4: 5 }[step]);
  if (step > 2 && step < 5) T.messages.push(msg("r1", "a1", L("加好了。停車那欄先留空，等 @scout 查完我再補。", "Added. I left the parking column empty until @scout is done."), 8, { reply_to_id: "q" }));
  if (step > 3 && step < 5) T.messages.push(msg("r2", "a2", L("科博館和歌劇院都有地下停車場，文創園區要停對面。", "The museum and the theater have underground parking. For the park, use the lot across the street."), 2, { reply_to_id: "q" }));
  if (news) { for (const k of ["m3", "m4"]) T.messages.find((m) => m.id === k).created_at = iso(k === "m3" ? 1500 : 1440);
    const q0 = T.messages.find((m) => m.id === "q"); if (news < 2) { T.messages.splice(T.messages.indexOf(q0), 1); T.message_state_log = T.message_state_log.filter((l) => l.message_id !== "q"); }
    const r1 = () => T.messages.push(msg("r1", "a1", L("加好了。停車那欄先留空，等 @scout 查完我再補。", "Added. I left the parking column empty until @scout is done."), -1, { reply_to_id: "q" })), r2 = () => T.messages.push(msg("r2", "a2", L("科博館和歌劇院都有地下停車場，文創園區要停對面。", "The museum and the theater have underground parking. For the park, use the lot across the street."), -2, { reply_to_id: "q" }));
    const end = (c, a) => T.message_state_log.push(...log("q", c, a, 0, "replied"));
    window.__event = () => { if (news === "1") { q0.created_at = iso(-1); T.messages.push(q0); T.message_state_log.push(...log("q", "k1", "a1", 0, "dispatched"), ...log("q", "k2", "a2", 0, "dispatched")); }
      if (news === "2" || news === "4") { r1(); end("k1", "a1"); } if (news === "3" || news === "4") { r2(); end("k2", "a2"); }
      window.dispatchEvent(new Event("focus")); }; }
  if (step === "5") { for (const l of T.message_state_log) if (l.message_id === "q") l.message_id = "none"; for (const [c, a] of [["k1", "a1"], ["k2", "a2"], ["k4", "a4"], ["k5", "a5"]]) to(c, a, 4); T.messages.find((m) => m.id === "q").body = L("@all 大家各提一個備案", "@all One backup idea each, please"); }
}
if (scene === "first") { T.channels = [T.channels[1]]; for (const k of ["agents", "connectors", "channel_members", "messages", "message_state_log", "task_assignments", "delivery_events"]) T[k] = []; }
// First steps: hello|written|sent|added|naming|waiting|idle|mcp|ready|asked|done|again, and try: a pretend backend that answers.
const G = /^g-(\w+)$/.exec(scene)?.[1] ?? (scene === "try" ? "try" : null);
if (G) {
  const n2 = ["mcp", "slow", "ready", "asked", "done", "again"].includes(G);
  if (G !== "try") for (const f of ["getItem", "setItem"]) { const was = Storage.prototype[f]; Storage.prototype[f] = function (k, ...x) { return was.call(this, /^botdle\.(guide|connect)/.test(k) ? `${k}@${scene}` : k, ...x); }; }
  try { for (const k of Object.keys(localStorage)) if (k.startsWith("botdle.guide.") && k.endsWith("@" + scene)) localStorage.removeItem(k); sessionStorage.removeItem("botdle.connect@" + scene); } catch {}
  if (G === "try") try { localStorage.removeItem("botdle.guide." + U); sessionStorage.removeItem("botdle.connect"); } catch {}
  if (n2) try { localStorage.setItem("botdle.guide." + U, "on hello"); } catch {}
  const echo = T.agents[4], ek = T.connectors[4], n = ["hello", "written", "sent", "try"].includes(G) ? 0 : ["added", "waiting", "naming", "idle", "code"].includes(G) ? 1 : 2, me = L("你", "You");
  const own = (x) => { T.agents.push(agent("a9", "orca", "Orca", { created_by: U })); if (x) T.connectors.push(conn("k9", "a9", { paired_at: iso(60), ...x })); T.channel_members.push({ id: "m9", kind: "agent", agent_id: "a9", channel_id: "c-general", workspace_id: WS }); };
  T.channels = [T.channels[1]]; T.agents = [echo]; T.connectors = [ek]; T.channel_members = [{ id: "m5", kind: "agent", agent_id: "a5", channel_id: "c-general", workspace_id: WS }];
  T.messages = [msg("s1", "x", "", 400, { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a5", handle: "echo", display_name: "Echo" } })];
  T.message_state_log = []; T.delivery_events = []; T.task_assignments = []; T.approvals = [];
  const said = (body) => L(`echo（內建 bot 收到 demo 在 #general 的訊息，第 1 次投遞，hop 0）：${body}`, `echo（內建 bot 收到 demo 在 #general 的訊息，第 1 次投遞，hop 0）：${body}`);
  const hi = L("@echo 你好", "@echo Hi!");
  if (G === "sent" || n) { T.messages.push(msg("g1", U, hi, 300)); T.message_state_log.push(...log("g1", "k5", "a5", 300, ...["dispatched", "delivered", "accepted", "processing", "replied"].slice(0, n ? 5 : 1))); }
  if (n) T.messages.push(msg("g2", "a5", said(hi), 296, { reply_to_id: "g1" }));
  if (G === "idle") own({ last_poll_at: null, last_heartbeat_at: null, version: "botdle-py/0.10.0" });
  if (n === 2) own(G === "slow" ? { version: "claude-cloud/1", last_poll_at: iso(900), last_heartbeat_at: iso(900), observed_poll_interval_seconds: 3600 } : G === "mcp" ? { capabilities: ["mcp"], version: "botdle-mcp/1" } : {});
  const ask = L("@orca 你好，介紹一下你自己", "@orca Hi! Tell us a bit about yourself.");
  if (["asked", "done", "again"].includes(G)) { T.messages.push(msg("g3", U, ask, 40)); T.message_state_log.push(...log("g3", "k9", "a9", 40, ...["dispatched", "delivered", "accepted", "processing", "replied"].slice(0, G === "asked" ? 4 : 5))); }
  const intro = L("你好，我是 Orca，跑在你的電腦上。我可以改程式、整理檔案，也可以跟這個頻道裡的其他 bot 分工。要先從哪件事開始？", "Hello, I am Orca, running on your computer. I can change code, tidy up files and share work with the other bots in this channel. Where shall we start?");
  if (["done", "again"].includes(G)) T.messages.push(msg("g4", "a9", intro, 8, { reply_to_id: "g3" }));
  if (G === "try") { // answers like the real thing, in a few seconds
    const push = () => window.dispatchEvent(new Event("focus"));
    window.__sent = (m) => { const a = T.agents.find((x) => m.body.toLowerCase().includes("@" + x.handle)); if (!a) return; const k = T.connectors.find((c) => c.agent_id === a.id); if (!k) return;
      ["dispatched", "delivered", "accepted", "processing", "replied"].forEach((s, i) => setTimeout(() => { T.message_state_log.push({ id: logId++, message_id: m.id, connector_id: k.id, state: s, at: new Date().toISOString(), detail: { agent_id: a.id } });
        if (s === "replied") T.messages.push({ ...msg(crypto.randomUUID(), a.id, a.id === "a5" ? said(m.body) : intro.replaceAll("Orca", a.display_name), 0), reply_to_id: m.id, created_at: new Date().toISOString() }); push(); }, 500 + i * 700)); };
    window.__made = (a) => setTimeout(() => { T.connectors.push(conn("k9", a.id, { paired_at: new Date().toISOString(), last_poll_at: new Date().toISOString(), last_heartbeat_at: new Date().toISOString() })); push(); }, 9000);
    setInterval(() => { for (const c of T.connectors) c.last_poll_at = c.last_heartbeat_at = new Date().toISOString(); }, 4000);
  }
}
if (scene === "empty") { T.messages = []; T.message_state_log = []; }
function from(t) {
  const eq = []; let single = null;
  const res = () => single ?? structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
  const o = { then: (a, b) => { const r = res(); if (["messages", "message_state_log"].includes(t) && !single) r.reverse(); return Promise.resolve({ data: r, error: null }).then(a, b); } };
  for (const m of ["select", "order", "limit", "gte", "in", "is"]) o[m] = () => o;
  o.eq = (k, v) => { eq.push([k, v]); return o; };
  o.insert = (row) => { const rows = [].concat(row).map((r) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), hop: 0, hop_limit: 10, type: "text", attachments: [], ...r })); T[t].push(...rows); if (t === "messages") rows.forEach((m) => window.__sent?.(m)); single = rows; return o; };
  o.update = (row) => { single = [row]; return o; };
  o.delete = () => { single = []; return o; };
  return o;
}
const user = { id: U, email: "demo@example.com" };
export const createClient = () => ({
  from,
  auth: { onAuthStateChange: (cb) => setTimeout(() => cb("INITIAL_SESSION", scene === "login" || scene === "sent" ? null : { access_token: "x", user }), 0), signOut: async () => {}, getSession: async () => ({ data: { session: { user } } }),
    oauth: { getAuthorizationDetails: async () => ({ data: { authorization_id: "x", client: { name: "Gemini" }, redirect_uri: "https://example.com/callback" } }) }, signInWithOtp: async () => ({ error: null }) },
  channel: () => { const c = { on: () => c, subscribe: (cb) => { setTimeout(() => cb("SUBSCRIBED"), 0); return c; } }; return c; },
  rpc: async () => ({ data: T.agents.slice(0, 4).map((a) => ({ agent_id: a.id, handle: a.handle, owner: { user_id: U }, human_only: a.human_only, last_seen_at: iso(a.id === "a2" ? 2400 : a.id === "a3" ? 7300 : 6),
    connection: { kind: a.id === "a2" ? "mcp" : "connector", replies: a.id === "a2" ? "when_it_runs" : "at_once", checks_every_seconds: 10 }, open_task_count: a.id === "a3" ? 1 : 0, open_tasks: a.id === "a3" ? [{ state: "open", title: L("把這張表寫成一段 100 字的介紹", "Turn this table into an introduction") }] : [], duty: null })), error: null }),
  removeChannel: () => {},
  storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
});
const real = window.fetch.bind(window);
window.fetch = async (url, o) => {
  url = String(url);
  if (url.endsWith("/connector/botdle.py")) return new Response('VERSION = "botdle-py/0.10.0"\n');
  const file = url.match(/attachments\/sample\.(\w+)\?/);
  if (file && FILES[file[1]]) return new Response(Uint8Array.from(atob(FILES[file[1]]), (c) => c.charCodeAt(0)));
  if (!url.startsWith(HUB_API)) return real(url, o);
  const p = url.slice(HUB_API.length), b = JSON.parse(o.body || "{}");
  const urls = Object.fromEntries(T.messages.flatMap((m) => m.attachments ?? []).map((a) => [a.path, `${SUPABASE_URL}/storage/v1/object/sign/attachments/${a.path.includes("/9-") ? a.name : "sample.csv"}?token=1`]));
  const out = p === "/owner/bootstrap" ? { workspace: { id: WS, name: L("我的工作區", "My workspace"), owner_id: U } }
    : p === "/owner/attachments/urls" ? { urls, expires_in: 3600 }
    : p === "/owner/connect" ? (() => { T.agents.push(agent("a9", b.handle, b.display_name)); T.channel_members.push({ id: "m9", kind: "agent", agent_id: "a9", channel_id: "c-general", workspace_id: WS }); window.__made?.(T.agents.at(-1));
        if (scene === "done") setTimeout(() => T.connectors.push(conn("k9", "a9", { paired_at: new Date().toISOString(), last_poll_at: new Date().toISOString() })), 50);
        return { connect_code: "bdd_SAMPLE0not0a0real0code0123456789abcdefghijk", agent: { handle: b.handle, display_name: b.display_name }, expires_at: new Date(Date.now() + 1800000).toISOString() }; })()
    : p === "/owner/pair/lookup" ? { requested_name: "Orca", requested_mode: "polling", capabilities: ["session_wake"], connector_version: "botdle-py/0.10.0", expires_at: new Date(Date.now() + 300000).toISOString() }
    : p.endsWith("/duty") ? (() => { const m = T.channel_members.find((x) => p.includes(`/${x.agent_id}/`)); return { duty: (m.duty = b.duty.trim() || null) }; })()
    : p === "/owner/hosted-echo" ? { created: false } : { failed_events: 0 };
  return { ok: true, json: async () => out };
};
// Walk to the screen that was asked for, by pressing what a person would press.
const $ = (id) => document.getElementById(id), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const press = (s) => { const n = typeof s === "string" ? document.querySelector(s) : s; n?.click(); return n; };
const type = (id, v) => { const n = $(id); n.value = v; n.dispatchEvent(new Event("input", { bubbles: true })); };
window.addEventListener("load", async () => {
  await wait(900);
  if (!$("app")) return;
  const phone = matchMedia("(max-width: 760px)").matches, isNew = !!$("add-sheet");
  const side = async () => { if (phone) { press("#menu"); await wait(350); } };
  if (scene === "sent") { $("email").value = "demo@example.com"; press("#login-send"); }
  if (scene === "menu" || scene === "g-menu") await side();
  if (scene === "g-written") { press("#guide .primary"); await wait(200); }
  if (["g-naming", "g-code", "g-waiting"].includes(scene)) { press("#guide .primary"); await wait(200); press("#pick-code"); type("connect-name", "Orca"); }
  if (["g-code", "g-waiting"].includes(scene)) { press("#connect-submit"); await wait(300); if (scene === "g-waiting") press("#connect-done"); }
  if (scene === "bot") { await side(); const li = [...document.querySelectorAll("#bots li.bot")].find((n) => n.textContent.includes("@editor")); if (isNew) press(li); else { li.querySelector("details.manage").open = true; li.scrollIntoView({ block: "center" }); } }
  if (["add", "name", "code", "cmd", "done", "mcp"].includes(scene)) {
    await side();
    if (isNew) press("#add-open"); else { $("add-box").open = true; $("add-box").scrollIntoView(); }
    if (scene === "mcp") { if (isNew) press("#pick-mcp"); else { $("mcp-box").open = true; $("mcp-box").scrollIntoView(); } }
    if (["name", "code", "cmd", "done"].includes(scene)) { if (isNew) press("#pick-code"); type("connect-name", "Orca"); }
    if (["code", "cmd", "done"].includes(scene)) { press("#connect-submit"); await wait(300); if (!isNew) $("connect-result").scrollIntoView(); }
    if (scene === "cmd") { if (isNew) press("#way-cmd-tab"); else { $("connect-manual").open = true; $("connect-manual").scrollIntoView(); } }
    if (scene === "done") { window.dispatchEvent(new Event("focus")); }
  }
  const chat = (who, sel) => [...document.querySelectorAll("#messages .msg.agent")].find((n) => n.textContent.includes("@" + who))?.querySelector(sel);
  if (scene === "card") press(chat("scout", ".face-btn"));
  if (scene === "cardown") press(chat("coder", ".name-btn"));
  if (scene === "cardnone" || scene === "cardwrite") press(document.querySelector('.at-bot[title*="Editor"]'));
  if (scene === "cardwrite") { await wait(500); press(".duty-here button"); const n = document.querySelector(".duty-here textarea"); n.value = L("把整理好的資料寫成好讀的短文", "Turns the facts into a short, readable text"); }
  if (scene === "settings") press("#channel-gear");
  if (scene === "pair") { await side(); press("#add-open"); press("#pick-pair"); type("pair-code", "BCDF-GHJK"); $("pair-lookup").requestSubmit(); }
  if (scene === "keeper" || scene === "coder") { await side(); press([...document.querySelectorAll("#bots li.bot")].find((n) => n.textContent.includes("@" + scene))); }
  if (["docx", "xlsx", "pptx", "pdf"].includes(scene)) { await wait(500); press([...document.querySelectorAll(".file-card")].find((n) => n.textContent.includes("sample." + scene))?.querySelector("button")); await wait(2500); }
  if (scene === "steps") { document.querySelectorAll(".chain details").forEach((x) => (x.open = true)); }
  if (scene === "channel") { await side(); if (isNew) press("#new-open"); type("new-channel-name", "book-club"); if (!isNew) $("new-channel").scrollIntoView({ block: "center" }); }
  if (scene === "ask") { await side(); press([...document.querySelectorAll("#bots li.bot")].find((n) => n.textContent.includes("@editor"))); await wait(200); press("#bot-body button.danger"); }
  await wait(400); document.activeElement?.blur?.(); document.documentElement.dataset.ready = "1";
  if (scene === "top") $("messages").scrollTop = 0;
  if (scene === "stuck") $("messages").scrollTop += document.querySelector("#messages .card").getBoundingClientRect().top - $("messages").getBoundingClientRect().top - 12;
});
