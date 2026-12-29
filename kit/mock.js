// Sample data only, in memory: for pictures of "invite friends". ?scene=
export const SUPABASE_URL = "https://sample.invalid", SUPABASE_PUBLISHABLE_KEY = "sample", HUB_API = "https://sample.invalid/api";
const q0 = new URLSearchParams(location.search), scene = q0.get("scene"), en = q0.get("lang") === "en";
localStorage.clear(); sessionStorage.clear(); await new Promise((k) => { const r = indexedDB.deleteDatabase("botdle-e2e"); r.onsuccess = r.onerror = r.onblocked = k; });
localStorage.setItem("botdle.lang", en ? "en" : "zh-Hant"); if (q0.get("mode")) localStorage.setItem("botdle.mode", q0.get("mode"));
const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, ME = uuid(1), HELPER = uuid(3), WS = uuid(5), GEN = uuid("c");
const at = (m) => new Date(Date.now() - m * 60000).toISOString(), days = (n) => at(-n * 1440);
localStorage.setItem(`botdle.guide.${ME}`, "off");
const msg = (n, bot, body) => ({ id: uuid(9).slice(0, -2) + String(n).padStart(2, "0"), channel_id: GEN, workspace_id: WS, type: "text", body, attachments: [], mentioned_agent_ids: [], mentioned_people: [], meta: {}, hop: 0, reply_to_id: null, sender_kind: bot ? "agent" : "human", sender_user_id: bot ? null : ME, sender_agent_id: bot ? HELPER : null, created_at: at(60 - n) });
const T = {
  channels: [{ id: GEN, name: "general", workspace_id: WS, hop_limit: 10, e2e: false, visibility: "public" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: en ? "Ann" : "小安" }],
  agents: [{ id: HELPER, handle: "helper", display_name: en ? "Helper" : "小幫手", workspace_id: WS, created_by: ME, audience: "owner" }],
  connectors: [{ id: "k1", agent_id: HELPER, workspace_id: WS, status: "connected", mode: "polling", self_status: "ok", version: "botdle-py/0.18.1", observed_poll_interval_seconds: 5, capabilities: [], paired_at: at(9000), last_poll_at: at(0), last_heartbeat_at: at(0) }],
  channel_members: [{ id: "m1", channel_id: GEN, kind: "agent", agent_id: HELPER, user_id: null, workspace_id: WS, permission: "post" }],
  messages: [msg(2, true, en ? "Sure, three points." : "好，一共三點。"), msg(1, false, en ? "Morning! Can you sum up yesterday?" : "早安，幫我整理昨天的進度")],
};
const from = (t) => { let rows = T[t] ?? []; const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no) };
  for (const m of ["select", "gt", "or", "not", "delete", "update", "insert", "gte", "lte", "lt", "order", "limit", "is", "neq", "contains", "overlaps", "range"]) q[m] = () => q;
  q.eq = (k, v) => { if (rows.some((r) => k in r)) rows = rows.filter((r) => r[k] === v); return q; }; q.in = (k, v) => { if (rows.some((r) => k in r)) rows = rows.filter((r) => v.includes(r[k])); return q; }; q.maybeSingle = q.single = () => ({ then: (ok) => ok({ data: rows[0] ?? null, error: null }) }); return q; };
const out = scene.startsWith("login"), session = out ? null : { access_token: "sample", user: { id: ME, email: "sample@example.com", user_metadata: { passkey_tip: "off" } } };
const own = [{ id: WS, name: en ? "Ann's workspace" : "小安的工作區", owner_id: ME, mine: true, role: "owner", created_at: at(9000), news: false }];
const rpc = async (n) => n === "my_workspaces" ? { data: { max_owned: 5, owned: 1, workspaces: own }, error: null } : ["task_list"].includes(n) ? { data: null, error: { code: "PGRST202" } } : { data: null, error: null };
export const createClient = () => ({ from, rpc, removeChannel() {}, realtime: { setAuth: async () => {} }, storage: { from: () => ({}) },
  channel: () => { const c = { on: (kind, f, cb) => { if (kind === "system") setTimeout(() => cb({ extension: "postgres_changes", status: "ok" }), 10); return c; }, subscribe: (f) => { setTimeout(() => f?.("SUBSCRIBED"), 10); return c; }, unsubscribe() {} }; return c; },
  auth: { onAuthStateChange: (f) => { setTimeout(() => f("INITIAL_SESSION", session)); return { data: { subscription: { unsubscribe() {} } } }; }, getSession: async () => ({ data: { session } }), getUser: async () => ({ data: { user: session?.user }, error: null }), initialize: async () => ({ error: null }), signOut: async () => ({ error: null }), signInWithOtp: async () => ({ error: scene === "loginfull" ? { message: "Signups not allowed for otp" } : null }) } });
const it = (id, state, made, ends) => ({ id, state, created_at: at(made * 1440), ...(state === "open" ? { expires_at: days(ends) } : {}) });
let mine = { enabled: true, left: 3, ready: scene !== "wait", invites: [] };
if (scene === "list") mine = { ...mine, left: 0, invites: [it("3", "open", 1, 29), it("2", "joined", 4), it("1", "connected", 9)] };
if (scene === "made") mine = { ...mine, left: 2, invites: [it("1", "connected", 9)] };
const answer = (p) => p === "/owner/invites/mine" ? mine : p === "/owner/invites/mine/create" ? { ...(mine = { ...mine, left: mine.left - 1, invites: [it("4", "open", 0, 30), ...mine.invites] }), code: "SMPL-CODE-SMPL-CODE-SMPL-CODE", expires_at: days(30) }
  : p === "/v1/invites/look" ? { status: "ok", invited_by: en ? "Ann" : "小安" } : p === "/v1/invites/open" ? { status: "ok" } : p === "/owner/plan" ? { enforced: false } : { workspace: own[0], permissions: [], agents: [], invites: [] };
const real = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  if (!String(url).startsWith("https://sample.invalid")) return String(url).startsWith(location.origin) ? real(url, o) : new Response("", { status: 404 });
  const p = String(url).split("/api")[1] ?? "";
  if (scene === "loginfull" && p === "/v1/invites/open") return new Response(JSON.stringify({ message: "invite_full: no more accounts are opened today, try again tomorrow" }), { status: 429, headers: { "content-type": "application/json" } });
  if (scene === "loginused" && p.startsWith("/v1/invites")) return new Response(JSON.stringify({ message: "invite_used_up: this invite code was already used" }), { status: 409, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify(answer(p)), { headers: { "content-type": "application/json" } });
};
const $ = (id) => document.getElementById(id), nap = (ms) => new Promise((r) => setTimeout(r, ms)), till = async (f) => { for (let i = 0; i < 300; i++) { if (f()) return; await nap(30); } throw new Error("waited for " + f); };
(async () => {
  if (scene === "loginsent" || scene === "loginfull") { await till(() => !$("login").hidden); $("email").value = "friend@example.com"; $("login-form").requestSubmit(); return; }
  if (out) return;
  await till(() => !$("app").hidden); await nap(400);
  if (scene === "menu") { $("set-open").click(); return; }
  $("set-open").click(); await nap(200); $("friends-open").click(); await nap(300);
  if (scene === "made") $("friend-make").click();
})();
