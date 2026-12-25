// Sample data only. The page is web/ of main as it is, but for this script, check.js and config.js: what it asks
// the project for is answered here, in the browser, and nothing is sent anywhere.
//   ?theme=blue|green|pink|purple|amber & mode=light|dark & scene=chat|side|look
(() => {
  const q = new URLSearchParams(location.search), NOW = new Date("2026-12-25T14:32:00+08:00").getTime(), skew = NOW - Date.now(), RealDate = Date;
  window.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + skew); } static now() { return RealDate.now() + skew; } };
  const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
  const U = "u1", WS = "ws1", CH = "c-general", b64 = (x) => btoa(JSON.stringify(x)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""), expires_at = Math.floor(Date.now() / 1000) + 36000;
  const user = { id: U, aud: "authenticated", role: "authenticated", email: "demo@example.com", app_metadata: {}, user_metadata: { guide: "off" }, identities: [], created_at: iso(90000) };
  const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: U, role: "authenticated", exp: expires_at })}.c2FtcGxl`, token_type: "bearer", expires_in: 36000, expires_at, refresh_token: "sample", user };
  // Several of these pages stand side by side and share one storage: each gets its own answers.
  const own = { "botdle.theme": q.get("theme") ?? "blue", "botdle.mode": q.get("mode") ?? "light", "botdle.lang": "zh-Hant", "botdle.guide.u1": "off" }, kept = new Map(Object.entries(own));
  Storage.prototype.getItem = (k) => /^sb-.*-auth-token$/.test(k) ? JSON.stringify(session) : kept.get(k) ?? null;
  Storage.prototype.setItem = (k, v) => { kept.set(k, String(v)); }; Storage.prototype.removeItem = (k) => { kept.delete(k); };

  const bot = (id, handle, display_name) => ({ id, handle, display_name, icon: null, workspace_id: WS, human_only: false, created_at: iso(400000), created_by: U });
  const conn = (id, agent_id, more) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.17.0", paired_at: iso(400000), last_heartbeat_at: iso(3), last_poll_at: iso(3), observed_poll_interval_seconds: 10, ...more });
  const chan = (id, name) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null });
  const T = {
    channels: [chan(CH, "general"), chan("c-event", "event"), chan("c-site", "website")],
    agents: [bot("a4", "ada", "Ada"), bot("a2", "coder", "Coder"), bot("a6", "newcomer", "Newcomer"), bot("a5", "planner", "Planner"), bot("a1", "scout", "Scout"), bot("a3", "writer", "Writer")],
    connectors: [conn("k1", "a1", { version: "botdle-py/0.14.0" }), conn("k2", "a2", { self_status: "busy" }), conn("k3", "a3", { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }), conn("k4", "a4", { self_status: "model_auth_failed" }), conn("k5", "a5", { last_heartbeat_at: iso(150), last_poll_at: iso(150) })],
    channel_members: ["a1", "a2", "a3", "a4"].map((agent_id) => ({ id: `g-${agent_id}`, kind: "agent", agent_id, user_id: null, channel_id: CH, workspace_id: WS, permission: "post" })),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "小安" }, { user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" }],
    workspaces: [{ id: WS, name: "我的工作區", owner_id: U, created_at: iso(900000) }],
    messages: [], message_reactions: [], message_state_log: [], approvals: [], audit_log: [],
  };
  const say = (id, ago, by, body, more) => T.messages.push({ id, workspace_id: WS, channel_id: CH, thread_root_id: null, reply_to_id: null, type: "text", hop: by.startsWith("a") ? 1 : 0, sender_kind: by.startsWith("a") ? "agent" : "human", sender_agent_id: by.startsWith("a") ? by : null, sender_user_id: by.startsWith("a") ? null : by, body, mentioned_agent_ids: [], attachments: [], meta: {}, task_due_at: null, task: null, created_at: iso(ago), idempotency_key: null, ...more });
  const file = (name, mime, size) => ({ path: `ws1/c/${name}`, name, mime, size });
  say("m1", 1500, U, "@scout 幫我比較三個活動場地，整理成表格");
  say("m2", 1440, "a1", "比較好了，**我建議 A 館**，離捷運最近，雨天也不受影響。\n\n| 場地 | 人數 | 半天費用 |\n| --- | --- | --- |\n| A 館 | 80 人 | $12,000 |\n| B 館 | 120 人 | $18,000 |\n| 河岸廣場 | 200 人 | $8,000 |\n\n細節在 [場地說明](https://example.com/venues)，想重排就跑 `make venues`。", { reply_to_id: "m1", attachments: [file("venue.png", "image/png", 48200)] });
  say("m3", 1200, "u2", "我也覺得 A 館好，@coder 報名頁可以開始做了");
  say("m4", 1100, "a2", "報名頁的第一版好了，欄位先放姓名、信箱和人數。", { reply_to_id: "m3", attachments: [file("signup-plan.pdf", "application/pdf", 184000), file("fields.csv", "text/plain", 1300)] });
  say("m5", 900, "a1", "加入了", { sender_kind: "system", sender_agent_id: null, meta: { event: "bot_joined", agent_id: "a4", handle: "ada", display_name: "Ada" } });
  say("m6", 600, "a1", "要預訂場地", { type: "approval_request" });
  say("m7", 120, U, "@coder @ada 幫我看報名頁的文字");
  T.approvals.push({ id: "ap1", request_message_id: "m6", action_summary: "預訂 A 館，1 月 16 日下午", payload: { cost: 12000 }, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
  for (const [message_id, emoji, by] of [["m2", "👍", null], ["m2", "🎉", "a2"], ["m3", "👌", "a2"], ["m4", "👀", "a1"]]) T.message_reactions.push({ message_id, channel_id: CH, emoji, agent_id: by, user_id: by ? null : U, created_at: iso(500) });
  const step = (message_id, connector_id, state, more) => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: CH, connector_id, state, delivery_event_id: null, component: null, attempt: 1, reason_code: null, detail: {}, at: iso(100), ...more });
  for (const s of ["dispatched", "replied"]) step("m1", "k1", s, { at: iso(1450) });
  step("m3", "k2", "replied", { at: iso(1110) }); step("m7", "k2", "dispatched"); step("m7", "k4", "failed", { reason_code: "model_auth_failed" });

  const HUB = { "/owner/bootstrap": () => ({ workspace: T.workspaces[0] }), "/owner/attachments/urls": (b) => ({ expires_in: 36000, urls: Object.fromEntries(T.messages.filter((m) => b.message_ids.includes(m.id)).flatMap((m) => m.attachments).map((a) => [a.path, new URL(`../mock/storage/v1/object/sign/attachments/${a.name}?token=sample`, location.href).href])) }),
    "/owner/plan": () => ({ enforced: true, plan: "pro", source: "manual", expires_at: null, choice: { plan: "pro", units: 10, bots: [] }, bot_messages: { used: 4200, limit: 30000 }, light_per_bot: 4, plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000, own_icon: false }, { id: "pro", name: "Pro", currency: "USD", price_month: 5, bots: 10, bot_messages_per_month: 30000, own_icon: true }] }) };
  const real = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = async (input, init = {}) => {
    const url = new URL(input.url ?? input, location.href), method = init.method ?? input.method ?? "GET";
    if (url.host === "raw.githubusercontent.com") return new Response('VERSION = "botdle-py/0.17.0"\n');
    const path = url.pathname.split("/mock/")[1];
    if (path === undefined) return url.origin === location.origin ? real(input, init) : json({}, 404); // nothing leaves
    const api = path.split("functions/v1/api")[1];
    if (api) return json(HUB[api]?.(init.body ? JSON.parse(init.body) : {}) ?? {});
    if (path === "auth/v1/user") return json(user);
    if (path.startsWith("auth/")) return json(session);
    if (path.startsWith("rest/v1/rpc/")) return json([]);
    const table = /^rest\/v1\/(\w+)$/.exec(path)?.[1];
    if (!table) return json({ message: "nothing here" }, 404);
    if (method !== "GET") return json({ message: "down" }, 500);
    let rows = (T[table] ?? []).filter((r) => [...url.searchParams].every(([k, v]) => !(k in r) || !/^(eq|in)\./.test(v) || (v.startsWith("eq.") ? v === `eq.${r[k]}` : v.slice(4, -1).split(",").map((x) => x.replaceAll('"', "")).includes(String(r[k])))));
    const [by, way] = (url.searchParams.get("order") ?? "").split(".");
    if (by) rows = rows.toSorted((a, b) => (a[by] < b[by] ? -1 : 1) * (way === "desc" ? -1 : 1));
    return json(rows);
  };
  window.WebSocket = class extends EventTarget { // Realtime: joined, and then silent
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0; bufferedAmount = 0;
    constructor() { super(); setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 10); }
    send(text) {
      const { topic, event, ref, payload } = JSON.parse(text), tell = (response) => setTimeout(() => this.onmessage?.({ data: JSON.stringify({ topic, ref, event: "phx_reply", payload: { status: "ok", response } }) }), 5);
      tell(event === "phx_join" ? { postgres_changes: (payload.config?.postgres_changes ?? []).map((c, i) => ({ ...c, id: i + 1 })) } : {});
    }
    close() { this.readyState = 3; }
  };
  const nap = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (id) => document.getElementById(id);
  const till = async (f) => { for (let i = 0; i < 400; i++) { if (f()) return; await nap(50); } throw new Error(`waited for ${f}`); };
  addEventListener("load", async () => {
    try {
      await till(() => document.querySelector("#messages .chain .fail, #messages .chain .step") && document.querySelector("#bots .bot-sub.bad") && document.fonts.status === "loaded");
      await nap(900);
      const scene = q.get("scene") ?? "chat", drawer = () => document.body.classList.contains("side-drawer");
      if (scene !== "chat" && drawer() && !document.body.classList.contains("menu-open")) $("menu").click();
      if (scene === "look") { if ($("more").hidden) $("more-fold").click(); await nap(100); $("look-open").click(); }
      if (q.has("top")) $("messages").scrollTop = Number(q.get("top"));
      await nap(500); document.activeElement?.blur();
      window.sampleReady = true;
    } catch (e) { window.sampleReady = String(e); }
  });
})();
