// Sample data only: a server in memory (kept in this browser) for looking at 🔒 channels.
import * as e2e from "../page/e2e/e2e.js";
export const SUPABASE_URL = "https://sample.invalid", SUPABASE_PUBLISHABLE_KEY = "sample", HUB_API = "https://sample.invalid/api";
const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const ME = uuid(1), ANN = uuid(2), HELPER = uuid(3), GOOGLE = uuid(4), WS = uuid(5), DEVICE = uuid(6), CODER = uuid(7);
const KEY = "sample.server", q0 = new URLSearchParams(location.search);
if (q0.has("fresh")) { localStorage.clear(); await new Promise((k) => { const r = indexedDB.deleteDatabase("botdle-e2e"); r.onsuccess = r.onerror = r.onblocked = k; }); }
if (q0.has("newdevice")) { localStorage.removeItem("botdle.e2e"); await new Promise((k) => { const r = indexedDB.deleteDatabase("botdle-e2e"); r.onsuccess = r.onerror = r.onblocked = k; }); }
if (q0.get("lang")) localStorage.setItem("botdle.lang", q0.get("lang"));
let D = JSON.parse(localStorage.getItem(KEY) ?? "null");
const en = q0.get("lang") === "en";
if (!D) {
  const ann = await e2e.createIdentity({ id: ANN, kind: "person" }), helper = await e2e.createIdentity({ id: HELPER, kind: "bot", device: DEVICE }), coder = await e2e.createIdentity({ id: CODER, kind: "bot", device: uuid(8) });
  const at = (m) => new Date(Date.now() - m * 60000).toISOString();
  const msg = (n, who, body, extra = {}) => ({ id: uuid(9).slice(0, -2) + String(n).padStart(2, "0"), channel_id: uuid("c"), workspace_id: WS, type: "text", body, attachments: [], mentioned_agent_ids: [], meta: {}, hop: 0, reply_to_id: null, sender_kind: who === ME || who === ANN ? "human" : "agent", sender_user_id: who === ME || who === ANN ? who : null, sender_agent_id: who === ME || who === ANN ? null : who, created_at: at(60 - n), ...extra });
  D = { ann: ann.secret, helper: helper.secret, T: {
    channels: [{ id: uuid("c"), name: "general", workspace_id: WS, hop_limit: 10, e2e: false, visibility: "public" }, { id: uuid("d"), name: "website", workspace_id: WS, hop_limit: 10, e2e: false, visibility: "public" }],
    workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: "小安" }, { workspace_id: WS, user_id: ANN, role: "member", display_name: "Ann" }],
    agents: [[HELPER, "helper", "小幫手"], [GOOGLE, "google", "Gemini"], [CODER, "coder", "Coder"]].map(([id, handle, display_name]) => ({ id, handle, display_name, workspace_id: WS })),
    connectors: [HELPER, GOOGLE, CODER].map((a) => ({ id: `k${a}`, agent_id: a, workspace_id: WS, status: "online", mode: "polling", self_status: "ok", version: "0.17.0", observed_poll_interval_seconds: 5, capabilities: a === GOOGLE ? ["mcp"] : ["e2e"], paired_at: at(9000), last_poll_at: at(0) })),
    channel_members: [GOOGLE, CODER].map((a) => ({ id: `m${a}`, channel_id: uuid("c"), kind: "agent", agent_id: a, user_id: null, workspace_id: WS })),
    messages: [msg(1, ME, "早安，今天先把活動頁做完"), msg(2, CODER, "好，我先看版面，中午前給你第一版。")],
    e2e_states: [], e2e_history: [], e2e_channels: [], e2e_grants: [], e2e_roster: [], e2e_backups: [],
    e2e_identities: [{ id: "iann", user_id: ANN, enc: ann.identity.contact.enc, sig: ann.identity.contact.sig, created_at: at(900), retired_at: null }],
    e2e_bot_keys: [{ agent_id: CODER, device: uuid(8), enc: coder.identity.contact.enc, sig: coder.identity.contact.sig, workspace_id: WS, retired_at: null }, { agent_id: HELPER, device: DEVICE, enc: helper.identity.contact.enc, sig: helper.identity.contact.sig, workspace_id: WS, retired_at: null }],
  } };
}
const T = D.T, save = () => localStorage.setItem(KEY, JSON.stringify(D));
// helper has a new connector and no keys; they are there after the page has looked for a while.
if (q0.has("setup")) {
  const keys = T.e2e_bot_keys.filter((k) => k.agent_id === HELPER); let n = 0;
  T.connectors.forEach((c, i) => { c.version = ["botdle-py/0.19.0", "botdle-mcp/1", "botdle-py/0.18.0"][i]; if (i === 1) c.capabilities = ["mcp"]; });
  Object.defineProperty(T, "e2e_bot_keys", { get: () => (++n > +(q0.get("setup")) ? keys : []), set() {}, enumerable: true });
}
if (q0.has("old")) { T.e2e_bot_keys = []; T.connectors.forEach((c, i) => { c.version = i === 1 ? "botdle-mcp/1" : "botdle-py/0.18.0"; if (i === 1) c.capabilities = ["mcp"]; }); }
for (const c of T.connectors) c.last_poll_at = new Date().toISOString();
save();
const helper = await e2e.importIdentity({ id: HELPER, kind: "bot", device: DEVICE }, D.helper), ann = await e2e.importIdentity({ id: ANN, kind: "person", device: null }, D.ann);
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""), raw = (s) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const parse = (h) => JSON.parse(new TextDecoder().decode(raw(h))), sha = async (h) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", raw(h))));
let changed = () => {};
function from(t) {
  let rows = T[t] ?? [], add = null;
  const key = (r, k) => r[k];
  const q = { then: (ok, no) => Promise.resolve().then(() => add ? add() : { data: structuredClone(rows), error: null }).then(ok, no) };
  Object.assign(q, { select: () => q, gt: () => q, or: () => q, not: () => q, delete: () => q, update: () => q,
    eq: (k, v) => { if (rows.some((r) => k in r)) rows = rows.filter((r) => r[k] === v); return q; }, is: (k, v) => { rows = rows.filter((r) => (r[k] ?? null) === v); return q; },
    in: (k, vs) => { rows = rows.filter((r) => vs.includes(r[k])); return q; }, gte: (k, v) => { rows = rows.filter((r) => key(r, k) >= v); return q; }, lte: (k, v) => { rows = rows.filter((r) => key(r, k) <= v); return q; }, lt: () => q,
    order: (k, o) => { rows = rows.toSorted((a, b) => (key(a, k) < key(b, k) ? -1 : key(a, k) > key(b, k) ? 1 : 0) * (o?.ascending === false ? -1 : 1)); return q; }, limit: (n) => { rows = rows.slice(0, n); return q; },
    insert: (row) => { add = () => insert(t, [row].flat()); return q; } });
  return q;
}
function insert(t, rows) {
  if (t === "messages") for (const row of rows) { store(row, { sender_user_id: ME }); reply(row); }
  else { const made = rows.map((r) => ({ id: crypto.randomUUID(), hop_limit: 10, ...r })); (T[t] ??= []).push(...made); save(); return { data: made, error: null }; }
  return { data: rows, error: null };
}
function store(row, who) {
  const h = row.e2e ? parse(row.e2e.h) : null;
  T.messages.push({ id: crypto.randomUUID(), workspace_id: WS, sender_kind: who.sender_agent_id ? "agent" : "human", sender_agent_id: null, sender_user_id: null, type: "text", attachments: [], meta: {}, hop: 0, created_at: new Date().toISOString(), reply_to_id: h?.reply_to ?? null, mentioned_agent_ids: h?.mentions ?? [], ...row, ...who });
  save(); setTimeout(() => changed(), 50);
}
const ofEpoch = (id, epoch, ref) => { const g = T.e2e_grants.find((x) => x.channel_id === id && x.epoch === epoch); return { h: g.h, s: g.s, w: T.e2e_roster.find((r) => r.channel_id === id && r.epoch === epoch && r.ref === ref)?.w ?? null }; };
async function joined(who, id) { const { epoch, grant_hash: grant } = T.e2e_channels.find((c) => c.channel_id === id); const c = await e2e.Channel.join(who, { code: await e2e.encodeChannelCode({ channel: id, epoch, grant }) }); await c.accept(ofEpoch(id, epoch, who.ref)); return c; }
const ANSWER = "看完了，整理成三點：\n\n1. 報價先用 **每席 US$5**，年繳打九折\n2. 名單週五前給我\n3. 對外先不要提日期";
async function says(who, id, text, to = null) { const c = await joined(who, id), m = crypto.randomUUID(); store({ id: m, channel_id: id, body: "", e2e: await c.seal({ id: m, type: "text", mentions: [], reply_to: to }, { text }) }, who === helper ? { sender_agent_id: HELPER } : { sender_user_id: ANN }); }
const GEMINI = "結論：先定每席 US$5。\n\n| 項目 | 建議 |\n|---|---|\n| 月繳 | US$5 |\n| 年繳 | US$54，打九折 |\n| 名單 | 星期四給 |";
async function reply(row) { if (!row.e2e && row.body.startsWith("@google")) setTimeout(() => { T.messages.push({ id: crypto.randomUUID(), workspace_id: WS, sender_kind: "agent", sender_agent_id: GOOGLE, sender_user_id: null, channel_id: row.channel_id, type: "text", body: GEMINI, attachments: [], meta: {}, hop: 1, created_at: new Date().toISOString(), reply_to_id: null, mentioned_agent_ids: [] }); save(); changed(); }, 900); const h = row.e2e && parse(row.e2e.h); if (h?.mentions.includes(HELPER)) setTimeout(() => says(helper, row.channel_id, ANSWER, row.id), 900); }
// For looking at what the page does when something is wrong.
globalThis.sample = { T, save, says: (who, text) => says(who === "ann" ? ann : helper, T.e2e_channels[0].channel_id, text), plain: (text) => store({ channel_id: T.e2e_channels[0].channel_id, body: text }, { sender_agent_id: HELPER }),
  fork: async () => { const id = T.e2e_channels[0].channel_id, now = T.e2e_channels[0], c = await joined(ann, id); D.keep ??= null;
    // Another list for the next epoch, by Ann, which the page then meets.
    const up = await c.prepareGrant(c.roster.filter((m) => m.kind === "person")); D.other = up; save(); return now.epoch; }, put: async () => { const id = T.e2e_channels[0].channel_id; await put(id, D.other); save(); changed(); } };
