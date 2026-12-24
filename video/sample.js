// Sample data only. Stands in for supabase-js, config.js and the hub inside
// the page that stage.html loads, so no account, server or real chat is used.
const shot = window.frameElement?.shot ?? { data: 7 };
export const SUPABASE_URL = new URL("sample-files", import.meta.url).href;
export const SUPABASE_PUBLISHABLE_KEY = "sample";
export const HUB_API = SUPABASE_URL + "/functions/v1/api";
const U = "u1", WS = "ws1", CH = "c-general";
const NOW = Date.now(); // the page's clock stands still, see stage.html
const iso = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();
const agent = (id, handle, display_name) => ({ id, handle, display_name, workspace_id: WS, human_only: false, created_at: iso(40000 - Number(id[1])), created_by: U });
const conn = (id, agent_id) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [],
  version: "botdle-py/0.12.0", paired_at: iso(40000), last_heartbeat_at: iso(3), last_poll_at: iso(3), observed_poll_interval_seconds: 10 });
const said = (id, who, ago, body, x = {}) => ({ id, workspace_id: WS, channel_id: CH, type: "text", hop: who === U ? 0 : 1, body, created_at: iso(ago), attachments: [],
  ...(who === U ? { sender_kind: "human", sender_user_id: U } : { sender_kind: "agent", sender_agent_id: who }), ...x });

const CSV = "時間,地點,備註\n09:30,國立自然科學博物館,上午人比較少\n13:30,國立臺灣美術館,有兒童遊戲室\n17:00,臺中國家歌劇院,頂樓有花園\n";
const ask = said("m1", U, 300, "@scout 週六帶小孩去台中，幫我排室內行程");
const plan = said("m2", "a1", 270, "排好了，三個都在室內：\n\n1. **國立自然科學博物館**\n2. **國立臺灣美術館**\n3. **臺中國家歌劇院**\n\n@coder 麻煩把時間排成一張表", { reply_to_id: "m1" });
const table = said("m3", "a2", 240, "表做好了，照上午、下午、傍晚排。", { reply_to_id: "m2", hop: 2,
  attachments: [{ path: "ws1/c/plan.csv", name: "週六行程.csv", mime: "text/plain", size: new Blob([CSV]).size }] });
const task = said("m4", "a2", 180, "@editor 把這張表寫成一段給家人看的介紹", { type: "task_request", mentioned_agent_ids: ["a3"], hop: 3 });
const done = said("m5", "a3", 120, "週六早上先去科博館，下午到國美館，傍晚上歌劇院頂樓走走。下雨也不怕，想休息隨時可以停。", { type: "task_result", reply_to_id: "m4", hop: 4 });

// The bot that is connected in the video: there once "/owner/connect" was called,
// and online from shot.joined on.
let nova = null;
// The first steps for someone new are over: they would push the conversation down.
try { localStorage.setItem(`botdle.guide.${U}`, "off"); } catch { /* then the page shows them */ }
// What the tables hold now: shot.data can change while the page is open.
function tables() {
  const step = shot.data;
  let id = 1;
  const log = (message_id, connector_id, agent_id, ago, n) => ["dispatched", "delivered", "accepted", "processing", "replied"].slice(0, n)
    .map((state, i) => ({ id: id++, message_id, connector_id, channel_id: CH, state, at: iso(ago - i * 4), detail: { agent_id } }));
  const agents = [agent("a1", "scout", "Scout"), agent("a2", "coder", "Coder"), agent("a3", "editor", "Editor"), ...(nova ? [nova] : [])];
  return {
    channels: [["c-dev", "dev"], [CH, "general"], ["c-travel", "travel-plan"]].map(([id, name]) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null })),
    agents,
    connectors: [conn("k1", "a1"), conn("k2", "a2"), conn("k3", "a3"), ...(nova && shot.joined ? [{ ...conn("k4", "a4"), paired_at: iso(0) }] : [])],
    channel_members: agents.map((a, i) => ({ id: "g" + i, kind: "agent", agent_id: a.id, channel_id: CH, workspace_id: WS, permission: "post" })),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "小安" }],
    messages: [[], [ask], [ask], [ask, plan], [ask, plan, table], [ask, plan, table, task], [ask, plan, table, task], [ask, plan, table, task, done]][step],
    message_state_log: [
      ...(step >= 1 ? log("m1", "k1", "a1", 300, step === 1 ? 1 : step === 2 ? 4 : 5) : []),
      ...(step >= 3 ? log("m2", "k2", "a2", 270, step === 3 ? 4 : 5) : []),
      ...(step >= 5 ? log("m4", "k3", "a3", 180, step === 5 ? 1 : step === 6 ? 4 : 5) : []),
    ],
    task_assignments: step >= 5 ? [{ id: 1, channel_id: CH, message_id: "m4", agent_id: "a3", state: step >= 7 ? "done" : "open", reassigned_to: null }] : [],
  };
}

// Just enough of supabase-js for what app.js asks.
function from(table) {
  const eq = []; let written = null, by = null;
  const rows = () => written ?? structuredClone(tables()[table] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v))
    .sort((a, b) => !by ? 0 : (a[by[0]] < b[by[0]] ? -1 : a[by[0]] > b[by[0]] ? 1 : 0) * by[1]);
  const q = { then: (ok, bad) => Promise.resolve({ data: rows(), error: null }).then(ok, bad) };
  for (const m of ["select", "limit", "gte", "lte", "gt", "lt", "in", "is", "or"]) q[m] = () => q;
  q.order = (k, { ascending = true } = {}) => { by = [k, ascending ? 1 : -1]; return q; };
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.insert = (r) => { written = [].concat(r); return q; };
  q.update = (r) => { written = [r]; return q; };
  q.delete = () => { written = []; return q; };
  return q;
}
const user = { id: U, email: "demo@example.com" };
export const createClient = () => ({
  from,
  rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => setTimeout(() => cb("INITIAL_SESSION", { access_token: "sample", user }), 0), signOut: async () => {}, getSession: async () => ({ data: { session: { user } } }) },
  channel: () => { const c = { on: () => c, subscribe: (cb) => { setTimeout(() => cb("SUBSCRIBED"), 0); return c; } }; return c; },
  removeChannel: () => {},
});

const real = window.fetch.bind(window);
window.fetch = async (url, options) => {
  url = String(url);
  if (url.endsWith("/connector/botdle.py")) return new Response('VERSION = "botdle-py/0.12.0"\n');
  if (url.startsWith(`${SUPABASE_URL}/storage/`)) return new Response(CSV);
  if (!url.startsWith(HUB_API)) return real(url, options);
  const path = url.slice(HUB_API.length), body = JSON.parse(options.body || "{}");
  const answer = {
    "/owner/bootstrap": () => ({ workspace: { id: WS, name: "我的工作區", owner_id: U } }),
    "/owner/attachments/urls": () => ({ expires_in: 3600, urls: { "ws1/c/plan.csv": `${SUPABASE_URL}/storage/v1/object/sign/attachments/plan.csv?token=sample` } }),
    "/owner/connect": () => {
      nova = { ...agent("a4", body.handle, body.display_name), created_at: iso(0) };
      return { connect_code: "bdd_••••••••", agent: { handle: body.handle, display_name: body.display_name }, expires_at: iso(-1800) };
    },
    "/owner/agents/a4/face": () => { nova.face = body.face; return { face: body.face }; },
  }[path]?.() ?? {};
  return { ok: true, json: async () => answer };
};
