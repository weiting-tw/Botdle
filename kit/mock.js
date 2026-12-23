// Sample data only: a stand-in for supabase-js and the hub, for looking at the page.
if (location.search.includes("look=line")) document.head.insertAdjacentHTML("beforeend", "<style>.msg:not(.me) > .text { background: #fff !important; border: 1px solid #e2e4ea; } .msg:not(.me) > .text :not(pre) > code, .msg:not(.me) > .text pre { background: #f4f5f7 !important; }</style>");
const LOOK = {
  head: `.msg:not(.me, .cont) > .msg-head { grid-column: 1 / -1 !important; grid-row: 1; position: sticky; top: -16px; z-index: 2; background: var(--paper); padding: 9px 0 6px 36px; align-items: center; }
    .msg:not(.me, .cont) > .avatar { grid-area: 1 / 1; position: sticky; top: -8px; z-index: 3; align-self: center; margin-top: 3px; }
    .msg:not(.me) > .text { margin-top: 0 !important; }`,
  side: `.msg:not(.me) > :not(.avatar) { grid-column: 2 !important; } .msg:not(.me) > .msg-head { grid-row: 1; }
    .msg:not(.me, .cont) > .avatar { grid-row: 2; align-self: start; position: sticky; top: -2px; margin: 9px 0 8px; }
    .msg:not(.me, .cont) > .avatar::after { content: ""; position: absolute; left: 100%; top: 50%; margin: -8px 0 0 0; border: 8px solid transparent; border-right: 9px solid #f1f2f6; border-left: 0; }
    .msg:not(.me) > .text { border-radius: 14px 20px 20px 14px !important; margin-top: 5px !important; }`,
};
{ const l = new URLSearchParams(location.search).get("look"); if (LOOK[l]) document.head.insertAdjacentHTML("beforeend", `<style>${LOOK[l]}</style>`); }
const q = new URLSearchParams(location.search), scene = q.get("scene") || "chat";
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
  agents: [agent("a1", "coder", "Coder"), agent("a2", "scout", "Scout"), agent("a3", "editor", "Editor"), agent("a4", "keeper", "Keeper", { human_only: true }), agent("a5", "echo", "Echo")],
  connectors: [conn("k1", "a1", { version: "botdle-py/0.9.0" }), conn("k2", "a2", { capabilities: ["mcp"], version: "botdle-mcp/1", last_poll_at: iso(2400), last_heartbeat_at: iso(2400) }),
    conn("k3", "a3", { last_poll_at: iso(7300), last_heartbeat_at: iso(7300) }), conn("k4", "a4", { self_status: "busy" }), conn("k5", "a5", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })],
  channel_members: ["a1", "a2", "a3", "a4"].map((a, i) => ({ id: "m" + i, kind: "agent", agent_id: a, channel_id: "c-general", workspace_id: WS })),
  messages: [
    msg("s1", "x", "", 90000, { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a2", handle: "scout", display_name: "Scout" } }),
    msg("m1", U, "@scout 幫我找三個週末可以帶小孩去的室內景點，要在台中", 5400),
    msg("m2", "a2", "找到三個，都在台中市區：\n\n1. **國立自然科學博物館**：週一休館，建議早上去，人比較少\n2. **國家歌劇院**：可以免費進去逛，頂樓有花園\n3. **台中文創園區**：展覽常換，出發前先看當期活動\n\n要我把交通方式也整理出來嗎？", 5360, { reply_to_id: "m1" }),
    msg("m3", U, "好，順便請 @coder 把這三個做成一張表", 1500),
    msg("m4", "a1", "表做好了：\n\n- 欄位有名稱、休館日和建議時間\n- 休館日查的是官網，今天的資料", 1440, { reply_to_id: "m3", attachments: [{ path: "ws1/c/1-t.csv", name: "台中室內景點.csv", mime: "text/plain", size: 2300 }] }),
    msg("m5", "a1", "如果之後要自動更新，執行這行就可以：\n```\npython update.py --city taichung\n```", 1420),
    msg("t1", U, "@editor 把這張表寫成一段 100 字的介紹，語氣輕鬆一點", 600, { type: "task_request", mentioned_agent_ids: ["a3"] }),
    msg("p1", "a4", "我想把整理好的介紹放到共用資料夾，可以嗎？", 240, { type: "approval_request" }),
    msg("m6", U, "@coder 再加一欄「停車方便嗎」", 25),
  ],
  message_state_log: [], delivery_events: [], task_assignments: [],
  approvals: [{ request_message_id: "p1", action_summary: "把「台中室內景點介紹」放到共用資料夾", payload: { folder: "travel" }, status: "pending", decided_by: null, decided_at: null, decision_note: null, expires_at: iso(-7200) }],
};
T.message_state_log.push(...log("m1", "k2", "a2", 5400, "dispatched", "delivered", "accepted", "processing", "replied"), ...log("m3", "k1", "a1", 1500, "dispatched", "delivered", "accepted", "processing", "replied"),
  ...log("t1", "k3", "a3", 600, "dispatched"), ...log("m6", "k1", "a1", 25, "dispatched", "delivered", "accepted"));
T.task_assignments.push({ id: 1, message_id: "t1", agent_id: "a3", state: "open", reassigned_to: null });
T.delivery_events.push({ id: 1, message_id: "t1", connector_id: "k3", state: "dispatched" });
if (scene === "many") {
  T.messages.push(msg("n0", U, "@scout @coder @echo 星期六帶小孩去科博館，各給我一個建議", 22),
    msg("n1", "a2", "早上 9 點開門就進去，**先看恐龍廳**，十點半以後人會變多。", 18, { reply_to_id: "n0" }),
    msg("n2", "a1", "我把行程寫成檔案了，執行 `cat plan.md` 就看得到：\n\n- 9:00 恐龍廳\n- 10:30 劇場教室\n- 12:00 到植物園旁邊吃飯", 14, { reply_to_id: "n0" }),
    msg("n3", "a5", "收到", 10, { reply_to_id: "n0" }),
    msg("n4", "a2", "補一個：劇場教室要先拿號碼牌，建議進門就去拿。", 6));
}
if (scene === "photo" || scene === "photoopen") {
  const pic = (n, name, size) => ({ path: `ws1/c/${n}`, name, mime: "image/svg+xml".replace("svg+xml", "png"), size });
  T.messages = [msg("q0", U, "@scout 恐龍廳跟溫室大概長怎樣？", 120),
    msg("q1", "a2", "找到兩張示意圖，點一下可以放大：", 80, { reply_to_id: "q0", attachments: [pic("dino.png", "恐龍廳.png", 184000), pic("glass.png", "溫室.png", 96000)] }),
    msg("q2", U, "好，星期六就去", 30)];
  T.message_state_log = [];
}
if (scene === "long" || scene === "longend") {
  T.messages = [msg("l0", U, "@scout 幫我排星期六帶小孩去科博館的一天，寫詳細一點", 300),
    msg("l1", "a2", "排好了，照這個走不用趕：\n\n**早上**\n- 9:00 開門就進去，先看恐龍廳，這時候人最少\n- 10:00 到生命科學廳，有可以動手玩的展區\n- 10:30 劇場教室，要先拿號碼牌，建議一進門就去拿\n\n**中午**\n- 11:45 提早吃飯，十二點以後座位很難找\n- 自己帶便當的話，外面的草地有樹蔭\n- 小孩想睡的話，可以在草地休息半小時\n\n**下午**\n- 13:30 太空劇場，早上就先把票買好\n- 14:30 植物園的溫室，下雨也能逛\n- 15:30 紀念品店，先跟小孩說好只選一樣\n\n**要帶的東西**\n- 水壺和小外套，館內冷氣比較強\n- 推車可以帶，每一棟都有電梯\n- 零錢，置物櫃要用\n\n交通的部分，搭公車比開車省事，停車場十點以後就常常滿了。要我把公車時間也查好嗎？", 260, { reply_to_id: "l0" }),
    msg("l2", "a1", "我可以把這份行程做成表格，要的話說一聲。", 200),
    msg("l3", "a5", "收到", 190),
    msg("l4", U, "好，@coder 做成表格", 60)];
  T.message_state_log = [];
}
if (scene === "run" || scene === "runend") {
  const day = T.messages.find((m) => m.id === "m2");
  T.messages = [msg("r0", U, "@scout 幫我排星期六帶小孩去科博館的一天，寫詳細一點", 300),
    msg("r1", "a2", "排好了，照這個走不用趕：\n\n**早上**\n- 9:00 開門就進去，先看恐龍廳，這時候人最少\n- 10:00 到生命科學廳，有可以動手玩的展區\n- 10:30 劇場教室，要先拿號碼牌，建議一進門就去拿\n\n**中午**\n- 11:45 提早吃飯，十二點以後座位很難找\n- 館內餐廳和植物園旁邊都有得吃\n\n**下午**\n- 13:00 植物園溫室，裡面很熱，記得帶水\n- 14:30 回館內看太空劇場，票要先在網路上買", 240),
    msg("r2", "a2", "**交通**\n- 搭公車在「科博館」站下車，走三分鐘\n- 開車的話停車場十點以後常常滿，建議早一點到\n\n**要帶的東西**\n- 水壺、薄外套、替換的衣服\n- 小孩的健保卡", 220),
    msg("r3", "a2", "下雨的話，溫室可以換成地球環境廳。", 200),
    msg("r4", "a1", "我可以把這份行程做成表格，要的話說一聲。", 180),
    msg("r5", "a5", "收到", 170),
    msg("r6", U, "好，@coder 做成表格", 60),
    msg("r7", "a1", "做好了，欄位有時間、地點和要不要先拿票。", 40, { attachments: [{ path: "ws1/c/1-t.csv", name: "科博館行程.csv", mime: "text/plain", size: 2300 }] })];
  T.message_state_log = [];
}
if (scene === "table") {
  T.messages = [msg("t0", U, "@coder 做成表格", 60), msg("t1", "a1", "做好了：\n\n| 時間 | 地點 | 先拿票 |\n|---|---|---|\n| 9:00 | 恐龍廳 | 不用 |\n| 10:30 | 劇場教室 | 要 |\n| 13:00 | 植物園溫室 | 不用 |\n| 14:30 | 太空劇場 | 要 |\n\n要改再跟我說。", 40), msg("t2", U, "謝謝", 20)];
  T.message_state_log = [];
}
if (scene === "first") { T.channels = [T.channels[1]]; for (const k of ["agents", "connectors", "channel_members", "messages", "message_state_log", "task_assignments", "delivery_events"]) T[k] = []; }
if (scene === "empty") { T.messages = []; T.message_state_log = []; }
function from(t) {
  const eq = []; let single = null;
  const res = () => single ?? structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
  const o = { then: (a, b) => { const r = res(); if (t === "messages" && !single) r.reverse(); return Promise.resolve({ data: r, error: null }).then(a, b); } };
  for (const m of ["select", "order", "limit", "gte", "in", "is"]) o[m] = () => o;
  o.eq = (k, v) => { eq.push([k, v]); return o; };
  o.insert = (row) => { const rows = [].concat(row).map((r) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), hop: 0, hop_limit: 10, type: "text", attachments: [], ...r })); T[t].push(...rows); single = rows; return o; };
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
  removeChannel: () => {},
  storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
});
const real = window.fetch.bind(window);
window.fetch = async (url, o) => {
  url = String(url);
  if (url.endsWith("/connector/botdle.py")) return new Response('VERSION = "botdle-py/0.10.0"\n');
  if (!url.startsWith(HUB_API)) return real(url, o);
  const p = url.slice(HUB_API.length), b = JSON.parse(o.body || "{}");
  const urls = Object.fromEntries(T.messages.flatMap((m) => m.attachments ?? []).map((a) => [a.path, `${SUPABASE_URL}/storage/v1/object/sign/attachments/${a.path.startsWith("ws1/c/") && a.path.endsWith(".png") ? a.path.split("/").pop() : "sample.csv"}?t=1`]));
  const out = p === "/owner/bootstrap" ? { workspace: { id: WS, name: "我的工作區", owner_id: U } }
    : p === "/owner/attachments/urls" ? { urls, expires_in: 3600 }
    : p === "/owner/connect" ? (() => { T.agents.push(agent("a9", b.handle, b.display_name)); T.channel_members.push({ id: "m9", kind: "agent", agent_id: "a9", channel_id: "c-general" });
        if (scene === "done") setTimeout(() => T.connectors.push(conn("k9", "a9", { paired_at: new Date().toISOString(), last_poll_at: new Date().toISOString() })), 50);
        return { connect_code: "bdd_SAMPLE0not0a0real0code0123456789abcdefghijk", agent: { handle: b.handle, display_name: b.display_name }, expires_at: new Date(Date.now() + 1800000).toISOString() }; })()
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
  if (scene === "menu") await side();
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
  if (scene === "settings") press("#channel-gear");
  if (scene === "channel") { await side(); if (isNew) press("#new-open"); type("new-channel-name", "book-club"); if (!isNew) $("new-channel").scrollIntoView({ block: "center" }); }
  if (scene === "ask") { await side(); press([...document.querySelectorAll("#bots li.bot")].find((n) => n.textContent.includes("@editor"))); await wait(200); press("#bot-body button.danger"); }
  await wait(400); document.activeElement?.blur?.();
  if (scene === "top") $("messages").scrollTop = 0;
  if (scene === "photoopen") press(".attachments button.photo") ?? press(".attachments a");
  if (scene === "long") $("messages").scrollTop = 330;
  if (scene === "longend") $("messages").scrollTop += [...document.querySelectorAll("#messages .msg:not(.me) .text")][0].getBoundingClientRect().bottom - $("messages").getBoundingClientRect().top - 230;
  if (scene === "file") $("messages").scrollTop += document.querySelector("#messages .file-card").closest("li").getBoundingClientRect().top - $("messages").getBoundingClientRect().top - 12;
  if (scene === "stuck") $("messages").scrollTop += document.querySelector("#messages .card").getBoundingClientRect().top - $("messages").getBoundingClientRect().top - 12;
});

