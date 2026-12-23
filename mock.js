// Made-up data for a layout check of the message list. No real backend.
export const SUPABASE_URL = new URL(".", import.meta.url).href.slice(0, -1), SUPABASE_PUBLISHABLE_KEY = "none", HUB_API = "https://x.invalid/api";
const WS = "ws1", U = "u1", A = "a1", start = Date.now() - 3 * 3600e3;
let count = 0, logged = 0;
const words = "行程 會議 天氣 午餐 the schedule for the weekend 帶水和外套 meeting notes 下午三點 集合 ".repeat(8);
const say = () => { const i = count++; return { id: `m${i}`, channel_id: "ch1", sender_kind: i % 4 ? "agent" : "human", sender_agent_id: i % 4 ? A : null, sender_user_id: i % 4 ? null : U, type: "text",
  body: `#${i} ${words.slice(0, 60 + (i * 73) % 420)}`, hop: 0, attachments: [], mentioned_agent_ids: [], meta: {}, created_at: new Date(start + i * 60000).toISOString() }; };
const T = { channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], agents: [{ id: A, handle: "echo", display_name: "Echo", workspace_id: WS, created_at: new Date(start).toISOString() }],
  connectors: [{ id: "c1", agent_id: A, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], paired_at: new Date(start).toISOString(), last_heartbeat_at: new Date().toISOString(), last_poll_at: new Date().toISOString(), observed_poll_interval_seconds: 25 }],
  channel_members: [{ id: "cm1", kind: "agent", agent_id: A, channel_id: "ch1" }], messages: Array.from({ length: +(new URLSearchParams(location.search).get("n") || 130) }, say), message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], workspace_members: [] };
for (const m of [T.messages[T.messages.length - 1], T.messages[Math.floor(T.messages.length / 2) + 10]]) m.attachments = [{ path: `ch1/${m.id}.png`, name: `${m.id}.png`, mime: "image/png", size: 7341 }];
const subs = [];
const from = (t) => { const has = []; let down = false, most = Infinity; const q = {
  select: () => q, eq: (k, v) => { has.push((r) => !(k in r) || r[k] === v); return q; }, in: (k, vs) => { has.push((r) => vs.includes(r[k])); return q; }, gte: (k, v) => { has.push((r) => r[k] >= v); return q; },
  order: (_, o) => { down = o?.ascending === false; return q; }, limit: (n) => { most = n; return q; }, insert: async () => ({ data: null, error: null }),
  then: (ok, no) => { const rows = structuredClone(T[t] ?? []).filter((r) => has.every((f) => f(r))); return Promise.resolve({ data: (down ? rows.reverse() : rows).slice(0, most), error: null }).then(ok, no); } }; return q; };
const push = (table) => { for (const s of subs) for (const [f, fn] of s.h) if (f.table === table) fn({ eventType: "INSERT", new: {}, old: {} }); };
window.sim = { arrives: (n = 1) => { while (n--) T.messages.push(say()); push("messages"); },
  goesOn: (id, state) => { T.message_state_log.push({ id: ++logged, message_id: id, channel_id: "ch1", connector_id: "c1", state, component: "hub", attempt: 1, detail: { agent_id: A }, at: new Date().toISOString() }); push("message_state_log"); } };
window.fetch = async (u) => ({ ok: true, json: async () => String(u).endsWith("/attachments/urls") ? { expires_in: 3600, urls: Object.fromEntries(T.messages.flatMap((m) => m.attachments).map((x) => [x.path, `${SUPABASE_URL}/storage/v1/object/sign/attachments/p.png?m=${x.path}`])) } : ({ workspace: { id: WS, name: "W", owner_id: U } }) });
export const createClient = () => ({ from, rpc: () => from("none"),
  auth: { onAuthStateChange: (cb) => setTimeout(() => cb("INITIAL_SESSION", { access_token: "x", user: { id: U, email: "me@example.com" } }), 50), signOut: async () => {} },
  channel: () => { const c = { h: [], on: (_, f, fn) => { c.h.push([f, fn]); return c; }, subscribe: (cb) => { setTimeout(() => cb("SUBSCRIBED"), 20); return c; } }; subs.push(c); return c; }, removeChannel: (c) => { subs.splice(subs.indexOf(c), 1); } });
