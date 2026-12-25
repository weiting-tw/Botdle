// Sample data only: made-up bots and people. now/ is web/ of main, new/ is the idea; both but for config.js
// and this script. What the page asks the project for is answered here, in the browser; nothing is sent anywhere.
//   ?mode=light|dark & type=<text for the box> & caret=<n> & send=1
(() => {
  const q = new URLSearchParams(location.search), NOW = new Date("2026-12-25T14:32:00Z").getTime(), skew = NOW - Date.now(), RealDate = Date;
  window.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + skew); } static now() { return RealDate.now() + skew; } };
  const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
  const U = "u1", WS = "ws1", CH = "c-general", b64 = (x) => btoa(JSON.stringify(x)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""), expires_at = Math.floor(Date.now() / 1000) + 36000;
  const user = { id: U, aud: "authenticated", role: "authenticated", email: "demo@example.com", app_metadata: {}, user_metadata: { guide: "off" }, identities: [], created_at: iso(90000) };
  const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: U, role: "authenticated", exp: expires_at })}.c2FtcGxl`, token_type: "bearer", expires_in: 36000, expires_at, refresh_token: "sample", user };
  // Several of these pages stand side by side and share one storage: each gets its own answers.
  const own = { "botdle.theme": q.get("theme") ?? "blue", "botdle.mode": q.get("mode") ?? "light", "botdle.lang": "zh-Hant", "botdle.guide.u1": "off" }, kept = new Map(Object.entries(own));
  Storage.prototype.getItem = (k) => /^sb-.*-auth-token$/.test(k) ? JSON.stringify(session) : kept.get(k) ?? null;
  Storage.prototype.setItem = (k, v) => { kept.set(k, String(v)); }; Storage.prototype.removeItem = (k) => { kept.delete(k); };

  const bot = (id, handle, display_name) => ({ id, handle, display_name, icon: null, workspace_id: WS, human_only: false, created_at: iso(40000), created_by: U });
  const conn = (id, agent_id, more) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.17.0", paired_at: iso(400000), last_heartbeat_at: iso(-900), last_poll_at: iso(-900), observed_poll_interval_seconds: 10, ...more });
  const chan = (id, name) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null });
  const T = {
    channels: [chan(CH, "general"), chan("c-event", "event"), chan("c-site", "website")],
    agents: [bot("a1", "bot-7f3k", "小虎鯨"), bot("a2", "asst-tw-02", "報名小幫手"), bot("a3", "cc-cloud-1", "Claude 設計"), bot("a4", "helper-a", "資料整理"), bot("a5", "helper-b", "資料整理")],
    connectors: [conn("k1", "a1"), conn("k2", "a2"), conn("k3", "a3"), conn("k4", "a4"), conn("k5", "a5", { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) })],
    channel_members: ["a1", "a2", "a3", "a4", "a5"].map((agent_id) => ({ id: `g-${agent_id}`, kind: "agent", agent_id, user_id: null, channel_id: CH, workspace_id: WS, permission: "post" })),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "小安" }, { user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" }],
    workspaces: [{ id: WS, name: "我的工作區", owner_id: U, created_at: iso(900000) }],
    messages: [], message_reactions: [], message_state_log: [], approvals: [], audit_log: [],
  };
  const say = (id, ago, by, body, more) => T.messages.push({ id, workspace_id: WS, channel_id: CH, thread_root_id: null, reply_to_id: null, type: "text", hop: by.startsWith("a") ? 1 : 0, sender_kind: by.startsWith("a") ? "agent" : "human", sender_agent_id: by.startsWith("a") ? by : null, sender_user_id: by.startsWith("a") ? null : by, body, mentioned_agent_ids: [], attachments: [], meta: {}, task_due_at: null, task: null, created_at: iso(ago), idempotency_key: null, ...more });
  const file = (name, mime, size) => ({ path: `ws1/c/${name}`, name, mime, size });
  say("m1", 1500, U, "@bot-7f3k 幫我比較三個活動場地，整理成表格");
  say("m2", 1400, "a1", "比較好了，**我建議 A 館**，離捷運最近。\n\n| 場地 | 人數 | 半天費用 |\n| --- | --- | --- |\n| A 館 | 80 人 | $12,000 |\n| B 館 | 120 人 | $18,000 |\n\n@asst-tw-02 報名頁可以開始做了，名額先寫 80 人。", { reply_to_id: "m1", mentioned_agent_ids: ["a2"] });
  say("m3", 1000, "a2", "報名頁第一版好了，欄位有姓名、信箱和人數。", { reply_to_id: "m2" });
  say("m4", 500, U, "@cc-cloud-1 @asst-tw-02 幫我看報名頁的文字和配色", { mentioned_agent_ids: ["a3", "a2"] });
  const step = (message_id, connector_id, state, more) => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: CH, connector_id, state, delivery_event_id: null, component: null, attempt: 1, reason_code: null, detail: {}, at: iso(100), ...more });
  for (const [m, k] of [["m1", "k1"], ["m2", "k2"], ["m4", "k3"]]) { step(m, k, "dispatched", { at: iso(450) }); step(m, k, "replied", { at: iso(430) }); }
  step("m4", "k2", "dispatched", { at: iso(450) });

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
    if (method === "POST" && table === "messages") {
      const row = [JSON.parse(init.body)].flat()[0], said = [...row.body.matchAll(/(?:^|[^A-Za-z0-9_.])@([A-Za-z0-9][A-Za-z0-9_-]{0,39})/g)].map((m) => m[1].toLowerCase());
      const ids = T.agents.filter((a) => said.includes(a.handle)).map((a) => a.id), id = `s${T.messages.length}`;
      say(id, 0, U, row.body, { mentioned_agent_ids: ids, idempotency_key: row.idempotency_key, reply_to_id: row.reply_to_id ?? null });
      for (const a of ids) step(id, `k${a.slice(1)}`, "dispatched", { at: iso(0) });
      (window.hubGot ??= []).push({ body: row.body, woke: ids });
      return json(null, 201);
    }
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
      await till(() => document.querySelector("#messages .chain") && $("mention-chips").children.length > 3 && document.fonts.status === "loaded");
      await nap(900);
      if (q.has("type")) {
        const box = $("body"), text = q.get("type"), at = Number(q.get("caret") ?? text.length);
        box.focus(); box.value = text; box.setSelectionRange(at, at); box.dispatchEvent(new Event("input", { bubbles: true }));
        if (q.has("pick")) { await nap(200); document.querySelectorAll("#mention-list > div")[Number(q.get("pick"))].click(); }
        if (q.has("send")) { await nap(200); $("send-btn").click(); await nap(1500); }
      }
      if (q.has("top")) $("messages").scrollTop = Number(q.get("top"));
      await nap(400);
      window.sampleReady = true;
    } catch (e) { window.sampleReady = String(e); }
  });
})();
