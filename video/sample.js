// Sample data only. Stands in for supabase-js, config.js and the hub inside
// the page that stage.html loads, so no account, server or real chat is used.
const shot = window.frameElement?.shot ?? { data: 7 };
export const SUPABASE_URL = new URL("sample-files", import.meta.url).href;
export const SUPABASE_PUBLISHABLE_KEY = "sample";
export const HUB_API = SUPABASE_URL + "/functions/v1/api";
const U = "u1", WS = "ws1", CH = "c-general";
const NOW = Date.now(); // the page's clock stands still, see stage.html
const iso = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();
const agent = (id, handle, display_name) => ({ id, handle, display_name, workspace_id: WS, human_only: false, created_at: iso(90000 - Number(id[1])) });
const conn = (id, agent_id) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [],
  version: "botdle-py/0.10.0", paired_at: iso(86400), last_heartbeat_at: iso(3), last_poll_at: iso(3), observed_poll_interval_seconds: 10 });
const said = (id, who, ago, body, x = {}) => ({ id, workspace_id: WS, channel_id: CH, type: "text", hop: who === U ? 0 : 1, body, created_at: iso(ago), attachments: [],
  ...(who === U ? { sender_kind: "human", sender_user_id: U } : { sender_kind: "agent", sender_agent_id: who }), ...x });

const CSV = "時間,地點,備註\n09:30,國立自然科學博物館,上午人比較少\n13:30,國立臺灣美術館,有兒童遊戲室\n17:00,臺中國家歌劇院,頂樓有花園\n";
const ask = said("m1", U, 300, "@scout 週六帶小孩去台中，幫我排室內行程");
const plan = said("m2", "a1", 270, "排好了，三個都在室內：\n\n1. **國立自然科學博物館**\n2. **國立臺灣美術館**\n3. **臺中國家歌劇院**\n\n@coder 麻煩把時間排成一張表", { reply_to_id: "m1" });
const table = said("m3", "a2", 240, "表做好了，照上午、下午、傍晚排。", { reply_to_id: "m2", hop: 2,
  attachments: [{ path: "ws1/c/plan.csv", name: "週六行程.csv", mime: "text/plain", size: new Blob([CSV]).size }] });
const task = said("m4", "a2", 180, "@editor 把這張表寫成一段給家人看的介紹", { type: "task_request", mentioned_agent_ids: ["a3"], hop: 3 });
const done = said("m5", "a3", 120, "週六早上先去科博館，下午到國美館，傍晚上歌劇院頂樓走走。下雨也不怕，想休息隨時可以停。", { type: "task_result", reply_to_id: "m4", hop: 4 });

let logId = 1;
const log = (message_id, connector_id, agent_id, ago, n) => ["dispatched", "delivered", "accepted", "processing", "replied"].slice(0, n)
  .map((state, i) => ({ id: logId++, message_id, connector_id, channel_id: CH, state, at: iso(ago - i * 4), detail: { agent_id } }));
const step = shot.data;
const T = {
  channels: [{ id: "c-dev", name: "dev", workspace_id: WS, hop_limit: 10 }, { id: CH, name: "general", workspace_id: WS, hop_limit: 10 }, { id: "c-travel", name: "travel-plan", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "scout", "Scout"), agent("a2", "coder", "Coder"), agent("a3", "editor", "Editor")],
  connectors: [conn("k1", "a1"), conn("k2", "a2"), conn("k3", "a3")],
  channel_members: ["a1", "a2", "a3"].map((agent_id, i) => ({ id: "g" + i, kind: "agent", agent_id, channel_id: CH, workspace_id: WS })),
  messages: [[], [ask], [ask], [ask, plan], [ask, plan, table], [ask, plan, table, task], [ask, plan, table, task], [ask, plan, table, task, done]][step],
  message_state_log: [
    ...(step >= 1 ? log("m1", "k1", "a1", 300, step === 1 ? 1 : step === 2 ? 4 : 5) : []),
    ...(step >= 3 ? log("m2", "k2", "a2", 270, step === 3 ? 4 : 5) : []),
    ...(step >= 5 ? log("m4", "k3", "a3", 180, step === 5 ? 1 : step === 6 ? 4 : 5) : []),
  ],
  task_assignments: step >= 5 ? [{ id: 1, channel_id: CH, message_id: "m4", agent_id: "a3", state: step >= 7 ? "done" : "open", reassigned_to: null }] : [],
  delivery_events: [], approvals: [],
};

// Just enough of supabase-js for what app.js asks.
function from(table) {
  const eq = []; let written = null;
  const rows = () => written ?? structuredClone(T[table] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
  const q = { then: (ok, bad) => { const data = rows(); if (table === "messages" && !written) data.reverse(); return Promise.resolve({ data, error: null }).then(ok, bad); } };
  for (const m of ["select", "order", "limit", "gte", "in", "is"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.insert = (r) => { written = [].concat(r); return q; };
  q.update = (r) => { written = [r]; return q; };
  q.delete = () => { written = []; return q; };
  return q;
}
const user = { id: U, email: "demo@example.com" };
export const createClient = () => ({
  from,
  auth: { onAuthStateChange: (cb) => setTimeout(() => cb("INITIAL_SESSION", { access_token: "sample", user }), 0), signOut: async () => {}, getSession: async () => ({ data: { session: { user } } }) },
  channel: () => { const c = { on: () => c, subscribe: (cb) => { setTimeout(() => cb("SUBSCRIBED"), 0); return c; } }; return c; },
  removeChannel: () => {},
});

const real = window.fetch.bind(window);
window.fetch = async (url, options) => {
  url = String(url);
  if (url.endsWith("/connector/botdle.py")) return new Response('VERSION = "botdle-py/0.10.0"\n');
  if (url.startsWith(`${SUPABASE_URL}/storage/`)) return new Response(CSV);
  if (!url.startsWith(HUB_API)) return real(url, options);
  const path = url.slice(HUB_API.length), body = JSON.parse(options.body || "{}");
  const answer = {
    "/owner/bootstrap": () => ({ workspace: { id: WS, name: "我的工作區", owner_id: U } }),
    "/owner/attachments/urls": () => ({ expires_in: 3600, urls: { "ws1/c/plan.csv": `${SUPABASE_URL}/storage/v1/object/sign/attachments/plan.csv?token=sample` } }),
    "/owner/connect": () => {
      T.agents.push({ ...agent("a4", body.handle, body.display_name), created_at: iso(0) });
      T.channel_members.push({ id: "g9", kind: "agent", agent_id: "a4", channel_id: CH, workspace_id: WS });
      if (shot.joined) T.connectors.push({ ...conn("k4", "a4"), paired_at: iso(0) });
      return { connect_code: "bdd_••••••••", agent: { handle: body.handle, display_name: body.display_name }, expires_at: iso(-1800) };
    },
  }[path]?.() ?? {};
  return { ok: true, json: async () => answer };
};