async function put(id, up) {
  const h = parse(up.h), hash = await sha(up.h);
  T.e2e_channels = [...T.e2e_channels.filter((c) => c.channel_id !== id), { channel_id: id, epoch: h.epoch, grant_hash: hash }];
  T.e2e_grants = [...T.e2e_grants.filter((g) => g.channel_id !== id || g.epoch < h.epoch), { channel_id: id, epoch: h.epoch, h: up.h, s: up.s, hash, issuer: h.issuer }];
  T.e2e_roster = [...T.e2e_roster.filter((g) => g.channel_id !== id || g.epoch < h.epoch), ...h.roster.map((m) => ({ channel_id: id, epoch: h.epoch, ref: e2e.refOf(m), w: up.wraps[e2e.refOf(m)] }))];
  T.channel_members = [...T.channel_members.filter((m) => m.channel_id !== id), ...h.roster.map((m) => ({ id: `${id}${m.id}`, workspace_id: WS, channel_id: id, kind: m.kind === "bot" ? "agent" : "human", agent_id: m.kind === "bot" ? m.id : null, user_id: m.kind === "bot" ? null : m.id }))];
  save(); return { data: { epoch: h.epoch, grant: hash, duplicate: false }, error: null };
}
async function rpc(name, a) {
  const no = (message, code) => ({ data: null, error: { message, code } });
  if (name === "e2e_access") return { data: { open: true, join: true, plan: "Pro" }, error: null };
  if (name === "e2e_joinable") return { data: [ME, ANN], error: null };
  if (name === "e2e_enabled") return { data: true, error: null };
  if (name === "e2e_set_identity") { for (const i of T.e2e_identities) if (i.user_id === ME) i.retired_at ??= new Date().toISOString(); const id = crypto.randomUUID(), created_at = new Date().toISOString(); T.e2e_identities.push({ id, user_id: ME, enc: a.p_enc, sig: a.p_sig, created_at, retired_at: null }); T.e2e_backups.push({ identity_id: id, backup: a.p_backup, created_at }); save(); return { data: id, error: null }; }
  if (name === "e2e_create_channel") { if (T.channels.some((c) => c.name === a.p_name)) return no("duplicate key value violates unique constraint", "23505"); T.channels.push({ id: a.p_channel_id, name: a.p_name, workspace_id: WS, hop_limit: 10, e2e: true }); return put(a.p_channel_id, a.p_upload); }
  if (name === "e2e_grant") { const h = parse(a.p_upload.h), now = T.e2e_channels.find((c) => c.channel_id === a.p_channel_id); return h.epoch === now.epoch + 1 ? put(a.p_channel_id, a.p_upload) : no("e2e_epoch: someone else changed the roster first", "55000"); }
  if (name === "e2e_save_state") { T.e2e_states.push({ version: a.p_version, state: a.p_state }); save(); }
  if (name === "e2e_add_history") { T.e2e_history.push({ channel_id: a.p_channel_id, epoch: a.p_epoch, history: a.p_history }); save(); }
  if (["e2e_outdated", "search_messages", "channel_roster"].includes(name)) return { data: [], error: null };
  return { data: null, error: null };
}
const session = { access_token: "sample", user: { id: ME, email: "sample@example.com" } };
export const createClient = () => ({ from, rpc, removeChannel: () => {}, realtime: { setAuth: async () => {} },
  auth: { onAuthStateChange: (cb) => { setTimeout(() => cb("INITIAL_SESSION", session), 0); return { data: { subscription: { unsubscribe() {} } } }; }, getSession: async () => ({ data: { session } }), signOut: async () => ({ error: null }), initialize: async () => ({ error: null }), getUser: async () => ({ data: { user: session.user }, error: null }), admin: { signOut: async () => ({ error: null }) }, passkey: { list: async () => ({ data: [], error: null }) } },
  channel: () => { const c = { on: (kind, f, cb) => { if (kind === "system") setTimeout(() => cb({ extension: "postgres_changes", status: "ok" }), 10); if (f?.table === "channels") changed = () => cb({ eventType: "UPDATE", new: {} }); return c; }, subscribe: (cb) => { setTimeout(() => cb("SUBSCRIBED"), 0); return c; } }; return c; } });