// ?at=<ms>: a clock of our own, to show the sign-in page exactly that far into its act (for clips).
{
  const at = new URLSearchParams(location.search).get("at");
  if (at !== null) {
    let now = 0, id = 1, seed = 11; const q = new Map(), STEP = 1000 / 60;
    window.setTimeout = (fn, ms = 0) => { q.set(++id, { fn, t: now + ms }); return id; };
    window.clearTimeout = (i) => { q.delete(i); };
    Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const ch = new MessageChannel(); let go; ch.port1.onmessage = () => go();
    const turn = () => new Promise((ok) => { go = ok; ch.port2.postMessage(0); });
    const step = async () => {
      now += STEP;
      for (const a of document.getAnimations()) {
        const end = a.effect.getComputedTiming().endTime, t = (a._t ?? 0) + STEP; a._t = t;
        if (t >= end) a.finish(); else { a.pause(); a.currentTime = t; }
      }
      for (const [i, j] of [...q].filter(([, j]) => j.t <= now).sort((a, b) => a[1].t - b[1].t)) { q.delete(i); j.fn(); }
      await turn();
    };
    (async () => {
      while (!document.querySelector("#login-art.live")) { await step(); await new Promise(requestAnimationFrame); }
      for (let t = 0; t < +at; t += STEP) await step();
      for (const a of document.getAnimations()) a.pause();
      document.title = "ready"; parent.postMessage("ready", "*");
    })();
  }
}
{ const y = new URLSearchParams(location.search).get("y"); if (y !== null) setInterval(() => { const m = document.getElementById("messages"); if (m && Math.abs(m.scrollTop - y) > 1) m.scrollTop = +y; }, 300); }
