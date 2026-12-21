// UX preview only: a fake Supabase client + hub API so the real app.js can be
// walked through in a browser with made-up data. Nothing here talks to a server.
const now = Date.now();
const iso = (s) => new Date(Date.now() - s * 1000).toISOString();
const uid = () => Math.random().toString(36).slice(2, 10);
const U = "u1", WS = "ws1", GEN = "ch-general", DEV = "ch-dev";
const T = {
  channels: [{ id: GEN, name: "general", workspace_id: WS, hop_limit: 10 }, { id: DEV, name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [
    { id: "a-echo", handle: "echo", display_name: "Echo（內建）", workspace_id: WS },
    { id: "a-hermes", handle: "hermes", display_name: "Hermes", workspace_id: WS },
    { id: "a-jobs", handle: "jobs", display_name: "Jobs", workspace_id: WS },
    { id: "a-orca", handle: "orca", display_name: "Orca", workspace_id: WS },
    { id: "a-muse", handle: "muse", display_name: "Muse", workspace_id: WS },
  ],
  connectors: [
    { id: "c-echo", agent_id: "a-echo", workspace_id: WS, mode: "polling", status: "connected", last_heartbeat_at: iso(3), capabilities: ["echo", "hosted"], paired_at: iso(9000) },
    { id: "c-hermes", agent_id: "a-hermes", workspace_id: WS, mode: "polling", status: "connected", last_poll_at: iso(8), observed_poll_interval_seconds: 25, can_wake_session: true, capabilities: ["session_wake"], paired_at: iso(8000) },
    { id: "c-jobs-old", agent_id: "a-jobs", workspace_id: WS, mode: "polling", status: "revoked", last_poll_at: iso(7000), paired_at: iso(7500) },
    { id: "c-jobs", agent_id: "a-jobs", workspace_id: WS, mode: "polling", status: "connected", last_poll_at: iso(500), observed_poll_interval_seconds: 25, can_wake_session: true, paired_at: iso(6000) },
    { id: "c-orca", agent_id: "a-orca", workspace_id: WS, mode: "polling", status: "connected", capabilities: [], paired_at: iso(300) },
    { id: "c-muse", agent_id: "a-muse", workspace_id: WS, mode: "polling", status: "connected", last_poll_at: iso(40), capabilities: ["mcp"], paired_at: iso(2000) },
  ],
  channel_members: [
    { id: "m1", kind: "agent", agent_id: "a-echo", channel_id: GEN }, { id: "m2", kind: "agent", agent_id: "a-hermes", channel_id: GEN },
    { id: "m3", kind: "agent", agent_id: "a-jobs", channel_id: GEN }, { id: "m4", kind: "agent", agent_id: "a-orca", channel_id: GEN },
    { id: "m5", kind: "human", user_id: U, channel_id: GEN },
  ],
  messages: [], message_state_log: [], delivery_events: [],
};
let logId = 1;
function msg(chan, kind, who, body, ago, hop = 0) {
  const m = { id: "msg" + uid(), channel_id: chan, workspace_id: WS, sender_kind: kind, sender_user_id: kind === "human" ? U : null, sender_agent_id: kind === "agent" ? who : null, body, created_at: iso(ago), hop };
  T.messages.push(m);
  T.message_state_log.push({ id: logId++, message_id: m.id, channel_id: chan, state: "published", at: iso(ago) });
  return m;
}
function chain(m, conn, agent, states, ago, reason) {
  let t = ago;
  for (const s of states) { T.message_state_log.push({ id: logId++, message_id: m.id, channel_id: m.channel_id, connector_id: conn, state: s, reason_code: (s === "failed" || s === "timeout") ? reason : null, detail: { agent_id: agent }, at: iso(t) }); t -= 3; }
}
let m = msg(GEN, "human", U, "@echo 測試一下", 3600); chain(m, "c-echo", "a-echo", ["dispatched", "delivered", "accepted", "processing", "replied"], 3600);
msg(GEN, "agent", "a-echo", "echo: 測試一下", 3590, 1);
m = msg(GEN, "human", U, "@hermes 幫我查一下明天台北天氣", 1800); chain(m, "c-hermes", "a-hermes", ["dispatched", "delivered", "accepted", "processing", "replied"], 1800);
msg(GEN, "agent", "a-hermes", "明天台北多雲，下午有短暫陣雨，氣溫 17 到 22 度。出門記得帶傘。", 1770, 1);
m = msg(GEN, "human", U, "@jobs 整理一下今天的 PR", 600); chain(m, "c-jobs", "a-jobs", ["dispatched", "delivered", "accepted", "processing", "timeout"], 600, "processing_timeout");
m = msg(GEN, "human", U, "@orca 你在嗎？", 240); chain(m, "c-orca", "a-orca", ["dispatched"], 240);
T.delivery_events.push({ id: 1, message_id: m.id, channel_id: GEN, workspace_id: WS, connector_id: "c-orca", state: "dispatched", attempt: 1 });

const subs = [];
function notify(table) { for (const s of subs) for (const h of s.handlers) if (h.table === table) setTimeout(() => h.cb({}), 50); }
function builder(t) {
  const f = []; let ord = null, lim = null, op = "select", payload = null, selectAfter = false;
  const q = {
    select() { if (op !== "select") selectAfter = true; return q; },
    eq(k, v) { f.push((r) => r[k] === v); return q; },
    is(k, v) { f.push((r) => (r[k] ?? null) === v); return q; },
    gte(k, v) { f.push((r) => (r[k] ?? "") >= v); return q; },
    order(k, o = {}) { ord = [k, o.ascending !== false]; return q; },
    limit(n) { lim = n; return q; },
    insert(row) { op = "insert"; payload = row; return q; },
    update(row) { op = "update"; payload = row; return q; },
    delete() { op = "delete"; return q; },
    then(res, rej) {
      let data = null;
      const rows = T[t] ?? (T[t] = []);
      if (op === "insert") {
        const r = { id: uid(), created_at: new Date().toISOString(), ...payload };
        rows.push(r); data = [r];
        if (t === "messages") setTimeout(() => simulateDispatch(r), 10);
        notify(t);
      } else if (op === "update") {
        data = rows.filter((r) => f.every((fn) => fn(r))); data.forEach((r) => Object.assign(r, payload)); notify(t);
      } else if (op === "delete") {
        const keep = rows.filter((r) => !f.every((fn) => fn(r))); T[t] = keep; notify(t);
      } else {
        data = rows.filter((r) => f.every((fn) => fn(r)));
        if (ord) data.sort((a, b) => (a[ord[0]] > b[ord[0]] ? 1 : a[ord[0]] < b[ord[0]] ? -1 : 0) * (ord[1] ? 1 : -1));
        if (lim) data = data.slice(0, lim);
      }
      return Promise.resolve({ data: structuredClone(data), error: null }).then(res, rej);
    },
  };
  return q;
}
function addLog(m, conn, agent, state, reason) {
  T.message_state_log.push({ id: logId++, message_id: m.id, channel_id: m.channel_id, connector_id: conn, state, reason_code: reason ?? null, detail: { agent_id: agent }, at: new Date().toISOString() });
  notify("message_state_log");
}
function simulateDispatch(m) {
  if (m.sender_kind !== "human") return;
  const handles = [...m.body.matchAll(/@([a-z0-9][a-z0-9_-]*)/g)].map((x) => x[1]);
  for (const h of handles) {
    const a = T.agents.find((x) => x.handle === h); if (!a) continue;
    const inCh = T.channel_members.some((x) => x.channel_id === m.channel_id && x.agent_id === a.id);
    const c = T.connectors.find((x) => x.agent_id === a.id && x.status !== "revoked");
    if (!inCh) { addLog(m, null, a.id, "failed", "not_in_channel"); continue; }
    if (!c) { addLog(m, null, a.id, "failed", "agent_not_running"); continue; }
    addLog(m, c.id, a.id, "dispatched");
    if (!c.last_poll_at && !c.last_heartbeat_at) continue;
    const steps = ["delivered", "accepted", "processing", "replied"];
    steps.forEach((s, i) => setTimeout(() => {
      addLog(m, c.id, a.id, s);
      if (s === "replied") {
        T.messages.push({ id: "msg" + uid(), channel_id: m.channel_id, workspace_id: WS, sender_kind: "agent", sender_agent_id: a.id, body: h === "echo" ? "echo: " + m.body.replace(/@/g, "＠") : `收到：「${m.body}」`, created_at: new Date().toISOString(), hop: 1 });
        notify("messages");
      }
    }, 1500 * (i + 1)));
  }
}
let authCb = null;
const signedIn = !new URLSearchParams(location.search).has("out");
const session = { access_token: "jwt", user: { id: U, email: "weiting@example.com" } };
export function createClient() {
  return {
    from: builder,
    auth: {
      onAuthStateChange(cb) { authCb = cb; setTimeout(() => cb("INITIAL_SESSION", signedIn ? session : null), 30); return { data: { subscription: { unsubscribe() {} } } }; },
      async signInWithOtp() { await new Promise((r) => setTimeout(r, 400)); return { error: null }; },
      async signOut() { authCb && authCb("SIGNED_OUT", null); return { error: null }; },
    },
    channel() { const s = { handlers: [], on(_e, spec, cb) { s.handlers.push({ table: spec.table, cb }); return s; }, subscribe() { subs.push(s); return s; } }; return s; },
    removeChannel(s) { const i = subs.indexOf(s); if (i >= 0) subs.splice(i, 1); },
  };
}
// Hub API
const realFetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  if (!String(url).includes("/functions/v1/api")) return realFetch(url, opts);
  await new Promise((r) => setTimeout(r, 300));
  const path = String(url).split("/functions/v1/api")[1];
  const b = JSON.parse(opts.body || "{}");
  let body = {}, status = 200;
  if (path === "/owner/bootstrap") body = { workspace: { id: WS, name: "Weiting 的 Botdle" } };
  else if (path === "/owner/connect") {
    let a = T.agents.find((x) => x.handle === b.handle);
    if (!a) { a = { id: "a-" + uid(), handle: b.handle, display_name: b.display_name, workspace_id: WS }; T.agents.push(a); for (const ch of b.channel_ids) T.channel_members.push({ id: uid(), kind: "agent", agent_id: a.id, channel_id: ch }); }
    const code = "bdd_" + uid() + uid();
    body = { connect_code: code, agent: { handle: a.handle, display_name: a.display_name }, expires_at: new Date(Date.now() + 1800e3).toISOString() };
    notify("agents");
    // Simulate the agent using the code 8 s later, then starting 8 s after that.
    setTimeout(() => { const c = { id: "c-" + uid(), agent_id: a.id, workspace_id: WS, mode: "polling", status: "connected", capabilities: [], paired_at: new Date().toISOString() }; T.connectors.push(c); notify("connectors");
      setTimeout(() => { c.last_poll_at = new Date().toISOString(); c.observed_poll_interval_seconds = 25; notify("connectors"); }, 8000); }, 8000);
  } else if (path.startsWith("/owner/connectors/")) {
    const id = path.split("/")[3]; const c = T.connectors.find((x) => x.id === id); c.status = "revoked"; notify("connectors"); body = { failed_events: 0 };
  } else if (path === "/owner/hosted-echo") { body = { created: false }; for (const ch of b.channel_ids) T.channel_members.push({ id: uid(), kind: "agent", agent_id: "a-echo", channel_id: ch }); notify("channel_members"); }
  else if (path === "/owner/pair/lookup") { status = 404; body = { message: "pairing code not found or expired" }; }
  return { ok: status < 400, status, json: async () => body };
};
// keep "recent" activity alive so health stays online
setInterval(() => { for (const c of T.connectors) if (c.status !== "revoked" && (c.last_poll_at || c.last_heartbeat_at)) { if (c.id === "c-jobs") continue; if (c.last_poll_at) c.last_poll_at = new Date().toISOString(); else c.last_heartbeat_at = new Date().toISOString(); } }, 10000);