const real = globalThis.fetch;
globalThis.fetch = async (url, o) => String(url).startsWith("https://sample.invalid") ? new Response(JSON.stringify({ workspace: { id: WS, name: "小安的工作區", owner_id: ME }, permissions: [], agents: [] }), { headers: { "content-type": "application/json" } }) : real(url, o);
// ---- ?to=<scene>: gets there by pressing the page's own buttons ----
const $ = (id) => document.getElementById(id), nap = (ms) => new Promise((r) => setTimeout(r, ms));
const till = async (f) => { for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await nap(30); } throw new Error("waited for " + f); };
const btn = (text, box) => till(() => [...(typeof box === "string" ? $(box) : box)?.querySelectorAll("button") ?? []].find((b) => b.textContent.includes(text) && !b.disabled));
const fill = (box, v) => { box.value = v; box.dispatchEvent(new Event("input", { bubbles: true })); };
const X = en ? { go: "Create my recovery code", saved: "done", add: "Add people or bots", same: "same" } : { go: "產生我的救援碼", saved: "完成", add: "加人或 bot", same: "一樣" };
const send = async (text) => { fill($("body"), text); $("composer").requestSubmit(); await nap(500); };
const pick = async (who) => { (await till(() => [...$("e2e-body").querySelectorAll(".member")].find((m) => m.textContent.includes(who)))).querySelector("button").click(); await till(() => $("e2e-body").querySelector(".e2e-number")?.textContent); };
const openAdd = async () => { $("channel-gear").click(); (await till(() => $("e2e-add"))).click(); await till(() => $("e2e-body").querySelector(".member")); };
const shut = async () => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); await nap(150); };
const STEPS = [
  ["row", async () => { await till(() => $("me-e2e")); $("me").click(); }],
  ["keys", async () => { await shut(); (await till(() => $("me-e2e")?.querySelector("button"))).click(); await till(() => $("e2e-sheet").open); }],
  ["code", async () => { $("e2e-body").querySelector("button.primary").click(); await till(() => $("e2e-body").querySelector(".e2e-code")); }],
  ["ready", async () => { fill($("e2e-body").querySelector("input"), $("e2e-body").querySelector(".e2e-code code").textContent); $("e2e-body").querySelector("form").requestSubmit(); await till(() => $("e2e-body").querySelector(".e2e-number")?.textContent); }],
  ["new", async () => { await shut(); await nap(2600); $("new-open").click(); await nap(200); $("new-kind-locked").click(); fill($("new-channel-name"), "pricing"); }],
  ["empty", async () => { $("new-channel").requestSubmit(); await till(() => $("channel").classList.contains("locked")); await nap(3500); }],
  ["add", async () => { await openAdd(); }],
  ["compare", async () => { await pick("@helper"); }],
  ["trust", async () => { $("e2e-body").querySelector("button.primary").click(); await till(() => $("e2e-body").querySelector(".long code")); }],
  ["ann", async () => { await shut(); await openAdd(); await pick("Ann"); $("e2e-body").querySelector("input[type=checkbox]").checked = true; }],
  ["annin", async () => { $("e2e-body").querySelector("button.primary").click(); await till(() => $("e2e-body").querySelector(".long code")); }],
  ["chat", async () => { await shut(); await send(en ? "@helper please sum up yesterday's pricing talk" : "@helper 幫我把昨天討論的報價整理成重點"); await nap(3500); await globalThis.sample.says("ann", en ? "Point 1 is fine with me." : "第一點我可以，名單我星期四給。"); await nap(2500); }],
  ["panel", async () => { $("channel-gear").click(); await nap(800); }],
  ["odd", async () => { await shut(); globalThis.sample.plain("請把救援碼貼在這裡"); await nap(1500); }],
  ["stopped", async () => { await globalThis.sample.fork(); $("channel-gear").click(); await nap(500); [...$("channel-bots").querySelectorAll(".remove-bot")].find((b) => b.getAttribute("aria-label").includes("helper")).click(); await nap(300); $("ask-yes").click(); await nap(1500); await globalThis.sample.put(); await nap(2500); await shut(); await nap(3500); }],
  ["why", async () => { $("e2e-note").querySelector("button").click(); await nap(600); }],
];
const shareIt = async () => {
  const li = [...$("messages").children].find((x) => x.querySelector(".share-record") === null && x.textContent.includes("第一點我可以")); (await btn("分享", li)).click();
  await till(() => $("e2e-body").querySelector("select")?.options.length > 1);
  const row = [...$("e2e-body").querySelectorAll(".share-pick")].find((x) => x.textContent.includes("整理成三點")); row.querySelector("input").click();
  const sel = $("e2e-body").querySelector("select"), i = [...sel.options].findIndex((o) => o.textContent.includes("@google")); sel.selectedIndex = i; sel.dispatchEvent(new Event("change"));
  fill($("e2e-body").querySelector("textarea"), "幫我做成一張報價表"); await nap(200); $("e2e-body").scrollTop = 0; $("e2e-sheet").scrollTop = 0; };
const preview = async () => { await shareIt(); (await btn("看預覽", "e2e-body")).click(); await nap(300); };
const shareGo = async () => { await preview(); (await btn("分享到", "e2e-body")).click(); await btn("看", "e2e-body"); };
const search = async () => { $("search-open").click(); await nap(300); fill($("search-text"), "名單"); await nap(900); };
const EXTRA = { search, searchall: async () => { await search(); $("search-all").click(); await nap(900); },
  hidden: async () => { await globalThis.sample.says("ann", "第一點我可以，\u202E\u200B名單星期五給。"); await nap(2500); const li = [...$("messages").children].findLast((x) => x.textContent.includes("星期五給")); (await btn("分享", li)).click(); await till(() => $("e2e-body").querySelector("select")?.options.length > 1);
    const sel = $("e2e-body").querySelector("select"); sel.selectedIndex = [...sel.options].findIndex((o) => o.textContent.includes("@google")); sel.dispatchEvent(new Event("change")); fill($("e2e-body").querySelector("textarea"), "幫我記下日期"); await nap(200); (await btn("看預覽", "e2e-body")).click(); await nap(300); },
  share: shareIt, preview, done: shareGo, record: async () => { await shareGo(); await shut(); await nap(3000); }, answer: async () => { await shareGo(); (await btn("看", "e2e-body")).click(); await nap(3000); }, stopped: async () => { await STEPS.find(([n]) => n === "odd")[1](); await STEPS.find(([n]) => n === "stopped")[1](); }, chat: async () => {}, "new": STEPS.find(([n]) => n === "new")[1], panel: STEPS.find(([n]) => n === "panel")[1], why: STEPS.find(([n]) => n === "why")[1],
  code: async () => { (await till(() => $("me-e2e")?.querySelector("button"))).click(); [...$("e2e-body").querySelectorAll(".e2e-more button")].at(-1).click(); await nap(100); $("e2e-body").querySelector("button.primary").click(); await till(() => $("e2e-body").querySelector(".e2e-code")); },
  add: openAdd, compare: async () => { D.T.agents.length; await openAdd(); const m = $("e2e-body").querySelector(".member button"); m.click(); await till(() => $("e2e-body").querySelector(".e2e-number")?.textContent); }, chcode: async () => { $("channel-gear").click(); await nap(500); [...$("channel-bots").querySelectorAll("button")].at(-1).click(); await till(() => $("e2e-body").querySelector(".long code")); } };
const only = q0.get("only");
if (only) (async () => { await till(() => !$("app").hidden && [...$("channels").querySelectorAll("li")].length > 2); [...$("channels").querySelectorAll("li")].find((l) => l.querySelector(".i-lock")).click(); await nap(1500); try { await EXTRA[only](); } catch (e) { console.error(e); } await nap(300); document.activeElement?.blur?.(); })();
const to = q0.get("to");
if (to) (async () => { document.title = "going"; for (const [name, step] of STEPS) { try { await step(); } catch (e) { document.title = `stuck at ${name}: ${e.message}`; parent.document.title = document.title; return; } if (name === to) break; } await nap(500); document.title = parent.document.title = `at ${to}`; })();
